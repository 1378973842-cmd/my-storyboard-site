export type LayoutNode = Record<string, unknown>;

export const LAYOUT_GAP_X = 120;
export const LAYOUT_GAP_Y = 80;
export const LAYOUT_SAFE = 48;
export const LAYOUT_TOP = 220;
export const LAYOUT_COL_ANCHOR = 120;
export const LAYOUT_COL_VIDEO = 1122;
export const LAYOUT_COL_POST = 2124;
export const TIMELINE_SIZE = { w: 400, h: 224 };

const legacyRatios: Record<string, string> = {
  square: '1:1', portrait: '2:3', landscape: '3:2', portrait43: '3:4', landscape43: '4:3', story: '9:16', wide: '16:9',
};

// 计划卡持久化为 text，画布加载时才转换为 prompt。落库的 w 可能只是占位宽度。
export function isPlanText(node: LayoutNode) {
  return node.planNode === true || String(node.id || '').startsWith('plan_')
    || (autoNodeType(node) === 'text' && node.title === '执行计划');
}

export function estimateNodeSize(node: LayoutNode): { w: number; h: number } {
  const type = autoNodeType(node);
  if (type === 'timeline') return { ...TIMELINE_SIZE };
  if (type === 'prompt' || isPlanText(node)) {
    // 与 syncTextNodeFrame 一致，未手动缩放的正文节点固定按 4:5 展示。
    if (!node._userSized) return { w: 496, h: 620 };
    const w = Math.max(96, Math.round(Number(node.w) || 496));
    return { w, h: Number(node.h) > 0 ? Math.round(Number(node.h)) : w };
  }
  const params = node.initialParams as LayoutNode | undefined;
  const imageRatio = node.ratio || params?.ratio;
  const videoRatio = node.aspectRatio || params?.aspectRatio;
  let ratio = String(type === 'video' ? videoRatio || imageRatio || '' : imageRatio || videoRatio || '').trim();
  if (['generator', 'image', 'video'].includes(type)) {
    // 自动图台的 w=260 是数据层基宽。与 genStageTileAspectCss / canvasFitByMinEdge 同步。
    const w = Number(node.w), h = Number(node.h);
    const sized = Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0;
    // 未手动缩放的参考图加载后按短边重算，落库的小占位框不能作为最终高度。
    const autoImage = type === 'image' && node.url && !node._userSized;
    if (sized && !autoImage && (node._userSized || type !== 'video')) return { w, h: Math.max(96, h) };
    if (type === 'image' && !ratio && !node.url) return { w: w > 0 ? w : 260, h: 260 };
    if (ratio === 'custom' || ratio === 'source') ratio = String(node.customRatio || params?.customRatio || '');
    if (Object.hasOwn(legacyRatios, ratio)) ratio = legacyRatios[ratio];
    const pair = ratio.match(/^(\d+)\s*[:/]\s*(\d+)$/);
    const natural = node._stageAspect as LayoutNode | undefined;
    const fallback = type === 'video' ? 16 / 9 : type === 'generator' ? 2 / 3 : sized ? w / h : 1;
    const aspect = Number(natural?.nw) / Number(natural?.nh) || (pair ? Number(pair[1]) / Number(pair[2]) : fallback);
    const ar = Number.isFinite(aspect) && aspect > 0 ? aspect : fallback;
    const edge = type === 'image' && Number(node._fitMinEdge) > 0 ? Math.max(48, Number(node._fitMinEdge)) : 496;
    const width = Math.round(edge * Math.max(1, ar));
    // .node-body 每侧 12px，远景为 6px，图片为 0。横图计入外壳，竖图按无内边距的上界预留。
    const inset = type === 'image' ? 0 : 24;
    const height = Math.max(edge / Math.min(1, ar), (width - inset) / ar + inset);
    return { w: width, h: Math.max(96, Math.round(height)) };
  }
  if (/9\s*:\s*16/.test(ratio)) return { w: 496, h: 882 };
  if (/1\s*:\s*1/.test(ratio)) return { w: 600, h: 600 };
  return { w: 882, h: 496 };
}

