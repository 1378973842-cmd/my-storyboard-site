import type { CanvasNodeSnapshot } from '../types.js';
import { timelineSourceKind } from '../../../lib/timelineSpec.js';
import { estimateNodeSize, isImageAsset, isNodeExplicitlyDeprecated, isPlanText, LAYOUT_GAP_X, LAYOUT_GAP_Y, LAYOUT_SAFE } from './canvasLayout.js';

const LABELS = {
  character: '角色资产', scene: '场景资产', prop: '道具资产',
  audio: '声音素材', shot: '镜头制作', delivery: '成片交付',
} as const;
export type AssetKind = keyof typeof LABELS;
type GroupSpec = { kind: AssetKind; key: string; label: string };
export type AssetNode = CanvasNodeSnapshot & {
  agentAssetKind?: AssetKind;
  agentGroupKey?: string;
  agentGroupOptOut?: boolean;
  agentGroup?: GroupSpec & { managed?: boolean };
};
export type CreatedAsset = AssetNode & { assetKind?: AssetKind; groupLabel?: string };

// 与原生 fitGroupFrameToChildren 一致，框与成员均使用世界坐标。
const PAD_X = 24, PAD_TOP = 56, PAD_BOTTOM = 24;
const GROUP_TITLE_HEIGHT = 44;
const MAX_ITEMS = 100;
const COLUMNS = 3;

function cleanLabel(value: unknown): string {
  return typeof value === 'string' ? Array.from(value.replace(/\s+/g, ' ').trim()).slice(0, 80).join('').trim() : '';
}

function inferKind(node: AssetNode): AssetKind | undefined {
  if (node.type === 'audio' || node.mediaKind === 'audio') return 'audio';
  if (!['image', 'generator', 'video', 'output'].includes(node.type)) return;
  if (typeof node.mode === 'string' && Object.hasOwn(LABELS, node.mode)) return node.mode as AssetKind;
  const text = [node.floatTitle || node.title || node.name, node.mode].join(' ');
  const matches: AssetKind[] = [];
  if (/角色|人物|定妆/.test(text)) matches.push('character');
  if (/场景|空镜/.test(text)) matches.push('scene');
  if (/道具/.test(text)) matches.push('prop');
  if (/成片|交付/.test(text)) matches.push('delivery');
  if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  return node.type === 'video' ? 'shot' : undefined;
}

function isTimelineDelivery(node: AssetNode) {
  return (node.model === 'ffmpeg' || !!node.sourceTimelineId) && timelineSourceKind(node) === 'video';
}

function groupSpec(node: CreatedAsset): GroupSpec | undefined {
  // 时间线导出优先于标题推断及旧画布残留的 shot 标签。
  if (isTimelineDelivery(node)) return { kind: 'delivery', key: 'delivery', label: LABELS.delivery };
  const custom = cleanLabel(node.groupLabel);
  const kind = node.assetKind ?? (custom ? 'shot' : node.agentAssetKind ?? inferKind(node));
  if (!kind || !Object.hasOwn(LABELS, kind)) return;
  const saved = node.agentGroupKey?.startsWith('shot:') ? cleanLabel(node.agentGroupKey.slice(5)) : '';
  const label = kind === 'shot' ? custom || saved || LABELS.shot : LABELS[kind];
  return { kind, label, key: label === LABELS[kind] ? kind : `shot:${label}` };
}

function movable(node: AssetNode) {
  return !node.locked && !node.agentGroupOptOut && !isNodeExplicitlyDeprecated(node) && !node.supersededBy;
}

function acceptsGroup(frame: AssetNode, spec: GroupSpec) {
  const meta = frame.agentGroup;
  return frame.type === 'group' && movable(frame) && meta?.managed !== false
    && meta?.key === spec.key && meta.kind === spec.kind && Array.isArray(frame.items)
    && !!(frame.name || frame.floatTitle)
    && [frame.name, frame.floatTitle].every(value => value == null || value === meta.label);
}

function isContainer(node: AssetNode) {
  return ['group', 'imageBatch', 'promptGroup'].includes(node.type);
}

