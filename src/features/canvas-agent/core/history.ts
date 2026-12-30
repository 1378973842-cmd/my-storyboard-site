import { createHash } from 'node:crypto';
import { callModelViaResponses, reasoningTokenCount } from '../server/llmClient.js';
import { AGENT_MODEL_OPTIONS } from './agentModelOptions.js';
import {
  extractTextLlmMessageContent,
  isAnthropicTextModel,
  isMoonshotTextModel,
  isSub2ApiTextModel,
  normalizeTextLlmModel,
  parseTextLlmResponseBody,
  postTextLlm,
  resolveTextLlmEnv,
  unwrapTextLlmResponseData,
} from '../../../services/canvasTextLlmBridge.js';

/**
 * 会话压缩：只保留最近 N 轮原文；更早的只压「用户答应过什么」：
 * 已确认决定、已约定偏好、关键取舍。
 * 节点状态/游标/todo 不压：它们在账本文件与 [task_state] 里，压进历史会重复且过期。
 */
export type HistoryTurn = { id?: string; role: 'user' | 'assistant' | 'system'; content: string };

export type CompactedHistory = {
  kept: HistoryTurn[];
  digest: string;
};

export type CompactCacheEntry = {
  hash: string;
  digest: string;
  updatedAt: number;
  compactedCount?: number;
  prefixHash?: string;
};

export type CompactHistorySource = 'none' | 'cache' | 'llm' | 'regex';

export type CompactHistoryMode = 'none' | 'cache' | 'llm-full' | 'llm-rolling' | 'regex';

// 诊断只取已知模型、结束码和计数。缺失用量不能当成零消耗，原始响应不进入日志或 Trace。
export function summaryMetrics(model: string, maxOutputTokens: number, result?: Record<string, unknown>) {
  const finish = (result?.choices as { finish_reason?: unknown }[] | undefined)?.[0]?.finish_reason;
  const usage = (result?.usage ?? {}) as Record<string, unknown>;
  const output = usage.completion_tokens ?? usage.output_tokens;
  return {
    model: AGENT_MODEL_OPTIONS.some(item => item.id === model) || model === 'gemini-3.5-flash' ? model : 'custom',
    maxOutputTokens,
    finish_reason: typeof finish === 'string' && finish
      ? (['stop','length','incomplete','interrupted','content_filter','refusal','tool_calls'].includes(finish) ? finish : 'other')
      : null,
    outputTokens: typeof output === 'number' && Number.isSafeInteger(output) && output >= 0 ? output : null,
    reasoningTokens: reasoningTokenCount(usage),
  };
}

export type CompactHistoryLlmResult = CompactedHistory & {
  source: CompactHistorySource;
  mode: CompactHistoryMode;
  hash: string;
  olderCount: number;
  keptCount: number;
  digestChars: number;
  durationMs: number;
  deferred?: boolean;
  fallbackReason?: string;
  outboundModel?: string;
  metrics?: ReturnType<typeof summaryMetrics>;
};

export type CompactResult = CompactHistoryLlmResult;

export type CompactHistoryLlmOptions = {
  model?: string;
  cached?: CompactCacheEntry | null;
  pendingCache?: { flight: Promise<void>; read: () => CompactCacheEntry | null };
  /** 仅前台传入。按完整回放（含工具）和本轮输入判断是否可不等摘要。 */
  foreground?: { availableInput: number; fullInput?: () => readonly unknown[] };
  timeoutMs?: number;
  onPersistCache?: (entry: CompactCacheEntry) => void;
  summarizeWithLlm?: (transcript: string, model: string, timeoutMs: number) => Promise<string>;
};

const DIGEST_ITEM_MAX = 120;
const DIGEST_MAX = 2600;
const DEFAULT_KEEP_LAST = 16;
// v2 的非 Responses 摘要未验证 finish_reason，不能继续作为滚动种子。
const COMPACT_CACHE_VERSION = 'v3';

function estimateTokens(message: unknown): number {
  return Math.ceil(Buffer.byteLength(JSON.stringify(message)) / 2) + 8;
}

