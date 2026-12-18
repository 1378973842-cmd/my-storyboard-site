/**
 * Anthropic原生 /v1/messages 适配器。
 * 对下游仍返回 OpenAI Chat Completions 形状，registerCanvasAgentRoutes 无需感知。
 */
import { ProxyAgent, fetch as undiciFetch } from 'undici';

type AnyRecord = Record<string, unknown>;

function asRecord(value: unknown): AnyRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as AnyRecord : {};
}

function systemBlocks(messages: AnyRecord[]): AnyRecord[] {
  return messages
    .filter((message) => String(message.role || '') === 'system')
    .map((message) => {
      const content = message.content;
      if (typeof content === 'string') {
        return {
          type: 'text',
          text: content,
          ...(message.cache_control ? { cache_control: message.cache_control } : {}),
        };
      }
      if (Array.isArray(content)) {
        const blocks = content
          .filter((part) => String(asRecord(part).type || '') === 'text')
          .map((part) => ({
            type: 'text',
            text: String(asRecord(part).text || ''),
            ...(asRecord(part).cache_control ? { cache_control: asRecord(part).cache_control } : {}),
          }));
        return blocks;
      }
      return [];
    })
    .flat()
    .filter((block) => String(block.text || '').trim());
}

function contentBlocks(content: unknown): AnyRecord[] {
  if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: AnyRecord[] = [];
  for (const raw of content) {
    const part = asRecord(raw);
    const type = String(part.type || '');
    if (type === 'text' && typeof part.text === 'string') {
      blocks.push({ type: 'text', text: part.text });
      continue;
    }
    if (type === 'image_url') {
      const url = String(asRecord(part.image_url).url || '');
      const data = /^data:([^;]+);base64,(.+)$/i.exec(url);
      if (data) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: data[1], data: data[2] },
        });
      } else if (/^https?:\/\//i.test(url)) {
        blocks.push({ type: 'image', source: { type: 'url', url } });
      }
    }
  }
  return blocks;
}

function convertMessages(messages: AnyRecord[]): AnyRecord[] {
  const out: AnyRecord[] = [];
  const seenToolUseIds = new Set<string>();
  const seenToolResultIds = new Set<string>();
  const push = (role: 'user' | 'assistant', content: AnyRecord[]) => {
    if (!content.length) return;
    const last = out[out.length - 1] as { role?: string; content?: AnyRecord[] } | undefined;
    if (last && last.role === role && Array.isArray(last.content)) last.content.push(...content);
    else out.push({ role, content });
  };
  for (const message of messages) {
    const role = String(message.role || '');
    if (role === 'system') continue;
    if (role === 'tool') {
      const toolUseId = String(message.tool_call_id || '').trim();
      if (toolUseId) {
        if (seenToolResultIds.has(toolUseId)) continue;
        seenToolResultIds.add(toolUseId);
      }
      push('user', [{
        type: 'tool_result',
        tool_use_id: toolUseId || String(message.tool_call_id || ''),
        content: String(message.content || ''),
      }]);
      continue;
    }
    if (role === 'assistant') {
      const blocks: AnyRecord[] = [];
      if (typeof message.content === 'string' && message.content.trim()) {
        blocks.push({ type: 'text', text: message.content });
      }
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls as AnyRecord[] : [];
      for (const call of calls) {
        const fn = asRecord(call.function);
        const callId = String(call.id || '').trim() || `toolu_${Math.random().toString(36).slice(2, 10)}`;
        if (seenToolUseIds.has(callId)) continue;
        seenToolUseIds.add(callId);
        let input: AnyRecord = {};
        try { input = asRecord(JSON.parse(String(fn.arguments || '{}'))); } catch { input = {}; }
        blocks.push({
          type: 'tool_use',
          id: callId,
          name: String(fn.name || ''),
          input,
        });
      }
      if (blocks.length) push('assistant', blocks);
      continue;
    }
    const blocks = contentBlocks(message.content);
    if (blocks.length) push('user', blocks);
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '继续。' }] });
  if (out.length && out[out.length - 1].role !== 'user') {
    out.push({ role: 'user', content: [{ type: 'text', text: '请继续。' }] });
  }
  return out;
}

