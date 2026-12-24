import type { CanvasAction } from '../types';
import { videoDependencyIds } from './executionOrder';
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
  if (/分段|拆段|多段|[2-9两二三四五六七八九十]\s*段|独立分镜|分镜并行|多个视频|拆成|拼接|多版本|多平台/.test(message)) {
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

type NodeRecord = Record<string, unknown>;

export function currentMediaReady(node: NodeRecord | undefined): boolean {
  if (!node || node.running || node.disabled || node.agentDeprecated || node.deprecated || node.supersededBy || node.agentStale
    || node.runError || (node.agentLastError as { message?: string })?.message
    || /^(pending|queued|submitted|processing|running|failed|error|cancelled|canceled|expired|not_run)$/i.test(String(node.runStatus))) return false;
  const output = (value: unknown) => typeof value === 'string' && !!value.trim() && !value.trim().startsWith('blob:');
  const video = (node.type || node.nodeType) === 'video';
  const keys = video ? ['url', 'videoUrl', 'resultUrl', 'mediaUrl', 'src']
    : ['url', 'imageUrl', 'audioUrl', 'resultUrl', 'mediaUrl', 'src'];
  return keys.some(key => output(node[key]))
    || (Array.isArray(node.generatedOutputs) && node.generatedOutputs.some(item =>
      output(item) || output(item?.url) || output(video ? item?.video_url : item?.image_url)));
}

/**
 * LibTV 实态防重锁：进行中的任务、已成功产出的节点、正在执行且盯住该节点的作业。
 * 历史提案状态不参与判断；旧卡由新卡出现时统一作废。
 */
export function shouldBlockDuplicateRun(input: {
  runStatus?: string;
  hasOutputUrl?: boolean;
  isExecutingJob?: boolean;
  configChanged?: boolean;
}): boolean {
  if (input.isExecutingJob) return true;
  const runStatus = String(input.runStatus || '').toLowerCase();
  if (['pending', 'running', 'queued'].includes(runStatus)) return true;
  return Boolean(input.hasOutputUrl) && runStatus === 'done' && !input.configChanged;
}

/** 只提已就绪的一波。即使上游仍挂旧产物，只要同批将重跑也必须隔离。 */
export function partitionVideoWave(
  ids: readonly string[], nodes: readonly NodeRecord[], edges: readonly NodeRecord[],
  changed: (node: NodeRecord) => boolean = () => false,
) {
  const byId = new Map(nodes.map(node => [String(node.id), node]));
  const requested = new Set(ids);
  const ready: string[] = [];
  const deferred: { id: string; upstream: string[] }[] = [];
  for (const id of requested) {
    const node = byId.get(id);
    if (!node) continue;
    if ((node.type || node.nodeType) !== 'video') { ready.push(id); continue; }
    if (node.model === 'ffmpeg' || node.agentDeprecated || node.deprecated || node.supersededBy || node.disabled || node.running
      || /^(running|pending|queued|submitted|processing)$/i.test(String(node.runStatus))) continue;
    const params = { ...(node.initialParams as NodeRecord), ...node };
    const upstream = videoDependencyIds(node, edges).filter(source => {
      const input = byId.get(source);
      if (!input) return true;
      // 首尾帧槽要求真实图片节点。视频 URL、returnLastFrame 请求标志均不能代替抽出的帧图。
      if ([params.startFrameImageNodeId, params.endFrameImageNodeId].includes(source)
        && !['image', 'generator'].includes(String(input.type || input.nodeType))) return true;
      if (['text', 'prompt', 'group', 'llm'].includes(String(input.type || input.nodeType))) return false;
      return requested.has(source) || !currentMediaReady(input) || changed(input);
    });
    if (upstream.length) deferred.push({ id, upstream });
    else ready.push(id);
  }
  return { ready, deferred };
}

export function shouldAutoApproveVideoRun(
  videoNodeId: string,
  nodes: ReadonlyArray<Record<string, unknown>>,
  edges: ReadonlyArray<Record<string, unknown>>,
): boolean {
  return partitionVideoWave([videoNodeId], nodes, edges).ready.includes(videoNodeId);
}
