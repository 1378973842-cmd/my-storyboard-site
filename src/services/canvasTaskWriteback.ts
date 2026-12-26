import { getCanvas, patchCanvas } from './infiniteCanvasStore.js';
import type Database from 'better-sqlite3';

export type CanvasTaskWritebackInput = {
  canvasId: string;
  nodeId: string;
  userId: string;
  kind: 'image' | 'video' | 'failure';
  urls?: string[];
  svgUrl?: string;
  lastFrameUrl?: string;
  upgradeResolution?: string;
  prompt?: string;
  model?: string;
  error?: string;
  taskId?: string;
  taskStartedAt?: number;
};

export type CanvasTaskWritebackResult = {
  mutated: boolean;
  updatedAt: number;
};

function outputUrl(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const row = value as Record<string, unknown>;
  return String(row.url || row.imageUrl || row.videoUrl || row.resultUrl || '').trim();
}

function mergeUniqueUrls(existing: unknown, incoming: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(existing) ? existing : []) {
    const url = outputUrl(item);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  for (const url of incoming) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/**
 * 图片/视频任务终态回写。只 patch 目标节点，不重建、不覆盖坐标或其它参数。
 * 目标节点被用户删除时静默跳过；调用方不会因此得到 500。
 */
export function writeCanvasTaskResult(input: CanvasTaskWritebackInput, db?: InstanceType<typeof Database>): CanvasTaskWritebackResult {
  const canvasId = String(input.canvasId || '').trim();
  const nodeId = String(input.nodeId || '').trim();
  const userId = String(input.userId || '').trim();
  if (!canvasId || !nodeId || !userId) return { mutated: false, updatedAt: 0 };

  let doc: Record<string, unknown>;
  try {
    doc = getCanvas(canvasId, true, { userId }) as unknown as Record<string, unknown>;
  } catch {
    console.warn('[canvas-task-writeback] canvas unavailable', { canvasId, nodeId });
    return { mutated: false, updatedAt: 0 };
  }
  const nodes = Array.isArray(doc.nodes) ? doc.nodes as Array<Record<string, unknown>> : [];
  const node = nodes.find((item) => String(item.id || '') === nodeId);
  if (!node) {
    console.warn('[canvas-task-writeback] target node deleted; skip', { canvasId, nodeId });
    return { mutated: false, updatedAt: 0 };
  }

  // 以提交代次而非完成时间排序。同毫秒用首次入账的 rowid 决胜，重启不改变顺序。
  const taskId = String(input.taskId || '').trim();
  const startedAt = Number(input.taskStartedAt || 0);
  const lastId = String(node.lastCompletedTaskId || '');
  const lastAt = Number(node.lastCompletedTaskAt || 0);
  const sameTime = taskId && lastId && lastAt === startedAt && taskId !== lastId;
  const newerAtSameTime = sameTime && db?.prepare(
    'SELECT 1 FROM canvas_tasks a JOIN canvas_tasks b ON a.rowid > b.rowid WHERE a.task_id = ? AND b.task_id = ?'
  ).get(taskId, lastId);
  const stale = (startedAt > 0 && startedAt < lastAt)
    || (sameTime && !newerAtSameTime) || (taskId && lastId && !startedAt);
  // 同一批并发槽位独立结算。慢兄弟可以补历史，但不能抢主图；部分失败不抹掉已成功或在途的兄弟。
  const sibling = taskId && db && (stale || input.kind === 'failure') && db.prepare(`
    SELECT 1 FROM canvas_tasks a JOIN canvas_tasks b
      ON b.user_id=a.user_id AND b.canvas_id=a.canvas_id AND b.node_id=a.node_id AND b.task_type=a.task_type
      AND b.task_id<>a.task_id AND json_extract(b.payload_json,'$.batchKey')=json_extract(a.payload_json,'$.batchKey')
    WHERE a.task_id=? AND a.user_id=? AND a.canvas_id=? AND a.node_id=?
      AND json_extract(a.payload_json,'$.batchKey')<>''
      AND ((? AND b.status IN ('succeeded','queued','running')) OR b.task_id=?) LIMIT 1
  `).get(taskId, userId, canvasId, nodeId, Number(input.kind === 'failure'), lastId);
  if ((taskId && taskId === lastId) || (stale && !input.upgradeResolution && !sibling)
    || (sibling && input.kind === 'failure')) {
    return { mutated: false, updatedAt: 0 };
  }

  let patch: Record<string, unknown>;
  if (input.kind === 'failure') {
    const error = String(input.error || '生成失败').trim() || '生成失败';
    patch = {
      runStatus: 'failed',
      running: false,
      runError: error,
      agentLastError: error,
    };
  } else {
    const urls = mergeUniqueUrls([], (input.urls || []).map(outputUrl).filter(Boolean));
    if (!urls.length) return { mutated: false, updatedAt: 0 };
    const firstUrl = urls[0];
    const generated: unknown[] = [];
    const generatedUrls = new Set<string>();
    for (const item of Array.isArray(node.generatedOutputs) ? node.generatedOutputs : []) {
      const url = outputUrl(item);
      if (url && generatedUrls.has(url)) continue;
      if (url) generatedUrls.add(url);
      generated.push(item);
    }
    for (const url of urls) {
      if (generatedUrls.has(url)) continue;
      generatedUrls.add(url);
      generated.push(input.kind === 'video' ? { url, kind: 'video' } : url);
    }
    const history: unknown[] = [];
    const seenHistory = new Set<string>();
    const existingHistory = Array.isArray(node.history) ? node.history : [];
    const previous = input.upgradeResolution && !existingHistory.length && Array.isArray(node.previewRoundUrls)
      ? node.previewRoundUrls.map(url => ({ url: outputUrl(url) })) : existingHistory;
    for (const item of previous) {
      const url = outputUrl(item);
      if (url && seenHistory.has(url)) continue;
      if (url) seenHistory.add(url);
      history.push(item);
    }
    for (const url of urls) {
      if (seenHistory.has(url)) continue;
      seenHistory.add(url);
      history.push({
        url,
        ...(input.upgradeResolution ? { resolution: input.upgradeResolution } : {}),
        ...(input.lastFrameUrl ? { lastFrameUrl: input.lastFrameUrl } : {}),
        prompt: String(input.prompt || node.prompt || '').trim(),
        model: String(input.model || node.model || '').trim(),
        runMs: 0,
        viewed: false,
        createdAt: Date.now(),
        startedAt: Date.now(),
      });
    }
    const previewUrls = mergeUniqueUrls(node.previewRoundUrls, urls);
    const firstUrlIndex = previewUrls.indexOf(firstUrl);
    const completedTaskAt = Math.max(
      Number(node.lastCompletedTaskAt) || 0,
      Number.isFinite(Number(input.taskStartedAt)) && Number(input.taskStartedAt) > 0
        ? Number(input.taskStartedAt)
        : Date.now(),
    );
    const svgUrl = String(input.svgUrl || '').trim();
    // A slower upgrade still owns a paid history entry, never a newer run's primary slot.
    patch = stale ? { history, generatedOutputs: generated, ...(sibling ? { previewRoundUrls: previewUrls } : {}) } : {
      url: firstUrl,
      mediaUrl: firstUrl,
      ...(input.kind === 'image' ? { imageUrl: firstUrl } : { videoUrl: firstUrl, lastFrameUrl: input.lastFrameUrl || '' }),
      ...(svgUrl ? { svgUrl } : {}),
      generatedOutputs: generated,
      history,
      previewRoundUrls: previewUrls,
      previewIndex: firstUrlIndex >= 0 ? firstUrlIndex : 0,
      runStatus: 'done',
      running: false,
      runError: '',
      agentLastError: '',
      lastCompletedTaskAt: completedTaskAt,
      ...(taskId ? { lastCompletedTaskId: taskId } : {}),
    };
  }

  try {
    const result = patchCanvas(canvasId, [{ op: 'patch_node', nodeId, patch }], { userId });
    return { mutated: result.mutatedNodes.length > 0, updatedAt: result.updated_at };
  } catch (error) {
    console.warn('[canvas-task-writeback] patch failed', {
      canvasId,
      nodeId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { mutated: false, updatedAt: 0 };
  }
}
