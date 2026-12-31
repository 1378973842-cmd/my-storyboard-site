
import { normalizeOutboundMessages } from '../core/turnToolHistory.js';
import { askCardMode } from '../core/askCard.js';
import { allCanvasAITools } from '../tools/skillRegistry.js';
import { resolveAgentTextModel } from '../core/agentModelOptions.js';
import { augmentChatCompletionsBody, isAnthropicTextModel, isApimartTextModel, isMoonshotTextModel, isSub2ApiTextModel, normalizeTextLlmModel, parseTextLlmResponseBody, postApimartResponses, postTextLlm, resolveSub2ApiReasoningEffort, resolveTextLlmEnv, textLlmConfigError } from '../../../services/canvasTextLlmBridge.js';
import { modelContextProfile, PreflightLimit, type TurnPreflight } from './visionPreflight.js';
import { toAnthropicRequest } from '../../../services/anthropicMessagesAdapter.js';
import { normalizeResponsesUsage, readModelSseLines, readResponsesSseBody, SseDiagnostics } from './providers/openaiResponsesStream.js';
export type ToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type ToolCallDelta = {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
  argumentsAccumulated: string;
};

// Chat Completions 与 Responses 都按模型进展计时，SSE 注释和空包不续期。
const MODEL_IDLE_MS = 60_000;
// 一次逻辑推理共用三个请求名额，协议降级和切换供应商都消耗同一预算。
const MODEL_ATTEMPTS = 3;

function retryDelay(attempt: number, status?: number): number {
  const base = attempt === 0 ? 800 : 1800;
  return status === 429 ? base + Math.floor(Math.random() * base * 0.5) : base;
}

export async function readLlmResponseBody(
  response: Awaited<ReturnType<typeof postTextLlm>>,
  onProgress?: () => void,
  onTextDelta?: (text: string) => void,
  onThinkingDelta?: (text: string) => void,
  onToolCallDelta?: (delta: ToolCallDelta) => void,
  signal?: AbortSignal,
): Promise<{ raw: string; data: Record<string, unknown> }> {
  const contentType = String(response.headers.get('content-type') || '');
  if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
    const raw = await response.text();
    return { raw, data: parseTextLlmResponseBody(raw) };
  }
  let content = '';
  let reasoning = '';
  let refusal = '';
  let streamError: unknown;
  let finishReason: unknown = '';
  let receivedDone = false;
  let usage: unknown;
  const toolCalls = new Map<number, { id?: string; type?: string; function: { name?: string; arguments: string } }>();
  const diagnostics = new SseDiagnostics();
  const processEvent = (chunk: Record<string, unknown> | null) => {
    if (chunk === null) {
      receivedDone = true;
      return;
    }
    let progressed = false;
    if (chunk.usage && typeof chunk.usage === 'object' && Object.keys(chunk.usage).length) {
      progressed = JSON.stringify(chunk.usage) !== JSON.stringify(usage);
      usage = chunk.usage;
    }
    if (chunk.error) streamError = chunk.error;
    const nativeType = String(chunk.type || '');
    if (nativeType === 'message_stop') receivedDone = true;
    if (nativeType === 'content_block_delta') {
      const nativeDelta = (chunk.delta || {}) as Record<string, unknown>;
      if (nativeDelta.type === 'text_delta' && typeof nativeDelta.text === 'string') {
        if (nativeDelta.text) progressed = true;
        content += nativeDelta.text;
        onTextDelta?.(nativeDelta.text);
      } else if (nativeDelta.type === 'thinking_delta' && typeof nativeDelta.thinking === 'string') {
        if (nativeDelta.thinking) progressed = true;
        reasoning += nativeDelta.thinking;
        onThinkingDelta?.(nativeDelta.thinking);
      }
      if (progressed) onProgress?.();
      return;
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices as Array<Record<string, unknown>> : [];
    // usage 可以独占一帧，不能在 finish_reason 处提前收口。
    const choice = choices[0] || {};
    if (typeof choice.finish_reason === 'string' && choice.finish_reason && choice.finish_reason !== finishReason) {
      finishReason = choice.finish_reason;
      progressed = true;
    }
    const delta = (choice.delta || choice.message || {}) as Record<string, unknown>;
    if (typeof delta.refusal === 'string') refusal += delta.refusal;
    if (typeof delta.content === 'string') {
      if (delta.content) progressed = true;
      content += delta.content;
      onTextDelta?.(delta.content);
    }
    const reasoningDelta = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoningDelta === 'string') {
      if (reasoningDelta) progressed = true;
      reasoning += reasoningDelta;
      onThinkingDelta?.(reasoningDelta);
    }
    const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls as Array<Record<string, unknown>> : [];
    for (const rawCall of calls) {
      const index = diagnostics.index(rawCall.index) ?? 0;
      diagnostics.identify(index, rawCall.id);
      const current = toolCalls.get(index) || { function: { arguments: '' } };
      const fn = (rawCall.function || {}) as Record<string, unknown>;
      if (typeof rawCall.id === 'string' && rawCall.id && rawCall.id !== current.id) {
        current.id = rawCall.id;
        progressed = true;
      }
      if (typeof rawCall.type === 'string' && rawCall.type) current.type = rawCall.type;
      if (typeof fn.name === 'string' && fn.name && fn.name !== current.function.name) {
        current.function.name = fn.name;
        progressed = true;
      }
      const argsDelta = diagnostics.argument(fn.arguments);
      if (argsDelta) {
        current.function.arguments += argsDelta;
        progressed = true;
      }
      toolCalls.set(index, current);
      if (onToolCallDelta) {
        onToolCallDelta({
          index,
          ...(current.id ? { id: current.id } : {}),
          ...(current.function.name ? { name: current.function.name } : {}),
          ...(argsDelta ? { argumentsDelta: argsDelta } : {}),
          argumentsAccumulated: current.function.arguments,
        });
      }
    }
    if (progressed) onProgress?.();
  };
  await readModelSseLines(response.body, {
    signal, diagnostics, processEvent, isDone: () => receivedDone,
    snapshot: () => ({ receivedDone, finishReason, calls: [...toolCalls.values()].map(call => call.function) }),
  });
  const message: Record<string, unknown> = { role: 'assistant', content };
  if (refusal) message.refusal = refusal;
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.size) message.tool_calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => ({
    id: call.id || `call-${Math.random().toString(36).slice(2, 8)}`,
    type: call.type || 'function',
    function: call.function,
  }));
  // 残缺分片也可能恰好拼成合法 JSON，交给既有中断门禁阻止派发。
  if (toolCalls.size && diagnostics.damaged) finishReason = 'interrupted';
  const data = {
    choices: [{ message, finish_reason: finishReason || (receivedDone ? 'stop' : 'interrupted') }],
    ...(streamError ? { error: streamError } : {}),
    ...(usage ? { usage } : {}),
  };
  return { raw: JSON.stringify(data), data };
}

