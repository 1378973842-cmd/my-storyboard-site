import { compactCanvasIndex } from './canvasSelection';
import { serializeCanvasContext, visionImageUrlsForTurn } from './contextSerializer';
import { mediaRunState } from './effectLedger';
import type {
  AgentChatMessage,
  CanvasAgentStreamEvent,
  CanvasSnapshot,
} from '../types';

export type AgentStreamRequest = {
  message: string;
  messages: AgentChatMessage[];
  snapshot: CanvasSnapshot;
  model?: string;
  conversationId?: string;
  playbookId?: string;
  mode?: 'auto' | 'confirm';
  approvalMode?: 'manual' | 'auto';
  preferredModel?: string;
  attachments?: Array<{ url: string; media: 'image' | 'video' }>;
  citedNodeIds?: readonly string[];
  askAnswer?: AgentChatMessage['askAnswer'];
  watchingNodeIds?: string[];
  askBinding?: { jobId: string; turnId: string };
  askAnswers?: AgentChatMessage['askAnswers'];
  continueJobId?: string;
  regenerate?: boolean;
  cancelMarker?: { reason: 'user' };
  signal?: AbortSignal;
  onEvent: (event: CanvasAgentStreamEvent) => void;
};

// 同毫秒按产生顺序合并，重开时 historySeq 对应数据库返回的行序。
export function buildChronologicalHistory<T extends AgentChatMessage & { historySeq: number }>(
  messages: readonly T[],
  askHistory: readonly T[],
): T[] {
  return [...messages, ...askHistory].sort((a, b) => a.createdAt - b.createdAt || a.historySeq - b.historySeq);
}

function parseEvent(raw: string): CanvasAgentStreamEvent | null {
  try {
    return JSON.parse(raw) as CanvasAgentStreamEvent;
  } catch {
    return null;
  }
}

export async function streamCanvasAgent(request: AgentStreamRequest): Promise<void> {
  // 只允许本轮消息中明确引用的节点带图；历史轮次的 citedNodeIds 不得延续成大图上下文。
  request = {
    ...request,
    citedNodeIds: (request.citedNodeIds || []).filter((id) => request.message.includes(id)),
  };
  // 批准只需登记任务，不发送整张画布与聊天历史；小请求可在刷新时继续送达。
  const approval = request.askAnswer?.mode === 'approve_run_node'
    && request.askAnswer.selected[0] === '批准' && Array.isArray(request.watchingNodeIds);
  const response = await fetch('/api/canvas-agent/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    keepalive: approval,
    body: JSON.stringify(approval ? {
      canvasId: request.snapshot.canvasId,
      conversationId: request.conversationId,
      askBinding: request.askBinding,
      model: request.model,
      playbookId: request.playbookId,
      askAnswer: request.askAnswer,
      watchingNodeIds: request.watchingNodeIds,
    } : {
      message: request.message,
      model: request.model,
      canvasId: request.snapshot.canvasId,
      conversationId: request.conversationId,
      askBinding: request.askBinding,
      playbookId: request.playbookId,
      mode: request.mode,
      ...(request.approvalMode ? { approvalMode: request.approvalMode } : {}),
      ...(request.preferredModel ? { preferredModel: request.preferredModel } : {}),
      context: serializeCanvasContext(request.snapshot),
      selectedNodeIds: request.snapshot.selectedNodeIds || [],
      canvasIndex: compactCanvasIndex(request.snapshot.nodes as unknown as Array<Record<string, unknown>>),
      visionImages: visionImageUrlsForTurn(request.snapshot, request.message, request.citedNodeIds)
        .concat((request.attachments || []).filter((item) => item.media === 'image').map((item) => item.url)),
      runStates: Object.fromEntries(request.snapshot.nodes.map((node) => [node.id, mediaRunState(node)])),
      messages: request.messages.map(({ id, role, content, askAnswer, askAnswers }) => ({
        id, role,
        content: askAnswer || askAnswers?.length ? '' : content,
        ...(askAnswers?.length ? { askAnswers } : askAnswer ? { askAnswer } : {}),
      })),
      ...(request.askAnswers?.length
        ? { askAnswers: request.askAnswers }
        : request.askAnswer ? { askAnswer: request.askAnswer } : {}),
      ...(request.continueJobId ? { continueJobId: request.continueJobId } : {}),
      ...(request.regenerate ? { regenerate: true } : {}),
      ...(request.cancelMarker ? { cancelMarker: request.cancelMarker } : {}),
    }),
    signal: approval ? undefined : request.signal,
  });
  if (!response.ok || !response.body) {
    let error = `Agent 请求失败 (${response.status})`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) error = data.error;
    } catch {
      // Keep the status fallback.
    }
    throw new Error(error);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const consume = (block: string) => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim()).join('\n');
    const event = parseEvent(data);
    if (event) request.onEvent(event);
    return event?.type === 'done' || event?.type === 'error';
  };
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      if (blocks.some(consume)) return;
      if (!done) continue;
      if (buffer.trim() && consume(buffer)) return;
      request.signal?.throwIfAborted();
      const error = '连接意外中断，未收到本轮结果。请刷新核对进度后重试。';
      request.onEvent({ type: 'error', error });
      throw new Error(error);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** 用户主动取消这一轮。走显式接口，不能用连接断开代替：刷新、断网也会断连接。 */
export async function cancelAgentTurn(conversationId: string, target: { jobId: string; turnId: string }): Promise<void> {
  if (!conversationId || !target.jobId || !target.turnId) return;
  const response = await fetch(`/api/canvas-agent/conversations/${encodeURIComponent(conversationId)}/cancel`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(target),
  });
  if (!response.ok) {
    throw new Error(`取消留痕失败 (${response.status})`);
  }
}