export function countAnthropicCacheBreakpoints(request: AnyRecord): number {
  let count = 0;
  const sys = Array.isArray(request.system) ? request.system as AnyRecord[] : [];
  for (const block of sys) {
    if (block && typeof block === 'object' && block.cache_control) count += 1;
  }
  const tools = Array.isArray(request.tools) ? request.tools as AnyRecord[] : [];
  for (const tool of tools) {
    if (tool && typeof tool === 'object' && tool.cache_control) count += 1;
  }
  const msgs = Array.isArray(request.messages) ? request.messages as AnyRecord[] : [];
  for (const msg of msgs) {
    const content = Array.isArray(msg?.content) ? msg.content as AnyRecord[] : [];
    for (const block of content) {
      if (block && typeof block === 'object' && block.cache_control) count += 1;
    }
  }
  return count;
}

function isCacheableMessageBlock(block: AnyRecord): boolean {
  const type = String(block.type || '');
  if (type === 'text') return Boolean(String(block.text || '').trim());
  return type === 'tool_use' || type === 'tool_result';
}

function attachCacheControlToLastCacheableBlock(message: AnyRecord, cacheControl: AnyRecord): boolean {
  const content = Array.isArray(message.content) ? message.content as AnyRecord[] : [];
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const block = content[i];
    if (!block || typeof block !== 'object') continue;
    if (block.cache_control) return false;
    if (isCacheableMessageBlock(block)) {
      content[i] = { ...block, cache_control: { ...cacheControl } };
      return true;
    }
  }
  return false;
}

function mapAnthropicToolChoice(raw: unknown): AnyRecord | undefined {
  if (typeof raw === 'string') {
    const mode = raw.trim().toLowerCase();
    if (mode === 'none') return { type: 'none' };
    if (mode === 'auto') return { type: 'auto' };
    if (mode === 'required') return { type: 'any' };
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as AnyRecord;
  const rawType = String(record.type || '').trim().toLowerCase();
  if (rawType === 'function') {
    const fnName = String(asRecord(record.function).name || '').trim();
    return fnName ? { type: 'tool', name: fnName } : undefined;
  }
  if (rawType === 'none' || rawType === 'auto' || rawType === 'any') {
    return { type: rawType };
  }
  if (rawType === 'tool') {
    const name = String(record.name || '').trim();
    return name ? { type: 'tool', name } : undefined;
  }
  return undefined;
}

export function toAnthropicRequest(body: AnyRecord, includeThinking = true): AnyRecord {
  const messages = Array.isArray(body.messages) ? body.messages as AnyRecord[] : [];
  const system = systemBlocks(messages);
  const tools = (Array.isArray(body.tools) ? body.tools as AnyRecord[] : []).map((raw) => {
    const fn = asRecord(raw.function);
    return {
      name: String(fn.name || ''),
      description: String(fn.description || ''),
      input_schema: asRecord(fn.parameters),
      ...(raw.cache_control ? { cache_control: raw.cache_control } : {}),
    };
  });
  const extendedCacheTtl = String(process.env.APIMART_CLAUDE_CACHE_TTL || '').trim().toLowerCase() === '1h';
  const defaultCacheControl: AnyRecord = { type: 'ephemeral', ...(extendedCacheTtl ? { ttl: '1h' } : {}) };
  if (tools.length && !tools[tools.length - 1].cache_control) {
    tools[tools.length - 1] = {
      ...tools[tools.length - 1],
      cache_control: { ...defaultCacheControl },
    };
  }
  const convertedMessages = convertMessages(messages);
  let remainingBreakpoints = Math.max(0, 4 - countAnthropicCacheBreakpoints({ system, tools, messages: convertedMessages }));
  if (remainingBreakpoints >= 1 && convertedMessages.length >= 1) {
    if (attachCacheControlToLastCacheableBlock(convertedMessages[convertedMessages.length - 1], defaultCacheControl)) {
      remainingBreakpoints -= 1;
    }
  }
  if (remainingBreakpoints >= 1 && convertedMessages.length >= 3) {
    if (attachCacheControlToLastCacheableBlock(convertedMessages[convertedMessages.length - 3], defaultCacheControl)) {
      remainingBreakpoints -= 1;
    }
  }
  const mappedToolChoice = tools.length ? mapAnthropicToolChoice(body.tool_choice) : undefined;
  const forcedToolChoice = mappedToolChoice?.type === 'any' || mappedToolChoice?.type === 'tool';
  const configuredBudget = Number(process.env.ANTHROPIC_THINKING_BUDGET ?? 4096);
  const budget = Number.isFinite(configuredBudget) && configuredBudget > 0 ? Math.floor(configuredBudget) : 0;
  const thinkingEnabled = includeThinking && budget > 0 && !forcedToolChoice;
  const desiredMaxTokens = Number(body.max_tokens) || 16384;
  const minMaxTokens = thinkingEnabled ? Math.max(16384, budget + 1) : 4096;
  const maxTokens = Math.max(1, Math.min(32768, Math.max(desiredMaxTokens, minMaxTokens)));
  const request: AnyRecord = {
    model: String(body.model || ''),
    max_tokens: maxTokens,
    stream: true,
    ...(system.length ? { system } : {}),
    ...(tools.length ? { tools } : {}),
    ...(mappedToolChoice ? { tool_choice: mappedToolChoice } : {}),
    messages: convertedMessages,
  };
  if (thinkingEnabled) {
    request.thinking = { type: 'enabled', budget_tokens: budget };
  } else {
    if (body.temperature !== undefined) request.temperature = Number(body.temperature);
    if (body.top_p !== undefined) request.top_p = Number(body.top_p);
  }
  return request;
}

function mapStopReason(reason: unknown): string {
  const value = String(reason || '');
  if (value === 'tool_use') return 'tool_calls';
  if (value === 'max_tokens') return 'length';
  if (value === 'refusal') return 'refusal';
  return 'stop';
}

function sseLine(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function convertAnthropicJson(raw: string): Record<string, unknown> {
  const data = JSON.parse(raw) as AnyRecord;
  const usage = asRecord(data.usage);
  const content = Array.isArray(data.content) ? data.content as AnyRecord[] : [];
  const text = content.filter((part) => part.type === 'text').map((part) => String(part.text || '')).join('');
  const toolCalls = content.filter((part) => part.type === 'tool_use').map((part, index) => ({
    id: String(part.id || `toolu_${index}`),
    type: 'function',
    function: { name: String(part.name || ''), arguments: JSON.stringify(part.input || {}) },
  }));
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: text,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: mapStopReason(data.stop_reason),
    }],
    usage: {
      prompt_tokens: Number(usage.input_tokens) || 0,
      completion_tokens: Number(usage.output_tokens) || 0,
      total_tokens: (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0),
      cache_creation_input_tokens: Number(usage.cache_creation_input_tokens) || 0,
      cache_read_input_tokens: Number(usage.cache_read_input_tokens) || 0,
    },
  };
}

