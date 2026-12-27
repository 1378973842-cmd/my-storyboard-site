/**
 * 旧版双向合并的兼容接口。保存和软同步使用下方 mergeCanvasThreeWay。
 * 原则：本地结构为准（删除/断线不复活）；同 id 可吸取远端媒体更丰内容；
 * 坐标与表单文本始终本地（避免打字中被远端旧 prompt 冲掉）。
 *
 * 生图「删除其他图片」会缩短 history：不得因远端 history 更长就把已删图复活。
 */

/** 用户可编辑的标量/文本字段：充实远端媒体时不得覆盖 */
export const CANVAS_LOCAL_EDITOR_KEYS = [
  'prompt', 'text', 'story', 'raw_script', 'brief', 'material',
  'systemPrompt', 'userInput', 'chatInput', 'creative_idea', 'scene', 'atmosphere',
  'prefixPrompt', 'variablePrompt', 'director_hint', 'scene_name', 'style_description',
  'name', 'title', 'notes',
  'count', 'ratio', 'resolution', 'quality', 'model', 'apiProvider',
  'msgenModel', 'msCustomModel', 'msRatio', 'msResolution', 'msLoraId', 'msLoraStrength', 'msLoraEnabled',
  'msCustomRatioWidth', 'msCustomRatioHeight', 'msCustomWidth', 'msCustomHeight', 'msCustomRatio', 'msCustomSize',
  'customRatio', 'customSize', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight',
  'duration', 'durationSec', 'durationHint', 'mjChaos', 'mjStylize', 'mjWeird', 'mjIw', 'mjSv', 'mjQuality', 'mjHd', 'mjRaw',
  'previewLayout', 'primaryPinned', 'primaryUrl', 'previewIndex', 'historyOpen', 'disabled',
];

export function canvasNodeMergeScore(node) {
  if (!node || typeof node !== 'object') return 0;
  let score = 1;
  if (String(node.url || '').trim()) score += 10;
  // 有无结果台媒体用固定分，禁止按 history.length 加分——否则「删除其他图片」后本地更短会被远端旧稿盖回
  if (Array.isArray(node.history) && node.history.length) score += 2;
  if (Array.isArray(node.generatedOutputs) && node.generatedOutputs.length) score += 1;
  if (Array.isArray(node.previewRoundUrls) && node.previewRoundUrls.length) score += 1;
  if (String(node.prompt || node.text || '').trim()) score += 3;
  if (node.disabled) score -= 1;
  return score;
}

function pickLocalEditorFields(local) {
  const keep = {};
  if (!local || typeof local !== 'object') return keep;
  for (const key of CANVAS_LOCAL_EDITOR_KEYS) {
    if (Object.prototype.hasOwnProperty.call(local, key)) keep[key] = local[key];
  }
  keep.x = local.x;
  keep.y = local.y;
  keep.w = local.w;
  keep.h = local.h;
  keep.items = local.items;
  keep._userSized = local._userSized;
  keep._layoutW = local._layoutW;
  keep._layoutH = local._layoutH;
  // 本地已有结果列表时以本地为准（缩短=用户删过）；空数组仍允许吸取远端补图
  if (Array.isArray(local.history) && local.history.length) keep.history = local.history;
  if (Array.isArray(local.previewRoundUrls) && local.previewRoundUrls.length) {
    keep.previewRoundUrls = local.previewRoundUrls;
  }
  if (Array.isArray(local.generatedOutputs) && local.generatedOutputs.length) {
    keep.generatedOutputs = local.generatedOutputs;
  }
  return keep;
}

/** 本地节点集合为准；远端独有节点不并入（避免删了又回来）。 */
export function mergeCanvasNodeLists(localList, remoteList) {
  const remoteMap = new Map();
  for (const n of Array.isArray(remoteList) ? remoteList : []) {
    if (n?.id) remoteMap.set(n.id, n);
  }
  const out = [];
  for (const local of Array.isArray(localList) ? localList : []) {
    if (!local?.id) continue;
    const remote = remoteMap.get(local.id);
    if (!remote || timelineState(local) || timelineState(remote) || canvasNodeMergeScore(local) >= canvasNodeMergeScore(remote)) {
      out.push(local);
      continue;
    }
    out.push({
      ...remote,
      ...pickLocalEditorFields(local),
    });
  }
  return out;
}

