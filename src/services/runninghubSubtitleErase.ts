import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { estimateNodeRunCost, publicMediaPrices, SUBTITLE_ERASE_MODEL } from '../features/canvas-agent/core/mediaPricing.js';
import { mediaDeadline } from '../features/canvas-agent/server/mediaTaskQueue.js';
import { timelineSourceUrl } from '../lib/timelineSpec.js';
import { discardDerivedVideo, probeLocalVideo, registerDerivedFile, resolveUploadsMediaPath, type MediaAccess } from './ffmpegMediaTools.js';
import { readCanvasSnapshot } from './infiniteCanvasStore.js';
import { MAX_MEDIA_BYTES, readMediaBytes, validateMediaFile } from './mediaSafety.js';
import { runningHubMediaUrl, uploadRunningHubMedia } from './runninghubAudio.js';
import { getStoryboardImageEnv, submitAndPollRunningHub, type RunningHubTransport,
  type StoryboardImageEnv } from './runningHubStoryboardImage.js';

const endpoint = '/openapi/v2/volc-subtitle-erase-pro/video';
export type EraseRuntime = Partial<Pick<RunningHubTransport, 'request' | 'pollMs'>> & {
  env?: StoryboardImageEnv | null; timeoutMs?: number;
};
export type EraseContext = {
  projectRoot: string; canvasId: string; access: MediaAccess & Required<Pick<MediaAccess, 'db'>>;
  // 合成失败时只可撤销本次新分配的派生文件，绝不删除复用的文件。
  onCreated?: (discard: () => Promise<void>) => void;
  verifySource?: () => void;
};

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

// 上游错误可能把请求凭据、签名 URL、响应原文拼进 message。只记录可识别的本地诊断片段。
function safeEraseSummary(error: unknown) {
  const message = error instanceof Error ? error.message.replace(/^RunningHub /, '') : '';
  const known = [
    '提交回执中断', '未能确认提交结果', '提交回执不完整', '提交失败', '未返回 taskId', '任务失败',
    '任务不存在、已失效或过期', '任务成功但未解析到输出地址', '查询超时', '查询暂不可用', '暂时无法查询',
    '查询未返回任务数据', '参考素材上传失败', '返回的媒体地址不可用', '擦除产物地址无效', '擦除产物下载失败',
    '擦除产物不是有效视频', '擦除视频参数无效', '无法读取视频时长', '源视频已变化', '源视频文件无效',
    '无法读取源视频', '源视频参数无效', 'fetch failed',
  ].find(prefix => message.startsWith(prefix));
  const detail = error as {code?: string; cause?: {code?: string}} | null;
  const code = detail?.cause?.code ?? detail?.code ?? '';
  const reason = /^(?:EACCES|EEXIST|ENOENT|ENOSPC|ECONNRESET|ENOTFOUND|ETIMEDOUT|UND_ERR_(?:CONNECT_TIMEOUT|SOCKET|HEADERS_TIMEOUT))$/.test(code)
    ? code : message.match(/^任务失败 (\[\d{1,10}\])/)?.[1];
  const summary = known ?? (error instanceof SyntaxError ? '响应 JSON 无效' : '处理异常');
  return [summary, reason].filter(Boolean).join(' ').slice(0, 120);
}

