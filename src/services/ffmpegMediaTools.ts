import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mediaDeadline, runFfmpegTask, runMediaProcess } from '../features/canvas-agent/server/mediaTaskQueue.js';
import { canAccessUploadPath, recordFileOwnership } from './canvasGenerations.js';
import { assertMediaRead } from './resourceAccess.js';
import { captionLayout, normalizeTimelineCaptions, timelineSourceRange, type TimelineCaption } from '../lib/timelineSpec.js';

const require = createRequire(import.meta.url);
const ffmpegStatic = require('ffmpeg-static') as string | null;
const ffprobeStatic = require('ffprobe-static') as { path?: string };

export const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg';
export const FFPROBE = process.env.FFPROBE_PATH || ffprobeStatic?.path || 'ffprobe';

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
  separateOriginalAudio?: boolean;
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

/** 仅回收本次新分配且尚未写入画布的独立文件。 */
export function discardDerivedVideo(result: {filePath: string; videoUrl: string}, access: MediaAccess) {
  rmSync(result.filePath, { force: true });
  access.db?.prepare('DELETE FROM file_ownership WHERE relative_path = ? AND user_id = ?').run(result.videoUrl, access.userId);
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

export function probeLocalVideo(file: string, signal?: AbortSignal) {
  return runFfmpegTask(() => probe(file, signal), { signal });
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
  frames?: 'last' | 'first' | 'index' | 'at_sec';
  frameIndex?: number;
  atSec?: number;
  boundary?: 'at' | 'before';
};

// 两条工具入口统一解析，不能把定点抽帧静默降级为尾帧。
export function frameSelection(args: Record<string, unknown>): Pick<ExtractOptions, 'frames' | 'frameIndex' | 'atSec' | 'boundary'> {
  const frames = args.frames === 'first' || args.frames === 'index' || args.frames === 'at_sec' ? args.frames : 'last';
  if (frames !== 'at_sec') return { frames, frameIndex: Number(args.frameIndex) || 0 };
  if (typeof args.atSec !== 'number' || !Number.isFinite(args.atSec) || args.atSec < 0) throw new Error('at_sec 需要非负秒数 atSec');
  if (args.boundary !== undefined && args.boundary !== 'at' && args.boundary !== 'before') throw new Error('boundary 仅支持 at 或 before');
  return { frames, atSec: args.atSec, boundary: args.boundary === 'before' ? 'before' : 'at' };
}

/** 按解码后的显示顺序选帧。用整数时间戳与流时基换算，避免平均帧率和小数秒舍入误判切点。 */
async function locateFrame(input: string, atSec: number | undefined, before: boolean, signal: AbortSignal) {
  const stdout = await runMediaProcess(FFPROBE, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp:stream=time_base,start_pts',
    '-of', 'json', ...LOCAL_MEDIA_ARGS, input,
  ], 120_000, signal);
  const { frames, streams } = JSON.parse(stdout) as {
    frames: { best_effort_timestamp?: number }[];
    streams: { time_base: string; start_pts?: number }[];
  };
  if (!frames?.length) throw new Error('未探测到可解码的视频帧');
  if (atSec === undefined) return frames.length - 1;
  const [num, den] = streams[0].time_base.split('/').map(Number);
  const origin = streams[0].start_pts ?? frames[0].best_effort_timestamp;
  if (!(num > 0 && den > 0) || !Number.isSafeInteger(origin)) throw new Error('无法确定视频时间基准');
  let index = -1;
  for (const [i, frame] of frames.entries()) {
    const pts = frame.best_effort_timestamp;
    if (!Number.isSafeInteger(pts)) throw new Error('缺少可靠的帧时间戳');
    const time = (pts! - origin!) * num / den;
    if (time >= atSec) {
      if (!before) return i;
      break;
    }
    index = i;
  }
  if (before && index >= 0) return index;
  throw new Error('指定边界没有可用帧，请核对 atSec 和 boundary');
}

export function extractVideoFrame(params: ExtractOptions) {
  const signal = mediaDeadline(params.access.signal, 180_000);
  return runFfmpegTask(() => extractVideoFrameUnlocked(params, signal), { signal });
}

