import type { AgentStoredMessage, CanvasNodeSnapshot } from '../types';
import { mediaRunState } from './effectLedger';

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
 * - 或仍存活的节点都已进入 running / generated，画布上已无可待运行目标。
 */
export function shouldAutoExpireRunApproval(
  nodes: readonly CanvasNodeSnapshot[],
  targetIds: readonly string[],
  proposalStatus?: string | null,
): boolean {
  if (proposalStatus === 'discarded') return true;
  const ids = [...new Set(targetIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return true;
  const liveNodes = ids
    .map((id) => nodes.find((node) => String(node.id || '') === id))
    .filter((node): node is CanvasNodeSnapshot => Boolean(node));
  if (!liveNodes.length) return true;
  return liveNodes.every((node) => nodeAlreadyRunForApproval(node));
}
