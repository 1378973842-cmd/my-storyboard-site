export type TurnToolMessage = Record<string, unknown>;

export type StoredTurnToolGroup = {
  messageId: string;
  fallbackText?: string;
  messages: TurnToolMessage[];
  hasLoadSkill: boolean;
  chars: number;
};

const IMAGE_DATA_RE = /data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g;

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value ?? ''); } catch { return String(value ?? ''); }
}

function stripImages(text: string): string {
  return text.replace(IMAGE_DATA_RE, '[图片已省略]');
}

function isSkill(name: string): boolean {
  return name === 'load_skill' || name === 'read_skill_file';
}

function sanitizeToolContent(name: string, content: unknown): string {
  const text = stripImages(stringify(content));
  if (isSkill(name) || text.length <= 4000) return text;
  // 即使旧记录本身已截断，仍返回可解析的信封。转义后再核对实际长度。
  let preview = text.slice(0, 3800);
  for (;;) {
    const result = JSON.stringify({ truncated: true, chars: text.length, preview });
    if (result.length <= 4000) return result;
    preview = preview.slice(0, Math.floor(preview.length * 0.8));
  }
}

function toolCallsOf(message: TurnToolMessage): Array<Record<string, unknown>> {
  const calls = message.tool_calls;
  return Array.isArray(calls) ? calls.filter((call) => call && typeof call === 'object') as Array<Record<string, unknown>> : [];
}

export type HistoryProvider = 'moonshot' | 'openai_responses' | 'anthropic' | 'chat_generic';

function callId(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

// 仅在紧邻的工具结果区间内配对。旧记录可能跨轮重用 call-0，不能用全局原 ID 查找结果。
function pairedCalls(messages: readonly TurnToolMessage[], index: number, used: Set<string>) {
  const results = new Map<string, TurnToolMessage[]>();
  for (let i = index + 1; messages[i]?.role === 'tool'; i++) {
    const id = callId(messages[i].tool_call_id);
    if (!id) continue;
    const queue = results.get(id) ?? [];
    queue.push(messages[i]);
    results.set(id, queue);
  }
  const calls = toolCallsOf(messages[index]).map(call => ({ call, raw: callId(call.id) || callId(call.call_id) }));
  // 同批重复 ID 只能按出现顺序一一对应。缺少结果时无法确定归属，不能错配到第一个调用。
  const counts = new Map<string, number>();
  for (const { raw } of calls) counts.set(raw, (counts.get(raw) ?? 0) + 1);
  for (const [raw, count] of counts) {
    if (count > 1 && results.get(raw)?.length !== count) results.delete(raw);
  }
  return calls.flatMap(({ call, raw }) => {
    const fn = call.function as TurnToolMessage | undefined;
    const name = typeof fn?.name === 'string' ? fn.name.trim() : '';
    const result = results.get(raw)?.shift();
    if (!name || !result) return [];
    let id = raw;
    for (let n = used.size; used.has(id) || !/^[A-Za-z0-9_-]{1,64}$/.test(id); n++) id = 'call_' + n;
    used.add(id);
    const args = typeof fn?.arguments === 'string' ? fn.arguments : JSON.stringify(fn?.arguments ?? {});
    return [{ id, name, args, result }];
  });
}

// 按标准文本/图片块重建，不把厂商思考块、签名等附加字段带到下一通道。
function visibleContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  const parts: unknown[] = [];
  for (const part of content) {
    if (typeof part === 'string') parts.push({ type: 'text', text: part });
    else if (part && !part.thought && ['text', 'input_text', 'output_text'].includes(part.type) && typeof part.text === 'string') {
      parts.push({ type: 'text', text: part.text, ...(part.cache_control ? { cache_control: part.cache_control } : {}) });
    } else if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') {
      const { url, detail } = part.image_url;
      parts.push({ type: 'image_url', image_url: { url, ...(detail ? { detail } : {}) } });
    }
  }
  return parts;
}

/** 每次发包从原历史投影，切换或回退时不沿用上个通道的载荷。来源按工具跳记录。 */
export function normalizeOutboundMessages(
  messages: readonly TurnToolMessage[], target: HistoryProvider, sourceProvider?: HistoryProvider,
): TurnToolMessage[] {
  const output: TurnToolMessage[] = [];
  const used = new Set<string>();
  for (const [index, message] of messages.entries()) {
    const { role, content, name, cache_control } = message;
    if (role === 'tool') continue; // 配对成功的结果已随调用发出
    const clean: TurnToolMessage = { role };
    if (content !== undefined) clean.content = visibleContent(content);
    if (typeof name === 'string') clean.name = name;
    if (cache_control && target === 'anthropic') clean.cache_control = cache_control;
    const pairs = role === 'assistant' ? pairedCalls(messages, index, used) : [];
    if (!pairs.length) {
      if (role !== 'assistant' || (Array.isArray(clean.content) ? clean.content.length : clean.content)) output.push(clean);
      continue;
    }
    if (target === 'moonshot' && (message.sourceProvider ?? sourceProvider) === 'moonshot'
      && typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) {
      clean.reasoning_content = message.reasoning_content;
    }
    clean.tool_calls = pairs.map(({ id, name, args }) => ({ id, type: 'function', function: { name, arguments: args } }));
    output.push(clean);
    for (const { id, result } of pairs) {
      output.push({ role: 'tool', tool_call_id: id, content: visibleContent(result.content) });
    }
  }
  return output;
}

