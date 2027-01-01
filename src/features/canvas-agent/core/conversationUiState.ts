import type { AgentChatMessage, AgentStoredMessage, AgentToolLog, AgentTraceBlock, CanvasAgentStreamEvent, CanvasNodeSnapshot, TaskProgress } from '../types';
import type { AskAnswer } from './askCard';
import { deliveredVersions, mediaRunState } from './effectLedger';

function isHiddenUserMessage(message: AgentChatMessage): boolean {
  const text = message.content.trim();
  return Boolean(message.askAnswer || message.askAnswers?.length || text.startsWith('[[自动]]')
    || text === '（继续）' || (!text && !message.skillLabel));
}

/** 过程段照常显示，只有最后一段非空助手正文承载操作栏。 */
export function primaryActionPartId(parts: readonly AgentChatMessage[]): string | undefined {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.role === 'assistant' && part.content.trim()) return part.id;
  }
}

/** 与显示分组共用用户消息边界，重试不能把自动通知或答卡当成新指令。 */
export function findRetrySourceMessage<T extends AgentChatMessage>(messages: readonly T[], assistantIndex: number): T | undefined {
  if (messages[assistantIndex]?.role !== 'assistant') return;
  for (let i = assistantIndex - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'user' && !isHiddenUserMessage(message)) return message;
  }
}

/** 只改变显示分段。确认/审批记录仍由原消息 ID 寻址，自动唤醒不切断当前回复。 */
export function buildDisplayTurns<T extends AgentChatMessage>(messages: readonly T[]) {
  const turns: Array<{ head: T; parts: T[] }> = [];
  for (const message of messages) {
    if (message.role === 'user' && isHiddenUserMessage(message)) continue;
    const previous = turns.at(-1);
    if (message.role === 'assistant' && previous?.head.role === 'assistant') {
      previous.parts.push(message);
    } else {
      turns.push({ head: message, parts: [message] });
    }
  }
  return turns;
}

// 任务 ID 用于寻址，成片版本用于区分同节点的多次交付。
export function progressCardKey(progress: TaskProgress) {
  return JSON.stringify([progress.taskId, progress.versionKey]);
}

export function mergeTaskProgress(current?: TaskProgress, incoming?: TaskProgress) {
  if (!incoming || !incoming.steps.length) return current;
  // 同一版本也可能从执行中进入等待审批，允许等时间戳的状态收口。
  if (current && incoming.updatedAt < current.updatedAt) return current;
  if (current && progressCardKey(current) === progressCardKey(incoming) && current.updatedAt === incoming.updatedAt
    && current.status === incoming.status && current.title === incoming.title
    && JSON.stringify(current.steps) === JSON.stringify(incoming.steps)) return current;
  return incoming;
}

export type ProgressCard = { messageId: string; progress: TaskProgress };

/** 活跃卡随回复下移。取消是独立的历史记录，同一节点重新送审时另起一张。 */
export function placeProgress(cards: ProgressCard[], messageId: string, incoming: TaskProgress) {
  if (!messageId || !incoming.steps.length) return cards;
  const key = progressCardKey(incoming);
  const previous = cards.find(card => card.progress.status !== 'cancelled' && progressCardKey(card.progress) === key);
  if (incoming.status === 'cancelled' && !previous && cards.some(card =>
    card.progress.status === 'cancelled' && card.progress.taskId === incoming.taskId)) return cards;
  const progress = mergeTaskProgress(previous?.progress, incoming);
  if (!progress || (previous && incoming.updatedAt < previous.progress.updatedAt)) return cards;
  const archived = progress.status === 'completed' && previous?.progress.status === 'completed';
  const anchor = archived ? previous.messageId : messageId;
  if (progress === previous?.progress && previous.messageId === anchor) return cards;
  return [...cards.filter(card => card !== previous && (card.progress.status === 'completed' || card.progress.status === 'cancelled')),
    { messageId: anchor, progress }];
}

