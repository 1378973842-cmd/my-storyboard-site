import type { CanvasAction, CanvasNodeSnapshot } from '../types';
import { deliveryConfigDigest } from './runApproval';
import { currentTimelineOutput, timelineSourceUrl } from '../../../lib/timelineSpec.js';
import { actionReasonText } from './proposal';

// 本会话落板后还在的节点。语义名按 title、floatTitle、name，文件名不算。
// 都没有才用提案 reason。再没有就只留类型和 id，不编名字。
export type EffectedNode = {
  id: string;
  nodeType: string;
  label?: string;
};

const MEDIA_OUTPUT_KEYS = ['url', 'imageUrl', 'videoUrl', 'mediaUrl', 'resultUrl', 'src', 'generatedOutputs', 'history'] as const;

function readable(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || /\.(jpe?g|png|webp|gif|bmp|mp4|webm|mov|m4v|mkv)$/i.test(text)) return '';
  return text;
}

export function semanticEffectLabel(
  node: Record<string, unknown> | undefined,
  reason?: string,
): string {
  const label = readable(node?.title) || readable(node?.floatTitle) || readable(node?.name) || readable(reason);
  return label.slice(0, 80);
}

export function parseEffectedNodes(raw: unknown): EffectedNode[] {
  const list = typeof raw === 'string' ? (() => {
    try { return JSON.parse(raw); } catch { return []; }
  })() : raw;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const nodes: EffectedNode[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { id?: unknown; nodeType?: unknown; label?: unknown };
    const id = String(record.id || '').trim();
    const nodeType = String(record.nodeType || '').trim();
    if (!id || !nodeType || seen.has(id)) continue;
    seen.add(id);
    const label = semanticEffectLabel(undefined, typeof record.label === 'string' ? record.label : '');
    nodes.push({ id, nodeType, ...(label ? { label } : {}) });
  }
  return nodes;
}

export function mergeEffectedNodes(current: readonly EffectedNode[], incoming: readonly EffectedNode[]): EffectedNode[] {
  const map = new Map(current.map((node) => [node.id, node]));
  for (const node of incoming) {
    if (!node.id || !node.nodeType) continue;
    const prev = map.get(node.id);
    const label = node.label || prev?.label;
    map.set(node.id, { id: node.id, nodeType: node.nodeType, ...(label ? { label } : {}) });
  }
  return [...map.values()];
}

/** 清单每格一行：id | 类型 | 状态 | 名字。状态由浏览器按 mediaRunState 现算后随请求带来，和气泡标签同一个来源。 */
export function effectedLine(
  nodes: readonly EffectedNode[],
  states: Readonly<Record<string, MediaRunState>> = {},
): string {
  if (!nodes.length) return '';
  const rows = nodes.map((node) => [node.id, node.nodeType, ledgerStateLabel(node.nodeType, states[node.id]), node.label]
    .filter(Boolean)
    .join(' | '));
  return ['已生效清单：', ...rows].join('\n');
}

export function ledgerStateLabel(nodeType: string, state: MediaRunState | undefined): string {
  if (!state) return '不在画布上';
  if (isSavedTextNode(nodeType)) return '已保存';
  if (state === 'failed') return '执行失败';
  return state === 'generated' ? '已生成' : '已创建（未生成）';
}

/** 请求体里的三态表。只收已知的三种值，id 截断，最多 400 条。 */
export function parseRunStates(raw: unknown): Record<string, MediaRunState> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, MediaRunState> = {};
  for (const [id, value] of Object.entries(raw).slice(0, 400)) {
    if (value === 'created' || value === 'generated' || value === 'failed') out[id.slice(0, 120)] = value;
  }
  return out;
}

function resolveId(id: string, idMap: Record<string, string>): string {
  const key = id.trim();
  return idMap[key] || key;
}

export function effectedFromApply(
  actions: readonly CanvasAction[],
  idMap: Record<string, string>,
  nodes: readonly CanvasNodeSnapshot[],
): EffectedNode[] {
  const incoming: EffectedNode[] = [];
  for (const action of actions) {
    if (action.type !== 'create_node') continue;
    const id = resolveId(String(action.tempId || ''), idMap);
    if (!id) continue;
    const node = nodes.find((item) => item.id === id);
    const label = semanticEffectLabel(
      node || {
        title: action.initialParams?.title,
        floatTitle: action.initialParams?.floatTitle,
        name: action.initialParams?.name,
      },
      actionReasonText(action),
    );
    incoming.push({ id, nodeType: action.nodeType, ...(label ? { label } : {}) });
  }
  return mergeEffectedNodes([], incoming);
}

