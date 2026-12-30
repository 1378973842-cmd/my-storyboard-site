import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolveLanePosition } from '../features/canvas-agent/core/canvasLayout.js';
import {
  buildTimelineTimecodeMap, computeTimelineExportDigest, normalizeTimelineSpec, originalVideoId, reviseTimeline, timelineSourceKind, timelineSourceUrl, timelineSourceVersion,
  type TimelineProject,
} from '../lib/timelineSpec.js';
import { compositeVideos, discardDerivedVideo, resolveUploadsMediaPath, type MediaAccess, type PrepareVideoTracks } from './ffmpegMediaTools.js';
import { patchCanvas, readCanvasSnapshot, type CanvasPatchOp } from './infiniteCanvasStore.js';

type Node = Record<string, unknown>;
type ExportRequest = {
  prepareVideoTracks?: (...args: [...Parameters<PrepareVideoTracks>, Node[]]) => ReturnType<PrepareVideoTracks>;
  draft?: TimelineProject;
  adoptOutputId?: string;
  title?: string;
  cleanTrack?: (path: string) => {id?:string; existingId?:string; sourceFingerprint?:string; url:string; duration?:number; width?:number; height?:number} | undefined;
  commit?: (ops: CanvasPatchOp[], guard: {projectId:string; baseUpdatedAt:number}) => {updated_at:number};
  projectRoot: string;
  canvasId: string;
  projectId: string;
  expectedRevision?: number;
  access: Required<Pick<MediaAccess, 'db'>> & MediaAccess;
};

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

/** 只信任所属画布上的工程。按剪入顺序取版本，不能按连线去重或使用请求中的路径。 */
export function readTimelineSnapshot({ canvasId, projectId, projectRoot, access, draft, expectedRevision, adoptOutputId }: ExportRequest) {
  const doc = readCanvasSnapshot(canvasId, false, { userId: access.userId });
  const nodes = doc.nodes as Node[];
  const byId = new Map(nodes.map(n => [n.id, n]));
  // Agent 新建或更新工程时先做内存投影，直到 FFmpeg 成功才连同素材、成片一起提交。
  const stored = byId.get(projectId) as (Node & TimelineProject) | undefined;
  if (draft && (stored ? stored.type !== 'timeline' || stored.revision !== expectedRevision : expectedRevision !== undefined)) {
    fail(409, '剪辑工程版本已变化，请重新读取');
  }
  const project: (Node & TimelineProject) | undefined = draft ? { ...stored, ...draft } : stored;
  if (project?.type !== 'timeline') fail(404, '剪辑工程不存在');
  if (project.locked === true) fail(409, '剪辑工程已锁定');
  if (!Number.isSafeInteger(project.revision) || project.revision < 1) fail(409, '剪辑工程版本无效');
  const spec = normalizeTimelineSpec(project.timelineSpec);
  if (!spec.clips.length) fail(400, '剪辑工程至少需要一个视频片段');
  // legacy 指定复用普通成片时，可在首次导出时绑定，但不得覆盖输入、锁定节点或其他工程成片。
  if (adoptOutputId) {
    const target = byId.get(adoptOutputId);
    if (stored || !draft || target?.type !== 'video' || target.model !== 'ffmpeg' || target.locked || target.sourceTimelineId
      || spec.clips.some(c => c.sourceNodeId === adoptOutputId)) fail(409, '成片不可复用');
    project.outputNodeId = adoptOutputId;
  }
  const output = byId.get(project.outputNodeId);
  if (project.outputNodeId && (output?.type !== 'video' || output.model !== 'ffmpeg'
    || (!adoptOutputId && output.sourceTimelineId !== projectId))) fail(409, '成片绑定已失效');
  const targets = (doc.connections as Node[])
    .filter(edge => (edge.from ?? edge.sourceNodeId ?? edge.source) === projectId)
    .map(edge => edge.to ?? edge.targetNodeId ?? edge.target).sort();

  const orderedSourceVersions: string[] = [];
  const files: number[][] = [];
  function checkFile(url: string) {
    const file = statSync(resolveUploadsMediaPath(projectRoot, url, access));
    if (!file.size) fail(404, '剪辑源文件为空');
    files.push([file.size, file.mtimeMs, file.ctimeMs]);
  }
  function source(kind: 'video' | 'audio', id?: string, sourcePath?: string) {
    const node = byId.get(id);
    const url = sourcePath || timelineSourceUrl(node);
    if (!url) fail(404, '剪辑源素材缺失');
    checkFile(url);
    if (!sourcePath && (timelineSourceKind(node) !== kind || node?.sourceTimelineId === projectId)) {
      fail(400, '剪辑素材类型错误或引用了本工程成片');
    }
    orderedSourceVersions.push(sourcePath || timelineSourceVersion(node));
    return url;
  }
  // 净片只提供画面。重导、自动字幕都要读原视频的声音，不能沿用上游重编码后的音轨。
  const pictures: string[] = [];
  const originals: Node[] = [];
  const videoList = spec.clips.map(({ sourceNodeId, inSec, outSec, clipId, ...mix }) => {
    let picture = source('video', sourceNodeId);
    const node = byId.get(sourceNodeId)!;
    const originalId = originalVideoId(node);
    const original = originalId ? byId.get(originalId) : node;
    if (!original || (originalId && (timelineSourceVersion(original) !== node.originalVideoVersion
      || timelineSourceKind(original) !== 'video' || original.sourceTimelineId === projectId))) {
      fail(409, '净片对应的原视频已变化，请核对后重新导出');
    }
    const sourceVideoPath = timelineSourceUrl(original);
    if (originalId) checkFile(sourceVideoPath);
    // 兼容早期仅返回净片 URL、尚无净片节点的复用请求。
    const legacy = project.reusedPicture as { sourceId?: string; version?: string; url?: string } | undefined;
    if (legacy?.sourceId === sourceNodeId && legacy.url && !originalId) {
      if (timelineSourceVersion(original) !== legacy.version) fail(409, '复用净片的原视频已变化');
      checkFile(legacy.url);
      picture = legacy.url;
    }
    originals.push(original);
    pictures.push(picture);
    return { sourceVideoPath, startPosition: inSec, endPosition: outSec, ...mix };
  });
  const audioList = spec.audioTracks.map(({ trackId, role, sourceNodeId, sourcePath, ...mix }) => ({
    sourceAudioPath: source('audio', sourceNodeId, sourcePath), ...mix,
  }));
  const exportDigest = computeTimelineExportDigest(spec, orderedSourceVersions);
  // 路径音轨的公开摘要沿用 v1 契约。额外核对磁盘文件及旧回执，防同路径替换、同版并发重导。
  const baseline = JSON.stringify([stored?.revision, stored?.title, stored?.outputNodeId, stored?.reusedPicture, pictures, project.revision, project.outputNodeId, exportDigest, orderedSourceVersions,
    files, targets, output?.url, output?.exportDigest, output?.exportedRevision]);
  return { nodes, project, stored, originals, pictures, orderedSourceVersions, output, spec, videoList, audioList, exportDigest, baseline, updatedAt: doc.updated_at };
}

