import type { LlmFinishReason, LlmStreamCallbacks, LlmUsageSnapshot } from './types.js';

type PendingToolCall = {
  index: number;
  id?: string;
  name?: string;
  arguments: string;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : '';
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 归一化 OpenAI Responses API 与 Chat Completions 的 usage 形状（含 cached tokens 映射）。 */
export function normalizeResponsesUsage(
  usage: Record<string, unknown> | undefined,
): LlmUsageSnapshot | undefined {
  if (!usage) return undefined;
  const inputDetails = asRecord(usage.input_tokens_details);
  const promptDetails = asRecord(usage.prompt_tokens_details);
  const promptTokens = asNumber(usage.prompt_tokens) ?? asNumber(usage.input_tokens);
  const completionTokens = asNumber(usage.completion_tokens) ?? asNumber(usage.output_tokens);
  const totalTokens = asNumber(usage.total_tokens) ?? (
    promptTokens !== undefined && completionTokens !== undefined
      ? promptTokens + completionTokens
      : undefined
  );
  const cachedTokens =
    asNumber(inputDetails?.cached_tokens)
    ?? asNumber(promptDetails?.cached_tokens)
    ?? asNumber(usage.cache_read_input_tokens);
  const cacheCreationTokens =
    asNumber(usage.cache_creation_input_tokens)
    ?? asNumber(promptDetails?.cache_creation_input_tokens);

  const normalized: LlmUsageSnapshot = {
    ...usage,
    ...(promptTokens !== undefined ? { prompt_tokens: promptTokens } : {}),
    ...(completionTokens !== undefined ? { completion_tokens: completionTokens } : {}),
    ...(totalTokens !== undefined ? { total_tokens: totalTokens } : {}),
  };

  if (cachedTokens !== undefined) {
    normalized.cache_read_input_tokens = cachedTokens;
    normalized.prompt_tokens_details = {
      ...(promptDetails || {}),
      cached_tokens: cachedTokens,
      ...(cacheCreationTokens !== undefined ? { cache_creation_input_tokens: cacheCreationTokens } : {}),
    };
  } else if (cacheCreationTokens !== undefined && promptDetails) {
    normalized.prompt_tokens_details = {
      ...promptDetails,
      cache_creation_input_tokens: cacheCreationTokens,
    };
  }

  return normalized;
}

function extractFallbackOutput(data: Record<string, unknown>): {
  text: string;
  reasoning: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
} {
  const output = Array.isArray(data.output) ? (data.output as Array<Record<string, unknown>>) : [];
  let text = '';
  let reasoning = '';
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];

  for (const item of output) {
    if (item?.type === 'function_call') {
      const callId = String(item.call_id || item.id || `call-${toolCalls.length}`);
      const name = String(item.name || '').trim();
      toolCalls.push({
        id: callId,
        name,
        arguments: typeof item.arguments === 'string'
          ? item.arguments
          : JSON.stringify(item.arguments ?? null),
      });
      continue;
    }
    if (item?.type === 'reasoning') {
      if (typeof item.summary === 'string') {
        reasoning += item.summary;
      } else if (Array.isArray(item.summary)) {
        for (const part of item.summary as Array<unknown>) {
          if (typeof part === 'string') {
            reasoning += part;
          } else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
            reasoning += String((part as { text: string }).text);
          }
        }
      }
      continue;
    }
    const content = Array.isArray(item?.content) ? (item.content as Array<Record<string, unknown>>) : [];
    for (const part of content) {
      if (typeof part?.text === 'string' && (part.type === 'output_text' || part.type === 'text')) {
        text += part.text;
      }
    }
  }
  if (!text && typeof data.output_text === 'string') text = data.output_text;
  return { text, reasoning, toolCalls };
}

function mapIncompleteReason(responseObj: Record<string, unknown> | undefined): LlmFinishReason {
  const details = asRecord(responseObj?.incomplete_details);
  const reason = String(details?.reason || '').trim().toLowerCase();
  if (reason === 'max_output_tokens' || reason === 'max_tokens') return 'length';
  if (reason === 'content_filter') return 'refusal';
  return 'incomplete';
}

