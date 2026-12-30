import { Resolver } from "node:dns/promises";
import { Agent, ProxyAgent, fetch as undiciFetch } from "undici";
import { postAnthropicMessages } from "./anthropicMessagesAdapter.js";

import { createFakeTextLlmResponse } from "./fakeTextLlmProvider.js";

/** RunningHub OpenAI-compatible text LLM (glm-*, google/*, qwen/*, ...); supports multimodal via image_url content parts */
export const RUNNINGHUB_LLM_DEFAULT_BASE = "https://llm.runninghub.ai";

/** APIMart OpenAI Chat Completions（gemini-3.5-flash 等多模态 Gemini） */
export const APIMART_DEFAULT_BASE = "https://api.apimart.ai";

/** Moonshot / Kimi 官方直连 OpenAI Chat Completions */
export const MOONSHOT_DEFAULT_BASE = "https://api.moonshot.cn/v1";

export function stripBearerKey(key: string): string {
  let k = String(key || "").trim();
  if (/^bearer\s+/i.test(k)) k = k.replace(/^bearer\s+/i, "").trim();
  return k;
}

export function isRunningHubChatModel(model: string): boolean {
  const m = normalizeTextLlmModel(model).toLowerCase();
  if (!m) return false;
  // RunningHub 聚合了 glm / google / qwen / deepseek / openai 等带命名空间的模型。
  return m === "glm-5.1"
    || m.startsWith("glm-")
    || m.startsWith("google/")
    || m.startsWith("qwen/")
    || m.startsWith("deepseek/")
    || m.startsWith("openai/")
    || m.startsWith("anthropic/");
}

export type TextLlmProvider = 'runninghub' | 'apimart' | 'moonshot' | 'sub2api' | 'default';

/** 剥离供应商前缀，返回供应商与真实模型 ID。 */
export function parseTextLlmModel(model: string): { provider: TextLlmProvider; model: string } {
  const raw = String(model || '').trim();
  const match = raw.match(/^(runninghub|apimart|moonshot|sub2api):(.+)$/i);
  if (!match) return { provider: 'default', model: raw };
  return { provider: match[1].toLowerCase() as TextLlmProvider, model: match[2].trim() };
}

export function normalizeTextLlmModel(model: string): string {
  return parseTextLlmModel(model).model;
}

export function isAnthropicTextModel(model: string): boolean {
  const m = normalizeTextLlmModel(model).toLowerCase();
  return m.startsWith('anthropic/') || m.startsWith('claude-');
}

export function isApimartTextModel(model: string): boolean {
  return parseTextLlmModel(model).provider === 'apimart';
}

export function isMoonshotTextModel(model: string): boolean {
  return parseTextLlmModel(model).provider === 'moonshot';
}

export function isSub2ApiTextModel(model: string): boolean {
  return parseTextLlmModel(model).provider === 'sub2api';
}

export function resolveSub2ApiReasoningEffort(raw = process.env.SUB2API_REASONING_EFFORT, turnEffort: 'low' | 'high' = 'high') {
  const effort = String(raw || '').trim().toLowerCase();
  return ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : turnEffort;
}

/** 仅 gemini-3.5-flash 走 APIMart Chat Completions；/v1/responses 仅支持 GPT 系列多模态 */
export function isApimartGeminiFlashModel(model: string): boolean {
  return String(model || "").trim().toLowerCase() === "gemini-3.5-flash";
}

export function normalizeOpenAiApiBase(apiBase: string): string {
  let cleanBase = String(apiBase || "").trim().replace(/\/+$/, "");
  if (!cleanBase) return "";
  if (!cleanBase.startsWith("http://") && !cleanBase.startsWith("https://")) {
    cleanBase = `https://${cleanBase}`;
  }
  if (!cleanBase.endsWith("/v1") && !cleanBase.includes("/v1/")) {
    cleanBase = `${cleanBase}/v1`;
  }
  return cleanBase;
}

