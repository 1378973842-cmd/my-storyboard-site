import { displaySteps, resolveTaskTitle, STEP_GUIDE, type AskCard, type AskAnswer, type DisplayStep } from '../core/askCard.js';
import { SUBTITLE_ERASE_MODEL, type RunEstimate } from '../core/mediaPricing.js';
import { skipTextAutoEdge } from '../core/referencePrompt.js';
import { shouldBlockDuplicateRun } from '../core/runProposal.js';
import { assertAgentNodeUnlocked, assertAgentPatchAllowed } from '../core/operatingModel.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import { eraseVideoSubtitles, resolveEraseSource, type SubtitleEraser } from '../../../services/runninghubSubtitleErase.js';
import { getStoryboardImageEnv } from '../../../services/runningHubStoryboardImage.js';
import type { Transcriber } from '../../../services/audioTranscription.js';
import { detectMedia } from '../../../services/mediaSafety.js';
import { getAssetLibrary, addAssetItem, addAssetItemFromBuffer } from '../../../services/assetLibraryStore.js';
import { readCanvasSnapshot, type CanvasPatchOp } from '../../../services/infiniteCanvasStore.js';
import { readCustomSkillText } from '../../../services/infiniteCanvasRoutes.js';
import { checkedUploadPath, probeLocalVideo, probeTimelineDuration, discardDerivedVideo, extractVideoFrame, frameSelection, compositeVideos, registerDerivedFile, scopedPostProduction,
  type PrepareVideoTracks } from '../../../services/ffmpegMediaTools.js';
import { exportCanvasTimeline } from '../../../services/timelineExport.js';
import { originalVideoId, timelineSourceVersion, currentTimelineOutput, normalizeTimelineCaptions, normalizeTimelineSpec,
  patchTimelineSpec, type TimelinePatch, reviseTimeline, timelineSourceKind, timelineSourceUrl, type TimelineProject, type TimelineSpec } from '../../../lib/timelineSpec.js';
import { clipDurationIssue, videoCapability, videoIssue, type VideoCapability } from '../../../lib/videoModelCapabilities.js';
import { groundedSearch } from '../core/groundedSearch.js';
import { computeCanvasAutoLayout, markReplacedNodeDeprecated, positionCreatedNodes, resolveLanePosition } from '../core/canvasLayout.js';
import { planAssetGroups, type AssetNode, type CreatedAsset } from '../core/assetGrouping.js';
import { validateLibraryAssetId, validateLibraryAssetSource } from '../core/assetImport.js';
import type { CanvasNodeLike } from '../core/declaredNodes.js';
import { resolveCanvasNodeId } from '../core/proposal.js';
import { IMMUTABLE_NODE_MEDIA_FIELDS, UPDATE_PARAM_KEYS, type AgentPlaybook } from '../tools/skillRegistry.js';
import type { LiveToolCall, LiveToolOutcome } from './liveReactEngine.js';
import { referenceImageVersion, type VisionInput } from './visionPreflight.js';
import { safeArgs, toolArgsIssue, toolEnumsIssue, type ToolCall } from './llmClient.js';
import type { AgentToolMedia, CanvasNodeSnapshot } from '../types.js';
import { mediaOutputIdentity, mediaRunState, videoNodeUrl } from '../core/effectLedger.js';
import { deliveryConfigDigest } from '../core/runApproval.js';
import { anchorToolMedia, authorizedMediaSource, createTimelineReader, downloadVisionMedia, executeInspectionTool, videoInspectionSucceeded, validateImageCrop, validateSaveAssetNode } from './mediaInspector.js';
import {
  upsertAgentMemory,
  deleteAgentMemory,
  recallAgentMemory,
  recallFromMemoryItems,
  type AgentMemoryRecallScope,
} from './agentMemoryStore.js';
import { listAgentJobs } from './agentJobStore.js';
import { readConversationStageData, writeConversationStageData, getOwnedCanvasAgentConversation, type EraseSource, type EraseApproval, type TaskSpecInput } from './conversationStore.js';
import {
  TASK_STAGE,
  completeTaskStep,
  ensureTask,
  isWorkspaceBody,
  readTaskArtifact,
  readTaskArtifactSlice,
  readTaskState,
  setTaskNextAction,
  setTaskPreparing,
  AgentWorkspaceWrites,
  type TaskArtifactKind,
  type TaskStep,
} from './taskLedger.js';

export type LiveToolContext = {
  userId: string;
  canvasId: string;
  conversationId: string;
  styleSentence?: string;
  acceptedPlanId?: string;
  activeSpec?: TaskSpecInput;
  taskAssetIds?: Set<string>;
  priorReviews?: VideoReview[];
  reviewFrames?: Map<string,VideoReview>;
  workspaceWrites?: AgentWorkspaceWrites;
  requestedPlaybookId: string;
  effectivePlaybookId: string;
  runtimePlaybooks: AgentPlaybook[];
  readPlaybookText?: (playbookId: string) => string;
  readSkillFile?: (playbookId: string, file: string) => string;
  turnIdMap: Record<string, string>;
  visionInputs: string[];
  liveCreatedNodeIds: string[];
  visionRoot: string;
  transcriber?: Transcriber | null;
  subtitleEraser?: SubtitleEraser;
  eraseMessageId?: string;
  requestEraseApproval?: (sources: EraseSource[]) => void;
  signal?: AbortSignal;
  taskSummary: string;
  memoryItems: Array<{ kind: string; key: string; value: string; source?: string; scope?: 'project' | 'user'; updated_at?: number }>;
  gateFacts: Record<string, unknown>;
  db?: InstanceType<typeof Database>;
  readCanvasNodes: () => CanvasNodeLike[];
  readCanvasDoc: () => { nodes: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>> };
  patchCanvas: (ops: CanvasPatchOp[], guard?: {projectId:string; baseUpdatedAt:number}) => {
    updated_at: number;
    nodes: Array<Record<string, unknown>>;
    connections: Array<Record<string, unknown>>;
  };
  notifyCanvasMutation: (
    nodes: Array<Record<string, unknown>>,
    connections: Array<Record<string, unknown>>,
    updatedAt?: number,
  ) => void;
  notifyArtifactsUpdated: () => void;
  notifyAnchorsHistory: (history: Array<{ role: string; from: string; to: string; at: number }>) => void;
  appendEffectedNodes: (nodes: Array<{ id: string; nodeType: string; label?: string }>) => void;
  resolveCleanNodePosition: (node: Record<string, unknown>, nodes: Array<Record<string, unknown>>, connections: Array<Record<string, unknown>>) => { x: number; y: number };
  assertAnchorNodesOnCanvas: () => string;
  persistFacts: (facts: Record<string, unknown>) => void;
  normalizeArtifactKind: (raw: unknown) => string;
  normalizeTaskStep: (raw: unknown) => string;
};

type Handler = {
  run: (ctx: LiveToolContext, args: Record<string, unknown>, call: LiveToolCall) => Promise<LiveToolOutcome>;
};

const REFERENCE_LISTS = ['referenceImageNodeIds', 'imageNodeIds', 'referenceNodeIds'] as const;
const UPDATE_PARAM_KEY_SET = new Set<string>([...UPDATE_PARAM_KEYS, 'referenceImageNodeIds', 'imageNodeIds']);
const IMMUTABLE_MEDIA_FIELD_SET = new Set<string>(IMMUTABLE_NODE_MEDIA_FIELDS);
const SAVE_ASSET_MAX_BYTES = 32 * 1024 * 1024;
let runtimeIdSeq = 0;