function extractStreamErrorMessage(chunk: Record<string, unknown>): string {
  const resp = asRecord(chunk.response);
  const err = asRecord(chunk.error) ?? asRecord(resp?.error);
  const msg = asNonEmptyString(err?.message) || asNonEmptyString(chunk.message);
  if (msg) return msg;
  const code = asNonEmptyString(err?.code) || asNonEmptyString(chunk.code);
  return code ? `Responses SSE error (${code})` : 'Responses SSE 流式响应失败';
}

/**
 * 解析 OpenAI Responses API 原生 SSE 响应流，并归一化为与 Chat Completions 一致的返回结构。
 * 支持分片思考（reasoning_summary_text / reasoning）、正文（output_text.delta）、
 * 多函数调用（output_item.added + function_call_arguments.delta/done）与尾帧 flush。
 */
export type ResponsesToolCallDelta = {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
  argumentsAccumulated: string;
};

/** 每次请求单独计数。只记录结构，不输出模型内容、调用 ID 或异常正文。 */
export class SseDiagnostics {
  private counts = { argumentFragments: 0, argumentChars: 0, jsonErrors: 0, nonStringArguments: 0, indexChanges: 0, idChanges: 0 };
  private ids = new Map<string, string>();
  private indices = new Map<string, number>();

  jsonError() { this.counts.jsonErrors++; }

  argument(value: unknown): string {
    if (value === undefined) return '';
    if (typeof value !== 'string') {
      this.counts.nonStringArguments++;
      return '';
    }
    if (value) {
      this.counts.argumentFragments++;
      this.counts.argumentChars += value.length;
    }
    return value;
  }

  index(value: unknown) {
    if (value == null) return;
    const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) return n;
    this.counts.indexChanges++;
  }

  // Responses 的 item_id 与 call_id 是两个独立标识，允许晚到或省略。
  identify(index: number, id: unknown, kind: 'call' | 'item' = 'call') {
    if (id == null || id === '') return;
    const slot = kind + index;
    if (typeof id !== 'string' || (this.ids.has(slot) && this.ids.get(slot) !== id)) {
      this.counts.idChanges++;
    } else if (this.indices.has(kind + id) && this.indices.get(kind + id) !== index) {
      this.counts.indexChanges++;
    } else {
      this.ids.set(slot, id);
      this.indices.set(kind + id, index);
    }
  }

  get damaged() {
    const c = this.counts;
    return Boolean(c.jsonErrors || c.nonStringArguments || c.indexChanges || c.idChanges);
  }

  report() {
    if (this.damaged) console.warn('[canvas-agent] SSE anomalies', JSON.stringify(this.counts));
  }
}