function sizeOf(node: AssetNode) {
  const fallback = estimateNodeSize(node);
  if (isPlanText(node) || ['generator', 'image', 'video'].includes(node.type)) return fallback;
  return {
    w: Number.isFinite(node.w) && node.w > 0 ? node.w : fallback.w,
    h: Number.isFinite(node.h) && node.h > 0 ? node.h : fallback.h,
  };
}

// 服务端按图台比例预排，画布端可用实测世界尺寸复算。只返回几何信息。
export function assetFrameGeometry(
  board: ReadonlyMap<string, AssetNode>, frame: AssetNode, members: AssetNode[], measure = sizeOf,
) {
  const widths = Array<number>(COLUMNS).fill(0);
  const heights: number[] = [];
  members.forEach((node, i) => {
    const { w, h } = measure(node);
    const row = Math.floor(i / COLUMNS);
    widths[i % COLUMNS] = Math.max(widths[i % COLUMNS], w);
    heights[row] = Math.max(heights[row] || 0, h);
  });
  const offsets = (sizes: number[], gap: number) => {
    const starts = [0];
    for (let i = 1; i < sizes.length; i++) starts.push(starts[i - 1] + sizes[i - 1] + gap);
    return starts;
  };
  const cols = offsets(widths, LAYOUT_GAP_X);
  // 浮标题上探 44px，首行 56px 和行间 80px 已分别留出 12px 和 36px。
  const rows = offsets(heights, LAYOUT_GAP_Y);
  const lastCol = Math.min(members.length, COLUMNS) - 1;
  const w = Math.max(160, PAD_X * 2 + cols[lastCol] + widths[lastCol]);
  const h = Math.max(120, PAD_TOP + rows.at(-1)! + heights.at(-1)! + PAD_BOTTOM);
  const x = frame.x ?? (members[0].x ?? 0) - PAD_X;
  let y = frame.y ?? (members[0].y ?? 0) - PAD_TOP;

  // 按顶边顺序向下避让，排除本框和所有即将重新定位的成员。
  const ids = new Set(members.map(node => node.id));
  const obstacles = [...board.values()].filter(n => n.id !== frame.id && !ids.has(n.id));
  obstacles.sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
  for (const other of obstacles) {
    const left = other.x ?? 0, top = other.y ?? 0;
    if (top >= y + h + LAYOUT_SAFE) break;
    const size = measure(other);
    if (left < x + w + LAYOUT_SAFE && left + size.w + LAYOUT_SAFE > x && top + size.h + LAYOUT_SAFE > y - GROUP_TITLE_HEIGHT) {
      y = top + size.h + LAYOUT_GAP_Y + GROUP_TITLE_HEIGHT;
    }
  }
  const positions = members.map((_, i) => ({
    x: x + PAD_X + cols[i % COLUMNS], y: y + PAD_TOP + rows[Math.floor(i / COLUMNS)],
  }));
  return { x, y, w, h, positions };
}

function layoutFrame(board: Map<string, AssetNode>, frame: AssetNode, members: AssetNode[]) {
  const { positions, ...bounds } = assetFrameGeometry(board, frame, members);
  members.forEach((node, i) => board.set(node.id, {
    ...node, ...positions[i],
    // 手动框不转为托管框。混合组只共享布局，参考图不能被改成 delivery。
    ...(frame.agentGroup && {
      agentAssetKind: frame.agentGroup.key.startsWith('production:') ? node.agentAssetKind : frame.agentGroup.kind,
      agentGroupKey: frame.agentGroup.key,
    }),
  }));
  board.set(frame.id, { ...frame, ...bounds, items: members.map(node => node.id) });
}