export function parseToolCalls(data: Record<string, unknown>): ToolCall[] {  const choices = data.choices;
  if (!Array.isArray(choices) || !choices.length) return [];
  const message = (choices[0] as { message?: Record<string, unknown> })?.message;
  const calls = message?.tool_calls;
  if (!Array.isArray(calls)) return [];
  return calls
    .map((call, index) => {
      const item = call as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
      const name = String(item.function?.name || '').trim();
      if (!name) return null;
      return {
        id: String(item.id || `call-${index}`),
        type: 'function' as const,
        function: {
          name,
          arguments:
            typeof item.function?.arguments === 'string'
              ? item.function.arguments
              : JSON.stringify(item.function?.arguments ?? null),
        },
      };
    })
    .filter((call): call is ToolCall => Boolean(call));
}

export function safeArgs(call: ToolCall): Record<string, any> {
  try {
    const value = JSON.parse(call.function.arguments || '{}');
    // 兼容剪辑调用的 mode 写法，让路由的交付判断和工具执行共用 operation。
    if (call.function.name === 'composite_video' && (value?.mode === 'save_project' || value?.mode === 'export')
      && value.operation === undefined) value.operation = value.mode;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export const TOOL_ARG_SHAPES: Record<string, string> = {
  create_canvas_nodes: '{"nodes":[{"tempId":"...","nodeType":"generator|image|video|prompt","initialParams":{...}}]}',
  connect_workflow_edges: '{"edges":[{"sourceNodeId":"...","targetNodeId":"..."}]}',
  update_node_config: '{"updates":[{"nodeId":"...","patch":{...}}]}',
  ask_user: '{"cards":[{"mode":"single|multiple|upload|plan","question":"...","context":"plan 必填 Markdown","options":[]}]}',
  confirm_character_anchor: '{"kind":"reference|three-view","nodeId":"...","role":"protagonist|opponent|scene"}',
  write_task_artifact: '{"kind":"draft|index|anchors|storyboard|refs","content":"..."}',
  complete_task_step: '{"step":"draft|anchors|storyboard|review|anchor_runs|storyboard_runs|compose"}',
  read_task_artifact: '{"kind":"draft|index|anchors|storyboard|refs","offset":0,"length":8000}',
  read_skill_file: '{"file":"knowledge.md"}',
  start_production_task: '{"title":"...","goal":"..."}',
};

export function toolArgsIssue(call: ToolCall): string {
  try {
    const parsed = JSON.parse(call.function.arguments || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('顶层必须是对象');
    }
    return '';
  } catch (err) {
    const allowed = TOOL_ARG_SHAPES[call.function.name] || '一个 JSON 对象';
    return `工具 ${call.function.name} 的 arguments 不是合法 JSON：${err instanceof Error ? err.message : String(err)}。`
      + `收到：${String(call.function.arguments || '').slice(0, 160)}。允许形状：${allowed}。请重新调用这个工具。`;
  }
}

export function toolEnumsIssue(call: ToolCall): string {
  const args = safeArgs(call);
  const allow = (field: string, value: unknown, values: string[]): string => {
    if (value === undefined || value === null || value === '') return '';
    return typeof value === 'string' && values.includes(value)
      ? ''
      : `${call.function.name} 的 ${field} 不合法：${String(value)}。合法值：${values.join('、')}。请改成其中之一。`;
  };
  if (call.function.name === 'ask_user') {
    const cards = Array.isArray(args.cards) ? args.cards : [];
    // 无内容的行由卡片预检处理，不能因别名丢掉整批有效问题。
    if (cards.some(card => askCardMode(card) === 'approve_run_node')) return '运行审批卡仅允许服务端签发。';
  }
  if (call.function.name === 'confirm_character_anchor') {
    return allow('kind', args.kind, ['reference', 'three-view'])
      || allow('role', args.role, ['protagonist', 'opponent', 'scene'])
      || allow('quality', args.quality, ['good', 'low'])
      || allow('review', args.review, ['ok', 'rework']);
  }
  if (call.function.name === 'write_task_artifact' || call.function.name === 'read_task_artifact') {
    return allow('kind', args.kind, ['draft', 'index', 'anchors', 'storyboard', 'refs']);
  }
  if (call.function.name === 'complete_task_step') {
    return allow('step', args.step, ['draft', 'anchors', 'storyboard', 'review', 'anchor_runs', 'storyboard_runs', 'compose']);
  }
  return '';
}

function isGpt61Model(model: string): boolean {
  return /^gpt-6\.1(?:$|[-_.:/])/i.test(String(model || '').trim().toLowerCase().replace(/^apimart:/, ''));
}

/** GPT-6.1 在 chat/completions 带 tools 会被上游拒绝；只有 /v1/responses 支持原生工具。 */
export function shouldUseResponsesApiForTools(model: string, tools: boolean): boolean {
  return isSub2ApiTextModel(model)
    || (tools && isApimartTextModel(model) && isGpt61Model(normalizeTextLlmModel(model)));
}

function responsesMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => {
    const row = (part || {}) as Record<string, unknown>;
    return typeof row.text === 'string' ? row.text : '';
  }).filter(Boolean).join('\n');
}