function nextRuntimeId(prefix: string): string {
  runtimeIdSeq = (runtimeIdSeq + 1) % 1_000_000;
  return `${prefix}_${Date.now()}_${runtimeIdSeq.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function objectArgs(args: Record<string, unknown>, key: string): Array<Record<string, unknown>> {
  const value = args[key];
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

// 新建替代版本也要遵守在途保护。异步校验后，写入层再按最新节点实态核对一次。
export function assertAgentReplacementAllowed(node: Record<string, unknown> | undefined, ctx?: LiveToolContext) {
  if (!node) return;
  assertAgentNodeUnlocked(node, '替换或标废');
  const executing = ctx?.db && listAgentJobs(ctx.db, ctx.userId, { conversationId: ctx.conversationId, activeOnly: true })
    .some(job => job.status === 'executing' && job.watching_node_ids.includes(String(node.id)));
  if (shouldBlockDuplicateRun({ runStatus: String(node.runStatus || ''), isExecutingJob: node.running === true || executing })) {
    throw new CanvasWriteConflict(`「${node.title || node.id}」正在后台生成中，禁止通过 replacesNodeId 直接替换。请不传 replacesNodeId 新建独立版本节点，或等待生成完成后再替换。`);
  }
}

// 只用于 Agent 的增量写入。手工操作及已提交任务的异步回填走各自的保存路径。
export function assertAgentCanvasWrite(nodes: Record<string, unknown>[], ops: CanvasPatchOp[]): void {
  const byId = new Map(nodes.map(node => [String(node.id), node]));
  for (const op of ops) {
    if (op.op === 'patch_node') {
      assertAgentPatchAllowed(byId.get(op.nodeId.trim()), op.patch);
    } else if (op.op === 'upsert_node') {
      if (Object.hasOwn(op.node, 'locked')) throw new Error('只有画布用户可以锁定或解锁节点。');
      assertAgentNodeUnlocked(byId.get(String(op.node.id).trim()), '覆盖');
      const oldId = String(op.node.replacesNodeId || '').trim().split(':').pop();
      if (oldId) assertAgentReplacementAllowed(byId.get(oldId));
    } else if (op.op === 'sync_timeline_inputs') {
      assertAgentNodeUnlocked(byId.get(op.nodeId), '修改工程入边');
    } else if (op.op === 'add_edges') {
      for (const edge of op.edges) {
        const target = String(edge.to ?? edge.targetNodeId ?? edge.target ?? '').trim();
        assertAgentNodeUnlocked(byId.get(target), '修改入边');
      }
    } else {
      throw new Error('Agent 不支持直接删除节点或替换整板连线。');
    }
  }
}

class CanvasWriteConflict extends Error {
  readonly status = 409;
}

/** 写回前只比较这次要覆盖的字段。整批校验通过后同步提交，失败不推进基线。 */
export class AgentCanvasWrites {
  private readonly baseline = new Map<string, Record<string, unknown>>();

  constructor(nodes: Record<string, unknown>[]) {
    for (const node of nodes) if (node.id) this.baseline.set(String(node.id), structuredClone(node));
  }

  apply<T>(latest: Record<string, unknown>[], ops: CanvasPatchOp[], commit: () => T): T {
    assertAgentCanvasWrite(latest, ops);
    const live = new Map(latest.map(node => [String(node.id), node]));
    const changed = new Map<string, Record<string, unknown>>();
    for (const op of ops) {
      if (op.op !== 'patch_node' && op.op !== 'upsert_node') continue;
      const id = String(op.op === 'patch_node' ? op.nodeId : op.node.id).trim();
      const patch = op.op === 'patch_node' ? op.patch : op.node;
      const base = this.baseline.get(id);
      const current = live.get(id);
      if (!base && !current && (op.op === 'upsert_node' || changed.has(id))) {
        if (patch.workspaceDocKey && [...this.baseline.values()].some(node => node.workspaceDocKey === patch.workspaceDocKey)) {
          throw new CanvasWriteConflict('画布写入冲突：原文档节点已删除或解除绑定，未重建。');
        }
        changed.set(id, { ...changed.get(id), ...patch });
        continue;
      }
      if (!base || !current || (base.type ?? base.nodeType) !== (current.type ?? current.nodeType)) {
        throw new CanvasWriteConflict(`画布写入冲突：节点 ${id} 已新增、删除或变更类型，未覆盖。请核对画布后再操作。`);
      }
      const conflicts = Object.keys(patch).filter(key => !isDeepStrictEqual(base[key], current[key]));
      if (conflicts.length) {
        throw new CanvasWriteConflict(`画布写入冲突：节点 ${id} 的 ${conflicts.join('、')} 已被修改，未覆盖。请保留用户编辑并确认后再修改。`);
      }
      // 不能拿整份当前节点当新基线，否则写标题可能顺便放行用户改过的提示词。
      changed.set(id, { ...(changed.get(id) || base), ...patch });
    }
    const result = commit();
    for (const [id, next] of changed) this.baseline.set(id, structuredClone(next));
    return result;
  }
}

function readCanvasDoc(ctx: LiveToolContext) {
  return ctx.readCanvasDoc();
}

const ASSET_TYPE_TO_CATEGORY_ID: Record<string, string> = {
  character: 'character',
  scene: 'scene',
  prop: 'prop',
  style: 'style',
  audio: 'sfx',
  other: 'others',
};

const CATEGORY_ID_TO_ASSET_TYPE: Record<string, string> = {
  character: 'character',
  scene: 'scene',
  prop: 'prop',
  style: 'style',
  sfx: 'audio',
  others: 'other',
};

async function saveAssetHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const assetType = String(args.assetType || 'other');
  if (!['character', 'scene', 'prop', 'style', 'audio', 'other'].includes(assetType)) {
    throw new Error(`save_asset 的 assetType 不合法：${assetType}`);
  }
  const rawNodeId = String(args.nodeId || args.node_key || '').trim();
  const nodeId = ctx.turnIdMap[rawNodeId] || rawNodeId;
  const node = ctx.readCanvasNodes().find((item) => String(item.id || '') === nodeId) as Record<string, unknown> | undefined;
  const url = authorizedMediaSource(validateSaveAssetNode(node), ctx.db || ctx.signal ? ctx : undefined);
  const library = getAssetLibrary({ userId: ctx.userId });
  const targetCatId = ASSET_TYPE_TO_CATEGORY_ID[assetType] || '';
  const matchedCat = library.categories.find((cat) => (
    cat.id === targetCatId || cat.id === assetType
  ));
  const categoryId = String(matchedCat?.id || library.categories[0]?.id || '');
  if (!categoryId) throw new Error('素材库还没有可用分类，请先在素材库中新建分类。');
  const name = String(args.name || node?.title || node?.name || '画布素材').trim();
  let item: { id: string; name: string; url: string };
  if (/^\/uploads\//i.test(url)) {
    item = (await addAssetItem({ category_id: categoryId, url, name }, { userId: ctx.userId })).item;
  } else {
    if (!/^https?:\/\//i.test(url)) throw new Error('save_asset 仅支持有效的媒体地址');
    const buffer = await downloadVisionMedia(url, ctx.signal, SAVE_ASSET_MAX_BYTES);
    const media = detectMedia(buffer);
    if (!media) throw new Error('save_asset 不支持的媒体格式');
    item = (await addAssetItemFromBuffer({
      category_id: categoryId, buffer, filename: name + media.ext, mime: media.mime,
    }, { userId: ctx.userId })).item;
  }
  if (ctx.db) registerDerivedFile(item.url, { db: ctx.db, userId: ctx.userId });
  return { content: JSON.stringify({ ok: true, assetId: item.id, name: item.name, assetType, categoryId, url: item.url }) };
}

async function searchAssetHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const assetTypeFilter = String(args.assetType || '').trim();
  if (assetTypeFilter && !['character', 'scene', 'prop', 'style', 'audio', 'other'].includes(assetTypeFilter)) {
    throw new Error(`search_asset 的 assetType 不合法：${assetTypeFilter}`);
  }
  const query = String(args.query || '').trim().toLowerCase();
  const tokens = query ? query.split(/[\s,，、]+/).filter(Boolean) : [];
  const rawLimit = args.limit !== undefined && Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 12;
  const limit = Math.max(1, Math.min(30, rawLimit || 12));
  const targetCatId = ASSET_TYPE_TO_CATEGORY_ID[assetTypeFilter] || '';
  const library = getAssetLibrary({ userId: ctx.userId });
  const matched: Array<{ assetId: string; name: string; assetType: string; categoryName: string; url: string; createdAt: number }> = [];
  for (const cat of library.categories) {
    if (assetTypeFilter && cat.id !== targetCatId && cat.id !== assetTypeFilter) continue;
    const mappedType = CATEGORY_ID_TO_ASSET_TYPE[cat.id] || 'other';
    const catLower = String(cat.name || '').toLowerCase();
    for (const item of cat.items || []) {
      const name = String(item.name || '');
      if (tokens.length) {
        const nameLower = name.toLowerCase();
        const hit = tokens.every((t) => nameLower.includes(t) || catLower.includes(t));
        if (!hit) continue;
      }
      matched.push({
        assetId: String(item.id || ''),
        name,
        assetType: mappedType,
        categoryName: String(cat.name || ''),
        url: String(item.url || ''),
        createdAt: Number(item.created_at) || 0,
      });
    }
  }
  matched.sort((a, b) => b.createdAt - a.createdAt);
  return {
    content: JSON.stringify({
      status: 'ok',
      total: matched.length,
      items: matched.slice(0, limit),
    }),
  };
}

async function loadSkillHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const skill = ctx.runtimePlaybooks.find((item) => item.id === String(args.name || ''));
  const customText = skill?.id.startsWith('custom-') ? readCustomSkillText(process.cwd(), skill.id, ctx.userId) : '';
  const content = skill
    ? JSON.stringify({ status: 'ok', skill: skill.id, content: customText || (ctx.readPlaybookText ? ctx.readPlaybookText(skill.id) : '') })
    : JSON.stringify({ status: 'error', error: `未知 skill：${String(args.name || '')}` });
  return { content };
}

async function readTaskArtifactHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const slice = readTaskArtifactSlice(ctx.conversationId, String(args.kind || ''), args.offset, args.limit ?? args.length,
    ctx.canvasId, { startLine: args.startLine, endLine: args.endLine });
  (ctx.workspaceWrites ??= new AgentWorkspaceWrites(ctx.conversationId, ctx.canvasId)).observed(slice);
  return { content: JSON.stringify(slice.exists === false
    ? { ok: true, kind: 'refs', exists: false, content: '' }
    : { status: 'ok', ...slice }) };
}

export function productionDisplaySteps(args: Record<string, unknown>) {
  if (args.steps === undefined) {
    const goal = [args.title, args.goal].filter(v => typeof v === 'string').join(' ');
    if (!/片|视频|动画|短剧|剧本|分镜|剧集|脚本|故事|文档|广告|海报|插画|图像|图片|绘本|电影|图标|立绘|三视图|背景图|素材|icon|video|film|storyboard|script/i.test(goal)) {
      throw new Error('请先明确交付物，再立项。可用 steps 指定实际产物链。');
    }
    return;
  }
  const steps = displaySteps(args.steps);
  if (!steps) throw new Error(STEP_GUIDE);
  return steps;
}

/** 两个立项入口共用。已确认的规格优先，展示字段不得覆盖执行游标或授权。 */
export function productionDisplaySpec(
  db: InstanceType<typeof Database>, userId: string, conversationId: string,
  state: { id: string; title: string }, steps?: DisplayStep[], acceptedPlanId?: string,
): TaskSpecInput | undefined {
  if (!steps) return;
  const current = readConversationStageData(db, userId, conversationId).taskSpec;
  const prior = current && (current.taskId === state.id || (current.mode === 'light' && current.taskId === acceptedPlanId))
    ? current : undefined;
  if (prior?.mode === 'production' && displaySteps(prior.steps)) return;
  return { ...prior, mode: 'production', taskId: state.id, title: prior?.title || state.title,
    steps: displaySteps(prior?.steps) || steps };
}

async function startProductionTaskHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const resolvedSkill = String(args.skill || ctx.effectivePlaybookId || '').trim() || 'basic-video-production';
  const steps = productionDisplaySteps(args);
  const state = ensureTask(ctx.conversationId, {
    title: resolveTaskTitle({ title: String(args.title || ''), text: String(args.goal || args.title || ''), fallback: '影视作品制作' }),
    goal: String(args.goal || ''),
    skill: resolvedSkill,
    preparing: false,
    canvasId: ctx.canvasId,
  });
  setTaskPreparing(ctx.conversationId, false);
  const persistedSkill = String(state.skill || resolvedSkill).trim();
  if (ctx.db && ctx.conversationId) {
    try {
      writeConversationStageData(ctx.db, ctx.userId, ctx.conversationId, {
        taskSpec: productionDisplaySpec(ctx.db, ctx.userId, ctx.conversationId, state, steps, ctx.acceptedPlanId),
        stage: TASK_STAGE[state.current] || 'direction',
        ...(persistedSkill ? { playbookId: persistedSkill } : {}),
      });
      if (persistedSkill) {
        ctx.db.prepare(
          `UPDATE canvas_agent_conversations
           SET agent_playbook_id = CASE WHEN coalesce(agent_playbook_id, '') = '' THEN ? ELSE agent_playbook_id END
           WHERE id = ? AND user_id = ?`,
        ).run(persistedSkill, ctx.conversationId, ctx.userId);
      }
    } catch (error) { if (steps) throw error; /* 兼容旧库字段 */ }
  }
  ctx.notifyArtifactsUpdated();
  return { content: JSON.stringify({ ok: true, action: 'start_production_task' }) };
}

async function setNextActionHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const params = args.params && typeof args.params === 'object' ? args.params as Record<string, unknown> : {};
  setTaskNextAction(
    ctx.conversationId,
    params,
    Array.isArray(args.node_ids) ? args.node_ids.map(String) : [],
    String(args.intent || '') === 'answer' ? 'answer' : 'advance',
  );
  ctx.notifyArtifactsUpdated();
  return { content: JSON.stringify({ ok: true, action: 'set_next_action' }) };
}

async function rememberProjectFactHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const scope = args.scope === 'user' ? 'user' : 'project';
  const action = args.action === 'forget' ? 'forget' : 'save';
  const targetCanvasId = scope === 'user' ? '' : ctx.canvasId;
  if (action === 'forget') {
    const deleted = ctx.db
      ? deleteAgentMemory(ctx.db, ctx.userId, targetCanvasId, args.kind, String(args.key || ''))
      : false;
    return { content: JSON.stringify({ ok: deleted, action, scope, kind: String(args.kind || ''), key: String(args.key || '') }) };
  }
  if (!String(args.value || '').trim()) {
    return { content: JSON.stringify({ ok: false, status: 'error', action, scope, error: 'save 需要 value' }) };
  }
  const saved = ctx.db
    ? upsertAgentMemory(ctx.db, ctx.userId, targetCanvasId, {
      kind: args.kind,
      key: args.key,
      value: args.value,
      source: 'agent',
    })
    : null;
  return { content: JSON.stringify({ ok: Boolean(saved), action, scope, kind: String(args.kind || ''), key: String(args.key || ''), value: String(args.value || '') }) };
}

async function recallMemoryHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const scope: AgentMemoryRecallScope = args.scope === 'project' || args.scope === 'user' ? args.scope : 'all';
  const limit = args.limit !== undefined && Number.isFinite(Number(args.limit)) ? Number(args.limit) : undefined;
  const items = ctx.db
    ? recallAgentMemory(ctx.db, ctx.userId, ctx.canvasId, { query, scope, limit })
    : recallFromMemoryItems(ctx.memoryItems || [], { query, scope, limit });
  return {
    content: JSON.stringify({
      ok: true,
      count: items.length,
      items: items.map((item) => ({
        scope: item.scope || 'project',
        kind: item.kind,
        key: item.key,
        value: item.value,
        source: item.source || 'agent',
        updatedAt: item.updated_at || 0,
      })),
      note: '仅作补充线索；如与画布现状或共享工作区文档冲突，以画布和文档为准。',
    }),
  };
}

export function projectWorkspaceBody(ctx: LiveToolContext, kind: 'draft' | 'storyboard', text: string, version: number) {
  if (!ctx.patchCanvas || !ctx.readCanvasDoc) return { projectionSkipped: 'unavailable' };
  const { nodes, connections } = ctx.readCanvasDoc();
  const workspaceDocKey = `artifact:${kind}`;
  const current = nodes.find(n => n.type === 'prompt' && n.workspaceDocKey === workspaceDocKey);
  if (current?.locked === true) {
    return { projectionSkipped: 'locked', hint: '文档已保存，画布显示节点已锁定，未覆盖。请勿重复建节点。' };
  }

  const id = current ? String(current.id) : nextRuntimeId('prompt');
  const body = {
    workspaceDocKey, workspaceDocPath: `${kind}.md`, workspaceDocVersion: version,
    projectedFromWorkspace: true, text, prompt: text, html: '',
  };
  let op: CanvasPatchOp;
  if (current) {
    op = { op: 'patch_node', nodeId: id, patch: body };
  } else {
    const node = { id, type: 'prompt', title: kind === 'draft' ? '剧本正文' : '分镜脚本文档', ...body };
    Object.assign(node, ctx.resolveCleanNodePosition(node, nodes, connections));
    op = { op: 'upsert_node', node };
  }
  const patched = ctx.patchCanvas([op]);
  ctx.notifyCanvasMutation(patched.nodes, patched.connections, patched.updated_at);
  return {
    projectedNodeId: id, projectionAction: current ? 'updated' : 'created',
    hint: '文档已同步到画布，请勿重复创建文本节点。',
  };
}

async function writeTaskArtifactHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const kind = args.kind as TaskArtifactKind;
  const workspace = ctx.workspaceWrites ??= new AgentWorkspaceWrites(ctx.conversationId, ctx.canvasId);
  const written = workspace.write(
    kind, String(args.content || ''), args.mode === 'append' || Boolean(args.append), args.expectedVersion,
  );
  if (written.ok === false) {
    return {
      content: JSON.stringify({
        ok: false,
        status: 'conflict',
        conflict: true,
        kind,
        path: `${kind}.md`,
        currentVersion: written.currentVersion,
        expectedVersion: written.expectedVersion,
        error: written.error,
      }),
    };
  }
  let projection: ReturnType<typeof projectWorkspaceBody> | undefined;
  if (isWorkspaceBody(kind)) {
    // 追加也投影完整文件。落盘后投影失败不能让模型重试追加同一段。
    const text = readTaskArtifact(ctx.conversationId, kind, ctx.canvasId);
    if (kind === 'storyboard') ctx.persistFacts({ storyboard_written: Boolean(text.trim()) });
    try {
      projection = projectWorkspaceBody(ctx, kind, text, written.version);
    } catch (error) {
      projection = error instanceof CanvasWriteConflict
        ? { projectionSkipped: 'conflict', hint: '文档已保存，画布节点另有编辑，未覆盖。请勿重复追加正文。' }
        : { projectionSkipped: 'failed', hint: '文档已保存，画布同步失败。请勿重复追加正文。' };
    }
  }
  ctx.notifyArtifactsUpdated();
  const bloatWarning = 'bloatWarning' in written ? written.bloatWarning : undefined;
  return {
    content: JSON.stringify({
      ok: true,
      kind,
      path: `${kind}.md`,
      chars: written.chars,
      lines: written.lines,
      bytes: written.bytes,
      ...(bloatWarning ? { bloatWarning } : {}),
      version: written.version,
      shared: written.shared,
      ...projection,
    }),
  };
}

async function completeTaskStepHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const step = args.step as TaskStep;
  const warning = step === 'anchors' ? ctx.assertAnchorNodesOnCanvas() : '';
  const state = completeTaskStep(ctx.conversationId, step, ctx.canvasId);
  ctx.notifyArtifactsUpdated();
  return { content: JSON.stringify({ ok: true, step, current: state.current, ...(warning ? { warning } : {}) }) };
}

async function confirmCharacterAnchorHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const id = typeof args.nodeId === 'string' ? args.nodeId : '';
  const anchorNodeId = ctx.turnIdMap[id] || id;
  const node = anchorNodeId && ctx.readCanvasNodes().find(n => n.id === anchorNodeId);
  if (!node) {
    throw new Error('锚点节点尚未落盘，不能确认。请先用 search_canvas_nodes 核对真实 nodeId，待节点创建成功后再确认。');
  }
  if (!args.role) throw new Error('请明确指定锚点 role，合法值为 protagonist、opponent、scene。');
  if (!args.kind) throw new Error('请明确指定锚点 kind：reference 或 three-view。');
  const anchor = `${args.kind}:${anchorNodeId}`;
  const role = String(args.role);
  const key = role === 'opponent' ? 'opponent_anchor' : role === 'scene' ? 'scene_anchor' : 'character_anchor';
  const quality = String(args.quality || '');
  const review = String(args.review || '');
  const previous = String(ctx.gateFacts[key] || '');
  const facts: Record<string, unknown> = { [key]: anchor, [`${key}_at`]: Date.now() };
  if (previous && previous !== anchor) {
    facts[`${key}_prev`] = previous;
    const history = Array.isArray(ctx.gateFacts.anchor_history) ? [...ctx.gateFacts.anchor_history as unknown[]] : [];
    history.push({ role, from: previous, to: anchor, at: Date.now() });
    facts.anchor_history = history.slice(-20);
    ctx.notifyAnchorsHistory(history.slice(-20) as Array<{ role: string; from: string; to: string; at: number }>);
  }
  if (quality === 'low') facts[key.replace('_anchor', '_quality')] = 'low';
  else if (quality === 'good' || args.kind === 'three-view') facts[key.replace('_anchor', '_quality')] = 'good';
  if (args.kind === 'three-view' && (review === 'ok' || review === 'rework')) {
    facts[`${key}_reviewed`] = review;
    facts[role === 'opponent' ? 'opponent_reviewed' : role === 'scene' ? 'scene_reviewed' : 'character_reviewed'] = review;
  }
  ctx.persistFacts(facts);
  return { content: JSON.stringify({ ok: true, role, anchor, reviewed: review }), media: anchorToolMedia(node, ctx) };
}

async function importLibraryAssetNodeHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const assetId = validateLibraryAssetId(args.assetId);
  const library = getAssetLibrary({ userId: ctx.userId });
  const asset = library.categories.flatMap((category) => category.items).find((item) => item.id === assetId);
  if (!asset) throw new Error(`素材库不存在 assetId：${assetId}。`);
  const assetUrl = validateLibraryAssetSource(assetId, asset.url).url;
  const { nodes, connections } = readCanvasDoc(ctx);
  const displayTitle = String(args.title || asset.name || '素材库参考图').trim() || '素材库参考图';
  const node: Record<string, unknown> = {
    id: nextRuntimeId('img'),
    type: 'image',
    title: displayTitle,
    name: displayTitle,
    mediaKind: 'image',
    url: assetUrl,
    imageUrl: assetUrl,
    mediaUrl: assetUrl,
    runStatus: 'done',
  };
  const pos = ctx.resolveCleanNodePosition(node, nodes, connections);
  node.x = pos.x;
  node.y = pos.y;
  const patched = ctx.patchCanvas([{ op: 'upsert_node', node }]);
  ctx.notifyCanvasMutation([node], patched.connections, patched.updated_at);
  return { content: JSON.stringify({ ok: true, nodeId: node.id, title: node.title, type: 'image', runStatus: 'done' }) };
}

function hasVideoEditIntent(prompt: unknown): boolean {
  const text = String(prompt ?? '').replace(/\s+/g, '');
  if (/延长|延续|续写|续拍|续接|扩展视频|(?:不|不要|禁止|无需|不得)(?:编辑|替换|删除|去掉|移除)/.test(text)) return false;
  return /唯一母版|编辑@?(?:原|参考)?视频|原视频[^。！？]{0,80}(?:替换|删除|去掉|移除)/.test(text)
    || /(?:替换|删除|去掉|移除)[^。！？]{0,80}(?:保持不变|保持原样|完全保持)/.test(text)
    || /仅做一项局部替换/.test(text) && /完全复刻参考视频/.test(text);
}

type SeedEditCheck = { cap: VideoCapability; targetId: unknown; refs: NodeRow[] };

// 在临时 ID 和新入边解析后，用合并后的配置判断模式，只将纠偏字段写入本批待提交的对象。
function normalizeAgentVideo(target: NodeRow, patch: NodeRow, nodes: NodeRow[], connections: NodeRow[], checks: SeedEditCheck[]) {
  const params = { ...target, ...patch };
  const cap = videoCapability(params.model);
  if (!cap || (cap.family !== 'seedance' && cap.family !== 'happywan')) return '';
  const seed = cap.family === 'seedance';
  if (seed && params.duration === -1) patch.duration = '-1';
  const key = seed ? 'omniReferenceTaskType' : 'referenceTaskType';
  let mode = params[key];
  const ids = new Set(connections.filter(e => e.to === target.id).map(e => e.from));
  if (Array.isArray(params.referenceVideoNodeIds)) params.referenceVideoNodeIds.forEach(id => ids.add(id));
  const refs = nodes.filter(n => ids.has(n.id) && timelineSourceKind(n) === 'video');
  let warning = '';
  if ((mode == null || mode === '' || mode === 'auto') && refs.length && hasVideoEditIntent(params.prompt)) {
    mode = patch[key] = 'edit';
    warning = cap.label + ' 已根据参考视频和提示词自动切换为编辑模式，并适配画幅与智能时长。';
  }
  if (mode === 'edit' || (seed && mode === 'extend')) patch.aspectRatio = patch.ratio = 'adaptive';
  if (mode === 'edit') {
    patch.duration = cap.smart;
    if (seed && refs.length) checks.push({ cap, targetId: target.id, refs });
  }
  return warning;
}

async function checkSeedEditClips(ctx: LiveToolContext, doc: ReturnType<typeof readCanvasDoc>, checks: SeedEditCheck[]) {
  // 上游节点可能尚未生成。只探测已落地且有归属的素材，不把生成参数 duration 当作实长。
  const durations = new Map<string, number>();
  const watched = new Set<unknown>();
  for (const { cap, targetId, refs } of checks) {
    watched.add(targetId);
    const seconds: number[] = [];
    for (const ref of refs) {
      watched.add(ref.id);
      const url = timelineSourceUrl(ref);
      if (!/^(?:https?:\/\/[^/]+)?\/uploads\//i.test(url)) continue;
      if (!durations.has(url)) durations.set(url, await probeTimelineDuration(ctx.visionRoot, url, ctx));
      seconds.push(durations.get(url)!);
    }
    const issue = clipDurationIssue(cap, seconds, '视频', 'edit');
    if (issue) throw new Error(issue);
  }
  const inputs = (d: typeof doc) => [d.nodes.filter(n => watched.has(n.id)), d.connections.filter(e => watched.has(e.to))];
  if (durations.size && !isDeepStrictEqual(inputs(doc), inputs(readCanvasDoc(ctx)))) {
    throw new CanvasWriteConflict('探测期间视频节点或参考连线已变化，请重新读取画布。');
  }
}

function validateAgentVideo(params: Record<string, unknown>) {
  const cap = videoCapability(params.model);
  if (!cap) throw new Error('不支持的视频模型 ' + String(params.model));
  // Older nodes keep the editor's existing clamp and disclosure behavior.
  if (cap.smart) {
    const issue = videoIssue(cap, params);
    if (issue) throw new Error(issue);
  }
}

function normalizeCreatedNodeModel(type: string, rawModel: unknown): { model: string; warning: string } {
  const requested = String(rawModel || '').trim();
  if (type === 'video') {
    if (!requested) return { model: 'hailuo-h3', warning: '未指定视频 model，实际落盘 hailuo-h3' };
    const canonical = videoCapability(requested)?.id;
    if (!canonical) throw new Error('不支持的视频模型 ' + requested);
    return {
      model: canonical,
      ...(canonical !== requested ? { warning: `视频 model 已从 "${requested}" 规范为 "${canonical}"` } : { warning: '' }),
    };
  }
  if (type === 'generator') {
    if (!requested) return { model: 'nano-banana-pro', warning: '未指定图片 model，实际落盘 nano-banana-pro' };
    if (requested === 'nano-banana') return { model: 'nano-banana-pro', warning: '图片 model 已从 "nano-banana" 规范为 "nano-banana-pro"' };
  }
  return { model: requested, warning: '' };
}

const PROMPT_REF_TOKEN_RE = /\{\{\s*([^{}\s]+)\s*\}\}/g;

function syncVideoRatioFields(target: Record<string, unknown>, incoming?: Record<string, unknown>): void {
  if (incoming) {
    const patchRatio = typeof incoming.ratio === 'string' ? incoming.ratio.trim() : '';
    const patchAspect = typeof incoming.aspectRatio === 'string' ? incoming.aspectRatio.trim() : '';
    if (patchRatio && !patchAspect) incoming.aspectRatio = patchRatio;
    else if (patchAspect && !patchRatio) incoming.ratio = patchAspect;
    return;
  }
  const ratio = typeof target.ratio === 'string' ? target.ratio.trim() : '';
  const aspectRatio = typeof target.aspectRatio === 'string' ? target.aspectRatio.trim() : '';
  if (ratio && !aspectRatio) target.aspectRatio = ratio;
  else if (aspectRatio && !ratio) target.ratio = aspectRatio;
}

function missingNode(id: string, nodes: Record<string, unknown>[]): Error {
  // 仅建议已落盘的候选，不猜测替换目标。长公共前缀优先，同分再比较其余字符。
  const candidates = nodes.filter(node => node.id).map(node => {
    const key = String(node.id);
    let prefix = 0;
    while (prefix < id.length && id[prefix] === key[prefix]) prefix++;
    let diff = Math.abs(key.length - id.length);
    for (let i = prefix; i < Math.min(key.length, id.length); i++) {
      if (key[i] !== id[i]) diff++;
    }
    return { node, prefix, diff };
  }).sort((a, b) => b.prefix - a.prefix || a.diff - b.diff).slice(0, 3)
    .map(({ node }) => `${node.id}（${String(node.title || node.name || node.type || '节点').slice(0, 60)}）`);
  return new Error(`节点不存在：${id}。相似节点：${candidates.join('、') || '无'}。请核对并修正 ID 后重试，不要重建副本节点。`);
}

function collectReferencedNodeIds(params: Record<string, unknown>, idMap: Record<string, string>): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const resolveRef = (raw: string) => {
    const key = raw.trim();
    const resolved = Object.hasOwn(idMap, key) ? idMap[key] : key;
    if (!seen.has(resolved)) {
      seen.add(resolved);
      ordered.push(resolved);
    }
    return resolved;
  };
  // 只展开已分配的临时 ID，保证落盘正文、引用数组和连线使用同一个真实 ID。
  for (const field of ['prompt', 'text', 'story']) {
    const text = params[field];
    if (typeof text !== 'string') continue;
    params[field] = text.replace(PROMPT_REF_TOKEN_RE, (token, key: string) => {
      const resolved = resolveRef(key);
      return resolved === key ? token : `{{${resolved}}}`;
    });
  }
  // 新建视频可直接给出参考视频 ID，沿用同一套临时 ID 解析和连线去重，不开放更新媒体引用。
  const family = params.type === 'video' ? videoCapability(params.model)?.family : undefined;
  const lists = family === 'seedance' || family === 'happywan' ? [...REFERENCE_LISTS, 'referenceVideoNodeIds'] : REFERENCE_LISTS;
  for (const field of lists) {
    const list = params[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.some(id => typeof id !== 'string' || !id.trim())) {
      throw new Error(`${field} 必须是节点 ID 字符串数组`);
    }
    params[field] = list.map(resolveRef);
  }
  for (const field of ['startFrameImageNodeId', 'endFrameImageNodeId']) {
    if (params[field]) params[field] = resolveRef(String(params[field]));
  }
  return ordered;
}

function appendAutoReferenceEdges(
  nodes: Array<Record<string, unknown>>,
  connections: Array<Record<string, unknown>>,
  targetId: string,
  params: Record<string, unknown>,
  idMap: Record<string, string>,
  persisted = nodes,
): Array<Record<string, unknown>> {
  const nodeTypes = new Map(nodes.map(node => [String(node.id || ''), node.type]));
  if (!nodeTypes.has(targetId)) throw missingNode(targetId, persisted);
  const newEdges: Array<Record<string, unknown>> = [];
  for (const sourceId of collectReferencedNodeIds(params, idMap)) {
    if (!nodeTypes.has(sourceId)) throw missingNode(sourceId, persisted);
    if (sourceId === targetId || skipTextAutoEdge(nodeTypes.get(sourceId), nodeTypes.get(targetId))) continue;
    if (connections.some((edge) => String(edge.from || '') === sourceId && String(edge.to || '') === targetId)) {
      continue;
    }
    const edge = { id: nextRuntimeId('c'), from: sourceId, to: targetId };
    connections.push(edge);
    newEdges.push(edge);
  }
  return newEdges;
}

// 分组只读本批引用，不改写连线或增加运行目标。
export function groupedCreationOps(
  existing: Record<string, unknown>[],
  created: Record<string, unknown>[],
  hints: (Record<string, unknown> | undefined)[],
  autoEdges?: readonly Record<string, unknown>[],
): CanvasPatchOp[] {
  if (!created.length) return [];
  const assets = created.map((node, i) => {
    // 分类提示只读节点项顶层，initialParams 不能伪造托管状态。
    const { assetKind, groupLabel } = hints[i] ?? {};
    const asset = { ...node } as CreatedAsset;
    asset.assetKind = typeof assetKind === 'string' ? assetKind as CreatedAsset['assetKind'] : undefined;
    asset.groupLabel = typeof groupLabel === 'string' ? groupLabel : undefined;
    delete asset.agentGroup;
    delete asset.agentGroupKey;
    delete asset.agentAssetKind;
    delete asset.agentGroupOptOut;
    return asset;
  });
  const before = new Map(existing.map(node => [node.id, node]));
  const ops: CanvasPatchOp[] = [];
  // 实时路径已有真实连线；兼容路径的连线已插桩到提示词，只在副本上解析。
  const sourcesOf = (node: AssetNode) => autoEdges
    ? autoEdges.filter(edge => edge.to === node.id).map(edge => String(edge.from))
    : collectReferencedNodeIds({ ...node }, {});
  for (const node of planAssetGroups(existing as AssetNode[], assets, sourcesOf)) {
    const old = before.get(node.id);
    if (!old) {
      ops.push({ op: 'upsert_node', node });
    } else if (old !== node) {
      const patch: Record<string, unknown> = {};
      for (const key of ['x', 'y', 'w', 'h', 'items', 'agentAssetKind', 'agentGroupKey']) {
        if (!isDeepStrictEqual(old[key], node[key])) patch[key] = node[key];
      }
      if (Object.keys(patch).length) ops.push({ op: 'patch_node', nodeId: node.id, patch });
    }
  }
  return ops;
}

export class AssetSpecError extends Error {}

/** 节点浮标会忽略默认编号。两条落板路径都优先保留作者命名，再从资产主语提取短标题。 */
export function creationTitle(type: string, params: Record<string, unknown>, assetKind: unknown, tempId: unknown) {
  if (type !== 'generator' && type !== 'video') return String(params.title || params.name || '生成节点');
  const key = String(tempId || '');
  const named = [params.title, params.name].find((v): v is string => typeof v === 'string' && !!v.trim()
    && v.trim() !== key && !/^(?:生成|图片|视频)节点\s*\d*$/.test(v.trim()) && !v.includes('{{'));
  if (named) return named.trim();
  const role = type === 'video' ? '分镜视频' : assetKind === 'character' ? '角色定妆'
    : assetKind === 'prop' ? '道具' : assetKind === 'scene' ? '场景空镜' : '参考图';
  const prompt = String(params.prompt || '').replace(/\{\{[^}]+\}\}/g, '').trim();
  const subject = prompt.match(/(?:主[体角]|角色|场景|道具)\s*[：:]\s*([\p{Script=Han}]{1,12})/u)?.[1]
    || prompt.match(/一[名个位只盏把座条件辆匹扇朵栋](?:约?[零一二三四五六七八九十\d]+岁的?)?(?:传统)?([\p{Script=Han}]{1,12})/u)?.[1]
    || key.match(/[\p{Script=Han}]{2,12}/u)?.[0]
    || prompt.match(/^([\p{Script=Han}]{1,10})(?:[，。、：\s]|$)/u)?.[1];
  return subject ? (subject.endsWith(role) ? subject : subject + role) : role + (key.match(/\d{1,3}$/)?.[0] || '');
}

/** 仅检查新建媒体的确定性约束。持物、背景等画面语义留给视觉验收。 */
export function assertCreationSpec(
  type: string, params: Record<string, unknown>, assetKind: unknown, styleSentence?: string,
) {
  if (type === 'timeline' || ['timelineSpec', 'outputNodeId', 'sourceTimelineId', 'exportedRevision', 'exportDigest']
    .some(key => Object.hasOwn(params, key))) {
    throw new AssetSpecError('通用建节点工具不可创建剪辑工程或写入成片绑定。');
  }
  const prompt = String(params.prompt || '');
  const image = type === 'generator' || type === 'image';
  if (!image && type !== 'video') return;
  const title = String(params.title || params.name || type);
  const sheet = /三视图|设定表|合照|合影|多视图|三面图|turnaround|character sheet|group photo/i;
  if (image && !sheet.test(title) && !sheet.test(prompt)) {
    let ratio = String(params.ratio || params.aspectRatio || '').trim();
    if (ratio === 'custom' || ratio === 'source') ratio = String(params.customRatio || '');
    ratio = ratio.replace(/\s/g, '').replace(/[：/]/, ':');
    if (assetKind === 'character' && ['16:9', '9:16', 'wide', 'story'].includes(ratio)) {
      throw new AssetSpecError(`「${title}」独立角色图不能用 ${ratio}，人物用 3:4、动物用 1:1，请改画幅后重试。`);
    }
    if (assetKind === 'prop' && ratio !== '1:1' && ratio !== 'square') {
      throw new AssetSpecError(`「${title}」独立道具图请设置画幅 1:1 后重试。`);
    }
  }
  const compact = (text: string) => text.trim().replace(/\s+/g, ' ');
  if (styleSentence?.trim() && !compact(prompt).includes(compact(styleSentence))) {
    throw new AssetSpecError(`「${title}」缺少统一风格句，请逐字嵌入提示词后重试：${styleSentence}`);
  }
}

async function createCanvasNodesHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const doc = readCanvasDoc(ctx);
  const nodes = doc.nodes.map(node => ({ ...node }));
  const connections = [...doc.connections];
  const idMap: Record<string, string> = Object.create(null);
  const created: Array<Record<string, unknown>> = [];
  const updated: Array<Record<string, unknown>> = [];
  const modelWarnings = new Map<string, string>();
  // 先校验整批，再分配临时 ID、移动或标废旧节点。
  const requests = objectArgs(args, 'nodes').map(raw => {
    const params = { ...((raw.initialParams || {}) as Record<string, unknown>) };
    delete params.locked;
    delete params.agentRunBaseline;
    assertCreationSpec(String(raw.nodeType || 'image'), params, raw.assetKind, ctx.styleSentence);
    const key = String(params.replacesNodeId || '').trim().split(':').pop() || '';
    const replacedId = ctx.turnIdMap[key] || key;
    if (replacedId) {
      const replaced = nodes.find(node => node.id === replacedId);
      if (!replaced) throw missingNode(replacedId, nodes);
      assertAgentReplacementAllowed(replaced, ctx);
      if (ctx.turnIdMap[key]) params.replacesNodeId = replacedId;
    }
    return { raw, params, replacedId };
  });
  const batchNow = Date.now();
  for (const { raw, params } of requests) {
    if (String(params.prompt || '').includes('__FROM_VIDEO_PROMPT_TAG__')) throw new Error('占位符未解析，拒绝落盘');
    const type = String(raw.nodeType || 'image');
    const id = `${type === 'video' ? 'vid' : type === 'generator' ? 'gen' : 'img'}_${Math.random().toString(16).slice(2, 15)}_${batchNow}`;
    const node: Record<string, unknown> = { ...params, id, type, title: creationTitle(type, params, raw.assetKind, raw.tempId), w: Number(params.w) || 260 };
    if (type === 'video') syncVideoRatioFields(node);
    const normalizedModel = normalizeCreatedNodeModel(type, params.model);
    node.model = normalizedModel.model;
    if (normalizedModel.warning) modelWarnings.set(id, normalizedModel.warning);
    if (raw.tempId) {
      const alias = String(raw.tempId);
      if (Object.hasOwn(idMap, alias) || doc.nodes.some(existing => existing.id === alias)) {
        throw new Error(`tempId 与已有节点或本批其他节点冲突：${alias}。请使用唯一临时 ID。`);
      }
      idMap[alias] = id;
    }
    created.push(node);
    nodes.push(node);
  }
  const resolvedIdMap = { ...ctx.turnIdMap, ...idMap };
  const autoEdges: Array<Record<string, unknown>> = [];
  const checks: SeedEditCheck[] = [];
  for (const node of created) {
    const id = String(node.id);
    autoEdges.push(...appendAutoReferenceEdges(nodes, connections, id, node, resolvedIdMap, doc.nodes));
    if (node.type === 'video') {
      const warning = normalizeAgentVideo(node, node, nodes, connections, checks);
      if (warning) modelWarnings.set(id, [modelWarnings.get(id), warning].filter(Boolean).join('；'));
      validateAgentVideo(node);
    }
  }
  if (checks.length) await checkSeedEditClips(ctx, doc, checks);
  positionCreatedNodes(created, doc.nodes, connections, ctx.resolveCleanNodePosition);
  requests.forEach(({ replacedId }, index) => {
    if (!replacedId) return;
    const deprecated = markReplacedNodeDeprecated(nodes, replacedId, String(created[index].id));
    if (deprecated) updated.push(deprecated);
  });
  const ops = groupedCreationOps(nodes.slice(0, doc.nodes.length), created, requests.map(r => r.raw), autoEdges);
  for (const node of updated) {
    ops.push({
      op: 'patch_node',
      nodeId: String(node.id || ''),
      patch: {
        deprecated: node.deprecated,
        supersededBy: node.supersededBy,
        deprecatedAt: node.deprecatedAt,
        x: node.x,
        y: node.y,
      },
    });
  }
  if (autoEdges.length) {
    ops.push({ op: 'add_edges', edges: autoEdges });
  }
  const patched = ctx.patchCanvas(ops);
  // 只有写入成功的节点才能参与同轮引用、自动运行和锚点登记。
  Object.assign(ctx.turnIdMap, idMap);
  for (const node of created) {
    if (node.type === 'generator' || node.type === 'video') ctx.liveCreatedNodeIds.push(String(node.id));
  }
  ctx.notifyCanvasMutation(patched.nodes, patched.connections, patched.updated_at);
  if (created.length) {
    ctx.appendEffectedNodes(created.map((node) => ({
      id: String(node.id || ''),
      nodeType: String(node.type || ''),
      label: String(node.title || ''),
    })));
  }
  const createdNodeDetails = created.map((node) => ({
    id: String(node.id || ''),
    type: String(node.type || ''),
    title: String(node.title || ''),
    model: String(node.model || ''),
    resolution: String(node.resolution || ''),
    ratio: String(node.ratio || ''),
    aspectRatio: String(node.aspectRatio || ''),
    duration: node.duration ?? null,
    ...(modelWarnings.has(String(node.id || '')) ? { warning: modelWarnings.get(String(node.id || '')) } : {}),
  }));
  const warnings = createdNodeDetails.flatMap((node) => node.warning ? [{ id: node.id, warning: node.warning }] : []);
  const autoConnectedEdges = autoEdges.map((edge) => ({
    from: String(edge.from || ''),
    to: String(edge.to || ''),
  }));
  return {
    nodes: createdNodeDetails.map(({ id, type, title }) => ({ id, type, title: snapshotLabel(title) })),
    content: JSON.stringify({
      ok: true,
      idMap,
      createdNodes: createdNodeDetails,
      warnings,
      updatedNodeIds: updated.map((node) => node.id),
      autoConnectedEdges,
      ...(autoConnectedEdges.length
        ? { autoConnectNote: `已自动补建 ${autoConnectedEdges.length} 条参考连线并落盘，无需再重复调用 connect_workflow_edges。` }
        : {}),
    }),
  };
}

async function connectWorkflowEdgesHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections: existing } = readCanvasDoc(ctx);
  const connections = [...existing];
  const ids = new Set(nodes.map((node) => String(node.id || '')));
  const newEdges: Array<Record<string, unknown>> = [];
  const endpoint = (value: unknown) => {
    const raw = String(value || '');
    const target = resolveCanvasNodeId(raw, ids, ctx.turnIdMap);
    if (!target) throw missingNode(raw, nodes);
    return target.nodeId;
  };
  for (const raw of objectArgs(args, 'edges')) {
    const from = endpoint(raw.sourceNodeId);
    const to = endpoint(raw.targetNodeId);
    assertAgentNodeUnlocked(nodes.find(node => node.id === to), '修改入边');
    if (!connections.some((edge) => edge.from === from && edge.to === to)) {
      const edge = { id: nextRuntimeId('c'), from, to };
      connections.push(edge);
      newEdges.push(edge);
    }
  }
  const patched = newEdges.length
    ? ctx.patchCanvas([{ op: 'add_edges', edges: newEdges }])
    : { updated_at: 0, connections };
  if (newEdges.length) ctx.notifyCanvasMutation([], patched.connections, patched.updated_at);
  return { content: JSON.stringify({ ok: true, idMap: {}, createdNodes: [], updatedNodeIds: [] }) };
}

/** 判断图片节点的 name 是否仍为缺失/文件名/占位或与旧 title 绑定，改 title 时应同步更新浮层显示的 name。 */
function shouldSyncImageNodeName(existingName: unknown, existingTitle?: unknown, existingUrl?: unknown): boolean {
  const raw = String(existingName || '').trim();
  if (!raw) return true;
  if (/^(?:空白图片|image|blank|output image|untitled|未命名)$/i.test(raw)) return true;
  if (/\.(?:png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(raw)) return true;
  if (/^(?:img|lib|canvas|upload|frame|screenshot|dsc|pxl|mmexport|wx_camera)[_-]?[a-z0-9_-]{4,}$/i.test(raw)) return true;
  const urlBase = String(existingUrl || '').split('?')[0].split('/').pop() || '';
  let decodedBase = urlBase;
  try {
    decodedBase = decodeURIComponent(urlBase);
  } catch {
    decodedBase = urlBase;
  }
  if ((urlBase && raw === urlBase) || (decodedBase && raw === decodedBase)) return true;
  const prevTitle = String(existingTitle || '').trim();
  if (prevTitle && raw === prevTitle) return true;
  return false;
}

// 只保存变更前的参数指纹，不复制提示词或媒体。成功回填新任务或新产物后，旧基线自动失效。
type RunBaseline = { output: string; params: Record<string, string> };
function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex');
}

export type MediaVersion = { id:string; output:string; config:string };
export type VideoReview = MediaVersion & { reviewed:true; heard?:true };

export function mediaVersion(node: CanvasNodeSnapshot, board?: readonly CanvasNodeSnapshot[]): MediaVersion {
  return {
    id: node.id,
    output: fingerprint(mediaOutputIdentity(node)),
    config: fingerprint(deliveryConfigDigest(node, board)),
  };
}

export function sameMediaVersion(a?: MediaVersion, b?: MediaVersion) {
  return !!a && !!b && a.id === b.id && a.output === b.output && a.config === b.config;
}

// 只取本会话实际送达模型的帧凭据，不依赖压缩后的聊天正文，也不从交付链接推断看过。
export function recentVideoReviews(db: InstanceType<typeof Database>, userId:string, threadId:string): VideoReview[] {
  const rows = db.prepare("SELECT json_extract(metadata_json,'$.videoReviews') AS reviews FROM canvas_agent_messages "
    + "WHERE user_id=? AND conversation_id=? AND role='assistant' AND json_type(metadata_json,'$.videoReviews')='array' "
    + "ORDER BY rowid DESC LIMIT 24").all(userId,threadId) as { reviews:string }[];
  return rows.flatMap(row => JSON.parse(row.reviews)).filter(v => v?.reviewed === true);
}

function snapshotLabel(value: unknown) {
  if (typeof value !== 'string' || /https?:|\/uploads\/|data:|bearer|authorization|api[_-]?key|token[=:]|sk-[\w-]{12}|[a-z]:[\\/]/i.test(value)) return '';
  return value.replace(/\s+/g, ' ').trim().slice(0,40);
}

function toolSnapshot(ctx: LiveToolContext, result: NodeRow, nodes: CanvasNodeSnapshot[]) {
  const byId = new Map(nodes.map(n => [n.id,n]));
  const current = [result.nodeId, result.projectNodeId, result.audioNodeId, result.outputNodeId,
    ...(Array.isArray(result.createdNodes) ? result.createdNodes.map(n => n.id) : [])];
  const ids = new Set<string>();
  const add = (id:unknown) => {
    if (typeof id === 'string' && /^[\w.-]{1,96}$/.test(id) && byId.has(id) && ids.size < 6) ids.add(id);
  };
  current.forEach(add);
  for (const id of [...ids]) add(byId.get(id)?.sourceTimelineId);
  for (const id of [...ids]) {
    const spec = byId.get(id)?.timelineSpec as TimelineSpec | undefined;
    if (!Array.isArray(spec?.clips)) continue;
    for (const clip of spec.clips) {
      add(clip.sourceNodeId);
      add(byId.get(clip.sourceNodeId)?.originalVideoNodeId);
    }
  }
  const focus = ctx.taskAssetIds ??= new Set<string>();
  if (result.videoUrl && result.nodeId) focus.clear();
  for (const id of ids) { focus.delete(id); focus.add(id); }
  [...focus].reverse().forEach(add);
  const spec = ctx.activeSpec || (ctx.db && ctx.conversationId && ctx.priorReviews === undefined
    ? readConversationStageData(ctx.db,ctx.userId,ctx.conversationId).taskSpec : undefined);
  const activeSpec = spec ? [spec.title, spec.model, spec.duration && spec.duration+'s', spec.ratio, spec.resolution,
    spec.styleSentence].map(snapshotLabel).filter(Boolean).join(' · ').slice(0,128) : '';
  const assets = [...ids].map(id => {
    const node = byId.get(id)!;
    const role = node.model === 'ffmpeg' ? '成片' : node.originalVideoNodeId ? '净片' : node.type === 'timeline' ? '工程' : snapshotLabel(node.type);
    return {id, role, title:snapshotLabel(node.title)};
  });
  const reviews = [...(ctx.priorReviews || []), ...new Set(ctx.reviewFrames?.values())];
  const pendingQaNodeIds = [...ids].filter(id => {
    const node = byId.get(id);
    if (node?.type !== 'video' || mediaRunState(node) !== 'generated' || !videoNodeUrl(node) || node.disabled || node.deprecated || node.running || node.agentStale
      || hasChangedRunConfig(node) || !currentTimelineOutput(node,nodes)) return false;
    const version = mediaVersion(node,nodes);
    return !reviews.some(v => sameMediaVersion(v,version));
  }).slice(0,6);
  return {activeSpec, assets, pendingQaNodeIds};
}

function outputFingerprint(node: Record<string, unknown>): string {
  return fingerprint([node.lastCompletedTaskId, node.lastCompletedTaskAt, node.url, node.imageUrl,
    node.videoUrl, node.audioUrl, node.resultUrl, node.mediaUrl, node.generatedOutputs]);
}

export function hasChangedRunConfig(node: Record<string, unknown> | undefined): boolean {
  const baseline = node?.agentRunBaseline as RunBaseline | undefined;
  return Boolean(node && baseline?.params && baseline.output === outputFingerprint(node)
    && Object.entries(baseline.params).some(([key, value]) => fingerprint(node[key]) !== value));
}

function trackRunConfig(target: Record<string, unknown>, patch: Record<string, unknown>) {
  const keys = Object.keys(patch).filter(key => !['title', 'name', 'reason'].includes(key)
    && fingerprint(target[key]) !== fingerprint(patch[key]));
  if (!keys.length) return;
  const previous = target.agentRunBaseline as RunBaseline | undefined;
  const output = outputFingerprint(target);
  const params = previous?.output === output ? { ...previous.params } : {};
  for (const key of keys) params[key] ??= fingerprint(target[key]);
  patch.agentRunBaseline = { output, params };
}

function isFfmpegOutput(node: NodeRow) {
  return node.type === 'video' && node.model === 'ffmpeg';
}

async function updateNodeParamsHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const doc = readCanvasDoc(ctx);
  const { nodes } = doc;
  const connections = [...doc.connections];
  const warnings: Array<{ id: string; warning: string }> = [];
  const executingNodeIds = new Set<string>();
  if (ctx.db) {
    try {
      for (const job of listAgentJobs(ctx.db, ctx.userId, { conversationId: ctx.conversationId, activeOnly: true })) {
        if (job.status !== 'executing') continue;
        job.watching_node_ids.forEach((id) => executingNodeIds.add(String(id || '')));
      }
    } catch {
      /* 老库未建 job 表时只依赖节点运行态字段 */
    }
  }
  const planned: Array<{ target: Record<string, unknown>; targetId: string; patch: Record<string, unknown> }> = [];
  const ids = new Set(nodes.map(node => String(node.id || '')));
  for (const raw of objectArgs(args, 'updates')) {
    const rawId = String(raw.nodeId || '');
    const resolved = resolveCanvasNodeId(rawId, ids, ctx.turnIdMap);
    const target = resolved && nodes.find(node => node.id === resolved.nodeId);
    if (!target) throw missingNode(rawId, nodes);
    assertAgentNodeUnlocked(target, '原地改参或改名');
    const targetId = String(target.id || '');
    const runStatus = String(target.runStatus || '').toLowerCase();
    if (target.running === true || ['pending', 'running', 'queued'].includes(runStatus) || executingNodeIds.has(targetId)) {
      return {
        content: JSON.stringify({
          ok: false,
          status: 'error',
          error: `该节点正在生成中（状态：${['pending', 'running', 'queued'].includes(runStatus) ? runStatus : 'executing'}），禁止在中途修改配置；请等待生成完成，或先推进其他分支。`,
        }),
      };
    }
    const patch = { ...((raw.patch && typeof raw.patch === 'object' ? raw.patch : {}) as Record<string, unknown>) };
    // 成片只允许改名。逐项检查原始键，避免改模型或合并多条更新绕过限制。
    if (isFfmpegOutput(target)) {
      if (Object.keys(patch).length !== 1 || !Object.hasOwn(patch, 'title')) {
        throw new Error('FFmpeg 成片仅允许单独修改 title，修改成片内容请重新导出。');
      }
      patch.title = compositeTitle(patch.title);
      if (!patch.title) throw new Error('成片标题必须是非空字符串。');
    }
    delete patch.id;
    delete patch.type;
    if (String(patch.prompt || '').includes('__FROM_VIDEO_PROMPT_TAG__')) throw new Error('占位符未解析，拒绝落盘');
    for (const key of Object.keys(patch)) {
      if (IMMUTABLE_MEDIA_FIELD_SET.has(key)) {
        throw new Error(`不可变媒体引用 ${key} 禁止通过 update_node_config 修改`);
      }
    }
    const unknownKeys = Object.keys(patch).filter((key) => !UPDATE_PARAM_KEY_SET.has(key));
    if (unknownKeys.length) {
      throw new Error(`update_node_config 的 patch 里有未知键：${unknownKeys.join('、')}。参数键直接放顶层，不要包一层。`);
    }
    if (target.type === 'prompt' && ('text' in patch || 'prompt' in patch)) {
      // 整体替换正文时清除旧富文本，显式空字符串也要同步。
      const body = 'text' in patch ? patch.text : patch.prompt;
      if (typeof body !== 'string') throw new Error('文本节点正文必须是字符串。');
      Object.assign(patch, { text: body, prompt: body, html: '' });
    }
    if (String(target.type || '') === 'video') {
      syncVideoRatioFields(target, patch);
      if ('model' in patch) {
        const cap = videoCapability(patch.model);
        if (!cap) throw new Error('不支持的视频模型 ' + String(patch.model));
        patch.model = cap.id;
        if (cap.id !== target.model && !('resolution' in patch)) patch.resolution = cap.defaultResolution;
      }
    }
    if (
      String(target.type || '') === 'image'
      && typeof patch.title === 'string'
      && patch.title.trim()
      && patch.name === undefined
      && shouldSyncImageNodeName(target.name, target.title, target.url)
    ) {
      patch.name = patch.title.trim();
    }
    const prior = planned.find(item => item.targetId === targetId);
    if (prior) Object.assign(prior.patch, patch);
    else planned.push({ target, targetId, patch });
  }
  if (planned.length) {
    const autoEdges: Array<Record<string, unknown>> = [];
    const checks: SeedEditCheck[] = [];
    // 成片改名仍参与整批原子写入，不改生成配置、连线或制作计划版本。
    const configs = planned.filter(({ target }) => !isFfmpegOutput(target));
    for (const { target, targetId, patch } of configs) {
      autoEdges.push(...appendAutoReferenceEdges(nodes, connections, targetId, patch, ctx.turnIdMap));
      if (target.type === 'video') {
        const warning = normalizeAgentVideo(target, patch, nodes, connections, checks);
        if (warning) warnings.push({ id: targetId, warning });
        validateAgentVideo({ ...target, ...patch, model: patch.model ?? target.model ?? 'hailuo-h3' });
      }
      trackRunConfig(target, patch);
    }
    if (checks.length) await checkSeedEditClips(ctx, doc, checks);
    const ops: CanvasPatchOp[] = planned.map((item) => ({
      op: 'patch_node',
      nodeId: item.targetId,
      patch: item.patch,
    }));
    if (autoEdges.length) {
      ops.push({ op: 'add_edges', edges: autoEdges });
    }
    const plan = conversationPlan(nodes, ctx.conversationId);
    if (plan?.planConfirmed && !plan.locked) {
      const changes = configs.map(({target,patch}) => configRevision(target,patch)).filter(Boolean);
      if (changes.length) ops.push(planRevision(plan,changes.join('；')));
    }
    const patched = ctx.patchCanvas(ops);
    for (const item of planned) {
      Object.assign(item.target, item.patch);
    }
    ctx.notifyCanvasMutation(patched.nodes, patched.connections, patched.updated_at);
  }
  return { content: JSON.stringify({ ok: true, idMap: {}, createdNodes: [], updatedNodeIds: planned.map((item) => item.targetId), ...(warnings.length ? { warnings } : {}) }) };
}

async function arrangeCanvasLayoutHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const rawMode = String(args.mode || 'auto');
  const mode = rawMode === 'flow' || rawMode === 'grid' ? rawMode : 'auto';
  const rawNodeIds = Array.isArray(args.nodeIds)
    ? args.nodeIds.map((raw) => {
        const key = String(raw || '').trim();
        return ctx.turnIdMap[key] || key;
      }).filter(Boolean)
    : undefined;
  const layout = computeCanvasAutoLayout(nodes, connections, {
    mode,
    ...(rawNodeIds?.length ? { nodeIds: rawNodeIds } : {}),
  });
  const nodeById = new Map(nodes.map((node) => [String(node.id || ''), node]));
  const ops: CanvasPatchOp[] = [];
  const updatedNodes: Array<Record<string, unknown>> = [];
  let skippedLocked = 0;
  for (const u of layout.updates) {
    const target = nodeById.get(u.id);
    if (!target) continue;
    if (target.locked === true) {
      skippedLocked++;
      continue;
    }
    if (Number(target.x) === u.x && Number(target.y) === u.y) continue;
    ops.push({
      op: 'patch_node',
      nodeId: u.id,
      patch: { x: u.x, y: u.y },
    });
    target.x = u.x;
    target.y = u.y;
    updatedNodes.push(target);
  }
  if (ops.length > 0) {
    const patched = ctx.patchCanvas(ops);
    ctx.notifyCanvasMutation(updatedNodes, patched.connections, patched.updated_at);
  }
  return {
    content: JSON.stringify({
      ok: true,
      mode: layout.mode,
      arrangedCount: layout.arrangedCount - skippedLocked,
      ...(skippedLocked ? { skippedLocked } : {}),
      movedCount: ops.length,
      componentsCount: layout.componentsCount,
      bounds: layout.bounds,
    }),
  };
}

async function extractVideoFramesHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const frame = await extractVideoFrame({
    ...scopedPostProduction(ctx.visionRoot, ctx),
    sourceVideoPath: String(args.sourceVideoPath || ''),
    ...frameSelection(args),
  });
  const media = { imageUrl: frame.imageUrl, url: frame.imageUrl, width: frame.width, height: frame.height };
  const node: Record<string, unknown> = {
    id: nextRuntimeId('img'),
    type: 'image',
    title: frame.title,
    runStatus: 'done',
    model: 'ffmpeg',
    ...media,
  };
  const pos = ctx.resolveCleanNodePosition(node, nodes, connections);
  node.x = pos.x;
  node.y = pos.y;
  const patched = ctx.patchCanvas([{ op: 'upsert_node', node }]);
  ctx.notifyCanvasMutation([node], patched.connections, patched.updated_at);
  return { content: JSON.stringify({ ok: true, nodeId: node.id, type: 'image', ...media }) };
}

type NodeRow = Record<string, unknown>;

function conversationPlan(nodes: NodeRow[], conversationId: string) {
  return nodes.find(n => n.planNode === true && n.conversationId === conversationId && n.type === 'text');
}

/** 同一会话只维护一份计划。正文来自服务端签发的卡，回答不可自行携带正文。 */
export function executionPlanOp(nodes: NodeRow[], conversationId: string, card: AskCard, confirmed: boolean): CanvasPatchOp | undefined {
  const current = conversationPlan(nodes, conversationId);
  if (current?.locked || !card.context) return;
  const spec = card.spec;
  const raw = card.context.trim();
  const parts = raw.replace(/[*#]/g, '').match(/成片目标\s*[:：]?\s*([\s\S]+?)\s*主要步骤\s*[:：]?\s*([\s\S]+?)\s*交付规格\s*[:：]?\s*([\s\S]+)/);
  const goal = parts?.[1] || spec?.title || raw.split('\n')[0];
  const steps = parts?.[2] || spec?.steps?.map(s => s.action).join('\n') || raw;
  const delivery = parts?.[3] || [spec?.model, spec?.duration && spec.duration+' 秒', spec?.ratio, spec?.resolution].filter(Boolean).join(' · ') || '按计划正文执行';
  const text = '成片目标\n' + goal + '\n\n主要步骤\n' + steps + '\n\n交付规格\n' + delivery;
  const patch = { title:'执行计划', planNode:true, conversationId, planCardId:card.id, planConfirmed:confirmed,
    planVersion:Number(current?.planVersion || 0)+1, text, prompt:text, html:'' };
  if (current) return {op:'patch_node', nodeId:String(current.id), patch};
  const node = { id:'plan_'+fingerprint(conversationId).slice(0,24), type:'text', ...patch };
  if (nodes.some(n => n.id === node.id)) return;
  return {op:'upsert_node', node:{...node, ...resolveLanePosition({...node,type:'prompt'},nodes)}};
}

function configRevision(node: NodeRow, patch: NodeRow) {
  if (!['video','generator','image','imageRepairAgent'].includes(String(node.type))) return '';
  const changes = Object.keys(patch).filter(k => k !== 'agentRunBaseline' && k !== 'reason' && !isDeepStrictEqual(node[k],patch[k]));
  if (!changes.length) return '';
  const specs = { model:'模型', imageModel:'模型', ratio:'画幅', aspectRatio:'画幅', resolution:'分辨率',
    duration:'时长', count:'份数', generateAudio:'声音', quality:'质量' };
  const details = Object.entries(specs).flatMap(([key,label]) => {
    if (!changes.includes(key)) return [];
    const value = patch[key];
    const text = typeof value === 'boolean' ? (value ? '开启' : '关闭') : snapshotLabel(String(value ?? ''));
    if (!text) return [];
    return [label + ' ' + text + (key === 'duration' && Number(text) > 0 ? ' 秒' : '')];
  });
  if (changes.includes('prompt')) details.push('调整提示词');
  const name = snapshotLabel(patch.title ?? node.title) || (node.type === 'video' ? '视频' : '图片');
  return '《' + name + '》' + ([...new Set(details)].join('、') || '更新节点配置');
}

function planRevision(plan: NodeRow, summary: string, outputId?: unknown): CanvasPatchOp {
  const planVersion = Number(plan.planVersion || 0)+1;
  const text = String(plan.text || '').split('\n\n最新修订 · v')[0] + '\n\n最新修订 · v' + planVersion + '\n' + summary;
  return {op:'patch_node', nodeId:String(plan.id), patch:{text, prompt:text, html:'', planVersion,
    ...(outputId ? {latestOutputId:outputId} : {})}};
}

// 先投影本次增量，用实际写回的工程和输出命名修订。与成片共用同一次原子写入。
function withPlanRevision(ctx: LiveToolContext, ops: CanvasPatchOp[], args: NodeRow, projectId?: string) {
  const {nodes} = ctx.readCanvasDoc();
  const plan = conversationPlan(nodes, ctx.conversationId);
  if (!plan?.planConfirmed || plan.locked) return ops;
  const byId = new Map(nodes.map(n => [n.id,n]));
  let output: NodeRow | undefined;
  for (const op of ops) {
    const node = op.op === 'upsert_node' ? op.node : op.op === 'patch_node' ? {...byId.get(op.nodeId), ...op.patch} : undefined;
    if (!node) continue;
    byId.set(node.id,node);
    if (node.model === 'ffmpeg' && node.runStatus === 'done') output = node;
  }
  if (!output) return ops;
  const spec = byId.get(projectId)?.timelineSpec as TimelineSpec | undefined;
  const clean = spec?.clips.some(c => byId.get(c.sourceNodeId)?.model === 'volc-subtitle-erase-pro');
  const cut = spec ? spec.clips.some(c => c.inSec !== 0 || c.outSec != null)
    : args.startSec || args.endSec != null || objectArgs(args,'videoList').some(c => c.startPosition || c.startSec || c.endPosition != null || c.endSec != null);
  const captions = spec?.captions || (Array.isArray(args.captions) ? args.captions : []);
  const actions = [cut && '裁剪片段', args.eraseSubtitles ? '去字幕' : (clean || args.erasedVideoUrl) && '复用去字幕净片',
    captions.length && '烧录新字幕 ' + captions.length + ' 条', (spec?.keepVideoAudio ?? args.keepVideoAudio) === false ? '关闭原声' : '保留原声',
    '导出《' + compositeTitle(output.title) + '》'].filter(Boolean);
  ops.push(planRevision(plan,actions.join('、'),output.id));
  return ops;
}

function compositeTitle(value: unknown) {
  return typeof value === 'string' ? Array.from(value.trim()).slice(0,80).join('') : '';
}

// 只从已确认的成片目标取唯一作品名，避免误用步骤、参考片或历次导出标题。
function multiClipTitle(nodes: NodeRow[], conversationId: string) {
  const plan = conversationPlan(nodes, conversationId);
  if (!conversationId || plan?.planConfirmed !== true || typeof plan.text !== 'string') return '成片拼接';
  const goal = plan.text.split(/\n\s*(?:主要步骤|交付规格|最新修订)/, 1)[0];
  const names = [...goal.matchAll(/《([^《》\r\n]+)》/g)];
  if (names.length !== 1 || /(?:参考|借鉴|模仿|致敬)\s*《/.test(goal)) return '成片拼接';
  return compositeTitle(names[0][1]) || '成片拼接';
}

function timelineBase(ctx: LiveToolContext, args: Record<string, unknown>, projectNodeId: string) {
  const { nodes, connections } = readCanvasDoc(ctx);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const old = byId.get(projectNodeId) as (TimelineProject & { locked?: boolean }) | undefined;
  if (projectNodeId && old?.type !== 'timeline') throw Object.assign(new Error('剪辑工程不存在'), { status:404 });
  if (old?.locked === true) throw new CanvasWriteConflict('剪辑工程已锁定，不能修改。');
  if (old && args.expectedRevision !== old.revision) throw new CanvasWriteConflict('请先读取工程，按当前版本传 expectedRevision。');
  return { nodes, connections, byId, old };
}

async function materializeTimelinePatch(ctx: LiveToolContext, args: Record<string, unknown>, projectNodeId: string) {
  const { old, byId } = timelineBase(ctx, args, projectNodeId);
  if (!old) throw new Error('timelinePatch 需要 projectNodeId');
  const patch = args.timelinePatch as TimelinePatch;
  if (patch?.mode !== 'replace_clip' && patch?.mode !== 'replace_range') throw new Error('timelinePatch.mode 无效');
  if (typeof patch.sourceNodeId !== 'string' || !patch.sourceNodeId.trim()) throw new Error('timelinePatch 需要 sourceNodeId');
  const sourceNodeId = ctx.turnIdMap[patch.sourceNodeId] || patch.sourceNodeId;
  // 整段替换可以修复已失效的旧源；区间替换才需要旧时间轴上每个源的实长。
  const ids = new Set([sourceNodeId]);
  if (patch.mode === 'replace_range') old.timelineSpec.clips.forEach(c => ids.add(c.sourceNodeId));
  const lengths = new Map<string, number>(), versions = new Map<string, string>();
  const durations = new Map<string, number>();
  for (const id of ids) {
    const node = byId.get(id);
    const url = timelineSourceUrl(node);
    if (!node || !url || timelineSourceKind(node) !== 'video' || node.sourceTimelineId === projectNodeId) {
      throw new Error('替换素材不存在、类型不符或引用了自己的成片：' + id);
    }
    versions.set(id, timelineSourceVersion(node));
    if (!durations.has(url)) durations.set(url, await probeTimelineDuration(ctx.visionRoot, url, ctx));
    lengths.set(id, durations.get(url)!);
  }
  const latest = new Map(readCanvasDoc(ctx).nodes.map(n => [n.id, n]));
  for (const [id, version] of versions) {
    if (timelineSourceVersion(latest.get(id)) !== version) throw new CanvasWriteConflict('探测期间素材已变化，请重新读取工程。');
  }
  return patchTimelineSpec(old.timelineSpec, { ...patch, sourceNodeId }, lengths);
}

function draftTimelineProject(ctx: LiveToolContext, args: Record<string, unknown>, projectNodeId: string) {
  // 局部替换的异步探测结束后，再按当前工程复核锁和版本。
  const { nodes, connections, byId, old } = timelineBase(ctx, args, projectNodeId);
  const spec = normalizeTimelineSpec(args.timelineSpec);
  for (const item of [...spec.clips, ...spec.audioTracks]) {
    if ('sourcePath' in item && item.sourcePath) {
      checkedUploadPath(item.sourcePath, ctx);
      continue;
    }
    item.sourceNodeId = ctx.turnIdMap[item.sourceNodeId] || item.sourceNodeId;
    const source = byId.get(item.sourceNodeId);
    if (!source || timelineSourceKind(source) !== ('clipId' in item ? 'video' : 'audio')
      || (projectNodeId && source.sourceTimelineId === projectNodeId)) {
      throw new Error('工程素材节点不存在、类型不符或引用了自己的成片：' + item.sourceNodeId);
    }
  }
  const id = old?.id || nextRuntimeId('timeline');
  const revision = old ? reviseTimeline(old, spec).revision : 1;
  const title = compositeTitle(args.title);
  const node: TimelineProject = { id, type:'timeline', title:title || old?.title || '智能剪辑', revision, timelineSpec:spec,
    ...(old?.outputNodeId ? {outputNodeId:old.outputNodeId} : {}) };
  return { node, old, nodes, connections, title };
}

function saveTimelineProject(ctx: LiveToolContext, args: Record<string, unknown>, projectNodeId: string) {
  const { node, old, nodes, connections, title } = draftTimelineProject(ctx, args, projectNodeId);
  const { id, revision, timelineSpec:spec } = node;
  const write: CanvasPatchOp = old
    ? { op:'patch_node', nodeId:id, patch:{ revision, timelineSpec:spec, ...(title ? { title } : {}) } }
    : { op:'upsert_node', node:{ ...node, ...resolveLanePosition(node, nodes, connections) } };
  ctx.signal?.throwIfAborted();
  const saved = ctx.patchCanvas([write, { op:'sync_timeline_inputs', nodeId:id }]);
  ctx.notifyCanvasMutation(saved.nodes, saved.connections, saved.updated_at);
  return node;
}

const ERASE_CONFIRM = '同意本次付费擦除';
type EraseScope = Pick<LiveToolContext, 'userId' | 'canvasId' | 'conversationId' | 'visionRoot'> & { db: InstanceType<typeof Database> };
type EraseGrant = Extract<EraseApproval, { messageId: string }>;
type EraseOffer = Extract<EraseApproval, { cardId: string }>;
const eraseLifetime = 15 * 60_000;

function eraseBinding(scope: EraseScope, node: NodeRow): EraseSource {
  const id = String(node.id);
  const source = resolveEraseSource({ sourceNodeId:id }, {
    projectRoot:scope.visionRoot, canvasId:scope.canvasId, access:scope,
  });
  if (!source.file || !timelineSourceVersion(node) || originalVideoId(node) || node.deprecated || node.agentDeprecated
    || node.running || node.pending || node.supersededBy || node.agentStale) throw new Error('请选择当前版本的有效原视频');
  return { id, version:fingerprint([SUBTITLE_ERASE_MODEL, timelineSourceVersion(node), node.previewIndex, source.version]) };
}

function matchesScope(scope: EraseScope, approval: EraseApproval) {
  return approval.operation === 'erase_subtitles' && approval.userId === scope.userId && approval.canvasId === scope.canvasId
    && approval.conversationId === scope.conversationId && approval.expiresAt > Date.now();
}

// 仅在服务端追加真实用户消息时调用。卡片须先通过 settleAskReply 的归属、作业和防重放校验。
export function authorizeEraseTurn(scope: EraseScope, messageId: string, message: string, selected: unknown,
  answer?: AskAnswer, binding?: { jobId: string; turnId: string }) {
  const { db, userId, canvasId, conversationId } = scope;
  const prior = readConversationStageData(db,userId,conversationId).eraseApproval;
  let sources: EraseSource[] = [];
  let force = false;
  if (answer) {
    if (prior && 'cardId' in prior && matchesScope(scope,prior) && binding?.jobId === prior.jobId
      && binding.turnId === prior.turnId && answer.cardId === prior.cardId && answer.mode === 'single'
      && !answer.skipped && !answer.input && !answer.uploads?.length && answer.selected.length === 1
      && answer.selected[0] === ERASE_CONFIRM) sources = prior.sources;
  } else {
    // 只接受独立、肯定且说明付费的指令。疑问、引用、附条件、含糊的“继续”一律走卡片。
    const ids = [...message.matchAll(/\{\{(?:canvas:)?([\w.-]+)\}\}/g)].map(m => m[1]);
    const text = message.replace(/\{\{(?:canvas:)?[\w.-]+\}\}/g,'').replace(/\s/g,'');
    const consent = /^(?:我)?(?:已核查上游状态并)?(?:明确)?(?:同意|确认|授权)(?:本次)?(?:为当前视频)?付费(强制重新|重新)?擦除(?:硬)?字幕[。！!]?$/u.exec(text);
    if (consent) {
      force = !!consent[1];
      const nodes = (readCanvasSnapshot(canvasId,false,{userId}).nodes as NodeRow[])
        .filter(n => n.type === 'video' && !originalVideoId(n) && timelineSourceUrl(n));
      const targets = ids.length ? ids : Array.isArray(selected) ? selected : [];
      const chosen = targets.length ? nodes.filter(n => targets.includes(n.id)) : nodes;
      if (chosen.length === 1 && new Set(targets).size <= 1) {
        try { sources = [eraseBinding(scope,chosen[0])]; }
        catch { /* 素材缺失或不可读时不签发。执行器仍独立校验归属。 */ }
      }
    }
  }
  if (!sources.length && !prior) return;
  writeConversationStageData(db,userId,conversationId,{ eraseApproval:sources.length ? {
    operation:'erase_subtitles', userId, canvasId, conversationId, messageId, sources, force, expiresAt:Date.now()+eraseLifetime,
  } : undefined });
}

export function eraseApprovalCard(scope: EraseScope, sources: EraseSource[], binding: { jobId:string; turnId:string }): AskCard {
  const { db, userId, canvasId, conversationId } = scope;
  const offer: EraseOffer = { operation:'erase_subtitles', userId, canvasId, conversationId, sources, ...binding,
    cardId:'erase-paid-' + randomUUID(), expiresAt:Date.now()+eraseLifetime };
  writeConversationStageData(db,userId,conversationId,{ eraseApproval:offer });
  const nodes = readCanvasSnapshot(canvasId,false,{userId}).nodes as NodeRow[];
  const labels = sources.map(({id}) => {
    const node = nodes.find(n => n.id === id);
    return '「' + (snapshotLabel(node?.title) || '视频') + '」(' + id + ')';
  });
  return { id:offer.cardId, mode:'single', required:true,
    question:'是否将 ' + labels.join('、') + ' 上传到 RunningHub 付费擦除硬字幕？每条按原片全长计费，仅授权本次，15 分钟内有效。',
    options:[{type:'text',label:'取消'}, {type:'text',label:ERASE_CONFIRM}] };
}

// 凭据只属于签发时的用户消息。出错、换源、取消、复用或未配置均不退回凭据。
function takeEraseGrant(scope: EraseScope, messageId?: string): EraseGrant | undefined {
  if (!messageId) return;
  const {db,userId,conversationId,canvasId} = scope;
  return db.transaction(() => {
    const grant = readConversationStageData(db,userId,conversationId).eraseApproval;
    if (!grant || !('messageId' in grant) || grant.messageId !== messageId || !matchesScope(scope,grant)) return;
    writeConversationStageData(db,userId,conversationId,{eraseApproval:undefined});
    const latest = db.prepare("SELECT id FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role='user' ORDER BY rowid DESC LIMIT 1")
      .get(userId,conversationId) as {id:string} | undefined;
    if (latest?.id === messageId && getOwnedCanvasAgentConversation(db,userId,conversationId)?.canvas_id === canvasId) return grant;
  }).immediate();
}

function sameEraseSources(grant: EraseGrant | undefined, targets: EraseSource[]) {
  return grant && grant.sources.length === targets.length
    && targets.every(t => grant.sources.some(s => s.id === t.id && s.version === t.version));
}

// 跨会话、跨连接串行占用同一画布的原片，覆盖上游等待和本地原子写回。租期超过合成总超时。
function claimErase(scope: EraseScope, keys: string[]) {
  const {db,userId,canvasId,conversationId} = scope;
  const id = randomUUID();
  const claimed = db.transaction(() => {
    const rows = db.prepare("SELECT id FROM canvas_agent_conversations WHERE user_id=? AND canvas_id=? AND instr(agent_stage_data,'eraseFlight')>0")
      .all(userId,canvasId) as {id:string}[];
    for (const row of rows) {
      const active = readConversationStageData(db,userId,row.id).eraseFlight;
      if (active && active.expiresAt > Date.now() && (row.id === conversationId || keys.some(k => active.keys.includes(k)))) return false;
    }
    if (getOwnedCanvasAgentConversation(db,userId,conversationId)?.canvas_id !== canvasId) return false;
    writeConversationStageData(db,userId,conversationId,{ eraseFlight:{id,keys,expiresAt:Date.now()+35*60_000} });
    return true;
  }).immediate();
  if (!claimed) return;
  return () => db.transaction(() => {
    if (readConversationStageData(db,userId,conversationId).eraseFlight?.id === id)
      writeConversationStageData(db,userId,conversationId,{eraseFlight:undefined});
  }).immediate();
}

async function compositeVideoHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  if (args.eraseSubtitles !== undefined && typeof args.eraseSubtitles !== 'boolean') throw new Error('eraseSubtitles 必须为布尔值');
  const paid = args.eraseSubtitles === true;
  const reuse = args.erasedVideoUrl;
  if (!paid && reuse === undefined) return runComposite(ctx, args);
  if (args.operation === 'save_project') throw new Error('保存工程不执行字幕擦除，请在导出时指定');
  if (args.operation === 'export' && (args.startSec != null || args.endSec != null || args.captions !== undefined)) {
    throw new Error('工程导出请在 timelineSpec 中指定片段入出点和字幕');
  }
  if (reuse !== undefined && (paid || typeof reuse !== 'string' || !reuse.trim())) {
    throw new Error('复用净画面请仅传 erasedVideoUrl，不要同时请求付费擦除');
  }
  if (!ctx.db) throw Object.assign(new Error('缺少媒体授权上下文'), {status:403});
  const db = ctx.db;
  const unconfigured = () => ({ content: JSON.stringify({ ok:false, configured:false, status:'error',
    error:'尚未配置 RunningHub 字幕擦除服务，未导出成片' }) });
  const scope = { ...ctx, db };
  const grant = paid ? takeEraseGrant(scope,ctx.eraseMessageId) : undefined;
  const erase = ctx.subtitleEraser ?? eraseVideoSubtitles;
  const created: Array<() => Promise<void>> = [];
  type Receipt = { videoUrl:string; durationSec:number; width:number; height:number; pricing:RunEstimate;
    erasedNodeId:string; sourceFingerprint:string; reused?:boolean; verify:() => void };
  const receipts = new Map<string,Receipt>();
  let release: (() => void) | undefined;
  const prepare: CleanTracks['prepare'] = async (sources, signal, originals) => {
    const paths = sources.map(url => checkedUploadPath(url, ctx));
    const unique = [...new Set(paths)];
    if (typeof reuse === 'string') {
      if (unique.length !== 1) throw new Error('复用一条净画面只能对应一个源视频');
      return paths.map(() => checkedUploadPath(reuse, ctx));
    }
    if (!originals || originals.length !== paths.length) throw new Error('擦除需要画布原视频节点');
    const context = { projectRoot:ctx.visionRoot, canvasId:ctx.canvasId, access:{db, userId:ctx.userId, signal},
      onCreated: (undo: () => Promise<void>) => created.push(undo) };
    const board = () => readCanvasSnapshot(ctx.canvasId,false,{userId:ctx.userId}).nodes as NodeRow[];
    const conflict = () => Object.assign(new Error('原片或净片已变化，请重新确认'), {status:409});
    const targets = unique.map(path => {
      const source = originals[paths.indexOf(path)];
      if (originals.some((node,i) => paths[i] === path && node.id !== source.id)) throw conflict();
      const binding = eraseBinding(scope,source);
      const verify = () => {
        signal.throwIfAborted();
        const node = board().find(n => n.id === binding.id);
        if (!node || eraseBinding(scope,node).version !== binding.version || checkedUploadPath(timelineSourceUrl(node),ctx) !== path) throw conflict();
      };
      verify();
      return { path, source, binding, verify };
    });
    const force = grant?.force && sameEraseSources(grant,targets.map(t => t.binding));
    const tryCached = async ({ path, source, binding, verify }: typeof targets[number], nodes: NodeRow[]) => {
      const usable = (n: NodeRow) => originalVideoId(n) === binding.id && n.originalVideoVersion === timelineSourceVersion(source)
        && (!n.originalVideoFingerprint || n.originalVideoFingerprint === binding.version)
        && !n.disabled && !n.deprecated && !n.agentDeprecated && !n.supersededBy && !n.pending && !n.running && !n.agentStale
        && n.agentLifecycle !== 'discarded' && n.runStatus === 'done' && !n.runError && timelineSourceUrl(n) === n.url;
      for (const node of nodes.filter(usable)) {
        const id = String(node.id);
        try {
          const clean = resolveEraseSource({sourceNodeId:id},context);
          if (!clean.file || clean.url === path || clean.url !== checkedUploadPath(String(node.url),ctx)) continue;
          const info = await probeLocalVideo(clean.file,signal);
          if (![info.width,info.height,info.duration].every(v => Number.isFinite(v) && v > 0)) continue;
          receipts.set(path,{ erasedNodeId:id, videoUrl:clean.url, sourceFingerprint:binding.version, reused:true,
            durationSec:info.duration, width:info.width, height:info.height,
            pricing:{status:'priced',currency:'USD',costUsd:0,detail:'复用净画面'},
            verify() {
              verify();
              const current = board().find(n => n.id === id);
              if (!current || !usable(current) || resolveEraseSource({sourceNodeId:id},context).version !== clean.version) throw conflict();
            } });
          break;
        } catch { signal.throwIfAborted(); } // 不可读的历史净片不能用于剪辑，也不能代替付费授权。
      }
    };
    if (!force) {
      const nodes = board().reverse();
      for (const target of targets) await tryCached(target,nodes);
    }
    const candidates = targets.filter(t => !receipts.has(t.path));
    if (candidates.length) {
      release = claimErase(scope,candidates.map(t => fingerprint([SUBTITLE_ERASE_MODEL,t.path])));
      if (!release) throw Object.assign(new Error('该源视频的字幕擦除正在进行，未重复提交。'),{code:'ERASE_IN_PROGRESS'});
      // 探测净片期间其他会话可能已写回并释放占用。取得占用后再核对一次，避免按旧快照重复付费。
      if (!force) {
        const current = board().reverse();
        for (const target of candidates) await tryCached(target,current);
      }
    }
    const missing = candidates.filter(t => !receipts.has(t.path));
    if (missing.length) {
      const bindings = missing.map(t => t.binding);
      if (!grant || !matchesScope(scope,grant) || !sameEraseSources(grant,bindings)) {
        ctx.requestEraseApproval?.(bindings);
        throw Object.assign(new Error('请先明确授权当前源视频的付费字幕擦除，未提交上游任务。'),{code:'ERASE_AUTH_REQUIRED'});
      }
      if (!ctx.subtitleEraser && !getStoryboardImageEnv()) throw Object.assign(new Error('未配置擦除服务'),{status:503});
      for (const item of receipts.values()) item.verify();
      for (const { path, binding, verify } of missing) {
        verify();
        const result = await erase({sourceNodeId:binding.id}, { ...context, verifySource:verify });
        if (!result.configured) throw Object.assign(new Error(result.error), {status:503});
        receipts.set(path, { ...result, erasedNodeId:nextRuntimeId('vid'), sourceFingerprint:binding.version, verify });
      }
    }
    return paths.map(url => receipts.get(url)!.videoUrl);
  };
  try {
    const outcome = await runComposite(ctx, args, {
      prepare, committed: () => { created.length = 0; },
      lookup(path) {
        if (typeof reuse === 'string') return {url:checkedUploadPath(reuse, ctx)};
        const item = receipts.get(checkedUploadPath(path, ctx));
        if (!item) throw new Error('缺少净片回执');
        item.verify();
        return { ...(item.reused ? {existingId:item.erasedNodeId} : {id:item.erasedNodeId, sourceFingerprint:item.sourceFingerprint}),
          url:item.videoUrl, width:item.width, height:item.height, duration:item.durationSec };
      },
    });
    const items = [...receipts].map(([sourceVideoPath, item]) => ({sourceVideoPath, erasedVideoUrl:item.videoUrl,
      erasedNodeId:item.erasedNodeId, reusedErasedVideo:!!item.reused, pricing:item.pricing}));
    const pricing = reuse ? {status:'priced',currency:'USD',costUsd:0,detail:'复用净画面'}
      : items.length === 1 ? items[0].pricing : items.every(item => item.pricing.status === 'priced')
      ? { status:'priced', currency:'USD', costUsd:items.reduce((n, item) =>
        n + (item.pricing.status === 'priced' ? Math.round(item.pricing.costUsd * 1e6) : 0), 0) / 1e6 }
      : { status:'unpriced', detail:'部分源片时长待定' };
    const receipt = reuse ? { erasedVideoUrl:reuse, reusedCleanVideo:true }
      : items.length === 1 ? { erasedVideoUrl:items[0].erasedVideoUrl, erasedNodeId:items[0].erasedNodeId } : { erasedVideos:items };
    return { ...outcome, content: JSON.stringify({ ...JSON.parse(outcome.content), subtitleErased:true, ...receipt, pricing,
      reusedErasedVideo:!!reuse || items.every(item => item.reusedErasedVideo) }) };
  } catch (error) {
    await Promise.all(created.map(discard => discard()));
    if ((error as {status?:number})?.status === 503) return unconfigured();
    const code = (error as {code?:string})?.code;
    if (code === 'ERASE_AUTH_REQUIRED' || code === 'ERASE_IN_PROGRESS') {
      return {content:JSON.stringify({ok:false,status:'error',code,error:(error as Error).message})};
    }
    throw error;
  } finally { release?.(); }
}

type CleanTracks = {
  prepare: (...args: [...Parameters<PrepareVideoTracks>, NodeRow[]?]) => ReturnType<PrepareVideoTracks>;
  lookup: NonNullable<Parameters<typeof exportCanvasTimeline>[0]['cleanTrack']>;
  committed: () => void;
};

async function exportProject(ctx: LiveToolContext, args: Record<string, unknown>, id: string, tracks?: CleanTracks, adoptOutputId?: string) {
  const draft = args.timelineSpec !== undefined ? draftTimelineProject(ctx, args, id).node : undefined;
  const projectNodeId = draft?.id || id;
  if (!projectNodeId) throw new Error('导出需要 projectNodeId 或 timelineSpec');
  let mutation: ReturnType<typeof ctx.patchCanvas> | undefined;
  const result = await exportCanvasTimeline({
    projectRoot:ctx.visionRoot, canvasId:ctx.canvasId, projectId:projectNodeId, draft, adoptOutputId,
    title:compositeTitle(args.title), prepareVideoTracks:tracks?.prepare, cleanTrack:tracks?.lookup,
    expectedRevision:args.expectedRevision as number | undefined,
    access:{ db:ctx.db!, userId:ctx.userId, signal:ctx.signal },
    commit(ops, guard) {
      mutation = ctx.patchCanvas(withPlanRevision(ctx, ops, args, projectNodeId), guard);
      tracks?.committed();
      return mutation;
    },
  });
  if (mutation) ctx.notifyCanvasMutation(mutation.nodes, mutation.connections, mutation.updated_at);
  return { content:JSON.stringify({ ok:true, operation:args.operation ?? 'legacy', type:'video',
    projectNodeId, nodeId:result.outputNodeId, ...result }) };
}

async function runComposite(ctx: LiveToolContext, args: Record<string, unknown>, tracks?: CleanTracks): Promise<LiveToolOutcome> {
  const operation = args.operation === undefined ? 'legacy' : args.operation;
  if ((args.mode === 'save_project' || args.mode === 'export') && args.mode !== operation) {
    throw new Error('composite_video 的 mode 与 operation 冲突，请只传 operation。');
  }
  if (args.timelinePatch !== undefined) {
    if (operation !== 'save_project' && operation !== 'export') throw new Error('timelinePatch 仅支持 save_project 或 export');
    if (args.timelineSpec !== undefined) throw new Error('timelinePatch 与 timelineSpec 不能同时传入');
    if (typeof args.projectNodeId !== 'string' || !args.projectNodeId.trim()) throw new Error('timelinePatch 需要 projectNodeId');
  }
  if (operation === 'save_project' || operation === 'export') {
    const rawId = String(args.projectNodeId ?? '').trim();
    if (args.projectNodeId !== undefined && !rawId) throw new Error('projectNodeId 不能为空');
    const id = ctx.turnIdMap[rawId] || rawId;
    if (operation === 'export' && !ctx.db) throw Object.assign(new Error('缺少媒体授权上下文'), { status:403 });
    if (args.timelinePatch !== undefined) {
      const timelineSpec = await materializeTimelinePatch(ctx, args, id);
      args = { ...args, timelineSpec };
    }
    if (operation === 'save_project') {
      const saved = saveTimelineProject(ctx, args, id);
      const reader = createTimelineReader(readCanvasDoc(ctx).nodes, ctx.visionRoot, ctx);
      const { receipt } = await reader.project(saved);
      return { content: JSON.stringify({ ok:true, operation, type:'timeline', projectNodeId:saved.id,
        outputNodeId:saved.outputNodeId, ...receipt }) };
    }
    return exportProject(ctx, args, id, tracks);
  }
  if (operation !== 'legacy') throw new Error('composite_video 的 operation 无效');
  const { nodes, connections } = readCanvasDoc(ctx);
  const rawReuseId = String(args.reuseNodeId || '').trim();
  const resolvedReuseId = rawReuseId ? (ctx.turnIdMap[rawReuseId] || rawReuseId) : '';
  if (resolvedReuseId) {
    const target = nodes.find(node => node.id === resolvedReuseId);
    assertAgentNodeUnlocked(target, '合成覆盖');
    if (target?.sourceTimelineId) throw new CanvasWriteConflict('请通过绑定的剪辑工程重新导出。');
  }
  const rawVideos = objectArgs(args, 'videoList');
  if (!rawVideos.length) throw new Error('composite_video 需要 videoList');
  if (rawVideos.length !== 1 && (args.startSec != null || args.endSec != null)) throw new Error('多段请分别指定裁剪区间');
  if (tracks && (rawVideos.length !== (args.videoList as unknown[]).length
    || rawVideos.some(item => typeof item.sourceVideoPath !== 'string' || !item.sourceVideoPath.trim()))) {
    throw new Error('请指定有效的源视频');
  }
  const cut = (value: unknown) => {
    if (value === undefined) return undefined;
    if ((typeof value !== 'number' && typeof value !== 'string') || !String(value).trim()
      || !Number.isFinite(Number(value))) throw new Error('裁剪秒数无效');
    return Number(value);
  };
  const captions = args.captions === undefined ? undefined : normalizeTimelineCaptions(args.captions);
  const keepVideoAudio = args.keepVideoAudio === undefined ? true : Boolean(args.keepVideoAudio);
  const videoList = rawVideos.map((item) => ({
    sourceVideoPath: String(item.sourceVideoPath || ''),
    startPosition: cut(item.startPosition ?? item.startSec ?? args.startSec) ?? 0,
    endPosition: cut(item.endPosition ?? item.endSec ?? args.endSec),
    ...(item.volume === undefined ? {} : { volume: Number(item.volume) }),
    ...(item.decibel === undefined ? {} : { decibel: Number(item.decibel) }),
    ...(item.audioOffsetSec === undefined ? {} : { audioOffsetSec: Number(item.audioOffsetSec) }),
    ...(item.fadeInSec === undefined ? {} : { fadeInSec: Number(item.fadeInSec) }),
    ...(item.fadeOutSec === undefined ? {} : { fadeOutSec: Number(item.fadeOutSec) }),
  }));
  const audioList = objectArgs(args, 'audioList').map((item) => ({
    sourceAudioPath: String(item.sourceAudioPath || ''),
    startTime: Number(item.startTime) || 0,
    endTime: item.endTime === undefined ? undefined : Number(item.endTime),
    ...(item.sourceStartSec === undefined ? {} : { sourceStartSec: Number(item.sourceStartSec) }),
    ...(item.sourceEndSec === undefined ? {} : { sourceEndSec: Number(item.sourceEndSec) }),
    ...(item.volume === undefined ? {} : { volume: Number(item.volume) }),
    ...(item.decibel === undefined ? {} : { decibel: Number(item.decibel) }),
    ...(item.fadeInSec === undefined ? {} : { fadeInSec: Number(item.fadeInSec) }),
    ...(item.fadeOutSec === undefined ? {} : { fadeOutSec: Number(item.fadeOutSec) }),
  }));
  const matchingSource = (url:string, kind:'video'|'audio') => {
    if (!ctx.db) return;
    const path = checkedUploadPath(url, ctx);
    const exact = nodes.find(n => timelineSourceKind(n) === kind && timelineSourceUrl(n) === path);
    if (exact) return exact;
    return nodes.find(n => {
      if (timelineSourceKind(n) !== kind) return false;
      try { return checkedUploadPath(timelineSourceUrl(n), ctx) === path; }
      catch { return false; }
    });
  };
  const sources = videoList.map(item => matchingSource(item.sourceVideoPath, 'video'));
  const title = compositeTitle(args.title);
  const sourceTitle = compositeTitle(sources[0]?.title);
  const outputTitle = title || (videoList.length >= 2 ? multiClipTitle(nodes, ctx.conversationId)
    : sourceTitle ? Array.from(sourceTitle).slice(0,76).join('') + '｜剪辑版' : '成片拼接');
  const multiClipProject = videoList.length >= 2 && !resolvedReuseId && sources.every(Boolean);
  const edited = tracks || captions?.length || videoList.some(v => v.startPosition !== 0 || v.endPosition !== undefined);
  if (args.eraseSubtitles === true && !sources.every(Boolean)) {
    throw Object.assign(new Error('该视频不属于当前画布'), {status:403});
  }
  if ((edited || multiClipProject) && sources.every(Boolean)) {
    const timelineSpec = {
      schemaVersion:1, keepVideoAudio, captions,
      width:args.width == null ? undefined : Number(args.width), height:args.height == null ? undefined : Number(args.height),
      fps:args.fps == null ? undefined : Number(args.fps),
      clips:videoList.map(({sourceVideoPath,startPosition,endPosition,...mix},i) => ({
        clipId:'clip-'+(i+1), sourceNodeId:sources[i]!.id, inSec:startPosition, outSec:endPosition, ...mix,
      })),
      audioTracks:audioList.map(({sourceAudioPath,endTime,...mix},i) => {
        const audio = matchingSource(sourceAudioPath,'audio');
        const length = mix.sourceStartSec === undefined && mix.sourceEndSec === undefined && endTime !== undefined && endTime > mix.startTime
          ? endTime - mix.startTime : undefined;
        return { trackId:'audio-'+(i+1), role:'bgm', ...(audio ? {sourceNodeId:audio.id} : {sourcePath:checkedUploadPath(sourceAudioPath,ctx)}),
          ...mix, sourceEndSec:mix.sourceEndSec ?? length };
      }),
    };
    // 绑定历史成片时只传调用方明确指定的标题，保留原有手工命名。
    return exportProject(ctx, { timelineSpec, ...(resolvedReuseId && !title ? {} : { title:outputTitle }) },
      '', tracks, resolvedReuseId || undefined);
  }
  const composite = await compositeVideos({
    ...scopedPostProduction(ctx.visionRoot, ctx), prepareVideoTracks:tracks?.prepare, captions, keepVideoAudio,
    timelineCuts: !!tracks || args.startSec != null || args.endSec != null
      || rawVideos.some(v => v.startSec != null || v.endSec != null),
    width:Number(args.width), height:Number(args.height), fps:Number(args.fps), videoList, audioList,
  });
  const media = {
    url: composite.videoUrl,
    videoUrl: composite.videoUrl,
    previewRoundUrls: [composite.videoUrl],
    duration: composite.durationSec,
    width: composite.width,
    height: composite.height,
    fps: composite.fps,
  };
  const existingReuseNode = resolvedReuseId
    ? nodes.find((item) => String(item.id || '') === resolvedReuseId && String(item.type || item.nodeType || '') === 'video')
    : undefined;
  const node: Record<string, unknown> = {
    id: resolvedReuseId && existingReuseNode ? resolvedReuseId : nextRuntimeId('vid'),
    type: 'video', title: outputTitle, runStatus: 'done', model: 'ffmpeg', ...media,
  };
  let patched: ReturnType<typeof ctx.patchCanvas>;
  try {
    ctx.signal?.throwIfAborted();
    const commit = (ops:CanvasPatchOp[]) => ctx.patchCanvas(withPlanRevision(ctx, ops, args));
    if (existingReuseNode) {
      patched = commit([{ op:'patch_node', nodeId:resolvedReuseId, patch:{runStatus:'done', model:'ffmpeg', ...(title ? {title} : {}), ...media} }]);
    } else {
      const {x, y} = ctx.resolveCleanNodePosition(node, nodes, connections);
      Object.assign(node, {x, y});
      patched = commit([{ op:'upsert_node', node }]);
    }
  } catch (error) {
    discardDerivedVideo(composite, ctx);
    throw error;
  }
  ctx.notifyCanvasMutation(patched.nodes, patched.connections, patched.updated_at);
  return { content: JSON.stringify({ ok:true, ...(existingReuseNode && {reused:true}), nodeId:node.id, type:'video', ...media }) };
}

async function inspectionFallback(ctx: LiveToolContext, args: Record<string, unknown>, call: LiveToolCall): Promise<LiveToolOutcome> {
  const media: AgentToolMedia[] = [];
  const inputs: string[] = [];
  const images: VisionInput[] = [];
  const nodes = ctx.readCanvasNodes() as Array<Record<string, unknown>>;
  const content = await executeInspectionTool(
    call as unknown as { function: { name: string; arguments: string } },
    nodes,
    inputs,
    ctx.visionRoot,
    ctx.memoryItems,
    { root: process.cwd(), access: ctx.db || ctx.signal ? ctx : undefined, canvasId: ctx.canvasId, taskSummary: ctx.taskSummary, media,
      transcriber: ctx.transcriber,
      onImage(url, source, nodeId, crop) {
        const node = !args.crop && !crop && nodes.find(item => item.id === nodeId);
        images.push({ url, source, crop, high: args.detail === 'high',
          ...(node ? { references: [referenceImageVersion(node, source)] } : {}),
          label: nodeId + (crop ? ' 裁剪 ' + JSON.stringify(crop) : '') });
      },
    },
  );
  if (call.function.name === 'view_video' && media.length) {
    const result = JSON.parse(content);
    if (videoInspectionSucceeded(result)) {
      const board = nodes as CanvasNodeSnapshot[];
      const versions = new Map<string,VideoReview>();
      for (const frame of media) {
        const node = board.find(n => n.id === frame.nodeId && n.type === 'video');
        if (!node || !['video_frame','contact_sheet'].includes(frame.kind)) continue;
        const heard = args.transcribeAudio === true && result.configured && result.audioLoudness?.hasSignal && result.audioNodeId === node.id;
        if (!versions.has(node.id)) versions.set(node.id, {...mediaVersion(node,board), reviewed:true, ...(heard ? {heard:true} : {})});
        (ctx.reviewFrames ??= new Map()).set(frame.url,versions.get(node.id)!);
      }
    }
  }
  // 裁剪图的临时文件名每次不同，按原图与实际裁剪区域标识。并发结果由引擎按调用顺序合并。
  // 整轮记录仅供追踪，不参与判定本批是否送图。
  for (const url of inputs) if (!ctx.visionInputs.includes(url)) ctx.visionInputs.push(url);
  if (!images.length) inputs.forEach((url, index) => images.push({
    url, label: `${call.function.name} ${call.id} #${index + 1}`,
  }));
  return {
    content,
    ...(media.length ? { media } : {}),
    images,
  };
}

