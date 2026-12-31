import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { CanvasNodeSnapshot, TaskProgress, TaskProgressStep } from '../types.js';
import { mediaOutputUrls, mediaRunState, videoNodeUrl } from '../core/effectLedger.js';
import { currentTimelineOutput, originalVideoId, type TimelineSpec } from '../../../lib/timelineSpec.js';
import { displaySteps, isRunApproved, normalizePlanSpec, resolveTaskTitle, stepPhase,
  parseAskAnswer, parseAskAnswers, type AskCard, type DisplayStep } from '../core/askCard.js';
import { VIDEO_MODELS } from '../../../lib/videoModelCapabilities.js';
import { readConversationStageData, type TaskSpec, type TaskSpecInput } from './conversationStore.js';
import { readCanvasSnapshot } from '../../../services/infiniteCanvasStore.js';
import { legacyDelivery, progressAspectRatio, progressMediaSpec, progressText, projectTaskProgress, readTaskState, taskDocumentWritten } from './taskLedger.js';
import { hasChangedRunConfig, mediaVersion, sameMediaVersion, recentVideoReviews, type MediaVersion } from './liveToolExecutor.js';
export { sameMediaVersion };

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
  if (!spec || snapshot?.progress.status === 'completed' || snapshot?.progress.status === 'cancelled') return;
  if (!snapshot) return spec.mode === 'light' ? spec : undefined;
  if (snapshot.singleMedia && spec.mode === 'light' && spec.taskId.startsWith('plan-video-')) return spec;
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
  } else if (spec.duration || spec.mode === 'production' || snapshot.progress.steps.some(step => stepPhase(step) === 'video')) {
    for (const n of active) if (n.type === 'generator' || n.type === 'image') refs.add(n.id);
  }
  const refNodeIds = canvas ? (canvas.nodes as CanvasNodeSnapshot[])
    .filter(n => refs.has(n.id) && ['image', 'generator'].includes(n.type) && !n.deprecated && !n.supersededBy && !n.disabled)
    .map(n => n.id) : [...refs];
  return { ...spec, ...current, refNodeIds, ...(snapshot.scopedSteps && { steps: snapshot.scopedSteps }) };
}

type Plan = { id: string; context: string; title: string; updatedAt: number; spec?: AskCard['spec'] };

// 仅识别明确的交付动作，避免把“单段无需拼接”或普通成片目标当作合成任务。
function needsComposite(text: string): boolean {
  return text.split(/[，,。；;\n]/).some(part =>
    /拼接|合成(?:为|出|一条|完整|最终|一部){0,3}(?:成片|视频|短片)|合并成片|composite_video/i.test(part)
    && !/(?:无需|不必|不需|不做|不要|不用|不再|不|免|取消).{0,6}(?:拼接|合成|合并|composite_video)/i.test(part));
}

function progressVersion(versions: MediaVersion[]) {
  return createHash('sha256').update(JSON.stringify(versions.map(v => [v.id, v.output, v.config]))).digest('hex');
}

function hasProduct(node: CanvasNodeSnapshot) {
  return !node.running && !node.agentStale && !node.disabled && !hasChangedRunConfig(node)
    && !/^(running|queued|pending|submitted|processing|cancelled|canceled)$/i.test(String(node.runStatus || ''))
    && mediaRunState(node) === 'generated'
    && (node.type === 'video' ? !!videoNodeUrl({ ...node, history: undefined }) : mediaOutputUrls({ ...node, history: undefined }).length > 0);
}

function phaseNodes(chain: DisplayStep[], step: DisplayStep, nodes: CanvasNodeSnapshot[]) {
  const { phase } = step;
  const active = nodes.filter(n => !n.deprecated && !n.agentDeprecated && !n.supersededBy && !n.chatUpload);
  if (phase === 'composite') return active.filter(n => n.type === 'video' && n.model === 'ffmpeg').slice(-1);
  if (phase === 'draft' || phase === 'storyboard') return [];
  const candidates = phase === 'video' ? active.filter(n => n.type === 'video' && n.model !== 'ffmpeg')
    : active.filter(n => ['generator', 'imageRepairAgent', 'image'].includes(n.type)
      && (phase === 'generator' || n.agentAssetKind === phase));
  // 只分配本任务的落板记录。同类阶段不可重复使用节点，余下的同类产物都必须在最后一批核验。
  const peers = chain.filter(s => s.phase === phase);
  const index = peers.indexOf(step);
  const offset = peers.slice(0, index).reduce((sum, s) => sum + (s.count ?? 1), 0);
  return candidates.slice(offset, index + 1 < peers.length ? offset + (step.count ?? 1) : undefined);
}

function deliveryVersions(steps: DisplayStep[], nodes: CanvasNodeSnapshot[]) {
  const last = steps.at(-1)!;
  const targets = phaseNodes(steps, last, nodes);
  if (last.phase === 'composite' || targets.length < (last.count ?? 1) || targets.some(n => n.pending || !hasProduct(n))) return [];
  return targets.map(node => mediaVersion(node));
}

type Evidence = {
  written?: (kind: 'draft' | 'storyboard') => boolean;
  deliveries?: Map<string, MediaVersion>;
};

// 仅用于任务卡展示。标题可能仍是初稿，优先取已落板的当前提示词短摘，沿用摘要脱敏。
function mediaSubject(node: CanvasNodeSnapshot) {
  return Array.from(progressText(String(node.prompt || ''))).slice(0, 20).join('');
}

