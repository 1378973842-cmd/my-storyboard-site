import type { AskAnswer, AskCard, TaskPhase } from './core/askCard';

export type JsonSchema = {
  type: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  enum?: string[];
  additionalProperties?: boolean | JsonSchema;
};

export const AGENT_CREATABLE_NODE_TYPES = [
  'generator',
  'video',
  'prompt',
  'image',
  'loop',
  'group',
  'llm',
  'replicaAgent',
  'imageRepairAgent',
  'batchPosterAgent',
  'nineGridAgent',
  'slotsLoopVideoAgent',
  'mxShellPromptAgent',
  'mxShellPolishAgent',
  'deepWhiteShotAgent',
  'screenwritingAgent',
  'viewpointAgent',
  'pixarAdScriptAgent',
  'textOutput',
  'videoReverse',
  'msgen',
  'rh',
  'output',
  'imageBatch',
] as const;

export type AIToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
};

export type CanvasAgentSourceSummary = {
  id: string;
  type: string;
  label: string;
  preview?: string;
  refs?: string[];
  prompt?: string;
};

export type CanvasNodeSnapshot = Record<string, unknown> & {
  id: string;
  type: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  locked?: boolean;
  agentSources?: CanvasAgentSourceSummary[];
};

export type CanvasEdgeSnapshot = {
  id: string;
  from: string;
  to: string;
};

export type CanvasSnapshot = {
  canvasId: string;
  nodes: CanvasNodeSnapshot[];
  connections: CanvasEdgeSnapshot[];
  selectedNodeIds: string[];
  viewport: { x: number; y: number; scale: number };
  viewportCenter: { x: number; y: number };
  settings: Record<string, unknown>;
  availableModels?: {
    fromConfig: boolean;
    image: Array<{ id: string; models: string[] }>;
    chat: Array<{ id: string; models: string[] }>;
    video: string[];
    videoCapabilities?: Record<string, {
      duration: [number, number];
      smart?: '-1' | 'auto';
      resolutions: string[];
      imageRefs: number;
      videoRefs: number;
      audioRefs: number;
      firstLastFrames: boolean;
      returnLastFrame: boolean;
      previewUpgrade: boolean;
      upgradeTargets?: string[];
      mentionSyntax?: 'seedance' | 'happywan';
      inputVideoBilledPerSecond?: boolean;
    }>;
  };
  availableAssets?: Array<{ id: string; name: string; url: string; category: string; uploadedAt?: number }>;
};

export type ModelClampNote = {
  from: string;
  to: string;
  reason: string;
};

export type CreateNodeAction = {
  type: 'create_node';
  tempId?: string;
  nodeType: string;
  initialParams?: Record<string, unknown>;
  position?: { x: number; y: number };
  modelClamp?: ModelClampNote;
};

export type ConnectNodesAction = {
  type: 'connect_nodes';
  sourceNodeId: string;
  targetNodeId: string;
};

export type UpdateNodeParamsAction = {
  type: 'update_node_params';
  nodeId: string;
  patch: Record<string, unknown>;
  modelClamp?: ModelClampNote;
};

export type ExecuteNodeSkillAction = {
  type: 'execute_node_skill';
  nodeId: string;
};

export type CanvasAction =
  | CreateNodeAction
  | ConnectNodesAction
  | UpdateNodeParamsAction
  | ExecuteNodeSkillAction;

export type ProposalStatus =
  | 'pending'
  | 'applying'
  | 'applied'
  | 'discarded'
  | 'failed'
  | 'partial'
  | 'exec_failed'
  | 'expired';

export type ActionProposal = {
  id: string;
  title: string;
  summary: string;
  actions: CanvasAction[];
  status: ProposalStatus;
  requiresApproval: true;
  generative: boolean;
  createdAt: number;
  error?: string;
  feedbackDeliveredAt?: number;
  partialSkipped?: number | null;
  /** 落板时被点名闸门拿掉的 connect_nodes 条数。状态仍是 applied。 */
  droppedConnects?: number | null;
  reason?: string;
  inLibrary?: boolean;
  progress?: { done: number; total: number };
  /** 产生这份提案的用户消息。只有聊天提案有。批准时用它认 @ 点名。 */
  userMessage?: string;
  /** 这一步落板新建的节点。标签和下一轮「已生效」都读它。 */
  effectedNodes?: Array<{ id: string; nodeType: string; label?: string }>;
  changelog?: string;
  messageId?: string;
  idMap?: Record<string, string>;
  /** 产生这份提案的作业。刷新后靠它继续/回写，不用再猜。 */
  jobId?: string;
};

