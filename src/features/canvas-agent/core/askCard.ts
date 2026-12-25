// 提问走卡片。答案是结构化字段，不进用户消息正文。
// 审批卡只在跑节点前出现，选项固定两个，一次批准只放行列出的节点各一次。

export const ASK_MODES = ['single', 'multiple', 'upload', 'plan', 'approve_run_node'] as const;
const PLAN_CHOICES = ['同意开始', '修改意见', '取消'];
export type AskMode = (typeof ASK_MODES)[number];

export type AskOption =
  | { type: 'text'; label: string }
  | { type: 'input'; placeholder?: string };

export type PlanSpec = {
  title?: string;
  steps?: Array<{ id: 'generator' | 'video' | 'composite'; label: string; action: string }>;
  model?: string;
  duration?: number;
  ratio?: string;
  resolution?: string;
  styleSentence?: string;
  vetoes?: string[];
};

export type AskCard = {
  id: string;
  mode: AskMode;
  question: string;
  options: AskOption[];
  node_key?: string;
  node_keys?: string[];
  context?: string;
  spec?: PlanSpec;
  required?: boolean;
};

export type AskAnswer = {
  cardId: string;
  mode: AskMode;
  question?: string;
  selected: string[];
  input?: string;
  uploads?: Array<{ id: string; title: string }>;
  /** 用户主动跳过卡片：未回答，不等于同意、默认或拒绝。 */
  skipped?: boolean;
};

const APPROVE = '批准';
const REJECT = '拒绝';
export const RUN_EDIT_FIRST = '先改提示词';
export const RUN_EXPIRED = '已过期';
export const ASK_DEFAULT = '用默认';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const OPTION_LABEL_MAX_CHARS = 180;

function clampOptionLabel(label: string): string {
  const chars = [...label];
  if (chars.length <= OPTION_LABEL_MAX_CHARS) return label;
  const stripped = label.replace(/[（(][^）)]*[）)]\s*$/, '').trim();
  const source = stripped || label;
  return `${[...source].slice(0, OPTION_LABEL_MAX_CHARS).join('').trim()}…`;
}

function optionList(value: unknown): AskOption[] {
  if (!Array.isArray(value)) return [];
  const options: AskOption[] = [];
  for (const item of value) {
    const raw = record(item);
    const type = String(raw.type || '').trim();
    const placeholder = String(raw.placeholder || '').trim();
    if (type === 'input') {
      options.push(placeholder ? { type: 'input', placeholder } : { type: 'input' });
      continue;
    }
    // 有的模型不写 type，只给 label/value；有 label/text 就当选项文案。
    const label = String(raw.label || raw.text || '').trim()
      || (type === 'text' ? String(raw.value || '').trim() : '');
    if (label) {
      options.push({ type: 'text', label: clampOptionLabel(label) });
    } else if (placeholder) {
      options.push({ type: 'input', placeholder });
    }
  }
  return options;
}