// 替代关系只记录版本来源，未运行的原节点可能仍然可用。
export function isNodeExplicitlyDeprecated(node: LayoutNode): boolean {
  return node.deprecated === true || node.agentDeprecated === true || node.agentLifecycle === 'discarded';
}

function hasRunEvidence(node: LayoutNode): boolean {
  if (['done', 'failed', 'error'].includes(String(node.runStatus || '').toLowerCase())) return true;
  if (String(node.agentLastError || node.error || '').trim()) return true;
  if (String(node.url || node.imageUrl || node.videoUrl || node.mediaUrl || node.resultUrl || '').trim()) return true;
  return ['generatedOutputs', 'previewRoundUrls', 'history'].some((key) => Array.isArray(node[key]) && (node[key] as unknown[]).length > 0);
}

/** 手册 XV：只有真正运行过（有产物/失败）的旧节点才允许自动标废。 */
export function shouldDeprecateReplacedNode(oldNode: LayoutNode | undefined): boolean {
  return Boolean(oldNode && !isNodeExplicitlyDeprecated(oldNode) && hasRunEvidence(oldNode));
}

function overlaps(
  candidateX: number,
  candidateY: number,
  size: { w: number; h: number },
  nodes: readonly LayoutNode[],
): LayoutNode | undefined {
  return nodes.find((node) => {
    const other = autoNodeSize(node);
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
  while (hit) {
    nextY = (Number(hit.y) || 0) + autoNodeSize(hit).h + LAYOUT_GAP_Y;
    hit = overlaps(x, nextY, size, nodes);
  }
  return nextY;
}

function activeBottom(nodes: readonly LayoutNode[]): number {
  const active = nodes.filter((node) => !isNodeExplicitlyDeprecated(node));
  if (!active.length) return LAYOUT_TOP;
  return Math.max(...active.map((node) => (Number(node.y) || LAYOUT_TOP) + estimateNodeSize(node).h));
}

export function deprecatedRowPosition(
  node: LayoutNode,
  nodes: readonly LayoutNode[],
  connections: readonly LayoutNode[] = [],
): { x: number; y: number } {
  const size = estimateNodeSize(node);
  const row = nodes.filter((item) => isNodeExplicitlyDeprecated(item) && String(item.id || '') !== String(node.id || ''));
  const x = LAYOUT_COL_ANCHOR + row.length * (size.w + LAYOUT_GAP_X);
  return { x, y: avoidOverlap(x, activeBottom(nodes) + LAYOUT_GAP_Y * 3, size, nodes) };
}

function isPostNode(node: LayoutNode): boolean {
  if (autoNodeType(node) === 'timeline' || (node.type === 'video' && node.model === 'ffmpeg')) return true;
  const producer = String(node.producedBy || node.toolName || node.agentTool || node.title || '');
  return /extract_video_frames|composite_video|后期|成片|合成/i.test(producer);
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
  const size = autoNodeSize(node);
  if (isNodeExplicitlyDeprecated(node)) return deprecatedRowPosition(node, nodes);
  const type = String(node.type || node.nodeType || 'image');
  const findNode = (id: string) => nodes.find((item) => String(item.id || '') === id);
  const tempId = String(node.tempId || node.id || '');
  const upstream = connections
    .filter((edge) => String(edge.to || edge.targetNodeId || '') === tempId)
    .map((edge) => findNode(String(edge.from || edge.sourceNodeId || '')))
    .filter((item): item is LayoutNode => Boolean(item));
  if (type === 'timeline' || node.sourceTimelineId) {
    const spec = node.timelineSpec as { clips?: LayoutNode[]; audioTracks?: LayoutNode[] } | undefined;
    const refs = new Set([node.sourceTimelineId, ...(spec?.clips || []).map(c => c.sourceNodeId),
      ...(spec?.audioTracks || []).map(t => t.sourceNodeId)].filter(Boolean));
    for (const item of nodes) if (refs.has(item.id) && !upstream.includes(item)) upstream.push(item);
  }
  const sourceVideo = upstream.find(item => item.type === 'timeline') || upstream.find(item => item.type === 'video');
  const isPost = isPostNode(node);

  let x = LAYOUT_COL_ANCHOR;
  let y = LAYOUT_TOP;
  if (isPost || type === 'video') {
    x = isPost ? LAYOUT_COL_POST : LAYOUT_COL_VIDEO;
    // 锚点横排后，视频和后期泳道随前一层的实际右边界右移。
    for (const item of nodes) {
      if (isNodeExplicitlyDeprecated(item)) continue;
      if (['generator', 'image', 'prompt'].includes(autoNodeType(item))
        || (isPost && item.type === 'video' && !isPostNode(item)) || upstream.includes(item)) {
        x = Math.max(x, (Number(item.x) || 0) + autoNodeSize(item).w + LAYOUT_GAP_X);
      }
    }
  }
  if (isPost) {
    const sourceY = sourceVideo ? Number(sourceVideo.y) || LAYOUT_TOP : LAYOUT_TOP;
    y = sourceY;
  } else if (type === 'video') {
    if (upstream.length) {
      const centers = upstream.map((item) => (Number(item.y) || LAYOUT_TOP) + estimateNodeSize(item).h / 2);
      y = centers.reduce((sum, value) => sum + value, 0) / centers.length - size.h / 2;
    } else {
      const sameColumn = nodes.filter((item) => String(item.type || '') === 'video' && Number(item.x) === x && !isNodeExplicitlyDeprecated(item));
      y = sameColumn.length
        ? Math.max(...sameColumn.map((item) => (Number(item.y) || LAYOUT_TOP) + estimateNodeSize(item).h)) + LAYOUT_GAP_Y
        : LAYOUT_TOP + 300;
    }
  } else if (['generator', 'image', 'prompt'].includes(type)) {
    x = LAYOUT_COL_ANCHOR;
    const sameColumn = nodes.filter((item) => ['generator', 'image', 'prompt'].includes(String(item.type || '')) && Number(item.x) === LAYOUT_COL_ANCHOR && !isNodeExplicitlyDeprecated(item));
    y = sameColumn.length
      ? Math.max(...sameColumn.map((item) => (Number(item.y) || LAYOUT_TOP) + estimateNodeSize(item).h)) + LAYOUT_GAP_Y
      : LAYOUT_TOP;
  }
  return { x, y: avoidOverlap(x, y, size, nodes) };
}

/** 只定位本批新节点。先排无依赖的同类行，再按已解析的引用放置下游。 */
export function positionCreatedNodes(
  created: LayoutNode[], existing: LayoutNode[], connections: LayoutNode[],
  resolve: (node: LayoutNode, placed: LayoutNode[], edges: LayoutNode[]) => { x: number; y: number },
) {
  const placed = [...existing];
  const pending = new Set(created);
  const parents = new Map<string, string[]>();
  for (const edge of connections) {
    const to = String(edge.to || edge.targetNodeId);
    if (!parents.has(to)) parents.set(to, []);
    parents.get(to)!.push(String(edge.from || edge.sourceNodeId));
  }
  // 单图返工沿用唯一参考时无需标废原图。右侧被占用则继续按原泳道避让。
  if (created.length === 1 && created[0].type === 'generator') {
    const node = created[0];
    const refs = parents.get(String(node.id));
    const sourceId = String(node.replacesNodeId || '').split(':').pop() || (refs?.length === 1 ? refs[0] : '');
    const source = sourceId && existing.find(n => n.id === sourceId);
    if (source && ['generator', 'image', 'imageRepairAgent'].includes(autoNodeType(source))) {
      const x = Number(source.x) + autoNodeSize(source).w + LAYOUT_GAP_X;
      const y = Number(source.y);
      if (Number.isFinite(x) && Number.isFinite(y) && !overlaps(x, y, autoNodeSize(node), existing)) {
        Object.assign(node, { x, y });
        return;
      }
    }
  }
  for (const type of ['image', 'prompt', 'generator', 'video']) {
    const group = created.filter(n => n.type === type && !parents.has(String(n.id))
      && !isPostNode(n) && !isNodeExplicitlyDeprecated(n));
    if (!group.length) continue;
    const origin = resolve(group[0], placed, connections);
    let y = origin.y;
    for (let i = 0; i < group.length; i += 3) {
      const row = group.slice(i, i + 3);
      const sizes = row.map(autoNodeSize);
      const w = sizes.reduce((sum, size) => sum + size.w, 0) + (row.length - 1) * LAYOUT_GAP_X;
      const h = Math.max(...sizes.map(size => size.h));
      // 整行一起避让，避免第三张遇到障碍时单独掉到下一行。
      y = avoidOverlap(origin.x, y, { w, h }, placed);
      let x = origin.x;
      row.forEach((node, index) => {
        Object.assign(node, { x, y });
        x += sizes[index].w + LAYOUT_GAP_X;
        placed.push(node);
        pending.delete(node);
      });
      y += h + 320; // 为下方的生成控制台留空
    }
  }
  const waiting = new Set(Array.from(pending, n => String(n.id)));
  while (pending.size) {
    // 互相引用时按原顺序打破环，仍走碰撞避让。
    const node = [...pending].find(n => !parents.get(String(n.id))?.some(id => waiting.has(id)))
      ?? pending.values().next().value!;
    Object.assign(node, resolve(node, placed, connections));
    placed.push(node);
    pending.delete(node);
    waiting.delete(String(node.id));
  }
}

export function isImageAsset(node: LayoutNode | undefined) {
  return node?.type === 'generator' || node?.type === 'imageRepairAgent'
    || (node?.type === 'image' && (!node.mediaKind || node.mediaKind === 'image'));
}

/** 自动标废 v1，并把它下沉到废片横排。未运行节点不会命中。 */
export function markReplacedNodeDeprecated(
  nodes: LayoutNode[],
  oldId: string,
  newId: string,
): LayoutNode | null {
  const oldNode = nodes.find((node) => String(node.id || '') === oldId);
  if (!shouldDeprecateReplacedNode(oldNode)) return null;
  // 分组无法安全重排时，也不能提前将旧图移入废片行。
  if (isImageAsset(oldNode) && isImageAsset(nodes.find(n => n.id === newId))) {
    const frames = nodes.filter(n => n.type === 'group' && Array.isArray(n.items) && n.items.includes(oldId));
    const frame = frames[0];
    if (frames.length > 1 || frame?.locked) return null;
    if (frame) {
      const ids = new Set(frame.items as string[]);
      if (nodes.some(n => ids.has(String(n.id)) && (n.locked || ['group','imageBatch','promptGroup'].includes(String(n.type))))) return null;
    }
  }
  oldNode.deprecated = true;
  oldNode.supersededBy = newId;
  oldNode.deprecatedAt = Date.now();
  const position = deprecatedRowPosition(oldNode, nodes);
  oldNode.x = position.x;
  oldNode.y = position.y;
  return oldNode;
}

export type AutoLayoutMode = 'auto' | 'flow' | 'grid';

export type AutoLayoutOptions = {
  mode?: AutoLayoutMode | string;
  nodeIds?: readonly string[];
};

export type AutoLayoutUpdate = {
  id: string;
  x: number;
  y: number;
};

export type AutoLayoutResult = {
  mode: AutoLayoutMode;
  arrangedCount: number;
  componentsCount: number;
  updates: AutoLayoutUpdate[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
};

const AUTO_FLOW_GAP_X = 72;
const AUTO_FLOW_GAP_Y = 40;
const AUTO_GRID_GAP_X = 32;
const AUTO_GRID_GAP_Y = 32;
const AUTO_COMPONENT_GAP_Y = 96;
const AUTO_DEP_TOP_EXTRA = 24;
const AUTO_DEP_GAP_X = 48;

const AUTO_FLOW_NODE_ORDER: Record<string, number> = {
  image: 0,
  prompt: 1,
  group: 2,
  promptGroup: 2,
  loop: 3,
  llm: 4,
  generator: 5,
  replicaAgent: 5,
  imageRepairAgent: 5,
  videoReverse: 5,
  slotsLoopVideoAgent: 5,
  mxShellPromptAgent: 5,
  mxShellPolishAgent: 5,
  deepWhiteShotAgent: 5,
  screenwritingAgent: 5,
  viewpointAgent: 5,
  pixarAdScriptAgent: 5,
  msgen: 5,
  video: 5,
  timeline: 6,
  rh: 5,
  textOutput: 6,
  mxShellPromptView: 6,
  deepWhiteShotView: 6,
  output: 6,
  frameStack: 6,
  imageBatch: 6,
};

function autoNodeType(node: LayoutNode): string {
  return String(node.type || node.nodeType || 'image');
}

function autoNodeSize(node: LayoutNode): { w: number; h: number } {
  const est = estimateNodeSize(node);
  if (isPlanText(node)) return est;
  const w = Number(node.w);
  const h = Number(node.h);
  return {
    w: Number.isFinite(w) && w > 0 ? Math.max(w, est.w) : est.w,
    h: Number.isFinite(h) && h > 0 ? Math.max(h, est.h) : est.h,
  };
}

function normalizeAutoLayoutMode(raw: unknown): AutoLayoutMode {
  if (raw === 'flow' || raw === 'grid') return raw;
  return 'auto';
}

function assignAutoFlowLayers(
  nodeIds: readonly string[],
  edges: ReadonlyArray<{ from: string; to: string }>,
): Map<string, number> {
  const layer = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  let changed = true;
  for (let guard = 0; changed && guard < nodeIds.length * 4; guard += 1) {
    changed = false;
    for (const edge of edges) {
      const fromLayer = layer.get(edge.from);
      const toLayer = layer.get(edge.to);
      if (fromLayer === undefined || toLayer === undefined) continue;
      const next = fromLayer + 1;
      if (next > toLayer) {
        layer.set(edge.to, next);
        changed = true;
      }
    }
  }
  return layer;
}

function findAutoConnectedComponents(
  nodeIds: readonly string[],
  edges: ReadonlyArray<{ from: string; to: string }>,
  nodeById: ReadonlyMap<string, LayoutNode>,
): string[][] {
  const idSet = new Set(nodeIds);
  const adj = new Map<string, Set<string>>(nodeIds.map((id) => [id, new Set<string>()]));
  for (const edge of edges) {
    if (!idSet.has(edge.from) || !idSet.has(edge.to)) continue;
    adj.get(edge.from)?.add(edge.to);
    adj.get(edge.to)?.add(edge.from);
  }
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const id of nodeIds) {
    if (visited.has(id)) continue;
    const comp: string[] = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      comp.push(cur);
      for (const nb of adj.get(cur) || []) {
        if (!visited.has(nb)) stack.push(nb);
      }
    }
    components.push(comp);
  }
  const minCoord = (comp: string[], key: 'x' | 'y') =>
    Math.min(...comp.map((id) => {
      const v = Number(nodeById.get(id)?.[key]);
      return Number.isFinite(v) ? v : 0;
    }));
  components.sort((a, b) => {
    const dy = minCoord(a, 'y') - minCoord(b, 'y');
    if (Math.abs(dy) > 48) return dy;
    return minCoord(a, 'x') - minCoord(b, 'x');
  });
  return components;
}

/**
 * 纯函数全画布/子集自动排版：
 * - `'auto'`：连线连通分量拓扑从左到右分层 + 孤立节点 4 列网格 + 分量垂直堆叠 + AABB 防重叠 + 废弃沉底；
 * - `'grid'`：全部活跃节点按最多 4 列网格；
 * - `'flow'`：全部连通分量拓扑分层，其余孤立节点网格收尾。
 */
export function computeCanvasAutoLayout(
  nodes: readonly LayoutNode[],
  connections: readonly LayoutNode[] = [],
  options: AutoLayoutOptions = {},
): AutoLayoutResult {
  const mode = normalizeAutoLayoutMode(options.mode);
  const allNodes = nodes.filter((n) => Boolean(String(n?.id || '').trim()));
  const nodeById = new Map<string, LayoutNode>();
  for (const node of allNodes) {
    nodeById.set(String(node.id), node);
  }

  const subsetIdsRaw = Array.isArray(options.nodeIds)
    ? options.nodeIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const hasSubset = subsetIdsRaw.length > 0;
  const subsetSet = new Set(subsetIdsRaw);

  const childIds = new Set<string>();
  const containerChildren = new Map<string, string[]>();
  for (const node of allNodes) {
    const type = autoNodeType(node);
    if ((type === 'group' || type === 'promptGroup' || type === 'imageBatch') && Array.isArray(node.items)) {
      const items = (node.items as unknown[]).map((id) => String(id || '').trim()).filter(Boolean);
      containerChildren.set(String(node.id), items);
      if (!hasSubset) {
        for (const cid of items) childIds.add(cid);
      }
    }
  }

  const targetNodes = hasSubset
    ? allNodes.filter((n) => subsetSet.has(String(n.id)))
    : allNodes.filter((n) => !childIds.has(String(n.id)));

  if (targetNodes.length < 2) {
    let minX = 0;
    let minY = 0;
    let maxX = 0;
    let maxY = 0;
    if (targetNodes.length === 1) {
      const only = targetNodes[0];
      const x = Number(only.x);
      const y = Number(only.y);
      const sz = autoNodeSize(only);
      minX = Number.isFinite(x) ? x : 0;
      minY = Number.isFinite(y) ? y : 0;
      maxX = minX + sz.w;
      maxY = minY + sz.h;
    }
    return {
      mode,
      arrangedCount: 0,
      componentsCount: 0,
      updates: [],
      bounds: { minX, minY, maxX, maxY },
    };
  }

  const deprecatedNodes = targetNodes.filter(isNodeExplicitlyDeprecated);
  const activeNodes = targetNodes.filter((n) => !isNodeExplicitlyDeprecated(n));
  const anchorPool = activeNodes.length ? activeNodes : targetNodes;
  const anchorXs = anchorPool.map((n) => Number(n.x)).filter(Number.isFinite);
  const anchorYs = anchorPool.map((n) => Number(n.y)).filter(Number.isFinite);
  const startX = anchorXs.length ? Math.round(Math.min(...anchorXs)) : 120;
  const startY = anchorYs.length ? Math.round(Math.min(...anchorYs)) : (hasSubset ? 120 : LAYOUT_TOP);

  const activeIdSet = new Set(activeNodes.map((n) => String(n.id)));
  const internalEdges: Array<{ from: string; to: string }> = [];
  const edgeSeen = new Set<string>();
  for (const rawEdge of connections) {
    const from = String(rawEdge.from || rawEdge.sourceNodeId || '').trim();
    const to = String(rawEdge.to || rawEdge.targetNodeId || '').trim();
    if (!from || !to || from === to) continue;
    if (!activeIdSet.has(from) || !activeIdSet.has(to)) continue;
    const key = `${from}->${to}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    internalEdges.push({ from, to });
  }

  const connectedIdSet = new Set<string>();
  for (const edge of internalEdges) {
    connectedIdSet.add(edge.from);
    connectedIdSet.add(edge.to);
  }

  const positions = new Map<string, { x: number; y: number; w: number; h: number }>();
  const placeNode = (id: string, x: number, y: number) => {
    const node = nodeById.get(id);
    if (!node) return { w: 0, h: 0 };
    const size = autoNodeSize(node);
    positions.set(id, { x: Math.round(x), y: Math.round(y), w: size.w, h: size.h });
    return size;
  };

  const placeGridBlock = (gridNodes: LayoutNode[], originX: number, originY: number): number => {
    if (!gridNodes.length) return originY;
    const sorted = [...gridNodes].sort((a, b) => {
      const ay = Number(a.y || 0);
      const by = Number(b.y || 0);
      if (Math.abs(ay - by) > 48) return ay - by;
      return Number(a.x || 0) - Number(b.x || 0);
    });
    const cols = Math.min(4, Math.ceil(Math.sqrt(sorted.length)));
    const rows: LayoutNode[][] = [];
    for (let i = 0; i < sorted.length; i += cols) {
      rows.push(sorted.slice(i, i + cols));
    }
    const colWidths = Array<number>(cols).fill(0);
    for (const row of rows) {
      row.forEach((node, colIdx) => {
        colWidths[colIdx] = Math.max(colWidths[colIdx], autoNodeSize(node).w);
      });
    }
    let curY = originY;
    for (const row of rows) {
      let curX = originX;
      let rowH = 0;
      row.forEach((node, colIdx) => {
        const size = placeNode(String(node.id), curX, curY);
        curX += colWidths[colIdx] + AUTO_GRID_GAP_X;
        rowH = Math.max(rowH, size.h);
      });
      curY += rowH + AUTO_GRID_GAP_Y;
    }
    return curY - AUTO_GRID_GAP_Y;
  };

  const placeFlowComponent = (
    compIds: string[],
    originX: number,
    originY: number,
    edges: ReadonlyArray<{ from: string; to: string }>,
  ): number => {
    const compSet = new Set(compIds);
    const compEdges = edges.filter((e) => compSet.has(e.from) && compSet.has(e.to));
    const layerMap = assignAutoFlowLayers(compIds, compEdges);
    const layers = new Map<number, LayoutNode[]>();
    for (const id of compIds) {
      const node = nodeById.get(id);
      if (!node) continue;
      const layer = layerMap.get(id) ?? 0;
      const bucket = layers.get(layer) || [];
      bucket.push(node);
      layers.set(layer, bucket);
    }
    let curX = originX;
    let maxBottom = originY;
    const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
    for (const layerKey of sortedLayers) {
      const col = layers.get(layerKey)!;
      col.sort((a, b) => {
        const oa = AUTO_FLOW_NODE_ORDER[autoNodeType(a)] ?? 99;
        const ob = AUTO_FLOW_NODE_ORDER[autoNodeType(b)] ?? 99;
        if (oa !== ob) return oa - ob;
        return Number(a.y || 0) - Number(b.y || 0);
      });
      let maxW = 0;
      let colY = originY;
      for (const node of col) {
        const size = placeNode(String(node.id), curX, colY);
        maxW = Math.max(maxW, size.w);
        maxBottom = Math.max(maxBottom, colY + size.h);
        colY += size.h + AUTO_FLOW_GAP_Y;
      }
      curX += maxW + AUTO_FLOW_GAP_X;
    }
    return maxBottom;
  };

  let curY = startY;
  let componentsCount = 0;

  if (mode === 'grid') {
    if (activeNodes.length) {
      const bottom = placeGridBlock(activeNodes, startX, curY);
      curY = bottom + AUTO_COMPONENT_GAP_Y;
      componentsCount = 1;
    }
  } else {
    const flowIds = activeNodes
      .filter((n) => connectedIdSet.has(String(n.id)))
      .map((n) => String(n.id));
    const isolated = activeNodes.filter((n) => !connectedIdSet.has(String(n.id)));

    if (flowIds.length) {
      const components = findAutoConnectedComponents(flowIds, internalEdges, nodeById);
      componentsCount += components.length;
      for (const comp of components) {
        const compBottom = placeFlowComponent(comp, startX, curY, internalEdges);
        curY = compBottom + AUTO_COMPONENT_GAP_Y;
      }
    }

    if (isolated.length) {
      if (mode === 'flow' && !flowIds.length) {
        // 无任何连线但显式请求 flow 时，沿类型阶层从左到右按列排布
        const layers = new Map<number, LayoutNode[]>();
        for (const node of isolated) {
          const rank = AUTO_FLOW_NODE_ORDER[autoNodeType(node)] ?? 99;
          const bucket = layers.get(rank) || [];
          bucket.push(node);
          layers.set(rank, bucket);
        }
        let colX = startX;
        let maxBottom = curY;
        for (const rank of [...layers.keys()].sort((a, b) => a - b)) {
          const col = layers.get(rank)!.sort((a, b) => Number(a.y || 0) - Number(b.y || 0));
          let maxW = 0;
          let colY = curY;
          for (const node of col) {
            const size = placeNode(String(node.id), colX, colY);
            maxW = Math.max(maxW, size.w);
            maxBottom = Math.max(maxBottom, colY + size.h);
            colY += size.h + AUTO_FLOW_GAP_Y;
          }
          colX += maxW + AUTO_FLOW_GAP_X;
        }
        curY = maxBottom + AUTO_COMPONENT_GAP_Y;
        componentsCount += layers.size;
      } else {
        const gridBottom = placeGridBlock(isolated, startX, curY);
        curY = gridBottom + AUTO_COMPONENT_GAP_Y;
        componentsCount += 1;
      }
    }
  }

  if (deprecatedNodes.length) {
    const depSorted = [...deprecatedNodes].sort((a, b) => Number(a.x || 0) - Number(b.x || 0));
    const depY = curY + AUTO_DEP_TOP_EXTRA;
    let depX = startX;
    for (const node of depSorted) {
      const size = placeNode(String(node.id), depX, depY);
      depX += size.w + AUTO_DEP_GAP_X;
    }
    componentsCount += 1;
  }

  // AABB 零重叠兜底：按 (y, x) 顺序校验已放置目标节点，碰撞时顺移 y
  const placedEntries = [...positions.entries()].sort((a, b) => (a[1].y - b[1].y) || (a[1].x - b[1].x));
  const settled: Array<{ id: string; x: number; y: number; w: number; h: number }> = [];
  for (const [id, rect] of placedEntries) {
    let nextY = rect.y;
    for (let guard = 0; guard < 200; guard += 1) {
      const collider = settled.find((other) => (
        rect.x < other.x + other.w
        && rect.x + rect.w > other.x
        && nextY < other.y + other.h
        && nextY + rect.h > other.y
      ));
      if (!collider) break;
      nextY = collider.y + collider.h + AUTO_FLOW_GAP_Y;
    }
    rect.y = Math.round(nextY);
    settled.push({ id, ...rect });
  }

  // 若整盘排布移动了容器，同时把容器内子节点按同 delta 写入更新列表
  if (!hasSubset) {
    for (const [containerId, children] of containerChildren.entries()) {
      const containerPos = positions.get(containerId);
      const containerNode = nodeById.get(containerId);
      if (!containerPos || !containerNode) continue;
      const dx = containerPos.x - (Number(containerNode.x) || 0);
      const dy = containerPos.y - (Number(containerNode.y) || 0);
      for (const cid of children) {
        if (positions.has(cid)) continue;
        const childNode = nodeById.get(cid);
        if (!childNode) continue;
        const cSize = autoNodeSize(childNode);
        positions.set(cid, {
          x: Math.round((Number(childNode.x) || 0) + dx),
          y: Math.round((Number(childNode.y) || 0) + dy),
          w: cSize.w,
          h: cSize.h,
        });
      }
    }
  }

  const updates: AutoLayoutUpdate[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const node of allNodes) {
    const id = String(node.id);
    const pos = positions.get(id);
    if (!pos) continue;
    updates.push({ id, x: pos.x, y: pos.y });
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + pos.w);
    maxY = Math.max(maxY, pos.y + pos.h);
  }

  if (!updates.length) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  return {
    mode,
    arrangedCount: updates.length,
    componentsCount,
    updates,
    bounds: { minX, minY, maxX, maxY },
  };
}
