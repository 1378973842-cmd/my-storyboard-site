import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type CanvasDigestNode = {
  id: string;
  type: string;
  title: string;
  configHash: string;
  artifactUrl: string;
  runStatus: string;
};
export type CanvasDigest = {
  nodes: Record<string, CanvasDigestNode>;
  edges: string[];
};
export type CanvasChangelogItem = {
  type: 'createNode' | 'updateNode' | 'createNodeArtifact' | 'deleteNode';
  nodeKeys: string[];
  rerun?: boolean;
};
export type AffectedNode = {
  id: string;
  title: string;
  runStatus: string;
  hasArtifact: boolean;
};

function nodeTitle(node: Record<string, unknown>): string {
  return String(node.title || node.name || node.label || node.id || '');
}
function nodeArtifact(node: Record<string, unknown>): string {
  const urls = [
    node.url,
    node.previewUrl,
    ...(Array.isArray(node.previewRoundUrls) ? node.previewRoundUrls : []),
    ...(Array.isArray(node.generatedOutputs) ? node.generatedOutputs : []),
  ].map((value) => String(value || '').trim()).filter(Boolean);
  return urls[0] || '';
}
function configHash(node: Record<string, unknown>): string {
  const relevant = {
    type: node.type,
    title: node.title,
    prompt: node.prompt,
    text: node.text,
    model: node.model,
    params: node.params || node.initialParams,
    items: Array.isArray(node.items) ? node.items : undefined,
    width: node.width,
    height: node.height,
    duration: node.duration,
  };
  return createHash('sha1').update(JSON.stringify(relevant)).digest('hex').slice(0, 16);
}
export function buildDigest(nodes: Array<Record<string, unknown>>, connections: Array<Record<string, unknown>>): CanvasDigest {
  const digest: CanvasDigest = { nodes: {}, edges: [] };
  for (const node of nodes) {
    const id = String(node.id || '');
    if (!id) continue;
    digest.nodes[id] = {
      id,
      type: String(node.type || ''),
      title: nodeTitle(node),
      configHash: configHash(node),
      artifactUrl: nodeArtifact(node),
      runStatus: String(node.runStatus || ''),
    };
  }
  digest.edges = connections
    .map((edge) => `${String(edge.from || edge.sourceNodeId || '')}->${String(edge.to || edge.targetNodeId || '')}`)
    .filter((edge) => !edge.startsWith('->') && !edge.endsWith('->'));
  return digest;
}

export function diffDigest(previous: CanvasDigest | null, current: CanvasDigest): CanvasChangelogItem[] {
  if (!previous) return [];
  const changes: CanvasChangelogItem[] = [];
  for (const id of Object.keys(current.nodes)) {
    const now = current.nodes[id];
    const before = previous.nodes[id];
    if (!before) {
      changes.push({ type: 'createNode', nodeKeys: [id] });
      if (now.artifactUrl) changes.push({ type: 'createNodeArtifact', nodeKeys: [id] });
      continue;
    }
    if (before.configHash !== now.configHash) changes.push({ type: 'updateNode', nodeKeys: [id] });
    if (before.artifactUrl !== now.artifactUrl && now.artifactUrl) {
      changes.push({ type: 'createNodeArtifact', nodeKeys: [id], rerun: Boolean(before.artifactUrl) });
    }
  }
  for (const id of Object.keys(previous.nodes)) {
    if (!current.nodes[id]) changes.push({ type: 'deleteNode', nodeKeys: [id] });
  }
  return changes;
}

function scoreEdge(from: string, to: string): string {
  return `${from}->${to}`;
}

export function affectedDownstream(
  nodes: Array<Record<string, unknown>>,
  connections: Array<Record<string, unknown>>,
  changedIds: string[],
): AffectedNode[] {
  const adjacency = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    if (!from || !to || from === to) return;
    const set = adjacency.get(from) || new Set<string>();
    set.add(to);
    adjacency.set(from, set);
  };
  for (const edge of connections) add(String(edge.from || edge.sourceNodeId || ''), String(edge.to || edge.targetNodeId || ''));
  for (const node of nodes) {
    const id = String(node.id || '');
    for (const key of ['referenceNodeIds', 'sourceNodeId', 'startFrameImageNodeId', 'endFrameImageNodeId', 'replacesNodeId']) {
      const raw = node[key];
      if (Array.isArray(raw)) raw.forEach((value) => add(String(value), id));
      else if (raw) add(String(raw), id);
    }
    const prompt = `${String(node.prompt || '')} ${String(node.text || '')}`;
    for (const match of prompt.matchAll(/\{\{([^}]+)\}\}/g)) add(match[1], id);
  }
  const seen = new Set<string>();
  const queue = [...changedIds];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const next of adjacency.get(id) || []) {
      if (seen.has(next) || changedIds.includes(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return [...seen].map((id) => {
    const node = nodes.find((item) => String(item.id || '') === id) || {};
    return {
      id,
      title: nodeTitle(node),
      runStatus: String(node.runStatus || ''),
      hasArtifact: Boolean(nodeArtifact(node)),
    };
  });
}

function safeDigestCanvasId(canvasId: unknown): string {
  const id = String(canvasId || '').trim();
  return /^[a-zA-Z0-9_-]{3,120}$/.test(id) ? id : '';
}

export function digestPath(root: string, conversationId: string, canvasId?: string): string {
  const safeCid = safeDigestCanvasId(canvasId);
  if (safeCid) {
    return path.join(root, 'data', 'agent-workspace', safeCid, 'canvas-digest.json');
  }
  return path.join(root, 'data', 'agent-tasks', conversationId, 'canvas-digest.json');
}
export function readDigest(root: string, conversationId: string, canvasId?: string): CanvasDigest | null {
  const primary = digestPath(root, conversationId, canvasId);
  const fallback = digestPath(root, conversationId);
  const file = existsSync(primary) ? primary : existsSync(fallback) ? fallback : '';
  if (!file) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as CanvasDigest;
  } catch {
    return null;
  }
}
export function writeDigest(root: string, conversationId: string, digest: CanvasDigest, canvasId?: string): void {
  const file = digestPath(root, conversationId, canvasId);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(digest), 'utf8');
}
export { scoreEdge };