/** 前台与后台预压缩共用同一边界。只缩短原有保留窗口，至少留下最近 4 条。 */
export function resolveCompactKeep(turns: readonly HistoryTurn[], stage: string, availableInput: number): number {
  const countKeep = stage === 'storyboard_runs' ? 6
    : Math.max(4, Math.floor(Number(process.env.CANVAS_AGENT_COMPACT_THRESHOLD) || DEFAULT_KEEP_LAST));
  // 沿用 Preflight 的 UTF-8 字节估算，设下限避免小窗口下短对话频繁压缩。
  const softLimit = Math.max(8_192, availableInput * 0.5);
  let tokens = 0;
  for (let kept = 0; kept < Math.min(countKeep, turns.length); kept++) {
    tokens += estimateTokens(turns[turns.length - 1 - kept]);
    if (tokens > softLimit) return Math.max(4, kept);
  }
  return countKeep;
}

function sanitizeText(text: string): string {
  return String(text || '').replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '[inline-image]');
}

function clip(text: string, max: number): string {
  const value = sanitizeText(text).replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…`;
}

function pushUnique(list: string[], value: string, limit = 10): void {
  const text = clip(value, DIGEST_ITEM_MAX);
  if (!text || list.includes(text) || list.length >= limit) return;
  list.push(text);
}

const DECISION_CUES = /确认|就用|用.{0,6}档|砍掉|保留|改成|定稿|同意|可以|按这个|没问题|授权|直接重做|采用|选/;
const PREFERENCE_CUES = /称呼|语言|回答风格|别问|直接说|简短|详细|中文|英文|保留|偏好|喜欢/;
const TRADEOFF_CUES = /因为|理由|取舍|为了|宁可不|原因|所以砍/;
const REJECTION_CUES = /不要|别用|拒绝|不行|换掉|重做|重画|删掉|取消|不对|别再/;
// 仅在下一项有独立指令时切开，保留“不要红色，蓝色也不行”等并列约束的上下文。
const CUE_BOUNDARY = new RegExp('[，,。；;](?=\\s*(?:' +
  [REJECTION_CUES, TRADEOFF_CUES, PREFERENCE_CUES, DECISION_CUES].map(cue => cue.source).join('|') + '))');
const FAILURE_CUES = /失败|报错|超时|审核|未通过|断层|被拦截|已过期/;
const NODE_ID_PATTERN = /\b(?:gen|vid|img|prompt|ngrid)_[A-Za-z0-9_]+\b/g;

export function compactHistory(
  turns: readonly HistoryTurn[],
  keepLast = DEFAULT_KEEP_LAST,
): CompactedHistory {
  const keep = Math.max(1, Math.floor(Number(keepLast) || DEFAULT_KEEP_LAST));
  if (turns.length <= keep) return { kept: [...turns], digest: '' };
  const older = turns.slice(0, turns.length - keep);
  const kept = turns.slice(turns.length - keep);
  const decisions: string[] = [];
  const preferences: string[] = [];
  const tradeoffs: string[] = [];
  const rejections: string[] = [];
  const failures: string[] = [];
  const nodeIds: string[] = [];
  const nodeIdSet = new Set<string>();
  for (const turn of older) {
    const text = clip(turn.content, 400);
    const raw = sanitizeText(turn.content);
    for (const match of raw.matchAll(NODE_ID_PATTERN)) {
      const id = match[0];
      if (!nodeIdSet.has(id) && nodeIds.length < 12) {
        nodeIdSet.add(id);
        nodeIds.push(id);
      }
    }
    if (turn.role === 'system' || turn.role === 'assistant') {
      if (FAILURE_CUES.test(text)) pushUnique(failures, text, 6);
      continue;
    }
    for (const clause of text.split(CUE_BOUNDARY)) {
      if (REJECTION_CUES.test(clause)) pushUnique(rejections, clause, 8);
      if (TRADEOFF_CUES.test(clause)) pushUnique(tradeoffs, clause, 6);
      if (PREFERENCE_CUES.test(clause)) pushUnique(preferences, clause, 6);
      if (DECISION_CUES.test(clause)) pushUnique(decisions, clause, 10);
    }
  }
  if (!decisions.length && !preferences.length && !tradeoffs.length && !rejections.length) {
    // 没有明确决定时，保留最早与最近的用户发言，避免整段历史凭空消失。
    const users = older.filter((turn) => turn.role === 'user');
    for (const turn of [users[0], users[users.length - 1]].filter(Boolean)) {
      pushUnique(decisions, turn.content, 2);
    }
  }
  const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const lines = [
    `[history_summary] 本块记录截至 ${now} 的会话压缩摘要。`,
    '本摘要仅作触发器、不作真值源；恢复节点状态或参数前先查账本文件（anchors.md / storyboard.md）与 get_node_details，已创建行先查产物、有产物不重跑。',
    '如果它和更晚的消息、工具结果或账本文件冲突，以更晚的为准。',
    '',
  ];
  if (rejections.length) lines.push('口头拒绝与否定约束：', ...rejections.map((item) => `- ${item}`), '');
  if (failures.length) lines.push('历史失败原因：', ...failures.map((item) => `- ${item}`), '');
  if (nodeIds.length) lines.push('涉及节点：', ...nodeIds.map((item) => `- ${item}`), '');
  if (decisions.length) lines.push('已确认决定：', ...decisions.map((item) => `- ${item}`), '');
  if (preferences.length) lines.push('已约定偏好：', ...preferences.map((item) => `- ${item}`), '');
  if (tradeoffs.length) lines.push('关键取舍：', ...tradeoffs.map((item) => `- ${item}`), '');
  let digest = lines.join('\n').trim();
  const omitted = '\n…（其余条目已省略）';
  if (digest.length > DIGEST_MAX) digest = digest.slice(0, digest.lastIndexOf('\n', DIGEST_MAX - omitted.length)) + omitted;
  return { kept, digest };
}

const COMPACT_LLM_TRANSCRIPT_MAX = 16_000;
const COMPACT_LLM_TURN_MAX = 1_200;
const COMPACT_LLM_DEFAULT_TIMEOUT_MS = 35_000;
const COMPACT_LLM_MIN_TIMEOUT_MS = 5_000;
const COMPACT_LLM_MAX_TIMEOUT_MS = 60_000;

/**
 * 解析长对话 LLM 语义压缩超时时间：
 * 优先使用显式参数，其次读取 `CANVAS_AGENT_COMPACT_TIMEOUT_MS`，
 * 合法正数夹在 [5_000, 60_000] ms，缺省或非法值回落 35_000 ms。
 */
export function resolveCompactTimeoutMs(overrideMs?: unknown): number {
  const clamp = (value: number) => Math.max(COMPACT_LLM_MIN_TIMEOUT_MS, Math.min(COMPACT_LLM_MAX_TIMEOUT_MS, Math.floor(value)));
  if (overrideMs !== undefined && overrideMs !== null && String(overrideMs).trim() !== '') {
    const parsedOverride = Number(overrideMs);
    if (Number.isFinite(parsedOverride) && parsedOverride > 0) {
      return clamp(parsedOverride);
    }
  }
  const rawEnv = typeof process !== 'undefined' ? String(process.env?.CANVAS_AGENT_COMPACT_TIMEOUT_MS || '').trim() : '';
  if (rawEnv) {
    const parsedEnv = Number(rawEnv);
    if (Number.isFinite(parsedEnv) && parsedEnv > 0) {
      return clamp(parsedEnv);
    }
  }
  return COMPACT_LLM_DEFAULT_TIMEOUT_MS;
}

export function computeHistoryHash(turns: readonly HistoryTurn[]): string {
  const hash = createHash('sha256');
  for (const turn of turns) {
    hash.update(String(turn.role || 'user'));
    hash.update('\0');
    hash.update(sanitizeText(turn.content));
    hash.update('\n');
  }
  // 精确命中与滚动前缀校验共用版本，旧格式不能成为滚动摘要的种子。
  return `${COMPACT_CACHE_VERSION}:${hash.digest('hex')}`;
}

const COMPACT_TRANSCRIPT_OMITTED = '…（更早部分已按字符上限省略）';
const COMPACT_COVERAGE_NOTICE = '部分早期消息或片段因长度限制未纳入摘要，请以账本和画布真值为准。';

function buildCompactTranscript(turns: readonly HistoryTurn[], indexOffset = 0) {
  const maxBodyBudget = COMPACT_LLM_TRANSCRIPT_MAX - COMPACT_TRANSCRIPT_OMITTED.length - 1;
  const collected: string[] = [];
  let total = 0;
  let truncated = false;
  let clipped = false;
  for (let idx = turns.length - 1; idx >= 0; idx -= 1) {
    const turn = turns[idx];
    const roleLabel = turn.role === 'assistant' ? '助手' : turn.role === 'system' ? '系统' : '用户';
    const body = clip(turn.content, COMPACT_LLM_TURN_MAX);
    if (body.length > COMPACT_LLM_TURN_MAX) clipped = true;
    if (!body) continue;
    const line = `[#${indexOffset + idx + 1} ${roleLabel}] ${body}`;
    if (total + line.length + (collected.length ? 1 : 0) > maxBodyBudget) {
      if (!collected.length) {
        collected.push(line.slice(0, maxBodyBudget));
      }
      if (idx > 0 || total > 0) truncated = true;
      break;
    }
    collected.push(line);
    total += line.length + (collected.length > 1 ? 1 : 0);
  }
  collected.reverse();
  if (truncated) collected.unshift(COMPACT_TRANSCRIPT_OMITTED);
  return { text: collected.join('\n'), omitted: truncated || clipped };
}

