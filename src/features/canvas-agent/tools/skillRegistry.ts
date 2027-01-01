import type { AIToolDefinition, CanvasAction, JsonSchema } from '../types';
import { AGENT_CREATABLE_NODE_TYPES } from '../types';

import { STEP_GUIDE, TASK_PHASES } from '../core/askCard';

export type CanvasSkillDefinition = {
  id: string;
  name: string;
  description: string;
  nodeTypes: string[];
  inputSchema: JsonSchema;
  endpoint?: string;
};

const objectSchema = (
  properties: Record<string, JsonSchema>,
  required: string[] = [],
): JsonSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const taskStepsSchema: JsonSchema = {
  type: 'array', minItems: 1, maxItems: 6,
  description: '仅在交付物明确时提供，只列实际产物，不列方案确认，不填完成状态。' + STEP_GUIDE,
  items: objectSchema({
    id: { type: 'string', description: '稳定短 ID，英文字母开头，只用字母、数字、下划线或短横线，最多 40 字符。' },
    phase: { type: 'string', enum: [...TASK_PHASES] },
    count: { type: 'integer', description: '本步预计新建图片或视频的数量，至少 1。文档和合成阶段省略。' },
    label: { type: 'string', description: '1–4 字中文小标题' },
    action: { type: 'string', description: '最多 48 字，点名具体资产名称与数量或剧情节拍及交付物。如生成女孩、小橘猫、黄伞、便利店门口与温馨室内五张参考图，避免“两处场景”“全部图片”等泛称。' },
  }, ['id', 'phase', 'label', 'action']),
};

