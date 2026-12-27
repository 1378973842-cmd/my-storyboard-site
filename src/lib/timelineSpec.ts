import { v5 as uuidv5 } from 'uuid';

type Mix = { volume?: number; decibel?: number; fadeInSec?: number; fadeOutSec?: number };
export type TimelineClip = Mix & {
  clipId: string; sourceNodeId: string; inSec: number; outSec?: number; audioOffsetSec?: number;
};
export type TimelineAudioTrack = Mix & {
  trackId: string; role: 'bgm' | 'voice' | 'sfx'; startTime: number;
  sourceStartSec?: number; sourceEndSec?: number;
} & ({ sourceNodeId: string; sourcePath?: never } | { sourcePath: string; sourceNodeId?: never });

// 连线只表示依赖。剪入顺序和重复使用由 clips 决定，不能从边或去重后的源 ID 反推。
export type TimelineSpec = {
  schemaVersion: 1; width?: number; height?: number; fps?: number; keepVideoAudio?: boolean;
  clips: TimelineClip[]; audioTracks: TimelineAudioTrack[];
};
export type TimelineProject = {
  id: string; type: 'timeline'; title: string; revision: number; timelineSpec: TimelineSpec; outputNodeId?: string;
};
export type TimelineOutput = {
  id: string; type: 'video'; model: 'ffmpeg'; noGenConsole: true;
  sourceTimelineId: string; exportedRevision?: number; exportDigest?: string;
};

function invalid(field: string): never {
  throw new TypeError('TimelineSpec v1 参数无效：' + field);
}

function fields(value: unknown, keys: string[], name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) invalid(name);
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(name + '.' + key);
  return value as Record<string, unknown>;
}

function id(value: unknown, key: string, seen?: Set<string>) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()
    || /[\s/\\?#]/.test(value) || /^(blob|data|file):/i.test(value) || seen?.has(value)) invalid(key);
  seen?.add(value);
  return value;
}

function num(value: unknown, key: string, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) invalid(key);
  return value;
}

// 异号出入点依赖素材实长，留给导出前的 probe 判断。负数始终相对源素材结尾。
function range(start: number, end: unknown, key: string) {
  if (end === undefined) return {};
  const stop = num(end, key);
  if (!stop || ((start < 0) === (stop < 0) && stop <= start)) invalid(key);
  return { [key]: stop };
}

const mixKeys = ['volume', 'decibel', 'fadeInSec', 'fadeOutSec'];
function mix(raw: Record<string, unknown>) {
  const result: Mix = { volume: raw.volume === undefined ? 1 : num(raw.volume, 'volume', 0) };
  if (raw.decibel !== undefined) result.decibel = num(raw.decibel, 'decibel', -60, 20);
  for (const key of ['fadeInSec', 'fadeOutSec'] as const) {
    if (raw[key] !== undefined) result[key] = num(raw[key], key, 0);
  }
  return result;
}

/** 空 clips 可保存为空工程。按固定字段顺序重建纯 JSON，拒绝未知参数和运行时对象。 */
export function normalizeTimelineSpec(value: unknown): TimelineSpec {
  const raw = fields(value, ['schemaVersion', 'width', 'height', 'fps', 'keepVideoAudio', 'clips', 'audioTracks'], 'spec');
  if (raw.schemaVersion !== 1) invalid('schemaVersion');
  if (!Array.isArray(raw.clips)) invalid('clips');
  const tracks = raw.audioTracks === undefined ? [] : raw.audioTracks;
  if (!Array.isArray(tracks)) invalid('audioTracks');
  const keepVideoAudio = raw.keepVideoAudio === undefined ? true : raw.keepVideoAudio;
  if (typeof keepVideoAudio !== 'boolean') invalid('keepVideoAudio');
  const dims: Pick<TimelineSpec, 'width' | 'height'> = {};
  for (const key of ['width', 'height'] as const) {
    if (raw[key] === undefined) continue;
    const size = num(raw[key], key, 2);
    if (!Number.isSafeInteger(size) || size % 2) invalid(key);
    dims[key] = size;
  }
  const clipIds = new Set<string>(), trackIds = new Set<string>();
  return {
    schemaVersion: 1, ...dims, fps: raw.fps === undefined ? 30 : num(raw.fps, 'fps', 15, 60), keepVideoAudio,
    clips: Array.from(raw.clips, entry => {
      const c = fields(entry, ['clipId', 'sourceNodeId', 'inSec', 'outSec', 'audioOffsetSec', ...mixKeys], 'clip');
      const inSec = num(c.inSec, 'inSec');
      return {
        clipId: id(c.clipId, 'clipId', clipIds), sourceNodeId: id(c.sourceNodeId, 'sourceNodeId'),
        inSec, ...range(inSec, c.outSec, 'outSec'), ...mix(c),
        ...(c.audioOffsetSec === undefined ? {} : { audioOffsetSec: num(c.audioOffsetSec, 'audioOffsetSec') }),
      };
    }),
    audioTracks: Array.from(tracks, (entry): TimelineAudioTrack => {
      const t = fields(entry, ['trackId', 'sourceNodeId', 'sourcePath', 'role', 'startTime', 'sourceStartSec', 'sourceEndSec', ...mixKeys], 'track');
      if (t.role !== 'bgm' && t.role !== 'voice' && t.role !== 'sfx') invalid('role');
      const sourceStartSec = t.sourceStartSec === undefined ? 0 : num(t.sourceStartSec, 'sourceStartSec', 0);
      if (t.sourceEndSec !== undefined) num(t.sourceEndSec, 'sourceEndSec', 0);
      const track = {
        trackId: id(t.trackId, 'trackId', trackIds), role: t.role as TimelineAudioTrack['role'],
        startTime: num(t.startTime, 'startTime', 0), sourceStartSec,
        ...range(sourceStartSec, t.sourceEndSec, 'sourceEndSec'), ...mix(t),
      };
      if (t.sourcePath === undefined) return { ...track, sourceNodeId: id(t.sourceNodeId, 'sourceNodeId') };
      // 这里只限定规范路径。写入和后续导出必须由服务端按当前用户复核权限。
      if (t.sourceNodeId !== undefined || typeof t.sourcePath !== 'string'
        || !/^\/uploads\/(?:[\w-]+\/)*[\w.-]+\.(?:mp3|wav|m4a|aac|ogg|flac|opus|webm)$/i.test(t.sourcePath)) invalid('sourcePath');
      return { ...track, sourcePath: t.sourcePath };
    }),
  };
}