function nextPreview(previous: Node | undefined, url: string) {
  const items = new Map<string, Node>();
  for (const list of [previous?.history, previous?.previewRoundUrls, [previous?.url]]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const key = typeof entry === 'string' ? entry : entry?.url;
      if (typeof key === 'string' && key && !items.has(key)) items.set(key, typeof entry === 'string' ? { url: key } : entry);
    }
  }
  items.set(url, { url });
  return {
    history: [...items.values()], previewRoundUrls: [...items.keys()], previewIndex: items.size - 1,
    previewLayout: 'time', primaryPinned: false, primaryUrl: '',
  };
}

export async function exportCanvasTimeline(request: ExportRequest) {
  const { projectRoot, canvasId, projectId, access } = request;
  access.signal?.throwIfAborted();
  const { baseline, videoList, audioList, spec, pictures, originals, output: previous, project: initial } = readTimelineSnapshot(request);
  if (!request.draft && request.expectedRevision !== undefined && request.expectedRevision !== initial.revision) {
    fail(409, '剪辑工程版本已变化，请核对后重新导出');
  }
  const { width, height, fps, keepVideoAudio } = spec;
  // compositeVideos 已负责 compose 队列、总超时、子进程取消和失败清理，不二次入队。
  const prepareVideoTracks: PrepareVideoTracks | undefined = request.prepareVideoTracks
    ? (urls, signal) => request.prepareVideoTracks!(urls, signal, originals)
    : (pictures.some((url,i) => url !== videoList[i].sourceVideoPath)
    ? async () => pictures : undefined);
  const result = await compositeVideos({
    projectRoot, access, width, height, fps, keepVideoAudio, timelineCuts: true,
    videoList, audioList, captions: spec.captions, prepareVideoTracks,
  });
  try {
    access.signal?.throwIfAborted();
    // 从重读到单次原子落盘全程同步，不带回导出开始时的整板或旧节点。
    let current: ReturnType<typeof readTimelineSnapshot>;
    try { current = readTimelineSnapshot(request); }
    catch { fail(409, '剪辑工程、绑定或源素材已失效，请核对后重新导出'); }
    if (baseline !== current.baseline || (previous?.locked === true && current.output?.locked !== true)) {
      fail(409, '剪辑工程、绑定或源素材已变化，请重新导出');
    }
    const { project, output, nodes, stored } = current;
    const ops: CanvasPatchOp[] = [];
    const added: Node[] = [];
    const insert = (node: Node, edges: Node[] = []) => {
      const placed = { ...node, ...resolveLanePosition(node, [...nodes, ...added], edges) };
      added.push(placed);
      ops.push({ op:'upsert_node', node:placed });
    };
    // 单次发单产生的净片只建一个节点。重复剪入仍在工程里保留各自的入出点。
    let reusedPicture: {sourceId:unknown; version:string; url:string} | undefined;
    const clips = spec.clips.map((clip, index) => {
      const track = request.cleanTrack?.(videoList[index].sourceVideoPath);
      if (!track) return clip;
      const original = current.originals[index];
      const existing = track.id ? added.find(n => n.id === track.id)
        : nodes.find(n => (!track.existingId || n.id === track.existingId) && originalVideoId(n) === original.id && n.originalVideoVersion === timelineSourceVersion(original)
          && timelineSourceUrl(n) === track.url);
      if (existing) return { ...clip, sourceNodeId:String(existing.id) };
      if (track.existingId) fail(409, '复用净片已变化，请重新核对');
      if (!track.id) {
        reusedPicture = { sourceId:original.id, version:timelineSourceVersion(original), url:track.url };
        return { ...clip, sourceNodeId:String(original.id) };
      }
      const edge = { from:original.id, to:track.id };
      const title = Array.from(String(original.title || '视频').trim()).slice(0, 75).join('') + '·去字幕版';
      insert({ id:track.id, type:'video', title, model:'volc-subtitle-erase-pro', runStatus:'done', noGenConsole:true,
        originalVideoNodeId:original.id, originalVideoVersion:timelineSourceVersion(original),
        ...(track.sourceFingerprint && { originalVideoFingerprint:track.sourceFingerprint }),
        url:track.url, videoUrl:track.url, previewRoundUrls:[track.url], duration:track.duration, width:track.width, height:track.height }, [edge]);
      ops.push({ op:'add_edges', edges:[edge] });
      return { ...clip, sourceNodeId:track.id };
    });
    const finalSpec = normalizeTimelineSpec({ ...spec, clips });
    const revision = stored ? reviseTimeline(stored, finalSpec).revision : 1;
    const versions = current.orderedSourceVersions.slice();
    for (const [i, clip] of clips.entries()) {
      if (clip.sourceNodeId !== spec.clips[i].sourceNodeId) {
        versions[i] = timelineSourceVersion([...nodes, ...added].find(n => n.id === clip.sourceNodeId));
      }
    }
    const exportDigest = computeTimelineExportDigest(finalSpec, versions);
    // 使用本次 FFmpeg 实测的有序源时长，在原子写回前生成回执，避免事后再次探测或读到换版素材。
    const lengths = new Map(finalSpec.clips.map((clip, index) => [clip.sourceNodeId, result.sourceDurations![index]]));
    const timecodeMap = buildTimelineTimecodeMap(finalSpec, lengths);
    const reuse = !!project.outputNodeId && output?.locked !== true;
    const outputNodeId = reuse ? project.outputNodeId : 'vid_' + randomUUID();
    const media = {
      model: 'ffmpeg', noGenConsole: true, sourceTimelineId: projectId,
      exportedRevision: revision, exportDigest, runStatus: 'done', running: false,
      url: result.videoUrl, videoUrl: result.videoUrl, duration: result.durationSec,
      width: result.width, height: result.height, fps: result.fps, ...nextPreview(reuse ? output : undefined, result.videoUrl),
    };
    const changes = { revision, timelineSpec:finalSpec, outputNodeId, title:project.title,
      ...(request.cleanTrack && (reusedPicture || stored?.reusedPicture) ? {reusedPicture} : {}) };
    if (!stored) insert({ id:projectId, type:'timeline', ...changes });
    else if (request.draft || request.cleanTrack || !reuse) ops.push({ op:'patch_node', nodeId:projectId, patch:changes });
    if (request.draft || request.cleanTrack) ops.push({ op:'sync_timeline_inputs', nodeId:projectId });
    if (reuse) {
      ops.push({ op:'patch_node', nodeId:outputNodeId, patch:{ ...media, ...(request.title ? {title:request.title} : {}) } });
    } else {
      insert({ id:outputNodeId, type:'video', title:request.title || project.title + ' · 成片', ...media });
    }
    const guard = { projectId, baseUpdatedAt:current.updatedAt };
    const saved = request.commit ? request.commit(ops, guard) : patchCanvas(canvasId, ops, { userId:access.userId }, guard);
    return { outputNodeId, exportedRevision: revision, exportDigest, videoUrl: result.videoUrl,
      revision, syncStatus: '已同步', captionsCount: spec.captions?.length ?? 0, timecodeMap,
      durationSec: result.durationSec, width: result.width, height: result.height, fps: result.fps, updated_at: saved.updated_at };
  } catch (error) {
    // 仅回收本次由 compositeVideos 分配的独立文件与归属，不动旧成片。
    discardDerivedVideo(result, access);
    throw error;
  }
}