export type CanvasContextPayload = {
  activeSelectedNodes: Array<Record<string, unknown>>;
  upstreamLineage: Array<Record<string, unknown>>;
  canvasSummary: Record<string, unknown>;
  connections: Array<[string, string]>;
  availableModels?: CanvasSnapshot['availableModels'];
  availableAssets?: CanvasSnapshot['availableAssets'];
  availableAssetsOmission?: string;
};

export type AgentChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  askAnswer?: AskAnswer;
  askAnswers?: AskAnswer[];
  asks?: AskCard[];
  /** 模型的思考过程（取不到就没有）。 */
  thinking?: string;
  skillLabel?: string;
  toolLogs?: AgentToolLog[];
  traceBlocks?: AgentTraceBlock[];
};

export type AgentTraceBlock =
  | { type: 'text'; text: string }
  | { type: 'tools'; round: number; toolLogs: AgentToolLog[] };

export type AgentToolMedia = {
  kind: 'image' | 'crop' | 'video_frame' | 'contact_sheet';
  nodeId?: string;
  url: string;
  label?: string;
  timestampSec?: number;
  crop?: [number, number, number, number];
};

export type AgentToolLog = {
  id: string;
  name: string;
  label: string;
  media?: AgentToolMedia[];
  nodes?: Array<{ id: string; title: string; type: string }>;
  state: 'running' | 'queued' | 'done' | 'failed' | 'dismissed';
};

export type AgentConversation = {
  id: string;
  canvas_id: string;
  title: string;
  created_at: number;
  updated_at: number;
};

export type AgentStoredMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  metadata: {
    completedProgress?: TaskProgress;
    cancelledProgress?: TaskProgress;
    answeredMessageId?: string;
    deliveredMediaIds?: string[];
    createdMediaIds?: string[];
    proposal?: ActionProposal;
    toolLogs?: AgentToolLog[];
    traceBlocks?: AgentTraceBlock[];
    error?: string;
    elapsedMs?: number;
    thinking?: string;
    contextUsage?: { usedTokens: number; contextLimit: number; cacheReadTokens: number; remainingPercent: number };
    asks?: AskCard[];
    askBinding?: { jobId: string; turnId: string };
    askAnswer?: AskAnswer;
    askAnswers?: AskAnswer[];
    playbookId?: string;
    skillLabel?: string;
  };
  created_at: number;
};

import type { PromptIndex } from './core/promptIndex';

export type AnchorHistoryEntry = {
  role: string;
  from: string;
  to: string;
  at: number;
};

export type { PromptIndex, PromptSection } from './core/promptIndex';

export type TaskProgressStep = { id: string; phase?: TaskPhase; label: string; action: string; done: boolean };
export type TaskProgress = {
  taskId: string;
  versionKey?: string;
  title: string;
  updatedAt: number;
  status: 'running' | 'pending' | 'completed' | 'cancelled';
  steps: TaskProgressStep[];
};

export type CanvasAgentStreamEvent =
  | { type: 'meta'; model: string; conversationId?: string; jobId?: string; turnId?: string; citedNodes?: string[]; effectedNodes?: Array<{ id: string; nodeType: string; label?: string }>; hasActiveWorkflow?: boolean; taskProgress?: TaskProgress }
  | { type: 'anchors'; history: AnchorHistoryEntry[] }
  | { type: 'promptIndex'; index: PromptIndex }
  | { type: 'delta'; text: string; round?: number }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; log: AgentToolLog; round?: number }
  | { type: 'proposal'; proposal: ActionProposal }
  | { type: 'done'; content?: string; taskProgress?: TaskProgress }
  | { type: 'error'; error: string }
  | { type: 'ask'; asks: AskCard[]; taskProgress?: TaskProgress }
  | { type: 'canvas_mutated'; nodes: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>>; updated_at?: number }
  | { type: 'artifacts_updated'; conversationId: string; taskProgress?: TaskProgress }
  | { type: 'context_usage'; usedTokens: number; contextLimit: number; cacheReadTokens: number; remainingPercent: number };