export async function postAnthropicMessages(
  apiBase: string,
  apiKey: string,
  body: AnyRecord,
  init: RequestInit = {},
): Promise<Response> {
  const base = apiBase.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const endpoint = `${base}/v1/messages`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'x-api-key': apiKey,
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'anthropic-version': '2023-06-01',
    ...(String(process.env.APIMART_CLAUDE_CACHE_TTL || '').trim().toLowerCase() === '1h'
      ? { 'anthropic-beta': 'extended-cache-ttl-2025-04-11' }
      : {}),
  };
  const isApimart = (() => {
    try { return /apimart\.ai$/i.test(new URL(endpoint).hostname); } catch { return false; }
  })();
  let proxy: ProxyAgent | null = null;
  if (isApimart) {
    const proxyUrl = String(process.env.APIMART_PROXY_URL || '').trim();
    try {
      if (proxyUrl && ['http:', 'https:'].includes(new URL(proxyUrl).protocol)) proxy = new ProxyAgent(proxyUrl);
    } catch { /* invalid proxy URL: keep direct */ }
  }
  const transientCodes = new Set(['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
  const errorCode = (error: unknown): string => {
    const record = error as { code?: unknown; cause?: { code?: unknown } } | null;
    return String(record?.cause?.code || record?.code || '');
  };
  const send = async (payload: AnyRecord): Promise<Response> => {
    const execute = () => proxy
      ? undiciFetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: init.signal,
        dispatcher: proxy,
      }) as Promise<Response>
      : fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: init.signal,
      });
    try {
      return await execute();
    } catch (error) {
      if (!transientCodes.has(errorCode(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 600));
      return execute();
    }
  };
  let requestBody = toAnthropicRequest(body, body.anthropicThinking !== false);
  let response = await send(requestBody);
  if (!response.ok && requestBody.thinking) {
    const errorText = await response.clone().text();
    if (response.status === 400 || /thinking|budget|temperature|top_p/i.test(errorText)) {
      requestBody = toAnthropicRequest(body, false);
      response = await send(requestBody);
    }
  }
  if (!response.ok) return response;
  const contentType = String(response.headers.get('content-type') || '');
  if (!contentType.includes('text/event-stream') || !response.body) {
    const raw = await response.text();
    return new Response(JSON.stringify(convertAnthropicJson(raw)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const upstream = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheCreation = 0;
  let cacheRead = 0;
  let finishReason: string | undefined;
  let sentDone = false;
  const emitDone = (controller: ReadableStreamDefaultController<Uint8Array>, encoder: TextEncoder) => {
    if (sentDone) return;
    sentDone = true;
    controller.enqueue(encoder.encode(sseLine({
      choices: [{ delta: {}, finish_reason: finishReason || 'stop' }],
    })));
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
  };
  const toolBlocks = new Map<number, number>();
  let toolSeq = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const encoder = new TextEncoder();
      while (true) {
        const { done, value } = await upstream.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split(/\r?\n/);
        buffer = done ? '' : lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payloadText = trimmed.slice(5).trim();
          if (!payloadText) continue;
          if (payloadText === '[DONE]') {
            emitDone(controller, encoder);
            continue;
          }
          let event: AnyRecord;
          try { event = JSON.parse(payloadText) as AnyRecord; } catch { continue; }
          const type = String(event.type || '');
          if (type === 'message_start') {
            const usage = asRecord(asRecord(event.message).usage);
            inputTokens = Number(usage.input_tokens) || 0;
            cacheCreation = Number(usage.cache_creation_input_tokens) || 0;
            cacheRead = Number(usage.cache_read_input_tokens) || 0;
            controller.enqueue(encoder.encode(sseLine({
              choices: [{ delta: { role: 'assistant', content: '' }, finish_reason: null }],
              usage: {
                prompt_tokens: inputTokens,
                completion_tokens: 0,
                total_tokens: inputTokens,
                cache_creation_input_tokens: cacheCreation,
                cache_read_input_tokens: cacheRead,
              },
            })));
          } else if (type === 'content_block_start') {
            const index = Number(event.index) || 0;
            const block = asRecord(event.content_block);
            if (block.type === 'tool_use') {
              toolBlocks.set(index, toolSeq++);
              controller.enqueue(encoder.encode(sseLine({
                choices: [{
                  delta: {
                    tool_calls: [{
                      index: toolBlocks.get(index),
                      id: String(block.id || ''),
                      type: 'function',
                      function: { name: String(block.name || ''), arguments: '' },
                    }],
                  },
                  finish_reason: null,
                }],
              })));
            }
          } else if (type === 'content_block_delta') {
            const index = Number(event.index) || 0;
            const delta = asRecord(event.delta);
            if (delta.type === 'text_delta' && typeof delta.text === 'string') {
              controller.enqueue(encoder.encode(sseLine({
                choices: [{ delta: { content: delta.text }, finish_reason: null }],
              })));
            } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
              controller.enqueue(encoder.encode(sseLine({
                choices: [{ delta: { reasoning_content: delta.thinking }, finish_reason: null }],
              })));
            } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
              controller.enqueue(encoder.encode(sseLine({
                choices: [{
                  delta: {
                    tool_calls: [{
                      index: toolBlocks.get(index) ?? 0,
                      function: { arguments: delta.partial_json },
                    }],
                  },
                  finish_reason: null,
                }],
              })));
            }
          } else if (type === 'message_delta') {
            const delta = asRecord(event.delta);
            if (delta.stop_reason) finishReason = mapStopReason(delta.stop_reason);
            const usage = asRecord(event.usage);
            outputTokens = Number(usage.output_tokens) || outputTokens;
            controller.enqueue(encoder.encode(sseLine({
              choices: [{ delta: {}, finish_reason: null }],
              usage: {
                prompt_tokens: inputTokens,
                completion_tokens: outputTokens,
                total_tokens: inputTokens + outputTokens,
                cache_creation_input_tokens: cacheCreation,
                cache_read_input_tokens: cacheRead,
              },
            })));
          } else if (type === 'message_stop') {
            emitDone(controller, encoder);
          }
        }
        if (done) {
          // 只有 message_stop 或显式 [DONE] 才确认整条消息完成。
          if (!sentDone) controller.enqueue(encoder.encode(sseLine({
            choices: [{ delta: {}, finish_reason: 'interrupted' }],
          })));
          controller.close();
          return;
        }
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  });
}
