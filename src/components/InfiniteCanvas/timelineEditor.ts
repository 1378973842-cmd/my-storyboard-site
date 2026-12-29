import { buildTimelineTimecodeMap, normalizeTimelineSpec, timelineSourceRange,
  type TimelineProject, type TimelineSpec, type TimelineAudioTrack } from '../../lib/timelineSpec';

export type Source = { id: string; kind: 'video' | 'audio'; title: string; url: string };
export type TimelineSession = {
  canvasId: string;
  project: TimelineProject;
  sources: Source[];
  read(): { revision: number; status: string; busy: boolean; blocked: string } | null;
  save(spec: TimelineSpec, exportAfterSave: boolean): Promise<void>;
};
export type Selection = { lane: 'video' | 'audio' | 'caption'; index: number };
export type Metadata = { duration: number; width?: number; height?: number };
export type TimeMap = ReturnType<typeof buildTimelineTimecodeMap>;

export function audioSource(t: TimelineAudioTrack, sources: Map<string, Source>) {
  return t.sourcePath || sources.get(t.sourceNodeId!)?.url;
}

export function clock(value: number, precise = true) {
  const cs = Math.round(Math.max(0, value) * 100);
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(Math.floor(cs / 6000)) + ':' + pad(Math.floor(cs / 100) % 60) + (precise ? '.' + pad(cs % 100) : '');
}

// 表单允许短暂的空值与非法区间，只有通过全部检查的副本才可回写。字幕排序不改变编辑时的选中项。
export function prepareTimeline(draft: TimelineSpec, sources: Map<string, Source>, metadata: Map<string, Metadata>) {
  const durations = new Map<string, number>();
  let error = '', pending = false;
  const check = (ok: boolean, message: string) => { if (!ok && !error) error = message; };
  function probe(url: string | undefined, label: string) {
    const info = url && metadata.get(url);
    if (url && !info) pending = true;
    else check(!!info && info.duration > 0, label + '无法读取源素材，请检查或移除。');
    return info?.duration;
  }
  const mix = (item: TimelineSpec['clips'][number] | TimelineAudioTrack, label: string) => {
    for (const n of [item.volume, item.fadeInSec, item.fadeOutSec]) {
      check(n === undefined || (Number.isFinite(n) && n >= 0), label + '音量和淡入淡出须为非负数。');
    }
  };
  draft.clips.forEach((c, i) => {
    const label = '片段 ' + (i + 1) + ' · ';
    const duration = probe(sources.get(c.sourceNodeId)?.url, label);
    if (duration > 0) {
      durations.set(c.sourceNodeId, duration);
      const { start, end } = timelineSourceRange(c.inSec, c.outSec, duration);
      check(c.outSec !== 0 && end - start >= 1 / (draft.fps || 30) - 1e-8, label + '请检查入出点，裁切后至少保留一帧。');
    }
    mix(c, label);
  });
  draft.audioTracks.forEach((t, i) => {
    const label = '音轨 ' + (i + 1) + ' · ';
    const length = probe(audioSource(t, sources), label);
    const start = t.sourceStartSec ?? 0;
    check(Number.isFinite(t.startTime) && t.startTime >= 0 && start >= 0 && (t.sourceEndSec === undefined || t.sourceEndSec > start)
      && (!length || start < length), label + '起点须非负，源出点须晚于入点，不能剪空。');
    mix(t, label);
  });
  draft.captions?.forEach((c, i) => {
    const label = '字幕 ' + (i + 1) + ' · ';
    check(!!c.text.trim() && [c.text, c.secondaryText || ''].every(s => [...s.trim()].length <= 300),
      label + '请填写主文案，每行最多 300 字。');
    check(c.startSec >= 0 && c.endSec > c.startSec, label + '起点须非负，终点须晚于起点。');
  });
  let map: TimeMap = [], spec: TimelineSpec | undefined;
  try {
    // 文案输入途中仍保留可用的视频时间轴。
    if (draft.clips.every(c => durations.has(c.sourceNodeId))) {
      map = buildTimelineTimecodeMap({ ...draft, captions: undefined, audioTracks: [] }, durations);
    }
    spec = normalizeTimelineSpec(draft);
  } catch (e) { error ||= (e as Error).message; }
  return { durations, map, total: map.at(-1)?.outputEndSec ?? 0, error, pending, spec: error || pending ? undefined : spec };
}

// 重叠音轨或字幕分别占用子行，保留原索引方便选中和删除。
export function stackBlocks<T extends { start: number; end: number }>(blocks: T[]) {
  const ends: number[] = [];
  const items = blocks.map((b, index) => ({ ...b, index })).sort((a, b) => a.start - b.start).map(b => {
    let line = ends.findIndex(end => end <= b.start);
    if (line < 0) line = ends.length;
    ends[line] = b.end;
    return { ...b, line };
  });
  return { items, rows: Math.max(1, ends.length) };
}
