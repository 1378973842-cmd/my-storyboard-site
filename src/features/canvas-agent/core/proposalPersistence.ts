import type { ActionProposal, CanvasAction } from '../types';
import { settleBatchProposal } from './proposal';

export type ProposalWriteQueue = Set<string>;

export type ProposalDiskOutcome = {
  status: ActionProposal['status'];
  error: string | null;
  partialSkipped: number | null;
  droppedConnects: number | null;
  reason: string | null;
};

/** 缺省写成 null，重开时原样读回。空错误、缺失的跳过数和缺失的 reason 都是 null。 */
export function diskProposalOutcome(
  proposal: Pick<ActionProposal, 'status' | 'error' | 'partialSkipped' | 'droppedConnects' | 'reason'>,
): ProposalDiskOutcome {
  const skipped = proposal.partialSkipped;
  const reason = proposal.reason;
  const dropped = proposal.droppedConnects;
  return {
    status: proposal.status,
    error: typeof proposal.error === 'string' && proposal.error ? proposal.error : null,
    partialSkipped: typeof skipped === 'number' && Number.isFinite(skipped) ? skipped : null,
    droppedConnects: typeof dropped === 'number' && Number.isFinite(dropped) && dropped > 0
      ? Math.floor(dropped)
      : null,
    reason: typeof reason === 'string' && reason ? reason : null,
  };
}

export function noteUnpersistedProposal(
  changes: number,
  proposal: Pick<ActionProposal, 'id' | 'inLibrary'>,
  queue: ProposalWriteQueue,
): 'hit' | 'skip' | 'queued' {
  if (changes > 0) {
    queue.delete(proposal.id);
    return 'hit';
  }
  if (proposal.inLibrary === false) return 'skip';
  // 竞态窗口 = 用户在 done 之前点了按钮。
  // done 是「assistant 行已插入」的确定信号，
  // 所以 0 行时不猜时机，入队等 done。
  //
  // done 不到的两类：
  // 1. followup 抛错走 catch、await 期间中止
  //    → 本来就没有 proposal 行，不补写是正确的。
  // 2. appendCanvasAgentMessage 已返回、
  //    但 sendEvent(done) 因连接断而抛错，
  //    或客户端在 reader.read() 读到 done 之前
  //    调了 stopStreaming
  //    → 行已在库里，这一侧的 done 分支不会跑，
  //      补写不发生，库里停在 pending，重开被收成 expired。
  //    这是已知且可接受的损失：
  //    断线时客户端无法知道那次插入有没有落成。
  //    不要在这一轮为它做额外补写。
  //
  // 补写必须自己 try/catch：
  // onEvent 是同步调用，抛出会让整次流失败。
  queue.add(proposal.id);
  return 'queued';
}

/**
 * 只有「已经开始落板」的提案才过期：applying 表示客户端报过开始、结果没写回来，
 * 再应用可能重复建节点。纯运行提案仅在签发指纹与原等待作业均核对通过时恢复。
 * pending 表示一次都没开始（applyProposal 先写 applying 再动画布），重开时留着，用户还能点。
 */
export function proposalOnReopen<T extends { status: string; actions?: ReadonlyArray<{ type: string }> }>(
  proposal: T, verifiedRun = false,
): T {
  if (proposal.status === 'applying') return { ...proposal, status: 'expired' };
  if (proposal.status !== 'pending') return proposal;
  const hasStructure = (proposal.actions || []).some((action) => action.type !== 'execute_node_skill');
  return hasStructure || verifiedRun ? proposal : { ...proposal, status: 'expired' };
}

export function deliverProposalDone(
  assistantId: string,
  finishTurn: (id: string) => void,
  flush: () => void,
): void {
  finishTurn(assistantId);
  try {
    flush();
  } catch (error) {
    console.warn('[canvas-agent] proposal 结局补写失败:', error);
  }
}

export function flushProposalWriteQueue(
  queue: ProposalWriteQueue,
  lookup: (id: string) => ActionProposal | undefined,
  persist: (current: ActionProposal) => Promise<number>,
): void {
  const ids = [...queue];
  queue.clear();
  void (async () => {
    for (const id of ids) {
      const current = lookup(id);
      if (!current || current.inLibrary === false) continue;
      await persist(current);
    }
  })().catch((error) => {
    console.warn('[canvas-agent] proposal 结局补写失败:', error);
  });
}

type ApplyBatchResult<T> = {
  skippedCount: number;
  failedExecution?: { nodeId: string; message: string; reason?: string };
  awaitingTask?: boolean;
  choices: T[];
  droppedConnects?: number;
  idMap?: Record<string, string>;
};

export async function runProposalApply<T>(
  proposal: ActionProposal,
  deps: {
    batchApply: (
      actions: CanvasAction[],
      onProgress?: (done: number, total: number) => void,
    ) => Promise<ApplyBatchResult<T>>;
    update: (id: string, patch: Partial<ActionProposal>) => void;
    current: () => ActionProposal | undefined;
    persist: (current: ActionProposal) => Promise<number>;
    queue: ProposalWriteQueue;
  },
  allowRetry = false,
): Promise<{ choices: T[]; idMap?: Record<string, string>; awaitingTask?: boolean } | 'rejected'> {
  if (proposal.status !== 'pending' && !(allowRetry && proposal.status === 'exec_failed')) return 'rejected';
  deps.update(proposal.id, { status: 'applying', error: '' });
  let choices: T[] = [];
  let idMap: Record<string, string> | undefined;
  try {
    const result = await deps.batchApply(proposal.actions, (done, total) => {
      deps.update(proposal.id, { progress: { done, total } });
    });
    choices = result.choices;
    idMap = result.idMap;
    // 等待超时没有生成结论。保留 applying，重开由服务端任务账本对账。
    if (result.awaitingTask && !result.failedExecution) return { choices, idMap, awaitingTask: true };
    const executionCount = proposal.actions.filter((action) => action.type === 'execute_node_skill').length;
    const droppedConnects = Math.max(0, Math.floor(Number(result.droppedConnects) || 0));
    deps.update(
      proposal.id,
      {
        ...settleBatchProposal(executionCount, result.skippedCount, result.failedExecution),
        ...(droppedConnects > 0 ? { droppedConnects } : {}),
      },
    );
  } catch (applyError) {
    deps.update(proposal.id, {
      status: 'failed',
      error: applyError instanceof Error ? applyError.message : String(applyError),
    });
  }
  const current = deps.current();
  if (!current) return { choices, idMap };
  try {
    const changes = await deps.persist(current);
    noteUnpersistedProposal(changes, proposal, deps.queue);
  } catch (error) {
    console.warn('[canvas-agent] proposal 结局写回失败:', error);
    noteUnpersistedProposal(0, proposal, deps.queue);
  }
  return { choices, idMap };
}