/** 已归档的旧任务只作展示。当前任务必须使用重新核验的投影，不能靠历史快照复活旧交付。 */
export function restoreProgressCards(messages: AgentStoredMessage[], current?: TaskProgress): ProgressCard[] {
  const assistants = messages.filter(message => message.role === 'assistant');
  const archived = new Map<string, ProgressCard>();
  for (const message of assistants) {
    const cancelled = message.metadata?.cancelledProgress;
    if (cancelled?.status === 'cancelled' && cancelled.steps?.length) {
      archived.set('cancelled:' + message.id, { messageId: message.id, progress: cancelled });
    }
    const saved = message.metadata?.completedProgress;
    if (saved?.status !== 'completed' || !saved.steps?.length) continue;
    // 旧卡尚无版本字段，只有同条消息已保存的正式视频回执可以补齐，不能猜成当前版本。
    const legacy = !saved.versionKey && saved.steps.some(s => s.id === 'video' || s.id === 'composite')
      ? deliveredVersions(message.metadata).find(v => saved.taskId === 'direct:' + v.id) : undefined;
    const progress = legacy ? { ...saved, versionKey: legacy.output + ':' + legacy.config } : saved;
    const key = progressCardKey(progress);
    if (!archived.has(key)) archived.set(key, { messageId: message.id, progress });
  }
  const anchor = current && archived.get(progressCardKey(current))?.messageId;
  if (current) archived.delete(progressCardKey(current));
  const cards = [...archived.values()];
  if (!current) return cards;
  if (current.status !== 'completed') return placeProgress(cards, assistants.at(-1)?.id || '', current);
  const id = current.taskId.startsWith('direct:') ? current.taskId.slice(7) : '';
  const latest = [...assistants].reverse();
  const owner = anchor || latest.find(({ metadata: m }) => id
    ? m?.deliveredMediaIds?.includes(id)
    : m?.asks?.some(card => card.id === current.taskId))?.id
    || latest.find(m => m.created_at <= current.updatedAt)?.id || latest[0]?.id;
  return owner ? placeProgress(cards, owner, current) : cards;
}

export function progressStatus(progress: TaskProgress, running: boolean): TaskProgress['status'] {
  if (progress.status === 'cancelled') return 'cancelled';
  return progress.steps.every(step => step.done) ? 'completed' : running ? 'running' : 'pending';
}

const ARTIFACT_TITLES: Record<string, string> = {
  draft: '创作稿', anchors: '锚点集', storyboard: '分镜表', index: '画布索引', refs: '参考与约束',
};

export function artifactTitle(kind: string): string {
  return Object.hasOwn(ARTIFACT_TITLES, kind) ? ARTIFACT_TITLES[kind] : '创作文本';
}

export function savedArtifactCards(logs: readonly Pick<AgentToolLog, 'state' | 'label'>[]) {
  const cards = new Map<string, { path: string; label: string; chars: string }>();
  for (const log of logs) {
    if (log.state !== 'done') continue;
    const match = /已写入\s+([a-z]+)\.md(?:（(\d+) 字）)?/.exec(log.label);
    if (!match) continue;
    const path = `${match[1]}.md`;
    cards.set(path, { path, label: artifactTitle(match[1]), chars: match[2] || '' });
  }
  return [...cards.values()];
}

export function approvalOutcomeLabel(selected: readonly string[]): string {
  if (selected.includes('已手动运行') || selected.includes('已在画布手动运行')) return '已手动运行';
  if (selected.includes('已过期')) return '已过期';
  if (selected.includes('拒绝')) return '已拒绝';
  if (selected.includes('先改提示词')) return '已退回修改';
  if (selected.includes('批准')) return '已批准';
  return '已结束';
}

export type ExecutionTrace = Pick<AgentChatMessage, 'content' | 'toolLogs' | 'traceBlocks'>;
type TraceEvent = Extract<CanvasAgentStreamEvent, { type: 'delta' | 'tool' | 'done' | 'error' | 'ask' | 'proposal' }>;

function updateStep(logs: AgentToolLog[], log: AgentToolLog) {
  const at = logs.findIndex((item) => item.id === log.id);
  if (at < 0) return log.state === 'dismissed' ? logs : [...logs, log];
  if (logs[at].state === 'done' && log.state !== 'done') return logs;
  if (log.state === 'dismissed') return logs.filter((_, i) => i !== at);
  return logs.map((item, i) => i === at ? { ...item, ...log } : item);
}

