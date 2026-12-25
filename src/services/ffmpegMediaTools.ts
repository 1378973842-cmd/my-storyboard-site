import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runFfmpegTask } from '../features/canvas-agent/server/mediaTaskQueue.js';

const execFile = promisify(execFileCb);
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

function uploadsRoot(projectRoot: string): string {
  return path.join(projectRoot, 'public', 'uploads');
}

export function resolveUploadsMediaPath(projectRoot: string, input: string): string {
  const text = String(input || '').trim();
  if (!text) throw new Error('媒体路径为空');
  if (text.startsWith('/uploads/')) {
    const abs = path.join(uploadsRoot(projectRoot), text.slice('/uploads/'.length));
    if (!existsSync(abs)) throw new Error(`本地媒体不存在：${text}`);
    return abs;
  }
  if (path.isAbsolute(text)) {
    if (!existsSync(text)) throw new Error(`本地媒体不存在：${text}`);
    return text;
  }
  throw new Error(`不支持的媒体路径：${text}`);
}

async function checkBinary(bin: string, label: string): Promise<void> {
  try {
    await execFile(bin, ['-version'], { timeout: 10_000, windowsHide: true });
  } catch {
    throw new Error(`${label} 不可用。请安装 FFmpeg（winget install Gyan.FFmpeg）或设置 FFMPEG_PATH / FFPROBE_PATH；当前路径：${bin}`);
  }
}

export async function assertFfmpegAvailable(): Promise<{ ffmpeg: string; ffprobe: string }> {
  await checkBinary(FFMPEG, 'ffmpeg');
  await checkBinary(FFPROBE, 'ffprobe');
  return { ffmpeg: FFMPEG, ffprobe: FFPROBE };
}

