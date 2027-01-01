import {
  classifyReactTool,
  isReactBreakTool,
  REACT_BREAK_TOOL_NAMES,
  REACT_CONTINUABLE_TOOL_NAMES,
} from '../core/reactLoopTools.js';
import { isConcurrencySafeLiveTool } from './liveToolExecutor.js';
import { CONTEXT_NOTICE, toolEnumsIssue } from './llmClient.js';
import { PreflightLimit, type VisionInput } from './visionPreflight.js';
import { sanitizeErrorForModel, videoInspectionSucceeded } from './mediaInspector.js';
import { videoRatios, type VideoCapability } from '../../../lib/videoModelCapabilities.js';
import type { AgentToolLog, AgentToolMedia } from '../types.js';
import { containsPlan, emptyAskIssue, normalizeAskCards, readPlanCard } from '../core/askCard.js';
import { listedNodeIds } from '../core/proposal.js';

export type LiveToolCall = {
  id: string;
  type?: string;
  function: { name: string; arguments: string };
};

export type LiveToolOutcome = {
  content: string;
  media?: AgentToolMedia[];
  nodes?: AgentToolLog['nodes'];
  images?: VisionInput[];
};

/** 仅识别工具顶层失败，避免嵌套的节点状态或示例文本误触发。 */
export function liveToolFailure(content: string): string | null {
  let result;
  try { result = JSON.parse(content); } catch { return null; }
  if (result?.status !== 'error' && result?.ok !== false
    && (result?.frameCount === undefined || videoInspectionSucceeded(result))) return null;
  const error = result.error;
  return String(result.code || error?.code || error?.message || error || result.msg || result.message || result.status || 'failed');
}