/** 服务端写库和面板共用同一顺序。文本先流入正文，出现工具时才判定为该轮过场白。 */
export function advanceExecutionTrace(state: ExecutionTrace, event: TraceEvent): ExecutionTrace {
  const blocks = state.traceBlocks || [];
  const tail = blocks.at(-1);
  if (event.type === 'delta') {
    // 某些供应商在工具参数之后还会吐出本轮文字。
    if (tail?.type === 'tools' && event.round === tail.round) {
      const before = blocks.at(-2);
      const hasText = before?.type === 'text';
      const text = (hasText ? before.text : '') + event.text;
      if (!text.trim()) return state;
      return { ...state, traceBlocks: [...blocks.slice(0, hasText ? -2 : -1), { type: 'text', text }, tail] };
    }
    return { ...state, content: state.content + event.text };
  }
  if (event.type === 'tool' && !event.round) {
    return { ...state, toolLogs: updateStep(state.toolLogs || [], event.log) };
  }
  let content = state.content;
  let traceBlocks: AgentTraceBlock[];
  if (event.type === 'tool') {
    const round = event.round!;
    const index = blocks.findIndex((b) => b.type === 'tools' && b.round === round);
    if (index < 0) {
      if (event.log.state === 'dismissed') return state;
      traceBlocks = [...blocks];
      if (content.trim()) traceBlocks.push({ type: 'text', text: content.trim() });
      traceBlocks.push({ type: 'tools', round, toolLogs: [event.log] });
      content = '';
    } else {
      traceBlocks = blocks.map((b, i) => i === index && b.type === 'tools'
        ? { ...b, toolLogs: updateStep(b.toolLogs, event.log) } : b);
    }
  } else {
    const submitted = (event.type === 'ask' && event.asks.some(card => card.mode === 'approve_run_node'))
      || (event.type === 'proposal' && event.proposal.actions.some(action => action.type === 'execute_node_skill'));
    if (event.type === 'proposal' && !submitted) return state;
    const settle = (log: AgentToolLog): AgentToolLog => {
      if (submitted && log.name === 'trigger_skill_execution' && (log.state === 'queued' || log.state === 'running')) {
        return { ...log, state: 'done', label: '提交节点运行审批' };
      }
      if (event.type === 'proposal' || log.state !== 'running') return log;
      if (event.type === 'ask' && log.name === 'ask_user') {
        return { ...log, state: 'done', label: '已发起询问' };
      }
      return { ...log, state: 'failed', label: '未收到执行结果' };
    };
    if (event.type === 'done' && event.content != null) content = event.content;
    if (!blocks.length) return { ...state, content, toolLogs: state.toolLogs?.map(settle) };
    traceBlocks = blocks.flatMap<AgentTraceBlock>((b, i) => {
      if (b.type === 'tools') return b.toolLogs.length ? [{ ...b, toolLogs: b.toolLogs.map(settle) }] : [];
      const next = blocks[i + 1];
      if (event.type === 'done' && content.trim() === b.text.trim() && next?.type === 'tools'
        && next.toolLogs.some(log => log.name === 'trigger_skill_execution' && log.state === 'done')) return [];
      return [b];
    });
  }
  return { ...state, content, traceBlocks, toolLogs: traceBlocks.flatMap((b) => b.type === 'tools' ? b.toolLogs : []) };
}

export function executionBlocks(message: ExecutionTrace): AgentTraceBlock[] {
  if (!message.traceBlocks?.length) {
    return message.toolLogs?.length ? [{ type: 'tools', round: 0, toolLogs: message.toolLogs }] : [];
  }
  // 只归并展示副本，沿用首轮 round 作为折叠树的稳定 key。
  const visible: AgentTraceBlock[] = [];
  const stepIds = new Set<string>();
  for (const block of message.traceBlocks) {
    if (block.type === 'text') {
      if (block.text.trim()) visible.push(block);
      continue;
    }
    if (!block.toolLogs.length) continue;
    let group = visible.at(-1);
    if (group?.type !== 'tools') {
      stepIds.clear();
      group = { ...block, toolLogs: [] };
      visible.push(group);
    }
    // 工具 ID 可能跨轮复用，避免步骤列表按 ID 去重时吞掉另一轮的图片。
    for (const log of block.toolLogs) {
      let id = log.id;
      while (stepIds.has(id)) id = `${block.round}:${id}`;
      stepIds.add(id);
      group.toolLogs.push(id === log.id ? log : { ...log, id });
    }
  }
  return visible;
}

/** 收口文案有时会把先前的说明原样拼在开头。只移除明确重复的段落。 */
export function finalTraceContent(text: string, blocks: AgentTraceBlock[] = []) {
  let result = text.trim();
  for (const block of blocks) {
    if (block.type !== 'text') continue;
    const lead = block.text.trim();
    if (result === lead || result.startsWith(lead + '\n')) result = result.slice(lead.length).trimStart();
  }
  return result;
}

/** 等待节点可预览，仅影响挂载。超时不解除画布同步锁，也不替代真实审批凭据。 */
export function waitForApprovalPreview(ready: Promise<void>, reveal: () => void, timeoutMs = 1400) {
  let active = true;
  const finish = () => {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    reveal();
  };
  const timer = setTimeout(finish, timeoutMs);
  void ready.then(finish, finish);
  return () => { active = false; clearTimeout(timer); };
}

export function runApprovalBusy(streaming: boolean, applying: number, saveState: string): boolean {
  return streaming || applying > 0 || saveState !== 'clean';
}

