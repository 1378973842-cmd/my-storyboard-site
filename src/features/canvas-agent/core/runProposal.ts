import type { CanvasAction } from '../types';
import { COMBAT_PLAYBOOK_ID } from './combatStage';

const GENERATIVE_NODE_TYPES = new Set(['image', 'video', 'generator']);

/**
 * 成片只该有一个视频节点：一次生成包含完整分镜，不是多段视频拼接。
 * 视频模型时长不够时应换模型，而不是拆成多条。用户明确要分段/多版本时才放行。
 */
export function collapseMultiVideoProposal(
  actions: CanvasAction[],
  message: string,
  allowMulti = false,
): { actions: CanvasAction[]; dropped: number } {
  if (allowMulti) return { actions, dropped: 0 };
  const videos = actions.filter((action) => (
    action.type === 'create_node' && action.nodeType === 'video'
  ));
  if (videos.length <= 1) return { actions, dropped: 0 };
  if (/分段|多个视频|拆成|拼接|多版本|多平台/.test(message)) {
    return { actions, dropped: 0 };
  }
  const droppedIds = new Set(videos.map((action) => (
    action.type === 'create_node' ? String(action.tempId || '') : ''
  )).filter(Boolean));
  const kept = actions.filter((action) => (
    !(action.type === 'create_node' && action.nodeType === 'video')
    && !(action.type === 'execute_node_skill' && droppedIds.has(String(action.nodeId || '')))
  ));
  return { actions: kept, dropped: videos.length };
}

export function appendRunProposalForNewGenerativeNodes(
  playbookId: string,
  actions: CanvasAction[],
): CanvasAction[] {
  if (playbookId !== COMBAT_PLAYBOOK_ID) return actions;
  if (actions.some((action) => action.type === 'execute_node_skill')) return actions;
  const tempIds = actions
    .flatMap((action) => (
      action.type === 'create_node'
      && action.tempId
      && GENERATIVE_NODE_TYPES.has(action.nodeType)
        ? [action.tempId]
        : []
    ));
  if (!tempIds.length) return actions;
  return [
    ...actions,
    ...tempIds.map((tempId) => ({ type: 'execute_node_skill' as const, nodeId: tempId })),
  ];
}

function hasMediaOutput(node: Record<string, unknown> | undefined): boolean {
  if (!node) return false;
  return ['url', 'imageUrl', 'videoUrl', 'audioUrl', 'resultUrl', 'mediaUrl']
    .some((key) => typeof node[key] === 'string' && String(node[key]).trim())
    || (Array.isArray(node.generatedOutputs) && node.generatedOutputs.length > 0);
}

/**
 * 防重锁只看「仍然有效」的运行：待审批提案、进行中的任务、已成功产出的节点。
 * discarded / rejected / expired / failed 的历史提案本身不构成拦截。
 */
export function shouldBlockDuplicateRun(input: {
  proposalStatus?: string;
  runStatus?: string;
  hasOutputUrl?: boolean;
}): boolean {
  const proposalStatus = String(input.proposalStatus || '').toLowerCase();
  if (proposalStatus === 'pending') return true;
  const runStatus = String(input.runStatus || '').toLowerCase();
  if (['pending', 'running', 'queued'].includes(runStatus)) return true;
  return Boolean(input.hasOutputUrl) && runStatus === 'done';
}

function promptNodeIds(node: Record<string, unknown> | undefined): string[] {
  if (!node) return [];
  const initial = node.initialParams && typeof node.initialParams === 'object' ? node.initialParams as Record<string, unknown> : {};
  const prompt = String(node.prompt || initial.prompt || '');
  return [...prompt.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)]
    .map((match) => String(match[1] || '').trim())
    .filter(Boolean);
}

/**
 * 视频自动补运行审批的安全阀：视频 prompt 的 {{nodeId}} 引用和画布入边都算依赖。
 * 依赖节点还没有媒体 URL 时，不能和尚未生成的锚点混进同一张审批卡。
 */
export function shouldAutoApproveVideoRun(
  videoNodeId: string,
  nodes: ReadonlyArray<Record<string, unknown>>,
  edges: ReadonlyArray<Record<string, unknown>>,
): boolean {
  const video = nodes.find((node) => String(node.id || '') === videoNodeId);
  if (!video || String(video.type || video.nodeType || '') !== 'video') return true;
  const incoming = edges
    .filter((edge) => String(edge.to || edge.targetNodeId || '') === videoNodeId)
    .map((edge) => String(edge.from || edge.sourceNodeId || '').trim())
    .filter(Boolean);
  const dependencies = new Set([...promptNodeIds(video), ...incoming]);
  for (const dependencyId of dependencies) {
    if (dependencyId === videoNodeId) continue;
    const dependency = nodes.find((node) => String(node.id || '') === dependencyId);
    if (!dependency) return false;
    const type = String(dependency.type || dependency.nodeType || '');
    if (['text', 'prompt', 'group', 'llm'].includes(type)) continue;
    if (!hasMediaOutput(dependency)) return false;
  }
  return true;
}