export function resolveEraseSource(input: unknown, ctx: EraseContext) {
  const { userId } = ctx.access;
  if (!userId) fail(401, '请先登录');
  if (!ctx.access.db) fail(403, '缺少媒体授权上下文');
  const doc = readCanvasSnapshot(ctx.canvasId, false, { userId });
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '请指定源视频');
  const args = input as Record<string, unknown>;
  const keys = Object.keys(args);
  if (keys.length !== 1 || !['sourceNodeId', 'videoUrl', 'sourceVideoPath'].includes(keys[0])) {
    fail(400, '请仅指定 sourceNodeId 或 videoUrl');
  }
  const raw = args[keys[0]];
  if (typeof raw !== 'string' || !raw.trim()) fail(400, '源视频参数无效');
  const nodes = doc.nodes as Record<string, unknown>[];
  const id = keys[0] === 'sourceNodeId' ? raw.trim() : undefined;
  const source = id ? nodes.find(n => n.id === id) : undefined;
  if (id && !source) fail(404, '源视频节点不存在');
  if (source && source.type !== 'video') fail(400, '请选择视频节点');
  const url = runningHubMediaUrl(id ? timelineSourceUrl(source) : raw, ctx.access);
  if (!url.startsWith('/uploads/') && !new URL(url).hostname.includes('.')) fail(400, '请使用公网视频地址');
  const bound = nodes.some(node => {
    if (node.type !== 'video' || (id && node.id !== id)) return false;
    try { return runningHubMediaUrl(timelineSourceUrl(node), ctx.access) === url; }
    catch { return false; }
  });
  if (!bound) fail(403, '该视频不属于当前画布');
  const file = url.startsWith('/uploads/') ? resolveUploadsMediaPath(ctx.projectRoot, url, ctx.access) : undefined;
  const stat = file ? statSync(file) : undefined;
  if (stat && (!stat.size || stat.size > MAX_MEDIA_BYTES)) fail(400, '源视频为空或超过上传大小限制');
  return { url, file, version: [url, stat?.size, stat?.mtimeMs, stat?.ctimeMs].join('|') };
}

// 即使注入的网络客户端不响应 signal，也不无限等待。落盘和清理不参与竞速。
async function waitForNetwork<T>(pending: Promise<T>, signal: AbortSignal) {
  let cancel: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([pending, aborted]); }
  finally { signal.removeEventListener('abort', cancel!); }
}

async function downloadVideo(url: string, { request, signal }: RunningHubTransport) {
  signal.throwIfAborted();
  const publicUrl = runningHubMediaUrl(url);
  if (!new URL(publicUrl).hostname.includes('.')) fail(502, '擦除产物地址无效');
  const response = await waitForNetwork(request(publicUrl, { redirect: 'error', signal }), signal);
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {});
    fail(502, '擦除产物下载失败');
  }
  const bytes = await waitForNetwork(readMediaBytes(response, MAX_MEDIA_BYTES), signal);
  signal.throwIfAborted();
  const media = validateMediaFile(bytes, '', response.headers.get('content-type') || '');
  if (media?.kind !== 'video') fail(502, '擦除产物不是有效视频');
  const dir = await mkdtemp(path.join(tmpdir(), 'dg-erase-'));
  try {
    const file = path.join(dir, 'result' + media.ext);
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600, signal });
    const info = await probeLocalVideo(file, signal);
    if (![info.duration, info.width, info.height].every(n => Number.isFinite(n) && n > 0)) fail(502, '擦除视频参数无效');
    return { bytes, ext: media.ext, durationSec: info.duration, width: info.width, height: info.height };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** 只提交一次。取消本地等待不代表上游撤单，任何不确定结果均不得自动重提。 */