export function validateTimelineSpec(value: unknown): boolean {
  try { normalizeTimelineSpec(value); return true; } catch { return false; }
}

/** 先 clips 再 audioTracks，每次引用都须提供版本，不去重。摘要只用于版本比较，不是授权凭证。 */
export function computeTimelineExportDigest(spec: TimelineSpec, orderedSourceVersions: readonly (string | number)[]): string {
  const normalized = normalizeTimelineSpec(spec);
  if (!Array.isArray(orderedSourceVersions) || orderedSourceVersions.length !== normalized.clips.length + normalized.audioTracks.length) {
    invalid('orderedSourceVersions');
  }
  for (const v of orderedSourceVersions) {
    if (typeof v === 'string' ? !v.trim() : !Number.isFinite(v)) invalid('sourceVersion');
  }
  return uuidv5(JSON.stringify([normalized, orderedSourceVersions]), uuidv5.URL);
}

export function reviseTimeline(project: TimelineProject, value: unknown): TimelineProject {
  const timelineSpec = normalizeTimelineSpec(value);
  if (JSON.stringify(timelineSpec) === JSON.stringify(normalizeTimelineSpec(project.timelineSpec))) return project;
  return { ...project, revision: project.revision + 1, timelineSpec };
}

/** 上传视频常常只有 previewRoundUrls / history，没有顶层 url。按画布当前主素材取值。 */
export function timelineSourceUrl(node?: Record<string, unknown>): string {
  if (!node || node.disabled) return '';
  const urls = (list: unknown): string[] => Array.isArray(list)
    ? list.map(item => typeof item === 'string' ? item : item?.url).filter(url => typeof url === 'string' && url) : [];
  let order = urls(node.previewRoundUrls);
  const history = new Set(urls(node.history));
  if (history.size) order = [...new Set([...order.filter(url => history.has(url)), ...history])];
  if (!order.length) order = urls(node.generatedOutputs);
  const index = Math.max(0, Math.min(order.length - 1, Number(node.previewIndex ?? order.length - 1)));
  const url = order[index] || node.primaryUrl || node.url || node.videoUrl || node.audioUrl;
  return typeof url === 'string' && url.trim() && !url.startsWith('blob:') ? url : '';
}

/** 前后台用同一素材快照计算版本。缺源时不允许用空串冒充有效版本。 */
export function timelineSourceVersion(node?: Record<string, unknown>): string {
  const url = timelineSourceUrl(node);
  if (!url || !node) return '';
  return JSON.stringify([url, node.version, node.lastCompletedTaskId, node.lastCompletedTaskAt, node.exportDigest]);
}

type MediaNode = Record<string, unknown>;

export function timelineSourceKind(node?: MediaNode) {
  if (node?.type !== 'image') return node?.type;
  if (node.mediaKind) return node.mediaKind;
  const url = timelineSourceUrl(node);
  if (/\.(mp4|webm|mov|m4v|mkv)(\?|$)/i.test(url)) return 'video';
  if (/\.(mp3|wav|m4a|aac|ogg|flac)(\?|$)/i.test(url)) return 'audio';
}

/** 同步状态比较实际绑定和有序素材版本。只对缺失清单去重。 */
export function timelineProjectState(project: MediaNode, nodes: readonly MediaNode[],
  available: (url: string) => boolean = () => true) {
  const timelineSpec = normalizeTimelineSpec(project.timelineSpec);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const missing = new Set<string>();
  const versions = [...timelineSpec.clips, ...timelineSpec.audioTracks].map(item => {
    if ('sourcePath' in item && item.sourcePath) {
      if (!available(item.sourcePath)) missing.add(item.sourcePath);
      return item.sourcePath;
    }
    const node = byId.get(item.sourceNodeId);
    const version = timelineSourceVersion(node);
    if (!version || timelineSourceKind(node) !== ('clipId' in item ? 'video' : 'audio')
      || !available(timelineSourceUrl(node))) missing.add(item.sourceNodeId);
    return version;
  });
  const output = byId.get(project.outputNodeId);
  const exported = output?.type === 'video' && output.model === 'ffmpeg' && output.sourceTimelineId === project.id
    && typeof output.url === 'string' && output.url && available(output.url);
  const digest = !missing.size && timelineSpec.clips.length ? computeTimelineExportDigest(timelineSpec, versions) : '';
  const syncStatus = !exported ? '未导出' : digest && output.exportedRevision === project.revision && output.exportDigest === digest
    ? '已同步' : '工程已更新待重导';
  return { timelineSpec, syncStatus, missingSources: [...missing], digest };
}

export function currentTimelineOutput(node: MediaNode, nodes: readonly MediaNode[]) {
  if (!node.sourceTimelineId) return true;
  const project = nodes.find(n => n.id === node.sourceTimelineId && n.type === 'timeline');
  if (!project || project.outputNodeId !== node.id || timelineSourceUrl(node) !== node.url) return false;
  try { return timelineProjectState(project, nodes).syncStatus === '已同步'; }
  catch { return false; }
}
