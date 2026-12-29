import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mediaDeadline, runFfmpegTask, runMediaProcess } from '../features/canvas-agent/server/mediaTaskQueue.js';
import { canAccessUploadPath, recordFileOwnership } from './canvasGenerations.js';
import { assertMediaRead } from './resourceAccess.js';
import { normalizeTimelineCaptions, timelineSourceRange, type TimelineCaption } from '../lib/timelineSpec.js';

const require = createRequire(import.meta.url);
const ffmpegStatic = require('ffmpeg-static') as string | null;
const ffprobeStatic = require('ffprobe-static') as { path?: string };

const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || ffprobeStatic?.path || 'ffprobe';

export type VideoSegment = {
  sourceVideoPath: string;
  startPosition?: number;
  endPosition?: number;
  volume?: number;
  decibel?: number;
  audioOffsetSec?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
};
export type AudioSegment = {
  sourceAudioPath: string;
  startTime?: number;
  endTime?: number;
  sourceStartSec?: number;
  sourceEndSec?: number;
  volume?: number;
  decibel?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
};
export type ProbedVideoInfo = {
  duration: number;
  width: number;
  height: number;
  fps?: number;
  hasAudio: boolean;
};
export type CompositeFilterGraphInput = {
  videoList: VideoSegment[];
  videoInfos: ProbedVideoInfo[];
  audioList?: AudioSegment[];
  width: number;
  height: number;
  fps: number;
  keepVideoAudio?: boolean;
  timelineCuts?: boolean;
  burnCaptions?: boolean;
};
export type CompositeFilterGraphResult = {
  filterComplex: string;
  hasAudio: boolean;
  audioLabel: string;
  videoTrimArgs: Array<{ start: number; dur: number }>;
  totalVideoDurationSec: number;
};

/** 将 linear volume 或 [-60, 20] dB 换算为线性音频增益倍数。 */
export function resolveAudioGain(volume?: number, decibel?: number): number {
  if (volume === 0) return 0;
  if (decibel !== undefined && Number.isFinite(Number(decibel))) {
    const clampedDb = Math.max(-60, Math.min(20, Number(decibel)));
    return Number((10 ** (clampedDb / 20)).toFixed(6));
  }
  if (volume !== undefined && Number.isFinite(Number(volume))) {
    return Math.max(0, Number(volume));
  }
  return 1;
}

export type MediaAccess = {
  db?: InstanceType<typeof Database>;
  userId: string;
  signal?: AbortSignal;
};

export function scopedPostProduction(projectRoot: string, access: MediaAccess) {
  return { projectRoot, access };
}

function accessDenied(): never {
  throw Object.assign(new Error('无权使用该媒体文件'), { status: 403 });
}

