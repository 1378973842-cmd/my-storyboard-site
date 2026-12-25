import type Database from 'better-sqlite3';
import type { CanvasNodeSnapshot, TaskProgress, TaskProgressStep } from '../types.js';
import { mediaOutputUrls, mediaRunState } from '../core/effectLedger.js';
import { normalizePlanSpec, planDisplayTitle, parseAskAnswer, parseAskAnswers, type AskCard } from '../core/askCard.js';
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
export function projectPlanProgress(plan: Plan, nodes: CanvasNodeSnapshot[], running: boolean): TaskProgress {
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
  const outputs = active.filter(node => node.type === 'video' && node.model === 'ffmpeg');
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
      done: outputs.some(node => node.runStatus === 'done' && hasProduct(node)) });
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
function taskMedia(db: InstanceType<typeof Database>, userId: string, thread: Thread, since: number) {
  const rows = db.prepare(`
    SELECT json_extract(metadata_json,'$.createdMediaIds') AS created, json_extract(metadata_json,'$.asks') AS asks
    FROM canvas_agent_messages WHERE user_id=? AND conversation_id=? AND role='assistant' AND created_at>=?
  `).all(userId, thread.id, since) as Array<{ created?: string; asks?: string }>;
  const ids = new Set<string>();
  for (const row of rows) {
    for (const id of JSON.parse(row.created || '[]')) ids.add(id);
    for (const card of JSON.parse(row.asks || '[]')) {
      if (card.mode === 'approve_run_node') for (const id of card.node_keys || []) ids.add(id);
    }
  }
  if (!ids.size) return { nodes: [], updatedAt: since };
  const snapshot = readCanvasSnapshot(thread.canvas_id, false, { userId });
  const nodes = (snapshot.nodes as CanvasNodeSnapshot[]).filter(node => ids.has(node.id) && !node.deprecated)
    .map(node => Number(node.lastCompletedTaskAt) < since && node.lastCompletedTaskAt
      ? { ...node, agentStale: true } : node);
  return { nodes, updatedAt: Math.max(since, snapshot.updated_at) };
}

/** 会话已由入口校验归属。历史与 SSE 共用同一只读投影，不调用恢复或建账本操作。 */
export function readConversationProgress(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean,
): TaskProgress | undefined {
  return readProgressSnapshot(db, userId, thread, running)?.progress;
}

type ProgressSnapshot = {
  progress: TaskProgress;
  directNodes?: CanvasNodeSnapshot[];
  productionNodes?: CanvasNodeSnapshot[];
};

/** 节点仅供动态上下文使用，不传入 SSE 或历史进度。 */
export function readProgressSnapshot(
  db: InstanceType<typeof Database>, userId: string, thread: Thread, running: boolean, spec?: TaskSpec, includeReviewNodes = false,
): ProgressSnapshot | undefined {
  try {
    const state = readTaskState(thread.id);
    if (state) {
      const progress = projectTaskProgress(state, { running });
      const needNodes = includeReviewNodes || spec?.taskId === state.id;
      if (!progress.steps[1].done && !needNodes) return { progress };
      // 账本的完成标记不能覆盖已知的失败或仍在排队的节点。仅修正投影，不改账本。
      const media = taskMedia(db, userId, thread, state.createdAt);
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
    if (!plan?.id || !plan.context) return;
    const reply = db.prepare(
      "SELECT rowid AS seq, metadata_json, created_at FROM canvas_agent_messages " +
      "WHERE user_id=? AND conversation_id=? AND role='user' AND rowid>? ORDER BY rowid LIMIT 1",
    ).get(userId, thread.id, plan.seq) as { seq: number; metadata_json: string; created_at: number } | undefined;
    if (!reply) return;
    const meta = JSON.parse(reply.metadata_json);
    const answer = parseAskAnswer(meta.askAnswer) || parseAskAnswers(meta.askAnswers)[0];
    if (answer?.mode !== 'plan' || answer.cardId !== plan.id || answer.selected[0] !== '同意开始') return;

    const { nodes, updatedAt } = taskMedia(db, userId, thread, reply.created_at);
    const progress = projectPlanProgress({
      id: plan.id, context: plan.context, title: thread.title, updatedAt,
      spec: plan.specJson ? JSON.parse(plan.specJson) : undefined,
    }, nodes, running);
    return { progress, directNodes: nodes };
  } catch {
    // 损坏或暂不可读的账本/画布不应中断聊天，也不能将服务端路径透传给客户端。
    return undefined;
  }
}
