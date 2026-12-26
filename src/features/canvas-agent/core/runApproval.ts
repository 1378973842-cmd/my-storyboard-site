import type { CanvasEdgeSnapshot, CanvasNodeSnapshot } from '../types';

/**
 * 审批卡发出去那一刻，用户看到的节点内容。
 * 位置、选中、运行态、保存态都不进指纹：它们变了不代表「要跑的东西」变了。
 * 产物字段（url 这类）不在目标节点的指纹里：后台写回产出会让等待中的卡瞬间失效。
 */
const CONTENT_KEYS = ['prompt', 'text', 'model', 'duration', 'aspectRatio', 'ratio', 'size', 'customRatio', 'customSize',
  'resolution', 'generateAudio', 'draft', 'referenceTaskType', 'omniReferenceTaskType', 'dynamicRange',
  'returnLastFrame', 'outputFormat', 'bitrateMode', 'useFrameRoles', 'singleFrameRole', 'conversionSlots', 'references', 'fidelity', 'shots'] as const;
/** 上游节点的产出也决定这次跑出来什么，所以上游多算几个产物字段。 */
const UPSTREAM_OUTPUT_KEYS = ['url', 'imageUrl', 'videoUrl', 'primaryUrl', 'previewIndex', 'lastCompletedTaskId',
  'lastCompletedTaskAt', 'version', 'disabled', 'mediaKind', 'role'] as const;

/** 与生成台的 orderedSources、resolvePerItemGroupBatch 一致。只对第一个图片组逐项生图，其他组是共享参考。 */
export function approvalInputs(node: CanvasNodeSnapshot, parentIds: string[], byId: Map<string, CanvasNodeSnapshot>) {
  const sources = new Map<string, { group?: string; refs?: string[] }>();
  const members = new Map<string, string>();
  const groups = [];
  for (const id of parentIds) {
    const parent = byId.get(id);
    if (!parent || parent.disabled) continue;
    if (parent.type !== 'imageBatch' && parent.type !== 'group') {
      sources.set(id, {});
      continue;
    }
    const images = [];
    for (const key of Array.isArray(parent.items) ? parent.items : []) {
      const child = byId.get(key);
      if (!child || child.disabled || child.type !== 'image' || !child.url) continue;
      const sourceId = id + ':' + child.id;
      members.set(sourceId, id);
      sources.set(sourceId, { group: id });
      images.push([child.id, contentOf(child, UPSTREAM_OUTPUT_KEYS)]);
    }
    groups.push([id, images]);
  }
  // 引擎快照包含当前主图及复合来源 ID。旧快照按连线和 items 还原。
  if (node.agentSources?.length) {
    sources.clear();
    for (const source of node.agentSources) {
      const group = source.type === 'batch-image' || source.type === 'group-image'
        ? members.get(source.id) : undefined;
      sources.set(source.id, { group: source.refs?.length ? group : undefined, refs: source.refs });
    }
  }
  const inputs = Array.isArray(node.inputs) ? node.inputs.filter(id => sources.has(id)) : [];
  const known = new Set(inputs);
  for (const id of sources.keys()) if (!known.has(id)) inputs.push(id);
  const ordered = inputs.map(id => [id, sources.get(id)?.refs]);
  const batch = node.type === 'generator' && inputs.map(id => sources.get(id)?.group).find(Boolean);
  const groupSize = batch ? inputs.filter(id => sources.get(id)?.group === batch).length : 0;
  // Array.from({length: count}) 的实际份数，缺省为一份。
  const count = Math.max(1, Math.min(8, Math.trunc(Number(node.count) || 1)));
  return { ordered, groups, count, groupSize, total: count * (groupSize || 1) };
}

export type RunScope = {
  nodeIds: string[];
  digest: string;
};

function contentOf(
  node: CanvasNodeSnapshot | undefined,
  extraKeys: readonly string[] = [],
): Record<string, unknown> | null {
  if (!node) return null;
  const content: Record<string, unknown> = {};
  for (const key of [...CONTENT_KEYS, ...extraKeys]) {
    if (node[key] !== undefined) content[key] = node[key];
  }
  return content;
}

