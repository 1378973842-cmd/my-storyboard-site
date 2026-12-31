/** Shared by the editor, Live tools and the server. Never resolve models by substring. */
export interface VideoCapability {
  id: string;
  label: string;
  family: 'hailuo' | 'spark' | 'seedance' | 'happywan' | 'kling';
  mentionSyntax?: 'seedance' | 'happywan';
  aliases: string[];
  min: number;
  max: number;
  smart?: '-1' | 'auto';
  resolutions: string[];
  defaultResolution: string;
  ratios: string[];
  maxImages: number;
  maxVideos: number;
  maxAudios: number;
  minClipSeconds?: number;
  maxTotalSeconds?: number; // independent video and audio budgets
  modes?: readonly string[];
  audio: boolean; // 是否允许用户切换生成声音，不能用来判断成品有没有音轨。
  audioMayBePresent?: boolean; // 无开关但供应商可能返回有声视频。
  returnLastFrame: boolean;
  frameRoles?: boolean;
  hdr?: boolean;
  inputVideoBilledPerSecond?: boolean;
  previewUpgrade?: { sourceResolutions: string[]; targetResolutions: string[]; validDays: number };
}

const ratios = ['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
const sparkSizes = ['480p', '720p', 'native1080p', 'native4k', '1080p', '2k', '4k'];
const legacy = {
  ratios, max: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, returnLastFrame: false,
};
const globalSeed = {
  family: 'seedance', mentionSyntax: 'seedance', min: 4, max: 30, smart: '-1', ratios, defaultResolution: '720p',
  maxImages: 30, maxVideos: 10, maxAudios: 10, minClipSeconds: 2, maxTotalSeconds: 30,
  modes: ['auto', 'reference', 'edit', 'extend'], audio: true, returnLastFrame: true,
} as const;
const wan = {
  family: 'happywan', mentionSyntax: 'happywan', min: 2, max: 45, smart: 'auto', ratios, defaultResolution: '720p',
  maxImages: 50, maxVideos: 10, maxAudios: 10, minClipSeconds: 2, maxTotalSeconds: 45,
  modes: ['reference', 'edit', 'extend', 'auto'], audio: true, returnLastFrame: true,
  inputVideoBilledPerSecond: true,
} as const;

export const VIDEO_MODELS: VideoCapability[] = [
  { ...legacy, id: 'hailuo-h3', family: 'hailuo', label: '海螺 H3',
    // RunningHub multimodal-to-video 的 audioUrls 是参考输入，无静音开关；实测可返回有声 AAC。
    aliases: ['minimax-hailuo-h3', 'hailuo-h3-multimodal'], min: 5, audio: false, audioMayBePresent: true,
    resolutions: ['768P', '2K'], defaultResolution: '768P' },
  { ...legacy, id: 'seedance-2.0', family: 'spark', mentionSyntax: 'seedance', label: 'Seedance 2.0',
    aliases: ['seedance-2', 'seedance2.0', 'sparkvideo-2.0', 'spark-video-2.0'], min: 4,
    resolutions: sparkSizes, defaultResolution: '720p', audio: true },
  { ...globalSeed, id: 'seedance-2.5-global', label: 'Seedance 2.5 Global', aliases: ['seedance-2.5'],
    resolutions: sparkSizes, previewUpgrade: { sourceResolutions: ['480p'], targetResolutions: ['native1080p', 'native4k'], validDays: 7 } },
  { ...globalSeed, id: 'seedance-2.6-global', label: 'Seedance 2.6 Global', aliases: ['seedance-2.6'],
    resolutions: ['720p', 'native1080p', 'native4k', '1080p', '4k'] },
  { ...globalSeed, id: 'seedance-2.6-flash-global', label: 'Seedance 2.6 Flash', aliases: [],
    resolutions: ['720p', 'native1080p'], maxImages: 10, maxVideos: 5, maxAudios: 5 },
  { ...wan, id: 'happywan-standard', label: 'HappyWan Standard', aliases: ['万相 3.0'],
    resolutions: ['480p', '720p', '1080p'] },
  { ...wan, id: 'happywan-prime', label: 'HappyWan Prime', aliases: ['万相 3.0 旗舰'],
    resolutions: ['480p', '720p', '1080p', '4k'], hdr: true },
  { id: 'kling-4.5-preview', label: '可灵 4.5 Preview', aliases: ['kling-v4.5-preview'],
    family: 'kling', min: 3, max: 45, smart: 'auto', ratios, defaultResolution: '1080p',
    resolutions: ['480p', '1080p'], maxImages: 2, maxVideos: 0, maxAudios: 0,
    audio: false, returnLastFrame: false, frameRoles: true,
    previewUpgrade: { sourceResolutions: ['480p'], targetResolutions: ['1080p'], validDays: 14 } },
];

const key = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
const index = new Map(VIDEO_MODELS.flatMap(m => [m.id, m.label, ...m.aliases].map(k => [key(k), m] as const)));
export function videoCapability(model: unknown) { return index.get(key(model)); }

export function videoRatios(c: VideoCapability, resolution: string, mode?: string) {
  if ((c.family === 'happywan' || c.family === 'seedance') && (mode === 'edit' || mode === 'extend')) return ['adaptive'];
  return c.hdr && resolution === '4k' ? [...c.ratios, 'UHD', 'DCI'] : c.ratios;
}

export interface VideoOptions {
  duration?: number | string;
  resolution?: string;
  aspectRatio?: string;
  referenceTaskType?: string;
  omniReferenceTaskType?: string;
  dynamicRange?: string;
  outputFormat?: string;
  bitrateMode?: string;
  draft?: boolean;
  returnLastFrame?: boolean;
  conversionSlots?: string[];
  seed?: number;
}

export function videoIssue(c: VideoCapability, p: VideoOptions, counts?: { images: number; videos: number; audios: number }): string {
  if (counts) {
    for (const [label, actual, limit] of [
      ['图片', counts.images, c.maxImages], ['视频', counts.videos, c.maxVideos], ['音频', counts.audios, c.maxAudios],
    ] as const) if (actual > limit) return `${c.label} 最多支持 ${limit} 个参考${label}，当前 ${actual} 个`;
  }
  const resolution = p.resolution ?? c.defaultResolution;
  if (!c.resolutions.includes(resolution)) return `${c.label} 分辨率仅支持 ${c.resolutions.join(' / ')}`;
  const duration = String(p.duration ?? 5);
  if (duration !== c.smart && (!Number.isInteger(Number(duration)) || Number(duration) < c.min || Number(duration) > c.max))
    return `${c.label} 时长须为 ${c.min}–${c.max} 秒${c.smart ? ' 或智能' : ''}`;
  const mode = c.family === 'happywan' ? p.referenceTaskType : p.omniReferenceTaskType;
  if (mode && !c.modes?.includes(mode)) return '不支持当前视频任务模式';
  if (mode === 'edit' && duration !== c.smart) return `${c.label} 编辑模式必须使用智能时长`;
  if (counts && (mode === 'edit' || mode === 'extend') && !counts.videos)
    return '编辑或续写需要连接参考视频';
  if (!videoRatios(c, resolution, mode).includes(p.aspectRatio ?? 'adaptive')) return '当前模式或分辨率不支持此画幅';
  if (p.draft && (c.id !== 'seedance-2.5-global' || resolution !== '480p')) return '仅 Seedance 2.5 Global 480p 可开启样片';
  if (p.returnLastFrame && !c.returnLastFrame) return '当前模型不支持返回尾帧';
  if (p.dynamicRange && (!c.hdr || !['sdr', 'hdr'].includes(p.dynamicRange) || (p.dynamicRange === 'hdr' && resolution !== '4k')))
    return '仅 HappyWan Prime 4K 可开启 HDR';
  if (p.outputFormat && (!['mov', 'mp4'].includes(p.outputFormat) || (c.hdr && resolution === '4k' && p.outputFormat !== 'mp4')))
    return '输出格式须为 mp4 或 mov，HappyWan Prime 4K 仅支持 mp4';
  if (p.bitrateMode && !['standard', 'high'].includes(p.bitrateMode)) return '无效码率模式';
  return '';
}

export function clipDurationIssue(c: VideoCapability, seconds: number[], kind: string, mode?: string) {
  if (!c.maxTotalSeconds) return '';
  const editVideo = c.family === 'seedance' && mode === 'edit' && (kind === '视频' || kind === 'video');
  const min = editVideo ? 4 : c.minClipSeconds ?? 0;
  if (seconds.some(n => !Number.isFinite(n) || n <= 0 || n < min || n > c.maxTotalSeconds!))
    return `请检查参考${kind}时长，单段${min ? '至少 ' + min + ' 秒，' : ''}最多 ${c.maxTotalSeconds} 秒`;
  return seconds.reduce((a, b) => a + b, 0) > c.maxTotalSeconds ? `参考${kind}总时长不能超过 ${c.maxTotalSeconds} 秒` : '';
}
