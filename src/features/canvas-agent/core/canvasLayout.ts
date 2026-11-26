export type LayoutNode = Record<string, unknown>;

export const LAYOUT_GAP_X = 120;
export const LAYOUT_GAP_Y = 80;
export const LAYOUT_SAFE = 48;
export const LAYOUT_TOP = 220;
export const LAYOUT_COL_ANCHOR = 120;
export const LAYOUT_COL_VIDEO = 1122;
export const LAYOUT_COL_POST = 2124;

export function estimateNodeSize(node: LayoutNode): { w: number; h: number } {
  const ratio = String(node.ratio || node.aspectRatio || (node.initialParams as Record<string, unknown> | undefined)?.ratio || '16:9');
  if (/9\s*:\s*16/.test(ratio)) return { w: 496, h: 882 };
  if (/1\s*:\s*1/.test(ratio)) return { w: 600, h: 600 };
  return { w: 882, h: 496 };
}

function isDeprecated(node: LayoutNode): boolean {
  return node.deprecated === true || node.agentLifecycle === 'discarded';
}

function hasRunEvidence(node: LayoutNode): boolean {
  if (['done', 'failed', 'error'].includes(String(node.runStatus || '').toLowerCase())) return true;
  if (String(node.agentLastError || node.error || '').trim()) return true;
  if (String(node.url || node.imageUrl || node.videoUrl || node.mediaUrl || node.resultUrl || '').trim()) return true;
  return ['generatedOutputs', 'previewRoundUrls', 'history'].some((key) => Array.isArray(node[key]) && (node[key] as unknown[]).length > 0);
}

/** 手册 XV：只有真正运行过（有产物/失败）的旧节点才允许自动标废。 */
export function shouldDeprecateReplacedNode(oldNode: LayoutNode | undefined): boolean {
  return Boolean(oldNode && !isDeprecated(oldNode) && hasRunEvidence(oldNode));
}

function overlaps(
  candidateX: number,
  candidateY: number,
  size: { w: number; h: number },
  nodes: readonly LayoutNode[],
): LayoutNode | undefined {
  return nodes.find((node) => {
    const other = estimateNodeSize(node);
    const x = Number(node.x) || 0;
    const y = Number(node.y) || 0;
    return candidateX < x + other.w + LAYOUT_SAFE
      && candidateX + size.w + LAYOUT_SAFE > x
      && candidateY < y + other.h + LAYOUT_SAFE
      && candidateY + size.h + LAYOUT_SAFE > y;
  });
}

function avoidOverlap(
  x: number,
  y: number,
  size: { w: number; h: number },
  nodes: readonly LayoutNode[],
): number {
  let nextY = y;
  let hit = overlaps(x, nextY, size, nodes);
  for (let guard = 0; hit && guard < 100; guard += 1) {
    nextY = (Number(hit.y) || LAYOUT_TOP) + estimateNodeSize(hit).h + LAYOUT_GAP_Y;
    hit = overlaps(x, nextY, size, nodes);
  }
  return nextY;
}

function activeBottom(nodes: readonly LayoutNode[]): number {
  const active = nodes.filter((node) => !isDeprecated(node));
  if (!active.length) return LAYOUT_TOP;
  return Math.max(...active.map((node) => (Number(node.y) || LAYOUT_TOP) + estimateNodeSize(node).h));
}

export function deprecatedRowPosition(
  node: LayoutNode,
  nodes: readonly LayoutNode[],
  connections: readonly LayoutNode[] = [],
): { x: number; y: number } {
  const size = estimateNodeSize(node);
  const row = nodes.filter((item) => isDeprecated(item) && String(item.id || '') !== String(node.id || ''));
  const x = LAYOUT_COL_ANCHOR + row.length * (size.w + LAYOUT_GAP_X);
  return { x, y: avoidOverlap(x, activeBottom(nodes) + LAYOUT_GAP_Y * 3, size, nodes) };
}

/**
 * 轻量泳道排布：左锚点区、中视频区、右后期区、底部废片行。
 * 每个候选位置都经过真实尺寸 AABB 防重叠。
 */
export function resolveLanePosition(
  node: LayoutNode,
  nodes: readonly LayoutNode[],
  connections: readonly LayoutNode[] = [],
): { x: number; y: number } {
  const size = estimateNodeSize(node);
  if (isDeprecated(node)) return deprecatedRowPosition(node, nodes);
  const type = String(node.type || node.nodeType || 'image');
  const findNode = (id: string) => nodes.find((item) => String(item.id || '') === id);
  const tempId = String(node.tempId || node.id || '');
  const upstream = connections
    .filter((edge) => String(edge.to || edge.targetNodeId || '') === tempId)
    .map((edge) => findNode(String(edge.from || edge.sourceNodeId || '')))
    .filter((item): item is LayoutNode => Boolean(item));
  const sourceVideo = upstream.find((item) => String(item.type || '') === 'video');
  const producer = String(node.producedBy || node.toolName || node.agentTool || node.title || '');
  const isPost = /extract_video_frames|composite_video|后期|成片|合成/i.test(producer);

  let x = LAYOUT_COL_ANCHOR;
  let y = LAYOUT_TOP;
  if (isPost) {
    x = LAYOUT_COL_POST;
    const sourceY = sourceVideo ? Number(sourceVideo.y) || LAYOUT_TOP : LAYOUT_TOP;
    y = sourceY;
  } else if (type === 'video') {
    x = LAYOUT_COL_VIDEO;
    if (upstream.length) {
      const centers = upstream.map((item) => (Number(item.y) || LAYOUT_TOP) + estimateNodeSize(item).h / 2);
      y = centers.reduce((sum, value) => sum + value, 0) / centers.length - size.h / 2;
    } else {
      const sameColumn = nodes.filter((item) => String(item.type || '') === 'video' && Number(item.x) === LAYOUT_COL_VIDEO && !isDeprecated(item));
      y = sameColumn.length
        ? Math.max(...sameColumn.map((item) => (Number(item.y) || LAYOUT_TOP) + estimateNodeSize(item).h)) + LAYOUT_GAP_Y
        : LAYOUT_TOP + 300;
    }
  } else if (['generator', 'image', 'prompt'].includes(type)) {
    x = LAYOUT_COL_ANCHOR;
    const sameColumn = nodes.filter((item) => ['generator', 'image', 'prompt'].includes(String(item.type || '')) && Number(item.x) === LAYOUT_COL_ANCHOR && !isDeprecated(item));
    y = sameColumn.length
      ? Math.max(...sameColumn.map((item) => (Number(item.y) || LAYOUT_TOP) + estimateNodeSize(item).h)) + LAYOUT_GAP_Y
      : LAYOUT_TOP;
  }
  return { x, y: avoidOverlap(x, y, size, nodes) };
}

/** 自动标废 v1，并把它下沉到废片横排。未运行节点不会命中。 */
export function markReplacedNodeDeprecated(
  nodes: LayoutNode[],
  oldId: string,
  newId: string,
): LayoutNode | null {
  const oldNode = nodes.find((node) => String(node.id || '') === oldId);
  if (!shouldDeprecateReplacedNode(oldNode)) return null;
  oldNode.deprecated = true;
  oldNode.supersededBy = newId;
  oldNode.deprecatedAt = Date.now();
  const position = deprecatedRowPosition(oldNode, nodes);
  oldNode.x = position.x;
  oldNode.y = position.y;
  return oldNode;
}