export const LIVE_INLINE_TOOL_HANDLERS: Record<string, Handler> = {
  save_asset: { run: saveAssetHandler },
  search_asset: { run: searchAssetHandler },
  grounded_search: { run: async (_ctx, args) => ({ content: JSON.stringify(await groundedSearch(args)) }) },
  load_skill: { run: loadSkillHandler },
  read_skill_file: {
    run: async (ctx, args) => ({
      content: JSON.stringify({
        status: 'ok',
        skill: String(args.skill_name || ctx.requestedPlaybookId || ''),
        relative_path: String(args.relative_path || args.file || ''),
        content: ctx.readSkillFile
          ? ctx.readSkillFile(String(args.skill_name || ctx.requestedPlaybookId || ''), String(args.relative_path || args.file || ''))
          : '',
      }),
    }),
  },
  read_task_artifact: { run: readTaskArtifactHandler },
  start_production_task: { run: startProductionTaskHandler },
  set_next_action: { run: setNextActionHandler },
  remember_project_fact: { run: rememberProjectFactHandler },
  recall_memory: { run: recallMemoryHandler },
  write_task_artifact: { run: writeTaskArtifactHandler },
  complete_task_step: { run: completeTaskStepHandler },
  confirm_character_anchor: { run: confirmCharacterAnchorHandler },
  import_library_asset_node: { run: importLibraryAssetNodeHandler },
  create_canvas_nodes: { run: createCanvasNodesHandler },
  connect_workflow_edges: { run: connectWorkflowEdgesHandler },
  update_node_config: { run: updateNodeParamsHandler },
  update_node_params: { run: updateNodeParamsHandler },
  arrange_canvas_layout: { run: arrangeCanvasLayoutHandler },
  extract_video_frames: { run: extractVideoFramesHandler },
  composite_video: { run: compositeVideoHandler },
};

