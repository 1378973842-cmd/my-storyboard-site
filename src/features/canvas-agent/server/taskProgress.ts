import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import type { CanvasNodeSnapshot, TaskProgress, TaskProgressStep } from '../types.js';
import { mediaOutputUrls, mediaRunState } from '../core/effectLedger.js';
import { runScopeDigest } from '../core/runApproval.js';
import { isRunApproved, normalizePlanSpec, planDisplayTitle, parseAskAnswer, parseAskAnswers, type AskCard } from '../core/askCard.js';
import { VIDEO_MODELS } from '../../../lib/videoModelCapabilities.js';
import type { TaskSpec, TaskSpecInput } from './conversationStore.js';
import { readCanvasSnapshot } from '../../../services/infiniteCanvasStore.js';
import { progressText, projectTaskProgress, readTaskState } from './taskLedger.js';
import { hasChangedRunConfig } from './liveToolExecutor.js';

const videoNames = VIDEO_MODELS.flatMap(m => [m.id, m.label, ...m.aliases]).sort((a, b) => b.length - a.length);

/** 只从已核验的计划提取缺项。优先交付规格，避免把某一镜的时长或定妆图比例当作成片要求。 */
export function confirmedPlanSpec(card: AskCard, ledgerId?: string): TaskSpecInput {
  const text = (card.context || '').replace(/[*#\x60]/g, '');
  const delivery = text.split(/交付规格|成片规格/).at(-1) || text;
  const pick = (pattern: RegExp) => delivery.match(pattern)?.[1] || text.match(pattern)?.[1];
  const model = [delivery, text].map(source => videoNames.find(name => source.toLowerCase().includes(name.toLowerCase())))
    .find(Boolean) || pick(/(?:模型|model)\s*[:：]\s*([a-z][\w.-]*)/i) || pick(/(HappyWan)/i);
  const duration = pick(/(?:总时长|成片时长|目标时长)\s*[:：]?\s*(\d+(?:\.\d+)?)/)
    || pick(/(?:^|[^\d.-])(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i);
  const ratio = pick(/(?:^|[^\d])(\d{1,2}\s*[:：]\s*\d{1,2})(?!\d)/)?.replace(/\s/g, '');
  const resolution = pick(/(\d{3,4}p|[1248]k)(?![a-z\d])/i);
  return {
    taskId: ledgerId || card.id, mode: ledgerId ? 'production' : 'light',
    ...normalizePlanSpec({ model, duration: Number(duration), ratio, resolution }),
    ...normalizePlanSpec(card.spec),
  };
}

/** 只读投影。单一交付节点的实时参数优先；不得拿定妆图或其他会话的视频覆盖成片规格。 */
export function activeTaskSpec(
  spec: TaskSpec | undefined,
  snapshot?: ProgressSnapshot,
  canvas?: { nodes: unknown[]; connections: unknown[] } | null,
): TaskSpec | undefined {
  if (!spec || snapshot?.progress.status === 'completed') return;
  if (!snapshot) return spec.mode === 'light' ? spec : undefined;
  if (snapshot.progress.taskId !== spec.taskId) return;
  const active = (snapshot.directNodes || snapshot.productionNodes || []).filter(n => !n.deprecated && !n.supersededBy && !n.disabled);
  const videos = active.filter(n => n.type === 'video' && n.model !== 'ffmpeg');
  const target = videos.length === 1 ? videos[0] : undefined;
  const current = target ? normalizePlanSpec({
    model: target.model, duration: Number(target.duration),
    ratio: target.aspectRatio || target.ratio, resolution: target.resolution || target.size,
  }) : {};
  const refs = new Set(videos.length && canvas ? [] : spec.refNodeIds);
  if (canvas && videos.length) {
    const ids = new Set(videos.map(n => n.id));
    for (const edge of canvas.connections as Array<{ from: string; to: string }>) {
      if (ids.has(edge.to)) refs.add(edge.from);
    }
    for (const node of videos) {
      for (const match of String(node.prompt || '').matchAll(/\{\{([^{}]+)\}\}/g)) refs.add(match[1].trim());
    }
  } else if (spec.duration || spec.mode === 'production' || snapshot.progress.steps.some(step => step.id === 'video')) {
    for (const n of active) if (n.type === 'generator' || n.type === 'image') refs.add(n.id);
  }
  const refNodeIds = canvas ? (canvas.nodes as CanvasNodeSnapshot[])
    .filter(n => refs.has(n.id) && ['image', 'generator'].includes(n.type) && !n.deprecated && !n.supersededBy && !n.disabled)
    .map(n => n.id) : [...refs];
  return { ...spec, ...current, refNodeIds };
}

type Plan = { id: string; context: string; title: string; updatedAt: number; spec?: AskCard['spec'] };

// 仅识别明确的交付动作，避免把“单段无需拼接”或普通成片目标当作合成任务。
function needsComposite(text: string): boolean {
  return text.split(/[，,。；;\n]/).some(part =>
    /拼接|合成(?:为|出|一条|完整|最终|一部){0,3}(?:成片|视频|短片)|合并成片|composite_video/i.test(part)
    && !/(?:无需|不必|不需|不做|不要|不用|不再|不|免|取消).{0,6}(?:拼接|合成|合并|composite_video)/i.test(part));
}

function hasProduct(node: CanvasNodeSnapshot) {
  return !node.running && !node.agentStale && !node.disabled && !hasChangedRunConfig(node)
    && !/^(running|queued|pending|submitted|processing|cancelled|canceled)$/i.test(String(node.runStatus || ''))
    && mediaRunState(node) === 'generated' && mediaOutputUrls({ ...node, history: undefined }).length > 0;
}

/** Markdown 只提供展示文案，列表勾选标记和任务提交记录都不能证明产物完成。 */
export function projectPlanProgress(plan: Plan, nodes: CanvasNodeSnapshot[], running: boolean, delivered?: MediaVersion): TaskProgress {
  const lines = plan.context.split(/\r?\n/);
  const spec = normalizePlanSpec(plan.spec);
  const heading = lines.filter(line => /^#{1,4}\s+/.test(line.trim()))
    .map(line => planDisplayTitle(progressText(line))).find(Boolean);
  const actions = lines.flatMap(line => {
    const match = line.match(/^\s*(?:[-*+]|\d+[.)、．])\s*(?:\[[ xX]\]\s*)?(.+)$/);
    const action = match && progressText(match[1]);
    return action ? [action] : [];
  });
  const active = nodes.filter(node => !node.deprecated && !node.agentDeprecated && !node.supersededBy
    && ['generator', 'video'].includes(node.type));
  const composite = spec.steps?.some(step => step.id === 'composite') || needsComposite(plan.context);
  const steps: TaskProgressStep[] = [];
  // 同类步骤缺少一一绑定时合并为一个批次，避免一张图勾完多个步骤。
  const image = /(?<![构意蓝])图|角色定妆|场景设计|参考素材/;
  const video = /视频|动画|成片|影片|短片|纯文生单段|分段生成|生成.{0,4}段/;
  // 合成说明中的“成片”不能再算一段待生成的视频。
  const content = (actions.length ? actions : [lines.filter(line => !/^\s*#/.test(line)).join('，')])
    .map(line => line.replace(/(?:无需|不用|没有|无|不含|不需要|不生成|不建|已有)参考图/g, '')
      .replace(/成片目标[：:]/g, '')
      .split(/[，,；;。]/).filter(part => !needsComposite(part) || /生成|拍摄/.test(part)).join('，'));
  // 旧计划可把分段和拼接合写一行，只补缺失的阶段，不重复计算片段数。
  if (composite && !content.some(line => video.test(line)) && /(?:多|两|[二三四五六七八九十]|\d+)段(?:视频|分镜)?(?:拼接|合成)/.test(plan.context)) {
    content.push('分段生成视频');
  }
  const hasPlan = composite || spec.steps?.length || content.some(line => image.test(line) || video.test(line));
  const hasImageStep = content.some(line => image.test(line) && !video.test(line));
  for (const [kind, pattern] of [['generator', image], ['video', video]] as const) {
    const descriptions = content.filter(line => pattern.test(line)).flatMap(line => {
      if (!image.test(line) || !video.test(line)) return [line];
      const part = line.split(/[，,；;。+＋]/).find(text => pattern.test(text))?.trim() || line;
      // 视频沿用前一步参考图时，不再要求多出一张图。
      if (kind === 'generator' && hasImageStep && /(?:用|基于|借助|挂载)参考图/.test(part)) return [];
      return [part];
    });
    const batch = active.filter(n => n.type === kind && n.model !== 'ffmpeg');
    if (!descriptions.length && !spec.steps?.some(step => step.id === kind) && !(hasPlan && batch.length)) continue;
    const label = kind === 'generator' ? '参考素材' : composite ? '分段生成' : '视频成片';
    const names = batch.map(node => progressText(String(node.title || node.name || ''))).filter(Boolean);
    const action = progressText(names.length ? '生成' + names.join('、') : descriptions.join('、')) || '生成' + label;
    steps.push({ id: kind, label, action, done: batch.length >= Math.max(1, descriptions.length) && batch.every(hasProduct) });
  }
  if (composite) {
    steps.push({ id: 'composite', label: '合成成片', action: '按剧情顺序拼接分段视频并交付成片',
      done: sameMediaVersion(latestComposite(nodes), delivered) });
  }
  if (!steps.length) {
    steps.push({ id: 'output', label: '制作', action: '生成计划所需素材', done: active.length > 0 && active.every(hasProduct) });
  }
  // 计划卡只能命名阶段，不能指定顺序、勾选状态或替代真实产物。
  for (const step of steps) {
    const copy = spec.steps?.find(item => item.id === step.id);
    if (!copy) continue;
    step.label = progressText(copy.label) || step.label;
    step.action = progressText(copy.action) || step.action;
  }
  return {
    taskId: plan.id, title: progressText(spec.title || '') || heading || progressText(plan.title) || '执行计划',
    updatedAt: plan.updatedAt, steps,
    status: steps.every(step => step.done) ? 'completed' : running ? 'running' : 'pending',
  };
}

type Thread = { id: string; canvas_id: string; title: string };
type StoredPlan = { seq: number; id: string; context: string; specJson: string | null };

/** 仅查询当前任务范围内的落板和审批记录，不读全会话工具参数或历史正文。 */
function taskMedia(db: InstanceType<typeof Database>, userId: string, thread: Thread, since: number, recordedIds?: Set<string>) {
  const rows = db.prepare(`
    SELECT json_extract(metadata_json,'$.createdMediaIds') AS created, json_extract(metadata_json,'$.asks') AS asks,
      json_extract(metadata_json,'$.proposal.idMap') AS mapping,
      json_extract(metadata_json,'$.mediaVersion') AS version, json_extract(metadata_json,'$.deliveredMediaIds[0]') AS delivered
    FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role='assistant' AND created_at>=?
    ORDER BY rowid
  `).all(userId, thread.id, since) as Array<{ created?: string; asks?: string; mapping?: string; version?: string; delivered?: string }>;
  const ids = new Set<string>();
  const deliveries = new Map<string, MediaVersion>();
  for (const row of rows) {
    const mapping = recordedIds && row.mapping ? JSON.parse(row.mapping) : {};
    // 合成可复用旧节点。以最近一次落板顺序为准，旧回执不能跨越重新合成。
    for (const id of JSON.parse(row.created || '[]')) {
      ids.delete(id);
      ids.add(id);
      deliveries.delete(id);
      recordedIds?.add(mapping[id] || id);
    }
    const cards: AskCard[] = JSON.parse(row.asks || '[]');
    for (const card of cards) {
      if (card.mode === 'approve_run_node') for (const id of card.node_keys || []) {
        ids.add(id);
        recordedIds?.add(mapping[id] || id);
      }
    }
    if (row.version && row.delivered && !cards.length && ids.has(row.delivered)) {
      const version = JSON.parse(row.version);
      if (version?.id === row.delivered) deliveries.set(row.delivered, version);
    }
  }
  if (!ids.size) return { nodes: [], updatedAt: since };
  const snapshot = readCanvasSnapshot(thread.canvas_id, false, { userId });
  const byId = new Map((snapshot.nodes as CanvasNodeSnapshot[]).map(node => [node.id, node]));
  const nodes = [...ids].map(id => byId.get(id)).filter((node): node is CanvasNodeSnapshot => !!node && !node.deprecated)
    .map(node => Number(node.lastCompletedTaskAt) < since && node.lastCompletedTaskAt
      ? { ...node, agentStale: true } : node);
  const composite = latestComposite(nodes);
  return { nodes, updatedAt: Math.max(since, snapshot.updated_at), composite,
    delivered: composite && deliveries.get(composite.id) };
}

/** 会话已由入口校验归属。历史与 SSE 共用同一只读投影，不调用恢复或建账本操作。 */
export function readConversationProgress(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean,
): TaskProgress | undefined {
  return readProgressSnapshot(db, userId, thread, running)?.progress;
}

export type SingleMedia = {
  node: CanvasNodeSnapshot; seq: number; since: number; output: string; config: string;
  ready: boolean; manual: boolean; reviewed: boolean; versionChanged: boolean;
};

type ProgressSnapshot = {
  progress: TaskProgress;
  directNodes?: CanvasNodeSnapshot[];
  productionNodes?: CanvasNodeSnapshot[];
  // 单图不是计划中的参考图，不混入联合验收或七步账本。
  singleMedia?: SingleMedia;
  composite?: MediaVersion;
};

function stamp(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

type MediaVersion = { id: string; output: string; config: string };

function mediaVersion(node: CanvasNodeSnapshot): MediaVersion {
  return {
    id: node.id,
    output: stamp([node.lastCompletedTaskId, node.lastCompletedTaskAt, mediaOutputUrls({ ...node, history: undefined })]),
    config: stamp(runScopeDigest([node], [node.id])),
  };
}

export function sameMediaVersion(a?: MediaVersion, b?: MediaVersion) {
  return !!a && !!b && a.id === b.id && a.output === b.output && a.config === b.config;
}

export function compositeVersion(node?: CanvasNodeSnapshot) {
  if (!node || node.type !== 'video' || node.model !== 'ffmpeg' || node.runStatus !== 'done'
    || node.pending || node.deprecated || node.agentDeprecated || node.supersededBy || !hasProduct(node)) return;
  return mediaVersion(node);
}

function latestComposite(nodes: CanvasNodeSnapshot[]) {
  return compositeVersion(nodes.filter(n => n.type === 'video' && n.model === 'ffmpeg').at(-1));
}

/** 只取最近一次落板/送审的范围。rowid 区分同毫秒的重提和旧交付；不从全画布猜目标。 */
function singleMediaProgress(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean, after: number, recordedIds?: Set<string>,
): ProgressSnapshot | undefined {
  const batch = db.prepare(`
    SELECT rowid AS seq, created_at, json_extract(metadata_json,'$.createdMediaIds') AS created,
      json_extract(metadata_json,'$.asks') AS asks, json_extract(metadata_json,'$.proposal.idMap') AS mapping,
      json_extract(metadata_json,'$.proposal.status') AS status, json_extract(metadata_json,'$.proposal.reason') AS reason
    FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role='assistant' AND rowid>?
      AND (json_array_length(metadata_json,'$.createdMediaIds')>0 OR EXISTS (
        SELECT 1 FROM json_each(metadata_json,'$.asks') WHERE json_extract(value,'$.mode')='approve_run_node'))
    ORDER BY rowid DESC LIMIT 1
  `).get(userId, thread.id, after) as {
    seq: number; created_at: number; created: string; asks: string; mapping: string; status: string; reason: string;
  } | undefined;
  if (!batch) return;
  const cards = (JSON.parse(batch.asks || '[]') as AskCard[]).filter(card => card.mode === 'approve_run_node');
  const idMap = JSON.parse(batch.mapping || '{}');
  const ids = new Set<string>([...JSON.parse(batch.created || '[]'), ...cards.flatMap(card => card.node_keys || [])]
    .map(id => idMap[id] || id));
  if (recordedIds) for (const id of ids) recordedIds.add(id);
  if (ids.size !== 1) return;
  const [id] = ids;
  const canvas = readCanvasSnapshot(thread.canvas_id, false, { userId });
  const node = (canvas.nodes as CanvasNodeSnapshot[]).find(n => n.id === id);
  if (!node || !['video', 'generator', 'image', 'imageRepairAgent'].includes(node.type)
    || node.deprecated || node.agentDeprecated || node.supersededBy || node.chatUpload) return;

  const reply = cards.length ? db.prepare(`
    SELECT a.value AS answer, m.created_at FROM canvas_agent_messages m,
      json_each(coalesce(json_extract(m.metadata_json,'$.askAnswers'),json_array(json_extract(m.metadata_json,'$.askAnswer')))) a
    WHERE m.user_id=? AND m.conversation_id=? AND m.rowid>? AND m.role='user'
      AND json_extract(a.value,'$.mode')='approve_run_node'
      AND json_extract(a.value,'$.cardId') IN (SELECT value FROM json_each(?))
    ORDER BY m.rowid DESC LIMIT 1
  `).get(userId, thread.id, batch.seq, JSON.stringify(cards.map(c => c.id))) as { answer: string; created_at: number } | undefined : undefined;
  // 用户直接在画布运行时，前端仅关闭旧卡；不能把这种 discarded 当作拒审。
  const manual = batch.status === 'discarded' && batch.reason === '已手动运行';
  const rejected = (!manual && ['discarded', 'expired', 'exec_failed', 'failed', 'cancelled'].includes(batch.status))
    || (reply && !isRunApproved(parseAskAnswer(JSON.parse(reply.answer))));

  // 已看到产物和已交付是两件事。核验后手改参数仍挂旧图时，两步都不能勾选。
  const seen = db.prepare(`
    SELECT rowid AS seq, created_at, json_extract(metadata_json,'$.mediaVersion.output') AS output,
      json_extract(metadata_json,'$.mediaVersion.config') AS config, json_extract(metadata_json,'$.deliveredMediaIds[0]') AS delivered,
      json_extract(metadata_json,'$.mediaVersion.reviewed') AS reviewed
    FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role='assistant'
      AND json_extract(metadata_json,'$.mediaVersion.id')=? ORDER BY rowid DESC LIMIT 1
  `).get(userId, thread.id, id) as { seq: number; created_at: number; output: string; config: string; delivered?: string; reviewed?: number } | undefined;
  const { output, config } = mediaVersion(node);
  const sameOutput = seen?.output === output;
  const video = node.type === 'video';
  const prepared = typeof node.prompt === 'string' && !!node.prompt.trim();
  const ready = !rejected && (!video || prepared) && !node.pending && hasProduct(node)
    && /^(done|completed|success|generated)$/i.test(String(node.runStatus || ''))
    && (!node.lastCompletedTaskAt || Number(node.lastCompletedTaskAt) >= batch.created_at)
    && !(sameOutput && (seen.seq < batch.seq || seen.config !== config));
  const current = ready && sameOutput && seen.seq > batch.seq && seen.config === config;
  const delivered = current && seen.delivered === id;
  const reviewed = current && seen.reviewed === 1;
  // 询问发出后用户可能已在画布重跑。不能用旧答复确认另一版成品。
  const versionChanged = !!seen && seen.seq > batch.seq && !current;
  const title = [node.floatTitle, node.title, node.name, thread.title].map(v => progressText(String(v || '')))
    .find(v => v && v !== id && !/^(视频|图片|生图|生成|修图)(节点)?$|^未命名/.test(v)) || (video ? '单段视频' : '图片制作');
  const steps: TaskProgressStep[] = [];
  if (video) steps.push({ id: 'prep', label: '分镜与提示词', action: '编写「' + title + '」的画面与动作', done: prepared });
  steps.push({ id: video ? 'video' : 'generator', label: video ? '生成视频' : '生成图片', action: '生成「' + title + '」', done: ready });
  steps.push({ id: 'deliver', label: video ? '交付成片' : '交付成品', action: '把「' + title + '」发到对话中', done: delivered });
  return {
    progress: {
      taskId: 'direct:' + id, title, steps, status: delivered ? 'completed' : running && !rejected ? 'running' : 'pending',
      updatedAt: Math.max(canvas.updated_at, batch.created_at, reply?.created_at || 0, seen?.created_at || 0),
    },
    singleMedia: { node, seq: batch.seq, since: batch.created_at, output, config, ready, manual, reviewed, versionChanged },
  };
}

/** 节点仅供动态上下文使用，不传入 SSE 或历史进度。 */
export function readProgressSnapshot(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean, spec?: TaskSpec, includeReviewNodes = false,
  // 仅供 Agent 恢复摘要使用，在过滤已删节点前收集本任务真实 ID，不改变历史/SSE 进度。
  recordedIds?: Set<string>,
): ProgressSnapshot | undefined {
  try {
    const state = readTaskState(thread.id);
    if (state) {
      const progress = projectTaskProgress(state, { running });
      const needNodes = includeReviewNodes || spec?.taskId === state.id;
      if (!progress.steps[1].done && !needNodes) return { progress };
      // 账本的完成标记不能覆盖已知的失败或仍在排队的节点。仅修正投影，不改账本。
      const media = taskMedia(db, userId, thread, state.createdAt, recordedIds);
      if (!progress.steps[1].done) return { progress, productionNodes: media.nodes };
      if (media.nodes.some(node => ['generator', 'video'].includes(node.type) && !hasProduct(node))) {
        progress.steps[1].done = false;
        progress.status = running ? 'running' : 'pending';
      }
      progress.updatedAt = Math.max(progress.updatedAt, media.updatedAt);
      return { progress, ...(needNodes ? { productionNodes: media.nodes } : {}) };
    }
    const plan = db.prepare(
      "SELECT rowid AS seq, json_extract(metadata_json,'$.asks[0].id') AS id, " +
      "json_extract(metadata_json,'$.asks[0].context') AS context, " +
      "CASE WHEN json_type(metadata_json,'$.asks[0].spec')='object' THEN json_extract(metadata_json,'$.asks[0].spec') END AS specJson " +
      "FROM canvas_agent_messages " +
      "WHERE user_id=? AND conversation_id=? AND role='assistant' AND json_extract(metadata_json,'$.asks[0].mode')='plan' " +
      "ORDER BY rowid DESC LIMIT 1",
    ).get(userId, thread.id) as StoredPlan | undefined;
    const direct = () => singleMediaProgress(db, userId, thread, running, plan?.seq || 0, recordedIds);
    if (!plan?.id || !plan.context) return direct();
    const reply = db.prepare(
      "SELECT rowid AS seq, metadata_json, created_at FROM canvas_agent_messages " +
      "WHERE user_id=? AND conversation_id=? AND role='user' AND rowid>? ORDER BY rowid LIMIT 1",
    ).get(userId, thread.id, plan.seq) as { seq: number; metadata_json: string; created_at: number } | undefined;
    if (!reply) return direct();
    const meta = JSON.parse(reply.metadata_json);
    const answer = parseAskAnswer(meta.askAnswer) || parseAskAnswers(meta.askAnswers)[0];
    if (answer?.mode !== 'plan' || answer.cardId !== plan.id || answer.selected[0] !== '同意开始') return direct();

    const { nodes, updatedAt, composite, delivered } = taskMedia(db, userId, thread, reply.created_at, recordedIds);
    const progress = projectPlanProgress({
      id: plan.id, context: plan.context, title: thread.title, updatedAt,
      spec: plan.specJson ? JSON.parse(plan.specJson) : undefined,
    }, nodes, running, delivered);
    return { progress, directNodes: nodes, composite };
  } catch {
    // 损坏或暂不可读的账本/画布不应中断聊天，也不能将服务端路径透传给客户端。
    return undefined;
  }
}