export function changelogFromActions(actions: readonly CanvasAction[], idMap: Record<string, string>): string {
  const lines: string[] = [];
  for (const action of actions) {
    if (action.type === 'create_node') {
      lines.push(`createNode: ${resolveId(String(action.tempId || ''), idMap)}（${action.nodeType}）`);
    } else if (action.type === 'update_node_params') {
      lines.push(`updateNode: ${resolveId(action.nodeId, idMap)}`);
    } else if (action.type === 'execute_node_skill') {
      lines.push(`executeNode: ${resolveId(action.nodeId, idMap)}`);
    }
  }
  const connects = actions.filter((action) => action.type === 'connect_nodes');
  if (connects.length) {
    const detail = connects.map((action) => (
      action.type === 'connect_nodes'
        ? `${resolveId(action.sourceNodeId, idMap)} → ${resolveId(action.targetNodeId, idMap)}`
        : ''
    )).filter(Boolean).join(', ');
    lines.push(`connectNodes: ${connects.length} 条（${detail}）`);
  }
  return lines.join('\n');
}

export function isSavedTextNode(nodeType: string): boolean {
  return nodeType === 'text' || nodeType === 'prompt';
}

export function mediaOutputUrls(node: CanvasNodeSnapshot | undefined): string[] {
  if (!node) return [];
  const values: string[] = [];
  for (const key of MEDIA_OUTPUT_KEYS) {
    const value = node[key];
    const push = (raw: unknown) => {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text && !text.startsWith('blob:')) values.push(text);
    };
    if (typeof value === 'string') push(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        push(typeof item === 'string' ? item : (item as { url?: unknown; image_url?: unknown; video_url?: unknown } | null)?.url
          || (item as { image_url?: unknown } | null)?.image_url
          || (item as { video_url?: unknown } | null)?.video_url);
      }
    }
  }
  return [...new Set(values)];
}

const VIDEO_URL_KEYS = ['url', 'videoUrl', 'video_url', 'resultUrl', 'result_url', 'mediaUrl', 'media_url', 'src'];
const VIDEO_COLLECTION_KEYS = ['generatedOutputs', 'previewRoundUrls', 'history'];

