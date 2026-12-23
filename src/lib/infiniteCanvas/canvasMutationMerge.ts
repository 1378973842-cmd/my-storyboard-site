type Item = { id: string; [key: string]: unknown };
type Snapshot = {
  id: string;
  updated_at: number;
  nodes: Item[];
  connections: Item[];
  settings?: Record<string, unknown>;
};

export type CanvasMutation = {
  canvasId: string;
  updatedAt: number;
  baseUpdatedAt?: number;
  nodes: Item[];
  connections: Item[];
  connectionsChanged?: boolean;
  removedNodeIds?: string[];
};

/** 只用已确认的 B 和连续增量构造 R。不得引用当前编辑稿，也不依赖进程级 seq。 */
export function remoteMutationCandidate(base: Snapshot | null, event: CanvasMutation): Snapshot | 'skip' | 'pull' {
  if (!base || base.id !== event.canvasId) return 'pull';
  if (!Number.isSafeInteger(event.updatedAt) || event.updatedAt <= 0) return 'pull';
  if (event.updatedAt <= base.updated_at) return 'skip';
  if (event.baseUpdatedAt !== base.updated_at || typeof event.connectionsChanged !== 'boolean'
    || !Array.isArray(event.nodes) || !Array.isArray(event.connections)
    || (!event.connectionsChanged && event.connections.length)
    || !Array.isArray(event.removedNodeIds ?? [])) return 'pull';

  const removed = new Set(event.removedNodeIds);
  const byId = new Map(base.nodes.map(node => [node.id, node]));
  for (const id of removed) {
    if (!id || !byId.delete(id)) return 'pull';
  }
  const changed = new Set<string>();
  for (const node of event.nodes) {
    if (!node?.id || removed.has(node.id) || changed.has(node.id)) return 'pull';
    changed.add(node.id);
    byId.set(node.id, node);
  }
  const connections = event.connectionsChanged ? event.connections : base.connections;
  if (connections.some(edge => !edge?.id || !byId.has(String(edge.from)) || !byId.has(String(edge.to)))) return 'pull';
  return { ...base, updated_at: event.updatedAt, nodes: [...byId.values()], connections };
}