/** 输入为已分配真实 ID 的节点。返回完整节点列表，仅整理本批触及的类别，不接收或改写连线。 */
export function planAssetGroups(
  existing: readonly AssetNode[], created: readonly CreatedAsset[],
  sourcesOf?: (node: AssetNode) => readonly string[],
): AssetNode[] {
  const board = new Map(existing.map(n => [n.id, n]));
  const containers = [...existing, ...created].filter(isContainer);
  const owners = new Map<string, string>();
  for (const group of containers) {
    if (!Array.isArray(group.items)) continue;
    // 多重归属时不自动修复，也不允许任何一个框挪动这个成员。
    for (const id of group.items) owners.set(id, owners.has(id) ? '' : group.id);
  }
  const replacements = new Map<string, string>();
  // 仅清理托管框里可确认归属的废片。任何受保护、缺失或多重归属的成员都阻止自动重排。
  const managedMembers = (frame: AssetNode) => {
    const members: AssetNode[] = [];
    for (const id of frame.items as string[]) {
      const n = board.get(replacements.get(id) ?? id);
      if (!n || n.locked || n.agentGroupOptOut || owners.get(n.id) !== frame.id || isContainer(n)) return;
      if (frame.agentGroup?.kind === 'shot' && isTimelineDelivery(n)) continue;
      if (movable(n)) members.push(n);
    }
    return members;
  };
  // 编辑版只继承制作组，不占用参考源的替换槽位。列表与入边可能指向同一视频。
  const editGroup = (node: CreatedAsset, sources: Set<string>): GroupSpec | undefined => {
    if (node.type !== 'video' || isTimelineDelivery(node) || cleanLabel(node.groupLabel) || node.replacesNodeId
      || (node.omniReferenceTaskType !== 'edit' && node.referenceTaskType !== 'edit')) return;
    // 上传视频可能是 image 节点，按时间线的媒体类型识别入边。
    const ids = new Set([...sources].filter(id => timelineSourceKind(board.get(id)) === 'video'));
    if (Array.isArray(node.referenceVideoNodeIds)) {
      for (const id of node.referenceVideoNodeIds) if (typeof id === 'string' && id) ids.add(id);
    }
    if (ids.size !== 1) return;
    const source = board.get([...ids][0]);
    if (!source || timelineSourceKind(source) !== 'video' || !movable(source) || isTimelineDelivery(source)) return;

    const owner = owners.get(source.id);
    const frame = owner === undefined
      ? containers.find(n => n.agentGroup && n.agentGroup.key === source.agentGroupKey)
      : board.get(owner);
    if (owner !== undefined && !frame) return; // 多重归属或缺失框
    const key = frame ? frame.agentGroup?.key : source.agentGroupKey;
    if (typeof key !== 'string' || !key) return;
    if (frame) {
      const meta = frame.agentGroup;
      if (!meta || !acceptsGroup(frame, meta) || !managedMembers(frame)) return;
      // 单图与视频共用的制作框保留原 key，不另建交付组。
      if (meta.kind === 'delivery' && key.startsWith('production:')) return meta;
      if (meta.kind !== 'shot') return;
    }
    const spec = groupSpec({ id: source.id, type: 'video', assetKind: 'shot', agentGroupKey: key });
    return spec?.key === key ? spec : undefined;
  };
  const touched = new Map<string, GroupSpec>();
  const candidates = new Map<string, AssetNode[]>();
  const reservedFrames = new Set<string>();
  const singleVideo = created.filter(n => n.type === 'video').length === 1;
  for (const input of created) {
    if (!input.id || board.has(input.id)) continue;
    const { assetKind, groupLabel, ...node } = input;
    const oldId = String(node.replacesNodeId || '').trim().split(':').pop();
    const original = oldId && board.get(oldId);
    if (original && original.type === 'video' && node.type === 'video'
      && (owners.has(original.id) || original.locked || original.agentGroupOptOut)) {
      const owner = owners.get(original.id);
      const frame = owner && board.get(owner);
      const spec = groupSpec({ ...input, agentGroupKey: original.agentGroupKey ?? frame?.agentGroup?.key,
        agentAssetKind: original.agentAssetKind ?? frame?.agentGroup?.kind });
      if (frame && spec && acceptsGroup(frame, spec) && movable(node) && !original.locked
        && !original.agentGroupOptOut && !replacements.has(original.id)) {
        replacements.set(original.id, node.id);
        reservedFrames.add(frame.id);
        owners.set(node.id, frame.id);
      }
      board.set(node.id, node);
      continue;
    }
    if (original && isImageAsset(original) && isImageAsset(node)) {
      // 只有显式替换才继承原槽位。未分组、锁定或归属不唯一时保留返工布局，不按类别另组。
      const owner = owners.get(original.id);
      const frame = owner && board.get(owner);
      if (frame && frame.type === 'group' && !frame.locked && !original.locked && !replacements.has(original.id)) {
        replacements.set(original.id, node.id);
        reservedFrames.add(frame.id);
        node.agentAssetKind = original.agentAssetKind;
        node.agentGroupKey = original.agentGroupKey;
      }
      owners.set(node.id, owner || '');
      board.set(node.id, node);
      continue;
    }
    // 同类提示也不能把新镜头塞回它所引用的角色或素材框。
    const sources = new Set(isImageAsset(node) || node.type === 'video' ? sourcesOf?.(node) : []);
    for (const id of sources) {
      const owner = owners.get(id);
      const ref = board.get(id);
      if (owner && isImageAsset(ref) && timelineSourceKind(ref) !== 'video') reservedFrames.add(owner);
    }
    const spec = !isContainer(node) && movable(node) && !owners.has(node.id)
      && (editGroup(input, sources) ?? groupSpec(input));
    if (spec) {
      node.agentAssetKind = spec.kind;
      node.agentGroupKey = spec.key;
      if (sourcesOf && singleVideo && node.type === 'video' && spec.key === 'delivery') {
        const images = [...existing, ...created].filter(n =>
          sources.has(n.id) && ['image', 'generator', 'imageRepairAgent'].includes(n.type));
        const ref = images[0];
        if (images.length === 1 && existing.includes(ref) && movable(ref) && !owners.has(ref.id)) {
          const key = `production:${node.id}`;
          const title = [...cleanLabel(node.title || node.floatTitle || node.name)].slice(0, 18).join('')
            .replace(/(?:[\s·_-]*(?:制作|动画|视频|成片|短片))+$/, '');
          touched.set(key, { kind: 'delivery', key, label: (title || '视频') + '制作' });
          candidates.set(key, [ref, node]);
          owners.set(ref.id, key);
          owners.set(node.id, key);
        }
      }
      if (!owners.has(node.id)) touched.set(spec.key, spec);
    }
    board.set(node.id, node);
  }
  // 同一批替换按原成员顺序一次排完。旧素材仍在 board 中，作为避让障碍保留。
  for (const frame of containers) {
    if (frame.type !== 'group' || !Array.isArray(frame.items) || !frame.items.some(id => replacements.has(id))) continue;
    if (frame.items.some(id => board.get(replacements.get(id) ?? '')?.type === 'video')) {
      const members = managedMembers(frame);
      if (members?.length) layoutFrame(board, frame, members);
      continue;
    }
    const members = frame.items.map(id => board.get(replacements.get(id) ?? id)).filter(Boolean);
    if (members.some(n => n.locked || isContainer(n) || owners.get(n.id) !== frame.id)) continue;
    layoutFrame(board, frame, members);
  }
  for (const node of board.values()) {
    if (isContainer(node) || !movable(node) || owners.has(node.id)) continue;
    const key = node.type === 'video' && !isTimelineDelivery(node) && node.agentGroupKey?.startsWith('production:')
      ? node.agentGroupKey : groupSpec(node)?.key;
    if (!key || !touched.has(key)) continue;
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key)!.push(node);
  }
  for (const spec of touched.values()) {
    const loose = candidates.get(spec.key);
    if (!loose?.length) continue;
    for (const frame of containers) {
      if (reservedFrames.has(frame.id) || !acceptsGroup(frame, spec)) continue;
      const members = managedMembers(frame);
      if (!members || members.length >= MAX_ITEMS || members.length + loose.length < 2) continue;
      layoutFrame(board, frame, [...members, ...loose.splice(0, MAX_ITEMS - members.length)]);
      if (!loose.length) break;
    }
    while (loose.length >= 2) {
      const members = loose.splice(0, MAX_ITEMS);
      const base = `grp_${members[0].id}`;
      let id = base;
      for (let i = 2; board.has(id); i++) id = `${base}_${i}`;
      layoutFrame(board, {
        id, type: 'group', name: spec.label, floatTitle: spec.label, agentGroup: { ...spec, managed: true },
      }, members);
    }
  }
  return [...board.values()];
}