function responsesContent(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === 'string') return content.trim() ? [{ type: 'input_text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const part of content) {
    if (typeof part === 'string') {
      if (part.trim()) out.push({ type: 'input_text', text: part });
      continue;
    }
    const row = (part || {}) as Record<string, unknown>;
    if (row.type === 'text' && typeof row.text === 'string' && row.text.trim()) {
      out.push({ type: 'input_text', text: row.text });
      continue;
    }
    const imageUrl = row.type === 'image_url' && row.image_url && typeof row.image_url === 'object'
      ? String((row.image_url as { url?: unknown }).url || '').trim()
      : '';
    if (imageUrl) out.push({ type: 'input_image', image_url: imageUrl });
  }
  return out;
}

// 仅内部临时对象可映射为 developer。同文用户消息、工具结果仍按原角色发送。
export const CONTEXT_NOTICE = Object.freeze({
  role: 'user',
  content: '[Runtime Notice] 上下文即将耗尽，请优先保存关键进度、锚点和账本，不再展开非必要读图或新分支。',
});

function buildResponsesInput(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const input: Array<Record<string, unknown>> = [];
  const history = messages.map(m => m === CONTEXT_NOTICE ? { ...m, role: 'developer' } : m);
  for (const message of normalizeOutboundMessages(history, 'openai_responses')) {
    const role = String(message.role || 'user');
    if (role === 'tool') {
      const callId = String(message.tool_call_id || '').trim();
      if (callId) input.push({
        type: 'function_call_output',
        call_id: callId,
        output: responsesMessageText(message.content),
      });
      continue;
    }
    if (role === 'assistant') {
      const text = responsesMessageText(message.content);
      if (text.trim()) input.push({ role: 'assistant', content: [{ type: 'output_text', text }] });
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls as Array<Record<string, unknown>> : [];
      for (const rawCall of toolCalls) {
        const call = rawCall as {
          id?: unknown;
          call_id?: unknown;
          function?: { name?: unknown; arguments?: unknown };
        };
        const callId = String(call.call_id || call.id || '').trim();
        const name = String(call.function?.name || '').trim();
        if (!callId || !name) continue;
        input.push({
          type: 'function_call',
          call_id: callId,
          name,
          arguments: typeof call.function?.arguments === 'string'
            ? call.function.arguments
            : JSON.stringify(call.function?.arguments || {}),
        });
      }
      continue;
    }
    const content = responsesContent(message.content);
    if (content.length) input.push({ role, content });
  }
  return input;
}