export function chatCompletionsUrl(apiBase: string): string {
  const base = normalizeOpenAiApiBase(apiBase);
  if (!base) return "";
  return base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

export function responsesApiUrl(apiBase: string): string {
  const base = normalizeOpenAiApiBase(apiBase);
  if (!base) return "";
  return base.endsWith("/v1") ? `${base}/responses` : `${base}/v1/responses`;
}

export function textLlmEndpointUrl(_model: string, apiBase: string): string {
  return chatCompletionsUrl(apiBase);
}

export function buildTextLlmRequestBody(
  model: string,
  body: Record<string, unknown>
): Record<string, unknown> {
  return augmentChatCompletionsBody(model, body);
}

/** Route text LLM: glm-* → RunningHub; gemini-3.5-flash → APIMart; others → NINE_GRID_TEXT_* / THIRD_PARTY_* */
export function resolveTextLlmEnv(model?: string): { apiBase: string; apiKey: string } {
  if (String(process.env.TEXT_LLM_PROVIDER || "").trim().toLowerCase() === "fake") {
    return { apiBase: "fixture://text-llm", apiKey: "fixture" };
  }
  const parsed = parseTextLlmModel(String(model || ''));
  const m = parsed.model;
  if (parsed.provider === 'sub2api') {
    return {
      apiBase: normalizeOpenAiApiBase(process.env.SUB2API_BASE_URL || ''),
      apiKey: stripBearerKey((process.env.SUB2API_KEY || '').trim()),
    };
  }
  if (parsed.provider === 'apimart') {
    const apiBase = normalizeOpenAiApiBase(
      (process.env.APIMART_API_BASE || "").trim() || APIMART_DEFAULT_BASE
    );
    const apiKey = stripBearerKey((process.env.APIMART_API_KEY || "").trim());
    return { apiBase, apiKey };
  }
  if (parsed.provider === 'moonshot') {
    const apiBase = normalizeOpenAiApiBase(
      (process.env.MOONSHOT_API_BASE || "").trim() || MOONSHOT_DEFAULT_BASE
    );
    const apiKey = stripBearerKey((process.env.MOONSHOT_API_KEY || "").trim());
    return { apiBase, apiKey };
  }
  if (parsed.provider === 'runninghub' || isRunningHubChatModel(m)) {
    const apiBase = normalizeOpenAiApiBase(
      (process.env.RUNNINGHUB_LLM_API_BASE || "").trim() || RUNNINGHUB_LLM_DEFAULT_BASE
    );
    const apiKey = stripBearerKey(
      (process.env.RUNNINGHUB_LLM_API_KEY || "").trim() ||
        (process.env.RUNNINGHUB_API_KEY || "").trim() ||
        (process.env.STORYBOARD_IMAGE_API_KEY || "").trim() ||
        (process.env.NINE_GRID_TEXT_API_KEY || "").trim() ||
        (process.env.THIRD_PARTY_API_KEY || "").trim()
    );
    return { apiBase, apiKey };
  }
  if (isApimartGeminiFlashModel(m)) {
    const apiBase = normalizeOpenAiApiBase(
      (process.env.APIMART_API_BASE || "").trim() || APIMART_DEFAULT_BASE
    );
    const apiKey = stripBearerKey((process.env.APIMART_API_KEY || "").trim());
    return { apiBase, apiKey };
  }
  const base =
    (process.env.NINE_GRID_TEXT_API_BASE || "").trim() ||
    (process.env.THIRD_PARTY_API_BASE || "").trim();
  const apiKey = stripBearerKey(
    (process.env.NINE_GRID_TEXT_API_KEY || "").trim() ||
      (process.env.THIRD_PARTY_API_KEY || "").trim()
  );
  return { apiBase: normalizeOpenAiApiBase(base), apiKey };
}

/** RunningHub glm chat/completions extra fields per vendor docs */
export function augmentChatCompletionsBody(
  model: string,
  body: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  if (!isAnthropicTextModel(model)) {
    delete out.anthropicThinking;
  }
  // APIMart（含 api.apib.ai 大陆入口）默认 SSE 流式；服务端需完整 JSON 响应
  if (isApimartGeminiFlashModel(model) && out.stream === undefined) {
    out.stream = false;
  }
  if (!isRunningHubChatModel(model)) return out;
  const envEffort =
    String(process.env.RUNNINGHUB_LLM_REASONING_EFFORT || "").trim().toLowerCase();
  const requested = body.reasoning_effort !== undefined
    ? String(body.reasoning_effort).trim()
    : envEffort;
  // Google 系默认深思考会把单轮拖到数分钟；未显式要求 medium/high 时降到 low。
  if (String(model).trim().toLowerCase().startsWith("google/")) {
    const normalized = requested.toLowerCase();
    out.reasoning_effort = normalized === "medium" || normalized === "high" ? normalized : "low";
  } else if (String(model).trim().toLowerCase().startsWith("anthropic/")) {
    // Claude 不接受 reasoning_effort，传了会触发参数错误。
    delete out.reasoning_effort;
  } else if (requested) {
    out.reasoning_effort = requested;
  }
  Object.assign(out, {
    top_p: body.top_p !== undefined ? body.top_p : 1,
    presence_penalty: body.presence_penalty !== undefined ? body.presence_penalty : 0,
    frequency_penalty: body.frequency_penalty !== undefined ? body.frequency_penalty : 0,
  });
  if (body.temperature === undefined) out.temperature = 1;
  return out;
}

type ChatMessage = { role?: string; content?: unknown };

function convertContentToResponsesBlocks(content: unknown): Array<Record<string, string>> {
  if (typeof content === "string") {
    const text = content.trim();
    return text ? [{ type: "input_text", text }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks: Array<Record<string, string>> = [];
  for (const part of content) {
    if (typeof part === "string") {
      const text = part.trim();
      if (text) blocks.push({ type: "input_text", text });
      continue;
    }
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    if (p.type === "text" && typeof p.text === "string" && p.text.trim()) {
      blocks.push({ type: "input_text", text: p.text });
      continue;
    }
    const imageUrl =
      p.type === "image_url" && p.image_url && typeof p.image_url === "object"
        ? String((p.image_url as { url?: unknown }).url || "").trim()
        : "";
    if (imageUrl) blocks.push({ type: "input_image", image_url: imageUrl });
  }
  return blocks;
}

function convertMessagesToResponsesInput(
  messages: ChatMessage[]
): Array<{ role: string; content: Array<Record<string, string>> }> {
  const out: Array<{ role: string; content: Array<Record<string, string>> }> = [];
  for (const msg of messages) {
    const role = String(msg?.role || "user").trim() || "user";
    const blocks = convertContentToResponsesBlocks(msg?.content);
    if (!blocks.length && typeof msg?.content === "string" && msg.content.trim()) {
      blocks.push({ type: "input_text", text: msg.content.trim() });
    }
    if (!blocks.length) continue;
    out.push({ role, content: blocks });
  }
  return out;
}

/** chat/completions 请求体 → APIMart /v1/responses 请求体 */
export function buildApimartResponsesBody(
  model: string,
  body: Record<string, unknown>
): Record<string, unknown> {
  const messages = Array.isArray(body.messages) ? (body.messages as ChatMessage[]) : [];
  const input = convertMessagesToResponsesInput(messages);
  const out: Record<string, unknown> = {
    model: String(body.model || model || "gemini-3.5-flash").trim() || "gemini-3.5-flash",
    input,
    stream: body.stream ?? false,
  };
  if (body.max_tokens !== undefined) out.max_tokens = body.max_tokens;
  if (body.temperature !== undefined) out.temperature = body.temperature;
  if (body.top_p !== undefined) out.top_p = body.top_p;
  return out;
}

export function unwrapTextLlmResponseData(raw: Record<string, unknown>): Record<string, unknown> {
  const wrapped = raw.data;
  if (wrapped && typeof wrapped === "object" && !Array.isArray(wrapped)) {
    return wrapped as Record<string, unknown>;
  }
  return raw;
}

function textContentPart(part: unknown): string {
  if (typeof part === "string") return part;
  if (!part || typeof part !== "object") return "";
  const row = part as { type?: unknown; text?: unknown; thought?: unknown };
  const type = String(row.type || "").toLowerCase();
  if (type === "thinking" || type === "thought" || type === "reasoning" || row.thought === true) return "";
  return typeof row.text === "string" ? row.text : "";
}

export function textFromChatResponse(raw: Record<string, unknown>): string {
  const choices = raw.choices;
  if (!Array.isArray(choices) || !choices.length) return "";
  const first = choices[0] as { message?: { content?: unknown } };
  const content = first?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => textContentPart(part))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export function extractTextLlmMessageContent(model: string, raw: Record<string, unknown>): string {
  const data = unwrapTextLlmResponseData(raw);
  const fromChoices = textFromChatResponse(data);
  if (fromChoices.trim()) return fromChoices.trim();
  if (isApimartGeminiFlashModel(model)) {
    const output = data.output;
    if (Array.isArray(output)) {
      const chunks: string[] = [];
      for (const item of output) {
        if (!item || typeof item !== "object") continue;
        const content = (item as { content?: unknown }).content;
        if (typeof content === "string" && content.trim()) {
          chunks.push(content.trim());
          continue;
        }
        if (Array.isArray(content)) {
          for (const part of content) {
            const t = textContentPart(part).trim();
            if (t) chunks.push(t);
          }
        }
      }
      if (chunks.length) return chunks.join("\n");
    }
  }
  return "";
}

export function extractTextLlmErrorMessage(
  raw: Record<string, unknown>,
  status: number,
  fallback: string
): string {
  const err = raw.error;
  if (err && typeof err === "object") {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  if (typeof raw.message === "string" && raw.message.trim()) return raw.message.trim();
  return fallback || `上游接口错误 (${status})`;
}

let apimartIpCache: { host: string; ip: string; at: number } | null = null;
const APIMART_IP_CACHE_MS = 5 * 60 * 1000;

function isApimartHost(url: string): boolean {
  try {
    return /apimart\.ai$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

let apimartProxyAgent: ProxyAgent | null = null;
let apimartProxyUrlCache = '';

function apimartProxyDispatcher(): ProxyAgent | null {
  const proxyUrl = String(process.env.APIMART_PROXY_URL || '').trim();
  if (!proxyUrl) return null;
  try {
    const parsed = new URL(proxyUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  } catch {
    return null;
  }
  if (!apimartProxyAgent || apimartProxyUrlCache !== proxyUrl) {
    apimartProxyAgent = new ProxyAgent(proxyUrl);
    apimartProxyUrlCache = proxyUrl;
  }
  return apimartProxyAgent;
}

async function resolveApimartConnectIp(hostname: string): Promise<string> {
  const manual = String(process.env.APIMART_RESOLVE_IP || "").trim();
  if (manual) return manual;
  if (String(process.env.APIMART_DNS_FIX || "1").trim() === "0") return "";

  const now = Date.now();
  if (
    apimartIpCache &&
    apimartIpCache.host === hostname &&
    now - apimartIpCache.at < APIMART_IP_CACHE_MS
  ) {
    return apimartIpCache.ip;
  }

  try {
    const resolver = new Resolver();
    resolver.setServers(
      String(process.env.APIMART_DNS_SERVERS || "1.1.1.1,8.8.8.8")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const addrs = await resolver.resolve4(hostname);
    const ip = addrs[0] || "";
    if (ip) apimartIpCache = { host: hostname, ip, at: now };
    return ip;
  } catch {
    return "";
  }
}

/** APIMart / OneAPI 有时忽略 stream:false，仍返回 SSE；拼成 choices[0].message.content 供下游解析 */
export function parseTextLlmResponseBody(raw: string): Record<string, unknown> {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return {};

  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    /* fall through */
  }

  if (!/^\s*data:/im.test(trimmed)) {
    return { error: { message: trimmed.slice(0, 500) } };
  }

  let assembled = "";
  for (const line of trimmed.split(/\r?\n/)) {
    const m = /^data:\s*(.*)\s*$/i.exec(line.trim());
    if (!m) continue;
    const payload = m[1].trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const chunk = JSON.parse(payload) as Record<string, unknown>;
      const choices = chunk.choices;
      if (!Array.isArray(choices) || !choices.length) continue;
      const first = choices[0] as Record<string, unknown>;
      const delta = first.delta as { content?: unknown } | undefined;
      const message = first.message as { content?: unknown } | undefined;
      if (typeof delta?.content === "string") assembled += delta.content;
      else if (typeof message?.content === "string") assembled += message.content;
    } catch {
      /* skip malformed chunk */
    }
  }

  if (assembled.trim()) {
    return { choices: [{ message: { content: assembled.trim() } }] };
  }

  return { error: { message: trimmed.slice(0, 500) } };
}

const apimartAgentCache = new Map<string, { ip: string; agent: Agent }>();

async function fetchApimartWithDnsFix(url: string, init: RequestInit): Promise<Response> {
  const proxy = apimartProxyDispatcher();
  if (proxy) {
    return undiciFetch(url, { ...(init as Record<string, unknown>), dispatcher: proxy }) as Promise<Response>;
  }
  const parsed = new URL(url);
  const ip = await resolveApimartConnectIp(parsed.hostname);
  if (!ip) return fetch(url, init);

  let cached = apimartAgentCache.get(parsed.hostname);
  if (!cached || cached.ip !== ip) {
    if (cached) {
      void cached.agent.close().catch(() => {});
    }
    type LookupCallback = (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number
    ) => void;
    const lookup = (_hostname: string, _options: unknown, callback: LookupCallback) => {
      callback(null, [{ address: ip, family: 4 }]);
    };
    cached = {
      ip,
      agent: new Agent({
        connect: { lookup, servername: parsed.hostname },
      }),
    };
    apimartAgentCache.set(parsed.hostname, cached);
  }
  return undiciFetch(url, { ...(init as Record<string, unknown>), dispatcher: cached.agent }) as Promise<Response>;
}

export async function postTextLlm(
  model: string,
  apiBase: string,
  apiKey: string,
  body: Record<string, unknown>,
  init?: RequestInit
): Promise<Response> {
  if (String(process.env.TEXT_LLM_PROVIDER || "").trim().toLowerCase() === "fake") {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_FAKE_PROVIDER !== "1") {
      return new Response(
        JSON.stringify({ error: { message: "Fake text provider is disabled in production" } }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }
    return createFakeTextLlmResponse(
      body,
      process.env.TEXT_LLM_FAKE_SCENARIO || "direct",
      init?.signal,
    );
  }
  const url = textLlmEndpointUrl(model, apiBase);
  if (isAnthropicTextModel(model)) {
    return postAnthropicMessages(apiBase, apiKey, body, init);
  }
  const payload = buildTextLlmRequestBody(model, body);
  const requestInit: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...(init?.headers as Record<string, string> | undefined),
    },
    body: JSON.stringify(payload),
    signal: init?.signal,
  };
  if (isApimartHost(url)) return fetchApimartWithDnsFix(url, requestInit);
  return fetch(url, requestInit);
}

/** APIMart /v1/responses：GPT-6.1 系列带 function tools 时唯一可用的原生工具通道。 */
export async function postApimartResponses(
  apiBase: string,
  apiKey: string,
  body: Record<string, unknown>,
  init?: RequestInit
): Promise<Response> {
  const url = responsesApiUrl(apiBase);
  const requestInit: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...(init?.headers as Record<string, string> | undefined),
    },
    body: JSON.stringify(body),
    signal: init?.signal,
  };
  if (isApimartHost(url)) return fetchApimartWithDnsFix(url, requestInit);
  return fetch(url, requestInit);
}

export function textLlmConfigError(model?: string): string {
  const parsed = parseTextLlmModel(String(model || ''));
  if (parsed.provider === 'sub2api') {
    return '请在服务端配置 SUB2API_BASE_URL 和 SUB2API_KEY 后重启服务。';
  }
  if (parsed.provider === 'apimart') {
    return "请先在 .env 中配置 APIMART_API_KEY 并重启服务。";
  }
  if (parsed.provider === 'moonshot') {
    return "请先在 .env 中配置 MOONSHOT_API_KEY 并重启服务。";
  }
  if (isRunningHubChatModel(model || "")) {
    return "缺少 RunningHub 文本 LLM 配置。请在 .env 中设置 RUNNINGHUB_LLM_API_KEY（或复用 STORYBOARD_IMAGE_API_KEY），保存后重启 npm run dev。";
  }
  if (isApimartGeminiFlashModel(model || "")) {
    return "请先在 .env 中配置 APIMART_API_KEY 并重启服务。";
  }
  return "缺少文本 API 配置。请在 .env 中设置 NINE_GRID_TEXT_API_BASE（可选）与 NINE_GRID_TEXT_API_KEY，或设置 THIRD_PARTY_API_BASE 与 THIRD_PARTY_API_KEY，保存后重启 npm run dev。";
}
