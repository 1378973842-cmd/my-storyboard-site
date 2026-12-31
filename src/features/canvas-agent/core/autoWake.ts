import { videoDependencyIds } from './executionOrder';
import { currentMediaReady, partitionVideoWave } from './runProposal';
import type { CanvasNodeSnapshot } from '../types';

export type AutoWakeDecision = {
  action: 'wake' | 'wait';
  reason: string;
  targets: string[];
  done: string[];
  failed: string[];
  waiting: number;
  signature: string;
};

export type AutoWakeInput = {
  watchedIds: readonly string[];
  fallbackIds?: readonly string[];
  nodes: readonly CanvasNodeSnapshot[];
  hasPendingQuestion: boolean;
  hasPendingApproval: boolean;
  streaming: boolean;
  wakeInFlight: boolean;
  alreadyWoken: boolean;
};

/** 仅登记实际手动提交的审批目标，不代替用户批准整批。 */
export function watchManualApprovalTarget(
  watched: Set<string>, woken: Set<string>, targetIds: readonly string[], nodeId: string,
): boolean {
  if (!nodeId || !targetIds.includes(nodeId) || watched.has(nodeId)) return false;
  watched.add(nodeId);
  woken.delete([...watched].sort().join(','));
  return true;
}

/** 先判断监听资格，再区分在途、成功和失败。失败本身仍需通知用户。 */
export function isActiveWatchNode<T extends Record<string, unknown>>(node: T | null | undefined): node is T {
  return !!node && !node.deprecated && !node.agentDeprecated && !node.supersededBy && node.agentLifecycle !== 'discarded';
}

function mediaState(node: CanvasNodeSnapshot | undefined): 'created' | 'generated' | 'failed' {
  if (!node) return 'created';
  const record = node as unknown as Record<string, unknown>;
  // 重跑时旧图、历史与上次失败信息可能仍在；必须先等本次生成进入终态。
  if (record.running || /^(running|queued|pending)$/i.test(String(record.runStatus || ''))) return 'created';
  const raw = record.agentLastError;
  const message = raw && typeof raw === 'object'
    ? String((raw as { message?: unknown }).message || '').trim()
    : '';
  if (message || String(record.runError || '').trim()) return 'failed';
  const runStatus = String(record.runStatus || '').toLowerCase();
  if (runStatus === 'error' || runStatus === 'failed') return 'failed';
  if (node.type === 'video') return currentMediaReady(node) ? 'generated' : 'created';
  if (runStatus === 'done') return 'generated';
  const urlKeys = ['url', 'imageUrl', 'videoUrl', 'mediaUrl', 'resultUrl', 'src'] as const;
  if (urlKeys.some((key) => typeof record[key] === 'string' && String(record[key]).trim())) return 'generated';
  for (const key of ['generatedOutputs', 'history', 'previewRoundUrls'] as const) {
    const value = record[key];
    if (Array.isArray(value) && value.length > 0) return 'generated';
  }
  return 'created';
}

export type VideoWave = {
  taskId: string;
  deferred: { id: string; upstream: string[] }[];
  signature: string;
};

/** 只续接上轮实际隔离的后继。以真实提交批次去重，不从整张画布猜测待运行镜头。 */
export function readyVideoWake(
  wave: VideoWave, signature: string, completed: readonly string[],
  nodes: readonly CanvasNodeSnapshot[], edges: readonly Record<string, unknown>[],
  changed: (node: Record<string, unknown>) => boolean,
): string[] {
  if (!signature || signature === wave.signature) return [];
  const candidates = wave.deferred.flatMap(({ id, upstream }) => {
    const target = nodes.find(n => n.id === id);
    if (!isActiveWatchNode(target) || target.type !== 'video' || target.locked || target.agentStale || changed(target)
      || mediaState(target) !== 'created' || /^(done|expired|cancelled|canceled)$/i.test(String(target.runStatus))) return [];
    const sources = videoDependencyIds(target, edges);
    return upstream.some(source => completed.includes(source) && sources.includes(source)) ? [id] : [];
  });
  return partitionVideoWave(candidates, nodes, edges, changed).ready;
}

/** 以任务和本批唤醒的真实 ID 取并集，同角色的不同资产不能互相覆盖。 */
export function referenceBatchIds(nodes: readonly CanvasNodeSnapshot[], ids: readonly string[]): string[] {
  const active = new Set(nodes.filter(n => ['generator', 'image'].includes(n.type)
    && isActiveWatchNode(n) && !n.disabled).map(n => n.id));
  return [...new Set(ids)].filter(id => active.has(id));
}