function formatLlmCompactDigest(rawSummary: string, omitted: boolean): string {
  const cleaned = String(rawSummary || '')
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .trim();
  if (!cleaned || /<think(?:ing)?>/i.test(cleaned) || !/[\p{L}\p{N}]/u.test(cleaned)) return '';
  const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const header = [
    `[history_summary] 本块记录截至 ${now} 的结构化语义摘要。`,
    ...(omitted ? [COMPACT_COVERAGE_NOTICE] : []),
    '本摘要仅作触发器、不作真值源；恢复节点状态或参数前先查参考图索引/账本文件与 get_node_details，以更晚消息、工具结果和画布实态为准。',
    '',
  ].join('\n');
  const full = `${header}${cleaned}`;
  return full.length <= DIGEST_MAX ? full : '';
}

const COMPACT_SCOPE_RULE = `- 在本节区分【仅本次会话】与【长期制作设定】。仅限本对话的临时约定、场记和细节必须逐字保留原文（含编号、名称）及使用限制，滚动合并时继续保留。“不写入项目记忆或文档、不主动复述”是使用限制，不等于遗忘，不能只记限制或升级为长期设定。
- 用户明确要求遗忘或作废的内容从所有小节移除，不复述原文，此规则优先于否决条目的只追加规则。否决创作方案本身仍须记录。`;

