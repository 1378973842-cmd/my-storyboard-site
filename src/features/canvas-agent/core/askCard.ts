// 提问走卡片。答案是结构化字段，不进用户消息正文。
// 审批卡只在跑节点前出现，选项固定两个，一次批准只放行列出的节点各一次。

export const ASK_MODES = ['single', 'multiple', 'upload', 'text', 'plan', 'approve_run_node'] as const;
const PLAN_CHOICES = ['同意开始', '修改意见', '取消'];
export type AskMode = (typeof ASK_MODES)[number];

export type AskOption =
  | { type: 'text'; label: string }
  | { type: 'input'; placeholder?: string };

// 有 phase 的新步骤按原顺序展示。历史卡只有 id，继续由原投影器推断阶段和顺序。
export const TASK_PHASES = ['draft', 'storyboard', 'character', 'scene', 'prop', 'generator', 'video', 'composite'] as const;
export type TaskPhase = typeof TASK_PHASES[number];
export type DisplayStep = { id: string; phase: TaskPhase; label: string; action: string; count?: number };
type LegacyStep = { id: 'generator' | 'video' | 'composite'; phase?: undefined; label: string; action: string };

export function stepPhase(step: { id: string; phase?: string }) {
  return step.phase ?? step.id;
}

export type PlanSpec = {
  title?: string;
  steps?: DisplayStep[] | LegacyStep[];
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

function cardText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionList(value: unknown): AskOption[] {
  if (!Array.isArray(value)) return [];
  const options: AskOption[] = [];
  for (const item of value) {
    const raw = record(item);
    const type = cardText(raw.type);
    const placeholder = cardText(raw.placeholder);
    if (type === 'input') {
      options.push(placeholder ? { type: 'input', placeholder } : { type: 'input' });
      continue;
    }
    // 有的模型不写 type，只给 label/value；有 label/text 就当选项文案。
    if (type && type !== 'text') continue;
    const label = cardText(item) || cardText(raw.label) || cardText(raw.text) || (type === 'text' ? cardText(raw.value) : '');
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

/** 会话首条、计划和任务卡共用。仅处理展示标题，不把清洗后的字串回写用户正文。 */
export function resolveTaskTitle(input: {
  title?: string; text?: string; context?: string; nodeTitles?: string[]; fallback?: string; legacy?: boolean;
}): string {
  const scrub = (s: string) => s.replace(/\{\{[^{}]*(?:\}\}|$)|https?:\/\/\S+|@\S+|\[\[自动\]\]/gi, ' ')
    .replace(/(?:使用|采用|用)?(?:模型\s*[:：]?\s*)?(?<![a-z])(?:hailuo|seedance|happywan|kling|veo|sora|wan|gpt-image)[a-z0-9_.-]*(?:\s+(?:standard|pro|fast|prime|\d+(?:\.\d+)?))?/gi, ' ')
    .replace(/(?:使用|采用|用)?(?:模型\s*[:：]\s*[\w.-]+|海螺|即梦|可灵)(?:\s*[\d.]+)?/gi, ' ')
    .replace(/(?:时长|分辨率|画幅|比例)?\s*\d+(?:\.\d+)?\s*(?:秒钟?|分钟|s\b|p\b|k\b|[:：x×]\s*\d+)|[*#~]/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  const raw = scrub(input.text || '')
    .replace(/(?:不要|不用|不需要|无需|禁止|不做|不生成)\s*(?:制作|生成|做|生)?\s*(?:短视频|视频|动画短片|短片|动画|成片)(?=$|[\s，,。！？!?；;：:、]|只|仅)/g, ' ').trim();
  const fallback = input.fallback || (/动画|短片|视频|成片/.test(raw) ? '动画短片制作'
    : /分镜/.test(raw) ? '分镜脚本创作' : /剧本|故事/.test(raw) ? '故事剧本创作'
    : /图片|绘制|插画|生图|图标|海报|立绘|三视图|背景图/.test(raw) ? '创意图片制作' : '创作需求讨论');
  const usable = (value: string) => {
    const name = planDisplayTitle(scrub(value).replace(/^[《「“\s]+|[》」”\s。]+$/gu, ''));
    if (!name || [...name].length > 16 || !/\p{L}/u.test(name) || /\.(?:md|json|txt)\b/i.test(name)
      || /[，,。！？!?；;:：\/\\_{}]|^(?:请|帮我|我要|我想|未命名|新建|制作任务|探索创作方向)|^(?:图片|视频|生图|生成|修图|文本|分镜|成片|参考图)(?:节点)?\s*\d*$/.test(name)) return '';
    if (input.legacy || [...name].length >= 6) return name;
    if ([...name].length < 2) return '';
    if (/动画|短片|视频|剧本|分镜|图片|图标|海报|立绘|三视图|背景图/.test(name) && [...name].length >= 4) return name + '制作';
    return name + (/分镜/.test(fallback) ? '分镜设计' : /剧本/.test(fallback) ? '剧本创作'
      : /图片/.test(fallback) ? '图片制作' : /影视|视频|动画|短片|成片/.test(fallback) ? '短片制作' : '创作计划');
  };
  const text = [input.context, input.text].filter(Boolean).join('\n');
  const named = [input.title, text.match(/《([^》\n]+)》/)?.[1],
    ...text.split(/\r?\n/).filter(line => /^\s*#{1,4}\s+/.test(line)), ...(input.nodeTitles || [])];
  for (const value of named) {
    const title = value && usable(value);
    if (title) return title;
  }
  if (!raw) return input.fallback || '未命名对话';
  const subject = raw.replace(/^(?:(?:你好|请你?|麻烦你?|帮我|给我|为我|我想要?|需要|我要|能不能|可以|试着|参考|根据|用|(?:做出?|画|写(?=\s*一?[个张条])|生成|创作|创建|制作|绘制|设计)(?:\s*(?:个(?!性|人)|张(?!力)|条(?!件|纹)))?|一个|一部|一条|一段|一张|一支|一幅|关于|的)[\s，,、：:。]*)+/, '')
    .split(/[，,。！？!?；;：:\n]/)[0].replace(/\s+/g, '');
  const topic = subject.replace(/(?:的)?(?:电影感)?(?:动画短片|短视频|短片|视频|动画|图片|插画|图标|海报|立绘|三视图|背景图|剧本|分镜脚本|分镜)(?:制作|创作)?$/, '');
  if (!topic || /^(.)\1{5,}$/u.test(topic) || /(?:怎么|什么|看看|适合|能否|一下|帮我|要求|希望|提示词|使用模型)/.test(topic)) return fallback;
  if (topic !== subject) {
    const name = usable(subject);
    if (name && [...subject].length >= 6) return name;
  }
  if ([...topic].length > 12) return fallback;
  if (topic === subject && !/(?:制作|创作|生成|设计|计划)$/.test(topic) && [...topic].length >= 6 && /短片|图片|剧本|分镜/.test(fallback)) {
    return usable(topic + fallback.slice(-4)) || fallback;
  }
  return usable(topic) || fallback;
}

/** 每个阶段必须能绑定独立的产物集合。整批图与分角色的图不可重复计数。 */
export function displaySteps(value: unknown): DisplayStep[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 6) return;
  const steps: DisplayStep[] = [];
  for (const item of value) {
    const { id, phase, label, action, count } = record(item);
    const kind = TASK_PHASES.find(name => name === phase);
    if (!kind || typeof id !== 'string' || !/^[a-zA-Z][\w-]{0,39}$/.test(id)
      || steps.some(step => step.id === id)
      || (['draft', 'storyboard', 'composite'].includes(kind) && (steps.some(step => step.phase === kind) || count != null))
      || (count != null && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1))
      || typeof label !== 'string' || !/^\p{Script=Han}{1,4}$/u.test(label.trim())
      || typeof action !== 'string' || [...action.trim()].length > 48) return;
    const text = displayText(action, 48);
    if (!text || /^(待定|确认|交付|执行|完成|继续|无|讨论方向|确认需求|等待审批|待确认)$/.test(text)) return;
    steps.push({ id, phase: kind, label: label.trim(), action: text, ...(typeof count === 'number' ? { count } : {}) });
  }
  const has = (phase: TaskPhase) => steps.some(s => s.phase === phase);
  if (has('generator') && (has('character') || has('scene') || has('prop'))) return;
  const last = steps.at(-1)!.phase;
  if (has('composite') && last !== 'composite') return;
  return steps;
}

export const STEP_GUIDE = '按实际产物顺序列 1–6 步。重复的图片或视频阶段按落板顺序分别计数，文档和拼接不可重复。用唯一 id、phase、1–4 字中文 label 和最多 48 字的具体 action。图片整批用 generator 或按建节点的 assetKind 分列 character/scene/prop，两种方式不能混用。最后一步必须对应交付物，纯出图可用 character、scene 或 prop 收尾，有 composite 时须放最后。';

function usesPhases(steps: unknown) {
  return Array.isArray(steps) && steps.some(item => 'phase' in record(item));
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
  if (usesPhases(raw.steps)) {
    const steps = displaySteps(raw.steps);
    if (steps) spec.steps = steps;
  } else if (Array.isArray(raw.steps)) {
    const steps: LegacyStep[] = [];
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

// 工具枚举预检、计划混批检查和最终展示共用推断。审批只能由服务端显式签发。
export function askCardMode(value: unknown, planFirst = false): AskMode | undefined {
  const raw = record(value);
  const name = (cardText(raw.mode) || cardText(raw.type)).toLowerCase().replace(/[ -]+/g, '_');
  switch (name) {
    case 'execution_plan': case 'confirm_plan': case 'plan': return 'plan';
    case 'single_choice': case 'radio': case 'confirm': case 'single': return 'single';
    case 'multi_choice': case 'multiple_choice': case 'checkbox': case 'multi': case 'multiple': return 'multiple';
    case 'upload_file': case 'file': case 'upload': return 'upload';
    case 'text': return 'text';
    case 'approve_run_node': return raw.mode === 'approve_run_node' ? 'approve_run_node' : undefined;
  }
  const context = cardText(raw.context) || cardText(raw.content);
  const question = cardText(raw.question) || cardText(raw.title);
  if ((context && (raw.spec != null || /成片目标[\s\S]*主要步骤/.test(context)))
    || (planFirst && (context || question))) return 'plan';
  if (optionList(raw.options).some(item => item.type === 'text')) return 'single';
  if (question) return 'text';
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
  if (list.length !== 1 || askCardMode(raw) !== 'plan') {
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
  if (usesPhases(record(raw.spec).steps) && !spec.steps) return { issue: STEP_GUIDE };
  return { plan: {
    ...(Object.keys(spec).length ? { spec } : {}),
    id: String(raw.id || 'plan').trim() || 'plan',
    mode: 'plan', question: '执行计划', context,
    options: PLAN_CHOICES.map(label => ({ type: 'text', label })),
  } };
}

function oneCard(value: unknown, index: number): AskCard | null {
  const raw = record(value);
  const mode = askCardMode(raw);
  if (mode === 'plan') return readPlanCard(raw).plan ?? null;
  if (!mode) return null;
  // 有的模型把问题写在 title 而不是 question。
  const question = (cardText(raw.question) || cardText(raw.title))
    // 方案/方向/分镜在卡片上方，模型常误写成「以下方案」。
    .replace(/以下(?=[^。！？]*(?:方案|方向|分镜))/, '以上');
  if (mode === 'upload') {
    const placeholder = cardText(raw.placeholder) || cardText(raw.placeHolder) || cardText(raw.hint) || '可补充说明或粘贴图片';
    return {
      id: String(raw.id || '').trim() || `ask-${index}`, mode,
      question: question || '请上传参考图', required: (raw.required ?? raw.isRequired ?? raw.is_required) === true,
      options: [{ type: 'input', placeholder }],
    };
  }
  if (mode === 'text') return question ? {
    id: cardText(raw.id) || `ask-${index}`, mode, question,
    options: [{ type:'input', placeholder:cardText(raw.placeholder) || '请输入你的想法' }],
  } : null;
  if (!question && (raw.mode != null || raw.question != null || raw.title != null)) return null;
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
  if (!options.some(item => item.type === 'text')) return null;
  if (!options.some((item) => item.type === 'input')) options.push({ type: 'input', placeholder: '自己写' });
  return {
    id: String(raw.id || `ask-${index}`).trim() || `ask-${index}`,
    mode,
    question: question || '请选择',
    options,
    ...(nodeKey ? { node_key: nodeKey } : {}),
    ...(nodeKeys.length ? { node_keys: nodeKeys } : {}),
    ...(context ? { context } : {}),
  };
}

export function containsPlan(input: unknown): boolean {
  const raw = record(input);
  if (Array.isArray(input)) return input.some(containsPlan);
  return askCardMode(raw) === 'plan'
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

/** 只补齐计划轮的缺省模式，保留原始字段供批次校验，不能洗掉非法目标或混排。 */
export function applyPlanHint(input: unknown) {
  for (const item of cardList(input)) {
    const raw = record(item);
    if (askCardMode(raw, true) === 'plan') raw.mode = 'plan';
  }
}

/** 仅描述无有效卡片的首个问题，不回显模型提供的文案。 */
export function emptyAskIssue(input: unknown): string {
  const cards = cardList(input);
  if (!cards.length) return 'cards 不能为空，至少需要一张卡片';
  const raw = record(cards[0]);
  if (!['single', 'multiple'].includes(askCardMode(raw) || '')) return 'cards 中缺少有效问题或计划正文';
  if (!cardText(raw.question) && !cardText(raw.title)) return '首张选择卡缺少非空 question';
  return '首张选择卡的 options 缺少有效文字选项（type=text，label 非空）';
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
  if (mode !== 'single' && mode !== 'multiple' && mode !== 'upload' && mode !== 'text' && mode !== 'approve_run_node') return null;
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
  if ((mode === 'upload' || mode === 'text') && selected.length) return null;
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