/** 本地连线集合为准，避免刀切/删线被远端并集复活。 */
export function mergeCanvasConnectionLists(localList, _remoteList) {
  return Array.isArray(localList) ? localList.slice() : [];
}

/**
 * 就地充实 live 节点内容（保持对象引用，拖拽中的 dragNode.node 不脱节）。
 * 不新增远端独有节点；不覆盖本地表单文本。
 */
export function enrichLiveNodesFromRemote(liveNodes, remoteList) {
  const list = Array.isArray(liveNodes) ? liveNodes : [];
  const remoteMap = new Map();
  for (const n of Array.isArray(remoteList) ? remoteList : []) {
    if (n?.id) remoteMap.set(n.id, n);
  }
  let changed = false;
  for (const local of list) {
    if (!local?.id) continue;
    const remote = remoteMap.get(local.id);
    if (!remote || timelineState(local) || timelineState(remote) || canvasNodeMergeScore(local) >= canvasNodeMergeScore(remote)) continue;
    const keep = pickLocalEditorFields(local);
    Object.assign(local, remote, keep);
    delete local.running;
    delete local._pending;
    changed = true;
  }
  return changed;
}

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

// 工程与修订号、成片与回执分别是一个整体。不能按字段拼出一份从未存在过的版本。
export function timelineState(node) {
  if (node?.type === 'timeline') return [node.type, node.revision, node.timelineSpec, node.outputNodeId];
  if (node?.sourceTimelineId) return [node.type, node.model, node.sourceTimelineId, node.exportedRevision, node.exportDigest, node.url];
  return null;
}

export function validTimelineTransition(before, after) {
  if (before?.type === 'timeline') {
    return after.type === 'timeline' && (after.revision > before.revision ||
      (after.revision === before.revision && same(after.timelineSpec, before.timelineSpec)));
  }
  if (before?.sourceTimelineId && after.sourceTimelineId) {
    return before.sourceTimelineId === after.sourceTimelineId && after.model === 'ffmpeg'
      && (after.exportedRevision ?? 0) >= (before.exportedRevision ?? 0);
  }
  return true;
}

// 删素材保留片段以便提示缺源。删工程或成片只解除另一端的绑定，不级联删媒体。
export function detachTimelineBindings(nodes, removedIds) {
  const changed = [];
  for (const node of nodes) {
    if (node?.type === 'timeline' && removedIds.has(node.outputNodeId)) {
      delete node.outputNodeId;
      changed.push(node);
    } else if (node?.sourceTimelineId && removedIds.has(node.sourceTimelineId)) {
      delete node.sourceTimelineId;
      delete node.exportedRevision;
      delete node.exportDigest;
      changed.push(node);
    }
  }
  return changed;
}
const mediaLists = new Set(['history', 'generatedOutputs', 'previewRoundUrls', 'images']);
const mediaKey = item => item?.url || item?.id || JSON.stringify(item);

// 保留双方新产物，任何一方已裁掉的旧图都不能从另一方的历史里补回来。
function mergeMedia(base, local, remote) {
  const original = new Set((Array.isArray(base) ? base : []).map(mediaKey));
  const remoteKeys = new Set(remote.map(mediaKey));
  const result = local.filter(item => !original.has(mediaKey(item)) || remoteKeys.has(mediaKey(item)));
  const seen = new Set(result.map(mediaKey));
  for (const item of remote) {
    const key = mediaKey(item);
    if (!original.has(key) && !seen.has(key)) {
      result.push(item);
      seen.add(key);
    }
  }
  return result;
}

function indexById(list) {
  if (!Array.isArray(list)) return null;
  const map = new Map();
  for (const item of list) {
    if (!item?.id || map.has(item.id)) return null;
    map.set(item.id, item);
  }
  return map;
}

// 堆叠只保存展示关系。成员仍是原画布节点，移除顶层时按原序补位。
export function normalizeNodeStacks(stacks, nodeIds) {
  const result = [];
  const taken = new Set();
  for (const stack of stacks || []) {
    if (!stack?.id || !Array.isArray(stack.memberIds)) continue;
    const memberIds = [...new Set(stack.memberIds)].filter(id => nodeIds.has(id) && !taken.has(id));
    if (memberIds.length < 2 || memberIds.length > 50) continue;
    memberIds.forEach(id => taken.add(id));
    const activeNodeId = memberIds.includes(stack.activeNodeId) ? stack.activeNodeId : memberIds[0];
    result.push({id:stack.id, memberIds, activeNodeId, collapsed:!!stack.collapsed});
  }
  return result;
}