export function isVideoLikeUrl(url: string): boolean {
  return /\.(?:mp4|webm|mov|m4v)(?:$|[?#])/i.test(url) || /\/video\//i.test(url);
}

function collectVideoUrls(value: unknown, depth: number, out: string[], seen: WeakSet<object>): void {
  if (depth > 6 || value == null) return;
  if (typeof value === 'string') {
    const url = value.trim();
    if (url && !url.startsWith('blob:') && !url.startsWith('data:')) out.push(url);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i -= 1) collectVideoUrls(value[i], depth + 1, out, seen);
    return;
  }
  if (typeof value !== 'object') return;
  if (seen.has(value as object)) return;
  seen.add(value as object);
  const record = value as Record<string, unknown>;
  for (const key of VIDEO_URL_KEYS) {
    if (record[key] != null) collectVideoUrls(record[key], depth + 1, out, seen);
  }
  for (const key of VIDEO_COLLECTION_KEYS) {
    if (record[key] != null) collectVideoUrls(record[key], depth + 1, out, seen);
  }
}

function hasPreviewSelection(node: Record<string, unknown>) {
  return node.previewIndex != null || (Array.isArray(node.previewRoundUrls) && node.previewRoundUrls.length > 0);
}

// 显式预览与时间线同源。旧节点未指定预览时，历史列表不能盖过当前产物。
export function videoNodeUrl(node?: Record<string, unknown>): string {
  if (!node || node.disabled) return '';
  const selected = timelineSourceUrl(hasPreviewSelection(node) ? node : { ...node, history: undefined }).trim();
  if (selected.startsWith('data:')) return '';
  if (selected && (hasPreviewSelection(node) || isVideoLikeUrl(selected))) return selected;
  const urls: string[] = [];
  collectVideoUrls(node, 0, urls, new WeakSet<object>());
  return urls.find(isVideoLikeUrl) || selected || urls[0] || '';
}

// 服务端核验与聊天播放器共用同一个签名输入。单 URL 旧回执沿用原来的字节序列。
export function mediaOutputIdentity(node: CanvasNodeSnapshot) {
  const urls = mediaOutputUrls({ ...node, history: undefined });
  const identity: unknown[] = [node.lastCompletedTaskId, node.lastCompletedTaskAt, urls];
  if (node.type === 'video') {
    const selected = videoNodeUrl(node);
    if (hasPreviewSelection(node) || urls.length !== 1 || urls[0] !== selected) {
      identity.push([node.previewIndex == null ? null : Number(node.previewIndex), selected]);
    }
  }
  return identity;
}

export type DeliveredVersion = { id: string; output: string; config: string };

/** 历史里的看图/审片版本不等于交付回执，必须同时有明确交付 ID。 */
export function deliveredVersions(metadata: unknown): DeliveredVersion[] {
  const receipt = metadata as { deliveredMediaIds?: unknown; mediaVersions?: unknown; mediaVersion?: unknown } | null;
  const ids = receipt?.deliveredMediaIds;
  if (!Array.isArray(ids)) return [];
  const rows = Array.isArray(receipt?.mediaVersions) ? receipt.mediaVersions : [receipt?.mediaVersion];
  return rows.filter(v => v && typeof v.id === 'string' && ids.includes(v.id)
    && typeof v.output === 'string' && typeof v.config === 'string');
}

/** 对齐 taskProgress.mediaVersion，绝不从 history 猜测某轮的成片。 */
export function videoPreviewInput(node: CanvasNodeSnapshot | undefined, receipt: DeliveredVersion, board?: readonly CanvasNodeSnapshot[]) {
  if (!node || node.type !== 'video' || node.id !== receipt.id || node.pending || node.agentStale
    || (board && !currentTimelineOutput(node, board))
    || node.deprecated || node.agentDeprecated || node.supersededBy || node.agentLifecycle === 'discarded'
    || (node.runStatus && node.runStatus !== 'done') || mediaRunState(node) !== 'generated') return;
  const urls = mediaOutputUrls({ ...node, history: undefined });
  const videos = urls.filter(url => /\.(?:mp4|webm|mov|m4v)(?:$|[?#])/i.test(url));
  const url = videoNodeUrl(node);
  if (!isVideoLikeUrl(url) || (!hasPreviewSelection(node) && (videos.length !== 1 || videos[0] !== url))) return;
  if (!/^(?:\/uploads\/|https:\/\/[^/])/i.test(url) || /[\u0000-\u0020\\]/.test(url)) return;
  try {
    const parsed = new URL(url, 'https://canvas.invalid');
    if (parsed.username || parsed.password || (url.startsWith('/') && !parsed.pathname.startsWith('/uploads/'))) return;
  } catch { return; }
  return {
    url, receipt,
    output: JSON.stringify(mediaOutputIdentity(node)),
    config: JSON.stringify(deliveryConfigDigest(node, board)),
  };
}

export async function verifiedVideoUrl(input: ReturnType<typeof videoPreviewInput>) {
  if (!input || !globalThis.crypto?.subtle) return;
  const stamp = async (text: string) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const [output, config] = await Promise.all([stamp(input.output), stamp(input.config)]);
  if (output === input.receipt.output && config === input.receipt.config) return input.url;
}

export type MediaRunState = 'created' | 'generated' | 'failed';

export function mediaRunState(node: CanvasNodeSnapshot | undefined): MediaRunState {
  if (!node) return 'created';
  const raw = node.agentLastError;
  const message = raw && typeof raw === 'object'
    ? String((raw as { message?: unknown }).message || '').trim()
    : '';
  if (message || String(node.runError || '').trim()) return 'failed';
  const runStatus = String(node.runStatus || '').toLowerCase();
  if (runStatus === 'error' || runStatus === 'failed') return 'failed';
  if (runStatus === 'done' || mediaOutputUrls(node).length) return 'generated';
  return 'created';
}

export function mediaStatusLabel(nodeType: string, state: MediaRunState): string {
  if (isSavedTextNode(nodeType)) return '创作文本已保存';
  if (state === 'failed') return '执行失败';
  if (nodeType === 'video') return state === 'generated' ? '视频已生成' : '视频节点已创建';
  return state === 'generated' ? '图片已生成' : '图片节点已创建';
}

export function turnLabelCollapsed(kind: 'thinking' | 'tools' | 'media' | 'asked' | 'file' | 'failed'): boolean {
  return kind === 'thinking' || kind === 'tools';
}