function mediaAction(subject: string, nodes: CanvasNodeSnapshot[]) {
  const specs = progressMediaSpec(nodes).split(' · ');
  // 按完整数值和单位比较，避免将 110 秒或 1.5 秒误判为 10 秒或 5 秒。
  const mentioned = new Set(Array.from(subject.matchAll(/(\d+(?:\.\d+)?)\s*(?:秒|s\b)/gi), m => Number(m[1]) + ' 秒'));
  for (const [, w, h] of subject.matchAll(/(\d+)\s*[:：]\s*(\d+)/g)) mentioned.add(w + ':' + h);
  return progressText([subject, ...specs.filter(field => field && !mentioned.has(field))].join(' · '));
}

function displayProgress(plan: Plan, chain: DisplayStep[], nodes: CanvasNodeSnapshot[], running: boolean,
  evidence: Evidence, delivered?: MediaVersion): TaskProgress {
  const last = chain.at(-1)!;
  const steps = chain.map(step => {
    const { phase } = step;
    let done: boolean;
    let action = step.action;
    if (phase === 'draft' || phase === 'storyboard') {
      done = evidence.written?.(phase) === true;
    } else if (phase === 'composite') {
      done = sameMediaVersion(latestComposite(nodes), delivered);
    } else {
      const batch = phaseNodes(chain, step, nodes);
      const subject = batch.length === 1 && (step.count ?? 1) === 1 && mediaSubject(batch[0]);
      if (subject) action = mediaAction('生成' + subject, batch);
      done = batch.length >= (step.count ?? 1) && batch.every(node => !node.pending && hasProduct(node)
        && (step !== last || sameMediaVersion(mediaVersion(node), evidence.deliveries?.get(node.id) || delivered)));
    }
    return { ...step, action, done };
  });
  const fallback = last.phase === 'draft' ? '故事剧本创作' : last.phase === 'storyboard' ? '分镜脚本创作'
    : ['generator', 'character', 'scene', 'prop'].includes(last.phase) ? '创意图片制作' : '动画短片制作';
  const title = resolveTaskTitle({ title: plan.spec?.title, text: plan.title, context: plan.context, fallback,
    nodeTitles: phaseNodes(chain, last, nodes).flatMap(n => [n.floatTitle, n.title, n.name].map(v => String(v || ''))) });
  return { taskId: plan.id, title, steps, updatedAt: plan.updatedAt,
    status: steps.every(s => s.done) ? 'completed' : running ? 'running' : 'pending' };
}