function displayText(value: unknown, limit: number): string {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\u2028\u2029<>{}\x60]/.test(value)) return '';
  return [...value.replace(/[*#~]/g, '').replace(/\s+/g, ' ').trim()].slice(0, limit).join('').trim();
}

export function planDisplayTitle(value: unknown): string {
  const title = displayText(value, 24).replace(/[：:]\s*$/, '').trim();
  return /^(成片目标|主要步骤|交付规格|执行计划|制作计划|方案概述|项目概述|制作步骤|交付标准)$/.test(title) ? '' : title;
}

/** 卡片只提供创作规格与展示文案。任务身份、进度、节点归属和授权均由服务端确定。 */
export function normalizePlanSpec(input: unknown): PlanSpec {
  const raw = record(input);
  const spec: PlanSpec = {};
  const singleLine = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && !!value.trim() && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value)
    && [...value].length <= limit;
  const title = planDisplayTitle(raw.title);
  if (title) spec.title = title;
  if (Array.isArray(raw.steps)) {
    const steps: NonNullable<PlanSpec['steps']> = [];
    for (const item of raw.steps) {
      const row = record(item);
      const id = row.id;
      if (id !== 'generator' && id !== 'video' && id !== 'composite') continue;
      const label = displayText(row.label, 4);
      const action = displayText(row.action, 48);
      if (label && action && !steps.some(step => step.id === id)) steps.push({ id, label, action });
      if (steps.length === 3) break;
    }
    if (steps.length) spec.steps = steps;
  }
  if (singleLine(raw.model, 48)) spec.model = raw.model.trim();
  if (typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0) spec.duration = raw.duration;
  if (singleLine(raw.ratio, 16) && /^(?:\d{1,3}[:：]\d{1,3}|adaptive|auto)$/i.test(raw.ratio)) spec.ratio = raw.ratio.replace('：', ':');
  if (singleLine(raw.resolution, 16)) spec.resolution = raw.resolution.trim();
  if (singleLine(raw.styleSentence, 60)) spec.styleSentence = raw.styleSentence;
  if (Array.isArray(raw.vetoes)) {
    spec.vetoes = [...new Set(raw.vetoes.filter((item): item is string => typeof item === 'string')
      .map(item => item.trim()).filter(Boolean))];
  }
  return spec;
}

function hasRunTarget(raw: Record<string, unknown>): boolean {
  const specified = (key: unknown) => key != null && (typeof key !== 'string' || key.trim() !== '');
  return specified(raw.node_key)
    || (Array.isArray(raw.node_keys) ? raw.node_keys.some(specified) : specified(raw.node_keys));
}

/** 与批次预检共享同一套校验。issue 只描述字段，不带模型原文或节点 ID。 */
export function readPlanCard(input: unknown): { plan?: AskCard; issue?: string } {
  const list = cardList(input);
  const raw = record(list[0]);
  if (list.length !== 1 || String(raw.mode || '').trim() !== 'plan') {
    return { issue: 'cards 必须且只能包含一张 mode=plan 的卡片' };
  }
  if (hasRunTarget(raw) || hasRunTarget(record(input))) {
    return { issue: '计划卡不能传非空 node_key 或 node_keys' };
  }
  const context = [raw.context, raw.content, raw.question]
    .find((text): text is string => typeof text === 'string' && !!text.trim())?.trim();
  if (!context) return { issue: '计划正文 context 不能为空' };
  if (context.length > 4000) return { issue: '计划正文 context 超过 4000 字符' };
  const spec = normalizePlanSpec(raw.spec);
  return { plan: {
    ...(Object.keys(spec).length ? { spec } : {}),
    id: String(raw.id || 'plan').trim() || 'plan',
    mode: 'plan', question: '执行计划', context,
    options: PLAN_CHOICES.map(label => ({ type: 'text', label })),
  } };
}

function oneCard(value: unknown, index: number): AskCard | null {
  const raw = record(value);
  const mode = raw.mode === 'multi' ? 'multiple' : String(raw.mode || '').trim();
  if (mode === 'plan') return readPlanCard(raw).plan ?? null;
  if (mode !== 'single' && mode !== 'multiple' && mode !== 'upload' && mode !== 'approve_run_node') return null;
  // 有的模型把问题写在 title 而不是 question。
  const question = String(raw.question || raw.title || '').trim()
    // 方案/方向/分镜在卡片上方，模型常误写成「以下方案」。
    .replace(/以下(?=[^。！？]*(?:方案|方向|分镜))/, '以上');
  if (mode === 'upload') {
    const placeholder = String(raw.placeholder || raw.hint || '可补充说明或粘贴图片').trim();
    return {
      id: String(raw.id || '').trim() || `ask-${index}`, mode,
      question: question || '请上传参考图', required: raw.required === true,
      options: [{ type: 'input', placeholder }],
    };
  }
  if (!question) return null;
  const nodeKey = String(raw.node_key || '').trim();
  const context = String(raw.context || raw.lead || raw.导语 || '').trim();
  const nodeKeys = Array.isArray(raw.node_keys)
    ? [...new Set(raw.node_keys.map((item) => String(item || '').trim()).filter(Boolean))]
    : [];
  if (mode === 'approve_run_node') {
    if (!nodeKeys.length) return null;
    return {
      id: String(raw.id || `ask-run-${index}`).trim() || `ask-run-${index}`,
      mode,
      question,
      options: [
        { type: 'text', label: APPROVE },
        { type: 'text', label: REJECT },
        // 参考平台的第三选项：先别生成，给我看提示词结构/先改一版。
        { type: 'text', label: RUN_EDIT_FIRST },
      ],
      node_keys: nodeKeys,
      ...(nodeKey ? { node_key: nodeKey } : {}),
      ...(context ? { context } : {}),
    };
  }
  const options = optionList(raw.options);
  if (!options.some((item) => item.type === 'input')) options.push({ type: 'input', placeholder: '自己写' });
  return {
    id: String(raw.id || `ask-${index}`).trim() || `ask-${index}`,
    mode,
    question,
    options,
    ...(nodeKey ? { node_key: nodeKey } : {}),
    ...(nodeKeys.length ? { node_keys: nodeKeys } : {}),
    ...(context ? { context } : {}),
  };
}

export function containsPlan(input: unknown): boolean {
  const raw = record(input);
  if (Array.isArray(input)) return input.some(containsPlan);
  return String(raw.mode || '').trim() === 'plan'
    || (Array.isArray(raw.cards) && raw.cards.some(containsPlan))
    || (Array.isArray(raw.asks) && raw.asks.some(containsPlan));
}

function cardList(input: unknown): unknown[] {
  const raw = record(input);
  return Array.isArray(input)
    ? input
    : Array.isArray(raw.cards)
      ? raw.cards
      : Array.isArray(raw.asks)
        ? raw.asks
        : input && typeof input === 'object'
          ? [input]
          : [];
}

export function normalizeAskCards(input: unknown): AskCard[] {
  if (containsPlan(input)) {
    const { plan } = readPlanCard(input);
    return plan ? [plan] : [];
  }
  const cards: AskCard[] = [];
  cardList(input).forEach((item, index) => {
    const card = oneCard(item, index);
    if (card) cards.push(card);
  });
  return cards;
}

/**
 * 模型内联工具调用的信封字段一直在变：arguments / payload / input / parameters / data。
 * 统一扒一层，认不出就退回 action 本体。
 */
const ENVELOPE_KEYS = ['arguments', 'payload', 'input', 'parameters', 'data'] as const;

function actionArguments(action: Record<string, unknown>): Record<string, unknown> {
  for (const key of ENVELOPE_KEYS) {
    let value = action[key];
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }
  return action;
}

function extractJsonCandidates(source: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };
  for (const match of source.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]) add(match[1]);
  }
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          add(source.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

/**
 * 模型有时不走原生 tool call，而是把 {"actions":[{"type":"ask_user",...}]}
 * 当正文吐出来。这里把它捞成卡片，避免用户看到一屏 JSON。
 */
export function parseInlineAskCards(text: string): AskCard[] {
  const source = String(text || '').trim();
  // 除了 ask_user，也接受裸卡片：{card:{...}} / {cards:[...]} / {question,options}
  if (!/"ask_user"|"card"|"cards"|"question"/.test(source)) return [];
  for (const candidate of extractJsonCandidates(source)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    const root = record(parsed);
    const cards: AskCard[] = [];
    const pushCard = (entry: unknown, index: number) => {
      const raw = record(entry);
      const card = oneCard({ ...raw, mode: raw.mode || 'single' }, index);
      if (card) cards.push(card);
    };
    const actions = Array.isArray(root.actions) ? root.actions as unknown[] : [];
    if (!actions.length) {
      const direct = root.cards ?? root.card ?? (root.question ? root : null);
      const list = Array.isArray(direct) ? direct : direct ? [direct] : [];
      list.forEach((entry, index) => pushCard(entry, index));
      if (cards.length) return cards;
      continue;
    }
    actions.forEach((item, index) => {
      const action = record(item);
      // 两种形态都认：{type:'ask_user',question,...} 和
      // {name:'ask_user',arguments:{cards:[...]}}（OpenAI function-call 形状）
      const name = String(action.type || action.name || '');
      if (name !== 'ask_user') return;
      const argsRecord = actionArguments(action);
      const list = Array.isArray(argsRecord.cards)
        ? argsRecord.cards
        : Array.isArray(argsRecord.asks)
          ? argsRecord.asks
          : [argsRecord];
      list.forEach((entry, offset) => pushCard(entry, index + offset));
    });
    if (cards.length) return cards;
  }
  return [];
}

export function approveRunCard(nodeKeys: string[]): AskCard | null {
  const keys = [...new Set(nodeKeys.map((item) => item.trim()).filter(Boolean))];
  if (!keys.length) return null;
  return {
    id: 'ask-run',
    mode: 'approve_run_node',
    question: '批准运行这些节点？',
    options: [
      { type: 'text', label: APPROVE },
      { type: 'text', label: REJECT },
      { type: 'text', label: RUN_EDIT_FIRST },
    ],
    node_keys: keys,
  };
}

/** 模型自己写的审批卡丢掉。即将运行的节点由这一侧列全，选项固定三个。 */
export function withRunApproval(cards: AskCard[], executeNodeIds: string[]): AskCard[] {
  if (containsPlan(cards)) return cards.length === 1 && !executeNodeIds.length ? cards : [];
  const rest = cards.filter((card) => card.mode !== 'approve_run_node');
  const run = approveRunCard(executeNodeIds);
  return run ? [...rest, run] : rest;
}

function asksFromProse(text: string): AskCard[] {
  const source = String(text || '').trim();
  if (!source) return [];
  for (const candidate of extractJsonCandidates(source)) {
    try {
      const cards = normalizeAskCards(JSON.parse(candidate));
      if (cards.length) return cards;
    } catch {
      /* ignore invalid candidate */
    }
  }
  return [];
}

export function collectAskCards(toolAsks: unknown[], prose: string, executeNodeIds: string[]): AskCard[] {
  if (containsPlan(toolAsks)) {
    return toolAsks.length === 1 && !executeNodeIds.length ? normalizeAskCards(toolAsks[0]) : [];
  }
  const fromTools = toolAsks.flatMap((item) => normalizeAskCards(item));
  const cards = fromTools.length ? fromTools : asksFromProse(prose);
  return withRunApproval(cards, executeNodeIds);
}

export function defaultAskAnswer(card: AskCard): AskAnswer {
  if (card.mode === 'upload' && card.required) throw new Error('请先上传图片。');
  if (card.mode === 'plan') throw new Error('执行计划需要明确选择，不能跳过。');
  return {
    cardId: card.id,
    mode: card.mode,
    question: card.question,
    selected: [],
    skipped: true,
  };
}

export function parseAskAnswers(value: unknown): AskAnswer[] {
  if (!Array.isArray(value)) return [];
  if (value.length !== 1 && containsPlan(value)) return [];
  return value.flatMap((item) => {
    const answer = parseAskAnswer(item);
    return answer ? [answer] : [];
  });
}

/** 答复仅保存已落板节点，不把本地文件、临时 URL 或授权字段带入会话。 */
export function askUploadReferences(answers: readonly AskAnswer[]): string {
  return answers.flatMap(answer => answer.uploads || []).map(node => `{{${node.id}}}`).join(' ');
}

export function parseAskAnswer(value: unknown): AskAnswer | null {
  const raw = record(value);
  const cardId = String(raw.cardId || '').trim();
  const mode = raw.mode === 'multi' ? 'multiple' : String(raw.mode || '').trim();
  if (!cardId) return null;
  if (mode === 'plan') {
    if (raw.skipped || raw.node_keys != null || raw.node_key != null
      || !Array.isArray(raw.selected) || raw.selected.length !== 1 || !PLAN_CHOICES.includes(raw.selected[0])) return null;
    const choice = raw.selected[0];
    const input = typeof raw.input === 'string' ? raw.input.trim() : '';
    if (choice === '修改意见' ? !input : raw.input !== undefined) return null;
    return { cardId, mode, selected: [choice], ...(input ? { input } : {}) };
  }
  if (mode !== 'single' && mode !== 'multiple' && mode !== 'upload' && mode !== 'approve_run_node') return null;
  const selected = Array.isArray(raw.selected)
    ? raw.selected.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  const question = String(raw.question || '').trim();
  const skipped = raw.skipped === true || (selected.length === 1 && selected[0] === ASK_DEFAULT);
  if (skipped) {
    return { cardId, mode, selected: [], skipped: true, ...(question ? { question } : {}) };
  }
  const input = String(raw.input || '').trim();
  if (mode === 'approve_run_node') {
    if (selected.length !== 1
      || (selected[0] !== APPROVE && selected[0] !== REJECT && selected[0] !== RUN_EDIT_FIRST && selected[0] !== RUN_EXPIRED)
      || input) return null;
    return { cardId, mode, selected, ...(question ? { question } : {}) };
  }
  if (mode === 'single' && selected.length > 1) return null;
  if (mode === 'upload' && selected.length) return null;
  const uploads = Array.isArray(raw.uploads) ? raw.uploads.flatMap(item => {
    const { id, title } = record(item);
    if (typeof id !== 'string' || !/^img_[\w-]+$/.test(id)) return [];
    return [{ id, title: displayText(title, 120) || '上传图片' }];
  }) : [];
  if (!selected.length && !input && !uploads.length) return null;
  return { cardId, mode, selected, ...(question ? { question } : {}), ...(input ? { input } : {}),
    ...(uploads.length ? { uploads } : {}) };
}

export function isRunApproved(answer: AskAnswer | null | undefined): boolean {
  return answer?.mode === 'approve_run_node' && answer.selected[0] === APPROVE;
}

/** 审批答案进入模型上下文时用明确状态，不把「过期/拒绝/先改」误读成已批准。 */
export function formatAskAnswerForLlm(answer: AskAnswer): string {
  if (answer.mode === 'plan') {
    if (answer.selected[0] === '同意开始') return '[计划已确认] 仅授权按方案继续准备，未授权付费运行。生图、视频生成仍须单独提交运行审批。';
    if (answer.selected[0] === '修改意见') return `[修订计划] 仅按以下意见修订并单独重发 plan 卡，禁止执行：${answer.input}`;
    return '[计划已取消] 立即停止，不得继续准备、运行或自动重发。';
  }
  const skipped = answer.skipped === true || answer.selected[0] === ASK_DEFAULT;
  if (skipped) {
    if (answer.mode === 'approve_run_node') {
      return '[运行审批已跳过] 用户跳过了本次运行审批（skipped_by_user，未回答 ≠ 同意，严禁自动运行目标节点；保持节点待运行状态，可推进其他不依赖本次审批的工作）。';
    }
    return '[问题已跳过] 用户跳过了该问题（skipped_by_user，未回答 ≠ 同意/默认；该待决项暂缓推进，不要立刻重发同一张卡，可继续推进不依赖该项的其他工作并在正文保留为开放问题）。';
  }
  if (answer.mode !== 'approve_run_node') {
    const refs = askUploadReferences([answer]);
    return `askAnswer:${JSON.stringify(answer)}` + (refs ? '\n本次已上传到画布：' + refs : '');
  }
  const selected = String(answer.selected[0] || '');
  if (selected === RUN_EXPIRED) {
    return '[运行审批已失效] 上一张运行审批卡已过期作废（节点参数或上游在批准前已变更，或页面已刷新）。本次并未提交运行、未扣费，严禁声称「已批准运行」；请先核对节点当前最新参数，如需运行请直接重新发起运行审批。';
  }
  if (selected === REJECT) {
    return '[运行审批已拒绝] 用户拒绝运行本批节点。本次并未提交运行；未运行节点不标废弃、不建 v2/v3，请等待用户说明修改方向。';
  }
  if (selected === RUN_EDIT_FIRST) {
    return '[暂不运行·先改提示词] 用户暂不运行，要求先原地修改提示词。本次并未提交运行。';
  }
  if (selected === APPROVE) {
    return '[运行审批已批准] 用户已批准运行本批节点。';
  }
  return `askAnswer:${JSON.stringify(answer)}`;
}