function mergeStackSettings(base, local, remote, nodeIds) {
  const settings = {...remote.settings, ...local.settings};
  const [before, ours, theirs] = [base, local, remote].map(doc => indexById(doc.settings?.stacks ?? []));
  if (!before || !ours || !theirs) return null;
  if (!before.size && !ours.size && !theirs.size) return settings;
  const merged = [];
  const taken = new Set();
  for (const id of new Set([...ours.keys(), ...theirs.keys()])) {
    const old = before.get(id), left = ours.get(id), right = theirs.get(id);
    if (!same(old, left) && !same(old, right) && !same(left, right)) return null;
    const stack = same(old, left) ? right : left;
    if (!stack) continue;
    if (!Array.isArray(stack.memberIds) || stack.memberIds.length > 50) return null;
    for (const member of stack.memberIds) {
      if (taken.has(member)) return null;
      taken.add(member);
    }
    merged.push(stack);
  }
  settings.stacks = normalizeNodeStacks(merged, nodeIds);
  return settings;
}

// null 表示不能安全重试。结果按本地原序排列，再追加远端新对象。
export function mergeCanvasThreeWay(base, local, remote, deletedNodeIds = new Set()) {
  if (!base || !local || !remote || base.id !== remote.id || base.id !== local.id) return null;
  const nodes = [];
  const connections = [];
  for (const key of ['nodes', 'connections']) {
    const before = indexById(base[key]);
    const ours = indexById(local[key]);
    const theirs = indexById(remote[key]);
    if (!before || !ours || !theirs) return null;
    const edge = key === 'connections';
    const result = edge ? connections : nodes;
    for (const [id, left] of ours) {
      const old = before.get(id);
      const right = theirs.get(id);
      if (!old) {
        // Agent 增量事件可能已提前送达同一新增项。
        if (!edge && right && !same(timelineState(left), timelineState(right))) return null;
        if (right && Object.keys(right).some(k => Object.hasOwn(left, k) && !same(left[k], right[k]))) return null;
        result.push(right ? {...right, ...left} : left);
        continue;
      }
      if (!right) {
        if (!same(left, old)) return null;
        continue;
      }
      if (!edge) {
        const original = timelineState(old), a = timelineState(left), b = timelineState(right);
        if (!validTimelineTransition(old, left) || !validTimelineTransition(old, right)) return null;
        if (!same(original, a) && !same(original, b) && !same(a, b)) return null;
      }
      const merged = { ...left };
      for (const field of new Set([...Object.keys(old), ...Object.keys(right)])) {
        const prev = old[field], a = left[field], b = right[field];
        if (same(b, prev) || same(a, b)) continue;
        if (same(a, prev)) {
          if (Object.hasOwn(right, field)) merged[field] = b;
          else delete merged[field];
        } else if (mediaLists.has(field) && Array.isArray(b) && (a == null || Array.isArray(a))) {
          merged[field] = mergeMedia(prev, a || [], b);
        } else if (edge || ['type', 'items', 'url'].includes(field)) {
          return null;
        }
        // 双方都编辑了同一个普通字段时保留本地值。
      }
      result.push(merged);
    }
    for (const [id, right] of theirs) {
      if (ours.has(id)) continue;
      if (!before.has(id)) {
        if (!edge && deletedNodeIds.has(id)) return null;
        result.push(right);
      } else if (edge ? !same(before.get(id), right)
        : !deletedNodeIds.has(id) || !same(timelineState(before.get(id)), timelineState(right))) return null;
    }
    // 换员与另一端删除并发时，变更过的框不能引用合并后已不存在的成员。
    if (!edge && nodes.some(n => n.type === 'group' && Array.isArray(n.items)
      && !same(n.items, before.get(n.id)?.items)
      && n.items.some(id => before.has(id) && (!ours.has(id) || !theirs.has(id))))) return null;
  }
  const ids = new Set(nodes.map(node => node.id));
  if (connections.some(edge => !ids.has(edge.from) || !ids.has(edge.to))) return null;
  const settings = mergeStackSettings(base, local, remote, ids);
  return settings && { nodes, connections, settings };
}
