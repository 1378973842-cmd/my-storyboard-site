import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { estimateNodeRunCost } from '../features/canvas-agent/core/mediaPricing.js';
import { authorizedMediaSource } from '../features/canvas-agent/server/mediaInspector.js';
import { mediaDeadline, runFfmpegTask, runMediaProcess } from '../features/canvas-agent/server/mediaTaskQueue.js';
import { FFPROBE, LOCAL_MEDIA_ARGS, registerDerivedFile, resolveUploadsMediaPath, type MediaAccess } from './ffmpegMediaTools.js';
import { readCanvasSnapshot } from './infiniteCanvasStore.js';
import { detectMedia, readMediaBytes, validateMediaFile } from './mediaSafety.js';
import { readUploadsBytes } from './ossStore.js';
import { getStoryboardImageEnv, isPublicRunningHubImageUrl, submitAndPollRunningHub, type StoryboardImageEnv } from './runningHubStoryboardImage.js';

// https://www.runninghub.cn/runninghub-api-doc-cn/api-542971846.md
export const SEED_AUDIO_15 = {
  model: 'doubao-seed-audio-1.5',
  path: '/openapi/v2/bytedance/doubao-seed-audio-1.5/audio-generation',
  reserved: ['音频分轨', '视频配音', '视频翻配'],
} as const;
const formats = { wav: 'wav', mp3: 'mp3', pcm: 'pcm', ogg_opus: 'ogg' } as const;
const rates = ['8000', '16000', '24000', '32000', '44100', '48000'] as const;
export type SeedAudioInput = {
  prompt: string; outputFormat?: keyof typeof formats; sampleRate?: typeof rates[number];
  speechRate?: number; loudnessRate?: number; pitchRate?: number; audioUrls?: string[]; imageUrl?: string;
};
type Context = { canvasId: string; projectRoot: string; access: MediaAccess & Required<Pick<MediaAccess, 'db'>> };
export type AudioRuntime = {
  env?: StoryboardImageEnv | null; request?: typeof fetch; timeoutMs?: number; pollMs?: number;
};

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function parameters(raw: unknown) {
  const fields = ['prompt', 'outputFormat', 'sampleRate', 'speechRate', 'loudnessRate', 'pitchRate', 'audioUrls', 'imageUrl'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !fields.includes(k))) {
    fail(400, '音频生成参数不合法或包含不支持的字段');
  }
  const { prompt, audioUrls = [], imageUrl, outputFormat = 'wav', sampleRate = '44100',
    speechRate = 0, loudnessRate = 0, pitchRate = 0 } = raw as SeedAudioInput;
  if (typeof prompt !== 'string' || !prompt.trim() || [...prompt.trim()].length > 5000) fail(400, '提示词须为 1–5000 字');
  if (typeof outputFormat !== 'string' || !Object.hasOwn(formats, outputFormat) || !rates.includes(sampleRate)) {
    fail(400, '音频格式或采样率无效');
  }
  if (![speechRate, loudnessRate].every(n => Number.isInteger(n) && n >= -50 && n <= 100)
    || !Number.isInteger(pitchRate) || pitchRate < -12 || pitchRate > 12) {
    fail(400, '语速、音量须为 -50 至 100 的整数，音调须为 -12 至 12 的整数');
  }
  if (!Array.isArray(audioUrls) || audioUrls.length > 6 || (imageUrl !== undefined && audioUrls.length)) {
    fail(400, '最多 6 条参考音频或 1 张参考图，不能同时使用');
  }
  const references = imageUrl !== undefined ? [imageUrl] : audioUrls;
  if (references.some(url => typeof url !== 'string' || !url.trim() || /[\0\r\n\\]/.test(url))) fail(400, '参考素材地址无效');
  const body: SeedAudioInput = { prompt: prompt.trim(), outputFormat, sampleRate: outputFormat === 'ogg_opus' ? '48000' : sampleRate,
    speechRate, loudnessRate, pitchRate };
  return { body, references, image: imageUrl !== undefined, ext: formats[outputFormat] };
}

