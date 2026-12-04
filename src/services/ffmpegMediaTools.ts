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
};
export type AudioSegment = {
  sourceAudioPath: string;
  startTime?: number;
  endTime?: number;
  volume?: number;
};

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

export async function compositeVideos(params: {
  projectRoot: string;
  videoList: VideoSegment[];
  audioList?: AudioSegment[];
  width?: number;
  height?: number;
  fps?: number;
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
}): Promise<{ videoUrl: string; durationSec: number; width: number; height: number; filePath: string }> {
  await assertFfmpegAvailable();
  const videos = (params.videoList || []).filter((item) => item?.sourceVideoPath);
  if (!videos.length) throw new Error('videoList 不能为空');
  const infos = await Promise.all(videos.map((item) => probe(resolveUploadsMediaPath(params.projectRoot, item.sourceVideoPath))));
  const width = Math.max(2, Math.round(Number(params.width) || infos[0].width));
  const height = Math.max(2, Math.round(Number(params.height) || infos[0].height));
  const fps = Math.max(1, Math.round(Number(params.fps) || 30));

  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const concatLabels: string[] = [];
  const videoDur: number[] = [];
  videos.forEach((item, index) => {
    const info = infos[index];
    const start = Number.isFinite(Number(item.startPosition))
      ? (Number(item.startPosition) < 0 ? Math.max(0, info.duration + Number(item.startPosition)) : Number(item.startPosition))
      : 0;
    const end = Number.isFinite(Number(item.endPosition))
      ? Math.max(start, Number(item.endPosition))
      : info.duration;
    const dur = Math.max(0.1, end - start);
    videoDur.push(dur);
    inputArgs.push('-ss', String(start), '-t', String(dur), '-i', resolveUploadsMediaPath(params.projectRoot, item.sourceVideoPath));
    filterParts.push(
      `[${index}:v]trim=start=0:end=${dur.toFixed(3)},setpts=PTS-STARTPTS,` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${index}]`,
    );
    concatLabels.push(`[v${index}]`);
  });
  filterParts.push(`${concatLabels.join('')}concat=n=${videos.length}:v=1:a=0[vout]`);

  let audioLabel = '';
  const audioInputs: string[] = [];
  const audioFilters: string[] = [];
  const audioMixLabels: string[] = [];
  let audioIndex = videos.length;
  if (Array.isArray(params.audioList) && params.audioList.length) {
    for (const audio of params.audioList) {
      const input = resolveUploadsMediaPath(params.projectRoot, audio.sourceAudioPath);
      inputArgs.push('-i', input);
      const start = Math.max(0, Number(audio.startTime) || 0);
      const end = Number(audio.endTime);
      const trim = Number.isFinite(end) && end > start ? `,atrim=start=${start}:end=${end}` : '';
      const delay = start > 0 ? `,adelay=${Math.round(start * 1000)}|${Math.round(start * 1000)}` : '';
      const volume = Number.isFinite(Number(audio.volume)) ? Number(audio.volume) : 1;
      audioFilters.push(`[${audioIndex}:a]${trim.replace(/^,/, '')}${delay},volume=${volume}[a${audioIndex}]`);
      audioMixLabels.push(`[a${audioIndex}]`);
      audioInputs.push(input);
      audioIndex += 1;
    }
  }
  if (!audioMixLabels.length) {
    // 至少保留视频原声，避免拼出无声成片；用户显式 volume=0 时仍可静音。
    const firstHasAudio = infos.some((info) => info.hasAudio);
    if (firstHasAudio) {
      filterParts.push(`[0:a]volume=${Number.isFinite(Number(videos[0].volume)) ? Number(videos[0].volume) : 1}[aout]`);
      audioLabel = '[aout]';
    }
  } else {
    audioFilters.push(`${audioMixLabels.join('')}amix=inputs=${audioMixLabels.length}:duration=longest:dropout_transition=0,volume=1[aout]`);
    audioLabel = '[aout]';
  }
  if (audioFilters.length) filterParts.push(...audioFilters);

  const filename = outputName('composite', 'mp4');
  const output = path.join(outDir(params.projectRoot), filename);
  const args = [
    '-y',
    ...inputArgs,
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    ...(audioLabel ? ['-map', audioLabel, '-c:a', 'aac', '-ar', '48000'] : ['-an']),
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
                startPosition: { type: 'number' },
                endPosition: { type: 'number' },
                volume: { type: 'number' },
              },
              required: ['sourceVideoPath'],
            },
          },
          reuseNodeId: { type: 'string', description: 'Existing video node id to update in place instead of creating a new node' },
          audioList: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sourceAudioPath: { type: 'string' },
                startTime: { type: 'number' },
                endTime: { type: 'number' },
                volume: { type: 'number' },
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
