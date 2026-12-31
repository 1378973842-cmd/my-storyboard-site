import { v5 as uuidv5 } from 'uuid';

type Mix = { volume?: number; decibel?: number; fadeInSec?: number; fadeOutSec?: number };
export type TimelineClip = Mix & {
  clipId: string; sourceNodeId: string; inSec: number; outSec?: number; audioOffsetSec?: number;
};
export type TimelineAudioTrack = Mix & {
  trackId: string; role: 'bgm' | 'voice' | 'sfx'; startTime: number;
  sourceStartSec?: number; sourceEndSec?: number;
} & ({ sourceNodeId: string; sourcePath?: never } | { sourcePath: string; sourceNodeId?: never });
export type TimelineCaption = {
  id: string; text: string; secondaryText?: string; startSec: number; endSec: number;
  position?: 'bottom' | 'center' | 'top';
  style?: 'standard' | 'title' | 'bilingual' | 'outline';
};

// 连线只表示依赖。剪入顺序和重复使用由 clips 决定，不能从边或去重后的源 ID 反推。
export type TimelineSpec = {
  schemaVersion: 1; width?: number; height?: number; fps?: number; keepVideoAudio?: boolean;
  clips: TimelineClip[]; audioTracks: TimelineAudioTrack[]; captions?: TimelineCaption[];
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

export function normalizeTimelineCaptions(value: unknown): TimelineCaption[] {
  if (!Array.isArray(value)) invalid('captions 必须为数组，清空字幕请传 []');
  const ids = new Set<string>();
  const text = (raw: unknown, key: string) => {
    if (typeof raw !== 'string') invalid(key + ' 必须为字符串');
    const trimmed = raw.trim();
    if ([...trimmed].length > 300) invalid(key + ' 最多 300 字');
    return trimmed;
  };
  return Array.from(value, (entry, index): TimelineCaption => {
    const key = 'captions[' + index + ']';
    const c = fields(entry, ['id', 'text', 'secondaryText', 'startSec', 'endSec', 'position', 'style'], key);
    const captionId = id(c.id, key + '.id');
    if (ids.has(captionId)) invalid(key + '.id 重复，每条字幕须使用唯一 ID');
    ids.add(captionId);
    const primary = text(c.text, key + '.text');
    if (!primary) invalid(key + '.text 主文案不能为空');
    const secondaryText = c.secondaryText === undefined ? '' : text(c.secondaryText, key + '.secondaryText');
    const startSec = num(c.startSec, key + '.startSec 须为非负有限秒数', 0);
    const endSec = num(c.endSec, key + '.endSec 须为有限秒数');
    if (endSec <= startSec) invalid(key + '.endSec 须大于 startSec');
    const position = c.position === undefined ? 'bottom' : c.position;
    const style = c.style === undefined ? 'standard' : c.style;
    if (position !== 'bottom' && position !== 'center' && position !== 'top') invalid(key + '.position 仅支持 bottom、center、top');
    if (style !== 'standard' && style !== 'title' && style !== 'bilingual' && style !== 'outline') {
      invalid(key + '.style 仅支持 standard、title、bilingual、outline');
    }
    return { id: captionId, text: primary, ...(secondaryText ? { secondaryText } : {}),
      startSec, endSec, position, style };
  }).sort((a, b) => a.startSec - b.startSec);
}

/** 预览和 ASS 共用输出像素下的断行、字号与安全区。这里始终返回纯文本。 */
export function captionLayout(width: number, height: number) {
  const portrait = height > width;
  const size = Math.max(2, Math.round(height * (portrait ? 0.038 : 0.056)));
  const margin = Math.round(width * 0.06), vertical = Math.round(height * (portrait ? 0.10 : 0.065));
  const sizes = { standard: size, title: Math.round(size * 1.28), bilingual: Math.round(size * 0.94), outline: size };
  function wrap(text: string, px: number) {
    const lines: string[] = [];
    for (const line of text.replace(/[\r\n\u2028\u2029]+/g, '\n').split('\n')) {
      let row = '', columns = 0;
      for (const ch of line.replace(/[\x00-\x1f\x7f]/g, ' ')) {
        const units = ch.charCodeAt(0) < 128 ? 0.6 : 1;
        if (columns + units > (width - 2 * margin) / px && row) { lines.push(row); row = ''; columns = 0; }
        row += ch;
        columns += units;
      }
      lines.push(row);
    }
    return lines;
  }
  function measure(c: TimelineCaption) {
    const fit = (px: number) => {
      const sub = Math.max(1, Math.round(px * 0.76));
      const main = wrap(c.text, px);
      const second = c.secondaryText ? wrap(c.secondaryText, sub) : [];
      return { px, sub, main, second, height: (main.length * px + second.length * sub) * 1.2 };
    };
    let block = fit(sizes[c.style ?? 'standard']);
    while (block.height > height * 0.32 && block.px > 1) block = fit(Math.floor(block.px * 0.9));
    return block;
  }
  return { sizes, margin, vertical, measure };
}

/** 空 clips 可保存为空工程。按固定字段顺序重建纯 JSON，拒绝未知参数和运行时对象。 */
export function normalizeTimelineSpec(value: unknown): TimelineSpec {
  const raw = fields(value, ['schemaVersion', 'width', 'height', 'fps', 'keepVideoAudio', 'clips', 'audioTracks', 'captions'], 'spec');
  if (raw.schemaVersion !== 1) invalid('schemaVersion');
  if (!Array.isArray(raw.clips)) invalid('clips');
  const tracks = raw.audioTracks === undefined ? [] : raw.audioTracks;
  if (!Array.isArray(tracks)) invalid('audioTracks');
  const captions = raw.captions === undefined ? [] : normalizeTimelineCaptions(raw.captions);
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
    // 空轨与旧工程保持相同的 JSON、修订号及导出摘要。
    ...(captions.length ? { captions } : {}),
  };
}