// 公网参考只交给 RH，不在服务器代抓。站内绝对 URL 同样按 /uploads 归属检查，不能当公网链接绕过。
function sourceUrl(raw: unknown, access?: MediaAccess): string {
  if (typeof raw === 'string' && raw.trim() && !/[\0\r\n\\]/.test(raw)) {
    try {
      const url = raw.trim();
      if (access && url.startsWith('/uploads/')) return authorizedMediaSource(url, access);
      const parsed = new URL(url);
      if (!/^https?:\/\//i.test(url) || parsed.username || parsed.password || parsed.hostname.endsWith('.')) throw new Error();
      if (access && parsed.pathname.startsWith('/uploads/')) return authorizedMediaSource(url, access);
      if (parsed.protocol !== 'https:' || decodeURIComponent(parsed.pathname).startsWith('/uploads/')) throw new Error();
      const checked = authorizedMediaSource(url, access);
      if (isPublicRunningHubImageUrl(checked)) return checked;
    } catch (error) {
      if (access && (error as { status?: number }).status === 403) fail(403, '无权使用该参考素材');
    }
  }
  fail(access ? 400 : 502, access ? '参考素材地址无效或无权访问' : 'RunningHub 返回的媒体地址不可用');
}

async function audioInfo(bytes: Buffer, ext: string, signal: AbortSignal) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dg-rh-audio-'));
  try {
    const file = path.join(dir, 'audio.' + ext);
    await writeFile(file, bytes, { signal, mode: 0o600 });
    const result = await runFfmpegTask(() => runMediaProcess(FFPROBE, [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate:format=duration',
      '-of', 'json', ...LOCAL_MEDIA_ARGS, file,
    ], 30_000, signal), { signal });
    const { streams, format } = JSON.parse(result);
    const durationSec = Number(format?.duration), sampleRate = Number(streams?.[0]?.sample_rate);
    if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isSafeInteger(sampleRate) || sampleRate <= 0
      || (ext === 'ogg' && streams[0].codec_name !== 'opus')) throw new Error('无有效音频');
    return { durationSec, sampleRate };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function prepareReference(url: string, image: boolean, { projectRoot, access }: Context, signal: AbortSignal) {
  if (!url.startsWith('/uploads/')) return url;
  // 本地文件复核真实路径，纯 OSS 素材沿用现有受限读取。
  if (existsSync(path.join(projectRoot, 'public', url))) resolveUploadsMediaPath(projectRoot, url, access);
  const file = await readUploadsBytes(projectRoot, url).catch(error => {
    if (error?.status === 413) fail(400, '参考素材超过大小上限');
    throw error;
  });
  if (!file?.buffer.length) fail(400, '参考素材不存在');
  const bytes = file.buffer;
  if (image) {
    if (bytes.length >= 10 * 1024 * 1024) fail(400, '参考图须小于 10 MB');
    const metadata = detectMedia(bytes)?.ext === '.bmp' && bytes.readUInt32LE(14) >= 40
      ? { format: 'bmp', width: bytes.readInt32LE(18), height: Math.abs(bytes.readInt32LE(22)) }
      : await sharp(bytes, { limitInputPixels: 36_000_000 }).metadata().catch(() => null);
    const { width = 0, height = 0, format } = metadata || {};
    if (!['jpeg', 'png', 'webp', 'gif', 'bmp', 'heif', 'tiff'].includes(format || '') || width < 300 || height < 300
      || width > 6000 || height > 6000 || width / height < 0.4 || width / height > 2.5) {
      fail(400, '参考图格式无效，或宽高不在 300–6000、比例不在 0.4–2.5 范围内');
    }
  } else {
    const media = validateMediaFile(bytes, file.filename, file.mime);
    if (bytes.length > 15 * 1024 * 1024 || !media || !['.wav', '.mp3'].includes(media.ext)) fail(400, '请使用不超过 15 MB 的 WAV 或 MP3');
    const info = await audioInfo(bytes, media.ext.slice(1), signal).catch(() => null);
    if (!info || info.durationSec < 2 || info.durationSec > 30) fail(400, '每条参考音频须为 2–30 秒');
  }
  return new Blob([new Uint8Array(bytes)], { type: file.mime });
}

async function upload(ref: Blob, env: StoryboardImageEnv, request: typeof fetch, signal: AbortSignal, filename: string) {
  signal.throwIfAborted();
  const form = new FormData();
  form.append('file', ref, filename);
  const response = await request(env.apiBase + '/' + env.uploadPath.replace(/^\/+/, ''), {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.apiKey, Accept: 'application/json' },
    body: form, signal, redirect: 'error',
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    fail(502, 'RunningHub 参考素材上传失败');
  }
  const raw = await response.json();
  const item = raw?.results?.[0] ?? raw?.data ?? raw;
  return sourceUrl(item?.download_url ?? item?.downloadUrl ?? item?.url);
}

// 视频后处理复用相同的 URL 白名单与二进制上传协议。
export { sourceUrl as runningHubMediaUrl, upload as uploadRunningHubMedia };

async function persist(url: string, ext: string, ctx: Context, request: typeof fetch, signal: AbortSignal) {
  signal.throwIfAborted();
  const res = await request(sourceUrl(url), { signal, redirect: 'error' });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    fail(502, 'RunningHub 音频下载失败');
  }
  const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const bytes = await readMediaBytes(res);
  signal.throwIfAborted();
  // PCM 是无容器裸流，不能从文件头推断时长或声道。
  if (!bytes.length || (ext === 'pcm'
    ? !['audio/pcm', 'audio/l16', 'application/octet-stream'].includes(mime) || !!detectMedia(bytes)
    : validateMediaFile(bytes, 'audio.' + ext, mime)?.kind !== 'audio')) fail(502, 'RunningHub 产物与音频格式不符');
  const info = ext === 'pcm' ? {} : await audioInfo(bytes, ext, signal);
  const filename = 'audio_' + randomUUID() + '.' + ext;
  const dir = path.join(ctx.projectRoot, 'public', 'uploads', 'canvas');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, filename), audioUrl = '/uploads/canvas/' + filename;
  const handle = await open(file, 'wx');
  try {
    try { await handle.writeFile(bytes, { signal }); }
    finally { await handle.close(); }
    signal.throwIfAborted();
    readCanvasSnapshot(ctx.canvasId, false, { userId: ctx.access.userId });
    registerDerivedFile(audioUrl, ctx.access);
    return { audioUrl, bytes: bytes.length, ...info };
  } catch (error) {
    await rm(file, { force: true, maxRetries: 3 });
    throw error;
  }
}

