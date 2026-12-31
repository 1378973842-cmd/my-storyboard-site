import type { ActionProposal, CanvasNodeSnapshot, ProposalStatus } from '../types';
import { nodeLifecycle } from '../core/operatingModel';
import { mediaRunState } from '../core/effectLedger';
import { runNodeIdsOf } from '../core/jobPlan';

// 仅重试仍可运行的真实节点。结构操作、已生成或仍在处理的付费任务不能再放行。
export function retryRunActions(
  proposal: Pick<ActionProposal, 'actions' | 'idMap'>, nodes: readonly CanvasNodeSnapshot[],
  sessionIds: Record<string, string>,
) {
  const ids = runNodeIdsOf(proposal.actions).map(id => proposal.idMap?.[id] || sessionIds[id] || id);
  return [...new Set(ids)].flatMap(nodeId => {
    const node = nodes.find(n => n.id === nodeId);
    if (!node || node.locked || node.supersededBy || node.running || nodeLifecycle(node) === 'discarded'
      || /^(done|running|processing|pending|queued)$/i.test(String(node.runStatus))
      || mediaRunState(node) === 'generated') return [];
    return [{ type: 'execute_node_skill' as const, nodeId }];
  });
}

/**
 * 停靠面板：top 72 + bottom 16 + 顶栏 58 + 输入区 124 + 消息区内边距 50 = 320。
 * 消息区可视高度 = 100vh - 320。
 * 展开的待确认卡片约 183px（内边距 32 + 角标行 26 + 一行摘要 39 + 一行动作 16 + 按钮 52 + 卡片间距 18）。
 * 宽于 720px 时面板仍是右侧整列。1366×768 这种短窗口里可视约 448px：
 * 2×183 = 366 放得下，3×183 = 549 放不下。所以第一、二档默认展开最多 2 张。
 */
export const PROPOSAL_OPEN_CAP = 2;

const DISPLAY_TIER: Record<ProposalStatus, number> = {
  pending: 0,
  applying: 0,
  exec_failed: 1,
  partial: 1,
  failed: 1,
  applied: 2,
  expired: 2,
  discarded: 2,
};

export function proposalTimelineStep(status: ProposalStatus, count: number) {
  const labels: Record<ProposalStatus, string> = {
    pending: '待确认', applying: '执行中', applied: '已应用', partial: '部分完成',
    discarded: '已丢弃', expired: '已过期', exec_failed: '执行失败', failed: '失败',
  };
  const state = status === 'pending' || status === 'applying' ? 'active' as const
    : status === 'failed' || status === 'exec_failed' ? 'failed' as const : 'done' as const;
  return { label: '提案 ' + count + ' 项 · ' + labels[status], state };
}

export function proposalDisplayTier(status: ProposalStatus): number {
  return DISPLAY_TIER[status];
}

export function sortProposalsForDisplay<T extends { status: ProposalStatus; createdAt: number }>(
  items: readonly T[],
): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const tier = proposalDisplayTier(a.item.status) - proposalDisplayTier(b.item.status);
      if (tier) return tier;
      if (a.item.createdAt !== b.item.createdAt) return b.item.createdAt - a.item.createdAt;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

/** 仅整理展示文本，原始错误仍供排查和反馈使用。 */
export function proposalFailure(error = '') {
  const parts = error.replace(/^\s*(?:[\w.-]+\s*)?(?:任务失败|生成失败|执行失败|请求失败|error)\s*(?:\[[^\]\n]+\])?\s*[:：]\s*/i, '')
    .split(/[|\r\n]+/).map(part => part.trim()).filter(Boolean);
  const line = parts.find(part => /\p{Script=Han}/u.test(part)) || parts[0] || '未收到详细错误信息';
  const summary = line.replace(/^[^\p{Script=Han}]+[.!?]\s+(?=\p{Script=Han})/u, '').replace(/\s+/g, ' ');
  return { summary: summary.length > 100 ? summary.slice(0, 99) + '…' : summary, detail: error };
}

/** tier12Index 是排序后、第一和第二档里的序号，从 0 起。第三档永远默认收起。 */
export function proposalDefaultOpen(status: ProposalStatus, tier12Index: number): boolean {
  return proposalDisplayTier(status) < 2 && tier12Index < PROPOSAL_OPEN_CAP;
}

export function proposalTimeLabel(createdAt: number): string {
  if (!createdAt) return '';
  const date = new Date(createdAt);
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${hour}:${minute}`;
}
