import {
  CANVAS_GENERATOR_TYPES,
  captureCanvasOwner,
  ownsCanvas,
  applyCanvasAgentActions,
  approvalNodeTitle,
  approvalReferenceData,
  isPlainApprovalPrompt,
  approvalParameterOptions,
  generatorImageSpec,
  editApprovalParameter as editEngineParameter,
  type ApprovalControl as EngineControl,
  type CanvasExecutionIntent,
  executeCanvasAgentNodeSkill,
  flattenCanvasAgentParameters,
  getCanvasAgentSnapshot,
  locateCanvasNode as locateCanvasNodeInternal,
  discardCanvasAgentOutputHost,
  flushCanvasAgentSave,
  canvasAgentBatchTimeoutMs,
  takeCanvasAgentOutputHost,
  withCanvasAgentNode,
  type CanvasAgentEngineAction,
} from '../../../lib/infiniteCanvas/canvasEngine.js';

import type { RunCostInput } from './mediaPricing';
import type {
  CanvasAction,
  CanvasSnapshot,
  CreateNodeAction,
  ExecuteNodeSkillAction,
} from '../types';
import { AGENT_CREATABLE_NODE_TYPES } from '../types';
import { videoCapability } from '../../../lib/videoModelCapabilities';
import { changelogFromActions, effectedFromApply } from './effectLedger';
import { citationsForApply, coerceReferenceImageModel, droppedConnectCount, settleReferenceActions } from './referencePrompt';
import { rejectUnknownCanvasParamKeys } from '../tools/skillRegistry';
import { normalizeCanvasActions, openBatchProgress } from './proposal';
import { assertNoExecutionCycle, runApprovedBatch, sortBatchExecutions } from './executionOrder';
import { approvalInputs, approvedSubset, runScopeDigest, type RunScope } from './runApproval';
import { invalidationActions } from './invalidation';
import {
  applyRebuildGuards,
  assertAgentActionContent,
  assertAgentCanExecute,
  assertCanvasVideoShotTimelines,
  downstreamChoices,
  mentionLook,
  settleAgentStaleAfterExecution,
  type ImpactChoice,
} from './operatingModel';

export { CANVAS_GENERATOR_TYPES };
export type ApprovalControl = EngineControl | (Omit<EngineControl, 'key'> & { key: 'count' });

const creatableTypes = new Set<string>(AGENT_CREATABLE_NODE_TYPES);

function assertCreatableType(type: string): void {
  if (!creatableTypes.has(type)) {
    throw new Error(`不支持创建节点类型：${type}。合法类型：${[...creatableTypes].join('、')}。请改成其中之一。`);
  }
}

function overlaps(snapshot: CanvasSnapshot, x: number, y: number): boolean {
  return snapshot.nodes.some((node) => {
    const nx = Number(node.x) || 0;
    const ny = Number(node.y) || 0;
    const w = Number(node.w) || 300;
    const h = Number(node.h) || 240;
    return x < nx + w + 48 && x + 300 > nx - 48 && y < ny + h + 48 && y + 240 > ny - 48;
  });
}

function nextSafePosition(
  snapshot: CanvasSnapshot,
  index = 0,
  explicit?: { x: number; y: number },
): { x: number; y: number } {
  if (explicit && Number.isFinite(explicit.x) && Number.isFinite(explicit.y)) return explicit;
  const selectedId = snapshot.selectedNodeIds.at(-1);
  const active = snapshot.nodes.find((node) => node.id === selectedId);
  let x = active
    ? (Number(active.x) || 0) + Math.max(350, (Number(active.w) || 270) + 80)
    : snapshot.viewportCenter.x;
  let y = active ? Number(active.y) || 0 : snapshot.viewportCenter.y;
  x += index * 350;
  let guard = 0;
  while (overlaps(snapshot, x, y) && guard < 20) {
    x += 350;
    guard += 1;
  }
  return { x, y };
}

function withResolvedPositions(actions: CanvasAction[], snapshot: CanvasSnapshot): CanvasAction[] {
  let createIndex = 0;
  return actions.map((action) => {
    if (action.type !== 'create_node') return action;
    assertCreatableType(action.nodeType);
    assertAgentActionContent(action, snapshot);
    const position = nextSafePosition(snapshot, createIndex, action.position);
    createIndex += 1;
    snapshot.nodes.push({
      id: action.tempId || `proposal-${createIndex}`,
      type: action.nodeType,
      x: position.x,
      y: position.y,
      ...(action.initialParams || {}),
    });
    return { ...action, position };
  });
}