/** 与导出共用源内裁切语义。省略出点或从片尾倒数时必须提供实长，不能猜测。 */
export function timelineSourceRange(inSec: number, outSec?: number, duration?: number) {
  if (duration === undefined) {
    if (inSec < 0 || outSec === undefined || outSec < 0) invalid('sourceDuration');
    return { start: inSec, end: outSec };
  }
  if (!Number.isFinite(duration) || duration <= 0) invalid('sourceDuration');
  const start = inSec < 0 ? Math.max(0, duration + inSec) : inSec;
  const end = outSec === undefined ? duration : outSec < 0 ? duration + outSec : Math.min(duration, outSec);
  return { start, end };
}

/** 显式正出点可直接推算。传入按节点 ID 索引的实长时，同时处理片尾与超长裁切。 */
export function buildTimelineTimecodeMap(spec: TimelineSpec, sourceDurations?: ReadonlyMap<string, number>) {
  let cursor = 0;
  // 消除十进制裁切点相减、累加的浮点尾差，保证 0.1 + 0.2 的切点归入下一段。
  const seconds = (n: number) => {
    const decimal = Number(n.toFixed(9));
    return Math.abs(decimal - n) <= Number.EPSILON * Math.max(1, Math.abs(n)) * 4 ? decimal : n;
  };
  return normalizeTimelineSpec(spec).clips.map(({ clipId, sourceNodeId, inSec, outSec }, index) => {
    const { start, end } = timelineSourceRange(inSec, outSec, sourceDurations?.get(sourceNodeId));
    const durationSec = seconds(end - start);
    if (durationSec < 1 / (spec.fps ?? 30) - 1e-8) invalid('clips[' + index + '].duration');
    const outputStartSec = cursor;
    cursor = seconds(cursor + durationSec);
    return { index, clipId, sourceNodeId, outputStartSec, outputEndSec: cursor, sourceInSec: start, sourceOutSec: end, durationSec };
  });
}

export function resolveOutputTimeToSource(spec: TimelineSpec, outputSec: number, sourceDurations?: ReadonlyMap<string, number>) {
  if (!Number.isFinite(outputSec) || outputSec < 0) return null;
  const hit = buildTimelineTimecodeMap(spec, sourceDurations)
    .find(row => outputSec >= row.outputStartSec && outputSec < row.outputEndSec);
  return hit ? { index: hit.index, clipId: hit.clipId, sourceNodeId: hit.sourceNodeId,
    sourceTimeSec: hit.sourceInSec + (outputSec - hit.outputStartSec) } : null;
}

export type TimelinePatch = Mix & {
  sourceNodeId: string; inSec?: number; outSec?: number; audioOffsetSec?: number;
} & (
  | { mode: 'replace_clip'; clipId: string }
  | { mode: 'replace_range'; outputStartSec: number; outputEndSec: number; allowDurationChange?: boolean }
);