export const LIVE_INLINE_HANDLER_NAMES = Object.freeze(Object.keys(LIVE_INLINE_TOOL_HANDLERS));

export const LIVE_INSPECTION_TOOL_NAMES = new Set([
  'skill_assistant',
  'view_image',
  'view_video',
  'frame_grid',
  'search_canvas_nodes',
  'get_node_details',
]);

/**
 * 明确允许同批次受控并发执行的纯只读轻量工具白名单。
 * 排除所有画布/账本/记忆/素材/落盘写工具（含可能落盘 SKILL.md 的 skill_assistant）
 * 以及依赖 FFmpeg 串行队列的重型媒体检验工具（view_video / frame_grid）。
 */
export const CONCURRENCY_SAFE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'search_canvas_nodes',
  'search_asset',
  'get_node_details',
  'recall_memory',
  'load_skill',
  'read_skill_file',
  'read_task_artifact',
  'grounded_search',
  'view_image',
]);

export const CONCURRENCY_SAFE_LIVE_TOOLS: ReadonlySet<string> = CONCURRENCY_SAFE_TOOL_NAMES;

export function isConcurrencySafeLiveTool(name: string): boolean {
  return CONCURRENCY_SAFE_TOOL_NAMES.has(name);
}

const TOOL_TEXT_LIMIT = 24_000;
const INLINE_IMAGE_RE = /data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=\s]+/gi;