async function probe(input: string): Promise<{ duration: number; width: number; height: number; hasAudio: boolean }> {
  const { stdout } = await execFile(FFPROBE, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    input,
  ], { maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
  };
  const streams = data.streams || [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const duration = Number(data.format?.duration) || 0;
  if (!video || !duration) throw new Error('无法读取视频时长/画面信息');
  return {
    duration,
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
  };
}

function outDir(projectRoot: string): string {
  const dir = path.join(projectRoot, 'public', 'uploads', 'canvas');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function outputName(prefix: string, ext: string): string {
  return `${prefix}_${Math.random().toString(16).slice(2, 12)}_${Date.now()}.${ext}`;
}

export async function extractVideoFrame(params: {
  projectRoot: string;
  sourceVideoPath: string;
  frames?: 'last' | 'first' | 'index';
  frameIndex?: number;
}): Promise<{ imageUrl: string; width: number; height: number; filePath: string }> {
  return runFfmpegTask(() => extractVideoFrameUnlocked(params));
}

async function extractVideoFrameUnlocked(params: {
  projectRoot: string;
  sourceVideoPath: string;
  frames?: 'last' | 'first' | 'index';
  frameIndex?: number;
}): Promise<{ imageUrl: string; width: number; height: number; filePath: string }> {
  await assertFfmpegAvailable();
  const input = resolveUploadsMediaPath(params.projectRoot, params.sourceVideoPath);
  const info = await probe(input);
  const mode = params.frames || 'last';
  const index = Math.max(0, Math.floor(Number(params.frameIndex) || 0));
  const ext = 'png';
  const filename = outputName('frame', ext);
  const output = path.join(outDir(params.projectRoot), filename);
  const args = ['-y'];
  if (mode === 'last') {
    args.push('-sseof', '-0.1', '-i', input, '-frames:v', '1', '-q:v', '2');
  } else if (mode === 'first') {
    args.push('-i', input, '-frames:v', '1', '-q:v', '2');
  } else {
    args.push('-i', input, '-vf', `select=eq(n\\,${index})`, '-vsync', '0', '-frames:v', '1', '-q:v', '2');
  }
  args.push(output);
  await execFile(FFMPEG, args, { timeout: 180_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  return {
    imageUrl: `/uploads/canvas/${filename}`,
    width: info.width,
    height: info.height,
    filePath: output,
  };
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
    const start = Number.isFinite(Number(item.startPosition))
      ? (Number(item.startPosition) < 0 ? Math.max(0, info.duration + Number(item.startPosition)) : Number(item.startPosition))
      : 0;
    const end = Number.isFinite(Number(item.endPosition))
      ? Math.min(info.duration, Math.max(start, Number(item.endPosition)))
      : info.duration;
    // 普通拼接由 timelineCursor 自动排段。容纳源片帧率造成的标称秒数偏差。
    const timelineOffset = index > 0 && item.endPosition == null
      && Math.abs(start - timelineCursor) <= 0.25 && videoTrimArgs.every(clip => clip.start === 0);
    if (Number(item.startPosition) > 0 && (end - start < 0.5 || start >= info.duration - 0.5 || timelineOffset)) {
      throw new Error(`第 ${index + 1} 段源片长 ${info.duration}s，startPosition=${start} 会截掉源片内容。`
        + 'startPosition 是源片内部裁入点，不是成片时间轴位置。完整顺序拼接请每段省略 startPosition 或设为 0 后重试；有意裁剪请明确源片起止秒数。');
    }
    const dur = Math.max(0.1, end - start);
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
  filterParts.push(`${concatLabels.join('')}concat=n=${videos.length}:v=1:a=0[vout]`);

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
      if (delayMs > 0) steps.push(`adelay=${delayMs}|${delayMs}`);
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
  if (audioMixLabels.length === 1) {
    audioFilters.push(`${audioMixLabels[0]}anull[aout]`);
    audioLabel = '[aout]';
  } else if (audioMixLabels.length > 1) {
    audioFilters.push(`${audioMixLabels.join('')}amix=inputs=${audioMixLabels.length}:duration=longest:dropout_transition=0:normalize=0[aout]`);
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

export async function compositeVideos(params: {
  projectRoot: string;
  videoList: VideoSegment[];
  audioList?: AudioSegment[];
  width?: number;
  height?: number;
  fps?: number;
  keepVideoAudio?: boolean;
}): Promise<{ videoUrl: string; durationSec: number; width: number; height: number; filePath: string }> {
  return runFfmpegTask(() => compositeVideosUnlocked(params));
}

async function compositeVideosUnlocked(params: {
  projectRoot: string;
  videoList: VideoSegment[];
  audioList?: AudioSegment[];
  width?: number;
  height?: number;
  fps?: number;
  keepVideoAudio?: boolean;
}): Promise<{ videoUrl: string; durationSec: number; width: number; height: number; filePath: string }> {
  await assertFfmpegAvailable();
  const videos = (params.videoList || []).filter((item) => item?.sourceVideoPath);
  if (!videos.length) throw new Error('videoList 不能为空');
  const videoPaths = videos.map((item) => resolveUploadsMediaPath(params.projectRoot, item.sourceVideoPath));
  const infos = await Promise.all(videoPaths.map((p) => probe(p)));
  const width = Math.max(2, Math.round(Number(params.width) || infos[0].width));
  const height = Math.max(2, Math.round(Number(params.height) || infos[0].height));
  const fps = Math.max(1, Math.round(Number(params.fps) || 30));

  const audios = (params.audioList || []).filter((item) => item?.sourceAudioPath);
  const graph = buildCompositeFilterGraph({
    videoList: videos,
    videoInfos: infos,
    audioList: audios,
    width,
    height,
    fps,
    keepVideoAudio: params.keepVideoAudio,
  });

  const inputArgs: string[] = [];
  videos.forEach((_, index) => {
    const trim = graph.videoTrimArgs[index];
    inputArgs.push('-ss', String(trim.start), '-t', String(trim.dur), '-i', videoPaths[index]);
  });
  for (const audio of audios) {
    inputArgs.push('-i', resolveUploadsMediaPath(params.projectRoot, audio.sourceAudioPath));
  }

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
    output,
  ];
  await execFile(FFMPEG, args, { timeout: 1_800_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const outInfo = await probe(output);
  return {
    videoUrl: `/uploads/canvas/${filename}`,
    durationSec: outInfo.duration,
    width: outInfo.width,
    height: outInfo.height,
    filePath: output,
  };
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
      description: 'Composite/trim/mix videos locally with FFmpeg. Free, no paid approval.',
      parameters: {
        type: 'object',
        properties: {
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
        required: ['videoList'],
      },
    },
  },
];
