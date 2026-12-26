import type { CanvasAction } from '../types';

/** 提案里要跑的节点，按出现顺序去重。这就是这轮作业的步数。 */
export function runNodeIdsOf(actions: readonly CanvasAction[]): string[] {
  const ids: string[] = [];
  for (const action of actions) {
    if (action.type !== 'execute_node_skill') continue;
    const id = String(action.nodeId || '').trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function observedNodeIds(
  observations: ReadonlyArray<Record<string, unknown>> | undefined,
): Set<string> {
  const done = new Set<string>();
  for (const item of observations || []) {
    const nodeId = String(item?.nodeId || '').trim();
    if (!nodeId) continue;
    // 失败的节点也算「走过一步」：不重跑，交给用户判断。
    if (item?.outcome === 'applied' || item?.outcome === 'failed') done.add(nodeId);
  }
  return done;
}

/** 一个槽位已受理就不能重发整组。任务由画布轮询接管，无须把上游编号交给面板。 */
export type AgentRunRecovery = {
  submittedNodeIds: string[];
  pendingNodeIds: string[];
};

export function remainingRunNodes(
  runNodeIds: readonly string[],
  observations: ReadonlyArray<Record<string, unknown>> | undefined,
  recovery?: AgentRunRecovery,
): string[] {
  const done = observedNodeIds(observations);
  for (const id of recovery?.submittedNodeIds || []) done.add(id);
  return [...new Set(runNodeIds)].filter((id) => !done.has(id));
}