function sanitizeToolContent(content: string, completeProject = false): string {
  const text = content.replace(INLINE_IMAGE_RE, '[inline-image]');
  if (text.length <= TOOL_TEXT_LIMIT) return text;
  // 账本、节点详情等已在源头分页。其他工具的兜底只收短字段，绝不剪断 JSON。
  const value = JSON.parse(text);
  if (completeProject && value.nodes?.length === 1 && value.nodes[0].type === 'timeline') return text;
  // 超长时间码表不能被下面的通用数组截断误报为完整映射。
  if (value.projectNodeId && Array.isArray(value.timecodeMap)) {
    value.timecodeMap = null;
    value.timecodeMapError = '时间码表过长，请用 get_node_details 单独查询工程节点。';
  }
  const compact = JSON.stringify({ ...value, truncated: true }, (_key, item) => {
    if (typeof item === 'string' && item.length > 1000) return item.slice(0, 1000) + '…';
    return Array.isArray(item) ? item.slice(0, 20) : item;
  });
  if (compact.length <= TOOL_TEXT_LIMIT) return compact;
  return JSON.stringify({
    ok: value.ok, status: value.status, conflict: value.conflict, truncated: true, _taskSnapshot:value._taskSnapshot,
    error: value.error && String(value.error).slice(0, 500), hint: '结果过大，请缩小查询范围。',
  });
}

