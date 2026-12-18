import type { AgentChatMessage, AgentStoredMessage, CanvasNodeSnapshot } from '../types';
import type { AskAnswer } from './askCard';
import { mediaRunState } from './effectLedger';

export function runApprovalBusy(streaming: boolean, applying: number, saveKind: string): boolean {
  return streaming || applying > 0 || saveKind === 'saving' || saveKind === 'error';
}

/** 追问不替换运行审批。新批次答完后也不能重新显示旧批次。 */
export function pendingAskDock(
  messages: readonly Pick<AgentChatMessage, 'id' | 'asks'>[],
  answers: Record<string, AskAnswer>,
) {
  const newestFirst = [...messages].reverse();
  const latest = newestFirst.find((m) => m.asks?.some((card) =>
    card.mode !== 'approve_run_node' && !answers[`${m.id}:${card.id}`]));
  const questions = (latest?.asks || []).filter((card) =>
    card.mode !== 'approve_run_node' && !answers[`${latest?.id}:${card.id}`]);
  const batch = newestFirst.find((m) => m.asks?.some((card) => card.mode === 'approve_run_node'));
  const approvals = (batch?.asks || []).filter((card) =>
    card.mode === 'approve_run_node' && !answers[`${batch?.id}:${card.id}`]);
  return {
    questionId: latest?.id || '', questions, showComposer: !questions.length,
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
  if (proposalStatus === 'discarded') return true;
  const ids = [...new Set(targetIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return true;
  const liveNodes = ids
    .map((id) => nodes.find((node) => String(node.id || '') === id))
    .filter((node): node is CanvasNodeSnapshot => Boolean(node));
  if (!liveNodes.length) return true;
  return phase === 'restore' && liveNodes.every((node) => nodeAlreadyRunForApproval(node));
}
