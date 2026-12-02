import type { Response } from 'express';
import type Database from 'better-sqlite3';
import { VISION_IMAGE_CAP } from '../core/contextSerializer.js';
import { compressImageForGeminiVision, readImageBufferForGemini } from '../../../services/canvasReplicaAgentBridge.js';
import { canvasSkillRegistry } from '../tools/skillRegistry.js';
import { listedNodeIds, listedRecords } from '../core/proposal.js';
import { resolveLanePosition } from '../core/canvasLayout.js';
import type { AskCard } from '../core/askCard.js';
import type { ActionProposal, CanvasAction, CanvasAgentStreamEvent } from '../types.js';
import { safeArgs, type ToolCall } from './llmClient.js';
const visionCompressedCache = new Map<string, string>();
export function normalizeArtifactKind(raw: unknown): string {
  return String(raw || '').trim().replace(/\.md$/i, '');
}
export function normalizeTaskStep(raw: unknown): string {
  const value = String(raw || '').trim();
  const map: Record<string, string> = {
    '定稿': 'draft', '锚点': 'anchors', '锚点登记': 'anchors', '锚点登记与创建': 'anchors',
    '分镜': 'storyboard', '分镜登记': 'storyboard', '核对': 'review', '规划核对': 'review',
    '锚点批运行': 'anchor_runs', '分镜批运行': 'storyboard_runs', '合成': 'compose', '合成交付': 'compose',
  };
  return map[value] || value;
}

export function sendEvent(res: Response, event: CanvasAgentStreamEvent) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

export function actionsForTool(call: ToolCall): CanvasAction[] {
  const args = safeArgs(call);
  if (call.function.name === 'create_canvas_nodes') {
    return (Array.isArray(args.nodes) ? args.nodes : []).slice(0, 20).map((node: any) => ({
      type: 'create_node',
      tempId: String(node?.tempId || ''),
      nodeType: String(node?.nodeType || ''),
      initialParams:
        node?.initialParams && typeof node.initialParams === 'object' ? node.initialParams : {},
      ...(node?.position &&
      Number.isFinite(Number(node.position.x)) &&
      Number.isFinite(Number(node.position.y))
        ? { position: { x: Number(node.position.x), y: Number(node.position.y) } }
        : {}),
    }));
  }
  if (call.function.name === 'connect_workflow_edges') {
    return (Array.isArray(args.edges) ? args.edges : []).slice(0, 40).map((edge: any) => ({
      type: 'connect_nodes',
      sourceNodeId: String(edge?.sourceNodeId || ''),
      targetNodeId: String(edge?.targetNodeId || ''),
    }));
  }
  if (call.function.name === 'update_node_config') {
    return listedRecords(args.updates).slice(0, 20).map((update) => ({
      type: 'update_node_params' as const,
      nodeId: String(update.nodeId || ''),
      patch: update.patch && typeof update.patch === 'object' && !Array.isArray(update.patch) ? update.patch as Record<string, unknown> : {},
    })).filter((action) => action.nodeId);
  }
  if (call.function.name === 'trigger_skill_execution') {
    return listedNodeIds(args).slice(0, 12).map((nodeId) => ({
      type: 'execute_node_skill' as const,
      nodeId,
    }));
  }
  const skill = canvasSkillRegistry.find(
    (item) => `run_${item.id.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')}` === call.function.name,
  );
  return skill && args.nodeId
    ? [{ type: 'execute_node_skill', nodeId: String(args.nodeId) }]
    : [];
}

export function toolLogLabel(name: string): string {
  if (name === 'update_node_config') return '更新节点';
  if (name === 'trigger_skill_execution') return '运行节点';
  if (name === 'create_canvas_nodes') return '新增节点';
  if (name === 'connect_workflow_edges') return '连接节点';
  return name.replace(/_/g, ' ');
}

export function classifyAnchorRole(label: string, prompt = ''): 'protagonist' | 'opponent' | 'scene' | '' {
  const text = `${label} ${prompt}`;
  if (/场景|空镜|背景|废墟|神殿|庭院|环境/i.test(text)) return 'scene';
  if (/对手|反派|敌方|魔尊|邪修|boss/i.test(text)) return 'opponent';
  if (/三视图|主角|角色/i.test(text)) return 'protagonist';
  return '';
}

const LAYOUT_GAP_X = 120;
const LAYOUT_GAP_Y = 80;
const LAYOUT_SAFE = 48;
const LAYOUT_TOP = 220;
const LAYOUT_COL_ANCHOR = 120;
const LAYOUT_COL_VIDEO = 1122;
const LAYOUT_COL_POST = 2124;