/** 仅显式请求发单一次。取消停止本地等待和下载，不代表上游已撤单或免扣费。 */
export async function generateSeedAudio15(input: unknown, ctx: Context, runtime: AudioRuntime = {}) {
  const { userId, signal: parent } = ctx.access;
  parent?.throwIfAborted();
  if (!userId) fail(401, '请先登录');
  readCanvasSnapshot(ctx.canvasId, false, { userId });
  const { body, references, image, ext } = parameters(input);
  const urls = references.map(url => sourceUrl(url, ctx.access));
  const env = runtime.env === undefined ? getStoryboardImageEnv() : runtime.env;
  if (!env?.apiKey.trim()) return { configured: false as const, error: '尚未配置 RunningHub 音频生成服务' };
  const request = runtime.request ?? fetch;
  const timeout = runtime.timeoutMs ?? 5 * 60_000;
  const deadline = Date.now() + timeout, signal = mediaDeadline(parent, timeout);
  try {
    // 所有参考先通过校验，再开始上传，避免后面的坏素材导致前面的素材被送出。
    const refs: (string | Blob)[] = [];
    for (const url of urls) {
      signal.throwIfAborted();
      refs.push(await prepareReference(url, image, ctx, signal));
    }
    const remote: string[] = [];
    for (const [i, ref] of refs.entries()) {
      remote.push(typeof ref === 'string' ? ref : await upload(ref, env, request, signal, 'reference' + path.extname(urls[i])));
    }
    if (image) body.imageUrl = remote[0];
    else if (remote.length) body.audioUrls = remote;
    signal.throwIfAborted();
    readCanvasSnapshot(ctx.canvasId, false, { userId });
    const result = await submitAndPollRunningHub(env, SEED_AUDIO_15.path, body, 'seed-audio-1.5', undefined,
      { request, signal, deadline, pollMs: runtime.pollMs });
    const media = await persist(result, ext, ctx, request, signal);
    return { configured: true as const, model: SEED_AUDIO_15.model, outputFormat: body.outputFormat,
      sampleRate: Number(body.sampleRate), ...media, pricing: estimateNodeRunCost({ kind: 'audio', model: SEED_AUDIO_15.model }, {}) };
  } catch (error) {
    parent?.throwIfAborted();
    if (signal.aborted) fail(502, '音频生成超时，请先核查上游任务及费用，未自动重提');
    if ([400, 403, 502].includes((error as { status?: number })?.status || 0)) throw error;
    fail(502, 'RunningHub 音频生成失败，请核查上游任务及费用，未自动重提');
  }
}