export const canvasSkillRegistry: CanvasSkillDefinition[] = [
  {
    id: 'mx-shell-prompt',
    name: 'Mx Shell Prompt Director',
    description: '把故事意图转换为一镜到底或多机位视频提示词，并保持运镜节拍。',
    nodeTypes: ['mxShellPromptAgent', 'mxShellPolishAgent'],
    endpoint: '/api/canvas/mx-shell-prompt',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'deepwhite-shot',
    name: 'DeepWhite Shot Designer',
    description: '生成电影化镜头设计、构图、运镜和静帧提示词。',
    nodeTypes: ['deepWhiteShotAgent'],
    endpoint: '/api/canvas/deepwhite-shot',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'screenwriting',
    name: 'Screenwriting Agent',
    description: '把创意发展为结构化剧本，供后续分镜节点使用。',
    nodeTypes: ['screenwritingAgent'],
    endpoint: '/api/canvas/screenwriting',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'story-animation',
    name: 'Story Animation Director',
    description: '生成故事动画脚本、资产约束、镜头表和声音配置。',
    nodeTypes: ['pixarAdScriptAgent'],
    endpoint: '/api/canvas/story-anim-script',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'nine-grid',
    name: 'Nine Grid Storyboard',
    description: '把剧本拆成九宫格静帧提示词并生成一致的分镜大图。',
    nodeTypes: ['nineGridAgent'],
    endpoint: '/api/generate-9grid',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'viewpoint',
    name: 'Viewpoint Agent',
    description: '分析空间关系并生成可执行的新机位英文提示词。',
    nodeTypes: ['viewpointAgent'],
    endpoint: '/api/canvas/viewpoint-agent',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'slots-loop-video',
    name: 'Slots Loop Video Agent',
    description: '设计首尾衔接的循环视频提示词。',
    nodeTypes: ['slotsLoopVideoAgent'],
    endpoint: '/api/canvas/slots-loop-video-prompt',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'batch-poster',
    name: 'Batch Poster Agent',
    description: '批量构思海报主题并生成统一视觉系列。',
    nodeTypes: ['batchPosterAgent'],
    endpoint: '/api/canvas/batch-poster-brainstorm',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'replica',
    name: 'Replica Agent',
    description: '参考输入媒体复刻视觉构图与风格。',
    nodeTypes: ['replicaAgent'],
    endpoint: '/api/canvas/replica-agent-run',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
  {
    id: 'image-repair',
    name: 'Image Repair Agent',
    description: '按要求修复输入图像。',
    nodeTypes: ['imageRepairAgent'],
    endpoint: '/api/canvas/image-repair-agent-run',
    inputSchema: objectSchema({ nodeId: { type: 'string' } }, ['nodeId']),
  },
];

export function convertSkillToAITool(skill: CanvasSkillDefinition): AIToolDefinition {
  return {
    type: 'function',
    function: {
      name: `run_${skill.id.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')}`,
      description: skill.description,
      parameters: skill.inputSchema,
    },
  };
}

const nodeRef = {
  type: 'string',
  description: 'Existing node ID or a tempId created in the same proposal.',
} satisfies JsonSchema;

// 工具描述里的键名从这两份集合拼出来。改描述字符串不会改允许名单。
const LISTED_PARAM_KEYS = [
  'prompt', 'text', 'story',
  'apiProvider', 'model', 'ratio', 'resolution', 'customRatio', 'customSize', 'quality', 'count',
  'mjChaos', 'mjQuality', 'mjStylize', 'mjRaw', 'mjHd', 'mjIw', 'mjSw', 'mjSv', 'mjWeird',
  'nb3Mode', 'nb3ThinkingLevel', 'nb3Background', 'nb3OutputFormat', 'nb3SystemPrompt', 'nb3WebSearch', 'nb3ImageSearch',
  'duration', 'aspectRatio', 'enhancePrompt', 'enableUpsample', 'watermark', 'cameraFixed',
  'generateAudio', 'realPersonMode', 'useFrameRoles', 'fidelity',
  'returnLastFrame', 'referenceTaskType', 'omniReferenceTaskType', 'draft', 'outputFormat',
  'bitrateMode', 'dynamicRange', 'conversionSlots', 'seed',
  'llmProvider', 'systemPrompt', 'chatInput',
  // 专精工作流高频参数：create/update 共用，保持 create - update === ['replacesNodeId']
  'style_prompt', 'textModel', 'imageModel',
  'batch_count', 'selectedPreset', 'selectedThemeId', 'custom_theme', 'base_prompt',
  'pipelineMode', 'selectedAspectRatio',
  'autoCrop', 'cropPadding', 'cropGap', 'refNames',
  'creative_idea',
  'mode', 'cameraIntensity', 'atmosphere',
  'scene', 'scene_name', 'director_hint',
] as const;

// story：九宫格 Phase A 读这个字段。不在名单里时，提案写它会整批被拒。
// replacesNodeId：只在 create_node 的 initialParams 上读（operatingModel.ts applyRebuildGuards）。
// url：上下文要求 image 节点把地址放进 initialParams.url。
// name、title：ProposalPreviewCard 用它们当卡片标题。
// reason：模型对自己选择的说明。创建和更新都收，否则解释会把整批打回。
// 只在提案卡片上展示，不参与 @ 闸门，也不写入节点。
export const CREATE_PARAM_KEYS = [...LISTED_PARAM_KEYS, 'replacesNodeId', 'url', 'name', 'title', 'reason'] as const;

// 更新同样收 url、name、title、reason。不收 replacesNodeId：替换只认创建时的 initialParams。
export const UPDATE_PARAM_KEYS = [...LISTED_PARAM_KEYS, 'url', 'name', 'title', 'reason'] as const;

const CREATE_PARAM_KEY_SET = new Set<string>(CREATE_PARAM_KEYS);
const UPDATE_PARAM_KEY_SET = new Set<string>(UPDATE_PARAM_KEYS);

export const IMMUTABLE_NODE_MEDIA_FIELDS = Object.freeze([
  'url',
  'imageUrl',
  'videoUrl',
  'mediaUrl',
  'resultUrl',
  'generatedOutputs',
  'history',
  'previewRoundUrls',
  'referenceNodeIds',
  'startFrameImageNodeId',
  'endFrameImageNodeId',
] as const);

const CREATE_NODES_LEAD = 'Propose one or more workflow nodes. Use stable tempId values. Reference edges from {{nodeId}} tokens in prompt and referenceImageNodeIds / referenceNodeIds are automatically created and confirmed in autoConnectedEdges, so do not make an extra connect_workflow_edges call for those reference links. Video nodes sourced from dialogue must carry strict fidelity metadata; never invent measured speech duration. Node type selection: use "generator" for text-to-image, "video" for text-to-video, "prompt" for text content. "image" is a static display node for existing images — it cannot be executed. Do not propose execution for image nodes. For video nodes, put the complete final video prompt directly in initialParams.prompt; never use the literal __FROM_VIDEO_PROMPT_TAG__. Write initialParams.prompt / text / story in the user\'s conversation language (or the script\'s language) — for Chinese chats, use natural, vivid, cinematic/photographic Chinese instead of translating to English unless explicitly requested or rendering literal English on-screen text/logos, while preserving {原文} dialogue and {{node_key}} tokens.';
const EDIT_POLICY = '未锁节点已生成成功、无下游引用且仅修改 prompt、模型、比例或分辨率时，优先原地 update_node_config，重跑另提审批。有已生效下游先列影响请用户选择；保留对照建独立版本，不标废；更换参考图或首尾帧须新建并重连。';
const CREATE_NODES_TAIL = '不填 model 时使用该 provider 的默认模型。同一批新建的节点如果不指定 model，会全部落到同一个默认值。可选值见上下文的 availableModels。';

export function describeCreateCanvasNodes(keys: readonly string[]): string {
  return `${CREATE_NODES_LEAD} Accepted initialParams keys: ${keys.join(', ')}. ${CREATE_NODES_TAIL} ${EDIT_POLICY}`
    + ' 每个 generator 和 video 节点必须在 initialParams.title 填写简短清晰的中文语义标题，如「小女孩角色定妆」「红鲤鱼纸灯笼道具」，不用节点类型或编号代替。';
}

export function describeUpdateNodeConfig(keys: readonly string[]): string {
  return `Propose safe configuration changes such as prompts, models, ratios, camera movement, or readable title/name for unnamed uploaded reference image nodes (e.g. IMG_0431). Write updated prompt/text/story in the user's conversation language (or script language) — use vivid cinematic/photographic Chinese for Chinese chats rather than translating to English unless requested or for literal English on-screen text/logos, while preserving {原文} dialogue and {{node_key}} tokens. ${EDIT_POLICY} Accepted patch keys: ${keys.join(', ')}.`;
}

export function rejectUnknownCanvasParamKeys(actions: CanvasAction[]): void {
  const problems: string[] = [];
  for (const action of actions) {
    if (action.type === 'create_node') {
      const bad = Object.keys(action.initialParams || {}).filter((key) => !CREATE_PARAM_KEY_SET.has(key));
      if (bad.length) {
        problems.push(`create_canvas_nodes 的 initialParams 里有未知键：${bad.join('、')}。参数键直接放顶层，不要包一层。可用键：${CREATE_PARAM_KEYS.join('、')}。`);
      }
    } else if (action.type === 'update_node_params') {
      const bad = Object.keys(action.patch || {}).filter((key) => !UPDATE_PARAM_KEY_SET.has(key));
      if (bad.length) {
        problems.push(`update_node_config 的 patch 里有未知键：${bad.join('、')}。参数键直接放顶层，不要包一层。可用键：${UPDATE_PARAM_KEYS.join('、')}。`);
      }
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

export const coreCanvasTools: AIToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'create_canvas_nodes',
      description: describeCreateCanvasNodes(CREATE_PARAM_KEYS),
      parameters: objectSchema(
        {
          nodes: {
            type: 'array',
            items: objectSchema(
              {
                tempId: { type: 'string' },
                nodeType: { type: 'string', enum: [...AGENT_CREATABLE_NODE_TYPES] },
                assetKind: { type: 'string', enum: ['character', 'scene', 'prop', 'audio', 'shot', 'delivery'], description: '可选的资产归属类别提示。' },
                groupLabel: { type: 'string', description: '仅在按场次或段落细分镜头制作组时填写，如「第1场 · 雨夜门口」。' },
                initialParams: { type: 'object', additionalProperties: true, description: 'Seedance 视频编辑须传 omniReferenceTaskType: "edit"（自动适配 aspectRatio: "adaptive"、duration: "-1"，编辑源视频需 4–30s），HappyWan 视频编辑须传 referenceTaskType: "edit"（自动适配 aspectRatio: "adaptive"、duration: "auto"）。' },
                position: objectSchema(
                  { x: { type: 'number' }, y: { type: 'number' } },
                  ['x', 'y'],
                ),
              },
              ['tempId', 'nodeType'],
            ),
          },
          rationale: { type: 'string' },
        },
        ['nodes'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'connect_workflow_edges',
      description: 'Propose directed workflow connections for non-reference links only. Reference edges from {{nodeId}} in prompt or referenceImageNodeIds / referenceNodeIds are already created by create_canvas_nodes (returned in autoConnectedEdges) — do not call this redundantly for them.',
      parameters: objectSchema(
        {
          edges: {
            type: 'array',
            items: objectSchema(
              { sourceNodeId: nodeRef, targetNodeId: nodeRef },
              ['sourceNodeId', 'targetNodeId'],
            ),
          },
        },
        ['edges'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_node_config',
      description: describeUpdateNodeConfig(UPDATE_PARAM_KEYS),
      parameters: objectSchema(
        {
          updates: {
            type: 'array',
            items: objectSchema(
              {
                nodeId: nodeRef,
                patch: { type: 'object', additionalProperties: true, description: 'Seedance 视频编辑须传 omniReferenceTaskType: "edit"（自动适配 aspectRatio: "adaptive"、duration: "-1"，编辑源视频需 4–30s），HappyWan 视频编辑须传 referenceTaskType: "edit"（自动适配 aspectRatio: "adaptive"、duration: "auto"）。' },
              },
              ['nodeId', 'patch'],
            ),
          },
        },
        ['updates'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: 'For single/multiple, provide question and options with text choices and one input each. Use upload with question, placeholder and required=true for a missing reference image. For prerequisite generation or separate video segments, send one plan card alone with no other tool calls. Put the plan in context (150–250 Chinese characters), omit node_key/node_keys, question and options. Skip plans for standalone images and single text-to-video nodes. Never repeat the card in chat or approve a run.',
      parameters: objectSchema(
        {
          cards: {
            type: 'array',
            minItems: 1,
            items: objectSchema(
              {
                mode: { type: 'string', enum: ['single', 'multiple', 'upload', 'plan'] },
                required: { type: 'boolean', description: 'upload 专用，true 时必须上传图片，不能跳过。' },
                placeholder: { type: 'string', description: 'upload 输入区的提示文案，可补充文字说明。' },
                question: { type: 'string' },
                context: { type: 'string', description: 'Required Markdown summary for plan (1–4000 characters), optional lead-in otherwise.' },
                spec: {
                  ...objectSchema({
                    title: { type: 'string', description: '项目短名，建议 6–16 字，不用成片目标、主要步骤、交付规格、执行计划等小节名。' },
                    steps: taskStepsSchema,
                    model: { type: 'string', description: 'Delivery model ID' },
                    duration: { type: 'number', description: 'Total duration in seconds' },
                    ratio: { type: 'string', description: 'Delivery aspect ratio, e.g. 16:9' },
                    resolution: { type: 'string', description: 'Delivery resolution, e.g. 720p' },
                    styleSentence: { type: 'string', description: 'One verbatim style sentence, at most 60 characters' },
                    vetoes: { type: 'array', items: { type: 'string' }, description: 'Explicit user exclusions, one per item' },
                  }),
                  description: 'Plan only. Supply the complete current specifications consistent with the visible plan. Omit unknown fields.',
                },
                options: {
                  type: 'array',
                  items: objectSchema(
                    {
                      type: { type: 'string', enum: ['text', 'input'] },
                      label: { type: 'string' },
                      placeholder: { type: 'string' },
                    },
                    ['type'],
                  ),
                },
                node_key: { type: 'string' },
              },
              ['mode'],
            ),
          },
        },
        ['cards'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember_project_fact',
      description:
        'Persist a project fact or user preference that must survive this conversation '
        + '(character identity, locked style, default duration/model, recurring constraints). '
        + 'Use scope=user for cross-project long-term preferences; scope=project is the default. '
        + 'Use action=forget to delete the matching kind + key. '
        + 'Do not store transient canvas state, node ids, or anything the canvas already shows.',
      parameters: objectSchema(
        {
          kind: { type: 'string', enum: ['fact', 'preference'] },
          key: { type: 'string' },
          value: { type: 'string' },
          scope: { type: 'string', enum: ['project', 'user'] },
          action: { type: 'string', enum: ['save', 'forget'] },
        },
        ['kind', 'key'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'recall_memory',
      description:
        'On-demand read-only lookup for cross-session project facts and cross-canvas user preferences. '
        + 'Truth hierarchy: live canvas state, shared workspace documents (draft/anchors/storyboard), and the current task ledger ALWAYS take precedence over memory. '
        + 'Check canvas/documents first and call recall_memory only when historical preferences or prior project conventions are actually needed.',
      parameters: objectSchema(
        {
          query: { type: 'string', description: 'Optional keyword query (Chinese or English). Omit to fetch most recent entries in scope.' },
          scope: { type: 'string', enum: ['all', 'project', 'user'], description: 'Default "all" (current canvas project memory first, plus global user preferences).' },
          limit: { type: 'number', description: 'Optional max results (default 10, max 30).' },
        },
        [],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'confirm_character_anchor',
      description:
        'Mark a confirmed character anchor before storyboarding. '
        + 'Use kind=reference when the user cited an existing reference image, '
        + 'kind=three-view after the user approves a generated three-view node. '
        + 'role=opponent marks the opponent anchor instead of the protagonist; '
        + 'role=scene marks the scene reference. '
        + 'When the user provides a reference, assess it first: pass quality="good" if it is clear and shows enough detail/angles, '
        + 'quality="low" if it is blurry, cropped or missing views; low quality forces a three-view regeneration. '
        + 'After checking a generated three-view for style/proportion consistency, pass review="ok"; if it must be redrawn, pass review="rework".',
      parameters: objectSchema(
        {
          kind: { type: 'string', enum: ['reference', 'three-view'] },
          nodeId: { type: 'string' },
          role: { type: 'string', enum: ['protagonist', 'opponent', 'scene'] },
          quality: { type: 'string', enum: ['good', 'low'] },
          review: { type: 'string', enum: ['ok', 'rework'] },
        },
        ['kind'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_production_task',
      description:
        'Start a seven-step ledger only for explicit project setup, requested script/storyboard documents, complex long-form or episodic projects, or explicitly selected heavy production skills. Never start one just for reference images, a plan card or an ordinary short video.',
      parameters: objectSchema(
        {
          title: { type: 'string' },
          goal: { type: 'string' },
          skill: { type: 'string' },
          steps: taskStepsSchema,
        },
        ['title'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_task_artifact',
      description:
        'Without a production ledger, allow refs and user-facing draft/storyboard documents. Only write draft/storyboard for requested scripts or storyboards, never as a prerequisite for direct media generation. They automatically project to canvas; do not create duplicate text nodes. Never copy node prompts into files. Limit large writes to 1–2 calls per model round (draft/storyboard/anchors/index/refs). Only write independent files in parallel. Wait for ok:true on each write before starting the next batch. Merge status updates for the same batch of nodes into one write per file. ' +
        'Write a workspace/production artifact file (draft/index/anchors/storyboard/refs). This is the authoritative source, not chat. Use append to stay within the 8192-token output budget; the 200,000-character file cap is unrelated. "refs" (refs.md) is a lightweight canvas-shared 4-section notebook: "## 现行审美与创作约束" (in-place rewrite, single active version only — never keep conflicting old preferences), "## 否决雷区（只追加不删）" (append-only veto log with detail/turn/reason/scope; if lifted, append note instead of deleting), "## 参考图三列索引" (可读别名 | {{nodeId}} | 可核对视觉特征), and "## 已推翻历史" (archived old preferences with turn/reason). "refs" is allowed even in non-Production / Direct Do mode without starting a production task; index/anchors remain Production-only. Optionally advance the storyboard cursor with the last 12 characters already registered.',
      parameters: objectSchema(
        {
          kind: { type: 'string', enum: ['draft', 'index', 'anchors', 'storyboard', 'refs'] },
          content: { type: 'string' },
          append: { type: 'boolean' },
          mode: { type: 'string', enum: ['overwrite', 'append'] },
          cursor_last_line: { type: 'string' },
          cursor_registered: { type: 'number' },
          expectedVersion: { type: 'number' },
        },
        ['kind', 'content'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_next_action',
      description:
        'Requires an existing seven-step ledger. Persist only the current step-specific plan (params and dependent node ids) to the task ledger. The action type is derived from task current; action_type is optional/legacy. For advance, pass step equal to the current todo or the plan is ignored.',
      parameters: objectSchema(
        {
          action_type: { type: 'string', enum: ['create_node', 'connect_nodes', 'update_node_params', 'execute_node_skill', 'ask_user', 'review', 'none'] },
          intent: { type: 'string', enum: ['advance', 'answer'] },
          step: { type: 'string', enum: ['draft', 'anchors', 'storyboard', 'review', 'anchor_runs', 'storyboard_runs', 'compose'] },
          params: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              prompt: { type: 'string' },
              duration: { type: 'number' },
              ratio: { type: 'string' },
              model: { type: 'string' },
            },
            additionalProperties: true,
          },
          node_ids: { type: 'array', items: { type: 'string' } },
        },
        [],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'complete_task_step',
      description:
        'Mark one production todo as done after its artifact has been written and checked. The next unchecked todo becomes the current position.',
      parameters: objectSchema(
        {
          step: {
            type: 'string',
            enum: ['draft', 'anchors', 'storyboard', 'review', 'anchor_runs', 'storyboard_runs', 'compose'],
          },
        },
        ['step'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_task_artifact',
      description:
        'Read a workspace/production artifact file (draft/index/anchors/storyboard/refs). "refs" (refs.md 4-section notebook: 现行审美与创作约束 / 否决雷区（只追加不删） / 参考图三列索引 / 已推翻历史) is readable in both Direct Do and Production modes. Supports offset+limit for long files (limit default 6000, max 20000); returns totalChars/offset/limit/hasMore/nextOffset. Call this alone (not together with write/complete). Read the file instead of relying on memory.',
      parameters: objectSchema(
        {
          kind: { type: 'string', enum: ['draft', 'index', 'anchors', 'storyboard', 'refs'] },
          startLine: { type: 'integer', description: 'First line (1-based inclusive). Use instead of offset.' },
          endLine: { type: 'integer', description: 'Last line inclusive. Character limit still applies. Use nextRead to continue.' },
          offset: { type: 'number' },
          limit: { type: 'number' },
          length: { type: 'number' },
        },
        ['kind'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_skill_file',
      description:
        'Read one supporting document in full. Batch independent reads together. Use skill_name plus relative_path listed by load_skill. Legacy file parameter is accepted only for the current skill.',
      parameters: objectSchema(
        {
          skill_name: { type: 'string' },
          relative_path: { type: 'string' },
          file: { type: 'string' },
        },
        [],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'trigger_skill_execution',
      description:
        'Propose running existing node skills. Generation always requires explicit user approval. In the same turn when calling this tool, include a clear summary of created/updated nodes and what awaits approval in your text response so no extra closing round is needed.',
      parameters: objectSchema(
        {
          nodeIds: { type: 'array', minItems: 1, items: nodeRef },
        },
        ['nodeIds'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'arrange_canvas_layout',
      description:
        'Automatically tidy and arrange canvas node positions (x/y only) without altering node contents, edges, or run status. Executes immediately without approval.',
      parameters: objectSchema(
        {
          mode: { type: 'string', enum: ['auto', 'flow', 'grid'] },
          nodeIds: { type: 'array', items: nodeRef },
        },
        [],
      ),
    },
  },
];

export const allCanvasAITools: AIToolDefinition[] = [
  ...coreCanvasTools,
  ...canvasSkillRegistry.map(convertSkillToAITool),
];

/** 后续技能从这里登记。空着表示还没接入，不要在别处再造一套 Skill 加载器。 */
export type AgentKnowledgeFile = { path: string; when: string; needsRead: boolean; use: string };
export type AgentPlaybook = { id: string; title: string; when: string; path: string; videoShape?: 'single' | 'multi'; hiddenInPicker?: boolean; knowledgePath?: string; knowledgeFiles?: AgentKnowledgeFile[] };

export const agentPlaybooks: AgentPlaybook[] = [
  {
    id: 'canvas-video-piece',
    title: '剧情动画',
    when: '用户要多段剧情片时（每段 25–40 秒，分 2–3 段，主角跨段存活）',
    videoShape: 'multi',
    path: 'prompts/playbook_video_content.md',
    knowledgePath: 'prompts/playbook_video_content.prompt.md',
    knowledgeFiles: [
      { path: 'prompts/playbook_video_content.inputs.md', when: '收集参数/估时', needsRead: false, use: 'estimate' },
      { path: 'prompts/production-storyboard-spec.md', when: '本轮写分镜', needsRead: false, use: 'storyboard' },
      { path: 'prompts/playbook_video_content.prompt.md', when: 'video create/update', needsRead: false, use: 'prompt' },
    ],
  },
  {
    id: 'canvas-opening-animation',
    title: '开场动画',
    when: '用户要一条游戏开场动画时（单段，15 秒内，可选配乐）',
    videoShape: 'single',
    path: 'prompts/playbook_opening_animation.md',
    knowledgePath: 'prompts/playbook_opening_animation.prompt.md',
    knowledgeFiles: [
      { path: 'prompts/playbook_opening_animation.inputs.md', when: '收集参数/估时', needsRead: false, use: 'estimate' },
      { path: 'prompts/production-storyboard-spec.md', when: '本轮写分镜', needsRead: false, use: 'storyboard' },
      { path: 'prompts/playbook_opening_animation.prompt.md', when: 'video create/update', needsRead: false, use: 'prompt' },
    ],
  },
  {
    id: 'canvas-combat-fx',
    title: '特效打斗',
    when: '用户要角色战斗、技能特效或打斗视频时（单段 10–15 秒，分镜 + 冲击帧 + 四层提示词）',
    videoShape: 'single',
    path: 'prompts/playbook_combat_fx.skeleton.md',
    knowledgePath: 'prompts/playbook_combat_fx.knowledge.md',
    knowledgeFiles: [
      { path: 'prompts/playbook_combat_fx.inputs.md', when: 'ask_user 覆盖六项参数', needsRead: false, use: 'collect-params' },
      { path: 'prompts/playbook_combat_fx.duration.md', when: 'video create/update', needsRead: false, use: 'estimate' },
      { path: 'prompts/production-storyboard-spec.md', when: '本轮写分镜', needsRead: false, use: 'storyboard' },
      { path: 'prompts/playbook_combat_fx.storyboard-spec.md', when: 'video create/update 或写分镜', needsRead: false, use: 'storyboard' },
      { path: 'prompts/playbook_combat_fx.action-guide.md', when: '写 10–15 秒动作分镜、长提示词、防塌缩', needsRead: true, use: 'storyboard' },
      { path: 'prompts/playbook_combat_fx.audit-and-moderation.md', when: '生成后验收、审核拦截、物理降级', needsRead: true, use: 'audit' },
      { path: 'prompts/playbook_combat_fx.knowledge.md', when: 'video create/update', needsRead: false, use: 'prompt' },
      { path: 'prompts/playbook_combat_fx.techniques.md', when: 'video create/update', needsRead: false, use: 'prompt-example' },
      { path: 'prompts/playbook_combat_fx.troubleshooting.md', when: 'runStates 失败或 review 未通过', needsRead: true, use: 'troubleshoot' },
      { path: 'prompts/mx-shell-prompt/references/camera-moves.md', when: 'video create/update', needsRead: false, use: 'prompt' },
    ],
  },
  {
    id: 'basic-video-production',
    title: '通用视频制作编排',
    when: '明确立项、交付剧本分镜文档、多集或分钟级复杂工程、显式重型专项制作，以及已有成片局部返修、时间线热替换（换掉一段、裁掉几秒、重导）。普通短片新作及补参考图不加载',
    path: 'prompts/production-orchestration.md',
    videoShape: 'multi',
    hiddenInPicker: true,
    knowledgeFiles: [
      { path: 'prompts/production-storyboard-spec.md', when: '本轮写分镜/规划核对', needsRead: false, use: 'storyboard' },
      { path: 'prompts/production-draft.md', when: '定稿、规划、入口与下一步', needsRead: true, use: 'draft' },
      { path: 'prompts/production-anchors.md', when: '锚点生成、制作前置与执行纪律', needsRead: true, use: 'anchors' },
      { path: 'prompts/production-storyboard.md', when: '分镜、批次、尾帧与审核', needsRead: true, use: 'storyboard' },
      { path: 'prompts/production-audit.md', when: '中途反悔、成片局部返修、时间线热替换、状态纪律与导演回复', needsRead: true, use: 'audit' },
    ],
  },
  {
    id: 'seedance-group-character-reveal',
    title: '群像角色集结动画',
    when: '用户提供单张群像角色参考图，要求生成角色逐一亮相并全员集结的单镜视频',
    path: 'prompts/skill-seedance-group-reveal.md',
  },
  {
    id: 'sd25-pe-shot-director',
    title: 'Seedance 2.5 提示词导演',
    when: '优化、改写或补全 Seedance 2.5 视频提示词。换个道具、改颜色、换装可查编辑模板。主技能只输出干净 Prompt，不创建制作账本或提交生成',
    path: 'prompts/skill-sd25-pe-shot-director.md',
    knowledgeFiles: [
      { path: 'prompts/skill-sd25-pe.templates.md', when: '多素材、视频/声音编辑、延长、关键帧/宫格/白模模板', needsRead: true, use: 'templates' },
      { path: 'prompts/skill-sd25-pe.expression.md', when: '情绪表演、摄影表达、声音台词、产品流程', needsRead: true, use: 'expression' },
    ],
  },
  {
    id: 'mx-shell-prompt',
    title: 'Mx-Shell 提示词导演',
    when: '用户需要用一镜到底或多机位分镜，把故事大纲、剧本片段或分镜草稿编译为 Seedance 2.0 视频提示词时；只输出 Prompt，不创建制作账本',
    path: 'skills/mx-shell-prompt/Skill/SKILL.md',
    knowledgeFiles: [
      { path: 'skills/mx-shell-prompt/references/camera-moves.md', when: '写运镜、景别或校验运镜四件套', needsRead: true, use: 'camera-moves' },
    ],
  },
  {
    id: 'ai-short-drama-production',
    title: 'AI 短剧制片',
    when: '用户提供剧本、小说或分集大纲，需要拆解分镜脚本并制作 9:16 竖屏或 16:9 横屏单集/多集 AI 短剧时加载；单条无剧情画面或纯生图不加载。',
    path: 'prompts/playbook_short_drama.md',
    videoShape: 'multi',
    knowledgeFiles: [
      {
        path: 'prompts/short_drama_decomposer.md',
        when: '进入 Phase 1 剧本分类、Scope 评估、动作台词解耦、语速时长、空间锚点卡与动态剧情状态快照前必读',
        needsRead: true,
        use: 'decomposer',
      },
      {
        path: 'prompts/short_drama_visual_audio.md',
        when: '进入 Phase 2–3 双画幅安全区、三层定妆与跨画布资产导入、2+ 人同框合成、三路口型混合、三大易崩场景避坑与后期拼接前必读',
        needsRead: true,
        use: 'visual-audio',
      },
    ],
  },
];

/** 只有用户本轮明确选择的重型专项才自动立项。videoShape 只描述视频形态。 */
export function startsProductionLedger(requestedPlaybookId: string): boolean {
  return ['ai-short-drama-production', 'canvas-combat-fx', 'canvas-video-piece'].includes(requestedPlaybookId);
}

export function isProductionPlaybook(playbookId: string | null | undefined): boolean {
  const id = String(playbookId || '').trim();
  if (!id) return false;
  return Boolean(agentPlaybooks.find((item) => item.id === id)?.videoShape);
}

export function isCombatPlaybookId(playbookId: string | null | undefined): boolean {
  return String(playbookId || '').trim() === 'canvas-combat-fx';
}
