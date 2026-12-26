export type GroupMembership = {
  groupIds: string[];
  memberIds?: string[];
  memberCount?: number;
};

/** 只认当前画布 items 的直接关系。展开点名时另行遍历，不把祖先写成直接归属。 */
export function buildGroupMembershipIndex(nodes: Iterable<Record<string, unknown>>) {
  const live = new Set<string>();
  const groups = new Map<string, unknown[]>();
  for (const node of nodes) {
    const id = String(node.id || '');
    if (!id) continue;
    live.add(id);
    if (['group', 'promptGroup', 'imageBatch'].includes(String(node.type || node.nodeType))) {
      groups.set(id, Array.isArray(node.items) ? node.items : []);
    }
  }
  const membersByGroup = new Map<string, string[]>();
  const groupsByMember = new Map<string, string[]>();
  for (const [group, items] of groups) {
    const ids = new Set<string>();
    for (const id of items) {
      if (typeof id !== 'string' || id === group || !live.has(id) || ids.has(id)) continue;
      ids.add(id);
      const owners = groupsByMember.get(id) || [];
      owners.push(group);
      groupsByMember.set(id, owners);
    }
    membersByGroup.set(group, [...ids]);
  }
  function fields(id: string): GroupMembership {
    const groupIds = groupsByMember.get(id) || [];
    const memberIds = membersByGroup.get(id);
    return memberIds ? { groupIds, memberIds, memberCount: memberIds.length } : { groupIds };
  }
  function expand(groupIds: readonly string[]) {
    const pending = new Set(groupIds.filter(id => membersByGroup.has(id)));
    const leaves = new Set<string>();
    // Set 迭代会访问新加入的组，已访问的组不会重复入队。
    for (const group of pending) {
      for (const id of membersByGroup.get(group) || []) {
        if (membersByGroup.has(id)) pending.add(id);
        else leaves.add(id);
      }
    }
    return [...leaves];
  }
  return { fields, expand, membersByGroup, groupsByMember };
}

export type CompactCanvasNode = GroupMembership & {
  id: string;
  title: string;
  type: string;
  runStatus: string;
  hasMedia: boolean;
  locked?: boolean;
  agentStale: boolean;
  replacesNodeId: string;
  deprecated: boolean;
  supersededBy: string;
};

const MEDIA_KEYS = ['url', 'imageUrl', 'videoUrl', 'mediaUrl', 'resultUrl', 'src'] as const;

function valueOf(node: Record<string, unknown>, key: string): string {
  const value = node[key];
  return typeof value === 'string' ? value.trim() : '';
}

export function hasCanvasMedia(node: Record<string, unknown>): boolean {
  if (MEDIA_KEYS.some((key) => valueOf(node, key))) return true;
  for (const key of ['generatedOutputs', 'history', 'previewRoundUrls'] as const) {
    const value = node[key];
    if (Array.isArray(value) && value.length > 0) return true;
  }
  return false;
}

export function compactCanvasIndex(
  nodes: readonly Record<string, unknown>[],
  limit = 80,
): { items: CompactCanvasNode[]; total: number; truncated: boolean } {
  const membership = buildGroupMembershipIndex(nodes);
  const all = nodes.map((node) => ({
    ...membership.fields(String(node.id || '')),
    id: String(node.id || ''),
    title: valueOf(node, 'title') || valueOf(node, 'name') || String(node.id || ''),
    type: String(node.type || node.nodeType || ''),
    runStatus: String(node.runStatus || ''),
    hasMedia: hasCanvasMedia(node),
    ...(node.locked === true ? { locked: true } : {}),
    agentStale: Boolean(node.agentStale),
    replacesNodeId: valueOf(node, 'replacesNodeId'),
    deprecated: node.deprecated === true || node.agentLifecycle === 'discarded',
    supersededBy: valueOf(node, 'supersededBy'),
  })).filter((node) => node.id);
  const capped = Math.max(1, Math.min(200, Math.floor(limit)));
  return { items: all.slice(0, capped), total: all.length, truncated: all.length > capped };
}

export function selectionContext(
  selectedNodeIds: readonly string[],
  index: readonly CompactCanvasNode[],
): string {
  const byId = new Map(index.map((node) => [node.id, node]));
  const selected = [...new Set(selectedNodeIds)].map((id) => byId.get(id) || {
    id, title: id, type: '', runStatus: '', hasMedia: false, agentStale: false, replacesNodeId: '', deprecated: false, supersededBy: '',
  });
  if (!selected.length) return '';
  return `\n\n[canvas_selection]\n用户当前在画布上鼠标选中的节点（隐式指向，不等于自动同意改写）：\n${JSON.stringify(selected)}\n规则：当用户说「改这个 / 优化这段 / 重跑它」等指代语时，优先定位到选中节点；正文用节点标题说明操作对象，不露原始 ID。需要完整 prompt 时按需调用 get_node_details。`;
}

export function canvasIndexContext(
  index: { items: CompactCanvasNode[]; total: number; truncated: boolean },
  options?: { includeLedgerHint?: boolean },
): string {
  if (!index.total) return '';
  const includeLedgerHint = options?.includeLedgerHint === true;
  const rule = index.total > 20
    ? (includeLedgerHint
      ? '\n大画布检索顺序：L1 先查账本（draft/anchors/storyboard）→ L2 用 search_canvas_nodes 收窄 → L3 仅对确认要用的单点调用 get_node_details。禁止为“看看画布上有什么”而全量读取 prompt 或批量看图。'
      : '\n大画布检索顺序：请按 L1 现有上下文索引 → L2 search_canvas_nodes 收窄 → L3 get_node_details 按需读取，不要全量扫描。禁止为“看看画布上有什么”而全量读取 prompt 或批量看图。')
    : '';
  return `\n\n[canvas_index]\n共 ${index.total} 个节点${index.truncated ? `，此处只列前 ${index.items.length} 个` : ''}；紧凑索引仅含结构字段，不含 prompt 正文：\n${JSON.stringify(index.items)}${rule}`;
}