/** Markdown 只提供展示文案，列表勾选标记和任务提交记录都不能证明产物完成。 */
export function projectPlanProgress(plan: Plan, nodes: CanvasNodeSnapshot[], running: boolean, delivered?: MediaVersion, evidence: Evidence = {}): TaskProgress {
  const lines = plan.context.split(/\r?\n/);
  const spec = normalizePlanSpec(plan.spec);
  const chain = displaySteps(spec.steps);
  if (chain) return displayProgress(plan, chain, nodes, running, evidence, delivered);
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
    const subject = batch.length === 1 && mediaSubject(batch[0]);
    const name = batch.length === 1 ? progressText(String(batch[0].floatTitle || batch[0].title || batch[0].name || '')) : '';
    const requested = progressText(descriptions.join('、'));
    const verify = kind === 'video' && !composite ? '核验时长和声音' : '';
    const summary = mediaAction(subject ? '生成' + subject : requested || '生成' + (name || label), batch);
    const action = progressText([summary, verify].filter(Boolean).join(' · '));
    steps.push({ id: kind, label, action, done: batch.length >= Math.max(1, descriptions.length) && batch.every(hasProduct) });
  }
  if (composite) {
    steps.push({ id: 'composite', label: '合成成片', action: '按剧情拼接，核验镜头衔接、时长和声音后交付',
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
    const batch = active.filter(n => n.type === step.id && n.model !== 'ffmpeg');
    if (batch.length !== 1 || !mediaSubject(batch[0])) step.action = progressText(copy.action) || step.action;
  }
  return {
    taskId: plan.id, title: resolveTaskTitle({ title: spec.title, text: plan.title, context: plan.context,
      nodeTitles: [...active.filter(n => composite ? n.model === 'ffmpeg' : n.type === steps.at(-1)?.id)
        .flatMap(n => [n.floatTitle, n.title, n.name].map(v => progressText(String(v || '')))),
        progressText(plan.title)], fallback: steps.at(-1)?.id === 'generator' ? '创意图片制作' : '动画短片制作', legacy: true }),
    updatedAt: plan.updatedAt, steps,
    status: steps.every(step => step.done) ? 'completed' : running ? 'running' : 'pending',
  };
}

type Thread = { id: string; canvas_id: string; title: string };
type StoredPlan = { seq: number; id: string; context: string; specJson: string | null };

type MediaBatch = {
  seq: number; created_at: number; created: string | null; asks: string | null; mapping: string | null;
  status: string | null; reason: string | null;
};

function approvalDecision(db: InstanceType<typeof Database>, userId: string, thread: Thread, batch: MediaBatch,
  nodes: CanvasNodeSnapshot[]) {
  const cards = (JSON.parse(batch.asks || '[]') as AskCard[]).filter(card => card.mode === 'approve_run_node');
  // 卡 ID 可跨轮复用。只认最近一批之后、该卡的首次实际答复；无卡的孤立答复无效。
  const reply = cards.length ? db.prepare(`
    SELECT a.value AS answer, m.created_at FROM canvas_agent_messages m,
      json_each(coalesce(json_extract(m.metadata_json,'$.askAnswers'),json_array(json_extract(m.metadata_json,'$.askAnswer')))) a
    WHERE m.user_id=? AND m.conversation_id=? AND m.rowid>? AND m.role='user'
      AND json_extract(a.value,'$.mode')='approve_run_node'
      AND json_extract(a.value,'$.cardId') IN (SELECT value FROM json_each(?))
    ORDER BY m.rowid LIMIT 1
  `).get(userId, thread.id, batch.seq, JSON.stringify(cards.map(c => c.id))) as { answer: string; created_at: number } | undefined : undefined;
  const answer = reply && parseAskAnswer(JSON.parse(reply.answer));
  const keys = cards.find(c => c.id === answer?.cardId)?.node_keys || [];
  const mapping = JSON.parse(batch.mapping || '{}');
  const targets = nodes.filter(n => keys.some(id => (mapping[id] || id) === n.id));
  const manual = batch.status === 'discarded' && batch.reason === '已手动运行';
  const ran = targets.some(n => n.running || /^(running|submitted|queued|processing)$/i.test(String(n.runStatus))
    || Number(n.lastCompletedTaskAt) > batch.created_at);
  const refused = answer?.selected[0] === '拒绝' && !manual && !ran && targets.length > 0
    && targets.every(n => !n.deprecated && !n.agentDeprecated && !n.supersededBy)
    && (!batch.status || ['pending', 'discarded'].includes(batch.status));
  const rejected = (!manual && ['discarded', 'expired', 'exec_failed', 'failed', 'cancelled'].includes(batch.status || ''))
    || (reply && !isRunApproved(answer));
  return { cancelled: !!refused, manual, rejected, waiting:!!cards.length && !answer && !manual && !rejected && !ran, updatedAt: reply?.created_at || batch.created_at };
}

/** 仅查询当前任务范围内的落板和审批记录，不读全会话工具参数或历史正文。 */
function taskMedia(db: InstanceType<typeof Database>, userId: string, thread: Thread, taskId: string, since: number, recordedIds?: Set<string>, after = 0) {
  const rows = db.prepare(`
    SELECT rowid AS seq, created_at, json_extract(metadata_json,'$.createdMediaIds') AS created, json_extract(metadata_json,'$.asks') AS asks,
      json_extract(metadata_json,'$.proposal.status') AS status, json_extract(metadata_json,'$.proposal.reason') AS reason,
      json_extract(metadata_json,'$.mediaVersions') AS versions,
      CASE WHEN role='assistant' AND json_extract(metadata_json,'$.completedProgress.taskId')=?
        THEN json_extract(metadata_json,'$.completedProgress') END AS completed,
      CASE WHEN role='user' THEN content END AS request, json_extract(metadata_json,'$.scopeVideoId') AS scopeVideoId,
      json_extract(metadata_json,'$.proposal.idMap') AS mapping,
      json_extract(metadata_json,'$.mediaVersion') AS version, json_extract(metadata_json,'$.deliveredMediaIds') AS delivered
    FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role IN ('assistant','user') AND created_at>=? AND rowid>?
    ORDER BY rowid
  `).all(taskId, userId, thread.id, since, after) as Array<MediaBatch & {
    completed?: string;
    version?: string; versions?: string; delivered?: string; request: string | null; scopeVideoId?: string;
  }>;
  let offer: MediaBatch | undefined;
  const ids = new Set<string>();
  const offeredAt = new Map<string, number>();
  const deliveries = new Map<string, MediaVersion>();
  let scopeVideoId: string | undefined;
  const laterIds = new Set<string>();
  let request = '';
  let lastReplyAt = since;
  let archivedAt = 0;
  const followUpBatches = new Map<string, number>();
  for (const row of rows) {
    if (row.request != null) {
      request = row.request;
      continue;
    }
    lastReplyAt = row.created_at;
    const mapping = row.mapping ? JSON.parse(row.mapping) : {};
    // 合成可复用旧节点。以最近一次落板顺序为准，旧回执不能跨越重新合成。
    for (const raw of JSON.parse(row.created || '[]')) {
      const id = mapping[raw] || raw;
      ids.delete(id);
      ids.add(id);
      if (scopeVideoId) laterIds.add(id);
      if (archivedAt) followUpBatches.set(id, row.seq);
      deliveries.delete(id);
      recordedIds?.add(id);
    }
    const cards: AskCard[] = JSON.parse(row.asks || '[]');
    for (const card of cards) {
      if (card.mode === 'approve_run_node') for (const key of card.node_keys || []) {
        offer = row;
        const id = mapping[key] || key;
        ids.add(id);
        offeredAt.set(id, row.created_at);
        if (scopeVideoId) laterIds.add(id);
        if (archivedAt) followUpBatches.set(id, row.seq);
        deliveries.delete(id);
        recordedIds?.add(id);
      }
    }
    // 历史轮次按相邻用户原话和实际审批目标恢复，绝不从助手的自由文本猜范围。
    const targets = cards.flatMap(c => c.mode === 'approve_run_node' ? c.node_keys || [] : []);
    const scoped = row.scopeVideoId || (targets.length === 1 && requestsSingleVideo(request)
      ? mapping[targets[0]] || targets[0] : undefined);
    request = '';
    if (scoped) {
      scopeVideoId = scoped;
      laterIds.clear();
    }
    if (row.delivered && !cards.length && (row.version || row.versions)) {
      const deliveredIds = JSON.parse(row.delivered);
      const versions: MediaVersion[] = row.versions ? JSON.parse(row.versions) : [JSON.parse(row.version!)];
      if (Array.isArray(deliveredIds) && Array.isArray(versions)) {
        for (const v of versions) if (v?.id && ids.has(v.id) && deliveredIds.includes(v.id)) deliveries.set(v.id, v);
      }
    }
    // 按消息顺序切分，交付同一行的落板仍属于原计划。旧会话可能已用同一 taskId 归档过多次。
    if (!archivedAt && row.completed) {
      const saved: TaskProgress = JSON.parse(row.completed);
      if (saved.status === 'completed' && saved.steps?.every(s => s.done)
        && saved.steps.some(s => ['video', 'composite', 'generation'].includes(stepPhase(s)))) archivedAt = row.seq;
    }
  }
  if (!ids.size) return { nodes: [], updatedAt: since, deliveries, cancelled: false, reviewedIds:new Set<string>() };
  const snapshot = readCanvasSnapshot(thread.canvas_id, false, { userId });
  const byId = new Map((snapshot.nodes as CanvasNodeSnapshot[]).map(node => [node.id, node]));
  const nodes = [...ids].map(id => byId.get(id)).filter((node): node is CanvasNodeSnapshot => !!node && !node.deprecated)
    .map(node => (Number(node.lastCompletedTaskAt) < since && node.lastCompletedTaskAt)
      || !currentTimelineOutput(node, snapshot.nodes as CanvasNodeSnapshot[])
      ? { ...node, agentStale: true } : node);
  const reviews = recentVideoReviews(db,userId,thread.id);
  const reviewedIds = new Set(nodes.filter(node => node.type === 'video' && !node.agentStale
    && reviews.some(review => review.id === node.id && sameMediaVersion(review,mediaVersion(node,snapshot.nodes as CanvasNodeSnapshot[])))).map(n => n.id));
  // 查询边界是本次确认计划。后续重新送审其他视频或新建成片时，解除旧的单段限制。
  if (scopeVideoId && (byId.get(scopeVideoId)?.type !== 'video' || byId.get(scopeVideoId)?.model === 'ffmpeg'
    || [...laterIds].some(id => id !== scopeVideoId && byId.get(id)?.type === 'video'))) scopeVideoId = undefined;
  const composite = latestComposite(nodes);
  const decision = offer && approvalDecision(db, userId, thread, offer, nodes);
  const missing = [...ids].some(id => !byId.has(id) && !nodes.some(n => n.replacesNodeId === id));
  // 单镜重试和整片重导可连续发生。只投影最近一批视频，不累加此前的返修版本。
  const laterVideos = nodes.filter(n => followUpBatches.has(n.id) && n.type === 'video' && !n.agentDeprecated && !n.supersededBy);
  const latestBatch = laterVideos.reduce((seq, n) => Math.max(seq, followUpBatches.get(n.id)!), 0);
  const followUp = laterVideos.filter(n => followUpBatches.get(n.id) === latestBatch);
  return { nodes, scopeVideoId, missing, offeredAt, archivedAt, followUp, updatedAt: Math.max(since, snapshot.updated_at, decision?.updatedAt || 0, lastReplyAt),
    composite, deliveries, reviewedIds, cancelled: !!decision?.cancelled,
    delivered: composite && deliveries.get(composite.id) };
}

/** 会话已由入口校验归属。历史与 SSE 共用同一只读投影，不调用恢复或建账本操作。 */
export function readConversationProgress(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean,
): TaskProgress | undefined {
  const progress = readProgressSnapshot(db, userId, thread, running)?.progress;
  if (progress?.status !== 'cancelled') return progress;
  // 展示可复用本批拒审快照；新落板或新审批隔开历史批次。执行判断仍使用 readProgressSnapshot。
  const row = db.prepare(`
    SELECT json_extract(metadata_json,'$.cancelledProgress') AS frozen FROM canvas_agent_messages
    WHERE user_id=? AND conversation_id=? AND role='assistant' AND (
      json_type(metadata_json,'$.cancelledProgress')='object' OR json_array_length(metadata_json,'$.createdMediaIds')>0
      OR EXISTS (SELECT 1 FROM json_each(metadata_json,'$.asks') WHERE json_extract(value,'$.mode')='approve_run_node'))
    ORDER BY rowid DESC LIMIT 1
  `).get(userId, thread.id) as { frozen?: string } | undefined;
  const saved: TaskProgress | undefined = row?.frozen ? JSON.parse(row.frozen) : undefined;
  return saved?.taskId === progress.taskId && saved.status === 'cancelled' && saved.steps?.length ? saved : progress;
}

export type SingleMedia = {
  node: CanvasNodeSnapshot; seq: number; since: number; output: string; config: string;
  ready: boolean; manual: boolean; reviewed: boolean; delivered?: boolean; versionChanged: boolean;
};

type ProgressSnapshot = {
  progress: TaskProgress;
  scopedSteps?: DisplayStep[];
  directNodes?: CanvasNodeSnapshot[];
  productionNodes?: CanvasNodeSnapshot[];
  // 单图不是计划中的参考图，不混入联合验收或七步账本。
  singleMedia?: SingleMedia;
  composite?: MediaVersion;
  deliveryVersions?: MediaVersion[];
  stills?: boolean;
};

export function compositeVersion(node?: CanvasNodeSnapshot, board?: readonly CanvasNodeSnapshot[]) {
  if (!node || node.type !== 'video' || node.model !== 'ffmpeg' || node.runStatus !== 'done'
    || (board && !currentTimelineOutput(node, board))
    || node.pending || node.deprecated || node.agentDeprecated || node.supersededBy || !hasProduct(node)) return;
  return mediaVersion(node, board);
}

function latestComposite(nodes: CanvasNodeSnapshot[]) {
  return compositeVersion(nodes.filter(n => n.type === 'video' && n.model === 'ffmpeg').at(-1));
}

function videoSteps(node: CanvasNodeSnapshot, title: string, ready: boolean, delivered: boolean, waiting: boolean): TaskProgressStep[] {
  const ratio = progressAspectRatio(node);
  const spec = progressMediaSpec([node]);
  return [
    { id:'prep', label:'镜头设计', action:(ratio ? '按 ' + ratio + ' 构图，设计' : '设计') + '「' + (mediaSubject(node) || title) + '」的运镜',
      done:typeof node.prompt === 'string' && !!node.prompt.trim() },
    { id:'video', label:waiting ? '待批准生成' : '生成视频',
      action:spec ? '按设定生成 · ' + spec : '制作「' + title + '」', done:ready },
    { id:'deliver', label:'成片核验', action:'核对画幅、时长和声音设置，交付成片', done:delivered },
  ];
}

function directTitle(node: CanvasNodeSnapshot, thread: Thread) {
  return resolveTaskTitle({ nodeTitles:[node.floatTitle, node.title, node.name, thread.title]
    .map(value => progressText(String(value || ''))).filter(value => value !== node.id),
    text:thread.title, fallback:node.type === 'video' ? '单段视频制作' : '创意图片制作', legacy:true });
}

// 发卡时 assistant 行尚未落库，使用已经通过审批门禁的真实节点投影，done 再以持久化数据校正。
export function pendingVideoProgress(node: CanvasNodeSnapshot, thread: Thread): TaskProgress | undefined {
  if (node.type !== 'video' || node.model === 'ffmpeg' || node.disabled || node.deprecated || node.chatUpload) return;
  const title = directTitle(node, thread);
  return { taskId:'direct:' + node.id, title, steps:videoSteps(node, title, false, false, true),
    status:'pending', updatedAt:Date.now() };
}

function editProgress(node: CanvasNodeSnapshot, nodes: CanvasNodeSnapshot[], ready: boolean, delivered: boolean, heard: boolean) {
  const project = nodes.find(n => n.type === 'timeline' && n.id === node.sourceTimelineId);
  const spec = project?.timelineSpec as TimelineSpec | undefined;
  const reused = project?.reusedPicture as {sourceId?:string} | undefined;
  const clips = spec?.clips ?? [];
  const clean = clips.some(c => c.sourceNodeId === reused?.sourceId || nodes.some(n => n.id === c.sourceNodeId && originalVideoId(n)));
  const captions = !!spec?.captions?.length;
  const cut = clips.some(c => c.inSec !== 0 || c.outSec !== undefined);
  const title = [node.title, project?.title, node.floatTitle].map(v => progressText(String(v || '')))
    .find(v => v && v !== '成片拼接') || '视频剪辑';
  const actions = [
    cut && '裁剪片段', clips.length > 1 && '拼接 ' + clips.length + ' 段',
    spec && (spec.keepVideoAudio === false ? '关闭原声' : '保留原声'),
    !!spec?.audioTracks.length && '混入 ' + spec.audioTracks.length + ' 条音轨',
    captions && (clean ? '烧录新字幕' : '烧录字幕'), progressMediaSpec([node]),
  ].filter(Boolean);
  const label = clean ? (captions && spec?.keepVideoAudio !== false ? '去字幕与三轨合成' : '去字幕与合成')
    : captions ? '合成字幕' : cut ? '精剪成片' : '合成视频';
  const steps = [
    { id:'composite', label, action:actions.join('、') || '合成「' + title + '」', done:ready },
    { id:'deliver', label:heard ? '听片与抽帧核验' : '成片核验',
      action:captions ? (spec?.keepVideoAudio === false ? '核对字幕时间和画面' : '核对新字幕与原声对齐')
        : cut ? '检查剪入剪出点和音画同步' : '检查镜头衔接与导出规格，交付成片', done:delivered },
  ];
  return {title, steps};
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
  `).get(userId, thread.id, after) as MediaBatch | undefined;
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

  const { manual, rejected, cancelled, waiting, updatedAt } = approvalDecision(db, userId, thread, batch, [node]);
  // 已看到产物和已交付是两件事。核验后手改参数仍挂旧图时，两步都不能勾选。
  const seen = db.prepare(`
    SELECT rowid AS seq, created_at, json_extract(metadata_json,'$.mediaVersion.output') AS output,
      json_extract(metadata_json,'$.mediaVersion.config') AS config, json_extract(metadata_json,'$.deliveredMediaIds[0]') AS delivered
    FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role='assistant'
      AND json_extract(metadata_json,'$.mediaVersion.id')=? ORDER BY rowid DESC LIMIT 1
  `).get(userId, thread.id, id) as { seq: number; created_at: number; output: string; config: string; delivered?: string } | undefined;
  const { output, config } = mediaVersion(node, canvas.nodes as CanvasNodeSnapshot[]);
  const sameOutput = seen?.output === output;
  const video = node.type === 'video';
  const composite = video && node.model === 'ffmpeg';
  const prepared = typeof node.prompt === 'string' && !!node.prompt.trim();
  const produced = hasProduct(node);
  const ready = !rejected && (!video || prepared || composite) && !node.pending && produced
    && currentTimelineOutput(node, canvas.nodes as CanvasNodeSnapshot[])
    && /^(done|completed|success|generated)$/i.test(String(node.runStatus || ''))
    && (!node.lastCompletedTaskAt || Number(node.lastCompletedTaskAt) >= batch.created_at)
    && !(sameOutput && (seen.seq < batch.seq || seen.config !== config));
  // 本地合成可在同一条正式回复中同时落板和交付。付费生成仍要求后续独立回执。
  const current = ready && sameOutput && (seen.seq > batch.seq || (composite && seen.seq === batch.seq)) && seen.config === config;
  const delivered = current && seen.delivered === id;
  // 交付回执中的旧 reviewed 标志不能代替抽帧凭据。按版本查找，长会话不受快照条数上限影响。
  const proof = ready && video ? db.prepare(`
    SELECT json_extract(v.value,'$.heard') AS heard
    FROM canvas_agent_messages AS m, json_each(m.metadata_json,'$.videoReviews') AS v
    WHERE m.user_id=? AND m.conversation_id=? AND m.role='assistant' AND v.type='object'
      AND json_type(v.value,'$.reviewed')='true' AND json_extract(v.value,'$.id')=?
      AND json_extract(v.value,'$.output')=? AND json_extract(v.value,'$.config')=?
    ORDER BY m.rowid DESC LIMIT 1
  `).get(userId, thread.id, id, output, config) as { heard?: number } | undefined : undefined;
  const reviewed = !!proof;
  const complete = delivered && (!video || reviewed);
  // 询问发出后用户可能已在画布重跑。不能用旧答复确认另一版成品。
  const versionChanged = !!seen && seen.seq > batch.seq && !current;
  const name = directTitle(node, thread);
  const subject = !video && mediaSubject(node);
  const { title, steps } = composite
    ? editProgress(node, canvas.nodes as CanvasNodeSnapshot[], ready, complete, !!proof?.heard)
    : { title:name, steps:video ? videoSteps(node, name, ready, complete, waiting) : [
      { id:'generator', label:'生成图片', action:mediaAction(subject ? '生成' + subject : '制作「' + name + '」', [node]), done:ready },
      { id:'deliver', label:'交付成品', action:'核对画面细节并交付图片', done:delivered },
    ] };
  return {
    progress: {
      taskId: 'direct:' + id, title, steps,
      ...(video && produced ? { versionKey: output + ':' + config } : {}),
      status: cancelled ? 'cancelled' : complete ? 'completed' : running && !rejected ? 'running' : 'pending',
      updatedAt: Math.max(canvas.updated_at, updatedAt, seen?.created_at || 0),
    },
    singleMedia: { node, seq: batch.seq, since: batch.created_at, output, config, ready, manual, reviewed, delivered, versionChanged },
  };
}

/** 只在明确缩小制作范围时采用单段交付。分批送审、暂缓审批不改变原计划。 */
export function requestsSingleVideo(message: string) {
  const text = message.replace(/\s/g, '');
  if (!text || text.startsWith('[[自动]]') || /如果|假如|要不要|是否|[?？]|(?:不要|别|不必|无需)(?:取消|砍掉|删掉|只|仅)|(?:暂时|先)(?:只|仅)(?:做|生成|拍)/.test(text)) return false;
  return /(?:只|仅)(?:保留|留|做|制作|生成|拍)(?:第[一二三四五六七八九十\d]+|[一1单])段(?!和|与|、)|改(?:成|为)[单一1]段/.test(text)
    || /(?:(?:取消|砍掉|去掉|删掉|不做|不要)(?:第[二2]段|后续分?段|其余段)|第[二2]段(?:先)?(?:别做|不要|取消|不做|不生成))(?:了|[，,。；;！!]|$)/.test(text);
}

// 同时收窄步骤和产物集合，否则 phaseNodes 会把取消的片段分配给最后一步。
function singleVideoPlan(plan: Plan, nodes: CanvasNodeSnapshot[], id: string) {
  const chain = displaySteps(plan.spec?.steps) || [];
  const video = chain.find(s => s.phase === 'video' && phaseNodes(chain, s, nodes).some(n => n.id === id));
  const target = nodes.find(n => n.type === 'video' && n.id === id);
  const label = video && (video.count ?? 1) === 1 ? video.label : '视频成片';
  const title = target && progressText(String(target.floatTitle || target.title || target.name || ''));
  const action = mediaAction('生成' + (title || label).slice(0, 16), target ? [target] : []);
  const steps = chain.filter(s => s.phase !== 'video' && s.phase !== 'composite');
  if (!chain.length && nodes.some(n => n.type === 'generator')) {
    steps.push({ id: 'generator', phase: 'generator', label: '参考素材', action: '准备参考图' });
  }
  steps.push({ id: video?.id || 'video', phase: 'video', label, count: 1, action });
  return steps;
}

/** 账本和轻量计划共用产物证明，历史恢复与流式事件不得各算一次语义。 */
function chainSnapshot(thread: Thread, plan: Plan, media: Pick<ReturnType<typeof taskMedia>,
  'nodes' | 'scopeVideoId' | 'composite' | 'delivered' | 'cancelled' | 'deliveries' | 'reviewedIds'>, since: number,
  running: boolean, production: boolean, pendingTarget?: CanvasNodeSnapshot): ProgressSnapshot | undefined {
  const scopeId = pendingTarget?.id || media.scopeVideoId;
  let scopedSteps: DisplayStep[] | undefined;
  if (scopeId) {
    const all = pendingTarget && !media.nodes.some(n => n.id === scopeId) ? [...media.nodes, pendingTarget] : media.nodes;
    scopedSteps = singleVideoPlan(plan, all, scopeId);
    plan = { ...plan, spec: { ...plan.spec, steps: scopedSteps } };
    media = { ...media, nodes: all.filter(n => n.type !== 'video' || n.id === scopeId),
      composite: undefined, delivered: undefined, cancelled: !pendingTarget && media.cancelled };
  }
  const chain = displaySteps(plan.spec?.steps);
  const progress = projectPlanProgress(plan, media.nodes, running, media.delivered, {
    deliveries: media.deliveries,
    written: kind => taskDocumentWritten(thread.id, thread.canvas_id, kind, since),
  });
  // 有计划的成片也分开计算落板、当前版本审片与正式交付。图片和文档不套视频门禁。
  const last = progress.steps.at(-1);
  const phase = last && stepPhase(last);
  if (last && (phase === 'video' || phase === 'composite')) {
    const targets = chain ? phaseNodes(chain,chain.at(-1)!,media.nodes)
      : phase === 'composite' ? media.nodes.filter(n => n.id === media.composite?.id)
      : media.nodes.filter(n => n.type === 'video' && n.model !== 'ffmpeg');
    if (targets.length) {
      if (targets.every(hasProduct)) progress.versionKey = progressVersion(targets.map(n => mediaVersion(n, media.nodes)));
      const delivered = last.done;
      last.done = phase === 'composite' ? !!media.composite
        : chain ? targets.length >= (chain.at(-1)?.count ?? 1) && targets.every(hasProduct) : last.done;
      progress.steps.push({id:'deliver', label:'成片核验', action:'抽帧复核当前版本后交付',
        done:delivered && targets.every(n => media.reviewedIds.has(n.id))});
      progress.status = progress.steps.every(s => s.done) ? 'completed' : running ? 'running' : 'pending';
    }
  }
  // 老卡仍可由已创建的实际产物补齐阶段。单纯讨论、确认方向不生成空任务。
  if (!chain && !plan.spec?.steps?.length && !media.nodes.some(n => ['generator', 'video'].includes(n.type))
    && (progress.steps.every(step => step.id === 'output') || /^(?:先|仅|只)?(?:讨论|咨询|聊聊|确认方向|探讨)/.test(plan.context.trim()))) return;
  if (media.cancelled) progress.status = 'cancelled';
  return { progress, ...(scopedSteps && { scopedSteps }), ...(production ? { productionNodes: media.nodes } : { directNodes: media.nodes }),
    composite: media.composite, ...(chain ? { deliveryVersions: deliveryVersions(chain, media.nodes) } : {}) };
}

// 已归档的主计划只提供范围边界。返修与重导仍按新版本独立核验，不能借用旧交付回执。
function followUpProgress(db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean,
  media: ReturnType<typeof taskMedia>, pendingTarget?: CanvasNodeSnapshot): ProgressSnapshot | undefined {
  if (!media.archivedAt) return;
  if (pendingTarget) {
    const progress = pendingVideoProgress(pendingTarget, thread);
    if (progress) return { progress, scopedSteps: singleVideoPlan({
      id: progress.taskId, title: progress.title, context: '', updatedAt: progress.updatedAt,
    }, [pendingTarget], pendingTarget.id) };
  }
  if (!media.followUp?.length) return;
  const single = singleMediaProgress(db, userId, thread, running, media.archivedAt);
  if (single?.singleMedia?.node.type === 'video') return single;
  const nodes = media.followUp;
  const composite = latestComposite(nodes);
  return chainSnapshot(thread, {
    id: 'revision:' + nodes[0].id, title: '视频返修', context: composite ? '拼接成片' : '生成视频',
    spec: { title: '视频返修' }, updatedAt: media.updatedAt,
  }, { ...media, nodes, scopeVideoId: undefined, composite, delivered: composite && media.deliveries.get(composite.id) }, 0, running, false);
}

/** 节点仅供动态上下文使用，不传入 SSE 或历史进度。 */
export function readProgressSnapshot(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean, spec?: TaskSpec, includeReviewNodes = false,
  // 仅供 Agent 恢复摘要使用，在过滤已删节点前收集本任务真实 ID，不改变历史/SSE 进度。
  recordedIds?: Set<string>, pendingTarget?: CanvasNodeSnapshot,
): ProgressSnapshot | undefined {
  try {
    const state = readTaskState(thread.id);
    if (state) {
      const stage = readConversationStageData(db, userId, thread.id);
      const stored = spec || stage.taskSpec;
      const bound = stored?.mode === 'production' && stored.taskId === state.id ? stored : undefined;
      const since = bound?.afterMessageSeq != null ? Math.max(state.createdAt, bound.updatedAt) : state.createdAt;
      const media = taskMedia(db, userId, thread, state.id, since, recordedIds, bound?.afterMessageSeq);
      const followUp = followUpProgress(db, userId, thread, running, media, pendingTarget);
      if (followUp) return followUp;
      const updatedAt = Math.max(state.updatedAt, media.updatedAt, bound?.updatedAt || 0);
      if (displaySteps(bound?.steps)) {
        return chainSnapshot(thread, { id: state.id, context: state.goal, title: state.title, spec: bound, updatedAt },
          media, since, running, true, pendingTarget);
      }
      if (state.preparing && !bound && !media.nodes.length && !state.todos.some(todo => todo.done)) return;
      const progress = projectTaskProgress(state, { running, nodes: media.nodes });
      progress.title = resolveTaskTitle({ title: bound?.title || progress.title, text: state.goal, fallback: '影视作品制作', legacy: true });
      // 无动态计划的静帧任务不要求视频七步。按本任务仍有效的每张图累积回执，换版或重提后重新核验。
      if (legacyDelivery(state.goal || '', media.nodes) === 'images') {
        const images = media.nodes.filter(n => ['generator', 'imageRepairAgent', 'image'].includes(n.type)
          && !n.agentDeprecated && !n.supersededBy && !n.chatUpload);
        const versions = images.map(n => mediaVersion(n));
        const ready = !media.missing && images.length > 0 && images.every((n, i) => {
          const prior = media.deliveries.get(n.id);
          return !n.pending && hasProduct(n) && /^(done|completed|success|generated)$/i.test(String(n.runStatus || ''))
            && (!n.lastCompletedTaskAt || Number(n.lastCompletedTaskAt) >= (media.offeredAt?.get(n.id) ?? since))
            && !(prior?.output === versions[i].output && prior.config !== versions[i].config);
        });
        const review = stage.facts.referenceBatch as { taskId?: string; rows?: { id: string; status: string }[] } | undefined;
        const outstanding = ready ? versions.filter(v => !sameMediaVersion(v, media.deliveries.get(v.id))
          || (review?.taskId === state.id && review.rows?.some(r => r.id === v.id && r.status !== 'ok'))) : [];
        const planned = taskDocumentWritten(thread.id, thread.canvas_id, 'draft', since)
          || taskDocumentWritten(thread.id, thread.canvas_id, 'storyboard', since)
          || state.todos.some(todo => todo.step === 'draft' && todo.done);
        for (const step of progress.steps) {
          if (step.id === 'planning') step.done = planned;
          if (step.id === 'generation') step.done = ready;
          if (step.id === 'delivery') step.done = ready && !outstanding.length;
        }
        progress.status = media.cancelled ? 'cancelled' : progress.steps.every(step => step.done) ? 'completed' : running ? 'running' : 'pending';
        progress.updatedAt = updatedAt;
        return { progress, productionNodes: images, stills: true, deliveryVersions: outstanding };
      }
      // 历史七步投影仍核验真实节点。不可按数组位置猜测生成阶段。
      const generation = progress.steps.find(step => step.id === 'generation');
      if (generation?.done && media.nodes.some(node => ['generator', 'video'].includes(node.type) && !hasProduct(node))) {
        generation.done = false;
        progress.status = running ? 'running' : 'pending';
      }
      const delivery = progress.steps.find(step => step.id === 'delivery');
      if (media.composite) progress.versionKey = progressVersion([media.composite]);
      if (delivery?.done && legacyDelivery(state.goal || '',media.nodes) === 'film') {
        const targets = media.composite ? [media.composite.id] : media.nodes.filter(n => n.type === 'video').map(n => n.id);
        if (!targets.length || !targets.every(id => media.reviewedIds.has(id))) {
          delivery.done = false;
          progress.status = running ? 'running' : 'pending';
        }
      }
      if (media.cancelled) progress.status = 'cancelled';
      progress.updatedAt = updatedAt;
      return { progress, ...(includeReviewNodes || bound ? { productionNodes: media.nodes } : {}) };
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

    // 单段确认沿用直接送审的三步卡，返修后以新成片为目标，不再复活原计划的生成进度。
    if (plan.id.startsWith('plan-video-')) return direct();
    const media = taskMedia(db, userId, thread, plan.id, reply.created_at, recordedIds, reply.seq);
    const followUp = followUpProgress(db, userId, thread, running, media, pendingTarget);
    if (followUp) return followUp;
    const stored = spec || readConversationStageData(db, userId, thread.id).taskSpec;
    return chainSnapshot(thread, {
      id: plan.id, context: plan.context, title: thread.title, updatedAt: media.updatedAt,
      spec: stored?.taskId === plan.id && stored.steps?.length ? stored : plan.specJson ? JSON.parse(plan.specJson) : undefined,
    }, media, reply.created_at, running, false, pendingTarget);
  } catch {
    // 损坏或暂不可读的账本/画布不应中断聊天，也不能将服务端路径透传给客户端。
    return undefined;
  }
}