export async function eraseVideoSubtitles(input: unknown, ctx: EraseContext, runtime: EraseRuntime = {}) {
  const parent = ctx.access.signal;
  parent?.throwIfAborted();
  const source = resolveEraseSource(input, ctx);
  const env = runtime.env === undefined ? getStoryboardImageEnv() : runtime.env;
  if (!env?.apiKey.trim()) return { configured: false as const, error: '尚未配置 RunningHub 字幕擦除服务' };
  const timeoutMs = runtime.timeoutMs ?? 30 * 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) fail(400, '超时参数无效');
  const signal = mediaDeadline(parent, timeoutMs);
  let stage: 'upload' | 'submit' | 'poll' | 'download' | 'persist' = 'upload';
  let taskId: string | undefined;
  let httpStatus: number | undefined;
  const transport: RunningHubTransport = {
    signal, deadline: Date.now() + timeoutMs, pollMs: runtime.pollMs, retryQueryErrors: false,
    async request(url, init) {
      httpStatus = undefined;
      const response = await (runtime.request ?? fetch)(url, init);
      httpStatus = response.status;
      return response;
    },
  };
  const verify = () => {
    signal.throwIfAborted();
    ctx.verifySource?.();
    if (resolveEraseSource(input, ctx).version !== source.version) fail(403, '源视频已变化，请重新选择');
  };
  try {
    let videoUrl = source.url;
    let durationSec: number | undefined;
    if (source.file) {
      const bytes = await readFile(source.file, { signal });
      const media = validateMediaFile(bytes, source.file, '');
      if (media?.kind !== 'video' || bytes.length > MAX_MEDIA_BYTES) fail(400, '源视频文件无效');
      const info = await probeLocalVideo(source.file, signal).catch(() => fail(400, '无法读取源视频'));
      if (![info.duration, info.width, info.height].every(n => Number.isFinite(n) && n > 0)) fail(400, '源视频参数无效');
      durationSec = info.duration;
      verify();
      videoUrl = await waitForNetwork(uploadRunningHubMedia(new Blob([new Uint8Array(bytes)], { type: media.mime }),
        env, transport.request, signal, 'source' + media.ext), signal);
    }
    verify();
    stage = 'submit';
    const result = await waitForNetwork(submitAndPollRunningHub(env, endpoint,
      { videoUrl, eraseType: 'subtitle', encodeMode: 'size' }, SUBTITLE_ERASE_MODEL, {
        onUpstreamTaskId(id) {
          if (/^[a-zA-Z0-9_-]{1,128}$/.test(id) && !id.includes(env.apiKey)) taskId = id;
        },
        onPollStart() { stage = 'poll'; httpStatus = undefined; },
      }, transport), signal);
    stage = 'download';
    httpStatus = undefined;
    const video = await downloadVideo(result, transport);
    stage = 'persist';
    httpStatus = undefined;
    verify();
    const prices = publicMediaPrices([SUBTITLE_ERASE_MODEL]);
    const estimate = estimateNodeRunCost({ kind: 'video', model: SUBTITLE_ERASE_MODEL, durationSec }, prices);
    const pricing = estimate.status === 'priced' ? { ...estimate, unit: 'per_second' as const,
      unitPrice: prices[SUBTITLE_ERASE_MODEL].videoPerSecond?.default, durationSec } : estimate;
    const name = 'erase_' + randomUUID() + video.ext;
    const dir = path.join(ctx.projectRoot, 'public', 'uploads', 'canvas');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, name), url = '/uploads/canvas/' + name;
    signal.throwIfAborted();
    const handle = await open(file, 'wx');
    const discard = async () => discardDerivedVideo({filePath:file, videoUrl:url}, ctx.access);
    try {
      try { await handle.writeFile(video.bytes, { signal }); }
      finally { await handle.close(); }
      verify();
      registerDerivedFile(url, ctx.access);
      ctx.onCreated?.(discard);
      return { configured: true as const, model: SUBTITLE_ERASE_MODEL, videoUrl: url, bytes: video.bytes.length,
        durationSec: video.durationSec, width: video.width, height: video.height, pricing };
    } catch (error) {
      await discard();
      throw error;
    }
  } catch (error) {
    const timedOut = signal.aborted || Date.now() >= transport.deadline;
    const original = Number((error as {status?: number})?.status);
    const status = parent?.aborted ? 499 : timedOut ? 504 : [400, 403, 404].includes(original) ? original : 502;
    console.error('[volc-subtitle-erase-pro] failed', {
      stage, taskId, status, httpStatus, summary: parent?.aborted ? '请求中止' : timedOut ? '等待超时' : safeEraseSummary(error),
    });
    parent?.throwIfAborted();
    if (status !== 502 && status !== 504) throw error;
    const receipt = taskId ? '（上游任务 ' + taskId + '）' : '';
    fail(status, '字幕擦除' + (timedOut ? '超时' : '失败') + receipt + '，请核查上游任务及费用，未自动重提');
  }
}

export type SubtitleEraser = typeof eraseVideoSubtitles;
