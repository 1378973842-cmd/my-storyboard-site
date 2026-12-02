import type Database from 'better-sqlite3';
import { getAssetLibrary, addAssetItem, addAssetItemFromBuffer } from '../../../services/assetLibraryStore.js';
import type { CanvasPatchOp } from '../../../services/infiniteCanvasStore.js';
import { readCustomSkillText } from '../../../services/infiniteCanvasRoutes.js';
import { extractVideoFrame, compositeVideos } from '../../../services/ffmpegMediaTools.js';
import { isHailuoH3Model } from '../../../services/runningHubHailuoVideo.js';
import { isSparkVideo20Model } from '../../../services/runningHubSparkVideo.js';
import { groundedSearch } from '../core/groundedSearch.js';
import { markReplacedNodeDeprecated } from '../core/canvasLayout.js';
import { validateLibraryAssetId, validateLibraryAssetSource } from '../core/assetImport.js';
import type { CanvasNodeLike } from '../core/declaredNodes.js';
import type { AgentPlaybook } from '../tools/skillRegistry.js';
import type { LiveToolCall, LiveToolOutcome } from './liveReactEngine.js';
import { executeInspectionTool, validateSaveAssetNode } from './mediaInspector.js';
import { upsertAgentMemory, deleteAgentMemory } from './agentMemoryStore.js';
import { listAgentJobs } from './agentJobStore.js';
import {
  completeTaskStep,
  ensureTask,
  readTaskArtifactSlice,
  setTaskNextAction,
  setTaskPreparing,
  writeTaskArtifact,
  type TaskArtifactKind,
  type TaskStep,
} from './taskLedger.js';

