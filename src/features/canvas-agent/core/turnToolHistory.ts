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

/**
 * 清洗一轮 ReAct 的原始消息：只留下 assistant(tool_calls) + 严格配对的 tool 结果。
 * 图片用户消息、孤立 tool 结果、不完整配对一律丢弃。
 */
export function sanitizeTurnToolMessages(messages: readonly TurnToolMessage[]): TurnToolMessage[] {
  const output: TurnToolMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (String(message.role || '') !== 'assistant') continue;
    const calls = toolCallsOf(message);
    if (!calls.length) continue;
    const ids = calls.map((call) => String(call.id || '')).filter(Boolean);
    if (!ids.length) continue;
    const results = new Map<string, TurnToolMessage>();
    let cursor = index + 1;
    while (cursor < messages.length && String(messages[cursor].role || '') === 'tool') {
      const result = messages[cursor];
      const id = String(result.tool_call_id || '');
      if (ids.includes(id)) results.set(id, result);
      cursor += 1;
    }
    if (ids.some((id) => !results.has(id))) continue;
    const names = new Map(calls.map((call) => [String(call.id || ''), String((call.function as Record<string, unknown> | undefined)?.name || '')]));
    const sanitizedCalls = calls.map((call) => {
      const fn = call.function as Record<string, unknown> | undefined;
      return {
        id: String(call.id || ''),
        type: 'function',
        function: {
          name: String(fn?.name || ''),
          arguments: stripImages(String(fn?.arguments || '')),
        },
      };
    });
    const reasoningContent = typeof message.reasoning_content === 'string' && message.reasoning_content.trim()
      ? message.reasoning_content
      : '';
    output.push({
      role: 'assistant',
      content: '',
      ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
      tool_calls: sanitizedCalls,
    });
    for (const id of ids) {
      const result = results.get(id) as TurnToolMessage;
      output.push({
        role: 'tool',
        tool_call_id: id,
        content: sanitizeToolContent(names.get(id) || '', result.content),
      });
    }
    index = cursor - 1;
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
    const ids = calls.map((call) => String(call.id || '')).filter(Boolean);
    if (!ids.length) return false;
    const seen = new Set<string>();
    let cursor = index + 1;
    while (cursor < messages.length && String(messages[cursor].role || '') === 'tool') {
      const id = String(messages[cursor].tool_call_id || '');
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