/** 网络分片先还原行，空行才结束事件。两个协议共用解码和尾帧处理。 */
export async function readModelSseLines(body: ReadableStream<Uint8Array>, options: {
  signal?: AbortSignal;
  diagnostics: SseDiagnostics;
  processEvent: (chunk: Record<string, unknown> | null, event: string) => void;
  isDone: () => boolean;
  snapshot: () => {
    receivedDone: boolean;
    finishReason: unknown;
    calls: Array<{ name?: string; arguments: string }>;
  };
}): Promise<void> {
  const { signal, diagnostics, processEvent, isDone } = options;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let afterCR = false;
  let event = '';
  const data: string[] = [];
  const decode = (payload: string) => payload.trim() === '[DONE]' ? null : asRecord(JSON.parse(payload));
  const dispatch = () => {
    const name = event;
    event = '';
    if (!data.length) return;
    const lines = data.splice(0);
    const payload = lines.join('\n');
    if (!payload.trim()) return;
    let chunks;
    try {
      chunks = [decode(payload)];
    } catch {
      // 兼容旧网关省略空行的连续完整 JSON。先整组验证，不能把坏事件的局部当成功帧。
      try {
        if (lines.length === 1) return diagnostics.jsonError();
        chunks = lines.map(decode);
      } catch {
        return diagnostics.jsonError();
      }
    }
    for (const chunk of chunks) {
      if (chunk === undefined) diagnostics.jsonError();
      else processEvent(chunk, name);
      if (isDone()) break;
    }
  };
  const processLine = (line: string) => {
    if (!line) return dispatch();
    if (line.startsWith('event:')) event = line.slice(6).trim();
    if (line === 'data') data.push('');
    else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
  };
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const reportInterrupted = () => {
    const { receivedDone, finishReason, calls } = options.snapshot();
    const identifier = (s: unknown) => typeof s === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(s) ? s : '';
    console.warn('[canvas-agent] SSE interrupted', JSON.stringify({
      receivedDone, finishReason: identifier(finishReason),
      toolCalls: calls.map(call => ({ name: identifier(call.name), argumentsLength: call.arguments.length })),
    }));
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) {
      cancel();
      signal.throwIfAborted();
    }
    while (true) {
      const { done, value } = await reader.read();
      // cancel 也会让挂起的 read 返回 done，不能把中止当作成功收口。
      signal?.throwIfAborted();
      const text = decoder.decode(value, { stream: !done });
      if (text) {
        buffer += afterCR && text.startsWith('\n') ? text.slice(1) : text;
        afterCR = text.endsWith('\r');
      }
      const lines = buffer.split(/\r\n|[\r\n]/);
      buffer = done ? '' : lines.pop() || '';
      for (const line of lines) {
        processLine(line);
        if (isDone()) {
          cancel();
          return;
        }
      }
      if (done) {
        dispatch(); // 兼容末尾没有空行的响应。
        if (isDone()) break;
        const { finishReason } = options.snapshot();
        if (!finishReason || finishReason === 'interrupted') reportInterrupted();
        break;
      }
    }
  } catch (error) {
    if (!signal?.aborted) cancel();
    reportInterrupted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
    diagnostics.report();
  }
}