// 存储只留成对工具轨迹。可见正文另存，sourceProvider 不进入任何出站消息。
export function sanitizeTurnToolMessages(messages: readonly TurnToolMessage[]): TurnToolMessage[] {
  const output: TurnToolMessage[] = [];
  const used = new Set<string>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant') continue;
    const pairs = pairedCalls(messages, index, used);
    if (!pairs.length) continue;
    const { sourceProvider, reasoning_content } = message;
    output.push({
      role: 'assistant',
      content: '',
      ...(sourceProvider ? { sourceProvider } : {}),
      ...(typeof reasoning_content === 'string' && reasoning_content.trim() ? { reasoning_content } : {}),
      tool_calls: pairs.map(({ id, name, args }) => ({
        id, type: 'function', function: { name, arguments: stripImages(args) },
      })),
    });
    for (const { id, name, result } of pairs) {
      output.push({ role: 'tool', tool_call_id: id, content: sanitizeToolContent(name, result.content) });
    }
  }
  return output;
}

/** 严格 1:1：每个 tool_use 后必须紧跟全部对应 tool_result，且不能有孤立片段。 */
export function isTurnToolMessagesPaired(messages: readonly TurnToolMessage[]): boolean {
  let index = 0;
  while (index < messages.length) {
    const message = messages[index];
    if (String(message.role || '') !== 'assistant') return false;
    const calls = toolCallsOf(message);
    if (!calls.length) return false;
    const ids = calls.map(call => callId(call.id));
    if (ids.includes('') || new Set(ids).size !== ids.length) return false;
    const seen = new Set<string>();
    let cursor = index + 1;
    while (cursor < messages.length && String(messages[cursor].role || '') === 'tool') {
      const id = callId(messages[cursor].tool_call_id);
      if (!ids.includes(id) || seen.has(id)) return false;
      seen.add(id);
      cursor += 1;
    }
    if (ids.some((id) => !seen.has(id))) return false;
    index = cursor;
  }
  return true;
}

export function storedTurnToolGroup(
  messageId: string, messages: readonly TurnToolMessage[], traceBlocks?: unknown, emptyContent = false,
): StoredTurnToolGroup {
  const clean = sanitizeTurnToolMessages(messages);
  let fallbackText = '';
  if (emptyContent && clean.length > 0) {
    const visible = Array.isArray(traceBlocks) ? traceBlocks.flatMap(block =>
      block?.type === 'text' && typeof block.text === 'string' ? [stripImages(block.text).trim()] : []) : [];
    fallbackText = visible.filter(Boolean).join('\n').slice(0, 6000) || '本轮工具调用已结束。';
  }
  return {
    messageId,
    ...(fallbackText ? { fallbackText } : {}),
    messages: clean,
    hasLoadSkill: clean.some((message) => {
      const calls = toolCallsOf(message);
      return calls.some((call) => isSkill(String((call.function as Record<string, unknown> | undefined)?.name || '')));
    }),
    chars: JSON.stringify(clean).length + (fallbackText ? JSON.stringify(fallbackText).length : 0),
  };
}

// 原调用保留技能名和文件路径。只缩减回放副本中的 Skill 结果，不拆散配对。
function compactSkillGroup(group: StoredTurnToolGroup): StoredTurnToolGroup {
  const skills = new Map<string, string>();
  const messages = group.messages.map(message => {
    if (message.role === 'assistant') {
      skills.clear();
      for (const call of toolCallsOf(message)) {
        const name = String((call.function as Record<string, unknown>)?.name || '');
        if (isSkill(name)) skills.set(String(call.id), name);
      }
    }
    const tool = skills.get(String(message.tool_call_id));
    if (!tool || message.role !== 'tool') return message;
    const chars = String(message.content).length;
    const content = JSON.stringify({ tool, chars, truncated: true, hint: '历史技能正文已省略，按需用原参数重读。' });
    return content.length < chars ? { ...message, content } : message;
  });
  return { ...group, messages, chars: group.chars - JSON.stringify(group.messages).length + JSON.stringify(messages).length };
}

/** 最近 3 组共用同一预算，精简后仍放不下的组整组跳过。 */
export function replayTurnToolHistory(
  history: readonly TurnToolMessage[],
  groups: readonly StoredTurnToolGroup[],
  maxChars = 60_000,
): TurnToolMessage[] {
  const byId = new Map(groups.filter(g => g.messageId && g.messages.length).map(g => [g.messageId, g]));
  const selected = new Map<string, StoredTurnToolGroup>();
  let used = 0;
  // 先以压缩后仍在窗口内的持久化助手 ID 定位，再按新到旧分配预算。无 ID 不猜测。
  for (let i = history.length - 1; i >= 0 && selected.size < 3; i--) {
    const { id, role } = history[i];
    if (role !== 'assistant' || typeof id !== 'string' || selected.has(id)) continue;
    let group = byId.get(id);
    if (!group) continue;
    if (used + group.chars > maxChars && group.hasLoadSkill) group = compactSkillGroup(group);
    if (used + group.chars > maxChars) continue;
    selected.set(id, group);
    used += group.chars;
  }
  const output: TurnToolMessage[] = [];
  for (const message of history) {
    const group = message.role === 'assistant' && typeof message.id === 'string' ? selected.get(message.id) : undefined;
    if (group) {
      output.push(...group.messages);
      selected.delete(group.messageId);
    }
    // 纯工具卡的空正文只在回放成功时补齐，不能把内部锚点或空助手消息发给供应商。
    if (message.role === 'assistant' && !String(message.content || '').trim()) {
      if (group?.fallbackText) output.push({ role: 'assistant', content: group.fallbackText });
    } else {
      output.push(message);
    }
  }
  return output;
}