const COMPACT_SYSTEM_PROMPT = `你是长对话语义压缩器。请把给定的早期对话历史压缩为紧凑、可核对的 4 段结构化中文摘要，总字数严格控制在 1800 字以内。
必须严格按以下 4 个小节输出（若某小节无内容写“- 无”）：
## 现行审美偏好与调性
- 只保留最新生效版的用户审美、画风、色调、镜头/节奏偏好；若后期消息推翻或修改了早期偏好，明确剔除旧偏好，只写最新生效版。
## 明确否决雷区
- 列出用户明确拒绝、禁止或要求删除的元素、风格、写法或失败教训（注明具体描述、轮次与范围）。
## 已拍板关键决定
- 列出已确认的创作方向、改动取舍与关键参数决定（以较晚轮次覆盖较早轮次）。
${COMPACT_SCOPE_RULE}
## 涉及节点 ID
- 原样保留对话中出现过的真实节点 ID（如 {{nodeId}}、img_*、gen_*、vid_*、prompt_*），不要编造 ID。

要求：不复述冗长客套或过程废话；保持客观精炼。`;

const COMPACT_ROLLING_SYSTEM_PROMPT = `你是长对话滚动增量语义压缩器。请基于【上一版结构化摘要】，合并【本次新滑入的对话】，输出更新后的 4 段结构化中文摘要（总字数严格控制在 1800 字以内）。
必须严格按以下 4 个小节输出（若某小节无内容写“- 无”）：
## 现行审美偏好与调性
- 就地覆盖为最新生效版：若新滑入对话修改或推翻了旧偏好，只保留最新生效版并剔除被推翻的旧偏好。
## 明确否决雷区
- **只追加、永不删除原条目**：保留上一版全部否决条目，并把新滑入对话中的否定/禁用项追加到末尾（注明轮次、理由与范围）；仅当新轮次明确解禁某旧条目时，在该原条末尾追加“（已解禁：<原因/轮次>）”注记，不得静默删条。
## 已拍板关键决定
- 合并并更新关键决定，以较晚轮次覆盖较早轮次。
${COMPACT_SCOPE_RULE}
## 涉及节点 ID
- 合并去重上一版与新轮次中出现过的真实节点 ID（如 {{nodeId}}、img_*、gen_*、vid_*、prompt_*），不要编造 ID。

要求：只输出合并后的最新 4 段摘要，不复述过程废话。`;

