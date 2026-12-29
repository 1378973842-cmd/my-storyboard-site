export type StreamTextFilterOptions = {
  onText: (text: string) => void;
  onThinking: (text: string) => void;
};

type StartState = 'pending' | 'text' | 'json';
type BodyMode = 'text' | 'think' | 'silent';

type OpenTag = { open: string; mode: 'think' | 'silent'; close: string };

const OPEN_TAGS: OpenTag[] = [
  { open: '<thinking>', mode: 'think', close: '</thinking>' },
  { open: '<think>', mode: 'think', close: '</think>' },
  { open: '<video_prompt>', mode: 'silent', close: '</video_prompt>' },
  { open: '<tool_call>', mode: 'silent', close: '</tool_call>' },
];

function isJsonEnvelope(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function partialSuffixLength(buffer: string, closes: readonly string[]): number {
  let hold = 0;
  for (const close of closes) {
    const max = Math.min(close.length - 1, buffer.length);
    for (let len = 1; len <= max; len += 1) {
      if (buffer.slice(-len) === close.slice(0, len)) hold = Math.max(hold, len);
    }
  }
  return hold;
}

/**
 * 纯增量状态机：只负责把上游 token 流裁成可见正文/思考，不做任何业务判断。
 * 标签和裸 JSON 信封都可能被任意切 chunk，因此未决尾巴会留在 buffer 里。
 */
export function createStreamTextFilter(options: StreamTextFilterOptions): {
  push: (chunk: string) => void;
  flush: () => void;
} {
  let buffer = '';
  let startState: StartState = 'pending';
  let mode: BodyMode = 'text';
  let silentClose = '';

  const emitText = (text: string) => {
    if (text) options.onText(text);
  };
  const emitThinking = (text: string) => {
    if (text) options.onThinking(text);
  };

  const resolveStart = (): boolean => {
    const lead = buffer.match(/^\s*/)?.[0] || '';
    const rest = buffer.slice(lead.length);
    if (!rest) return false;
    if (rest.length < 7 && '```json'.startsWith(rest.toLowerCase())) return false;
    if (/^```json\b/i.test(rest)) {
      const close = rest.indexOf('```', 7);
      if (close < 0) return false;
      const newline = rest.indexOf('\n');
      const bodyStart = newline >= 0 && newline < close ? newline + 1 : 7;
      const body = rest.slice(bodyStart, close).trim();
      const consumed = lead.length + close + 3;
      if (isJsonEnvelope(body)) {
        buffer = buffer.slice(consumed);
        startState = 'text';
      } else {
        emitText(buffer.slice(0, consumed));
        buffer = buffer.slice(consumed);
        startState = 'text';
      }
      return true;
    }
    // Markdown 链接/方括号开场一旦不可能是 JSON 数组，即交给正文过滤器逐块输出。
    const first = rest.startsWith('[') ? rest.slice(1).trimStart() : undefined;
    const possibleArray = first !== undefined && (/^["{\[\]0-9-]/.test(first)
      || ['true', 'false', 'null'].some(value => value.startsWith(first) || first.startsWith(value)));
    if (rest.startsWith('{') || possibleArray) {
      if (isJsonEnvelope(rest)) {
        buffer = '';
        startState = 'json';
        return false;
      }
      // 嵌套 JSON 的第一片可能刚好以 } / ] 结尾；在安全上限前继续等待闭合。
      if (rest.length < 16000) return false;
      emitText(buffer);
      buffer = '';
      startState = 'text';
      return true;
    }
    emitText(lead);
    buffer = rest;
    startState = 'text';
    return true;
  };

  const processBody = () => {
    while (buffer) {
      if (mode === 'think') {
        const hits = ['</thinking>', '</think>']
          .map((close) => ({ close, index: buffer.indexOf(close) }))
          .filter((hit) => hit.index >= 0)
          .sort((a, b) => a.index - b.index);
        if (hits.length) {
          const hit = hits[0];
          emitThinking(buffer.slice(0, hit.index));
          buffer = buffer.slice(hit.index + hit.close.length);
          mode = 'text';
          continue;
        }
        const hold = partialSuffixLength(buffer, ['</think>', '</thinking>']);
        if (hold) {
          emitThinking(buffer.slice(0, buffer.length - hold));
          buffer = buffer.slice(-hold);
          return;
        }
        emitThinking(buffer);
        buffer = '';
        return;
      }
      if (mode === 'silent') {
        const index = buffer.indexOf(silentClose);
        if (index >= 0) {
          buffer = buffer.slice(index + silentClose.length);
          mode = 'text';
          continue;
        }
        const hold = partialSuffixLength(buffer, [silentClose]);
        if (hold) {
          buffer = buffer.slice(-hold);
          return;
        }
        buffer = '';
        return;
      }
      const index = buffer.indexOf('<');
      if (index < 0) {
        emitText(buffer);
        buffer = '';
        return;
      }
      if (index > 0) {
        emitText(buffer.slice(0, index));
        buffer = buffer.slice(index);
      }
      const exact = OPEN_TAGS.find((tag) => buffer.startsWith(tag.open));
      if (exact) {
        buffer = buffer.slice(exact.open.length);
        mode = exact.mode;
        silentClose = exact.close;
        continue;
      }
      if (OPEN_TAGS.some((tag) => tag.open.startsWith(buffer))) return;
      emitText('<');
      buffer = buffer.slice(1);
    }
  };

  return {
    push(chunk: string) {
      if (!chunk || startState === 'json') return;
      buffer += chunk;
      if (startState === 'pending' && !resolveStart()) return;
      if (startState === 'text') processBody();
    },
    flush() {
      if (startState === 'pending' && buffer) {
        if (!isJsonEnvelope(buffer)) emitText(buffer);
        buffer = '';
        startState = 'json';
      } else if (startState === 'text') {
        if (mode === 'think') emitThinking(buffer);
        else if (mode === 'text') emitText(buffer);
        buffer = '';
      }
      startState = 'json';
    },
  };
}