function normalizeLiveCall(call: LiveToolCall, ctx: LiveToolContext) {
  const tool: ToolCall = { ...call, type: 'function' };
  const issue = toolArgsIssue(tool);
  if (issue) throw new Error(issue);
  const args = safeArgs(tool);
  const name = tool.function.name;
  if (name === 'read_task_artifact' || name === 'write_task_artifact') {
    const kinds = ['kind', 'path', 'file_path', 'filename']
      .filter(key => Object.hasOwn(args, key))
      .map(key => typeof args[key] === 'string' ? args[key].trim().split(/[\\/]/).pop()!.replace(/\.md$/i, '') : '');
    if (new Set(kinds).size !== 1 || !['draft', 'index', 'anchors', 'storyboard', 'refs'].includes(kinds[0])) {
      throw new Error(`${name} 请指定唯一的 kind：draft、index、anchors、storyboard、refs。文件名与 kind 必须一致。`);
    }
    args.kind = kinds[0];
  } else if (name === 'view_image' && args.crop != null) {
    args.crop = validateImageCrop(args.crop);
  } else if (name === 'complete_task_step') {
    args.step = ctx.normalizeTaskStep(args.step);
  }
  const normalized = { ...tool, function: { name, arguments: JSON.stringify(args) } };
  const enumIssue = toolEnumsIssue(normalized);
  if (enumIssue) throw new Error(enumIssue);
  return { args, normalized };
}