function failureCategory(message: string): string {
  return message.toLowerCase()
    .replace(/[^\s"'：，。/\\]+[\\/]/g, '/')
    .replace(/[/]*[\w.\-\u4e00-\u9fff]+\.[a-z]{1,8}\b/g, '<file>')
    .replace(/\b(?:(?:node|gen|vid|img|image|video|text|audio)[_-][\w-]+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\b/g, '<id>')
    .replace(/((?:node_?id|节点不存在|节点 id|文件名)\s*[:：=]?\s*)[\w.-]+/g, '$1<id>')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ').trim();
}

export type RoundFeedback = { hasImages: boolean; failed: boolean; repairPlan?: boolean; repairAsk?: boolean; repairTrigger?: boolean };

const multiShotPlan = /分镜|多镜|多段|分段|跨段|多场|多集|跨镜|长篇|长片|拆段|策划|规划|方案|剧本|脚本|(?:[两二三四五六七八九十2-9]|\d{2,})\s*个?镜头/;

const videoInquiry = /请问|咨询|只问|询价|问价|多少钱|(?:要|需|花|付)多少|多少(?:元|积分|费用)|(?:价格|费用|成本)(?:是|大概|要)?多少|怎么(?:拍|做|生成|制作|收费|计费)|如何|需要什么(?:条件|准备|素材)|(?:不要|别|禁止|无需|不用|不)\s*(?:再|直接)?(?:新建|创建|建|添加)(?:任何)?(?:视频|画布|计划)?节点/;
const complexVideo = /镜头\s*[一二三四五六七八九十\d](?!致|直|镜到底)|第\s*[一二三四五六七八九十\d]+\s*镜|(?:多|双|两|[二三四五六七八九十2-9]|\d{2,})\s*(?:位|个?(?:角色|人物|主体))|双人|两人|二人|多人|群像|(?:造型|角色|人物|主体)(?:保持)?一致/;

const priceInquiry = /价格|费用|预算|多少钱|成本|报价|询价|要花多少|怎么收费|怎么计费|单价/;
export function wantsPriceSummary(text: string, phase: string) {
  return phase === 'qa' || priceInquiry.test(text);
}

// “预算 20 美元，直接拍”仍是制作请求；“做 45 秒视频多少钱”即使没问号也只询价。
export function priceOnlyIntent(text: string) {
  if (!priceInquiry.test(text)) return false;
  if (/多少钱|花多少|怎么收费|怎么计费|询价|报价|(?:费用|价格|预算|成本|单价).{0,6}(?:多少|几何|怎么算|[?？])/.test(text)) return true;
  return !/(?:预算|成本|费用|价格)[^，。；\n]{0,8}[\d$￥¥]|[低高]成本|直接(?:开)?(?:生成|拍|制作)|控制在/.test(text);
}

// 只识别创作请求，不从用户措辞推断主体是否需要还原实物。
export function isCreativeBrief(text: string) {
  return !priceOnlyIntent(text) && !videoInquiry.test(text)
    && /生成|拍|制作|创作|做|画|设计|出图|出片|广告|海报|主图|宣传片|短片|视频|预告|动画/.test(text);
}

// 只判断首跳是否缺少创作主体，长时长本身不是分镜要求。
export function clarifyVideoBrief(text: string) {
  if (priceOnlyIntent(text) || videoInquiry.test(text) || complexVideo.test(text) || multiShotPlan.test(text)
    || /参考图|素材|上传|验收|审片|核验|返修|失败|排查|重做|剪辑|换字幕|裁剪|拼接|导出|\{\{/.test(text)) return false;
  if (!/广告|宣传片|短片|视频|预告|动画|短剧|成片/.test(text)) return false;
  if (/高级一点|高级点|随便|帮我想想|没有想法|你来定|还没想好/.test(text)) return true;
  const subject = text.replace(/\d+\s*(?:秒|分钟|s\b|[:：]\d+|p\b)|[\s，。！、,!]|帮我|我想|给我|请|想要|来|制作|生成|做|拍|一个|一条|一支|一段|个|高端|高级|国风|中国风|新中式|电影感|竖屏|横屏|品牌|产品|宣传片|广告片?|短片|视频|预告片?|动画|短剧|成片|的/gi,'');
  return !subject;
}

const repairIntent = /失败|报错|归因|排查|返修|修复|跨镜.*(?:修|改|漂移)|穿帮|接不上|不连贯/;
const additionalWork = /(?:再|另|又|同时)\s*(?:做|生成|制作|拍|出)|参考|图生|首帧|尾帧|上传|素材|看图|验收|质检|对比|返修|修改|重做|重生成|重跑|修复|\{\{|https?:/i;
const complexShot = /拆|转场|拼接|合成|剪辑|连续|分别|复杂|群像|一致性|配音/;
const multipleOutputs = /(?:[两二三四五六七八九十2-9]|\d{2,})\s*(?:个?(?:镜|段|场|视频)|条|支)/;
const asksForPlan = (text: string) => text.includes('计划');

// plan 档也用于先问参考素材等任务。未要求计划的附加操作仍用普通问卷纠偏。
export function expectsPlanCard(text: string, planPhase = false) {
  return text.includes('执行计划') || (planPhase && (asksForPlan(text) || !additionalWork.test(text)));
}

function shotSpecs(text: string) {
  return {
    times: text.match(/[-\d.]+\s*(?:秒|s\b|分钟)/gi) ?? [],
    ratios: text.match(/\d+[:：]\d+/g) ?? [],
    sizes: text.match(/(?:native)?\d+(?:p|k)\b/gi) ?? [],
  };
}

// 首跳只确认单条成片意图，未写齐规格也可以先出短计划。局部剪辑、审片与分镜沿用原路由。
export function singleVideoPlanIntent(text: string, scope: 'new' | 'single' | 'uncertain' = 'new') {
  if (priceOnlyIntent(text) || videoInquiry.test(text) || complexVideo.test(text) || clarifyVideoBrief(text)) return false;
  if (multiShotPlan.test(text) || /剪辑|裁剪|裁掉|换字幕|改字幕|擦字幕|去字幕|导出|拼接|重做|重跑|返修|复核|审片|质检|验收|基于(?:刚才|已有|现有)|只写|提示词|怎么做|如何|不生成|(?:不要|不做|不用|别|无需)\s*(?:再|直接)?(?:做|生成|制作|拍|视频|计划)/.test(text)
    || repairIntent.test(text) || text.length >= 160) return false;
  const { times, ratios, sizes } = shotSpecs(text);
  if (times.length > 1 || ratios.length > 1 || sizes.length > 1 || complexShot.test(text)) return false;
  if (scope !== 'new' && asksForPlan(text)) {
    if (scope !== 'single' || times.length !== 1 || additionalWork.test(text) || /[?？]/.test(text)) return false;
    // 非制作分句中带名词的条数（如“三条约束”）不计入交付量。段数、镜头数和制作分句仍检查。
    return text.split(/[，,。；;\n]/).every(part => {
      const count = part.match(multipleOutputs)?.[0];
      return !count || (count.endsWith('条') && !part.trimEnd().endsWith(count)
        && !asksForPlan(part) && !isCreativeBrief(part) && !shotSpecs(part).times.length);
    });
  }
  if (multipleOutputs.test(text)) return false;
  return /(?:做|生成|创作|制作|拍|直出|想要|需要|来)\s*(?:(?:一|1)\s*(?:条|支|个|段))?[^，。；\n]{0,46}(?:视频|短片|预告|动画|短剧|成片)|^\s*\d+\s*(?:秒|s\b).{0,32}(?:视频|动画|短片|预告|短剧)/i.test(text);
}

// 单段按当前可用模型验时长和画幅。带明确画面或声音要求时允许采用模型默认分辨率。
function simpleShot(text: string, model: VideoCapability) {
  const directed = /竖屏|横屏|预告|字幕|台词|对白|背景音乐|配乐/.test(text);
  const single = (/单镜(?:头)?|一镜到底|单段/.test(text) && /(?:做|制|生成|创作|拍|直出).*(?:视频|动画|短片|预告|短剧|成片)/.test(text))
    || /(?:生成|做|制作|创作|拍|直出)\s*(?:一|1)\s*(?:条|支|个)[^，。；\n]{0,32}(?:视频|动画|短片|预告|短剧)/.test(text)
    || (directed && /^\s*\d+\s*(?:秒|s\b).{0,28}(?:视频|动画|短片|预告|短剧)/i.test(text));
  if (!single || /(?:不做|不要|不用|别|无需)\s*(?:再|直接)?(?:做|生成|制作|拍|视频|单镜|一镜到底)/.test(text)) return false;
  // 台词中的“一个人”不算第二条视频。
  if (additionalWork.test(text) || multiShotPlan.test(text) || complexShot.test(text)
    || multipleOutputs.test(text) || /计划|广告|[?？]/.test(text)) return false;
  const { times, ratios, sizes } = shotSpecs(text);
  if (times.length !== 1 || ratios.length !== 1 || sizes.length > 1 || !/^\d+\s*(?:秒|s)$/i.test(times[0])) return false;
  const seconds = parseInt(times[0], 10);
  const size = sizes[0] ?? (directed ? model.defaultResolution : '');
  const resolution = model.resolutions.find(r => r.toLowerCase() === size.toLowerCase());
  return seconds >= model.min && seconds <= Math.min(15, model.max) && !!resolution
    && videoRatios(model, resolution).includes(ratios[0].replace('：', ':'));
}

/** 只按本次请求的新证据选档，避免历史附图或已修复的工具错误让后续轮一直高耗。 */
export function resolveTurnReasoningEffort(input: {
  useTools: boolean;
  includeThinking?: boolean;
  message?: string;
  planning?: boolean;
  singleShotModel?: VideoCapability;
  singleVideoPlan?: boolean;
  clarifyFirst?: boolean;
  referenceCheck?: boolean;
  hasExistingVideo?: boolean;
  confirmed?: boolean;
  reviewTurn?: boolean;
  hasImages?: boolean;
  failed?: boolean;
}) {
  const text = input.message?.trim() || '';
  if (!input.useTools || input.includeThinking === false) return { phase: 'closing', effort: 'low' } as const;
  // “别重做，基于刚才的视频…”是局部剪辑。失败归因、审片和明确分镜规划仍按原规则选档。
  if (input.hasExistingVideo && !input.planning && !input.failed && !input.reviewTurn && !input.hasImages
    && /裁掉|裁剪|剪掉|剪去|换字幕|改字幕|擦(?:除)?字幕|去字幕|换成新字幕|导出|(?:别重做|不重做|基于刚才).*(?:改|剪|字幕)/.test(text)
    && !multiShotPlan.test(text) && !complexVideo.test(text) && !/失败|报错|归因|排查|穿帮|接不上|不连贯/.test(text)) {
    return { phase: 'execute', effort: 'low' } as const;
  }
  if (input.failed || repairIntent.test(text)) {
    return { phase: 'repair', effort: 'high' } as const;
  }
  if (input.reviewTurn || input.hasImages) return { phase: 'visual_qa', effort: 'high' } as const;
  if (!input.confirmed && priceOnlyIntent(text)) return { phase:'qa', effort:'low' } as const;
  if (!input.confirmed && !input.planning && videoInquiry.test(text) && /视频|预告|短片|动画|短剧|成片/.test(text)) return { phase:'qa', effort:'low' } as const;
  if (!input.confirmed && complexVideo.test(text) && /镜头|第.{1,4}镜|视频|预告|短片|动画|短剧|成片|秒|对决|广告/.test(text)) return { phase:'plan', effort:'high' } as const;
  // 单段首跳已由工具投影的同一决策确认，修补和视觉证据优先。
  if (input.singleVideoPlan && !input.planning) return { phase:'execute', effort:'low' } as const;
  if (!input.confirmed && !input.hasExistingVideo && (input.clarifyFirst ?? clarifyVideoBrief(text))) return { phase:'execute', effort:'low' } as const;
  // 没有参考图的普通创作首跳先轻量判断是否需要提问。分镜、审片和纠偏保留原预算。
  if (input.referenceCheck && !input.planning && !input.confirmed && !input.hasExistingVideo
    && !multiShotPlan.test(text) && !complexVideo.test(text) && text.length < 160) {
    return { phase:'execute', effort:'low' } as const;
  }
  if (input.confirmed || /^(?:继续|接着做|确认|好的?|同意开始|下一步)[。！!]*$/.test(text)) {
    return { phase: 'execute', effort: 'low' } as const;
  }
  if (!input.planning && /^(?:请问)?(?:什么是|怎么理解|解释一下).{0,40}[?？]?$/.test(text)) {
    return { phase: 'qa', effort: 'low' } as const;
  }
  if (!input.planning && input.singleShotModel && simpleShot(text, input.singleShotModel)) {
    return { phase: 'execute', effort: 'low' } as const;
  }
  if (input.planning || text.length >= 160 || asksForPlan(text)
    || /单镜|单段|一镜到底|规划|方案|策划|需求分析|分析需求|分镜|剧本|短剧|多段|拆段|跨镜|多场景|(?:做|制|生成|创作|设计|拍).*(?:视频|短片|成片|动画|广告|秒|\d+s\b)/i.test(text)) {
    return { phase: 'plan', effort: 'high' } as const;
  }
  return { phase: 'qa', effort: 'low' } as const;
}

export type LiveReactDeps = {
  first: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  callTurnModel: (
    messages: Array<Record<string, unknown>>,
    useTools: boolean,
    signal: AbortSignal,
    includeThinking?: boolean,
    feedback?: RoundFeedback,
  ) => Promise<Record<string, unknown>>;
  parseToolCalls: (result: Record<string, unknown>) => LiveToolCall[];
  visibleText: (result: Record<string, unknown>) => string;
  captureThinking: (result: Record<string, unknown>) => void;
  executeTool: (call: LiveToolCall, context?: { round?: number }) => Promise<LiveToolOutcome>;
  /** 当前轮是否已有工具日志（用于收口判断）；由 route 侧回传。 */
  hadToolExecution: () => boolean;
  /** 摘除上一轮的临时视觉消息，避免跨轮污染。 */
  stripTransientVision?: () => void;
  /** 工具回填后追加当轮视觉消息（下一轮开头会由 stripTransientVision 摘除）。 */
  afterToolRound?: (
    messages: Array<Record<string, unknown>>,
    images: VisionInput[],
  ) => Promise<void>;
  closingPrompt: string | ((waitingApproval: boolean) => string);
  pendingRunCount?: () => number;
  canRepairRunApproval?: () => boolean;
  validateTriggerTargets?: (nodeIds: string[], batch: LiveToolCall[]) => string | undefined;
  userMessage?: string;
  isProductionWorkflow?: boolean | (() => boolean);
  guardUnexecutedClaims?: boolean;
  guardUnfulfilledNarration?: boolean;
  canRequestTools?: () => boolean;
  planFirst?: boolean;
  /** 常规规划或看图后提交计划，仅用于空卡纠偏，不限制首跳工具。 */
  planIntent?: boolean;
  /** 自动验收时读取同轮逐图更新的状态，不复用开场时的待验列表。 */
  autoReferenceReview?: {
    rows: readonly { id: string; status: string }[];
    videoAction?: string;
    reviewOnly?: boolean;
  };
  signal: AbortSignal;
  onBatchChecked?: (calls: LiveToolCall[], issue?: string, terminalFailure?: boolean) => void;
  onToolStart?: (call: LiveToolCall) => void;
  onToolLog?: (call: LiveToolCall, outcome: LiveToolOutcome) => void;
  maxToolRounds?: number;
  revisingPlan?: boolean;
  /** 最新一次真实用量的剩余比例，未上报时不做水位判断。 */
  contextRemaining?: () => number | undefined;
  /** 同批次连续只读安全工具的最大并发度，默认 4。 */
  maxReadConcurrency?: number;
};

export type LiveReactResult = {
  first: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  usedActionRounds: number;
  executedToolThisTurn: boolean;
  closingText: string;
  stopReason: 'none' | 'ask' | 'run' | 'budget';
};

/** 只有用户决策类工具会跳出循环；其余全部由 dispatcher 原地执行。 */
export const LIVE_STOP_TOOL_NAMES = new Set(['ask_user', 'trigger_skill_execution']);

/** 在并发读取、画布落板和运行审批分流之前检查整个调用批次。 */
export function checkPlanBatch(calls: readonly Pick<LiveToolCall, 'function'>[]): ReturnType<typeof readPlanCard> {
  for (const call of calls) {
    if (call.function.name !== 'ask_user') continue;
    const args = JSON.parse(call.function.arguments);
    if (!containsPlan(args)) continue;
    if (calls.length !== 1) return { issue: '执行计划不能与其他工具调用混批' };
    return readPlanCard(args);
  }
  return {};
}

/** 与发布时一致，运行审批只能由服务端产生。 */
export function validAskCount(args: unknown): number {
  return normalizeAskCards(args).filter(card => card.mode !== 'approve_run_node').length;
}

function invalidAskIssue(calls: LiveToolCall[]): string | undefined {
  for (const call of calls) {
    if (call.function.name !== 'ask_user') continue;
    const args = JSON.parse(call.function.arguments);
    if (!validAskCount(args)) return emptyAskIssue(args);
    // 整批中有非法枚举时，下游参数筛选会丢弃整个调用。
    if (toolEnumsIssue({ ...call, type: 'function' })) return 'cards 中含不支持的 mode';
  }
}

const PLAN_EXAMPLE = '计划示例（按实际需求填写，不照抄规格）：'
  + '{"cards":[{"mode":"plan","context":"成片目标：海上日出。主要步骤：从暗到明。交付规格：10 秒横屏。","spec":{"title":"海上日出","duration":10,"ratio":"16:9"}}]}。';
const ASK_REPAIR_GUIDE = '。本批工具均未执行。只重提一次 ask_user，cards 非空。上传示例：'
  + '{"cards":[{"mode":"upload","question":"请上传参考图","placeholder":"补充说明","required":true}]}。'
  + '单选示例：{"cards":[{"mode":"single","question":"选择画风","options":[{"type":"text","label":"写实"},{"type":"input"}]}]}。'
  + '多选用 mode="multiple"（兼容 multi），同样需要 question 和文字选项。' + PLAN_EXAMPLE;

/** 当前注册的 38 个工具必须全部在这张派发表中有明确归属。 */
export const LIVE_DISPATCH_TOOL_NAMES = new Set([
  ...REACT_CONTINUABLE_TOOL_NAMES,
  ...REACT_BREAK_TOOL_NAMES,
  'get_node_details',
  'load_skill',
  'skill_assistant',
  'save_asset',
  'grounded_search',
  'import_library_asset_node',
  'view_image',
  'view_video',
  'frame_grid',
  'search_canvas_nodes',
  'search_asset',
  'recall_memory',
  'extract_video_frames',
  'composite_video',
  'run_mx_shell_prompt',
  'run_deepwhite_shot',
  'run_screenwriting',
  'run_story_animation',
  'run_nine_grid',
  'run_viewpoint',
  'run_slots_loop_video',
  'run_batch_poster',
  'run_replica',
  'run_image_repair',
]);

export function isLiveStopTool(name: string): boolean {
  return LIVE_STOP_TOOL_NAMES.has(name) || name.startsWith('run_');
}

export function isLiveInlineTool(name: string): boolean {
  return !isLiveStopTool(name) && LIVE_DISPATCH_TOOL_NAMES.has(name);
}

const DEFAULT_READ_TOOL_CONCURRENCY = 4;

const CANVAS_MUTATION_TOOL_NAMES = new Set([
  'create_canvas_nodes',
  'update_node_config',
  'update_node_params',
  'connect_workflow_edges',
  'arrange_canvas_layout',
  'import_library_asset_node',
  'extract_video_frames',
  'composite_video',
]);

export const UNEXECUTED_ACTION_CLAIM_RE =
  /已(?:经)?(?:为?[你您]|按[^，。；\n]{0,12})?(?:新建|创建|建好|建了|搭好|搭建了?|更新|修改|替换|重画|重建)[^，。；\n]{0,14}(?:节点|新版|v\d+)|已(?:经)?生成(?:了)?(?:新的?|替换)?(?:节点|新版)|请在[^，。；\n]{0,14}(?:确认卡|审批卡)[^，。；\n]{0,12}(?:批准|确认)|已(?:经)?提交[^，。；\n]{0,14}(?:新版|生成申请|运行审批|节点运行)/i;

export function hasUnexecutedCanvasActionClaim(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return UNEXECUTED_ACTION_CLAIM_RE.test(trimmed);
}

/** 改参后的口头发卡承诺，或本轮用户明确要求送审。历史消息和卡片回执不能代替本轮意图。 */
export function directsRunApproval(text: string, userMessage = ''): boolean {
  const sentences = (value: string) => value.replace(/[ \t*「」“”‘’【】"']/g, '').split(/(?<=[。！？!?；;\n])/);
  const conditional = /如果|若|如需|要是|的话|(?:确认|同意|批准)后[^，,]{0,8}(?:送审|审批|重审)|是否|要不要|能否|吗|[？?]/;
  // 否定仅约束同一分句中的审批动作，允许“重新送审，不要自动生成”。
  const withheld = /(?:不要|请勿|无需|不用|禁止|暂不|先不|不能|暂缓|取消|并非|无法|先别|不再|不必|不打算)[^，,]{0,12}(?:送审|审批|重审|批准|确认运行)|(?:别|未|没|不)(?:有|能|再|已)?(?:重新|再次)?(?:送审|重审|(?:提交|提请|发起|申请|发|给我)(?:运行)?审批|点[击选]?(?:下方)?批准)/;
  const blocked = (s: string) => withheld.test(s) || (conditional.test(s) && /送审|审批|重审|批准|确认运行/.test(s));
  const requests = sentences(userMessage);
  if (requests.some(blocked)) return false;
  const replies = sentences(text);
  const claimed = replies.some(s =>
    /已(?:经)?(?:重新|再次)?(?:送审|(?:提交|提请|发起|重发|申请)(?:运行)?审批)/.test(s)
    || /(?:点[击选]?|请[您你]?在?)(?:下方|下面|上方|这里)?的?(?:运行)?(?:审批卡|确认卡)?[里内中上]?(?:批准|确认运行(?!时间|参数)|审批(?!卡|记录|状态))/.test(s)
  );
  // 仅在已有明确审批引导时忽略排除段的状态说明，保留同句中其余否定及全局暂缓。
  const excluded = /(?:^|[，,])(?:第[一二三四五六七八九十\d]+段|(?:其余|其他|剩余|后续)(?:分|片)?段)(?:视频)?(?:未运行[、，,])?(?:未|没有|没)(?:重新|再次)?(?:送审|提交审批|申请审批)(?=$|[，,。！？!?；;\n])/g;
  if (replies.some(s => blocked(claimed ? s.replace(excluded, '') : s))) return false;
  if (claimed) return true;
  return requests.some(s => /(?:^|[，,]|请|帮我|一起|全部|整批|重新|再次|直接|并|再|后)(?:送审|重审|(?:提交|提请|发起|重发|发|给我(?:发)?|重新|再次|再)(?:运行)?审批(?:卡)?)(?:$|[，,。；;！!\n])/.test(s))
    && !replies.some(s => conditional.test(s) || /请先确认|等待确认|失败|无法/.test(s));
}

const TRAILING_QUESTION_RE = /[?？]\s*[”"’'）)】\]]*$/;
const CONDITIONAL_OR_WAIT_RE =
  /等你|等待确认|等您|如果你|要是你|若你|确认[^，。；\n]{0,4}后|同意后|批准后|点头后|说完后|提供后|需要的话|如需|要不要|是否|可以吗|行不行|好不好|请先确认|请你确认|你决定|由你/;
const IMMEDIATE_ACTION_NARRATION_RE =
  /(?:我(?:先|这就|现在|马上|立刻|直接|去|来|先去|先来|先帮[你您])(?:去|来)?(?:读|看|查看|查|检查|翻|搜|搜索|找|改|修改|更新|写|写入|补|同步|建|创建|连|连接|调|调整|导入|读取)|让我(?:先|来|去)(?:读|看|查看|查|检查|翻|改|修改|更新|写)|先帮[你您](?:读|看|查看|查|检查|翻|搜|改|修改|更新|写|建)|(?:这就|现在就|马上|立刻)(?:去|来)?(?:读|看|查看|查|检查|改|修改|更新|写入|同步|导入)|(?:接下来|随后|下面|紧接着|马上|立即|现在)[，, ]?我?(?:会|将|就|来|先|直接)?(?:制作|生成|创建|编写|建(?!议)|发起|推进|拼接|合成)(?!的|了))/;
const ACTION_OBJECT_RE =
  /提示词|prompt|节点|参数|配置|账本|refs(?:\.md)?|anchors(?:\.md)?|storyboard(?:\.md)?|draft(?:\.md)?|素材库|记忆|偏好|雷区|图片|参考图|画面|像素|视频|分镜|连线|成片|片段|短片|审批/i;

/**
 * 检测模型回复末尾句是否出现“预告自己马上要调工具，却忘了发 tool_calls”的模式。
 * 严格排除末尾提问与条件等待确认句，避免误追推正常收口或询问回复。
 */
export function isUnfulfilledActionNarration(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  const paragraphs = trimmed.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean);
  const lastParagraph = paragraphs[paragraphs.length - 1] || '';
  if (!lastParagraph) return false;
  const sentences = lastParagraph.split(/(?<=[。！!？?；;])/).map((s) => s.trim()).filter(Boolean);
  const lastSentence = sentences[sentences.length - 1] || lastParagraph;
  if (!lastSentence || TRAILING_QUESTION_RE.test(lastSentence)) return false;
  if (CONDITIONAL_OR_WAIT_RE.test(lastSentence)) return false;
  return IMMEDIATE_ACTION_NARRATION_RE.test(lastSentence) && ACTION_OBJECT_RE.test(lastSentence);
}

type InlineToolSegment = {
  concurrent: boolean;
  calls: LiveToolCall[];
};

/**
 * 将同批 inline 工具拆分为连续的「并发安全只读段」与「独占串行段」，
 * 保证任何写工具/重型 FFmpeg 工具前后存在严格执行屏障。
 */
function partitionInlineToolCalls(calls: LiveToolCall[]): InlineToolSegment[] {
  const segments: InlineToolSegment[] = [];
  for (const call of calls) {
    const safe = isConcurrencySafeLiveTool(call.function.name);
    const prev = segments[segments.length - 1];
    if (safe && prev?.concurrent) {
      prev.calls.push(call);
    } else {
      segments.push({ concurrent: safe, calls: [call] });
    }
  }
  return segments;
}

/** 按受控并发上限执行任务，并返回与输入严格同序的结果数组。 */
async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 单一 live ReAct 循环。循环只负责：调用模型、把非停机工具交给 dispatcher、
 * 回填 tool_result、清理临时视觉消息。停机工具不执行，交给外层提案/提问收口。
 */
export async function runLiveReactEngine(deps: LiveReactDeps): Promise<LiveReactResult> {
  let first = deps.first;
  let usedActionRounds = 0;
  let executedToolThisTurn = false;
  let mutatedThisTurn = false;
  let preparedNodes = false;
  const runFailure = (reason: string) => '运行审批失败：' + reason
    + (preparedNodes ? '本轮已保存的节点仍在画布上，可直接回复「继续发起审批」。' : '请核对画布节点后重新发起审批。');
  let closingText = '';
  let stopReason: LiveReactResult['stopReason'] = 'none';
  let truncatedRetried = false;
  let unexecutedClaimRetried = false;
  let unfulfilledNarrationNudgeCount = 0;
  let rejectedPlans = 0;
  let repairingAskJson = false;
  let repairingDecision: 'ask_user' | 'trigger_skill_execution' | undefined;
  let closingCorrection: Record<string, unknown>[] = [];
  const failures = new Map<string, { category: string; count: number }>();
  let budgetReason = '本轮工具调用已达上限。';
  let warned = false;
  const requestNext = async (feedback?: RoundFeedback, correction?: Record<string, unknown>[]) => {
    const warn = !warned && (deps.contextRemaining?.() ?? 1) <= 0.25;
    if (warn) warned = true;
    try {
      // 被拒批次只用于当次纠偏，不把原始参数写入跨轮工具历史。
      const history = correction ? [...deps.messages, ...correction] : deps.messages;
      first = await deps.callTurnModel(warn ? [...history, CONTEXT_NOTICE] : history, true, deps.signal, true, feedback);
      deps.captureThinking(first);
      return true;
    } catch (error) {
      if (!(error instanceof PreflightLimit)) throw error;
      budgetReason = error.message;
      stopReason = 'budget';
      return false;
    }
  };
  const maxRounds = Math.max(12, Math.min(20, deps.maxToolRounds ?? 12));
  const readConcurrency = Math.max(1, Math.min(8, Math.floor(deps.maxReadConcurrency ?? DEFAULT_READ_TOOL_CONCURRENCY)));

  deps.captureThinking(first);

  for (let round = 0; round < maxRounds; round += 1) {
    deps.stripTransientVision?.();
    const choice = (first.choices as Array<{
      finish_reason?: string;
      message?: { tool_calls?: unknown[]; reasoning_content?: unknown };
    }> | undefined)?.[0];
    const finishReason = choice?.finish_reason;
    const calls = deps.parseToolCalls(first);
    const failBatch = (message: string): never => {
      if (repairingDecision || calls.some(call => LIVE_STOP_TOOL_NAMES.has(call.function.name))) deps.onBatchChecked?.(calls, message, true);
      throw new Error(message);
    };
    // 在拆分停机、并发和写入工具前检查整批，不能先落板再发现后面的连线残缺。
    if (finishReason?.toLowerCase().endsWith('_interrupted')) {
      failBatch(repairingDecision === 'trigger_skill_execution'
        ? runFailure('模型响应被服务端中断，本批工具未执行，未提交审批。')
        : '模型响应被服务端中断，本批工具未执行，请重试。');
    }
    if (finishReason === 'interrupted' || finishReason === 'incomplete'
      || (finishReason === 'length' && calls.length)) {
      failBatch(repairingDecision === 'trigger_skill_execution'
        ? runFailure('已重试 1 次，模型输出中断或被截断，未提交审批。')
        : '模型输出中断或被截断，本批工具未执行，请重试。');
    }
    const hardLimit = (deps.contextRemaining?.() ?? 1) <= 0.10;
    const rawCalls = choice?.message?.tool_calls;
    let parseFailed = false;
    if ((rawCalls && rawCalls.length !== calls.length) || calls.some((call) => {
      try {
        const args = JSON.parse(call.function.arguments);
        return !call.function.name.trim() || !args || typeof args !== 'object' || Array.isArray(args);
      } catch {
        parseFailed = true;
        return true;
      }
    })) {
      // 仅纯提问批次可重发一次。残缺参数只留在诊断 Trace，不回填工具历史。
      if (parseFailed && calls.every(call => call.function.name === 'ask_user')
        && !repairingAskJson && !repairingDecision && !rejectedPlans && !hardLimit
        && usedActionRounds < 4 && round < maxRounds - 1 && deps.canRequestTools?.() !== false) {
        repairingAskJson = true;
        usedActionRounds += 1;
        deps.onBatchChecked?.(calls, 'ask_user 参数不是合法 JSON');
        const feedback = deps.planFirst ? { repairPlan: true } : { repairAsk: true };
        if (await requestNext({ hasImages: false, failed: true, ...feedback }, [{
          role: 'user', content: '上次 ask_user 参数 JSON 不完整。请检查括号闭合，只重新调用一次 ask_user，输出完整合法的 JSON，不重复正文。',
        }])) continue;
      }
      failBatch(repairingDecision === 'trigger_skill_execution'
        ? runFailure('已重试 1 次，工具参数仍不完整，未提交审批。')
        : '模型工具调用参数不完整，本批工具未执行，请重试。');
    }
    const assistantToolMessage = () => {
      const reasoning = choice?.message?.reasoning_content;
      return {
        role: 'assistant',
        content: deps.visibleText(first),
        ...(first.sourceProvider ? { sourceProvider: first.sourceProvider } : {}),
        ...(typeof reasoning === 'string' && reasoning.trim() ? { reasoning_content: reasoning } : {}),
        tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: call.function })),
      };
    };
    const { plan, issue } = checkPlanBatch(calls);
    if (repairingAskJson && (calls.length !== 1 || calls[0].function.name !== 'ask_user' || issue || (deps.planFirst && !plan))) {
      failBatch('提问卡生成失败：重试时未单独返回有效提问卡，请重试。');
    }
    if (repairingDecision && (calls.length !== 1 || calls[0].function.name !== repairingDecision || issue)) {
      failBatch(repairingDecision === 'ask_user'
        ? '提问卡生成失败：重试时未单独返回有效提问卡，请重试。'
        : runFailure('已重试 1 次，仍未单独返回有效的 trigger_skill_execution。'));
    }
    const emptyPlan = (deps.planFirst || deps.planIntent) && !plan && !repairingDecision && !repairingAskJson
      && calls.some(c => c.function.name === 'ask_user' && !validAskCount(JSON.parse(c.function.arguments)));
    const planIssue = issue || (emptyPlan ? '计划正文 context 不能为空' : undefined) || (rejectedPlans > 0 && !plan && calls.length ? '纠正计划时只能重新提交执行计划' : undefined);
    if (planIssue) {
      // 先挡住整批，连只读工具也不派发。每个调用都要有对应的 tool 结果。
      deps.onBatchChecked?.(calls, planIssue);
      console.warn('[canvas-agent] plan batch rejected', { round: round + 1, calls: calls.length, issue: planIssue });
      const content = JSON.stringify({
        status: 'error', code: 'INVALID_PLAN_BATCH',
        error: planIssue + '。本批工具均未执行。只重提一次 ask_user，cards 仅放一张 mode=plan 卡，正文写在 context（1–4000 字符），填写 spec，省略 node_key 和 node_keys。' + PLAN_EXAMPLE,
      });
      const correction = [assistantToolMessage(), ...calls.map(call => ({ role: 'tool', tool_call_id: call.id, content }))];
      rejectedPlans += 1;
      usedActionRounds += 1;
      if (hardLimit || rejectedPlans >= 2 || usedActionRounds >= 5 || round === maxRounds - 1) {
        if (!hardLimit) closingCorrection = correction;
        budgetReason = '执行计划未能提交，已停止重试，被拦截的整批工具均未执行。';
        stopReason = 'budget';
        break;
      }
      if (!await requestNext({ hasImages: false, failed: true, repairPlan: true }, correction)) break;
      continue;
    }
    if (deps.revisingPlan && !plan && !rejectedPlans) failBatch('修改意见后仅可重新提交执行计划，本批工具未执行。');
    // 决策工具在拆分停机与内联工具之前整批预检。纠偏只占用本轮剩余预算，不写入跨轮历史。
    const askIssue = !plan && invalidAskIssue(calls);
    const targets = calls.filter(call => call.function.name === 'trigger_skill_execution')
      .map(call => listedNodeIds(JSON.parse(call.function.arguments)));
    const problem = askIssue || (targets.some(ids => !ids.length)
      ? 'trigger_skill_execution 缺少有效目标，nodeIds 至少需要一个非空节点 ID'
      : targets.length ? deps.validateTriggerTargets?.(targets.flat(), calls) : undefined);
    if (problem) {
      usedActionRounds += 1;
      if (repairingDecision || repairingAskJson || hardLimit || usedActionRounds >= 5 || round === maxRounds - 1 || deps.canRequestTools?.() === false) {
        if (askIssue) failBatch('提问卡生成失败，请直接告诉我需要确认的内容，或重新发送本次需求。');
        failBatch(runFailure(repairingDecision
          ? '已重试 1 次，仍无法唯一确认 nodeIds 中的审批目标。'
          : '无法唯一确认 nodeIds 中的审批目标，本轮预算不足，未重试。'));
      }
      deps.onBatchChecked?.(calls, problem);
      const content = JSON.stringify({
        status: 'error', code: askIssue ? 'INVALID_ASK_CARDS' : 'INVALID_RUN_TARGETS',
        error: problem + (askIssue ? ASK_REPAIR_GUIDE
          : '。本批工具均未执行。只重提一次 trigger_skill_execution，格式 {"nodeIds":["已落板的真实节点ID"]}，仅修正原目标，禁止扩大范围或虚构 ID。'),
      });
      const correction = [assistantToolMessage(), ...calls.map(call => ({ role: 'tool', tool_call_id: call.id, content }))];
      repairingDecision = askIssue ? 'ask_user' : 'trigger_skill_execution';
      if (!await requestNext({ hasImages: false, failed: true, ...(askIssue ? { repairAsk: true } : { repairTrigger: true }) }, correction)) {
        throw new Error(askIssue ? '提问卡生成失败：本轮上下文预算不足，请重试。'
          : runFailure('本轮上下文预算不足，未重试。'));
      }
      continue;
    }
    if (calls.length) deps.onBatchChecked?.(calls);
    if (!calls.length) {
      const candidateText = deps.visibleText(first).trim();
      const review = deps.autoReferenceReview;
      const pending = review?.rows.filter(row => row.status === 'pending_ai').map(row => row.id) ?? [];
      // 有效 trigger 会在决策分支直接收口。改参成功本身不能证明本轮已经发卡。
      if (preparedNodes && !pending.length && finishReason !== 'length' && deps.guardUnexecutedClaims !== false
        && directsRunApproval(candidateText, deps.userMessage) && deps.canRepairRunApproval?.() !== false) {
        if (hardLimit || usedActionRounds >= 5 || round === maxRounds - 1 || deps.canRequestTools?.() === false) {
          failBatch(runFailure('本轮预算不足，未重试。'));
        }
        repairingDecision = 'trigger_skill_execution';
        if (!await requestNext({ hasImages: false, failed: true, repairTrigger: true }, [
          { role: 'assistant', content: candidateText },
          { role: 'user', content: '本轮节点已更新，但尚未发出审批卡。只调用一次 trigger_skill_execution，用 nodeIds 列出本次要求送审的全部真实节点 ID。整批送审时须包含未改动的镜头。不得扩大范围、重复改参或直接运行。' },
        ])) throw new Error(runFailure('本轮上下文预算不足，未重试。'));
        continue;
      }
      if (hardLimit) {
        // 已有完整正文时直接结束，不再启动纠偏重试或重复输出。
        if (!deps.visibleText(first).trim() || finishReason === 'length') {
          budgetReason = '本轮上下文即将耗尽。';
          stopReason = 'budget';
        }
        break;
      }
      if (deps.canRequestTools?.() === false) break;
      if (finishReason === 'length' && !truncatedRetried && round < maxRounds - 1) {
        truncatedRetried = true;
        const workflowActive = typeof deps.isProductionWorkflow === 'function'
          ? deps.isProductionWorkflow()
          : Boolean(deps.isProductionWorkflow);
        deps.messages.push({
          role: 'user',
          content: workflowActive
            ? '上一轮因输出超长被截断，工具调用没有发出。请精简说明文字，直接调用工具完成当前步骤（如先写账本再建节点），不要只输出解释。'
            : '上一轮因输出超长被截断，工具调用没有发出。请精简说明文字，直接调用所需工具完成当前操作，不要只输出解释。',
        });
        if (!await requestNext()) break;
        continue;
      }
      if (
        !pending.length && !review?.reviewOnly && deps.guardUnexecutedClaims !== false
        && round < maxRounds - 1
        && !mutatedThisTurn
        && !unexecutedClaimRetried
        && hasUnexecutedCanvasActionClaim(candidateText)
      ) {
        unexecutedClaimRetried = true;
        deps.messages.push(
          { role: 'assistant', content: candidateText },
          {
            role: 'user',
            content: '【系统纠偏】你刚才在回复中声称已创建/修改节点或请用户在确认卡里批准，但本轮并未实际调用任何建节点、改节点或提交运行审批工具（画布没有任何变更，也没有发出确认卡）。请立即调用实际工具（如 create_canvas_nodes / connect_workflow_edges / update_node_config / trigger_skill_execution）完成你承诺的操作；如果并不打算改动画布，请如实说明仅提供建议，严禁声称已完成操作或存在确认卡。',
          },
        );
        if (!await requestNext()) break;
        continue;
      }
      if (
        deps.guardUnfulfilledNarration !== false
        && unfulfilledNarrationNudgeCount < 1
        && usedActionRounds < 5
        && round < maxRounds - 1
        && (pending.length > 0 || (!review?.reviewOnly && isUnfulfilledActionNarration(candidateText)))
      ) {
        unfulfilledNarrationNudgeCount += 1;
        console.warn('[canvas-agent] react unfulfilled-narration nudge', {
          round: round + 1,
          usedActionRounds,
          pendingReferences: pending.length,
        });
        if (candidateText) deps.messages.push({ role: 'assistant', content: candidateText });
        deps.messages.push({
          role: 'user',
          content: review?.reviewOnly
            ? '只用 view_image 核验并逐张用 confirm_character_anchor 登记以下图片：' + pending.join('、') + '。报告问题和建议后暂停，等用户决定。'
            : pending.length
            ? '【系统纠偏】参考图仍待验收：' + pending.join('、') + '。立即调用工具，不要只口头宣布通过或预告下一步。'
              + '未看到实图先用 view_image，看到后逐节点调用 confirm_character_anchor 记录 ok 或 rework。需用户决定时用 ask_user。'
              + '仅在全部验收通过且已确认计划要求制作视频时，严格遵循计划的分段数量和每段时长，不得擅自均分或改时长。'
              + (review?.videoAction ? '已确认的视频步骤：' + review.videoAction + '。' : '')
              + '按计划用 create_canvas_nodes 创建缺少的视频节点，再用 trigger_skill_execution 提交运行审批，不直接运行。'
            : '【系统纠偏】你刚才预告了下一步动作，但没有发出工具调用。请立即调用对应工具完成该动作，不要重复已说过的内容；如果实际是在等用户确认，请直接给出明确问题或选项。',
        });
        if (!await requestNext()) break;
        continue;
      }
      break;
    }

    const stopCalls = calls.filter((call) => isLiveStopTool(call.function.name));
    const inlineCalls = calls.filter((call) => !isLiveStopTool(call.function.name));
    if (!inlineCalls.length) {
      stopReason = stopCalls.some((call) => call.function.name === 'ask_user') ? 'ask' : 'run';
      break;
    }

    const allReadOnly = inlineCalls.every((call) => {
      const kind = classifyReactTool(call.function.name);
      return kind === 'continue' && (
        call.function.name === 'load_skill'
        || call.function.name === 'read_skill_file'
        || call.function.name === 'read_task_artifact'
        || call.function.name === 'get_node_details'
        || call.function.name === 'view_image'
        || call.function.name === 'view_video'
        || call.function.name === 'frame_grid'
        || call.function.name === 'search_canvas_nodes'
        || call.function.name === 'search_asset'
        || call.function.name === 'recall_memory'
        || call.function.name === 'grounded_search'
        || call.function.name === 'confirm_character_anchor'
        || call.function.name === 'complete_task_step'
        || call.function.name === 'set_next_action'
        || call.function.name === 'start_production_task'
      );
    });
    if (usedActionRounds >= 5) {
      stopReason = 'budget';
      break;
    }

    const assistantMessage = assistantToolMessage();
    const results: Array<Record<string, unknown>> = [];
    const images: VisionInput[] = [];
    const runSingleTool = async (call: LiveToolCall): Promise<LiveToolOutcome> => {
      if (deps.signal.aborted) {
        return { content: JSON.stringify({ status: 'error', error: 'aborted' }) };
      }
      deps.onToolStart?.(call);
      try {
        return await deps.executeTool(call, { round });
      } catch (error) {
        return { content: JSON.stringify({ status: 'error', error: sanitizeErrorForModel(error) }) };
      }
    };
    let tripped = false;
    let failed = false;
    const recordOutcome = (call: LiveToolCall, outcome: LiveToolOutcome) => {
      outcomeByCall.set(call, outcome);
      if (outcome.images) images.push(...outcome.images);
      const name = call.function.name;
      const failure = liveToolFailure(outcome.content);
      if (failure === null) {
        failures.delete(name);
        if (CANVAS_MUTATION_TOOL_NAMES.has(name)) mutatedThisTurn = true;
        if (name === 'update_node_config' || name === 'update_node_params' || name === 'create_canvas_nodes') preparedNodes = true;
      } else {
        failed = true;
        const category = failureCategory(failure);
        const prev = failures.get(name);
        const count = prev?.category === category ? prev.count + 1 : 1;
        failures.set(name, { category, count });
        if (count >= 3) tripped = true;
      }
      deps.onToolLog?.(call, outcome);
    };
    const outcomeByCall = new Map<LiveToolCall, LiveToolOutcome>();
    for (const segment of partitionInlineToolCalls(inlineCalls)) {
      if (segment.concurrent && segment.calls.length > 1) {
        const outcomes = await runWithConcurrency(segment.calls, readConcurrency, (call) => runSingleTool(call));
        for (let i = 0; i < segment.calls.length; i += 1) {
          recordOutcome(segment.calls[i], outcomes[i]);
        }
      } else {
        for (const call of segment.calls) {
          const outcome = await runSingleTool(call);
          recordOutcome(call, outcome);
        }
      }
    }
    for (const call of calls) {
      if (isLiveStopTool(call.function.name)) {
        results.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ status: 'pending_user_approval', tool: call.function.name }),
        });
      } else {
        const outcome = outcomeByCall.get(call)!;
        results.push({
          role: 'tool',
          tool_call_id: call.id,
          content: outcome.content,
        });
      }
    }
    deps.messages.push(assistantMessage, ...results);
    executedToolThisTurn = true;
    if (!allReadOnly) usedActionRounds += 1;
    // 按原调用顺序回填整批后收口，不再追加临时视觉输入。
    const unsent = images.length ? '本批图片未送达，不得声称已核验：' + images.map(i => i.label).join('、') + '。' : '';
    if (tripped || hardLimit) {
      budgetReason = tripped ? '同一工具连续三次出现同类错误，已停止重试。' : '本轮上下文即将耗尽。';
      budgetReason += unsent;
      stopReason = 'budget';
      break;
    }
    if (stopCalls.length) {
      stopReason = stopCalls.some((call) => call.function.name === 'ask_user') ? 'ask' : 'run';
      break;
    }
    // 最后一次工具回填后只收口，不再请求下一批无法执行的调用。
    if (round === maxRounds - 1) {
      budgetReason += unsent;
      stopReason = 'budget';
      break;
    }
    if (images.length) await deps.afterToolRound?.(deps.messages, images);
    if (!await requestNext({ hasImages: images.length > 0, failed })) break;
  }

  deps.stripTransientVision?.();
  const finalText = deps.visibleText(first).trim();
  if (stopReason === 'budget' || (executedToolThisTurn && !finalText && stopReason === 'none' && !isReactBreakTool(deps.parseToolCalls(first)[0]?.function.name || ''))) {
    const hasAsk = deps.parseToolCalls(first).some(call => call.function.name === 'ask_user');
    const count = hasAsk ? 0 : deps.pendingRunCount?.() || 0;
    const resolvedClosingPrompt = typeof deps.closingPrompt === 'function'
      ? deps.closingPrompt(count > 0)
      : deps.closingPrompt;
    const notice = count > 0
      ? `\n系统将在本轮结束后自动为这 ${count} 个新建节点弹出运行审批卡，请引导用户在下方审批卡确认，不要声称审批卡未发出，也不要声称已批准或已运行。` : '';
    const prompt = stopReason === 'budget'
      ? budgetReason + '仅依据实际工具结果汇报已完成的进度、未完成事项和下一步，不再发起工具调用。'
      : resolvedClosingPrompt;
    const closing = await deps.callTurnModel(
      [...deps.messages, ...closingCorrection, { role: 'user', content: prompt + notice }],
      false,
      deps.signal,
      false,
    ).catch(error => {
      if (!(error instanceof PreflightLimit)) throw error;
      // 连收口请求也无法安全发送时，不重试、不改写历史或伪造执行结果。
      return { choices: [{ message: { role: 'assistant', content:
        '本轮已达到请求预算，已停止继续调用工具。请核对画布和账本后分批继续，未送达的图片未核验。' } }] };
    });
    deps.captureThinking(closing);
    closingText = deps.visibleText(closing).trim();
    first = closing;
  }
  return {
    first,
    messages: deps.messages,
    usedActionRounds,
    executedToolThisTurn,
    closingText,
    stopReason,
  };
}