/** 绝对 URL 的 /uploads 路径与相对地址按同一归属校验。拒绝盘符、编码嵌套及路径别名。 */
export function checkedUploadPath(input: string, access?: MediaAccess): string {
  const raw = String(input || '').trim();
  let webPath: string;
  try {
    webPath = decodeURIComponent(/^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw.split(/[?#]/)[0]);
  } catch { return accessDenied(); }
  if (!webPath.startsWith('/uploads/') || /[\\\0%:?#]/.test(webPath)
    || webPath.slice(9).split('/').some(p => !p || /[. ]$/.test(p))) return accessDenied();
  if (!access) assertMediaRead(webPath);
  else if (!access.db || !access.userId || !canAccessUploadPath(access.db, webPath, access.userId)) return accessDenied();
  return webPath;
}

export function resolveUploadsMediaPath(projectRoot: string, input: string, access?: MediaAccess): string {
  const webPath = checkedUploadPath(input, access);
  const root = path.resolve(projectRoot);
  // 独立工具可以指定自身根目录。服务端只使用正式的 public/uploads。
  const roots = access ? [path.join(root, 'public')] : [path.join(root, 'public'), root];
  for (const base of roots) {
    const abs = path.resolve(base, webPath.slice(1));
    if (!existsSync(abs)) continue;
    if (path.relative(realpathSync(base), realpathSync(abs)) !== webPath.slice(1).split('/').join(path.sep)) {
      return accessDenied();
    }
    if (statSync(abs).isFile()) return abs;
  }
  throw Object.assign(new Error('本地媒体不存在'), { status: 404 });
}

export function registerDerivedFile(webPath: string, access: MediaAccess) {
  access.signal?.throwIfAborted();
  if (!access.db || !access.userId) return accessDenied();
  recordFileOwnership(access.db, webPath, access.userId);
}

async function checkBinary(bin: string, label: string, signal?: AbortSignal): Promise<void> {
  try {
    await runMediaProcess(bin, ['-version'], 10_000, signal);
  } catch {
    signal?.throwIfAborted();
    throw new Error(label + ' 不可用，请安装 FFmpeg 或设置 FFMPEG_PATH / FFPROBE_PATH。');
  }
}

export async function assertFfmpegAvailable(signal?: AbortSignal): Promise<{ ffmpeg: string; ffprobe: string }> {
  await checkBinary(FFMPEG, 'ffmpeg', signal);
  await checkBinary(FFPROBE, 'ffprobe', signal);
  return { ffmpeg: FFMPEG, ffprobe: FFPROBE };
}

// 不允许把上传的播放列表或拼接脚本当成独立媒体，再次打开未授权的路径。
export const LOCAL_MEDIA_ARGS = [
  '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,aac,flac,ogg',
];

async function probe(input: string, signal?: AbortSignal): Promise<ProbedVideoInfo> {
  const stdout = await runMediaProcess(FFPROBE, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    ...LOCAL_MEDIA_ARGS, input,
  ], 30_000, signal);
  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string; avg_frame_rate?: string }>;
  };
  const streams = data.streams || [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const duration = Number(video?.duration) || Number(data.format?.duration) || 0;
  if (!video || !duration) throw new Error('无法读取视频时长/画面信息');
  const [frames, seconds] = (video.avg_frame_rate || '').split('/').map(Number);
  const fps = frames / seconds;
  return {
    duration,
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    fps: Number.isFinite(fps) && fps > 0 ? fps : undefined,
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
  };
}

export function probeTimelineDuration(projectRoot: string, url: string, access: MediaAccess) {
  const signal = mediaDeadline(access.signal, 30_000);
  return runFfmpegTask(async () => {
    const file = resolveUploadsMediaPath(projectRoot, url, access);
    return (await probe(file, signal)).duration;
  }, { signal });
}

function outDir(projectRoot: string): string {
  const dir = path.join(projectRoot, 'public', 'uploads', 'canvas');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function outputName(prefix: string, ext: string): string {
  return `${prefix}_${randomUUID()}.${ext}`;
}

type ExtractOptions = {
  projectRoot: string;
  access: MediaAccess;
  sourceVideoPath: string;
  frames?: 'last' | 'first' | 'index';
  frameIndex?: number;
};

export function extractVideoFrame(params: ExtractOptions) {
  const signal = mediaDeadline(params.access.signal, 180_000);
  return runFfmpegTask(() => extractVideoFrameUnlocked(params, signal), { signal });
}

async function extractVideoFrameUnlocked(params: ExtractOptions, signal: AbortSignal) {
  const input = resolveUploadsMediaPath(params.projectRoot, params.sourceVideoPath, params.access);
  await assertFfmpegAvailable(signal);
  const info = await probe(input, signal);
  const mode = params.frames || 'last';
  const index = Math.max(0, Math.floor(Number(params.frameIndex) || 0));
  const ext = 'png';
  const filename = outputName('frame', ext);
  const output = path.join(outDir(params.projectRoot), filename);
  const args = ['-y', ...LOCAL_MEDIA_ARGS];
  if (mode === 'last') {
    args.push('-sseof', '-0.1', '-i', input, '-frames:v', '1', '-q:v', '2');
  } else if (mode === 'first') {
    args.push('-i', input, '-frames:v', '1', '-q:v', '2');
  } else {
    args.push('-i', input, '-vf', `select=eq(n\\,${index})`, '-vsync', '0', '-frames:v', '1', '-q:v', '2');
  }
  args.push(output);
  const imageUrl = `/uploads/canvas/${filename}`;
  try {
    await runMediaProcess(FFMPEG, args, 180_000, signal);
    signal.throwIfAborted();
    if (!statSync(output).size) throw new Error('未提取到可用帧');
    registerDerivedFile(imageUrl, params.access);
    return { imageUrl, width: info.width, height: info.height, filePath: output };
  } catch (error) {
    rmSync(output, { force: true });
    throw error;
  }
}

function assTime(cs: number) {
  if (!Number.isSafeInteger(cs)) throw new RangeError('字幕时间超出 ASS 范围');
  const two = (n: number) => String(n).padStart(2, '0');
  return Math.floor(cs / 360000) + ':' + two(Math.floor(cs / 6000) % 60) + ':' + two(Math.floor(cs / 100) % 60) + '.' + two(cs % 100);
}

function assLines(text: string, maxColumns: number) {
  // 原生 ASS 对无空格的中文不一定折行。先按可用宽度折行，再转义每行，只有程序可以插入控制码。
  const lines: string[] = [];
  for (const line of text.replace(/[\r\n\u2028\u2029]+/g, '\n').split('\n')) {
    let row = '', columns = 0;
    for (const ch of line.replace(/[\x00-\x1f\x7f]/g, ' ')) {
      const size = ch.charCodeAt(0) < 128 ? 0.6 : 1;
      if (columns + size > maxColumns && row) { lines.push(row); row = ''; columns = 0; }
      // libass 仍会识别双反斜线后的 N/n/h，用零宽分隔符保留字面反斜线。
      row += ch === '\\' ? '\\\u200b' : ch === '{' || ch === '}' ? '\\' + ch : ch;
      columns += size;
    }
    lines.push(row);
  }
  return lines;
}

export function buildAssSubtitleScript(captions: readonly TimelineCaption[], width: number, height: number,
  options: { fontName?: 'Microsoft YaHei' | 'SimHei' | 'Noto Sans CJK SC' } = {}) {
  if (![width, height].every(v => Number.isSafeInteger(v) && v >= 2)) throw new RangeError('字幕分辨率无效');
  const font = options.fontName ?? 'Microsoft YaHei';
  if (!['Microsoft YaHei', 'SimHei', 'Noto Sans CJK SC'].includes(font)) throw new TypeError('字幕字体无效');
  const portrait = height > width;
  const size = Math.max(2, Math.round(height * (portrait ? 0.038 : 0.056)));
  const margin = Math.round(width * 0.06), vertical = Math.round(height * (portrait ? 0.10 : 0.065));
  const sizes = { standard: size, title: Math.round(size * 1.28), bilingual: Math.round(size * 0.94), outline: size };
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes',
    'PlayResX: ' + width, 'PlayResY: ' + height, '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  ];
  for (const [name, px] of Object.entries(sizes)) {
    const stroke = Math.max(0.6, px * (name === 'outline' ? 0.085 : 0.046)).toFixed(2);
    lines.push('Style: ' + [name, font, px, '&H00FFFFFF', '&H00FFFFFF', '&H00101010', '&H80000000',
      name === 'title' ? -1 : 0, 0, 0, 0, 100, 100, 0, 0, 1, stroke, 0, 2, margin, margin, vertical, 1].join(','));
  }
  lines.push('', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
  for (const c of normalizeTimelineCaptions(captions)) {
    const start = Math.round(c.startSec * 100), end = Math.max(start + 1, Math.round(c.endSec * 100));
    const style = c.style ?? 'standard';
    const align = c.position === 'top' ? 8 : c.position === 'center' ? 5 : 2;
    // 竖屏长文案按主副行总高度缩小字号，尽量留出画面中部。
    const fit = (px: number) => {
      const sub = Math.max(1, Math.round(px * 0.76));
      const main = assLines(c.text, (width - 2 * margin) / px);
      const second = c.secondaryText ? assLines(c.secondaryText, (width - 2 * margin) / sub) : [];
      return { px, sub, main, second, height: (main.length * px + second.length * sub) * 1.2 };
    };
    let block = fit(sizes[style]);
    while (block.height > height * 0.32 && block.px > 1) block = fit(Math.floor(block.px * 0.9));
    const { px, sub, main, second } = block;
    const scale = px === sizes[style] ? '' : '\\fs' + px + '\\bord' + Math.max(0.5, px * 0.05).toFixed(2);
    let text = '{\\an' + align + scale + '}' + main.join('\\N');
    if (second.length) text += '\\N{\\fs' + sub + '\\1c&HDFDFDF&}' + second.join('\\N');
    lines.push('Dialogue: 0,' + assTime(start) + ',' + assTime(end) + ',' + style + ',,0,0,0,,' + text);
  }
  return lines.join('\n') + '\n';
}

/** 构造视频拼接与多轨音频混音（含 J/L-cut 错位、dB 增益、淡入淡出）的 FFmpeg filter_complex。 */
export function buildCompositeFilterGraph(input: CompositeFilterGraphInput): CompositeFilterGraphResult {
  const videos = input.videoList;
  const { videoInfos, width, height, fps, keepVideoAudio = true } = input;
  const audios = (input.audioList || []).filter((item) => item?.sourceAudioPath);
  const filterParts: string[] = [];
  const concatLabels: string[] = [];
  const videoTrimArgs: Array<{ start: number; dur: number }> = [];
  const videoTimeline: Array<{ timelineStart: number; dur: number }> = [];
  let timelineCursor = 0;

  videos.forEach((item, index) => {
    const info = videoInfos[index];
    const startAt = Number(item.startPosition), stop = Number(item.endPosition);
    const { start, end } = timelineSourceRange(Number.isFinite(startAt) ? startAt : 0,
      Number.isFinite(stop) ? stop : undefined, info.duration);
    // 普通拼接由 timelineCursor 自动排段。容纳源片帧率造成的标称秒数偏差。
    const timelineOffset = index > 0 && item.endPosition == null
      && Math.abs(start - timelineCursor) <= 0.25 && videoTrimArgs.every(clip => clip.start === 0);
    // TimelineSpec 已明确使用源内入点，允许精确短剪。保留旧工具防误填成片轴的保护。
    if (!input.timelineCuts && Number(item.startPosition) > 0 && (end - start < 0.5 || start >= info.duration - 0.5 || timelineOffset)) {
      throw new Error(`第 ${index + 1} 段源片长 ${info.duration}s，startPosition=${start} 会截掉源片内容。`
        + 'startPosition 是源片内部裁入点，不是成片时间轴位置。完整顺序拼接请每段省略 startPosition 或设为 0 后重试；有意裁剪请明确源片起止秒数。');
    }
    if (input.timelineCuts && end - start < 1 / fps - 1e-8) throw new Error(`第 ${index + 1} 段裁切后不足一帧，请检查源片出入点`);
    const dur = input.timelineCuts ? end - start : Math.max(0.1, end - start);
    videoTrimArgs.push({ start, dur });
    videoTimeline.push({ timelineStart: timelineCursor, dur });
    timelineCursor += dur;
    filterParts.push(
      `[${index}:v]trim=start=0:end=${dur.toFixed(3)},setpts=PTS-STARTPTS,` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${index}]`,
    );
    concatLabels.push(`[v${index}]`);
  });
  const burn = input.burnCaptions ? ',ass=filename=captions.ass' : '';
  filterParts.push(`${concatLabels.join('')}concat=n=${videos.length}:v=1:a=0${burn}[vout]`);

  const totalVideoDurationSec = timelineCursor;
  const audioFilters: string[] = [];
  const audioMixLabels: string[] = [];

  if (keepVideoAudio !== false) {
    videos.forEach((item, index) => {
      const info = videoInfos[index];
      if (!info?.hasAudio) return;
      const gain = resolveAudioGain(item.volume, item.decibel);
      if (gain <= 0) return;
      const { timelineStart, dur } = videoTimeline[index];
      const steps: string[] = [`atrim=start=0:end=${dur.toFixed(3)}`, 'asetpts=PTS-STARTPTS'];
      const fadeInSec = Number(item.fadeInSec);
      if (Number.isFinite(fadeInSec) && fadeInSec > 0) {
        steps.push(`afade=t=in:st=0:d=${Math.min(dur, fadeInSec).toFixed(3)}`);
      }
      const fadeOutSec = Number(item.fadeOutSec);
      if (Number.isFinite(fadeOutSec) && fadeOutSec > 0) {
        const fo = Math.min(dur, fadeOutSec);
        steps.push(`afade=t=out:st=${Math.max(0, dur - fo).toFixed(3)}:d=${fo.toFixed(3)}`);
      }
      steps.push(`volume=${gain}`);
      const offsetSec = Number.isFinite(Number(item.audioOffsetSec)) ? Number(item.audioOffsetSec) : 0;
      const delayMs = Math.round(Math.max(0, timelineStart + offsetSec) * 1000);
      // 首段静音时，延后进入的原声可能是 amix 的首路。统一采样块，避免 seek 后原声提前截断。
      if (delayMs > 0) steps.push(`adelay=${delayMs}|${delayMs}`, 'asetnsamples=n=1024:p=0');
      audioFilters.push(`[${index}:a]${steps.join(',')}[va${index}]`);
      audioMixLabels.push(`[va${index}]`);
    });
  }

  audios.forEach((audio, j) => {
    const audioIndex = videos.length + j;
    const gain = resolveAudioGain(audio.volume, audio.decibel);
    if (gain <= 0) return;
    const timelineStart = Math.max(0, Number(audio.startTime) || 0);
    const hasSourceStart = audio.sourceStartSec !== undefined && Number.isFinite(Number(audio.sourceStartSec));
    const hasSourceEnd = audio.sourceEndSec !== undefined && Number.isFinite(Number(audio.sourceEndSec));
    const steps: string[] = [];
    let clipDur: number | undefined;

    if (hasSourceStart || hasSourceEnd) {
      const srcStart = hasSourceStart ? Math.max(0, Number(audio.sourceStartSec)) : 0;
      const srcEnd = hasSourceEnd ? Number(audio.sourceEndSec) : Number.NaN;
      if (Number.isFinite(srcEnd) && srcEnd > srcStart) {
        clipDur = srcEnd - srcStart;
        steps.push(`atrim=start=${srcStart}:end=${srcEnd}`, 'asetpts=PTS-STARTPTS');
      } else if (srcStart > 0) {
        steps.push(`atrim=start=${srcStart}`, 'asetpts=PTS-STARTPTS');
      }
    } else if (audio.endTime !== undefined && Number.isFinite(Number(audio.endTime)) && Number(audio.endTime) > timelineStart) {
      clipDur = Number((Number(audio.endTime) - timelineStart).toFixed(3));
      steps.push(`atrim=start=0:end=${clipDur}`, 'asetpts=PTS-STARTPTS');
    }

    const fadeInSec = Number(audio.fadeInSec);
    if (Number.isFinite(fadeInSec) && fadeInSec > 0) {
      steps.push(`afade=t=in:st=0:d=${fadeInSec.toFixed(3)}`);
    }
    const fadeOutSec = Number(audio.fadeOutSec);
    if (Number.isFinite(fadeOutSec) && fadeOutSec > 0) {
      const effectiveDur = clipDur ?? Math.max(0, totalVideoDurationSec - timelineStart);
      if (effectiveDur > 0) {
        const fo = Math.min(effectiveDur, fadeOutSec);
        const foStart = Math.max(0, effectiveDur - fo);
        steps.push(`afade=t=out:st=${foStart.toFixed(3)}:d=${fo.toFixed(3)}`);
      }
    }

    steps.push(`volume=${gain}`);
    const delayMs = Math.round(timelineStart * 1000);
    if (delayMs > 0) steps.push(`adelay=${delayMs}|${delayMs}`);
    audioFilters.push(`[${audioIndex}:a]${steps.join(',')}[a${audioIndex}]`);
    audioMixLabels.push(`[a${audioIndex}]`);
  });

  let audioLabel = '';
  if (audioMixLabels.length) {
    const mix = audioMixLabels.length > 1
      ? `amix=inputs=${audioMixLabels.length}:duration=longest:dropout_transition=0:normalize=0,` : '';
    // 延迟补偿后统一裁至画面结束。单独外挂长音轨也不能拉长容器时长。
    audioFilters.push(`${audioMixLabels.join('')}${mix}alimiter=limit=0.95:level=disabled:latency=1,atrim=end=${totalVideoDurationSec.toFixed(3)}[aout]`);
    audioLabel = '[aout]';
  }
  if (audioFilters.length) filterParts.push(...audioFilters);

  return {
    filterComplex: filterParts.join(';'),
    hasAudio: Boolean(audioLabel),
    audioLabel,
    videoTrimArgs,
    totalVideoDurationSec,
  };
}

type CompositeOptions = {
  projectRoot: string;
  access: MediaAccess;
  videoList: VideoSegment[];
  audioList?: AudioSegment[];
  width?: number;
  height?: number;
  fps?: number;
  keepVideoAudio?: boolean;
  timelineCuts?: boolean;
  captions?: TimelineCaption[];
};

export function compositeVideos(params: CompositeOptions) {
  const signal = mediaDeadline(params.access.signal, 1_800_000);
  return runFfmpegTask(() => compositeVideosUnlocked(params, signal), { signal, lane: 'compose' });
}

async function compositeVideosUnlocked(params: CompositeOptions, signal: AbortSignal) {
  const videos = (params.videoList || []).filter((item) => item?.sourceVideoPath);
  if (!videos.length) throw new Error('videoList 不能为空');
  const audios = (params.audioList || []).filter((item) => item?.sourceAudioPath);
  const videoPaths = videos.map(item => resolveUploadsMediaPath(params.projectRoot, item.sourceVideoPath, params.access));
  const audioPaths = audios.map(item => resolveUploadsMediaPath(params.projectRoot, item.sourceAudioPath, params.access));
  await assertFfmpegAvailable(signal);
  const infos: ProbedVideoInfo[] = [];
  for (const input of videoPaths) infos.push(await probe(input, signal));
  const finite = (value: number | undefined, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n !== 0 ? n : fallback;
  };
  const even = (value: number | undefined, fallback: number) => Math.max(2, 2 * Math.round(finite(value, fallback) / 2));
  const width = even(params.width, infos[0].width);
  const height = even(params.height, infos[0].height);
  const rate = finite(params.fps, 30);
  const fps = Math.max(1, params.timelineCuts ? rate : Math.round(rate));
  const script = params.captions?.length ? buildAssSubtitleScript(params.captions, width, height, {
    fontName: process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC',
  }) : undefined;

  const graph = buildCompositeFilterGraph({
    videoList: videos,
    videoInfos: infos,
    audioList: audios,
    width,
    height,
    fps,
    keepVideoAudio: params.keepVideoAudio,
    timelineCuts: params.timelineCuts,
    burnCaptions: !!script,
  });

  const inputArgs: string[] = [];
  videos.forEach((_, index) => {
    const trim = graph.videoTrimArgs[index];
    inputArgs.push(...LOCAL_MEDIA_ARGS, '-ss', String(trim.start), '-t', String(trim.dur), '-i', videoPaths[index]);
  });
  for (const input of audioPaths) inputArgs.push(...LOCAL_MEDIA_ARGS, '-i', input);

  const filename = outputName('composite', 'mp4');
  const output = path.join(outDir(params.projectRoot), filename);
  const args = [
    '-y',
    ...inputArgs,
    '-filter_complex', graph.filterComplex,
    '-map', '[vout]',
    ...(graph.hasAudio ? ['-map', graph.audioLabel, '-c:a', 'aac', '-ar', '48000'] : ['-an']),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-r', String(fps),
    '-movflags', '+faststart',
    script ? path.resolve(output) : output,
  ];
  const videoUrl = `/uploads/canvas/${filename}`;
  try {
    if (script) {
      // 只给 FFmpeg 子进程切换目录。滤镜只见固定文件名，盘符、引号、用户文案均不会进入滤镜参数。
      const dir = mkdtempSync(path.join(tmpdir(), 'dreamgrid-ass-'));
      try {
        writeFileSync(path.join(dir, 'captions.ass'), script, { encoding: 'utf8', mode: 0o600 });
        await runMediaProcess(FFMPEG, args, 1_800_000, signal, dir);
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    } else {
      await runMediaProcess(FFMPEG, args, 1_800_000, signal);
    }
    const outInfo = await probe(output, signal);
    signal.throwIfAborted();
    registerDerivedFile(videoUrl, params.access);
    return { videoUrl, durationSec: outInfo.duration, width: outInfo.width, height: outInfo.height,
      fps: outInfo.fps ?? fps, filePath: output };
  } catch (error) {
    rmSync(output, { force: true });
    throw error;
  }
}

export const postProductionTools = [
  {
    type: 'function' as const,
    function: {
      name: 'extract_video_frames',
      description: '仅用于多段视频续拍时提取首/尾帧并在画布新建参考图节点；禁止在视频质检、看片评价时调用（质检只用 view_video 或 frame_grid，不得往画布新增图片节点）。',
      parameters: {
        type: 'object',
        properties: {
          sourceVideoPath: { type: 'string', description: '/uploads/... video path' },
          frames: { type: 'string', enum: ['last', 'first', 'index'] },
          frameIndex: { type: 'number' },
        },
        required: ['sourceVideoPath'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'composite_video',
      description: '免费本地剪辑，无付费审批。legacy 传 videoList；save_project 保存工程后可继续检查或 export；export 按 projectNodeId 导出，若同时传 timelineSpec 则先保存。',
      parameters: {
        type: 'object',
        properties: {
          operation: { type: 'string', enum: ['legacy', 'save_project', 'export'], default: 'legacy' },
          projectNodeId: { type: 'string', description: '不填则用 timelineSpec 新建工程；更新已有工程须同时传 expectedRevision' },
          expectedRevision: { type: 'integer', minimum: 1 },
          title: { type: 'string' },
          width: { type: 'integer' }, height: { type: 'integer' }, fps: { type: 'number' },
          timelineSpec: {
            type: 'object', description: '完整工程。clips 顺序为剪入顺序，允许重复使用素材；负出入点相对片尾。',
            properties: {
              schemaVersion: { type: 'integer', minimum: 1, maximum: 1, description: '固定为 1' },
              width: { type: 'integer', minimum: 2, multipleOf: 2 }, height: { type: 'integer', minimum: 2, multipleOf: 2 },
              fps: { type: 'number', minimum: 15, maximum: 60 }, keepVideoAudio: { type: 'boolean' },
              clips: { type: 'array', items: { type: 'object', properties: {
                clipId: { type: 'string' }, sourceNodeId: { type: 'string' },
                inSec: { type: 'number' }, outSec: { type: 'number' }, audioOffsetSec: { type: 'number' },
                volume: { type: 'number' }, decibel: { type: 'number' }, fadeInSec: { type: 'number' }, fadeOutSec: { type: 'number' },
              }, required: ['clipId', 'sourceNodeId', 'inSec'] } },
              audioTracks: { type: 'array', items: { type: 'object', description: 'sourceNodeId 或已授权 sourcePath 二选一', properties: {
                trackId: { type: 'string' }, sourceNodeId: { type: 'string' }, sourcePath: { type: 'string' },
                role: { type: 'string', enum: ['bgm', 'voice', 'sfx'] }, startTime: { type: 'number' },
                sourceStartSec: { type: 'number' }, sourceEndSec: { type: 'number' },
                volume: { type: 'number' }, decibel: { type: 'number' }, fadeInSec: { type: 'number' }, fadeOutSec: { type: 'number' },
              }, required: ['trackId', 'role', 'startTime'] } },
              captions: { type: 'array', description: '成片轴字幕，导出时硬烧录。', items: { type: 'object', properties: {
                id: { type: 'string' }, text: { type: 'string', minLength: 1, maxLength: 300 },
                secondaryText: { type: 'string', maxLength: 300 },
                startSec: { type: 'number', minimum: 0 }, endSec: { type: 'number', description: '须大于 startSec' },
                position: { type: 'string', enum: ['bottom', 'center', 'top'] },
                style: { type: 'string', enum: ['standard', 'title', 'bilingual', 'outline'] },
              }, required: ['id', 'text', 'startSec', 'endSec'] } },
            }, required: ['schemaVersion', 'clips'],
          },
          videoList: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sourceVideoPath: { type: 'string' },
                startPosition: { type: 'number', description: '单条源视频内部的裁入起点秒数（FFmpeg -ss），不是成片时间轴位置；完整顺序拼接每段必须省略或填 0。' },
                endPosition: { type: 'number', description: '单条源视频内部的裁出终点秒数，省略表示到源片结尾。' },
                volume: { type: 'number', description: '线性音量倍数（0 为静音，1 为原声）' },
                decibel: { type: 'number', description: '音量 dB 增益（范围 -60 到 20，优先于默认 volume）' },
                audioOffsetSec: { type: 'number', description: '该段原声相对画面时间轴的偏移秒（正延后 / 负提前，用于 J/L-cut）' },
                fadeInSec: { type: 'number', description: '原声淡入时长（秒）' },
                fadeOutSec: { type: 'number', description: '原声淡出时长（秒）' },
              },
              required: ['sourceVideoPath'],
            },
          },
          reuseNodeId: { type: 'string', description: 'Existing video node id to update in place instead of creating a new node' },
          keepVideoAudio: { type: 'boolean', description: '是否保留并混入各段视频原声（默认 true；即使传入 audioList 也会保留视频原声并与外挂音轨混音）' },
          audioList: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sourceAudioPath: { type: 'string' },
                startTime: { type: 'number', description: '成片时间轴入点秒数（用于精确错位与 J/L-cut）' },
                endTime: { type: 'number', description: '成片时间轴出点秒数（兼容旧参数；未传 sourceStartSec/sourceEndSec 时按 endTime - startTime 裁切）' },
                sourceStartSec: { type: 'number', description: '源音频内部裁切起点（秒，与 startTime 解耦）' },
                sourceEndSec: { type: 'number', description: '源音频内部裁切终点（秒，与 startTime 解耦）' },
                volume: { type: 'number', description: '线性音量倍数（0 为静音，1 为原声）' },
                decibel: { type: 'number', description: '音量 dB 增益（范围 -60 到 20，例如 BGM -12~-18、SFX -6~-10）' },
                fadeInSec: { type: 'number', description: '音轨淡入时长（秒）' },
                fadeOutSec: { type: 'number', description: '音轨淡出时长（秒）' },
              },
              required: ['sourceAudioPath'],
            },
          },
        },
      },
    },
  },
];