export function getCanvasSnapshot(): CanvasSnapshot {
  return getCanvasAgentSnapshot() as CanvasSnapshot;
}

/** Agent 卡片定位到画布节点；不存在时由引擎静默返回 false。 */
export function locateCanvasNode(nodeId: string, avoidAgent = false): boolean {
  return locateCanvasNodeInternal(String(nodeId || ''), avoidAgent);
}

/** 卡片上给用户看的节点名。id 对用户没意义，只在节点找不到时兜底。 */
export function nodeLabelsFor(ids: readonly string[]): Record<string, string> {
  const wanted = new Set(ids.filter(Boolean));
  if (!wanted.size) return {};
  const labels: Record<string, string> = {};
  for (const node of getCanvasSnapshot().nodes) {
    if (!wanted.has(node.id)) continue;
    const title = String(node.title || node.name || '').trim();
    const prompt = String(node.prompt || node.text || '').trim();
    labels[node.id] = title || (prompt ? prompt.slice(0, 14) : '') || String(node.type || node.id);
  }
  return labels;
}

export type ApprovalReference = Readonly<{
  nodeId: string;
  index: number;
  kind: 'image' | 'video' | 'audio';
  label: string;
  title: string;
  thumbUrl: string;
}>;
type ApprovalPromptPart = { text: string } | (ApprovalReference & { broken: boolean });

export type ApprovalNodePreview = Readonly<{
  title: string;
  costInput?: RunCostInput;
  copies?: number;
  groupSize?: number;
  type: string;
  prompt: string;
  rawPrompt?: string;
  references: ApprovalReference[];
  promptParts: ApprovalPromptPart[];
  editablePrompt?: boolean;
  model: string;
  aspectRatio: string;
  resolution: string;
  duration?: string;
  generateAudio?: boolean;
  controls?: ApprovalControl[];
  readOnly?: boolean;
}>;

type PreviewNode = CanvasSnapshot['nodes'][number];
const mediaLabels = { image: '图片', video: '视频', audio: '音频' };