/** GPT-6.1 /v1/responses 默认开启原生 SSE 流式；置 GPT61_RESPONSES_STREAM=0|false 可一键回退整包模式。 */
export function shouldStreamResponsesApi(): boolean {
  const raw = String(process.env.GPT61_RESPONSES_STREAM ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

// 模型 ID 仅在服务端路由，前端与历史请求保留用户选择。
export const AUTO_MODEL_ROUTE_TABLE = {
  fast: 'moonshot:kimi-k3.1-pro-highspeed',
  strong: 'moonshot:kimi-k3.1-pro',
} as const;

export function resolveTurnModel(requestedModel: string, budget: { phase?: string; effort: 'low' | 'high' }): string {
  if (requestedModel !== 'auto') return requestedModel;
  const strong = budget.effort === 'high' || budget.phase === 'visual_qa' || budget.phase === 'repair';
  return AUTO_MODEL_ROUTE_TABLE[strong ? 'strong' : 'fast'];
}

type ResponsesOptions = {
  attemptsUsed?: number;
  disableTools?: boolean;
  preflight?: TurnPreflight;
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  // 手动选模仅允许原模型重试。阶段建议独立于显式请求和通道覆盖。
  fixedModel?: boolean;
  turnEffort?: 'low' | 'high';
  onRequestBudget?: (model: string, effort: string | null) => void;
  maxOutputTokens?: number;
};

export function buildResponsesToolRequest(
  model: string,
  messages: Array<Record<string, unknown>>,
  tools: typeof allCanvasAITools,
  forceAsk = false,
  options: ResponsesOptions = {},
): Record<string, unknown> {
  const sub2api = isSub2ApiTextModel(model);
  const effort = options.reasoningEffort ?? (sub2api ? resolveSub2ApiReasoningEffort(undefined, options.turnEffort) : undefined);
  return {
    model: normalizeTextLlmModel(model),
    input: buildResponsesInput(messages),
    ...(tools.length ? {
      tools: tools.map((tool) => ({
        type: 'function',
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
      })),
      tool_choice: options.disableTools ? 'none' : forceAsk ? { type: 'function', name: 'ask_user' } : 'auto',
    } : {}),
    ...(effort ? { reasoning: { effort } } : {}),
    stream: sub2api || shouldStreamResponsesApi(),
    max_output_tokens: options.maxOutputTokens ?? Number(process.env.CANVAS_AGENT_MAX_TOKENS || 16384),
  };
}

export function normalizeResponsesToolResponse(data: Record<string, unknown>): Record<string, unknown> {
  const output = Array.isArray(data.output) ? data.output as Array<Record<string, unknown>> : [];
  let text = '';
  let reasoning = '';
  const toolCalls: Array<Record<string, unknown>> = [];
  for (const item of output) {
    if (item?.type === 'function_call') {
      const callId = String(item.call_id || item.id || `call-${toolCalls.length}`);
      const name = String(item.name || '').trim();
      toolCalls.push({
        id: callId,
        type: 'function',
        function: {
          name,
          arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? null),
        },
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
    const content = Array.isArray(item?.content) ? item.content as Array<Record<string, unknown>> : [];
    for (const part of content) {
      if (typeof part?.text === 'string' && (part.type === 'output_text' || part.type === 'text')) {
        text += part.text;
      }
    }
  }
  if (!text && typeof data.output_text === 'string') text = data.output_text;
  const message: Record<string, unknown> = { role: 'assistant', content: text };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length) message.tool_calls = toolCalls;
  const rawUsage = data.usage && typeof data.usage === 'object' ? data.usage as Record<string, unknown> : undefined;
  const usage = normalizeResponsesUsage(rawUsage);
  return {
    sourceProvider: 'openai_responses',
    choices: [{ message, finish_reason: data.error || data.incomplete_details || (data.status && data.status !== 'completed')
      ? 'incomplete' : toolCalls.length ? 'tool_calls' : 'stop' }],
    ...(usage ? { usage } : {}),
  };
}

export function extractFetchErrorMeta(error: unknown): {
  name: string;
  message: string;
  causeCode: string;
  causeErrno: string;
  causeMessage: string;
} {
  const row = (error || {}) as {
    name?: unknown;
    message?: unknown;
    cause?: { code?: unknown; errno?: unknown; message?: unknown };
  };
  const name = typeof row.name === 'string' && row.name ? row.name : (error instanceof Error ? error.name : 'Error');
  const message = typeof row.message === 'string' && row.message ? row.message : String(error || 'fetch failed');
  const causeCode = String(row.cause?.code || '').trim();
  const causeErrno = row.cause?.errno !== undefined && row.cause?.errno !== null ? String(row.cause.errno).trim() : '';
  const causeMessage = String(row.cause?.message || '').trim();
  return { name, message, causeCode, causeErrno, causeMessage };
}

export function formatFetchErrorDetail(error: unknown): string {
  const { message, causeCode, causeMessage } = extractFetchErrorMeta(error);
  const parts = [causeCode, causeMessage].filter((part, index, list) => Boolean(part) && list.indexOf(part) === index);
  const cause = parts.join(': ');
  return cause && !message.includes(cause) ? `${message}（cause: ${cause}）` : message;
}

export class ModelConnectTimeoutError extends Error {
  readonly code = 'UND_ERR_CONNECT_TIMEOUT';
}

function failFastOnConnectTimeout(error: unknown): void {
  const err = error as { code?: unknown; cause?: { code?: unknown } } | null;
  if (err?.code === 'UND_ERR_CONNECT_TIMEOUT' || err?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT') {
    throw new ModelConnectTimeoutError('无法连接模型服务（连接超时），请切换模型后重试。');
  }
}

function isRetryableResponsesError(error: unknown): boolean {
  const row = (error || {}) as { name?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } };
  const name = String(row.name || '');
  if (name === 'TimeoutError' || name === 'AbortError') return true;
  const text = `${name} ${String(row.message || '')} ${String(row.cause?.code || '')} ${String(row.cause?.message || '')}`;
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_(?:CONNECT|HEADERS|SOCKET)|TimeoutError|AbortError|timed out|aborted due to timeout|socket disconnected|fetch failed/i.test(text);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('请求已中止'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('请求已中止'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// 保留稳定前缀不代表授权。上游即使忽略 none，也不能暴露可执行调用。
function textOnlyResult(data: Record<string, unknown>) {
  if (Array.isArray(data.choices)) {
    for (const choice of data.choices) {
      if (choice?.message) {
        delete choice.message.tool_calls;
        delete choice.message.function_call;
      }
    }
  }
  return data;
}

function retryWithoutTools(body: Record<string, unknown>, status: number, raw: string, channel: string) {
  if (!body.tools || ![400, 422].includes(status)
    || !(/tool[_ -]?choice|\btools?\b/i.test(raw)
      || (body.tool_choice === 'none' && /unsupported[_ ]parameter|parameters are not supported/i.test(raw)))) return false;
  // 仅上游明确拒绝工具协议时才降级。强制调用先退到 auto，再考虑纯文本。
  if (typeof body.tool_choice === 'object') {
    body.tool_choice = 'auto';
    return true;
  }
  delete body.tools;
  delete body.tool_choice;
  console.warn('[canvas-agent] retryWithoutTools', JSON.stringify({ channel, status }));
  return true;
}

export async function callModelViaResponses(
  model: string,
  messages: Array<Record<string, unknown>>,
  tools: typeof allCanvasAITools,
  forceAsk: boolean,
  signal: AbortSignal,
  options: ResponsesOptions = {},
  stage = '',
  onUsage?: (model: string, usage: Record<string, unknown>) => void,
  onTextDelta?: (text: string) => void,
  onThinkingDelta?: (text: string) => void,
  onToolCallDelta?: (delta: ToolCallDelta) => void,
): Promise<Record<string, unknown>> {
  const { apiBase, apiKey } = resolveTextLlmEnv(model);
  if (!apiBase || !apiKey) throw new Error(textLlmConfigError(model));
  const fallbackModel = options.fixedModel ? '' : configuredFallbackModel();
  const allowTools = tools.length > 0 && !options.disableTools;
  const build = () => buildResponsesToolRequest(model, messages, tools, forceAsk, options);
  const body = options.preflight
    ? await options.preflight.prepare(model, messages, options.maxOutputTokens ?? modelContextProfile(model).maxOutputTokens, build)
    : build();
  const effort = (body.reasoning as { effort?: string } | undefined)?.effort;
  options.onRequestBudget?.(model, effort ?? null);
  const label = isSub2ApiTextModel(model) ? 'Sub2API' : 'GPT-6.1';
  const streamEnabled = Boolean(body.stream);
  let lastError: unknown = null;
  for (let attempt = options.attemptsUsed ?? 0; attempt < MODEL_ATTEMPTS; attempt += 1) {
    const remaining = MODEL_ATTEMPTS - attempt - 1;
    const hasFallback = remaining > 0 && Boolean(fallbackModel && model !== fallbackModel);
    if (signal.aborted) throw new Error('请求已中止');
    const attemptCtrl = new AbortController();
    let timedOut = false;
    let timeoutKind = '';
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let emittedOutput = false;
    let emittedThinking = false;
    const attemptOnTextDelta = (text: string) => {
      if (text) emittedOutput = true;
      onTextDelta?.(text);
    };
    const attemptOnThinkingDelta = (text: string) => {
      if (text) emittedThinking = true;
      onThinkingDelta?.(text);
    };
    const onAbort = () => attemptCtrl.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { timedOut = true; timeoutKind = 'idle'; attemptCtrl.abort(); }, MODEL_IDLE_MS);
    };
    const totalTimer = setTimeout(() => { timedOut = true; timeoutKind = 'total'; attemptCtrl.abort(); }, 240_000);
    resetIdle();
    try {
      let imageCount = 0;
      for (const item of Array.isArray(body.input) ? body.input : []) {
        if (!Array.isArray(item.content)) continue;
        for (const part of item.content) if (part.type === 'input_image') imageCount++;
      }
      console.log('[canvas-agent] responses request', JSON.stringify({ channel: label, attempt: attempt + 1, imageCount }));
      const response = await postApimartResponses(apiBase, apiKey, body, {
        signal: attemptCtrl.signal,
        ...(streamEnabled ? { headers: { Accept: 'text/event-stream, application/json' } } : {}),
      });
      if ([429, 500, 502, 503, 504].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        lastError = new Error(`${label} responses HTTP ${response.status}`);
        const canSwitch = hasFallback && [502, 503, 504].includes(response.status);
        if (remaining > (canSwitch ? 1 : 0)) {
          await abortableSleep(retryDelay(attempt, response.status), signal);
          continue;
        }
        if (canSwitch) {
          return callModel(fallbackModel, messages, allowTools, signal, forceAsk, tools, stage, onUsage, true, onTextDelta, onThinkingDelta, onToolCallDelta, { ...options, attemptsUsed: attempt + 1 });
        }
        throw lastError;
      }
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      if (response.ok && contentType.includes('text/event-stream') && response.body) {
        const parsedSse = await readResponsesSseBody(response, {
          signal: attemptCtrl.signal,
          onChunk: resetIdle,
          onTextDelta: attemptOnTextDelta,
          onThinkingDelta: attemptOnThinkingDelta,
          onToolOutput() { emittedOutput = true; },
          onToolCallDelta: allowTools && body.tools ? onToolCallDelta : undefined,
        });
        if (parsedSse.data.usage) onUsage?.(model, parsedSse.data.usage as Record<string, unknown>);
        return allowTools && body.tools ? parsedSse.data : textOnlyResult(parsedSse.data);
      }
      const raw = await response.text();
      if (remaining > 0 && retryWithoutTools(body, response.status, raw, label + '/responses')) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new Error(`${label} responses 返回非 JSON（HTTP ${response.status}）`);
      }
      if (!response.ok) {
        const error = (parsed.error || {}) as { message?: unknown };
        throw new Error(String(error.message || `${label} responses HTTP ${response.status}`));
      }
      const data = normalizeResponsesToolResponse(parsed);
      const message = (data.choices as Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>)[0]?.message;
      if (typeof message?.content === 'string' && message.content) attemptOnTextDelta(message.content);
      if (typeof message?.reasoning_content === 'string' && message.reasoning_content) attemptOnThinkingDelta(message.reasoning_content);
      if (data.usage) onUsage?.(model, data.usage as Record<string, unknown>);
      return allowTools && body.tools ? data : textOnlyResult(data);
    } catch (error) {
      lastError = error;
      if (signal.aborted || (error instanceof Error && error.message === '请求已中止')) {
        throw new Error('请求已中止');
      }
      failFastOnConnectTimeout(error);
      if (timedOut) {
        console.warn('[canvas-agent] responses llm timeout', {
          model,
          timeoutKind,
          receivedThinking: emittedThinking,
          emittedOutput,
        });
        if (emittedOutput) {
          throw new Error('模型请求超时（60s 无有效进展 / 240s 总时长），已接收部分正文或工具调用，停止重试。');
        }
        if (hasFallback) {
          return callModel(fallbackModel, messages, allowTools, signal, forceAsk, tools, stage, onUsage, true, onTextDelta, onThinkingDelta, onToolCallDelta, { ...options, attemptsUsed: attempt + 1 });
        }
        if (remaining > 0) {
          await abortableSleep(retryDelay(attempt), signal);
          continue;
        }
        throw new Error(`${label} responses 请求超时（60s 无有效进展 / 240s 总时长）。`);
      }
      const errMeta = extractFetchErrorMeta(error);
      const retryable = isRetryableResponsesError(error);
      const willRetry = !emittedOutput && remaining > (hasFallback ? 1 : 0) && retryable;
      const failover = !emittedOutput && !willRetry && hasFallback && retryable ? fallbackModel : 'none';
      console.warn('[canvas-agent] responses llm network error', {
        model,
        attempt: attempt + 1,
        maxAttempts: MODEL_ATTEMPTS,
        emittedOutput,
        name: errMeta.name,
        message: errMeta.message,
        causeCode: errMeta.causeCode,
        causeErrno: errMeta.causeErrno,
        causeMessage: errMeta.causeMessage,
        willRetry,
        failover,
      });
      if (emittedOutput) {
        throw new Error(`${label} responses 流式中断（已接收部分正文或工具调用，停止重试）：${formatFetchErrorDetail(error)}`);
      }
      if (willRetry) {
        await abortableSleep(retryDelay(attempt), signal);
        continue;
      }
      if (failover !== 'none') {
        return callModel(fallbackModel, messages, allowTools, signal, forceAsk, tools, stage, onUsage, true, onTextDelta, onThinkingDelta, onToolCallDelta, { ...options, attemptsUsed: attempt + 1 });
      }
      throw new Error(`${label} responses 请求失败：${formatFetchErrorDetail(error)}`);
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      signal.removeEventListener('abort', onAbort);
    }
  }
  throw new Error(`${label} responses 请求失败：${formatFetchErrorDetail(lastError)}`);
}

/**
 * APIMart gpt-6.1 系列在 /v1/chat/completions 带 function tools 时，
 * 只要 reasoning_effort 不是 'none' 就会被上游 400 拒绝；而该模型又不接受 none。
 * 因此带 tools 的 GPT-6.1 请求必须走 /v1/responses，不能进入 chat/completions。
 */
export function applyChatCompletionsToolReasoning(
  body: Record<string, unknown>,
  model: string,
): Record<string, unknown> {
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  const normalized = String(model || '').trim().toLowerCase().replace(/^apimart:/, '');
  if (hasTools && /^gpt-6\.1(?:$|[-_.:/])/.test(normalized)) {
    body.reasoning_effort = 'none';
  }
  return body;
}

function moonshotEffort(raw: unknown) {
  const value = String(raw || '').trim().toLowerCase();
  return value === 'low' || value === 'high' || value === 'max' ? value : undefined;
}

export function resolveMoonshotReasoningEffort(
  raw?: string, fallback: 'low' | 'high' = 'high',
): 'low' | 'high' | 'max' {
  return moonshotEffort(raw) ?? moonshotEffort(process.env.MOONSHOT_REASONING_EFFORT)
    ?? (fallback === 'low' ? 'low' : 'high');
}

export function reasoningTokenCount(usage: Record<string, unknown>): number | null {
  const completion = usage.completion_tokens_details as { reasoning_tokens?: unknown } | undefined;
  const output = usage.output_tokens_details as { reasoning_tokens?: unknown } | undefined;
  const count = completion?.reasoning_tokens ?? output?.reasoning_tokens ?? usage.reasoning_tokens;
  return typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : null;
}

function configuredFallbackModel(): string {
  const fallback = process.env.CANVAS_AGENT_FALLBACK_MODEL?.trim();
  return fallback ? resolveAgentTextModel(fallback) : '';
}

export async function callModel(
  model: string,
  messages: Array<Record<string, unknown>>,
  tools: boolean,
  signal: AbortSignal,
  forceAsk = false,
  allowedTools: typeof allCanvasAITools = allCanvasAITools,
  stage = '',
  onUsage?: (model: string, usage: Record<string, unknown>) => void,
  includeThinking = true,
  onTextDelta?: (text: string) => void,
  onThinkingDelta?: (text: string) => void,
  onToolCallDelta?: (delta: ToolCallDelta) => void,
  responsesOptions: ResponsesOptions = {},
): Promise<Record<string, unknown>> {
  // 无阶段信息的直接调用兼容原来的 Pro 默认值，绝不将 auto 发给上游。
  model = resolveTurnModel(resolveAgentTextModel(model), {
    effort: responsesOptions.turnEffort ?? (responsesOptions.reasoningEffort === 'low' ? 'low' : 'high'),
  });
  const profile = modelContextProfile(model);
  const output = responsesOptions.maxOutputTokens ?? (tools ? profile.maxOutputTokens : profile.closingOutputTokens);
  const { apiBase, apiKey } = resolveTextLlmEnv(model);
  if (!apiBase || !apiKey) throw new Error(textLlmConfigError(model));
  const routedModel = normalizeTextLlmModel(model);
  const historyHasToolMessages = messages.some(m => m.role === 'tool' || (Array.isArray(m.tool_calls) && m.tool_calls.length > 0));
  if (apiBase !== 'fixture://text-llm' && shouldUseResponsesApiForTools(model, tools || historyHasToolMessages)) {
    return callModelViaResponses(
      model,
      messages,
      allowedTools,
      forceAsk,
      signal,
      { ...responsesOptions, disableTools: !tools, maxOutputTokens: output },
      stage,
      onUsage,
      onTextDelta,
      onThinkingDelta,
      onToolCallDelta,
    );
  }
  const isAnthropic = isAnthropicTextModel(routedModel);
  const isMoonshot = isMoonshotTextModel(model);
  // 回退重新进入 callModel，始终从原消息投影；Anthropic 在 toAnthropicRequest 内统一处理。
  const sourceProvider = isAnthropic ? 'anthropic' : isMoonshot ? 'moonshot' : 'chat_generic';
  const outboundMessages = () => isAnthropic
    ? messages
    : normalizeOutboundMessages(messages, sourceProvider).map((message, index) => {
      if (index !== 0 || message.role !== 'system' || !Array.isArray(message.content)) return message;
      const text = (message.content as Array<Record<string, unknown>>)
        .map((part) => String(part.text || ''))
        .filter(Boolean)
        .join('\n');
      return { ...message, content: text };
    });
  const fallbackModel = responsesOptions.fixedModel ? '' : configuredFallbackModel();
  const keepToolsForNone = allowedTools.length > 0 && (isMoonshot || (isAnthropic && historyHasToolMessages));
  const outboundTools = isMoonshot
    ? allowedTools.map((tool) => ({
      ...tool,
      function: {
        ...tool.function,
        strict: false,
      },
    }))
    : allowedTools;
  const build = () => applyChatCompletionsToolReasoning(augmentChatCompletionsBody(routedModel, {
    model: routedModel,
    messages: outboundMessages(),
    max_tokens: output,
    stream: true,
    ...(isMoonshot ? {
      reasoning_effort: resolveMoonshotReasoningEffort(
        responsesOptions.reasoningEffort, includeThinking && tools ? responsesOptions.turnEffort : 'low',
      ),
      stream_options: { include_usage: true },
    } : {}),
    ...(!includeThinking && isAnthropic ? { anthropicThinking: false } : {}),
    ...(tools
      ? {
        tools: outboundTools,
        // Google 系（RunningHub）对 tool_choice=对象/required 支持不好：
        // 会变成 length 截断 + 用正文描述调用。这里只给它 auto，靠提示词约束。
        // Kimi 思考模式不接受指定函数；分段首轮仍只有 ask_user 可选。
        tool_choice: forceAsk && !(isMoonshot && includeThinking) && !/^google\//i.test(routedModel)
          ? { type: 'function', function: { name: 'ask_user' } }
          : 'auto',
      }
      : keepToolsForNone
        ? {
          tools: outboundTools,
          tool_choice: 'none',
        }
        : {}),
  }), routedModel);
  const wire = (payload: Record<string, unknown>) => isAnthropic ? toAnthropicRequest(payload, includeThinking) : payload;
  const body = responsesOptions.preflight
    ? await responsesOptions.preflight.prepare(model, messages, output, build, wire)
    : build();
  responsesOptions.onRequestBudget?.(model, typeof body.reasoning_effort === 'string' ? body.reasoning_effort : null);
  let response: Awaited<ReturnType<typeof postTextLlm>>;
  let raw = '';
  let data: Record<string, unknown> = {};
  const outgoingMessages = Array.isArray((body as { messages?: unknown }).messages)
    ? (body as { messages: Array<Record<string, unknown>> }).messages
    : [];
  const messageChars = outgoingMessages.reduce((sum, message) => {
    const content = (message as { content?: unknown }).content;
    if (typeof content === 'string') return sum + content.length;
    if (Array.isArray(content)) return sum + JSON.stringify(content).length;
    return sum;
  }, 0);
  const imageCount = outgoingMessages.reduce((sum, message) => {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) return sum;
    return sum + content.filter((part) => (part as { type?: string })?.type === 'image_url').length;
  }, 0);
  console.log('[canvas-agent] llm request', {
    model,
    messageChars,
    imageCount,
    tools: Array.isArray((body as { tools?: unknown }).tools) ? ((body as { tools: unknown[] }).tools.length) : 0,
    tool_choice: (body as { tool_choice?: unknown }).tool_choice,
    reasoning_effort: (body as { reasoning_effort?: unknown }).reasoning_effort,
    stream: (body as { stream?: unknown }).stream,
  });
  for (let attempt = responsesOptions.attemptsUsed ?? 0; attempt < MODEL_ATTEMPTS; attempt += 1) {
    const remaining = MODEL_ATTEMPTS - attempt - 1;
    const hasFallback = remaining > 0 && Boolean(fallbackModel && model !== fallbackModel);
    if (signal.aborted) throw new Error('请求已中止');
    const attemptCtrl = new AbortController();
    if (attempt && responsesOptions.preflight && Buffer.byteLength(JSON.stringify(wire(body))) > profile.maxBytes) {
      throw new PreflightLimit('重试请求超过字节上限，停止调用工具。');
    }
    const attemptStartedAt = Date.now();
    let timedOut = false;
    let timeoutKind = '';
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let emittedOutput = false;
    let emittedThinking = false;
    const attemptOnTextDelta = (text: string) => {
      if (text) emittedOutput = true;
      onTextDelta?.(text);
    };
    const attemptOnThinkingDelta = (text: string) => {
      if (text) emittedThinking = true;
      onThinkingDelta?.(text);
    };
    const onAbort = () => attemptCtrl.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { timedOut = true; timeoutKind = 'idle'; attemptCtrl.abort(); }, MODEL_IDLE_MS);
    };
    const totalTimer = setTimeout(() => { timedOut = true; timeoutKind = 'total'; attemptCtrl.abort(); }, 240_000);
    resetIdle();
    try {
      response = await postTextLlm(routedModel, apiBase, apiKey, body, { signal: attemptCtrl.signal });
      const parsedResponse = await readLlmResponseBody(response, resetIdle, attemptOnTextDelta, attemptOnThinkingDelta,
        (delta) => {
          emittedOutput = true;
          if (tools && body.tools) onToolCallDelta?.(delta);
        }, attemptCtrl.signal);
      raw = parsedResponse.raw;
      data = parsedResponse.data;
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.message === '请求已中止')) {
        throw new Error('请求已中止');
      }
      failFastOnConnectTimeout(error);
      if (timedOut) {
        console.warn('[canvas-agent] llm timeout', {
          model,
          timeoutKind,
          waitedSec: Math.round((Date.now() - attemptStartedAt) / 1000),
          receivedThinking: emittedThinking || /thinking|reasoning/i.test(raw),
          failover: hasFallback && !emittedOutput ? fallbackModel : 'none',
        });
        if (emittedOutput) {
          throw new Error('模型请求超时（60s 无有效进展 / 240s 总时长），已接收部分正文或工具调用，停止重试。');
        }
        if (hasFallback) {
          return callModel(fallbackModel, messages, tools, signal, forceAsk, allowedTools, stage, onUsage, includeThinking, onTextDelta, onThinkingDelta, onToolCallDelta, { ...responsesOptions, attemptsUsed: attempt + 1 });
        }
        if (attempt < 1 && ['storyboard_runs', 'compose'].includes(String(stage || ''))) {
          delete (body as Record<string, unknown>).tools;
          delete (body as Record<string, unknown>).tool_choice;
          const bodyMessages = Array.isArray((body as { messages?: unknown }).messages)
            ? (body as { messages: Array<Record<string, unknown>> }).messages
            : [];
          (body as { messages: unknown }).messages = [
            ...bodyMessages,
            {
              role: 'system',
              content: '本次请求超时。请直接用清晰的中文正文回复当前任务结论与下一步建议，不要调用任何工具。',
            },
          ];
          await abortableSleep(800, signal);
          continue;
        }
        throw new Error('模型请求超时（60s 无有效进展 / 240s 总时长）。');
      }
      const errMeta = extractFetchErrorMeta(error);
      const willRetry = !emittedOutput && remaining > (hasFallback ? 1 : 0);
      const failover = !emittedOutput && !willRetry && hasFallback ? fallbackModel : 'none';
      console.warn('[canvas-agent] llm network error', {
        model,
        attempt: attempt + 1,
        maxAttempts: MODEL_ATTEMPTS,
        waitedSec: Math.round((Date.now() - attemptStartedAt) / 1000),
        emittedOutput,
        name: errMeta.name,
        message: errMeta.message,
        causeCode: errMeta.causeCode,
        causeErrno: errMeta.causeErrno,
        causeMessage: errMeta.causeMessage,
        willRetry,
        failover,
      });
      if (emittedOutput) {
        throw new Error(`模型流式中断（已接收部分正文或工具调用，停止重试）：${formatFetchErrorDetail(error)}`);
      }
      if (willRetry) {
        await abortableSleep(retryDelay(attempt), signal);
        continue;
      }
      if (failover !== 'none') {
        return callModel(fallbackModel, messages, tools, signal, forceAsk, allowedTools, stage, onUsage, includeThinking, onTextDelta, onThinkingDelta, onToolCallDelta, { ...responsesOptions, attemptsUsed: attempt + 1 });
      }
      throw new Error(formatFetchErrorDetail(error));
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      signal.removeEventListener('abort', onAbort);
    }
    if (!emittedOutput && remaining > 0 && retryWithoutTools(body, response.status, raw, 'chat')) continue;
    const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
    const attemptFinish = String(choice?.finish_reason || '');
    // 成功响应的正文、推理和工具参数都可能提到 refusal，只有上游拒绝信号才是错误。
    const refusal = choice?.message?.refusal;
    const errorText = data.error ? JSON.stringify(data.error) : response.ok ? '' : raw;
    const refused = attemptFinish === 'refusal' || attemptFinish === 'content_filter'
      || (typeof refusal === 'string' && Boolean(refusal.trim()))
      || /REFUSAL|blocked by the model safety system/i.test(errorText);
    const malformed = attemptFinish === 'malformed_function_call'
      || /request parameters are not supported by this model/i.test(raw);
    const transient = !response.ok && (
      [429, 500, 502, 503, 504].includes(response.status)
      || /temporarily unavailable|overloaded|rate limit/i.test(raw)
    );
    if (!emittedOutput && !response.ok && hasFallback && [502, 503, 504].includes(response.status)) {
      return callModel(fallbackModel, messages, tools, signal, forceAsk, allowedTools, stage, onUsage, includeThinking, onTextDelta, onThinkingDelta, onToolCallDelta, { ...responsesOptions, attemptsUsed: attempt + 1 });
    }
    if (refused) {
      if (!emittedOutput && hasFallback) {
        return callModel(fallbackModel, messages, tools, signal, forceAsk, allowedTools, stage, onUsage, includeThinking, onTextDelta, onThinkingDelta, onToolCallDelta, { ...responsesOptions, attemptsUsed: attempt + 1 });
      }
      throw new Error('模型拒绝生成，请调整描述后重试。');
    }
    if (!emittedOutput && ((malformed && (tools || !isMoonshot)) || transient) && remaining > 0) {
      if (malformed) {
        delete (body as Record<string, unknown>).tools;
        delete (body as Record<string, unknown>).tool_choice;
        const bodyMessages = Array.isArray((body as { messages?: unknown }).messages)
          ? (body as { messages: Array<Record<string, unknown>> }).messages
          : [];
        (body as { messages: unknown }).messages = [
          ...bodyMessages,
          {
            role: 'system',
            content: '上一轮工具调用格式异常，请不要输出非法工具调用，直接用清晰的中文正文回复用户，或说明当前任务进展与下一步建议。',
          },
        ];
      }
      await abortableSleep(retryDelay(attempt, response.status), signal);
      continue;
    }
    break;
  }
  // 被截断时把 finish_reason 打出来，方便判断是 token 预算还是上游问题。
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const finishReason = (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason;
  if (typeof finishReason === 'string' && finishReason && finishReason !== 'stop') {
    console.warn('[canvas-agent] finish_reason', finishReason, data.usage || {});
  }
  // 每次调用都打 usage：排查「提示词大 → 烧钱」时看这一行就够。
  const usage = (data as { usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } }).usage;
  if (usage) {
    const cache = usage as {
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
      cached_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number; cache_creation_input_tokens?: number; cache_write_tokens?: number };
    };
    console.log('[canvas-agent] usage', model, {
      prompt: usage.prompt_tokens,
      completion: usage.completion_tokens,
      reasoning_tokens: reasoningTokenCount(usage),
      total: usage.total_tokens,
      cache_creation_input_tokens: cache.cache_creation_input_tokens ?? cache.prompt_tokens_details?.cache_creation_input_tokens ?? cache.prompt_tokens_details?.cache_write_tokens ?? 0,
      cache_read_input_tokens: cache.cache_read_input_tokens ?? cache.prompt_tokens_details?.cached_tokens ?? cache.cached_tokens ?? 0,
    });
    onUsage?.(model, usage as unknown as Record<string, unknown>);
  }
  if (!response.ok) {
    console.warn('[canvas-agent] llm http error', {
      status: response.status,
      model,
      raw: raw.slice(0, 500),
    });
    const error = data.error as { message?: unknown } | undefined;
    const rawDetail = raw.slice(0, 200).trim();
    throw new Error(String(error?.message || `上游接口错误 (${response.status})${rawDetail ? `：${rawDetail}` : ''}`));
  }
  return { ...(tools && body.tools ? data : textOnlyResult(data)), sourceProvider };
}
