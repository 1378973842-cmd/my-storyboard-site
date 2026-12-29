import { randomUUID } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import { resolveLanePosition } from '../features/canvas-agent/core/canvasLayout.js';
import {
  buildTimelineTimecodeMap, computeTimelineExportDigest, normalizeTimelineSpec, timelineSourceKind, timelineSourceUrl, timelineSourceVersion,
  type TimelineProject,
} from '../lib/timelineSpec.js';
import { compositeVideos, resolveUploadsMediaPath, type MediaAccess } from './ffmpegMediaTools.js';
import { patchCanvas, readCanvasSnapshot, type CanvasPatchOp } from './infiniteCanvasStore.js';

type Node = Record<string, unknown>;
type ExportRequest = {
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
export function readTimelineSnapshot({ canvasId, projectId, projectRoot, access }: ExportRequest) {
  const doc = readCanvasSnapshot(canvasId, false, { userId: access.userId });
  const nodes = doc.nodes as Node[];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const project = byId.get(projectId) as (Node & TimelineProject) | undefined;
  if (project?.type !== 'timeline') fail(404, '剪辑工程不存在');
  if (project.locked === true) fail(409, '剪辑工程已锁定');
  if (!Number.isSafeInteger(project.revision) || project.revision < 1) fail(409, '剪辑工程版本无效');
  const spec = normalizeTimelineSpec(project.timelineSpec);
  if (!spec.clips.length) fail(400, '剪辑工程至少需要一个视频片段');
  const output = byId.get(project.outputNodeId);
  if (project.outputNodeId && (output?.type !== 'video' || output.model !== 'ffmpeg'
    || output.sourceTimelineId !== projectId)) fail(409, '成片绑定已失效');
  const targets = (doc.connections as Node[])
    .filter(edge => (edge.from ?? edge.sourceNodeId ?? edge.source) === projectId)
    .map(edge => edge.to ?? edge.targetNodeId ?? edge.target).sort();

  const orderedSourceVersions: string[] = [];
  const files: number[][] = [];
  function source(kind: 'video' | 'audio', id?: string, sourcePath?: string) {
    const node = byId.get(id);
    const url = sourcePath || timelineSourceUrl(node);
    if (!url) fail(404, '剪辑源素材缺失');
    const file = statSync(resolveUploadsMediaPath(projectRoot, url, access));
    if (!file.size) fail(404, '剪辑源文件为空');
    if (!sourcePath && (timelineSourceKind(node) !== kind || node?.sourceTimelineId === projectId)) {
      fail(400, '剪辑素材类型错误或引用了本工程成片');
    }
    orderedSourceVersions.push(sourcePath || timelineSourceVersion(node));
    files.push([file.size, file.mtimeMs, file.ctimeMs]);
    return url;
  }
  const videoList = spec.clips.map(({ clipId, sourceNodeId, inSec, outSec, ...mix }) => ({
    sourceVideoPath: source('video', sourceNodeId), startPosition: inSec, endPosition: outSec, ...mix,
  }));
  const audioList = spec.audioTracks.map(({ trackId, role, sourceNodeId, sourcePath, ...mix }) => ({
    sourceAudioPath: source('audio', sourceNodeId, sourcePath), ...mix,
  }));
  const exportDigest = computeTimelineExportDigest(spec, orderedSourceVersions);
  // 路径音轨的公开摘要沿用 v1 契约。额外核对磁盘文件及旧回执，防同路径替换、同版并发重导。
  const baseline = JSON.stringify([project.revision, project.outputNodeId, exportDigest, orderedSourceVersions,
    files, targets, output?.url, output?.exportDigest, output?.exportedRevision]);
  return { nodes, project, output, spec, videoList, audioList, exportDigest, baseline, updatedAt: doc.updated_at };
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
  const { baseline, videoList, audioList, spec, output: previous, project: initial } = readTimelineSnapshot(request);
  if (request.expectedRevision !== undefined && request.expectedRevision !== initial.revision) {
    fail(409, '剪辑工程版本已变化，请核对后重新导出');
  }
  const { width, height, fps, keepVideoAudio } = spec;
  // compositeVideos 已负责 compose 队列、总超时、子进程取消和失败清理，不二次入队。
  const result = await compositeVideos({
    projectRoot, access, width, height, fps, keepVideoAudio, timelineCuts: true,
    videoList, audioList, captions: spec.captions,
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
    const { project, output, exportDigest, nodes } = current;
    // 使用本次 FFmpeg 实测的有序源时长，在原子写回前生成回执，避免事后再次探测或读到换版素材。
    const lengths = new Map(spec.clips.map((clip, index) => [clip.sourceNodeId, result.sourceDurations![index]]));
    const timecodeMap = buildTimelineTimecodeMap(spec, lengths);
    const reuse = !!project.outputNodeId && output?.locked !== true;
    const outputNodeId = reuse ? project.outputNodeId : 'vid_' + randomUUID();
    const media = {
      model: 'ffmpeg', noGenConsole: true, sourceTimelineId: projectId,
      exportedRevision: project.revision, exportDigest, runStatus: 'done', running: false,
      url: result.videoUrl, videoUrl: result.videoUrl, duration: result.durationSec,
      width: result.width, height: result.height, fps: result.fps, ...nextPreview(reuse ? output : undefined, result.videoUrl),
    };
    const ops: CanvasPatchOp[] = [];
    if (reuse) {
      ops.push({ op: 'patch_node', nodeId: outputNodeId, patch: media });
    } else {
      const node = { id: outputNodeId, type: 'video', title: project.title + ' · 成片', ...media };
      ops.push({ op: 'upsert_node', node: { ...node, ...resolveLanePosition(node, nodes) } },
        { op: 'patch_node', nodeId: projectId, patch: { outputNodeId } });
    }
    const saved = patchCanvas(canvasId, ops, { userId: access.userId }, { projectId, baseUpdatedAt: current.updatedAt });
    return { outputNodeId, exportedRevision: project.revision, exportDigest, videoUrl: result.videoUrl,
      revision: project.revision, syncStatus: '已同步', captionsCount: spec.captions?.length ?? 0, timecodeMap,
      durationSec: result.durationSec, width: result.width, height: result.height, fps: result.fps, updated_at: saved.updated_at };
  } catch (error) {
    // 仅回收本次由 compositeVideos 分配的独立文件与归属，不动旧成片。
    rmSync(result.filePath, { force: true });
    access.db.prepare('DELETE FROM file_ownership WHERE relative_path = ? AND user_id = ?').run(result.videoUrl, access.userId);
    throw error;
  }
}