async function extractVideoFrameUnlocked(params: ExtractOptions, signal: AbortSignal) {
  const input = resolveUploadsMediaPath(params.projectRoot, params.sourceVideoPath, params.access);
  await assertFfmpegAvailable(signal);
  const info = await probe(input, signal);
  const { frames: mode, frameIndex, atSec, boundary } = frameSelection(params);
  let index = mode === 'first' ? 0 : Math.max(0, Math.floor(frameIndex || 0));
  let tailFallback = false;
  if (mode === 'last' || mode === 'at_sec') {
    try {
      index = await locateFrame(input, atSec, boundary === 'before', signal);
    } catch (error) {
      signal.throwIfAborted();
      if (mode !== 'last') throw error;
      // 帧表过大或不可读时，解码尾窗至 EOF，单图覆盖保留最后一帧。
      tailFallback = true;
    }
  }
  const filename = outputName('frame', 'png');
  const output = path.join(outDir(params.projectRoot), filename);
  const args = ['-y', ...LOCAL_MEDIA_ARGS];
  if (tailFallback) args.push('-ss', String(Math.max(0, info.duration - 1)));
  args.push('-i', input, '-map', '0:v:0');
  if (tailFallback) args.push('-vsync', '0', '-update', '1');
  else {
    if (index) args.push('-vf', `select=eq(n\\,${index})`, '-vsync', '0');
    args.push('-frames:v', '1');
  }
  args.push('-q:v', '2', output);
  const label = mode === 'first' ? '首帧参考' : mode === 'last' ? '尾帧参考' : '定格帧参考';
  const title = label + ' · ' + (params.sourceVideoPath.split('/').pop() || 'video');
  const imageUrl = `/uploads/canvas/${filename}`;
  try {
    await runMediaProcess(FFMPEG, args, 180_000, signal);
    signal.throwIfAborted();
    if (!statSync(output).size) throw new Error('未提取到可用帧');
    registerDerivedFile(imageUrl, params.access);
    return { imageUrl, width: info.width, height: info.height, filePath: output, title };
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

function assLine(text: string) {
  // libass 仍会识别双反斜线后的 N/n/h，用零宽分隔符保留字面反斜线。
  return text.replace(/[\\{}]/g, ch => ch === '\\' ? '\\\u200b' : '\\' + ch);
}

export function buildAssSubtitleScript(captions: readonly TimelineCaption[], width: number, height: number,
  options: { fontName?: 'Microsoft YaHei' | 'SimHei' | 'Noto Sans CJK SC' } = {}) {
  if (![width, height].every(v => Number.isSafeInteger(v) && v >= 2)) throw new RangeError('字幕分辨率无效');
  const font = options.fontName ?? 'Microsoft YaHei';
  if (!['Microsoft YaHei', 'SimHei', 'Noto Sans CJK SC'].includes(font)) throw new TypeError('字幕字体无效');
  const { sizes, margin, vertical, measure } = captionLayout(width, height);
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
    const { px, sub, main, second } = measure(c);
    const scale = px === sizes[style] ? '' : '\\fs' + px + '\\bord' + Math.max(0.5, px * 0.05).toFixed(2);
    let text = '{\\an' + align + scale + '}' + main.map(assLine).join('\\N');
    if (second.length) text += '\\N{\\fs' + sub + '\\1c&HDFDFDF&}' + second.map(assLine).join('\\N');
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
      const audioIndex = input.separateOriginalAudio ? videos.length + audios.length + index : index;
      audioFilters.push(`[${audioIndex}:a]${steps.join(',')}[va${index}]`);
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

// 仅服务端可注入。原片提供时间基准和原声，替代文件只提供画面。
export type PrepareVideoTracks = (sources: string[], signal: AbortSignal) => Promise<string[]>;

type CompositeOptions = {
  prepareVideoTracks?: PrepareVideoTracks;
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
  if (!params.prepareVideoTracks) {
    return runFfmpegTask(() => compositeVideosUnlocked(params, signal), { signal, lane: 'compose' });
  }

  // 等待云端任务期间释放本地合成队列，避免一单挡住全部本地导出。
  const prepare = params.prepareVideoTracks;
  return runFfmpegTask(() => planComposite(params, signal), { signal }).then(async plan => {
    const clean = await prepare(plan.videos.map(v => v.sourceVideoPath), signal);
    return runFfmpegTask(() => compositeVideosUnlocked(params, signal, plan, clean), { signal, lane: 'compose' });
  });
}

async function planComposite(params: CompositeOptions, signal: AbortSignal) {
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
    separateOriginalAudio: !!params.prepareVideoTracks,
  });

  return { videos, audios, videoPaths, audioPaths, graph, infos, fps, script };
}

async function compositeVideosUnlocked(params: CompositeOptions, signal: AbortSignal,
  plan?: Awaited<ReturnType<typeof planComposite>>, clean?: string[]) {
  plan ??= await planComposite(params, signal);
  const { videos, audios, videoPaths, audioPaths, graph, infos, fps, script } = plan;
  let pictures = videoPaths;
  if (clean) {
    // 等待上游后重新验证原片与附加音轨的权限和物理路径。
    for (const v of videos) resolveUploadsMediaPath(params.projectRoot, v.sourceVideoPath, params.access);
    for (const a of audios) resolveUploadsMediaPath(params.projectRoot, a.sourceAudioPath, params.access);
    if (clean.length !== videos.length) throw new Error('净画面数量与剪辑片段不符');
    pictures = clean.map(url => resolveUploadsMediaPath(params.projectRoot, url, params.access));
    for (const [i, file] of pictures.entries()) {
      const cleanInfo = await probe(file, signal);
      if (Math.abs(cleanInfo.duration - infos[i].duration) > Math.max(0.05, 1 / (infos[i].fps || fps))) {
        throw new Error('净画面时长与原片不符，无法对齐原声');
      }
    }
  }
  const inputArgs: string[] = [];
  const appendTrack = (file: string, index: number) => {
    const trim = graph.videoTrimArgs[index];
    inputArgs.push(...LOCAL_MEDIA_ARGS, '-ss', String(trim.start), '-t', String(trim.dur), '-i', file);
  };
  pictures.forEach(appendTrack);
  for (const input of audioPaths) inputArgs.push(...LOCAL_MEDIA_ARGS, '-i', input);
  if (clean && params.keepVideoAudio !== false) videoPaths.forEach(appendTrack);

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
      fps: outInfo.fps ?? fps, filePath: output,
      ...(params.timelineCuts ? { sourceDurations: infos.map(info => info.duration) } : {}) };
  } catch (error) {
    rmSync(output, { force: true });
    throw error;
  }
}