export async function compactHistoryWithLlm(
  turns: readonly HistoryTurn[],
  keepLast = DEFAULT_KEEP_LAST,
  options: CompactHistoryLlmOptions = {},
): Promise<CompactHistoryLlmResult> {
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);
  const keep = Math.max(1, Math.floor(Number(keepLast) || DEFAULT_KEEP_LAST));
  if (turns.length <= keep) {
    return {
      kept: [...turns],
      digest: '',
      source: 'none',
      mode: 'none',
      hash: '',
      olderCount: 0,
      keptCount: turns.length,
      digestChars: 0,
      durationMs: elapsed(),
    };
  }
  const older = turns.slice(0, turns.length - keep);
  const kept = turns.slice(turns.length - keep);
  const hash = computeHistoryHash(older);
  const budgetMs = resolveCompactTimeoutMs(options.timeoutMs);
  let outboundModel: string | undefined;
  let maxOutputTokens: number | undefined;
  let summary: Record<string, unknown> | undefined;
  const observation = () => ({
    outboundModel: outboundModel && normalizeTextLlmModel(outboundModel),
    metrics: outboundModel && maxOutputTokens ? summaryMetrics(outboundModel, maxOutputTokens, summary) : undefined,
  });
  // 不把残句、异常或正则猜测写回缓存，也不据此丢弃当前请求的早期历史。
  const preserveHistory = (fallbackReason?: string): CompactHistoryLlmResult => ({
    kept: [...turns], digest: '', source: 'none', mode: 'none', hash,
    olderCount: older.length, keptCount: turns.length, digestChars: 0,
    durationMs: elapsed(), fallbackReason, ...observation(),
  });
  const pending = options.pendingCache;
  const cacheHit = options.cached?.hash === hash && options.cached.digest.trim();
  if (!cacheHit && options.foreground) {
    // 与 resolveCompactKeep 共用半窗水位，另半窗留给系统、工具定义和视觉输入。小窗口不抬高安全线。
    try {
      const input = options.foreground.fullInput?.() ?? turns;
      const tokens = input.reduce<number>((sum, item) => sum + estimateTokens(item), 0);
      if (tokens <= options.foreground.availableInput * 0.5) {
        return { ...preserveHistory(), deferred: true };
      }
    } catch { /* 回放预算无法估算时，沿用下方有界压缩。 */ }
  }
  if (pending && !cacheHit) {
    // 前台等待和后续补压缩共用一个截止时间，后台只负责落库，不直接复用它的 kept。
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = await Promise.race([
        pending.flight.then(() => true),
        new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, budgetMs - elapsed())); }),
      ]);
      if (!ready) return preserveHistory('compact_deadline');
      options = { ...options, cached: pending.read() };
    } catch {
      return preserveHistory('cache_unavailable');
    } finally {
      clearTimeout(timer);
    }
  }
  if (options.cached && options.cached.hash === hash && String(options.cached.digest || '').trim()) {
    const cachedDigest = options.cached.digest;
    return {
      kept,
      digest: cachedDigest,
      source: 'cache',
      mode: 'cache',
      hash,
      olderCount: older.length,
      keptCount: kept.length,
      digestChars: cachedDigest.length,
      durationMs: elapsed(),
    };
  }
  const targetModel = String(
    process.env.CANVAS_AGENT_COMPACT_MODEL || options.model || 'gemini-3.5-flash',
  ).trim() || 'gemini-3.5-flash';
  const isFake = String(process.env.TEXT_LLM_PROVIDER || '').trim().toLowerCase() === 'fake';
  let env: { apiBase: string; apiKey: string } = { apiBase: '', apiKey: '' };
  if (!options.summarizeWithLlm) {
    if (isFake) return preserveHistory('fake_provider');
    env = resolveTextLlmEnv(targetModel);
    if (!env.apiBase || !env.apiKey) return preserveHistory('missing_llm_env');
  }

  const prevCount = typeof options.cached?.compactedCount === 'number' && Number.isFinite(options.cached.compactedCount)
    ? Math.floor(options.cached.compactedCount)
    : 0;
  const expectedPrefixHash = String(options.cached?.prefixHash || options.cached?.hash || '').trim();
  const canRoll = Boolean(
    options.cached?.digest?.trim()
    && prevCount > 0
    && prevCount < older.length
    && expectedPrefixHash
    && computeHistoryHash(older.slice(0, prevCount)) === expectedPrefixHash,
  );
  let llmInput = '';
  let systemPrompt = COMPACT_SYSTEM_PROMPT;
  let userPrompt = '';
  const transcript = canRoll ? buildCompactTranscript(older.slice(prevCount), prevCount) : buildCompactTranscript(older);
  if (canRoll) {
    const deltaTranscript = transcript.text;
    if (!deltaTranscript.trim()) {
      const cachedDigest = options.cached!.digest;
      return {
        kept,
        digest: cachedDigest,
        source: 'cache',
        mode: 'cache',
        hash,
        olderCount: older.length,
        keptCount: kept.length,
        digestChars: cachedDigest.length,
        durationMs: elapsed(),
      };
    }
    llmInput = `【上一版结构化摘要】\n${options.cached!.digest}\n\n【本次新滑入的 ${older.length - prevCount} 轮对话】\n${deltaTranscript}`;
    systemPrompt = COMPACT_ROLLING_SYSTEM_PROMPT;
    userPrompt = `请将上一版结构化摘要与本次新滑入的对话合并为最新摘要：\n\n${llmInput}`;
  } else {
    llmInput = transcript.text;
    if (!llmInput.trim()) return preserveHistory('empty_transcript');
    userPrompt = `请压缩以下早期对话：\n\n${llmInput}`;
  }

  const timeoutMs = budgetMs - elapsed();
  if (timeoutMs <= 0) return preserveHistory('compact_deadline');
  outboundModel = targetModel;
  try {
    let rawSummary = '';
    if (options.summarizeWithLlm) {
      rawSummary = await options.summarizeWithLlm(llmInput, targetModel, timeoutMs);
    } else if (isSub2ApiTextModel(targetModel)) {
      // Responses 的输出额度同时包含推理和正文。压缩禁用工具，沿用原有超时。
      maxOutputTokens = 4096;
      summary = await callModelViaResponses(targetModel, [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ], [], false, AbortSignal.timeout(timeoutMs), {
        reasoningEffort: 'low', maxOutputTokens, onRequestBudget: model => { outboundModel = model; },
      });
      const choice = (summary.choices as Array<{ finish_reason?: string }>)?.[0];
      if (summary.error || choice?.finish_reason !== 'stop') return preserveHistory('incomplete_summary');
      rawSummary = extractTextLlmMessageContent(targetModel, summary);
    } else {
      const routedModel = normalizeTextLlmModel(targetModel);
      const isMoonshotCompact = isMoonshotTextModel(targetModel);
      maxOutputTokens = isMoonshotCompact ? 2400 : 1200;
      const response = await postTextLlm(
        routedModel,
        env.apiBase,
        env.apiKey,
        {
          model: routedModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          stream: false,
          max_tokens: maxOutputTokens,
          ...(isMoonshotCompact ? { reasoning_effort: 'low' } : {}),
          ...(isAnthropicTextModel(routedModel) ? { anthropicThinking: false } : {}),
        },
        { signal: AbortSignal.timeout(timeoutMs) },
      );
      const rawText = await response.text();
      if (!response.ok) return preserveHistory('compact_http_' + response.status);
      summary = unwrapTextLlmResponseData(parseTextLlmResponseBody(rawText));
      const choice = (summary.choices as Array<{ finish_reason?: string }>)?.[0];
      if (summary.error || choice?.finish_reason !== 'stop') return preserveHistory('incomplete_summary');
      rawSummary = extractTextLlmMessageContent(routedModel, summary);
    }
    const omitted = transcript.omitted || (canRoll && options.cached!.digest.includes(COMPACT_COVERAGE_NOTICE));
    const digest = formatLlmCompactDigest(rawSummary, omitted);
    if (!digest) return preserveHistory('empty_summary');
    try {
      options.onPersistCache?.({
        hash,
        digest,
        updatedAt: Date.now(),
        compactedCount: older.length,
        prefixHash: hash,
      });
    } catch {
      /* 缓存写入失败不阻断压缩结果 */
    }
    return {
      kept,
      digest,
      source: 'llm',
      mode: canRoll ? 'llm-rolling' : 'llm-full',
      ...observation(),
      hash,
      olderCount: older.length,
      keptCount: kept.length,
      digestChars: digest.length,
      durationMs: elapsed(),
    };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return preserveHistory(timeout ? 'compact_deadline' : 'compact_error');
  }
}