export async function readResponsesSseBody(
  response: Response,
  callbacks: LlmStreamCallbacks & {
    signal?: AbortSignal;
    onToolCallDelta?: (delta: ResponsesToolCallDelta) => void;
    onToolOutput?: () => void;
  } = {},
): Promise<{
  raw: string;
  data: Record<string, unknown>;
  streamedText: boolean;
  streamedThinking: boolean;
}> {
  if (!response.body) {
    throw new Error('Responses SSE 响应缺少 body');
  }
  const diagnostics = new SseDiagnostics();
  let content = '';
  let reasoning = '';
  let streamedText = false;
  let streamedThinking = false;
  let finishReason: LlmFinishReason | '' = '';
  let receivedDone = false;
  let completedResponse: Record<string, unknown> | undefined;
  let usage: LlmUsageSnapshot | undefined;
  let nextToolSeq = 0;

  const toolCalls = new Map<number, PendingToolCall>();
  const itemIdToIndex = new Map<string, number>();
  const callIdToIndex = new Map<string, number>();

  const ensureToolEntry = (hint: {
    outputIndex?: unknown;
    itemId?: string;
    callId?: string;
  }): PendingToolCall => {
    let idx = diagnostics.index(hint.outputIndex);
    if (idx === undefined && hint.itemId) idx = itemIdToIndex.get(hint.itemId);
    if (idx === undefined && hint.callId) idx = callIdToIndex.get(hint.callId);
    if (idx === undefined) {
      idx = nextToolSeq;
      nextToolSeq += 1;
    } else if (idx >= nextToolSeq) {
      nextToolSeq = idx + 1;
    }
    diagnostics.identify(idx, hint.itemId, 'item');
    diagnostics.identify(idx, hint.callId);
    let entry = toolCalls.get(idx);
    if (!entry) {
      // 有的网关只发 output_item.done。收到第一段工具输出即禁止重放，即使没有 UI 订阅。
      callbacks.onToolOutput?.();
      entry = { index: idx, arguments: '' };
      toolCalls.set(idx, entry);
    }
    if (hint.itemId) itemIdToIndex.set(hint.itemId, idx);
    if (hint.callId) {
      callIdToIndex.set(hint.callId, idx);
      entry.id = hint.callId;
    }
    return entry;
  };

  const emitThinking = (delta: string) => {
    if (!delta) return;
    callbacks.onChunk?.();
    reasoning += delta;
    streamedThinking = true;
    callbacks.onThinkingDelta?.(delta);
    callbacks.onEvent?.({ type: 'thinking_delta', text: delta });
  };

  const emitText = (delta: string) => {
    if (!delta) return;
    callbacks.onChunk?.();
    content += delta;
    streamedText = true;
    callbacks.onTextDelta?.(delta);
    callbacks.onEvent?.({ type: 'text_delta', text: delta });
  };

  const processEvent = (chunk: Record<string, unknown> | null, currentEvent: string) => {
    if (chunk === null) {
      receivedDone = true;
      return;
    }
    const eventType = String(chunk.type || currentEvent || '').trim();
    if (!eventType) return;

    if (
      eventType === 'response.reasoning_summary_text.delta'
      || eventType === 'response.reasoning.delta'
      || eventType === 'response.reasoning_text.delta'
    ) {
      const delta = asNonEmptyString(chunk.delta) || asNonEmptyString(chunk.text);
      emitThinking(delta);
      return;
    }

    if (eventType === 'response.output_text.delta') {
      const delta = asNonEmptyString(chunk.delta) || asNonEmptyString(chunk.text);
      emitText(delta);
      return;
    }

    if (eventType === 'response.output_item.added') {
      const item = asRecord(chunk.item);
      if (item?.type === 'function_call') {
        const outputIndex = chunk.output_index;
        const itemId = asNonEmptyString(item.id);
        const callId = asNonEmptyString(item.call_id);
        const firstCallId = callId ? !callIdToIndex.has(callId) : itemId && !itemIdToIndex.has(itemId);
        const entry = ensureToolEntry({ outputIndex, itemId, callId });
        const name = asNonEmptyString(item.name);
        const args = diagnostics.argument(item.arguments);
        if (firstCallId || (name && name !== entry.name) || (args && args !== entry.arguments)) callbacks.onChunk?.();
        if (!entry.id && itemId) entry.id = itemId;
        if (name) entry.name = name;
        if (args) entry.arguments = args;
        callbacks.onEvent?.({
          type: 'tool_call_delta',
          index: entry.index,
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          ...(entry.arguments ? { argumentsDelta: entry.arguments } : {}),
        });
        callbacks.onToolCallDelta?.({
          index: entry.index,
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          ...(entry.arguments ? { argumentsDelta: entry.arguments } : {}),
          argumentsAccumulated: entry.arguments,
        });
      }
      return;
    }

    if (eventType === 'response.function_call_arguments.delta') {
      const outputIndex = chunk.output_index;
      const itemId = asNonEmptyString(chunk.item_id);
      const callId = asNonEmptyString(chunk.call_id);
      const entry = ensureToolEntry({ outputIndex, itemId, callId });
      const name = asNonEmptyString(chunk.name);
      if (name && !entry.name) entry.name = name;
      const delta = diagnostics.argument(chunk.delta);
      if (delta) {
        entry.arguments += delta;
        callbacks.onChunk?.();
        callbacks.onEvent?.({
          type: 'tool_call_delta',
          index: entry.index,
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          argumentsDelta: delta,
        });
        callbacks.onToolCallDelta?.({
          index: entry.index,
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          argumentsDelta: delta,
          argumentsAccumulated: entry.arguments,
        });
      }
      return;
    }

    if (eventType === 'response.function_call_arguments.done') {
      const outputIndex = chunk.output_index;
      const itemId = asNonEmptyString(chunk.item_id);
      const callId = asNonEmptyString(chunk.call_id);
      const entry = ensureToolEntry({ outputIndex, itemId, callId });
      const name = asNonEmptyString(chunk.name);
      if (name) entry.name = name;
      diagnostics.argument(chunk.arguments);
      if (typeof chunk.arguments === 'string') {
        if (chunk.arguments !== entry.arguments) callbacks.onChunk?.();
        entry.arguments = chunk.arguments;
        callbacks.onEvent?.({
          type: 'tool_call_delta',
          index: entry.index,
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          argumentsFull: entry.arguments,
        });
        callbacks.onToolCallDelta?.({
          index: entry.index,
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          argumentsAccumulated: entry.arguments,
        });
      }
      return;
    }

    if (eventType === 'response.output_item.done') {
      const item = asRecord(chunk.item);
      if (item?.type === 'function_call') {
        const outputIndex = chunk.output_index;
        const itemId = asNonEmptyString(item.id);
        const callId = asNonEmptyString(item.call_id);
        const entry = ensureToolEntry({ outputIndex, itemId, callId });
        if (!entry.id && itemId) entry.id = itemId;
        const name = asNonEmptyString(item.name);
        if (name) entry.name = name;
        diagnostics.argument(item.arguments);
        if (typeof item.arguments === 'string') {
          if (item.arguments !== entry.arguments) callbacks.onChunk?.();
          entry.arguments = item.arguments;
        }
      }
      return;
    }

    if (eventType === 'response.completed' || eventType === 'response.incomplete') {
      const resp = asRecord(chunk.response) ?? chunk;
      completedResponse = resp;
      callbacks.onChunk?.();
      const rawUsage = asRecord(resp.usage) ?? asRecord(chunk.usage);
      const normalizedUsage = normalizeResponsesUsage(rawUsage);
      if (normalizedUsage) {
        usage = normalizedUsage;
        callbacks.onEvent?.({ type: 'usage', usage: normalizedUsage });
      }
      if (eventType === 'response.incomplete') {
        finishReason = mapIncompleteReason(resp);
      }
      return;
    }

    if (eventType === 'response.failed' || eventType === 'error') {
      throw new Error(extractStreamErrorMessage(chunk));
    }
  };

  await readModelSseLines(response.body, {
    signal: callbacks.signal, diagnostics, processEvent,
    isDone: () => receivedDone || !!completedResponse,
    snapshot: () => ({ receivedDone, finishReason, calls: [...toolCalls.values()] }),
  });

  // 若某个分片字段完全没有收到 delta（例如部分中转站只在 completed 里下发），用最终 response.output 安全兜底，绝不重复叠加。
  if (completedResponse) {
    const fallback = extractFallbackOutput(completedResponse);
    if (!content && fallback.text) {
      emitText(fallback.text);
    }
    if (!reasoning && fallback.reasoning) {
      emitThinking(fallback.reasoning);
    }
    if (toolCalls.size === 0 && fallback.toolCalls.length > 0) {
      fallback.toolCalls.forEach((call, index) => {
        toolCalls.set(index, {
          index,
          id: call.id,
          name: call.name,
          arguments: call.arguments,
        });
      });
    }
  }

  const orderedCalls = [...toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call], pos) => ({
      id: call.id || `call-${pos}`,
      type: 'function' as const,
      function: {
        name: call.name || '',
        arguments: call.arguments,
      },
    }));

  const message: Record<string, unknown> = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  if (orderedCalls.length) message.tool_calls = orderedCalls;

  const resolvedFinishReason: LlmFinishReason =
    orderedCalls.length && diagnostics.damaged ? 'interrupted'
      : finishReason || (!completedResponse && !receivedDone ? 'interrupted' : orderedCalls.length ? 'tool_calls' : 'stop');
  const data: Record<string, unknown> = {
    choices: [{ message, finish_reason: resolvedFinishReason }],
    ...(usage ? { usage } : {}),
  };

  callbacks.onEvent?.({
    type: 'done',
    finishReason: resolvedFinishReason,
    ...(completedResponse ? { rawResponse: completedResponse } : {}),
  });

  return {
    raw: JSON.stringify(data),
    data: { ...data, sourceProvider: 'openai_responses' },
    streamedText,
    streamedThinking,
  };
}