export function composerPlaceholder(streaming: boolean, mediaRunning: boolean): string {
  if (streaming) return 'Agent 思考中，输入内容将自动排队发送…';
  if (mediaRunning) return '后台生成中，可随时插话补充要求，或 @ 引用节点';
  return '开始你的创作，或者 @ 引用工作流/节点/资源';
}

export function nextPanelSend(state: {
  streaming: boolean; stopping: boolean; manualStop: boolean; priority: boolean; queued: number;
}) {
  if (state.streaming || state.stopping || state.manualStop) return 'wait';
  if (state.priority) return 'priority';
  return state.queued ? 'queue' : 'wake';
}

export function isConversationBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ('status' in error || 'code' in error) {
    return 'status' in error && error.status === 409 && 'code' in error && error.code === 'CONVERSATION_BUSY';
  }
  // agentService 当前只将响应的 error 字段交给 Error，U11a 的 error 与 code 同值。
  return error instanceof Error && error.message === 'CONVERSATION_BUSY';
}

export type BusyRetry = { attempts: number; retryAt: number | null };

export function nextBusyRetry(previous: BusyRetry | undefined, now: number): BusyRetry {
  const attempts = (previous?.attempts ?? 0) + 1;
  const delay = [1000, 2000, 4000, 8000, 16000][attempts - 1];
  return { attempts, retryAt: delay ? now + delay : null };
}

/** 立即发送与忙碌重试都保留消息身份，其余队列项的顺序不变。 */
export function firstInQueue<T extends { id: string }>(queue: readonly T[], item: T): T[] {
  return [item, ...queue.filter(other => other.id !== item.id)];
}

/** 追问不替换运行审批。新批次答完后也不能重新显示旧批次。 */
export function pendingAskDock(
  messages: readonly Pick<AgentChatMessage, 'id' | 'asks'>[],
  answers: Record<string, AskAnswer>,
) {
  const newestFirst = [...messages].reverse();
  const latest = newestFirst.find((m) => m.asks?.some(card => card.mode !== 'approve_run_node'));
  const unanswered = (latest?.asks || []).filter(card => !answers[`${latest?.id}:${card.id}`]);
  const plan = unanswered.find(card => card.mode === 'plan');
  const questions = unanswered.filter(card => card.mode === 'single' || card.mode === 'multiple' || card.mode === 'upload' || card.mode === 'text');
  const batch = newestFirst.find((m) => m.asks?.some((card) => card.mode === 'approve_run_node'));
  const approvals = (batch?.asks || []).filter((card) =>
    card.mode === 'approve_run_node' && !answers[`${batch?.id}:${card.id}`]);
  return {
    questionId: latest?.id || '', questions, plan, showComposer: !questions.length && !plan,
    approvalId: batch?.id || '', approvals,
    nodeCount: new Set(approvals.flatMap((card) => card.node_keys || [])).size,
  };
}

/**
 * 只认当前会话最后一条消息的错误。
 * 历史失败之后的用户消息或成功助手消息会把旧红框压掉；
 * 不反向扫描，避免刷新时把已过期的错误重新挂到底部。
 */
export function latestActiveConversationError(
  messages: readonly AgentStoredMessage[],
): string {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return '';
  return String(last.metadata?.error || '').trim();
}

export function nodeAlreadyRunForApproval(
  node: CanvasNodeSnapshot | undefined,
): boolean {
  if (!node) return false;
  return mediaRunState(node) === 'generated'
    || String(node.runStatus || '') === 'running'
    || Boolean(node.running);
}

/**
 * 审批卡是否应该被本地收起为「已过期」。
 * 不触发运行或 LLM：
 * - proposal 已 discarded；
 * - 所有目标节点都已删除；
 * - 重开历史时，仍存活的节点都已进入 running / generated。
 * 当前挂起的卡不因已有产物被自动收起，批准时再检查是否已运行。
 */
export function shouldAutoExpireRunApproval(
  nodes: readonly CanvasNodeSnapshot[],
  targetIds: readonly string[],
  proposalStatus?: string | null,
  phase: 'restore' | 'live' = 'restore',
): boolean {
  if (proposalStatus === 'discarded' || proposalStatus === 'expired'
    || (phase === 'restore' && proposalStatus === 'exec_failed')) return true;
  const ids = [...new Set(targetIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return true;
  const liveNodes = ids
    .map((id) => nodes.find((node) => String(node.id || '') === id))
    .filter((node): node is CanvasNodeSnapshot => Boolean(node));
  if (!liveNodes.length) return true;
  return phase === 'restore' && liveNodes.every((node) => nodeAlreadyRunForApproval(node));
}