/**
 * 审批后的自动唤醒决策。纯函数：不读写 React 状态，不触发副作用。
 * 同一个 batch signature 已唤醒过时返回 wait，避免重复 [[自动]]。
 */
export function evaluateAutoWake(input: AutoWakeInput): AutoWakeDecision {
  const nodeById = new Map(input.nodes.filter(isActiveWatchNode).map((node) => [String(node.id || ''), node]));
  const watched = [...new Set(input.watchedIds)];
  const fallback = [...new Set(input.fallbackIds)].filter((id) => nodeById.has(id));
  // 已删除或已退休的监听对象不再阻塞同批任务。整批消失时也不能接管无关的备用目标。
  const targets = watched.length ? watched.filter(id => nodeById.has(id)) : fallback;
  const signature = [...targets].sort().join(',');
  if (!targets.length) return { action: 'wait', reason: 'no-targets', targets, done: [], failed: [], waiting: 0, signature };
  if (input.streaming) return { action: 'wait', reason: 'streaming', targets, done: [], failed: [], waiting: 0, signature };
  if (input.hasPendingQuestion) return { action: 'wait', reason: 'pending-question', targets, done: [], failed: [], waiting: 0, signature };
  const done: string[] = [];
  const failed: string[] = [];
  let waiting = 0;
  for (const id of targets) {
    const state = mediaState(nodeById.get(id));
    if (state === 'generated') done.push(id);
    else if (state === 'failed') failed.push(id);
    else waiting += 1;
  }
  if (waiting) {
    // 兼容旧批次将整条链列入监听。仅剔除尚未提交的依赖后继，不能丢掉在跑的并行任务。
    const idle = targets.filter(id => !done.includes(id) && !failed.includes(id));
    const chainOnly = !input.hasPendingApproval && done.length && idle.every(id => {
      const n = nodeById.get(id);
      if (!n || n.type !== 'video' || n.running || n.locked || !/^(not_run|created|idle)?$/i.test(String(n.runStatus || ''))) return false;
      const sources = [...videoDependencyIds(n), ...(n.agentSources || []).map(source => source.id)];
      return sources.some(source => source !== id && targets.includes(source) && nodeById.get(source)?.type === 'video');
    });
    if (!chainOnly) return { action: 'wait', reason: 'still-running', targets, done, failed, waiting, signature };
  }
  if (!done.length && !failed.length) return { action: 'wait', reason: 'no-result', targets, done, failed, waiting, signature };
  if (input.hasPendingApproval && !done.length) return { action: 'wait', reason: 'pending-approval', targets, done, failed, waiting, signature };
  if (input.wakeInFlight) return { action: 'wait', reason: 'wake-in-flight', targets, done, failed, waiting, signature };
  if (input.alreadyWoken) return { action: 'wait', reason: 'already-woken', targets, done, failed, waiting, signature };
  return { action: 'wake', reason: 'ready', targets, done, failed, waiting, signature };
}

export const WORKFLOW_AUTO_WAKE_SUFFIX =
  '。若完成的是视频，只续接上游已就绪的分镜并另提审批；完整成片所需各段齐备后直接本地免费拼接，单段不拼。若完成的是参考图，请按真实节点 ID 联合验收参考图，未看像素不得判通过；若全部通过且无需用户拍板，请遵循「默认继续」原则，在同一轮直接完成账本登记、分镜写入、视频节点创建与连线，并提交视频运行审批，不要停在口头预告。';

export const DIRECT_AUTO_WAKE_SUFFIX =
  '。已批准并完成节点生成，若为已确认的多段视频，只续接已就绪后继并另提审批，完整成片各段齐备后直接本地免费拼接；若是已确认计划的参考图，请按真实节点 ID 联合验收，通过后继续计划；否则检查生成结果并简洁汇报；不要擅自启动制作账本或追加未要求的视频/分镜流程。';

export function buildAutoWakeSuffix(options: {
  hasFailed: boolean;
  isWorkflowWakeup: boolean;
}): string {
  if (options.hasFailed) return '';
  return options.isWorkflowWakeup ? WORKFLOW_AUTO_WAKE_SUFFIX : DIRECT_AUTO_WAKE_SUFFIX;
}