const copyOptions = Array.from({ length: 8 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} 份` }));
function canEditCopies(node: Record<string, unknown>) {
  return node.type === 'generator' || (node.type === 'video' && node.model !== 'ffmpeg' && !node.noGenConsole);
}
function approvalReadOnly(node: Record<string, unknown>) {
  return Boolean(node.locked || node.disabled || node.running || ['running', 'queued'].includes(String(node.runStatus))
    || (Array.isArray(node._pending) && node._pending.length));
}

// 份数是画布的 count，沿用撤销、自动保存和审批指纹，不在卡片中另存一份执行参数。
export function editApprovalParameter(nodeId: string, key: ApprovalControl['key'], value: string): Record<string, unknown> {
  if (key !== 'count') return editEngineParameter(nodeId, key, value);
  if (!copyOptions.some(option => option.value === value)) throw new Error('生成份数须为 1–8 份。');
  assertCanvasOwner(captureCanvasOwner());
  let editable = false;
  withCanvasAgentNode(nodeId, node => { editable = canEditCopies(node) && !approvalReadOnly(node); });
  if (!editable) throw new Error('当前节点不可修改生成份数。');
  const patch = { count: Number(value) };
  applyCanvasAgentActions([{ type: 'update_node_params', nodeId, patch }]);
  return patch;
}

function previewName(node: PreviewNode) {
  return [node.floatTitle, node.title, node.name].map(v => String(v || '').trim())
    .find(v => v && v !== node.id && !v.includes('{{'));
}

function approvalMedia(node: PreviewNode, text: string, byId: Map<string, PreviewNode>, parents: string[]) {
  // 引擎快照已选好生成台当前产物。组、批次的合成来源须还原成可定位的子节点。
  const children = new Map<string, string>();
  for (const id of parents) {
    const items = byId.get(id)?.items;
    if (Array.isArray(items)) for (const child of items) children.set(id + ':' + child, child);
  }
  const sources: Parameters<typeof approvalReferenceData>[1] = [];
  const seen = new Set<string>();
  for (const source of node.agentSources ?? []) {
    const imageId = children.get(source.id);
    const id = imageId || (source.type === 'generatedImage' ? source.id.replace(/:preview$/, '') : source.id);
    const parent = byId.get(id);
    if (parent?.disabled || !source.refs?.length) continue;
    const kind = String(parent?.mediaKind || (imageId ? parent?.type : source.type));
    sources.push({ id: source.id, type: source.type, imageId, refs: source.refs.map(url => ({ url, kind })) });
    seen.add(id);
  }
  const addSource = (id: string) => {
    const parent = byId.get(id);
    if (seen.has(id) || !parent || parent.disabled || id === node.id) return;
    const url = mentionLook(parent).preview;
    if (!url) return;
    seen.add(id);
    sources.push({ id, type: parent.type, refs: [{ url, kind: String(parent.mediaKind || parent.type) }] });
  };
  // 旧快照只有连线。视频引用必须实际接入；生图另支持正文直接点名的素材。
  if (!node.agentSources) parents.forEach(addSource);
  // 正文点名可以预览，但没有接入生成台的图片不能把文生图报价切换成改图价。
  const inputIds = new Set(sources.map(source => source.id));
  if (node.type === 'generator') {
    for (const match of text.matchAll(/\{\{([^{}]+)\}\}/g)) addSource(match[1].trim());
  }
  const { entries, parts } = approvalReferenceData(node, sources, text);
  const references: ApprovalReference[] = [];
  const indexed = new Map<typeof entries[number], ApprovalReference>();
  for (const entry of entries) {
    const { nodeId, kind, index } = entry;
    const parent = byId.get(nodeId);
    if (!parent || parent.disabled) continue;
    const label = mediaLabels[kind] + ' ' + index;
    const thumbUrl = String(parent.thumbUrl || parent.thumbnailUrl || (kind === 'image' ? entry.ref.url : parent.coverUrl || ''));
    const title = parent.type === 'generator' || parent.type === 'video' ? approvalNodeTitle(parent) : previewName(parent);
    const ref = { nodeId, kind, index, label, title: title || label, thumbUrl };
    references.push(ref);
    indexed.set(entry, ref);
  }
  const promptParts: ApprovalPromptPart[] = parts.map(part => {
    if (!part.entry && !part.error) return { text: part.text };
    const ref = part.entry && indexed.get(part.entry);
    return ref && !part.error ? { ...ref, broken: false } : {
      broken: true, nodeId: '', kind: 'image', index: 0, thumbUrl: '', label: '引用已失效', title: '引用已失效',
    };
  });
  const prompt = promptParts.map(p => 'text' in p ? p.text : '「' + p.title + '」').join('').trim();
  const referenceImages = entries.filter(entry => entry.kind === 'image' && inputIds.has(entry.sourceId)).length;
  const referenceVideos = entries.filter(entry => entry.kind === 'video' && inputIds.has(entry.sourceId)).length;
  return { references, promptParts, prompt, referenceImages, referenceVideos };
}

/** 整批只读一次，引用名和待运行参数来自同一版画布。 */
export function approvalNodePreviews(ids: readonly string[], nodes: CanvasSnapshot['nodes'], connections: CanvasSnapshot['connections']) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const previews = new Map<string, ApprovalNodePreview>();
  const parents = new Map<string, string[]>();
  for (const { from, to } of connections) {
    if (!parents.has(to)) parents.set(to, []);
    parents.get(to)!.push(from);
  }
  for (const id of new Set(ids)) {
    const node = byId.get(id);
    if (!node) continue;
    const video = node.type === 'video';
    const cap = video ? videoCapability(node.model) : undefined;
    const media = video || node.type === 'generator';
    const rawPrompt = String(node.prompt ?? '');
    const readOnly = approvalReadOnly(node);
    const upstream = parents.get(id) || [];
    const { referenceImages, referenceVideos, ...content } = approvalMedia(node, String(node.prompt || node.text || ''), byId, upstream);
    const quantity = media ? approvalInputs(node, upstream, byId) : undefined;
    const duration = String(node.duration ?? '').trim() || '5';
    const image = node.type === 'generator' ? generatorImageSpec(node) : undefined;
    const ratio = image ? image.aspectRatio : String(node.aspectRatio || (video ? 'adaptive' : ''));
    const controls: ApprovalControl[] = approvalParameterOptions(node);
    if (quantity && canEditCopies(node)) {
      controls.push({ key: 'count', label: '生成份数', value: String(quantity.count), options: copyOptions });
    }
    // 价格只使用执行参数，不解析「原生 1080p」「1K · 1280×720」等展示文本。
    const model = String(node.model || '').trim();
    const local = node.type === 'timeline' || (video && model === 'ffmpeg');
    let costInput: RunCostInput | undefined;
    if (local) costInput = { kind: 'local' };
    else if (video && !node.noGenConsole) {
      const edit = (cap?.family === 'happywan' && node.referenceTaskType === 'edit')
        || (cap?.family === 'seedance' && node.omniReferenceTaskType === 'edit');
      costInput = { kind: 'video', model: cap?.id || model, resolution: String(node.resolution || cap?.defaultResolution || ''),
        durationSec: edit ? undefined : Number(duration), count: quantity?.total, aspectRatio: ratio,
        referenceImages, referenceVideos };
    } else if (image && coerceReferenceImageModel(model, upstream.some(key => byId.get(key)?.type === 'image')) === model) {
      costInput = { kind: 'image', model, resolution: image.resolution, aspectRatio: ratio, count: quantity?.total,
        referenceImages, channel: referenceImages || quantity?.groupSize || (model === 'nano-banana-3' && referenceVideos)
          ? 'edit' : 'text-to-image' };
    }
    previews.set(id, {
      title: media ? approvalNodeTitle(node) : previewName(node) || content.prompt.slice(0, 14) || '生成节点',
      rawPrompt,
      copies: quantity?.total,
      groupSize: quantity?.groupSize,
      editablePrompt: media && !readOnly && isPlainApprovalPrompt(rawPrompt),
      type: node.type,
      controls,
      costInput,
      readOnly,
      ...content,
      model: cap?.label || String(node.model || ''),
      aspectRatio: ratio === 'adaptive' ? '自适应' : ratio,
      resolution: image ? [image.resolution === 'custom' ? '' : image.resolution.toUpperCase(),
        image.ratio === 'source' ? '' : image.size.replace('x','×')].filter(Boolean).join(' · ')
        : String(node.resolution || cap?.defaultResolution || '').replace(/^native/i, '原生 '),
      duration: video ? (duration === '-1' || duration === 'auto' ? '智能时长' : `${duration} 秒`) : undefined,
      generateAudio: video && cap?.audio !== false
        ? (typeof node.generateAudio === 'boolean' ? node.generateAudio : cap?.audio) : undefined,
    });
  }
  return previews;
}

export function createNode(
  type: string,
  initialParams: Record<string, any>,
  position?: { x: number; y: number },
): string {
  assertCreatableType(type);
  const snapshot = getCanvasSnapshot();
  const action: CreateNodeAction = {
    type: 'create_node',
    nodeType: type,
    initialParams,
    position: nextSafePosition(snapshot, 0, position),
  };
  assertAgentActionContent(action, snapshot);
  const result = applyCanvasAgentActions([action]);
  const id = result.createdNodeIds[0];
  if (!id) throw new Error(`节点创建失败：type=${type}，initialParams 键=${Object.keys(initialParams || {}).join('、') || '（空）'}。检查必填参数和节点类型后重试。`);
  return id;
}

export function connectNodes(sourceNodeId: string, targetNodeId: string): void {
  applyCanvasAgentActions([{ type: 'connect_nodes', sourceNodeId, targetNodeId }]);
}

export function updateNodeParams(nodeId: string, patch: Record<string, any>): void {
  const snapshot = getCanvasSnapshot();
  const action = { type: 'update_node_params' as const, nodeId, patch };
  applyCanvasAgentActions([action, ...invalidationActions(snapshot, [action])]);
}

// 沿用点批准时的原卡。提案写库、图片尺寸解析和视频时长核验都会让出执行权。
export function submissionGuard(scope: RunScope, selected: string[], canvasId: string, active: () => boolean) {
  let expired = false;
  return {
    get expired() { return expired; },
    verify(nodeId: string, copies?: number, live = getCanvasSnapshot()) {
      const byId = new Map(live.nodes.map(node => [node.id, node]));
      const node = byId.get(nodeId);
      const parents = live.connections.filter(edge => edge.to === nodeId).map(edge => edge.from);
      if (!expired && active() && live.canvasId === canvasId && node && !node.locked && !node.disabled
        && approvedSubset(scope, live, scope.nodeIds, selected).includes(nodeId)
        && (copies === undefined || copies === approvalInputs(node, parents, byId).total)) return;
      expired = true;
      throw Object.assign(new Error('审批范围或生成份数已变化，请重新确认后再运行。'), { code: 'APPROVAL_EXPIRED' });
    },
  };
}

function assertCanvasOwner(owner: ReturnType<typeof captureCanvasOwner>) {
  if (!ownsCanvas(owner)) throw Object.assign(new Error('画布已切换，已提交的任务由原画布接管。'), { code: 'CANVAS_CHANGED' });
}

async function executeAndSettle(nodeId: string, onSubmitted?: () => void, verify?: (copies: number) => void, intentId?: CanvasExecutionIntent): Promise<any> {
  const owner = captureCanvasOwner();
  try {
    const result = await executeCanvasAgentNodeSkill(nodeId, onSubmitted, verify, intentId);
    assertCanvasOwner(owner);
    // 这是 D3 那一类的兜底：runner 不抛错、
    // 但节点上留下了失败标记时，外层不能当成成功。
    // 它覆盖修图那种「等待盖得住、失败被消化」的路径，
    // 也覆盖将来任何新增 runner 忘了接上
    // rejectCanvasAgentPrecondition 的情况。
    // 清掉 runStatus 是为了保持 created——
    // 一次临时故障不该造成永久不可重跑。
    // executeAndSettle 只有 Agent 路径进，
    // 人类路径走 runCanvasGenerate 那条链，
    // 所以这里的清理不会影响人类的失败条。
    // 如果将来人类路径也接进来，这个兜底要加 cascade 判断。
    withCanvasAgentNode(nodeId, (node) => {
      const message = String(node.runError || '').trim()
        || (node.runStatus === 'failed' ? '生成失败' : '');
      if (!message) return;
      delete node.runStatus;
      delete node.runError;
      throw new Error(message);
    });
    withCanvasAgentNode(nodeId, (node) => settleAgentStaleAfterExecution(node, true));
    const hostId = takeCanvasAgentOutputHost(nodeId);
    if (hostId && hostId !== nodeId) {
      withCanvasAgentNode(hostId, (node) => settleAgentStaleAfterExecution(node, true));
    }
    flushCanvasAgentSave();
    return result;
  } catch (err) {
    assertCanvasOwner(owner);
    if (['APPROVAL_EXPIRED', 'CANVAS_CHANGED', 'TASK_PENDING'].includes((err as { code?: string })?.code || '')) throw err;
    const message = err instanceof Error ? err.message : String(err || '');
    withCanvasAgentNode(nodeId, (node) => settleAgentStaleAfterExecution(node, false, message));
    discardCanvasAgentOutputHost(nodeId);
    flushCanvasAgentSave();
    throw err;
  }
}

function rejectActionContent(action: CanvasAction, snapshot: CanvasSnapshot, nodeId?: string): void {
  try {
    assertAgentActionContent(action, snapshot, CANVAS_GENERATOR_TYPES);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err || '');
    if (nodeId) {
      withCanvasAgentNode(nodeId, (node) => settleAgentStaleAfterExecution(node, false, message));
      flushCanvasAgentSave();
    }
    throw err;
  }
}

export async function executeNodeSkill(nodeId: string): Promise<any> {
  const snapshot = getCanvasSnapshot();
  assertAgentCanExecute(snapshot, nodeId);
  rejectActionContent({ type: 'execute_node_skill', nodeId }, snapshot, nodeId);
  return executeAndSettle(nodeId);
}

// 翻译发生在任何节点被创建之前，所以失败走 failed
// （画布无变化），不可能是 exec_failed。
// 「请修正后重新提交」对这类失败是真话：
// 确实什么都没应用。
// 本步产生的边不计入 actionsForTool 的 40 条上限
// （那是工具调用层的收口，这里是结构层），
// 上限由本批 create_node 的 20 个封顶间接约束。
export function translateReferenceTokens(
  actions: CanvasAction[],
  snapshot: CanvasSnapshot,
  userMessage?: string,
  conversationId?: string,
  sessionCitedNodes?: readonly string[],
): CanvasAction[] {
  return settleReferenceActions(
    actions,
    snapshot.nodes,
    CANVAS_GENERATOR_TYPES,
    citationsForApply(userMessage, sessionCitedNodes),
    snapshot.connections,
    conversationId,
  );
}

function asParamRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function flattenModelParamKeys(actions: CanvasAction[]): CanvasAction[] {
  return actions.map((action) => {
    if (action.type === 'create_node') {
      const initialParams = asParamRecord(flattenCanvasAgentParameters(action.initialParams));
      return initialParams ? { ...action, initialParams } : action;
    }
    if (action.type === 'update_node_params') {
      const patch = asParamRecord(flattenCanvasAgentParameters(action.patch));
      return patch ? { ...action, patch } : action;
    }
    return action;
  });
}

export type BatchStepEvent = {
  nodeId: string;
  status: 'done' | 'failed' | 'skipped';
  message?: string;
};

export async function batchApplyChanges(
  actions: CanvasAction[],
  onProgress?: (done: number, total: number) => void,
  userMessage?: string,
  conversationId?: string,
  sessionCitedNodes?: readonly string[],
  onStep?: (step: BatchStepEvent) => void,
  onBatchSubmitted?: (nodeIds: string[]) => void,
  approval?: ReturnType<typeof submissionGuard>,
  intentId?: CanvasExecutionIntent,
): Promise<{
  choices: ImpactChoice[];
  skippedCount: number;
  awaitingTask?: boolean;
  failedExecution?: { nodeId: string; message: string; reason?: string };
  droppedConnects: number;
  idMap: Record<string, string>;
  effected: ReturnType<typeof effectedFromApply>;
  changelog: string;
}> {
  const owner = captureCanvasOwner();
  const snapshot = getCanvasSnapshot();
  const normalized = normalizeCanvasActions(actions);
  // 只检查模型交来的动作。先揭掉 parameters / initialParams，再整批拒绝未知键。
  // 标脏和废弃补丁在后面的 applyRebuildGuards、invalidationActions 里才出现。
  const readable = flattenModelParamKeys(normalized);
  rejectUnknownCanvasParamKeys(readable);
  const choices = downstreamChoices(snapshot, readable);
  const prepared = applyRebuildGuards(readable, snapshot);
  const translated = translateReferenceTokens(
    prepared,
    snapshot,
    userMessage,
    conversationId,
    sessionCitedNodes,
  );
  const droppedConnects = droppedConnectCount(prepared, translated);
  const guarded = withResolvedPositions(translated, snapshot);
  if (!guarded.length) throw new Error('建议中没有可执行的画布操作');
  const structural = guarded.filter(
    (action): action is Exclude<CanvasAction, ExecuteNodeSkillAction> =>
      action.type !== 'execute_node_skill',
  );
  structural.push(...invalidationActions(snapshot, structural));
  const executions = guarded.filter(
    (action): action is ExecuteNodeSkillAction => action.type === 'execute_node_skill',
  );
  assertNoExecutionCycle(executions, snapshot, guarded);
  const result = structural.length
    ? applyCanvasAgentActions(
      structural as CanvasAgentEngineAction[],
      conversationId ? { conversationId } : undefined,
    )
    : { idMap: {} as Record<string, string> };
  const resolveExecutionId = (nodeId: string) => result.idMap[nodeId] || nodeId;
  const ordered = sortBatchExecutions(executions, snapshot, guarded, resolveExecutionId);
  // 明确批准的卡片已校验范围，不能在第 12 个节点后静默截断。其他入口保留原预算。
  const runnable = onBatchSubmitted ? ordered : ordered.slice(0, 12);
  const overflow = ordered.slice(runnable.length);
  const budgetById = new Map(runnable.length
    ? getCanvasSnapshot().nodes.map((node) => [node.id, node] as const)
    : []);
  const budgetNodes = runnable.map((action) => {
    const nodeId = resolveExecutionId(action.nodeId);
    return budgetById.get(nodeId) || { id: nodeId, type: action.nodeId };
  });
  const deadline = Date.now() + canvasAgentBatchTimeoutMs(budgetNodes);
  let skippedCount = 0;
  let failedExecution: { nodeId: string; message: string; reason?: string } | undefined;
  let awaitingTask = false;
  const skipExecution = (nodeId: string, message: string) => {
    skippedCount += 1;
    withCanvasAgentNode(nodeId, (node) => settleAgentStaleAfterExecution(node, false, message));
    flushCanvasAgentSave();
    onStep?.({ nodeId, status: 'skipped', message });
  };
  // 进度写在提案卡片上。apply 已经在改这份 React state，卡片看得见，保存态也不会来抢。
  // 不要走 setStatus：它写的是 display:none 的节点，而唯一可见的 #saveState 被保存指示器占用。
  const markProgress = openBatchProgress(ordered.length, onProgress);
  // 兼容历史静态断言的可检索签名：for (const action of runnable)
  // 旧串行实现已被下面的 allSettled 并发池取代，单个失败不再连坐跳过。
  const runOne = async (nodeId: string, submitted?: () => void) => {
      assertCanvasOwner(owner);
      markProgress();
      // if (failedExecution) 旧串行连坐分支已移除；这里仅保留静态断言签名。
      if (Date.now() >= deadline) {
        skipExecution(nodeId, `本批执行已达到总超时，节点 ${nodeId} 未执行。不要重建该节点，稍后检查其产出。`);
        return false;
      }
      try {
        const current = getCanvasSnapshot();
        approval?.verify(nodeId, undefined, current);
        assertAgentCanExecute(current, nodeId);
        rejectActionContent({ type: 'execute_node_skill', nodeId }, current, nodeId);
        // 自动模式和用户点续跑没有原卡，至少固定本次校验到实际发单之间的范围。
        const guard = approval ?? submissionGuard({
          nodeIds: [nodeId], digest: runScopeDigest(current.nodes, [nodeId], current.connections),
        }, [nodeId], current.canvasId, () => true);
        await executeAndSettle(nodeId, submitted, copies => guard.verify(nodeId, copies), intentId);
        assertCanvasOwner(owner);
        // 成功出图/出片后清掉旧失败标记，避免延迟产物仍被判废。
        withCanvasAgentNode(nodeId, (node) => {
          delete (node as Record<string, unknown>).agentLastError;
          delete (node as Record<string, unknown>).agentStale;
          delete (node as Record<string, unknown>).agentStaleReason;
        });
        flushCanvasAgentSave();
        onStep?.({ nodeId, status: 'done' });
        return true;
      } catch (err) {
        assertCanvasOwner(owner);
        if ((err as { code?: string })?.code === 'CANVAS_CHANGED') throw err;
        if ((err as { code?: string })?.code === 'TASK_PENDING') {
          awaitingTask = true;
          return false;
        }
        const message = err instanceof Error ? err.message : String(err || '');
        const rawReason = err && typeof err === 'object' && 'reason' in err ? err.reason : undefined;
        const reason = typeof rawReason === 'string' ? rawReason : undefined;
        failedExecution ||= { nodeId, message, reason };
        onStep?.({ nodeId, status: 'failed', message });
        return false;
      }
  };
  if (onBatchSubmitted) {
    await runApprovedBatch(runnable.map((action) => resolveExecutionId(action.nodeId)), runOne, onBatchSubmitted);
  } else {
  // 同批互不依赖节点最多 5 路并发；单个失败不连坐跳过其他节点。
    const runQueue = [...runnable];
    const worker = async () => {
      while (runQueue.length) {
        const action = runQueue.shift();
        if (action) await runOne(resolveExecutionId(action.nodeId));
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, runQueue.length) }, () => worker()));
  }
  assertCanvasOwner(owner);
  for (const action of overflow) {
    markProgress();
    const nodeId = resolveExecutionId(action.nodeId);
    skipExecution(nodeId, `本批最多连续执行 12 个节点，节点 ${nodeId} 未执行。不要重建该节点。`);
  }
  const landed = getCanvasSnapshot();
  const effected = effectedFromApply(guarded, result.idMap, landed.nodes);
  const changelog = changelogFromActions(guarded, result.idMap);
  return failedExecution
    ? { choices, skippedCount, failedExecution, droppedConnects, idMap: result.idMap, effected, changelog }
    : { choices, skippedCount, awaitingTask, droppedConnects, idMap: result.idMap, effected, changelog };
}

export const canvasFacade = {
  getSnapshot: getCanvasSnapshot,
  createNode,
  connectNodes,
  updateNodeParams,
  executeNodeSkill,
  batchApplyChanges,
};
