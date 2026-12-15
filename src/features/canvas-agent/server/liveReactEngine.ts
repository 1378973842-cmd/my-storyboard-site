import {
  classifyReactTool,
  isReactBreakTool,
  REACT_BREAK_TOOL_NAMES,
  REACT_CONTINUABLE_TOOL_NAMES,
} from '../core/reactLoopTools.js';
import { isConcurrencySafeLiveTool } from './liveToolExecutor.js';
import { sanitizeErrorForModel } from './mediaInspector.js';

export type LiveToolCall = {
  id: string;
  type?: string;
  function: { name: string; arguments: string };
};

export type LiveToolOutcome = {
  content: string;
  visionAdded?: boolean;
  visionStartIndex?: number;
  highDetail?: boolean;
};

export type LiveReactDeps = {
  first: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  callTurnModel: (
    messages: Array<Record<string, unknown>>,
    useTools: boolean,
    signal: AbortSignal,
    includeThinking?: boolean,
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
    context: { visionStartIndex: number; highDetail: boolean },
  ) => Promise<void>;
  closingPrompt: string | (() => string);
  isProductionWorkflow?: boolean | (() => boolean);
  guardUnexecutedClaims?: boolean;
  signal: AbortSignal;
  onToolLog?: (call: LiveToolCall, outcome: LiveToolOutcome) => void;
  maxToolRounds?: number;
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
  let mutatedOrApprovedThisTurn = false;
  let closingText = '';
  let stopReason: LiveReactResult['stopReason'] = 'none';
  let truncatedRetried = false;
  let unexecutedClaimRetried = false;
  const maxRounds = Math.max(12, Math.min(20, deps.maxToolRounds ?? 12));
  const readConcurrency = Math.max(1, Math.min(8, Math.floor(deps.maxReadConcurrency ?? DEFAULT_READ_TOOL_CONCURRENCY)));

  deps.captureThinking(first);

  for (let round = 0; round < maxRounds; round += 1) {
    deps.stripTransientVision?.();
    const calls = deps.parseToolCalls(first);
    if (!calls.length) {
      const finishReason = String((first as {
        choices?: Array<{ finish_reason?: unknown }>;
      }).choices?.[0]?.finish_reason || '');
      if (finishReason === 'length' && !truncatedRetried) {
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
        first = await deps.callTurnModel(deps.messages, true, deps.signal);
        deps.captureThinking(first);
        continue;
      }
      const candidateText = deps.visibleText(first).trim();
      if (
        deps.guardUnexecutedClaims !== false
        && !mutatedOrApprovedThisTurn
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
        first = await deps.callTurnModel(deps.messages, true, deps.signal);
        deps.captureThinking(first);
        continue;
      }
      break;
    }

    const stopCalls = calls.filter((call) => isLiveStopTool(call.function.name));
    const inlineCalls = calls.filter((call) => !isLiveStopTool(call.function.name));
    if (!inlineCalls.length) {
      stopReason = stopCalls.some((call) => call.function.name === 'ask_user') ? 'ask' : 'run';
      if (stopReason === 'run') mutatedOrApprovedThisTurn = true;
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

    const assistantToolMessage: Record<string, unknown> = {
      role: 'assistant',
      content: deps.visibleText(first),
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.function.name, arguments: call.function.arguments },
      })),
    };
    const results: Array<Record<string, unknown>> = [];
    let visionAdded = false;
    let visionStartIndex = Number.MAX_SAFE_INTEGER;
    let highDetail = false;
    const runSingleTool = async (call: LiveToolCall): Promise<LiveToolOutcome> => {
      if (deps.signal.aborted) {
        return { content: JSON.stringify({ status: 'error', error: 'aborted' }) };
      }
      try {
        return await deps.executeTool(call, { round });
      } catch (error) {
        return { content: JSON.stringify({ status: 'error', error: sanitizeErrorForModel(error) }) };
      }
    };
    const recordOutcome = (call: LiveToolCall, outcome: LiveToolOutcome) => {
      outcomeByCall.set(call, outcome);
      visionAdded = visionAdded || Boolean(outcome.visionAdded);
      if (outcome.visionStartIndex != null) visionStartIndex = Math.min(visionStartIndex, outcome.visionStartIndex);
      highDetail = highDetail || Boolean(outcome.highDetail);
      if (
        CANVAS_MUTATION_TOOL_NAMES.has(call.function.name)
        && !outcome.content.includes('"status":"error"')
        && !outcome.content.includes('"ok":false')
      ) {
        mutatedOrApprovedThisTurn = true;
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
    deps.messages.push(assistantToolMessage, ...results);
    executedToolThisTurn = true;
    if (!allReadOnly) usedActionRounds += 1;
    if (stopCalls.length) {
      stopReason = stopCalls.some((call) => call.function.name === 'ask_user') ? 'ask' : 'run';
      if (stopReason === 'run') mutatedOrApprovedThisTurn = true;
      break;
    }
    if (visionAdded) {
      // 视觉消息由 route 的 executeTool 注入；下一轮开头或收口前摘除。
      await deps.afterToolRound?.(deps.messages, {
        visionStartIndex: Number.isFinite(visionStartIndex) ? visionStartIndex : 0,
        highDetail,
      });
    }
    first = await deps.callTurnModel(deps.messages, true, deps.signal);
    deps.captureThinking(first);
  }

  deps.stripTransientVision?.();
  const finalText = deps.visibleText(first).trim();
  if (executedToolThisTurn && !finalText && stopReason === 'none' && !isReactBreakTool(deps.parseToolCalls(first)[0]?.function.name || '')) {
    const resolvedClosingPrompt = typeof deps.closingPrompt === 'function'
      ? deps.closingPrompt()
      : deps.closingPrompt;
    const closing = await deps.callTurnModel(
      [...deps.messages, { role: 'user', content: resolvedClosingPrompt }],
      false,
      deps.signal,
      false,
    );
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