/** 只修改视频轨。成片轴上的音轨和字幕保留绝对时间，即使明确允许改变时长也不自动平移。 */
export function patchTimelineSpec(spec: TimelineSpec, patch: TimelinePatch,
  sourceDurations: ReadonlyMap<string, number>, replacementDuration?: number): TimelineSpec {
  const current = normalizeTimelineSpec(spec);
  if (patch?.mode !== 'replace_clip' && patch?.mode !== 'replace_range') invalid('timelinePatch.mode');
  const keys = patch.mode === 'replace_clip' ? ['clipId'] : ['outputStartSec', 'outputEndSec', 'allowDurationChange'];
  fields(patch, ['mode', 'sourceNodeId', 'inSec', 'outSec', 'audioOffsetSec', ...mixKeys, ...keys], 'timelinePatch');
  const target = patch.mode === 'replace_clip' ? id(patch.clipId, 'timelinePatch.clipId') : undefined;
  if (target && !current.clips.some(c => c.clipId === target)) invalid('找不到 clipId ' + target);

  const sourceNodeId = id(patch.sourceNodeId, 'timelinePatch.sourceNodeId');
  const inSec = patch.inSec === undefined ? 0 : num(patch.inSec, 'timelinePatch.inSec');
  const outSec = patch.outSec;
  range(inSec, outSec, 'timelinePatch.outSec');
  const { start, end } = timelineSourceRange(inSec, outSec, replacementDuration ?? sourceDurations.get(sourceNodeId));
  const fps = current.fps ?? 30, minFrame = 1 / fps - 1e-8;
  if (end - start < minFrame) invalid('替换素材裁切后不足一帧');
  const replacement: Omit<TimelineClip, 'clipId'> = { sourceNodeId, inSec, outSec };
  for (const key of [...mixKeys, 'audioOffsetSec'] as const) {
    if (patch[key] !== undefined) replacement[key] = patch[key];
  }
  if (patch.mode === 'replace_clip') {
    const clips = current.clips.map(c => c.clipId === target ? { ...c, ...replacement } : c);
    return normalizeTimelineSpec({ ...current, clips });
  }

  const rows = buildTimelineTimecodeMap(current, sourceDurations);
  const total = rows.at(-1)?.outputEndSec ?? 0;
  const from = num(patch.outputStartSec, 'timelinePatch.outputStartSec', 0, total);
  const to = num(patch.outputEndSec, 'timelinePatch.outputEndSec', 0, total);
  if (to <= from) invalid('outputEndSec 须大于 outputStartSec');
  if (patch.allowDurationChange !== undefined && typeof patch.allowDurationChange !== 'boolean') invalid('allowDurationChange');
  if (!patch.allowDurationChange && Math.abs((end - start) - (to - from)) > Math.max(0.05, 1.5 / fps) + Number.EPSILON * Math.max(1, end, to) * 4) {
    invalid('替换时长不匹配，请裁剪 outSec 匹配目标区间时长，或显式传 allowDurationChange: true');
  }

  // 半开区间 [from, to) 只可能在首尾各留下一个残段。保留所有旧 ID，避免复用刚被移除的 ID。
  const first = rows.findIndex(r => r.outputEndSec > from);
  const last = rows.findIndex(r => r.outputEndSec >= to);
  const left = rows[first], right = rows[last];
  const used = new Set(current.clips.map(c => c.clipId));
  let serial = 0;
  const nextId = () => {
    let value: string;
    do { value = 'patch-' + ++serial; } while (used.has(value));
    used.add(value);
    return value;
  };
  const clips = current.clips.slice(0, first);
  if (from - left.outputStartSec >= minFrame) {
    const before = { ...current.clips[first], outSec: left.sourceInSec + (from - left.outputStartSec) };
    delete before.fadeOutSec;
    clips.push(before);
  }
  clips.push({ clipId: nextId(), ...replacement });
  if (right.outputEndSec - to >= minFrame) {
    const after = { ...current.clips[last], clipId: nextId(),
      inSec: right.sourceInSec + (to - right.outputStartSec), outSec: right.sourceOutSec };
    delete after.fadeInSec;
    clips.push(after);
  }
  return normalizeTimelineSpec({ ...current, clips: clips.concat(current.clips.slice(last + 1)) });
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

/** 去字幕节点只替换画面，原声由生成该净片时绑定的源视频提供。 */
export function originalVideoId(node?: MediaNode): string {
  return node?.type === 'video' && node.model === 'volc-subtitle-erase-pro' && typeof node.originalVideoNodeId === 'string'
    ? node.originalVideoNodeId : '';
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
    const originalId = originalVideoId(node);
    const legacy = project.reusedPicture as {sourceId:string; version:string; url:string} | undefined;
    if (legacy && legacy.sourceId === item.sourceNodeId && (legacy.version !== version || !available(legacy.url))) {
      missing.add(item.sourceNodeId);
    }
    if (originalId) {
      const original = byId.get(originalId);
      if (!original || timelineSourceKind(original) !== 'video' || timelineSourceVersion(original) !== node?.originalVideoVersion
        || !available(timelineSourceUrl(original))) missing.add(originalId);
    }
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
