import type { Response } from 'express';
import { createHash } from 'node:crypto';
import type { MediaAccess } from '../../../services/ffmpegMediaTools.js';
import { authorizedMediaSource, downloadVisionMedia } from './mediaInspector.js';
import { advanceExecutionTrace, finalTraceContent, type ExecutionTrace } from '../core/conversationUiState.js';
import type Database from 'better-sqlite3';
import { VISION_IMAGE_CAP } from '../core/contextSerializer.js';
import { compressImageForGeminiVision, readImageBufferForGemini } from '../../../services/canvasReplicaAgentBridge.js';
import { canvasSkillRegistry } from '../tools/skillRegistry.js';
import { listedNodeIds, listedRecords } from '../core/proposal.js';
import { resolveLanePosition } from '../core/canvasLayout.js';
import type { AskCard } from '../core/askCard.js';
import type { ActionProposal, AgentToolLog, CanvasAction, CanvasAgentStreamEvent } from '../types.js';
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

type TurnTrace = { round: number; state: ExecutionTrace };

export function startTurnTrace(res: Response): TurnTrace {
  const trace = { round: 0, state: { content: '' } };
  res.locals.agentTurnTrace = trace;
  return trace;
}

export function sendEvent(res: Response, event: CanvasAgentStreamEvent) {
  const trace: TurnTrace | undefined = res.locals?.agentTurnTrace;
  if (trace && (event.type === 'tool' || event.type === 'delta' || event.type === 'ask' || event.type === 'proposal')) {
    if (event.type === 'tool') event = { ...event, round: event.round ?? (trace.round || 1) };
    trace.state = advanceExecutionTrace(trace.state, event);
  }
  res.write(`data: ${JSON.stringify(event)}\n\n`);
  if (event.type === 'delta' && event.text.trim()) res.locals?.agentVisible?.('firstVisibleDeltaMs');
  if (event.type === 'ask' && event.asks.length) res.locals?.agentVisible?.('firstAskMs');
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
    return listedNodeIds(args).slice(0, 20).map((nodeId) => ({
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
  return '执行画布操作';
}

/** 无扣费、无画布写副作用的纯只读试探工具；偶发参数/路径自愈失败时不向用户展示红叉，改为静默消除进行中状态 */
export const SILENT_RETRY_SAFE_TOOLS = new Set<string>([
  'read_skill_file',
  'read_task_artifact',
  'list_task_artifacts',
  'get_node_details',
  'search_canvas_nodes',
  'list_canvas_nodes',
  'recall_memory',
  'search_asset',
]);

const COMPLETED_SKILL_CN_LABELS: Record<string, string> = {
  'ai-short-drama-production': 'AI 短剧制片',
  'canvas-video-piece': '剧情动画',
  'canvas-opening-animation': '开场动画',
  'canvas-combat-fx': '特效打斗',
  'basic-video-production': '通用视频制片',
  'seedance-group-character-reveal': '群像角色集结动画',
  'sd25-pe-shot-director': 'Seedance 提示词导演',
  'mx-shell-prompt': '分镜提示词导演',
};

const COMPLETED_ARTIFACT_KIND_CN: Record<string, string> = {
  draft: '定稿',
  index: '总账',
  anchors: '锚点表',
  storyboard: '分镜表',
  refs: '参考索引',
};

const COMPLETED_TASK_STEP_CN: Record<string, string> = {
  draft: '定稿',
  anchors: '锚点设定',
  storyboard: '分镜脚本',
  review: '质检验收',
  anchor_runs: '锚点批运行',
  storyboard_runs: '分镜批运行',
  compose: '合成交付',
  deliver: '成片交付',
  models: '模型选型',
  prompt: '提示词定稿',
};

const COMPLETED_TOOL_STATIC_LABELS: Record<string, string> = {
  read_skill_file: '查阅技能参考手册',
  list_task_artifacts: '查看工作区账本目录',
  list_workspace_files: '查看工作区账本目录',
  get_node_details: '查看画布节点详情',
  search_canvas_nodes: '检索画布节点',
  list_canvas_nodes: '检索画布节点',
  inspect_canvas: '检索画布节点',
  get_canvas_snapshot: '检索画布节点',
  view_image: '放大检视画面细节',
  view_video: '检视视频成片',
  frame_grid: '检视视频成片',
  analyze_audio: '核验音频与人声',
  search_asset: '检索素材库',
  search_library_assets: '检索素材库',
  save_asset: '保存至素材库',
  save_library_asset: '保存至素材库',
  import_library_asset_node: '从素材库导入画布节点',
  recall_memory: '回顾项目记忆',
  remember_project_fact: '记录项目设定',
  start_production_task: '启动制片任务',
  set_next_action: '更新下一步计划',
  confirm_character_anchor: '已确认视觉锚点',
  create_canvas_nodes: '已更新画布节点',
  connect_workflow_edges: '已直接落盘连线',
  update_node_config: '已直接更新节点配置',
  extract_video_frames: '已抽取视频帧',
  composite_video: '已合成视频',
  edit_video: '已剪辑视频',
  edit_video_v4: '已剪辑视频',
  edit_audio: '已处理音频',
  ask_user: '向你确认决策',
  ask_user_choice: '向你确认决策',
  trigger_skill_execution: '提交节点运行审批',
  arrange_canvas_layout: '已整理画布排布',
  grounded_search: '已完成联网检索',
};

export function formatFailedToolLabel(name: string, args: Record<string, unknown> = {}): string {
  if (name === 'create_canvas_nodes') {
    const nodes = Array.isArray(args.nodes) ? args.nodes : [];
    if (nodes.length && nodes.every(node => node?.nodeType === 'video')) return '视频节点创建失败';
    if (nodes.length && nodes.every(node => node?.nodeType === 'generator')) return '图片节点创建失败';
    return '节点创建失败';
  }
  switch (name) {
    case 'connect_workflow_edges': return '节点连线失败';
    case 'update_node_config': return '节点配置更新失败';
    case 'trigger_skill_execution': return '运行审批提交失败';
    case 'view_image': case 'view_video': return '素材查看失败';
    case 'write_task_artifact': return '制作文件写入失败';
    case 'complete_task_step': return '步骤更新失败';
    default: return '操作未成功';
  }
}

/**
 * 统一格式化工具完成态展示文案：全中文化、绝不暴露底层英文 toolName，
 * 同时保留 AgentFloatingPanel.tsx (/已写入\s+[a-z]+\.md/) 与收口摘要正则所需关键字。
 */
export function formatCompletedToolLabel(
  toolName: string,
  toolArgs?: Record<string, unknown>,
  nodes?: AgentToolLog['nodes'],
): string {
  const name = String(toolName || '').trim();
  const args = toolArgs || {};
  if (name === 'confirm_character_anchor') {
    const kind = args.role === 'scene' ? '场景' : args.role === 'opponent' || args.role === 'protagonist' ? '角色' : '视觉';
    return args.review === 'rework' ? kind + '锚点待调整' : '已确认' + kind + '锚点';
  }
  if (name === 'create_canvas_nodes' && nodes?.length) {
    if (nodes.every(n => n.type === 'video')) return '视频节点已创建 ×' + nodes.length;
    if (nodes.every(n => n.type === 'generator' || n.type === 'image')) return '图片节点已创建 ×' + nodes.length;
    return '已创建 ' + nodes.length + ' 个画布节点';
  }
  if (name === 'composite_video' && args.operation === 'save_project') return '已保存剪辑工程';
  if (name === 'load_skill') {
    const skillId = String(args.name || '').trim();
    const skillCn = COMPLETED_SKILL_CN_LABELS[skillId];
    return skillCn ? `已加载技能（${skillCn}）` : '已加载创作技能';
  }
  if (name === 'write_task_artifact') {
    const rawKind = normalizeArtifactKind(args.kind).toLowerCase();
    return rawKind && COMPLETED_ARTIFACT_KIND_CN[rawKind]
      ? `工作区账本：已写入 ${rawKind}.md`
      : '工作区账本：已更新';
  }
  if (name === 'read_task_artifact') {
    const rawKind = normalizeArtifactKind(args.kind).toLowerCase();
    const kindCn = COMPLETED_ARTIFACT_KIND_CN[rawKind];
    return kindCn ? `读取工作区账本（${kindCn}）` : '读取工作区账本';
  }
  if (name === 'complete_task_step') {
    const rawStep = normalizeTaskStep(args.step).toLowerCase();
    const stepCn = COMPLETED_TASK_STEP_CN[rawStep];
    return stepCn ? `完成步骤（${stepCn}）` : '完成阶段步骤';
  }
  return COMPLETED_TOOL_STATIC_LABELS[name] || '读取画布与项目上下文';
}

function unescapeJsonStringFragment(raw: string): string {
  return String(raw || '')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/\\n/g, ' ')
    .replace(/\\r/g, '')
    .replace(/\\t/g, ' ')
    .trim();
}

function extractJsonStringValues(raw: string, keys: readonly string[]): string[] {
  const input = String(raw || '');
  if (!input || !keys.length) return [];
  const escapedKeys = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const pattern = new RegExp(`"(?:${escapedKeys})"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'g');
  const values: string[] = [];
  for (const match of input.matchAll(pattern)) {
    const val = unescapeJsonStringFragment(match[1] || '');
    if (val) values.push(val);
  }
  return values;
}

function truncateLabelTitle(text: string, maxChars = 24): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

const STREAMING_TOOL_STATIC_LABELS: Record<string, string> = {
  view_image: '正在细看画布参考图…',
  view_video: '正在检查视频画面…',
  frame_grid: '正在检查视频画面…',
  get_node_details: '正在读取节点详情…',
  search_canvas_nodes: '正在检索画布节点…',
  search_asset: '正在检索素材库…',
  import_library_asset_node: '正在导入素材到画布…',
  save_asset: '正在保存到素材库…',
  composite_video: '正在剪辑合成视频…',
  extract_video_frames: '正在抽取视频关键帧…',
  connect_workflow_edges: '正在连接画布节点…',
  arrange_canvas_layout: '正在整理画布排布…',
  trigger_skill_execution: '正在准备生成审批卡…',
  ask_user: '正在整理确认选项…',
  ask_user_choice: '正在整理确认选项…',
  recall_memory: '正在检索项目记忆…',
  remember_project_fact: '正在记录项目偏好…',
  grounded_search: '正在检索联网资料…',
  load_skill: '正在加载创作规范…',
  read_skill_file: '正在加载创作规范…',
};

const WRITE_ARTIFACT_LABELS: Record<string, string> = {
  refs: '正在更新参考账本…',
  storyboard: '正在撰写分镜脚本…',
  draft: '正在整理创作方案…',
  anchors: '正在记录视觉锚点…',
  index: '正在更新项目索引…',
};

const READ_ARTIFACT_LABELS: Record<string, string> = {
  refs: '正在查阅参考账本…',
  storyboard: '正在查阅分镜脚本…',
  draft: '正在查阅创作方案…',
  anchors: '正在查阅视觉锚点…',
  index: '正在查阅项目索引…',
};

/**
 * 从流式工具增量（不完整 JSON 参数）或完整工具调用参数中提取自然中文进度文案，
 * 避免长 JSON 生成期前端完全静默，也绝不暴露英文底层工具名。
 */
export function extractStreamingToolLabel(toolName: string, accumulatedArgs = ''): string {
  const name = String(toolName || '').trim();
  const rawArgs = String(accumulatedArgs || '');
  if (name === 'composite_video' && extractJsonStringValues(rawArgs, ['operation','mode'])[0] === 'save_project') return '正在保存剪辑工程…';
  if (name === 'create_canvas_nodes') {
    const titles = extractJsonStringValues(rawArgs, ['title', 'name']);
    if (!titles.length) return '正在构思画布节点…';
    const last = truncateLabelTitle(titles[titles.length - 1], 24);
    return titles.length === 1
      ? `正在构建节点「${last}」`
      : `正在构建节点「${last}」（共 ${titles.length} 个）`;
  }
  if (name === 'update_node_config' || name === 'update_node_params') {
    const titles = extractJsonStringValues(rawArgs, ['title', 'name']);
    if (!titles.length) return '正在调整节点参数…';
    return `正在更新节点「${truncateLabelTitle(titles[titles.length - 1], 24)}」`;
  }
  if (name === 'write_task_artifact') {
    const kinds = extractJsonStringValues(rawArgs, ['kind']);
    const kind = kinds.length ? normalizeArtifactKind(kinds[kinds.length - 1]).toLowerCase() : '';
    return WRITE_ARTIFACT_LABELS[kind] || '正在更新项目文档…';
  }
  if (name === 'read_task_artifact') {
    const kinds = extractJsonStringValues(rawArgs, ['kind']);
    const kind = kinds.length ? normalizeArtifactKind(kinds[kinds.length - 1]).toLowerCase() : '';
    return READ_ARTIFACT_LABELS[kind] || '正在查阅项目文档…';
  }
  return STREAMING_TOOL_STATIC_LABELS[name] || '正在执行画布操作…';
}

/**
 * 从流式/完整思考文本中提取最新一行有意义的纯文本摘要（剥离 Markdown 符号）。
 */
export function extractThinkingPreview(thinkingText: string, maxChars = 42): string {
  const raw = String(thinkingText || '');
  if (!raw.trim()) return '';
  const limit = Math.max(8, Math.floor(Number(maxChars) || 42));
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let line = lines[i].trim();
    if (!line) continue;
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^(?:[-*+•]|\d+[.)、])\s+/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line || /^[#*_\-–—•·.。，,：:;；!！?？]+$/.test(line)) continue;
    return line.length <= limit ? line : `${line.slice(0, limit)}…`;
  }
  return '';
}

export function classifyAnchorRole(label: string, prompt = ''): 'protagonist' | 'opponent' | 'scene' | '' {
  const text = `${label} ${prompt}`;
  if (/场景|空镜|背景|废墟|神殿|庭院|环境/i.test(text)) return 'scene';
  if (/对手|反派|敌方|魔尊|邪修|boss/i.test(text)) return 'opponent';
  if (/三视图|主角|角色/i.test(text)) return 'protagonist';
  return '';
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
  const trace: TurnTrace | undefined = res.locals.agentTurnTrace;
  if (trace?.state.traceBlocks?.length) text = finalTraceContent(text, trace.state.traceBlocks);
  const next = text.trim();
  if (!next) return;
  const locals = res.locals as Record<string, unknown>;
  const existing = trace ? trace.state.content.trim() : String(locals.__agentVisibleText || '').trim();
  if (existing && (existing === next || existing.includes(next))) return;
  let visible = text;
  if (existing && next.startsWith(existing)) {
    const suffix = next.slice(existing.length);
    if (!suffix) return;
    visible = suffix;
  }
  locals.__agentTextStreamed = true;
  if (!trace) locals.__agentVisibleText = `${String(locals.__agentVisibleText || '')}${visible}`;
  const chunks = visible.match(/.{1,18}/gs) || [];
  chunks.forEach((chunk) => sendEvent(res, { type: 'delta', text: chunk }));
}

export async function compressedVisionUrls(root: string, listed: unknown, maxEdge = 1024, access?: MediaAccess): Promise<string[]> {
  if (!root || !Array.isArray(listed)) return [];
  const out: string[] = [];
  const cache = visionCompressedCache;
  for (const item of listed) {
    if (out.length >= VISION_IMAGE_CAP) break;
    const url = String(item || '').trim();
    if (!url || url.startsWith('blob:')) continue;
    access?.signal?.throwIfAborted();
    try {
      const source = authorizedMediaSource(url, access);
      const cacheKey = JSON.stringify([root, access?.userId, maxEdge, createHash('sha256').update(source).digest('hex')]);
      const cached = cache.get(cacheKey);
      if (cached) { out.push(cached); continue; }
      const raw = /^https?:\/\//i.test(source)
        ? await downloadVisionMedia(source, access?.signal)
        : await readImageBufferForGemini(root, source);
      access?.signal?.throwIfAborted();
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
      access?.signal?.throwIfAborted();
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
  submitted?: unknown,
): string[] {
  const row = db.prepare(
    `SELECT metadata_json FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'assistant'
       AND EXISTS (SELECT 1 FROM json_each(metadata_json, '$.asks') WHERE json_extract(value, '$.mode') = 'approve_run_node')
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(conversationId, userId) as { metadata_json?: string } | undefined;
  if (!row?.metadata_json) return [];
  try {
    const parsed = JSON.parse(String(row.metadata_json || '{}')) as {
      asks?: AskCard[];
      proposal?: { status?: string; idMap?: Record<string, string> };
    };
    const proposalStatus = String(parsed.proposal?.status || 'pending').toLowerCase();
    // 仅登记当前卡片中确已提交的节点；结构已落板或快任务已结算时并非 pending。
    if (submitted === undefined && proposalStatus !== 'pending') return [];
    if (!['pending', 'applying', 'applied', 'partial', 'exec_failed'].includes(proposalStatus)) return [];
    const cards = Array.isArray(parsed.asks) ? parsed.asks : [];
    const card = [...cards].reverse().find((item) => item.mode === 'approve_run_node' && (!cardId || item.id === cardId));
    const ids = [...new Set((card?.node_keys || []).map((id) => String(parsed.proposal?.idMap?.[id] || id).trim()).filter(Boolean))];
    if (submitted === undefined) return ids;
    if (!Array.isArray(submitted) || !cardId) return [];
    return ids.filter((id) => submitted.includes(id));
  } catch {
    return [];
  }
}