/** 只有显式立项后才允许维护内部账本和推进阶段，正文和 refs 可独立写入。 */
export function assertLedgerWriteAllowed(conversationId: string, name: string, kind: unknown): void {
  if (name !== 'complete_task_step' && name !== 'set_next_action'
    && !(name === 'write_task_artifact' && kind !== 'refs' && !isWorkspaceBody(kind))) return;
  if (!readTaskState(conversationId)) {
    throw new Error('当前没有制作账本。轻量制作可直接写入 draft、storyboard 和 refs；只有完整制片才先调用 start_production_task。');
  }
}

export async function executeLiveTool(call: LiveToolCall, ctx: LiveToolContext): Promise<LiveToolOutcome> {
  const { args, normalized } = normalizeLiveCall(call, ctx);
  assertLedgerWriteAllowed(ctx.conversationId, call.function.name, args.kind);
  const handler = LIVE_INLINE_TOOL_HANDLERS[call.function.name];
  let outcome: LiveToolOutcome;
  if (handler) {
    outcome = await handler.run(ctx, args, normalized);
  } else if (LIVE_INSPECTION_TOOL_NAMES.has(call.function.name)) {
    outcome = await inspectionFallback(ctx, args, normalized);
  } else {
    outcome = {
      content: JSON.stringify({
        ok: false,
        status: 'error',
        error: `未知或不支持的 live 工具：${call.function.name}`,
      }),
    };
  }
  if (call.function.name === 'load_skill' || call.function.name === 'read_skill_file') return outcome;
  if (['create_canvas_nodes','composite_video','view_video'].includes(call.function.name)) {
    const result = JSON.parse(outcome.content);
    if (call.function.name === 'view_video' ? videoInspectionSucceeded(result) : result.ok === true && !result.error) {
      const board = ctx.readCanvasNodes() as CanvasNodeSnapshot[];
      if (call.function.name === 'view_video' && !result.audioNodeId) {
        for (const frame of outcome.media || []) if (frame.nodeId) (ctx.taskAssetIds ??= new Set()).add(frame.nodeId);
      }
      result._taskSnapshot = toolSnapshot(ctx,result,board);
      outcome.content = JSON.stringify(result);
    }
  }
  return { ...outcome, content: sanitizeToolContent(outcome.content, call.function.name === 'get_node_details') };
}