/** U7.2 的历史交付回执只核验单个产物及其配置，不随付费审批的份数和批次规则变化。 */
export function deliveryConfigDigest(node: CanvasNodeSnapshot): string {
  return JSON.stringify([[node.id, node.type, contentOf(node), []]]);
}

/** 缺节点写 null：这张卡指向的节点还没落板，落板后要重新记一次。 */
export function runScopeDigest(
  nodes: readonly CanvasNodeSnapshot[],
  nodeIds: readonly string[],
  connections: readonly CanvasEdgeSnapshot[] = [],
): string {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parts = [...nodeIds].sort().map((id) => {
    const node = byId.get(id);
    const parentIds = connections.filter((edge) => edge.to === id).map((edge) => edge.from);
    const parents = parentIds.map((parentId) => [
      parentId,
      byId.get(parentId)?.type || '',
      contentOf(byId.get(parentId), UPSTREAM_OUTPUT_KEYS),
    ]);
    const content = contentOf(node);
    if (node && content) {
      const { count, groups, ordered } = approvalInputs(node, parentIds, byId);
      content.count = count;
      if (parentIds.length || ordered.length) content.inputs = { ordered, groups };
    }
    return [id, node ? node.type : '', content, parents];
  });
  return JSON.stringify(parts);
}

/**
 * 只有节点集一致、目标内容没变、上游也没变，这张卡才还代表用户当时看到的内容。
 * 刷新后内存里没有这份记录，旧卡自然不成立。
 */
export function runScopeMatches(
  scope: RunScope | undefined,
  nodes: readonly CanvasNodeSnapshot[],
  nodeIds: readonly string[],
  connections: readonly CanvasEdgeSnapshot[] = [],
): boolean {
  if (!scope) return false;
  const expected = [...scope.nodeIds].sort();
  const actual = [...nodeIds].sort();
  if (expected.length !== actual.length) return false;
  if (expected.some((id, index) => id !== actual[index])) return false;
  return scope.digest === runScopeDigest(nodes, scope.nodeIds, connections);
}

type ApprovalSnapshot = { nodes: CanvasNodeSnapshot[]; connections: CanvasEdgeSnapshot[] };

/** 必须先核对原卡，选择范围只能缩小。缺失、重复、越界均不放行。 */
export function approvedSubset(
  scope: RunScope | undefined, snapshot: ApprovalSnapshot, cardIds: string[], selected: readonly string[],
): string[] {
  if (!runScopeMatches(scope, snapshot.nodes, cardIds, snapshot.connections)) return [];
  const chosen = new Set(selected);
  if (!chosen.size || chosen.size !== selected.length || new Set(cardIds).size !== cardIds.length) return [];
  const present = new Set(snapshot.nodes.map(node => node.id));
  if (cardIds.some(id => !present.has(id))) return [];
  const result = cardIds.filter(id => chosen.has(id));
  return result.length === chosen.size ? result : [];
}

/** 只保存旧快照加编辑桥补丁的预期指纹。重绘滞后时也不能继续批准旧值。 */
export function expectedApprovalEdit(
  before: ApprovalSnapshot, ids: string[], nodeId: string, patch: Record<string, unknown>,
): RunScope {
  const expected = before.nodes.map(node => node.id === nodeId ? { ...node, ...patch } : node);
  return { nodeIds: [...ids], digest: runScopeDigest(expected, ids, before.connections) };
}

export function matchesApprovalEdit(
  before: ApprovalSnapshot, after: ApprovalSnapshot, ids: string[], nodeId: string, patch: Record<string, unknown>,
): boolean {
  return ids.includes(nodeId) && runScopeMatches(
    expectedApprovalEdit(before, ids, nodeId, patch), after.nodes, ids, after.connections,
  );
}

/** 没有放行就只留结构动作；有放行也只跑卡上列出的那些节点。 */
export function actionsReleasedForApproval<T extends { type: string; nodeId?: string }>(
  actions: readonly T[],
  released: ReadonlySet<string>,
): T[] {
  return actions.filter((action) => (
    action.type !== 'execute_node_skill'
    || Boolean(action.nodeId && released.has(action.nodeId))
  ));
}