function estimateNodeSize(node: Record<string, unknown>): { w: number; h: number } {
  const displayW = Number(node._displayW);
  const displayH = Number(node._displayH);
  if (Number.isFinite(displayW) && displayW >= 160 && Number.isFinite(displayH) && displayH >= 120) {
    return { w: displayW, h: displayH };
  }
  const type = String(node.type || node.nodeType || 'image');
  if (type === 'video') return { w: 882, h: 496 };
  if (type === 'prompt') return { w: 320, h: 240 };
  const ratio = String(node.ratio || node.aspectRatio || (node.initialParams as Record<string, unknown> | undefined)?.ratio || '16:9');
  if (/9\s*:\s*16/.test(ratio)) return { w: 496, h: 882 };
  if (/1\s*:\s*1/.test(ratio)) return { w: 600, h: 600 };
  return { w: 882, h: 496 };
}

export function resolveCleanNodePosition(
  node: Record<string, unknown>,
  existingNodes: Array<Record<string, unknown>>,
  connections: Array<Record<string, unknown>>,
): { x: number; y: number } {
  return resolveLanePosition(node, existingNodes, connections);
}

export function proposalFor(actions: CanvasAction[], userMessage: string): ActionProposal {
  const creates = actions.filter((action) => action.type === 'create_node').length;
  const updates = actions.filter((action) => action.type === 'update_node_params').length;
  const connects = actions.filter((action) => action.type === 'connect_nodes').length;
  const runs = actions.filter((action) => action.type === 'execute_node_skill').length;
  const labels = [
    creates ? `新增 ${creates} 个节点` : '',
    connects ? `连接 ${connects} 条边` : '',
    updates ? `更新 ${updates} 个节点` : '',
    runs ? `运行 ${runs} 个技能` : '',
  ].filter(Boolean);
  return {
    id: `proposal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: creates ? `Agent 建议新增 ${creates} 个工作流节点` : 'Agent 画布操作建议',
    summary: labels.join('，'),
    actions,
    status: 'pending',
    requiresApproval: true,
    generative: runs > 0,
    createdAt: Date.now(),
    userMessage,
  };
}

export function streamText(
  res: Response,
  text: string,
): void {
  const next = text.trim();
  if (!next) return;
  const locals = res.locals as Record<string, unknown>;
  const existing = String(locals.__agentVisibleText || '').trim();
  if (existing && (existing === next || existing.includes(next))) return;
  let visible = text;
  if (existing && next.startsWith(existing)) {
    const suffix = next.slice(existing.length);
    if (!suffix) return;
    visible = suffix;
  }
  locals.__agentTextStreamed = true;
  locals.__agentVisibleText = `${String(locals.__agentVisibleText || '')}${visible}`;
  const chunks = visible.match(/.{1,18}/gs) || [];
  chunks.forEach((chunk) => sendEvent(res, { type: 'delta', text: chunk }));
}

export async function compressedVisionUrls(root: string, listed: unknown, maxEdge = 1024): Promise<string[]> {
  if (!root || !Array.isArray(listed)) return [];
  const out: string[] = [];
  const cache = visionCompressedCache;
  for (const item of listed) {
    if (out.length >= VISION_IMAGE_CAP) break;
    const url = String(item || '').trim();
    if (!url || url.startsWith('blob:')) continue;
    const cacheKey = `${url}#${maxEdge}`;
    const cached = cache.get(cacheKey);
    if (cached) { out.push(cached); continue; }
    try {
      const raw = await readImageBufferForGemini(root, url);
      const jpeg = await compressImageForGeminiVision(raw, maxEdge);
      const dataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
      cache.set(cacheKey, dataUrl);
      if (cache.size > 32) cache.delete(cache.keys().next().value as string);
      out.push(dataUrl);
      console.log('[canvas-agent] vision image', {
        rawKB: Math.round(raw.length / 1024),
        jpegKB: Math.round(jpeg.length / 1024),
      });
    } catch (err) {
      console.warn(
        '[canvas-agent] vision image skipped',
        err instanceof Error ? err.message : String(err),
      );
    }
  }
  return out;
}

export function userContentWithImages(
  text: string,
  dataUrls: string[],
): string | Array<Record<string, unknown>> {
  if (!dataUrls.length) return text;
  return [
    { type: 'text', text },
    ...dataUrls.map((url) => ({ type: 'image_url', image_url: { url } })),
  ];
}

export function latestRunApprovalNodeIds(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  cardId = '',
): string[] {
  const row = db.prepare(
    `SELECT metadata_json FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'assistant'
       AND EXISTS (SELECT 1 FROM json_each(metadata_json, '$.asks') WHERE json_extract(value, '$.mode') = 'approve_run_node')
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(conversationId, userId) as { metadata_json?: string } | undefined;
  if (!row?.metadata_json) return [];
  try {
    const parsed = JSON.parse(String(row.metadata_json || '{}')) as { asks?: AskCard[]; proposal?: { status?: string } };
    const proposalStatus = String(parsed.proposal?.status || 'pending').toLowerCase();
    if (proposalStatus !== 'pending') return [];
    const cards = Array.isArray(parsed.asks) ? parsed.asks : [];
    const card = (cardId ? cards.find((item) => item.id === cardId) : null)
      || [...cards].reverse().find((item) => item.mode === 'approve_run_node');
    return [...new Set((card?.node_keys || []).map((id) => String(id || '').trim()).filter(Boolean))];
  } catch {
    return [];
  }
}