const captionSchema = { type: 'array', description: '成片轴字幕，导出时硬烧录。', items: { type: 'object', properties: {
  id: { type: 'string' }, text: { type: 'string', minLength: 1, maxLength: 300 },
  secondaryText: { type: 'string', maxLength: 300 },
  startSec: { type: 'number', minimum: 0 }, endSec: { type: 'number', description: '须大于 startSec' },
  position: { type: 'string', enum: ['bottom', 'center', 'top'] },
  style: { type: 'string', enum: ['standard', 'title', 'bilingual', 'outline'] },
}, required: ['id', 'text', 'startSec', 'endSec'] } };

export const postProductionTools = [
  {
    type: 'function' as const,
    function: {
      name: 'extract_video_frames',
      description: '用于续拍或局部返修时提取边界帧并在画布新建参考图节点；禁止在视频质检、看片评价时调用（质检只用 view_video 或 frame_grid，不得往画布新增图片节点）。',
      parameters: {
        type: 'object',
        properties: {
          sourceVideoPath: { type: 'string', description: '/uploads/... video path' },
          frames: { type: 'string', enum: ['last', 'first', 'index', 'at_sec'] },
          atSec: { type: 'number', minimum: 0, description: 'at_sec 必填，源视频内部秒数' },
          boundary: { type: 'string', enum: ['at', 'before'], default: 'at', description: 'at 取时间戳大于等于 atSec 的第一帧，before 取严格早于 atSec 的最后一帧' },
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
      description: '默认免费本地剪辑。eraseSubtitles=true 优先复用同版净片，只有经用户授权才会将缺少净片的原片发往 RunningHub 付费擦除。首次将 2 段及以上画布视频合成正式成片，优先用 operation="export"、完整 timelineSpec 和顶层作品 title 建立可返修工程。已有工程局部返修先读取工程，再传 projectNodeId、expectedRevision 和 timelinePatch 导出，成功后原子写回。save_project 仅保存工程，legacy 传 videoList。',
      parameters: {
        type: 'object',
        properties: {
          operation: { type: 'string', enum: ['legacy', 'save_project', 'export'], default: 'legacy' },
          eraseSubtitles: { type: 'boolean', description: '默认 false。用户要求擦除硬字幕时设为 true，优先复用已有净片。未命中时须由服务端确认本次付费授权，按原片全长计费，每个不同源视频一次，保留原声。收到 ERASE_AUTH_REQUIRED 后等待用户确认，不自行申请或重发。同轮失败或超时禁止自动重试；仅在用户明确确认已核查上游状态并再次授权后，方可在新一轮显式发起。仅 legacy/export。' },
          erasedVideoUrl: { type: 'string', description: '单源复用已返回的净画面，仍传原片以保留声音。不要再设 eraseSubtitles=true。' },
          captions: { ...captionSchema, description: 'legacy 成片轴字幕。工程导出请用 timelineSpec.captions。' },
          startSec: { type: 'number', description: 'legacy 单段源内裁入秒数。' },
          endSec: { type: 'number', description: 'legacy 单段源内裁出秒数。' },
          projectNodeId: { type: 'string', description: '不填则用 timelineSpec 新建工程；更新已有工程须同时传 expectedRevision' },
          expectedRevision: { type: 'integer', minimum: 1 },
          title: { type: 'string', description: '原地换镜重导时，仅在原工程和成片均为自动生成的版本名且新版画面或主题变化时，传顶层 title 同步新版名称。任一标题疑似手工命名或来源不明时，省略 title 保留原标题。' },
          width: { type: 'integer' }, height: { type: 'integer' }, fps: { type: 'number' },
          timelinePatch: {
            type: 'object',
            description: '仅 save_project/export 更新已有工程。必传 projectNodeId 和当前 expectedRevision，与 timelineSpec 互斥。replace_clip 按 clipId 整段替换，保留未指定的混音及原声偏移。replace_range 按成片半开区间替换，默认等时长。原音轨和字幕保持成片轴绝对时间。原地换镜重导按顶层 title 规则同步名称，不在补丁内传标题。',
            properties: {
              mode: { type: 'string', enum: ['replace_clip', 'replace_range'] },
              clipId: { type: 'string', description: 'replace_clip 必填' },
              outputStartSec: { type: 'number', minimum: 0, description: 'replace_range 必填，含起点' },
              outputEndSec: { type: 'number', minimum: 0, description: 'replace_range 必填，不含终点' },
              allowDurationChange: { type: 'boolean', default: false, description: '仅 replace_range，允许变长或缩短' },
              sourceNodeId: { type: 'string' }, inSec: { type: 'number', default: 0 }, outSec: { type: 'number' },
              audioOffsetSec: { type: 'number' }, volume: { type: 'number', minimum: 0 }, decibel: { type: 'number', minimum: -60, maximum: 20 },
              fadeInSec: { type: 'number', minimum: 0 }, fadeOutSec: { type: 'number', minimum: 0 },
            }, required: ['mode', 'sourceNodeId'],
          },
          timelineSpec: {
            type: 'object', description: '完整工程。首次多段导出省略 projectNodeId，用顶层 title 指定整体作品名。clips 顺序为剪入顺序，允许重复使用素材，负出入点相对片尾。',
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
              captions: captionSchema,
            }, required: ['schemaVersion', 'clips'],
          },
          videoList: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sourceVideoPath: { type: 'string' },
                startSec: { type: 'number', description: 'startPosition 的别名。' },
                endSec: { type: 'number', description: 'endPosition 的别名。' },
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
          reuseNodeId: { type: 'string', description: '仅 legacy 复用未绑定工程、未锁定且非输入的普通历史成片。保留用户手工命名，来源不明时省略 title。已绑定成片通过 projectNodeId 重导。' },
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