export type LiveToolContext = {
  userId: string;
  canvasId: string;
  conversationId: string;
  requestedPlaybookId: string;
  effectivePlaybookId: string;
  runtimePlaybooks: AgentPlaybook[];
  readPlaybookText?: (playbookId: string) => string;
  readSkillFile?: (playbookId: string, file: string) => string;
  turnIdMap: Record<string, string>;
  visionInputs: string[];
  liveCreatedNodeIds: string[];
  visionRoot: string;
  taskSummary: string;
  memoryItems: Array<{ kind: string; key: string; value: string; scope?: 'project' | 'user'; updated_at?: number }>;
  gateFacts: Record<string, unknown>;
  db?: InstanceType<typeof Database>;
  readCanvasNodes: () => CanvasNodeLike[];
  readCanvasDoc: () => { nodes: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>> };
  patchCanvas: (ops: CanvasPatchOp[]) => {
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

function objectArgs(args: Record<string, unknown>, key: string): Array<Record<string, unknown>> {
  const value = args[key];
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

function readCanvasDoc(ctx: LiveToolContext) {
  return ctx.readCanvasDoc();
}

async function saveAssetHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const assetType = String(args.assetType || 'other');
  if (!['character', 'scene', 'prop', 'style', 'audio', 'other'].includes(assetType)) {
    throw new Error(`save_asset 的 assetType 不合法：${assetType}`);
  }
  const rawNodeId = String(args.nodeId || args.node_key || '').trim();
  const nodeId = ctx.turnIdMap[rawNodeId] || rawNodeId;
  const node = ctx.readCanvasNodes().find((item) => String(item.id || '') === nodeId) as Record<string, unknown> | undefined;
  const url = validateSaveAssetNode(node);
  const library = getAssetLibrary({ userId: ctx.userId });
  const categoryId = String(library.categories[0]?.id || '');
  if (!categoryId) throw new Error('素材库还没有可用分类，请先在素材库中新建分类。');
  const name = String(args.name || node?.title || node?.name || '画布素材').trim();
  let item: { id: string; name: string; url: string };
  if (/^\/uploads\//i.test(url)) {
    item = (await addAssetItem({ category_id: categoryId, url, name }, { userId: ctx.userId })).item;
  } else {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`save_asset 读取媒体失败：HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    item = (await addAssetItemFromBuffer({
      category_id: categoryId,
      buffer,
      filename: `${name || 'asset'}.${String(response.headers.get('content-type') || '').includes('png') ? 'png' : 'jpg'}`,
      mime: response.headers.get('content-type') || 'image/jpeg',
    }, { userId: ctx.userId })).item;
  }
  return { content: JSON.stringify({ ok: true, assetId: item.id, name: item.name, assetType, url: item.url }) };
}

async function loadSkillHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const skill = ctx.runtimePlaybooks.find((item) => item.id === String(args.name || ''));
  const customText = skill?.id.startsWith('custom-') ? readCustomSkillText(process.cwd(), skill.id) : '';
  const content = skill
    ? JSON.stringify({ status: 'ok', skill: skill.id, content: customText || (ctx.readPlaybookText ? ctx.readPlaybookText(skill.id) : '') })
    : JSON.stringify({ status: 'error', error: `未知 skill：${String(args.name || '')}` });
  return { content };
}

async function readTaskArtifactHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  return {
    content: JSON.stringify({
      status: 'ok',
      ...readTaskArtifactSlice(ctx.conversationId, String(args.kind || ''), args.offset, args.limit ?? args.length),
    }),
  };
}

async function startProductionTaskHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  ensureTask(ctx.conversationId, {
    title: String(args.title || ''),
    goal: String(args.goal || ''),
    skill: String(args.skill || ctx.effectivePlaybookId || ''),
    preparing: false,
  });
  setTaskPreparing(ctx.conversationId, false);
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
    return { content: JSON.stringify({ ok: false, action, scope, error: 'save 需要 value' }) };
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

async function writeTaskArtifactHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const kind = ctx.normalizeArtifactKind(args.kind) as TaskArtifactKind;
  if (!['draft', 'index', 'anchors', 'storyboard'].includes(kind)) throw new Error('未知的产物类型');
  const written = writeTaskArtifact(ctx.conversationId, kind, String(args.content || ''), args.mode === 'append' || Boolean(args.append));
  ctx.notifyArtifactsUpdated();
  return { content: JSON.stringify({ ok: true, kind, path: `${kind}.md`, chars: written.chars }) };
}

async function completeTaskStepHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const step = ctx.normalizeTaskStep(args.step) as TaskStep;
  const warning = step === 'anchors' ? ctx.assertAnchorNodesOnCanvas() : '';
  const state = completeTaskStep(ctx.conversationId, step);
  return { content: JSON.stringify({ ok: true, step, current: state.current, ...(warning ? { warning } : {}) }) };
}

async function confirmCharacterAnchorHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const anchorNodeId = ctx.turnIdMap[String(args.nodeId || '')] || String(args.nodeId || '');
  const anchor = `${String(args.kind || 'reference')}:${anchorNodeId}`;
  const role = String(args.role || 'protagonist');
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
  return { content: JSON.stringify({ ok: true, role, anchor, reviewed: review }) };
}

async function importLibraryAssetNodeHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const assetId = validateLibraryAssetId(args.assetId);
  const library = getAssetLibrary({ userId: ctx.userId });
  const asset = library.categories.flatMap((category) => category.items).find((item) => item.id === assetId);
  if (!asset) throw new Error(`素材库不存在 assetId：${assetId}。`);
  const assetUrl = validateLibraryAssetSource(assetId, asset.url).url;
  const { nodes, connections } = readCanvasDoc(ctx);
  const node: Record<string, unknown> = {
    id: `img_${Date.now()}`,
    type: 'image',
    title: String(args.title || asset.name || '素材库参考图'),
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

const CANONICAL_VIDEO_MODELS = new Set(['hailuo-h3', 'seedance-2.0']);

function canonicalVideoModel(requested: string): string {
  if (isSparkVideo20Model(requested)) return 'seedance-2.0';
  if (isHailuoH3Model(requested)) return 'hailuo-h3';
  return '';
}

function normalizeCreatedNodeModel(type: string, rawModel: unknown): { model: string; warning: string } {
  const requested = String(rawModel || '').trim();
  if (type === 'video') {
    if (!requested) return { model: 'hailuo-h3', warning: '未指定视频 model，实际落盘 hailuo-h3' };
    const canonical = canonicalVideoModel(requested);
    if (!canonical || !CANONICAL_VIDEO_MODELS.has(canonical)) {
      return { model: 'hailuo-h3', warning: `视频 model "${requested}" 平台不支持，实际落盘 hailuo-h3` };
    }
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

async function createCanvasNodesHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const idMap: Record<string, string> = {};
  const created: Array<Record<string, unknown>> = [];
  const updated: Array<Record<string, unknown>> = [];
  const modelWarnings = new Map<string, string>();
  for (const raw of objectArgs(args, 'nodes')) {
    const params = (raw.initialParams || {}) as Record<string, unknown>;
    if (String(params.prompt || '').includes('__FROM_VIDEO_PROMPT_TAG__')) throw new Error('占位符未解析，拒绝落盘');
    const type = String(raw.nodeType || 'image');
    const id = `${type === 'video' ? 'vid' : type === 'generator' ? 'gen' : 'img'}_${Math.random().toString(16).slice(2, 15)}_${Date.now()}`;
    const node: Record<string, unknown> = { ...params, id, type, title: String(params.title || params.name || '生成节点'), w: Number(params.w) || 260 };
    const normalizedModel = normalizeCreatedNodeModel(type, params.model);
    node.model = normalizedModel.model;
    if (normalizedModel.warning) modelWarnings.set(id, normalizedModel.warning);
    const pos = ctx.resolveCleanNodePosition(node, nodes, connections);
    node.x = pos.x;
    node.y = pos.y;
    if (raw.tempId) {
      idMap[String(raw.tempId)] = id;
      ctx.turnIdMap[String(raw.tempId)] = id;
    }
    created.push(node);
    nodes.push(node);
    const replacedId = String(params.replacesNodeId || '').split(':').pop() || '';
    if (replacedId) {
      const deprecated = markReplacedNodeDeprecated(nodes, replacedId, id);
      if (deprecated) updated.push(deprecated);
    }
    if (type === 'generator' || type === 'video') ctx.liveCreatedNodeIds.push(id);
  }
  const ops: CanvasPatchOp[] = created.map((node) => ({ op: 'upsert_node', node }));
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
  const patched = ctx.patchCanvas(ops);
  ctx.notifyCanvasMutation([...created, ...updated], patched.connections, patched.updated_at);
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
    duration: node.duration ?? null,
    ...(modelWarnings.has(String(node.id || '')) ? { warning: modelWarnings.get(String(node.id || '')) } : {}),
  }));
  const warnings = createdNodeDetails.flatMap((node) => node.warning ? [{ id: node.id, warning: node.warning }] : []);
  return { content: JSON.stringify({ ok: true, idMap, createdNodes: createdNodeDetails, warnings, updatedNodeIds: updated.map((node) => node.id) }) };
}

async function connectWorkflowEdgesHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const ids = new Set(nodes.map((node) => String(node.id || '')));
  const newEdges: Array<Record<string, unknown>> = [];
  for (const raw of objectArgs(args, 'edges')) {
    const from = ctx.turnIdMap[String(raw.sourceNodeId || '')] || String(raw.sourceNodeId || '');
    const to = ctx.turnIdMap[String(raw.targetNodeId || '')] || String(raw.targetNodeId || '');
    if (!ids.has(from) || !ids.has(to)) throw new Error(`连线节点不存在：${from} → ${to}`);
    if (!connections.some((edge) => edge.from === from && edge.to === to)) {
      const edge = { id: `c_${Date.now()}`, from, to };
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

async function updateNodeParamsHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const updated: Array<Record<string, unknown>> = [];
  const ops: CanvasPatchOp[] = [];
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
  for (const raw of objectArgs(args, 'updates')) {
    const target = nodes.find((node) => String(node.id || '') === (ctx.turnIdMap[String(raw.nodeId || '')] || String(raw.nodeId || '')));
    if (!target) throw new Error(`节点不存在：${String(raw.nodeId || '')}`);
    const targetId = String(target.id || '');
    const runStatus = String(target.runStatus || '').toLowerCase();
    if (['pending', 'running', 'queued'].includes(runStatus) || executingNodeIds.has(targetId)) {
      return {
        content: JSON.stringify({
          ok: false,
          status: 'error',
          error: `该节点正在生成中（状态：${['pending', 'running', 'queued'].includes(runStatus) ? runStatus : 'executing'}），禁止在中途修改配置；请等待生成完成，或先推进其他分支。`,
        }),
      };
    }
    const patch = { ...((raw.patch && typeof raw.patch === 'object' ? raw.patch : {}) as Record<string, unknown>) };
    if (String(patch.prompt || '').includes('__FROM_VIDEO_PROMPT_TAG__')) throw new Error('占位符未解析，拒绝落盘');
    for (const immutable of ['url', 'imageUrl', 'videoUrl', 'mediaUrl', 'resultUrl', 'generatedOutputs', 'history']) {
      if (patch[immutable] !== undefined) throw new Error(`不可变媒体引用 ${immutable} 禁止通过 update_node_config 修改`);
    }
    delete patch.id;
    delete patch.type;
    Object.assign(target, patch);
    updated.push(target);
    ops.push({ op: 'patch_node', nodeId: String(target.id || ''), patch });
  }
  if (ops.length) {
    const patched = ctx.patchCanvas(ops);
    ctx.notifyCanvasMutation(updated, patched.connections, patched.updated_at);
  }
  return { content: JSON.stringify({ ok: true, idMap: {}, createdNodes: [], updatedNodeIds: updated.map((node) => node.id) }) };
}

async function extractVideoFramesHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const frame = await extractVideoFrame({
    ['project' + 'Root']: process.cwd(),
    sourceVideoPath: String(args.sourceVideoPath || ''),
    frames: args.frames === 'first' || args.frames === 'index' ? args.frames : 'last',
    frameIndex: Number(args.frameIndex) || 0,
  } as Parameters<typeof extractVideoFrame>[0]);
  const media = { imageUrl: frame.imageUrl, url: frame.imageUrl, width: frame.width, height: frame.height };
  const node: Record<string, unknown> = {
    id: `img_${Date.now()}`,
    type: 'image',
    title: `尾帧参考 · ${String(args.sourceVideoPath || '').split('/').pop() || 'video'}`,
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

async function compositeVideoHandler(ctx: LiveToolContext, args: Record<string, unknown>): Promise<LiveToolOutcome> {
  const { nodes, connections } = readCanvasDoc(ctx);
  const rawVideos = objectArgs(args, 'videoList');
  if (!rawVideos.length) throw new Error('composite_video 需要 videoList');
  const composite = await compositeVideos({
    ['project' + 'Root']: process.cwd(),
    videoList: rawVideos.map((item) => ({
      sourceVideoPath: String(item.sourceVideoPath || ''),
      startPosition: Number(item.startPosition) || 0,
      endPosition: item.endPosition === undefined ? undefined : Number(item.endPosition),
      volume: item.volume === undefined ? 1 : Number(item.volume),
    })),
    audioList: objectArgs(args, 'audioList').map((item) => ({
      sourceAudioPath: String(item.sourceAudioPath || ''),
      startTime: Number(item.startTime) || 0,
      endTime: item.endTime === undefined ? undefined : Number(item.endTime),
      volume: item.volume === undefined ? 1 : Number(item.volume),
    })),
  } as unknown as Parameters<typeof compositeVideos>[0]);
  const media = {
    url: composite.videoUrl,
    videoUrl: composite.videoUrl,
    previewRoundUrls: [composite.videoUrl],
    duration: composite.durationSec,
    width: composite.width,
    height: composite.height,
  };
  const node: Record<string, unknown> = {
    id: `vid_${Date.now()}`,
    type: 'video',
    title: '成片拼接 · FFmpeg',
    runStatus: 'done',
    model: 'ffmpeg',
    ...media,
  };
  const pos = ctx.resolveCleanNodePosition(node, nodes, connections);
  node.x = pos.x;
  node.y = pos.y;
  const patched = ctx.patchCanvas([{ op: 'upsert_node', node }]);
  ctx.notifyCanvasMutation([node], patched.connections, patched.updated_at);
  return { content: JSON.stringify({ ok: true, nodeId: node.id, type: 'video', ...media }) };
}

async function inspectionFallback(ctx: LiveToolContext, args: Record<string, unknown>, call: LiveToolCall): Promise<LiveToolOutcome> {
  const beforeVision = ctx.visionInputs.length;
  const content = await executeInspectionTool(
    call as unknown as { function: { name: string; arguments: string } },
    ctx.readCanvasNodes() as unknown as Array<Record<string, unknown>>,
    ctx.visionInputs,
    ctx.visionRoot,
    ctx.memoryItems,
    { root: process.cwd(), taskSummary: ctx.taskSummary },
  );
  return {
    content,
    visionAdded: ctx.visionInputs.length > beforeVision,
    visionStartIndex: beforeVision,
    highDetail: call.function.name === 'view_image' && String(args.detail || '') === 'high',
  };
}

export const LIVE_INLINE_TOOL_HANDLERS: Record<string, Handler> = {
  save_asset: { run: saveAssetHandler },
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
  write_task_artifact: { run: writeTaskArtifactHandler },
  complete_task_step: { run: completeTaskStepHandler },
  confirm_character_anchor: { run: confirmCharacterAnchorHandler },
  import_library_asset_node: { run: importLibraryAssetNodeHandler },
  create_canvas_nodes: { run: createCanvasNodesHandler },
  connect_workflow_edges: { run: connectWorkflowEdgesHandler },
  update_node_params: { run: updateNodeParamsHandler },
  extract_video_frames: { run: extractVideoFramesHandler },
  composite_video: { run: compositeVideoHandler },
};

export const LIVE_INLINE_HANDLER_NAMES = Object.freeze(Object.keys(LIVE_INLINE_TOOL_HANDLERS));

const TOOL_TEXT_LIMIT = 24_000;
const TOOL_TRUNCATED = '...[truncated]';
const INLINE_IMAGE_RE = /data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=\s]+/gi;

function sanitizeToolContent(content: string): string {
  let text = String(content || '').replace(INLINE_IMAGE_RE, '[inline-image]');
  if (text.length > TOOL_TEXT_LIMIT) {
    text = `${text.slice(0, TOOL_TEXT_LIMIT - TOOL_TRUNCATED.length)}${TOOL_TRUNCATED}`;
  }
  return text;
}

function parseArgs(call: LiveToolCall): Record<string, unknown> {
  try {
    const parsed = JSON.parse(call.function.arguments || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function executeLiveTool(call: LiveToolCall, ctx: LiveToolContext): Promise<LiveToolOutcome> {
  const args = parseArgs(call);
  const handler = LIVE_INLINE_TOOL_HANDLERS[call.function.name];
  const outcome = handler
    ? await handler.run(ctx, args, call)
    : await inspectionFallback(ctx, args, call);
  if (call.function.name === 'load_skill' || call.function.name === 'read_skill_file') return outcome;
  return { ...outcome, content: sanitizeToolContent(outcome.content) };
}
