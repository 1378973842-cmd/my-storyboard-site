import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, copyFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { assertOwnedCanvas, assertOwnedConversation } from '../../../services/resourceAccess.js';
import { checkStoryboardAgainstDraft } from '../core/planCheck.js';
import { videoCapability } from '../../../lib/videoModelCapabilities.js';
import type { CanvasNodeSnapshot, TaskProgress, TaskProgressStep } from '../types.js';

/**
 * 制作任务账本：文件是权威源，数据库只做渲染缓存。
 * 目录：data/agent-tasks/<conversationId>/
 *   task.md / task-state.json / draft.md / index.md / anchors.md / storyboard.md
 */
export type TaskStep =
  | 'draft'
  | 'anchors'
  | 'storyboard'
  | 'review'
  | 'anchor_runs'
  | 'storyboard_runs'
  | 'compose';

export type TaskArtifactKind = 'draft' | 'index' | 'anchors' | 'storyboard' | 'refs';

export type TaskTodo = {
  step: TaskStep;
  label: string;
  done: boolean;
  at?: number;
};

export type TaskState = {
  id: string;
  conversationId: string;
  canvasId?: string;
  title: string;
  goal: string;
  skill: string;
  createdAt: number;
  updatedAt: number;
  todos: TaskTodo[];
  /** 自动建账本时的准备态：只给状态依据，不暗示下一步写 draft。 */
  preparing?: boolean;
  /** 上一轮落账的下一步计划；跨轮存活，不依赖 thinking。 */
  nextAction?: {
    /** 这份计划所属的 todo；current 变了就失效。 */
    step: TaskStep;
    /** advance = 推进制作；answer = 回答用户。 */
    intent: 'advance' | 'answer';
    params: Record<string, unknown>;
    nodeIds: string[];
    at: number;
  };
  current: TaskStep;
  facts: Record<string, unknown>;
  artifacts: Partial<Record<TaskArtifactKind, { path: string; chars: number; updatedAt: number; version?: number; shared?: boolean }>>;
  cursor?: {
    lastLine: string;
    registered: number;
    file: string;
    at: number;
  };
};

export type WorkspaceFileVersionEntry = {
  version: number;
  updatedAt: number;
  updatedByConversationId?: string;
};

export type WriteArtifactOptions = {
  canvasId?: string;
  expectedVersion?: number;
};

export type WriteArtifactResult =
  | {
      ok: true;
      conflict?: false;
      state: TaskState | null;
      chars: number;
      lines: number;
      bytes: number;
      bloatWarning?: string;
      version: number;
      shared: boolean;
    }
  | {
      ok: false;
      conflict: true;
      state: TaskState | null;
      chars: number;
      bytes: number;
      version: number;
      currentVersion: number;
      expectedVersion: number;
      updatedAt: number;
      updatedByConversationId?: string;
      shared: boolean;
      error: string;
    };

export const TASK_STEPS: Array<{ step: TaskStep; label: string }> = [
  { step: 'draft', label: '定稿' },
  { step: 'anchors', label: '锚点登记与创建' },
  { step: 'storyboard', label: '分镜' },
  { step: 'review', label: '规划核对' },
  { step: 'anchor_runs', label: '锚点批运行' },
  { step: 'storyboard_runs', label: '分镜批运行' },
  { step: 'compose', label: '合成交付' },
];

const ARTIFACT_FILES: Record<TaskArtifactKind, string> = {
  draft: 'draft.md',
  index: 'index.md',
  anchors: 'anchors.md',
  storyboard: 'storyboard.md',
  refs: 'refs.md',
};

export const ARTIFACT_MAX_CHARS = 200_000;

export function isWorkspaceBody(kind: unknown): kind is 'draft' | 'storyboard' {
  return kind === 'draft' || kind === 'storyboard';
}

const ARTIFACT_BLOAT_WARNING_BYTES = 15_360;

function artifactBloatWarning(relName: string, bytes: number): string | undefined {
  if (bytes < ARTIFACT_BLOAT_WARNING_BYTES) return undefined;
  const kb = (bytes / 1024).toFixed(1);
  return `${relName} 当前体积 ${kb} KB（已达 15 KB 膨胀预警线）。请按场次/类别拆表，或将不再使用的旧偏好归档至「已推翻历史」，但「否决雷区」严禁删除或归档。`;
}

function tasksRoot(): string {
  const configured = String(process.env.CANVAS_AGENT_TASK_DIR || '').trim();
  return configured || path.join(process.cwd(), 'data', 'agent-tasks');
}

function workspaceRoot(): string {
  const configuredWorkspace = String(process.env.CANVAS_AGENT_WORKSPACE_DIR || '').trim();
  if (configuredWorkspace) return configuredWorkspace;
  const configuredTaskDir = String(process.env.CANVAS_AGENT_TASK_DIR || '').trim();
  if (configuredTaskDir) return path.join(configuredTaskDir, '_workspaces');
  return path.join(process.cwd(), 'data', 'agent-workspace');
}

function safeConversationId(value: string): string {
  const id = String(value || '').trim();
  if (!/^[a-zA-Z0-9_-]{6,80}$/.test(id)) throw new Error('会话 id 不合法');
  return id;
}

function safeCanvasId(value: unknown): string {
  const id = String(value || '').trim();
  return /^[a-zA-Z0-9_-]{3,120}$/.test(id) ? id : '';
}

function taskDir(conversationId: string): string {
  const id = safeConversationId(conversationId);
  assertOwnedConversation(id);
  return path.join(tasksRoot(), id);
}

function workspaceDir(canvasId: string): string {
  const safeCid = safeCanvasId(canvasId);
  if (!safeCid) throw new Error('画布 id 不合法');
  assertOwnedCanvas(safeCid);
  return path.join(workspaceRoot(), safeCid);
}

/** 上传原稿按服务端节点 ID 留存，不使用用户文件名，也不允许覆盖或追加。 */
export function saveUploadedScript(canvasId: string, nodeId: string, text: string): string {
  if (!/^prompt_[a-zA-Z0-9_-]{1,100}$/.test(nodeId)) throw new Error('脚本节点 id 不合法');
  if (!text.trim() || text.length > ARTIFACT_MAX_CHARS) throw new Error('脚本文档为空或超出字数上限');
  const dir = path.join(workspaceDir(canvasId), 'uploads');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${nodeId}.md`), text, { encoding: 'utf8', flag: 'wx' });
  return `uploads/${nodeId}.md`;
}

/** 在一次上下文构建或工具调用内按需读取，文件名仅来自固定映射。 */
export function workspaceBodyReader(canvasId?: string) {
  const cache = new Map<string, string | undefined>();
  return (kind: 'draft' | 'storyboard') => {
    if (!canvasId || !safeCanvasId(canvasId) || !isWorkspaceBody(kind)) return;
    if (!cache.has(kind)) {
      const file = path.join(workspaceDir(canvasId), ARTIFACT_FILES[kind]);
      try {
        cache.set(kind, existsSync(file) && statSync(file).size <= ARTIFACT_MAX_CHARS * 4
          ? readFileSync(file, 'utf8') : undefined);
      } catch {
        cache.set(kind, undefined);
      }
    }
    return cache.get(kind);
  };
}

function statePath(conversationId: string): string {
  return path.join(taskDir(conversationId), 'task-state.json');
}

const VERSIONS_FILENAME = '.versions.json';

function readVersionsMap(dir: string): Record<string, WorkspaceFileVersionEntry> {
  const file = path.join(dir, VERSIONS_FILENAME);
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Partial<WorkspaceFileVersionEntry>>;
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, WorkspaceFileVersionEntry> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!v || typeof v !== 'object') continue;
      out[k] = {
        version: Math.max(0, Math.floor(Number(v.version) || 0)),
        updatedAt: Number(v.updatedAt) || 0,
        ...(v.updatedByConversationId ? { updatedByConversationId: String(v.updatedByConversationId) } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function getFileVersionEntry(dir: string, relName: string, versions = readVersionsMap(dir)): WorkspaceFileVersionEntry {
  const existing = versions[relName];
  if (existing && existing.version > 0) return existing;
  const abs = path.join(dir, relName);
  if (existsSync(abs)) {
    try {
      return { version: 1, updatedAt: statSync(abs).mtimeMs };
    } catch {
      return { version: 1, updatedAt: Date.now() };
    }
  }
  return { version: 0, updatedAt: 0 };
}

function writeFileVersionEntry(dir: string, relName: string, entry: WorkspaceFileVersionEntry): void {
  const versions = readVersionsMap(dir);
  versions[relName] = entry;
  atomicWrite(path.join(dir, VERSIONS_FILENAME), JSON.stringify(versions, null, 2));
}

function resolveArtifactLocation(
  conversationId: string,
  relName: string,
  canvasIdInput?: string,
): { dir: string; file: string; shared: boolean; canvasId: string } {
  const cid = safeCanvasId(canvasIdInput || readTaskState(conversationId)?.canvasId || '');
  if (cid) {
    const sharedDir = workspaceDir(cid);
    const sharedFile = path.join(sharedDir, relName);
    if (existsSync(sharedFile)) {
      return { dir: sharedDir, file: sharedFile, shared: true, canvasId: cid };
    }
    const legacyDir = taskDir(conversationId);
    const legacyFile = path.join(legacyDir, relName);
    if (existsSync(legacyFile)) {
      return { dir: legacyDir, file: legacyFile, shared: false, canvasId: cid };
    }
    return { dir: sharedDir, file: sharedFile, shared: true, canvasId: cid };
  }
  const legacyDir = taskDir(conversationId);
  return { dir: legacyDir, file: path.join(legacyDir, relName), shared: false, canvasId: '' };
}

function atomicWrite(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  if (filePath.endsWith('task-state.json') && existsSync(filePath)) {
    try {
      copyFileSync(filePath, `${filePath}.bak`);
    } catch {
      // 备份失败不阻断主写入；恢复入口会报明确的读失败。
    }
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

/** 旧账本的交付类型仅用于进度投影，不改变七步完成标记或执行门禁。 */
export function legacyDelivery(goal: string, nodes: readonly CanvasNodeSnapshot[]) {
  const active = nodes.filter(n => !n.deprecated && !n.agentDeprecated && !n.supersededBy && !n.chatUpload);
  // 用本任务的目标区分静帧与成片的中间定妆图，不能从全画布的历史视频推断。
  const positive = goal.replace(/(?:不做|不要|无需|不用|不生成|禁止|不含|不合成)[^，。；\n]*/g, '');
  if (active.some(n => n.type === 'video' && n.model === 'ffmpeg')
    || /(?:交付|合成|拼接|导出)[^，。；\n]{0,6}成片/.test(positive)) return 'film';
  const video = active.some(n => n.type === 'video');
  if (!video && /[仅只][^，。；\n]{0,18}(?:静帧|出图|生图|图片|海报|插画)/.test(positive)) return 'images';
  if (/[仅只][^，。；\n]{0,16}(?:编排|待审|审批卡)|(?:审批卡|待审节点|节点就绪)[^，。；\n]{0,8}(?:停|为止|结束)/.test(positive)) return 'review';
  if (video || /视频|动画|短片|成片|拼接|剪辑/.test(positive)) return 'film';
  return active.some(n => ['generator', 'image', 'imageRepairAgent'].includes(n.type))
    || /静帧|出图|生图|图片|海报|插画|立绘|定妆图|图标|三视图|背景图/.test(positive) ? 'images' : 'film';
}

export function progressAspectRatio(node: CanvasNodeSnapshot) {
  const ratio = String(node.aspectRatio || node.ratio || '').replace('：', ':');
  return /^\d{1,3}:\d{1,3}$/.test(ratio) ? ratio : '';
}

/** 只展示实际节点参数。多镜仅合并相同规格，避免把某一镜的时长当成总时长。 */
export function progressMediaSpec(nodes: readonly CanvasNodeSnapshot[]) {
  if (!nodes.length) return '';
  const video = nodes[0].type === 'video';
  const details = nodes.map(node => {
    const resolution = String(node.resolution || node.size || '');
    const duration = typeof node.duration === 'number' || typeof node.duration === 'string' ? Number(node.duration) : 0;
    const shots = Array.isArray(node.shots) ? node.shots.length : 0;
    const sound = video && !videoCapability(node.model)?.audioMayBePresent && typeof node.generateAudio === 'boolean'
      ? node.generateAudio ? '开启声音' : '关闭声音' : '';
    return [
      progressAspectRatio(node),
      /^(?:(?:native)?\d{1,4}[pk]|\d{2,5}[x×]\d{2,5})$/i.test(resolution) && resolution,
      video && shots > 1 && shots + ' 镜',
      video && Number.isFinite(duration) && duration > 0 && (nodes.length > 1 ? '每段 ' : '') + duration + ' 秒',
      sound,
    ].filter(Boolean);
  });
  if (nodes.length === 1) return details[0].join(' · ');
  const common = details[0].filter(field => details.every(fields => fields.includes(field)));
  const names = nodes.slice(0, 2).map(node => progressText(String(node.floatTitle || node.title || node.name || ''))).filter(Boolean);
  const count = nodes.length + (video ? ' 段视频' : ' 张图');
  return progressText([count, ...common, names.length && names.join('、') + (nodes.length > 2 ? '等' : '')].filter(Boolean).join(' · '));
}

/** 只投影完成标记。current 在全部完成和等待交付时都可能是 compose。 */
export function projectTaskProgress(state: TaskState, { running, nodes = [] }: {
  running: boolean; nodes?: readonly CanvasNodeSnapshot[];
}): TaskProgress {
  const done = new Set(state.todos.filter(todo => todo.done === true).map(todo => todo.step));
  const target = legacyDelivery(state.goal || '', nodes);
  const active = nodes.filter(n => !n.deprecated && !n.agentDeprecated && !n.supersededBy && !n.chatUpload);
  const clips = active.filter(n => n.type === 'video' && n.model !== 'ffmpeg');
  const images = active.filter(n => ['generator', 'image', 'imageRepairAgent'].includes(n.type));
  const spec = progressMediaSpec(clips.length && target !== 'images' ? clips : images);
  const [generateLabel, generateAction, deliverLabel, deliverAction] = target === 'images'
    ? ['图片生成', spec ? '按参考设定出图 · ' + spec : '按参考设定生成图片', '图片交付', '核对画面细节并交付图片']
    : target === 'review'
      ? ['节点编排', spec ? '配置待审节点 · ' + spec : '按分镜配置节点并连接参考素材', '提交审批', '核对节点参数与份数并发出审批卡']
      : ['素材生成', spec ? '制作分镜素材 · ' + spec : '按分镜制作素材', '成片交付', '核验成片时长、镜头衔接与声音后交付'];
  const steps: TaskProgressStep[] = [
    { id: 'planning', label: '方案规划', action: '定稿、确定参考素材并核对分镜',
      done: done.has('draft') && done.has('anchors') && done.has('storyboard') && done.has('review') },
    { id: 'generation', label: generateLabel, action: generateAction,
      done: done.has('anchor_runs') && done.has('storyboard_runs') },
    { id: 'delivery', label: deliverLabel, action: deliverAction, done: done.has('compose') },
  ];
  return {
    taskId: state.id, title: progressText(state.title) || '制作任务', updatedAt: state.updatedAt,
    status: steps.every(step => step.done) ? 'completed' : running ? 'running' : 'pending', steps,
  };
}

export function progressText(value: string): string {
  const text = String(value || '').replace(/\{\{[^}]*\}\}/g, '参考素材').replace(/[*#~]/g, '').trim();
  if (/[\\/{}`]|\w+_\w+|\b(?:token|api.key|nodeId|prompt|model|params|facts)\s*[:=]|\.(?:md|json)\b/i.test(text)) return '';
  return Array.from(text.replace(/\s+/g, ' ')).slice(0, 48).join('');
}

function currentOf(todos: TaskTodo[]): TaskStep {
  return (todos.find((item) => !item.done) || todos[todos.length - 1]).step;
}

function renderTaskMarkdown(state: TaskState): string {
  const lines = [
    `# ${state.title}`,
    '',
    `- 目标：${state.goal || '（未填写）'}`,
    `- 技能：${state.skill || '（未指定）'}`,
    `- 当前：${TASK_STEPS.find((item) => item.step === state.current)?.label || state.current}`,
    '',
    '## todo',
    '',
    ...state.todos.map((item) => `- [${item.done ? 'x' : ' '}] ${item.label}`),
    '',
    ...(state.cursor
      ? [
        '## 分镜游标',
        '',
        `- 已登记：${state.cursor.registered} 条`,
        `- 原文位置（末 12 字）：${state.cursor.lastLine}`,
        `- 当前文件：${state.cursor.file}`,
        '',
      ]
      : []),
  ];
  return `${lines.join('\n')}\n`;
}

export const TASK_STAGE: Record<TaskStep, string> = {
  draft: 'direction',
  anchors: 'params',
  storyboard: 'storyboard',
  review: 'storyboard',
  anchor_runs: 'production',
  storyboard_runs: 'production',
  compose: 'production',
};

export function readTaskState(conversationId: string): TaskState | null {
  const file = statePath(conversationId);
  if (!existsSync(file)) return null;
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`账本读取失败：${file} 无法读取（${error instanceof Error ? error.message : String(error)}）。`);
  }
  let parsed: TaskState;
  try {
    parsed = JSON.parse(raw) as TaskState;
  } catch {
    throw new Error(`账本损坏：${file} 不是合法 JSON。先修复或从 .bak 恢复，不要重建空账本覆盖现场。`);
  }
  if (!parsed || !Array.isArray(parsed.todos) || !parsed.todos.length) {
    throw new Error(`账本损坏：${file} 缺少 todos。先修复或从 .bak 恢复，不要重建空账本覆盖现场。`);
  }
  return parsed;
}

export function restoreTaskStateFromBackup(conversationId: string): TaskState {
  const file = statePath(conversationId);
  const backup = `${file}.bak`;
  if (!existsSync(backup)) {
    throw new Error(`账本损坏，且没有备份：${backup}。`);
  }
  let parsed: TaskState;
  try {
    parsed = JSON.parse(readFileSync(backup, 'utf8')) as TaskState;
  } catch {
    throw new Error(`账本备份也损坏：${backup} 不是合法 JSON。`);
  }
  if (!parsed || !Array.isArray(parsed.todos) || !parsed.todos.length) {
    throw new Error(`账本备份损坏：${backup} 缺少 todos。`);
  }
  const tmp = `${file}.${process.pid}.restore.tmp`;
  writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf8');
  renameSync(tmp, file);
  return parsed;
}

export function ensureTask(
  conversationId: string,
  input: { title?: string; goal?: string; skill?: string; preparing?: boolean; canvasId?: string },
): TaskState {
  const existing = readTaskState(conversationId);
  const safeCid = safeCanvasId(input.canvasId);
  if (existing) {
    if (safeCid && !existing.canvasId) {
      existing.canvasId = safeCid;
      existing.updatedAt = Date.now();
      atomicWrite(statePath(conversationId), JSON.stringify(existing, null, 2));
    }
    return existing;
  }
  const id = `task-${Date.now().toString(36)}`;
  const now = Date.now();
  const state: TaskState = {
    id,
    conversationId: safeConversationId(conversationId),
    ...(safeCid ? { canvasId: safeCid } : {}),
    title: String(input.title || '制作任务').trim().slice(0, 80) || '制作任务',
    goal: String(input.goal || '').trim().slice(0, 2000),
    skill: String(input.skill || '').trim().slice(0, 80),
    createdAt: now,
    updatedAt: now,
    todos: TASK_STEPS.map((item) => ({ ...item, done: false })),
    preparing: Boolean(input.preparing),
    current: 'draft',
    facts: {},
    artifacts: {},
  };
  mkdirSync(taskDir(conversationId), { recursive: true });
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  return state;
}

function applyNextActionForCurrent(state: TaskState): void {
  const action = nextActionForStep(state.current);
  const nodeIds = [state.facts?.character_anchor, state.facts?.opponent_anchor, state.facts?.scene_anchor]
    .map((value) => String(value || '').split(':').pop() || '')
    .filter(Boolean);
  state.nextAction = {
    step: state.current,
    intent: 'advance',
    params: action.params,
    nodeIds,
    at: Date.now(),
  };
}

/** 本轮所有写路径共用一份文件版本。后台读盘、失败回执和模型猜出的版本不能推进基线。 */
export class AgentWorkspaceWrites {
  private readonly versions = new Map<TaskArtifactKind, number>();

  constructor(private readonly conversationId: string, private readonly canvasId: string) {
    const dir = canvasId ? workspaceDir(canvasId) : taskDir(conversationId);
    const entries = readVersionsMap(dir);
    for (const kind of Object.keys(ARTIFACT_FILES) as TaskArtifactKind[]) {
      this.versions.set(kind, getFileVersionEntry(dir, ARTIFACT_FILES[kind], entries).version);
    }
  }

  observed(slice: TaskArtifactSlice) {
    // 旧会话文件尚未迁入共享目录，不能用旧文件的 v1 代替共享文件的 v0。
    if (slice.shared === Boolean(this.canvasId)) this.versions.set(slice.kind, slice.version);
  }

  write(kind: TaskArtifactKind, content: string, append = false, explicit?: unknown): WriteArtifactResult {
    const version = this.versions.get(kind);
    if (version === undefined) throw new Error('未知的产物类型');
    const expectedVersion = explicit === undefined ? version : explicit;
    if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw new Error('expectedVersion 必须是非负整数，请先读回当前文档。');
    }
    if (expectedVersion > version) throw new Error('工作区版本冲突，请先 read_task_artifact 重读文档，不能跳过版本校验。');
    const written = writeTaskArtifact(this.conversationId, kind, content, append, {
      canvasId: this.canvasId, expectedVersion,
    });
    if (written.ok) this.versions.set(kind, written.version);
    return written;
  }
}

export function writeTaskArtifact(
  conversationId: string,
  kind: TaskArtifactKind,
  content: string,
  appendOrOptions: boolean | WriteArtifactOptions = false,
  maybeOptions?: WriteArtifactOptions,
): WriteArtifactResult {
  if (!ARTIFACT_FILES[kind]) throw new Error('未知的产物类型');
  const append = typeof appendOrOptions === 'boolean' ? appendOrOptions : false;
  const options = typeof appendOrOptions === 'object' && appendOrOptions !== null
    ? appendOrOptions
    : maybeOptions;
  const resolvedCid = safeCanvasId(options?.canvasId);
  const isRefs = kind === 'refs';
  // 写工作区正文不立项。已有制作账本仍同步版本和进度。
  const state = isRefs || isWorkspaceBody(kind)
    ? readTaskState(conversationId)
    : ensureTask(conversationId, resolvedCid ? { canvasId: resolvedCid } : {});
  const targetCid = safeCanvasId(resolvedCid || state?.canvasId || '');
  const shared = Boolean(targetCid);
  const relName = ARTIFACT_FILES[kind];
  const targetDir = shared ? workspaceDir(targetCid) : taskDir(conversationId);
  const targetFile = path.join(targetDir, relName);
  const legacyFile = path.join(taskDir(conversationId), relName);

  const currentEntry = getFileVersionEntry(targetDir, relName);
  const hasExpectedVersion = options?.expectedVersion !== undefined
    && options?.expectedVersion !== null
    && Number.isFinite(Number(options.expectedVersion));
  const expectedVersion = hasExpectedVersion ? Number(options!.expectedVersion) : undefined;
  if (expectedVersion !== undefined && expectedVersion !== currentEntry.version) {
    return {
      ok: false,
      conflict: true,
      state,
      chars: 0,
      bytes: 0,
      version: currentEntry.version,
      currentVersion: currentEntry.version,
      expectedVersion,
      updatedAt: currentEntry.updatedAt,
      ...(currentEntry.updatedByConversationId
        ? { updatedByConversationId: currentEntry.updatedByConversationId }
        : {}),
      shared,
      error: `写入 ${relName} 冲突：期望版本 v${expectedVersion}，当前版本为 v${currentEntry.version}。文件已被另一会话更新，请先重读后再写入。`,
    };
  }

  let existingContent = '';
  if (append) {
    if (existsSync(targetFile)) {
      existingContent = readFileSync(targetFile, 'utf8');
    } else if (shared && existsSync(legacyFile)) {
      existingContent = readFileSync(legacyFile, 'utf8');
    }
  }
  const nextText = append && existingContent
    ? `${existingContent}\n${String(content || '')}`
    : String(content || '');
  if (nextText.length > ARTIFACT_MAX_CHARS) {
    throw new Error(
      `写入 ${relName} 失败：当前 ${nextText.length} 字，超过 ${ARTIFACT_MAX_CHARS} 字上限。请分段写，不要静默截断。`,
    );
  }
  const clipped = nextText;
  const now = Date.now();
  const nextVersion = currentEntry.version + 1;
  atomicWrite(targetFile, clipped);
  writeFileVersionEntry(targetDir, relName, {
    version: nextVersion,
    updatedAt: now,
    updatedByConversationId: safeConversationId(conversationId),
  });
  if (state) {
    if (!isRefs && resolvedCid && !state.canvasId) state.canvasId = resolvedCid;
    state.artifacts[kind] = {
      path: relName,
      chars: clipped.length,
      updatedAt: now,
      version: nextVersion,
      shared,
    };
    if (!isRefs) applyNextActionForCurrent(state);
    state.updatedAt = now;
    atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
    atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  }
  const bytes = Buffer.byteLength(clipped, 'utf8');
  const bloatWarning = artifactBloatWarning(relName, bytes);
  return {
    ok: true,
    state,
    chars: clipped.length,
    lines: lineStarts(clipped).length,
    bytes,
    ...(bloatWarning ? { bloatWarning } : {}),
    version: nextVersion,
    shared,
  };
}

/** 轻量探测画布共享 refs.md 是否存在及其字符/字节数，不返回正文内容。 */
export function readRefsArtifactStats(
  canvasId: string, conversationId?: string,
): { exists: boolean; chars: number; bytes: number } | null {
  const safeCid = safeCanvasId(canvasId);
  if (!safeCid) return null;
  const file = conversationId ? resolveArtifactLocation(conversationId, ARTIFACT_FILES.refs, safeCid).file
    : path.join(workspaceDir(safeCid), ARTIFACT_FILES.refs);
  try {
    const raw = readFileSync(file, 'utf8');
    return { exists: true, chars: raw.length, bytes: Buffer.byteLength(raw, 'utf8') };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { exists: false, chars: 0, bytes: 0 } : null;
  }
}

/** 共享画布上的旧稿、其他会话的覆盖、空文件均不能证明本次写作已完成。 */
export function taskDocumentWritten(conversationId: string, canvasId: string, kind: 'draft' | 'storyboard', since: number) {
  const name = ARTIFACT_FILES[kind];
  const loc = resolveArtifactLocation(conversationId, name, canvasId);
  const version = getFileVersionEntry(loc.dir, name);
  return version.updatedByConversationId === conversationId && version.updatedAt >= since
    && !!readTaskArtifact(conversationId, kind, canvasId).trim();
}

export function readTaskArtifact(
  conversationId: string,
  kind: TaskArtifactKind,
  canvasId?: string,
): string {
  const relName = ARTIFACT_FILES[kind];
  if (!relName) return '';
  const loc = resolveArtifactLocation(conversationId, relName, canvasId);
  if (!existsSync(loc.file)) return '';
  try {
    return readFileSync(loc.file, 'utf8');
  } catch (error) {
    throw new Error(`读取 ${relName} 失败：${loc.file} 无法读取（${error instanceof Error ? error.message : String(error)}）。`);
  }
}

export type TaskArtifactFile = {
  path: string;
  name: string;
  label: string;
  updatedAt: number;
  size: number;
  content: string;
  version: number;
  shared: boolean;
  updatedByConversationId?: string;
};

export function listTaskArtifacts(conversationId: string, canvasId?: string): TaskArtifactFile[] {
  const labels: Record<string, string> = {
    'draft.md': '创作稿',
    'anchors.md': '锚点集',
    'storyboard.md': '分镜表',
    'index.md': '分镜索引',
    'refs.md': '参考图索引',
    'task.md': '任务总览',
  };
  const files: TaskArtifactFile[] = [];
  const seenPaths = new Set<string>();
  const resolvedCid = safeCanvasId(canvasId || readTaskState(conversationId)?.canvasId || '');

  const collectFromDir = (dir: string, shared: boolean, onlyTaskMd = false) => {
    if (!existsSync(dir)) return;
    const versions = readVersionsMap(dir);
    const walk = (current: string, relative: string) => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        const abs = path.join(current, entry.name);
        if (entry.isDirectory()) {
          walk(abs, rel);
          continue;
        }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
        if (onlyTaskMd && rel !== 'task.md') continue;
        if (!onlyTaskMd && seenPaths.has(rel)) continue;
        seenPaths.add(rel);
        const stat = statSync(abs);
        const verInfo = versions[rel];
        files.push({
          path: rel,
          name: entry.name,
          label: labels[rel] || rel,
          updatedAt: verInfo?.updatedAt || stat.mtimeMs,
          size: stat.size,
          content: readFileSync(abs, 'utf8'),
          version: verInfo?.version && verInfo.version > 0 ? verInfo.version : 1,
          shared: rel === 'task.md' ? false : shared,
          ...(verInfo?.updatedByConversationId
            ? { updatedByConversationId: verInfo.updatedByConversationId }
            : {}),
        });
      }
    };
    walk(dir, '');
  };

  if (resolvedCid) {
    collectFromDir(workspaceDir(resolvedCid), true, false);
  }
  collectFromDir(taskDir(conversationId), false, false);
  return files.sort((a, b) => b.updatedAt - a.updatedAt);
}

function lineStarts(text: string): number[] {
  const starts = text ? [0] : [];
  for (const match of text.matchAll(/\r\n?|\n/g)) {
    const next = match.index + match[0].length;
    if (next < text.length) starts.push(next);
  }
  return starts;
}

export type TaskArtifactSlice = {
  kind: TaskArtifactKind;
  exists?: boolean;
  offset: number;
  length: number;
  limit: number;
  total: number;
  totalChars: number;
  totalLines: number;
  nextRead?: { kind: TaskArtifactKind; offset: number };
  bytes: number;
  bloatWarning?: string;
  content: string;
  truncated: boolean;
  hasMore: boolean;
  nextOffset: number;
  version: number;
  shared: boolean;
};

/** 通用读回：模型主动读账本产物，支持偏移+长度分段。失败时报字段、合法值、怎么改。 */
export function readTaskArtifactSlice(
  conversationId: string,
  kindInput: string,
  offsetInput: unknown = 0,
  limitInput: unknown = 6000,
  canvasId?: string,
  range: { startLine?: unknown; endLine?: unknown } = {},
): TaskArtifactSlice {
  const kind = String(kindInput || '').trim() as TaskArtifactKind;
  const relName = ARTIFACT_FILES[kind];
  if (!relName) {
    throw new Error(
      `read_task_artifact 的 kind 不合法：${kind || '（空）'}。合法值：draft、index、anchors、storyboard、refs。请改成其中之一。`,
    );
  }
  const state = readTaskState(conversationId);
  const loc = resolveArtifactLocation(conversationId, relName, canvasId || state?.canvasId);
  if (kind !== 'refs' && !isWorkspaceBody(kind) && !state && !existsSync(loc.file)) {
    throw new Error('当前会话还没有账本。先调用 start_production_task 建账本，再读产物。');
  }
  let raw = '';
  let exists = true;
  try {
    raw = readFileSync(loc.file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (kind !== 'refs') throw new Error(`还没有 ${relName}。先用 write_task_artifact 写 ${kind}，再读。`);
    exists = false; // 可选索引未创建是正常状态，仍校验分页参数。
  }
  let offset = Number(offsetInput ?? 0);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`read_task_artifact 的 offset 必须是 >=0 的整数（收到 ${String(offsetInput)}）。从 0 开始按字符计。`);
  }
  const length = Number(limitInput ?? 6000);
  if (!Number.isInteger(length) || length < 1 || length > 20_000) {
    throw new Error(`read_task_artifact 的 length 必须是 1..20000 的整数（limit 同义，收到 ${String(limitInput)}）。不传时默认 6000。`);
  }
  const starts = lineStarts(raw);
  let end = raw.length;
  if (range.startLine !== undefined || range.endLine !== undefined) {
    const from = range.startLine ?? 1;
    const to = range.endLine ?? Math.max(1, starts.length);
    if (offset !== 0 || typeof from !== 'number' || typeof to !== 'number'
      || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || from > Math.max(1, starts.length)) {
      throw new Error('read_task_artifact 的 startLine/endLine 从 1 起且含首尾，不能倒序、越过末行开始或与非零 offset 混用。');
    }
    offset = starts[from - 1] ?? 0;
    end = starts[to] ?? raw.length;
  }
  // 保留原换行符，续读按实际返回的字符数推进。为 JSON 转义和元信息预留空间。
  let content = raw.slice(offset, Math.min(end, offset + length));
  while (JSON.stringify(content).length > 22_000) content = content.slice(0, Math.floor(content.length / 2));
  const nextOffset = offset + content.length;
  const bytes = Buffer.byteLength(raw, 'utf8');
  const bloatWarning = artifactBloatWarning(relName, bytes);
  return {
    kind,
    ...(kind === 'refs' ? { exists } : {}),
    offset,
    length,
    limit: length,
    total: raw.length,
    totalChars: raw.length,
    totalLines: starts.length,
    ...(nextOffset < raw.length ? { nextRead: { kind, offset: nextOffset } } : {}),
    bytes,
    ...(bloatWarning ? { bloatWarning } : {}),
    content,
    truncated: nextOffset < raw.length,
    hasMore: nextOffset < raw.length,
    nextOffset,
    version: exists ? Math.max(1, getFileVersionEntry(loc.dir, relName).version) : 0,
    shared: loc.shared,
  };
}

export function setTaskPreparing(conversationId: string, preparing: boolean): TaskState {
  const state = ensureTask(conversationId, {});
  if (state.preparing === preparing) return state;
  state.preparing = preparing;
  state.updatedAt = Date.now();
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  return state;
}

export function nextActionForStep(step: TaskStep): { actionType: string; params: Record<string, unknown> } {
  const actions: Record<TaskStep, { actionType: string; params: Record<string, unknown> }> = {
    draft: { actionType: 'write_task_artifact', params: { kind: 'draft' } },
    anchors: { actionType: 'create_node', params: { todo: 'anchors', nodeType: 'generator' } },
    storyboard: { actionType: 'write_task_artifact', params: { kind: 'storyboard' } },
    review: { actionType: 'none', params: { todo: 'review' } },
    anchor_runs: { actionType: 'execute_node_skill', params: { todo: 'anchor_runs' } },
    storyboard_runs: { actionType: 'create_node', params: { todo: 'storyboard_runs', nodeType: 'video' } },
    compose: { actionType: 'none', params: { todo: 'compose' } },
  };
  return actions[step];
}

export function setTaskNextAction(
  conversationId: string,
  params: Record<string, unknown>,
  nodeIds: string[],
  intent: 'advance' | 'answer' = 'advance',
): TaskState {
  const state = ensureTask(conversationId, {});
  state.nextAction = {
    step: state.current,
    intent: intent === 'answer' ? 'answer' : 'advance',
    params: params && typeof params === 'object' ? params : {},
    nodeIds: nodeIds.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 40),
    at: Date.now(),
  };
  state.updatedAt = Date.now();
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  return state;
}

export function completeTaskStep(
  conversationId: string,
  step: TaskStep,
  canvasId?: string,
): TaskState {
  const resolvedCid = safeCanvasId(canvasId);
  const state = ensureTask(conversationId, resolvedCid ? { canvasId: resolvedCid } : {});
  const target = state.todos.find((item) => item.step === step);
  if (!target) throw new Error('未知的步骤');
  // 推进的前置条件是「该步的产物文件已写入」。
  // 不用「上次写入失败」标记：标记会被后续成功写、重启、换写者绕过；
  // 文件是否存在/非空才是实际状态，也是四步循环「先回填文件」的判据。
  const required: Partial<Record<TaskStep, TaskArtifactKind>> = {
    draft: 'draft',
    anchors: 'anchors',
    storyboard: 'storyboard',
    review: 'storyboard',
    anchor_runs: 'anchors',
    storyboard_runs: 'storyboard',
  };
  const artifactKind = required[step];
  if (artifactKind) {
    const text = readTaskArtifact(conversationId, artifactKind, resolvedCid || state.canvasId);
    if (!text.trim()) {
      const file = ARTIFACT_FILES[artifactKind];
      throw new Error(`不能完成「${target.label}」：${file} 还没写入或为空。先 write_task_artifact 写 ${artifactKind}，再 complete_task_step('${step}')。`);
    }
  }
  target.done = true;
  target.at = target.at || Date.now();
  state.preparing = false;
  state.current = currentOf(state.todos);
  applyNextActionForCurrent(state);
  state.updatedAt = Date.now();
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  return state;
}

export function reopenTaskStep(
  conversationId: string,
  step: TaskStep,
): TaskState {
  const state = ensureTask(conversationId, {});
  const target = state.todos.find((item) => item.step === step);
  if (!target) throw new Error('未知的步骤');
  target.done = false;
  delete target.at;
  state.preparing = false;
  state.current = currentOf(state.todos);
  applyNextActionForCurrent(state);
  state.updatedAt = Date.now();
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  return state;
}

export function setTaskCursor(  conversationId: string,
  cursor: { lastLine?: string; registered?: number; file?: string },
): TaskState {
  const state = ensureTask(conversationId, {});
  state.cursor = {
    lastLine: String(cursor.lastLine || state.cursor?.lastLine || '').trim().slice(-48),
    registered: Math.max(0, Math.floor(Number(cursor.registered ?? state.cursor?.registered ?? 0))),
    file: String(cursor.file || state.cursor?.file || ARTIFACT_FILES.storyboard).trim(),
    at: Date.now(),
  };
  state.updatedAt = Date.now();
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  atomicWrite(path.join(taskDir(conversationId), 'task.md'), renderTaskMarkdown(state));
  return state;
}

export function updateTaskFacts(
  conversationId: string,
  patch: Record<string, unknown>,
): TaskState | null {
  const state = readTaskState(conversationId);
  if (!state) return null;
  state.facts = { ...(state.facts || {}), ...patch };
  state.updatedAt = Date.now();
  atomicWrite(statePath(conversationId), JSON.stringify(state, null, 2));
  return state;
}

/** 只比对完整画布，不把摘要裁剪、禁用、锁定或标废当成手删。 */
export function taskStatePrompt(state: TaskState | null, canvasNodes?: unknown[], recordedIds: Iterable<string> = []): string {
  const currentPlan = state?.nextAction?.step === state?.current ? state?.nextAction : null;
  let missing = '';
  let dependencies = currentPlan?.nodeIds || [];
  if (Array.isArray(canvasNodes)) {
    const present = new Set(canvasNodes.map(node => (node as { id?: string })?.id));
    const anchors = ['character', 'opponent', 'scene'].map(role =>
      String(state?.facts?.[role + '_anchor'] || '').replace(/^(?:reference|three-view):/, ''));
    const absent = [...new Set([...dependencies, ...anchors, ...recordedIds])]
      .filter(id => id !== 'user' && /^[\w.:-]{1,160}$/.test(id) && !present.has(id));
    dependencies = dependencies.filter(id => present.has(id));
    if (absent.length) {
      const shown = absent.slice(0, 12);
      missing = '\n\n[task_nodes_missing] 已从画布删除/消失：' + shown.join('、')
        + (absent.length > shown.length ? ` 等 ${absent.length} 个节点` : '')
        + '。不要引用或排产这些节点，先核对现有画布，勿自动重提付费生成。';
    }
  }
  if (!state) return missing;
  const todo = state.todos.map((item) => `${item.done ? '[x]' : '[ ]'} ${item.label}`).join(' / ');
  const artifacts = (Object.entries(state.artifacts) as Array<[TaskArtifactKind, { chars: number; path: string }]>)
    .map(([kind, info]) => `${kind}:${info.chars}字(${info.path})`)
    .join('；');
  const cursor = state.cursor
    ? `\n- 分镜游标：已登记 ${state.cursor.registered} 条；原文末 12 字「${state.cursor.lastLine}」；文件 ${state.cursor.file}`
    : '';
  // 规划核对必须回读文件：把创作稿与分镜表原文附在提示里，不能凭记忆核对。
  const reviewCheck = state.current === 'review'
    ? checkStoryboardAgainstDraft(
      readTaskArtifact(state.conversationId, 'draft', state.canvasId),
      readTaskArtifact(state.conversationId, 'storyboard', state.canvasId),
      readTaskArtifact(state.conversationId, 'index', state.canvasId),
      '',
      { requireCapacity: false },
    )
    : null;
  const reviewStatus = reviewCheck
    ? `\n- 核对器：${reviewCheck.ok ? '通过' : '未通过'}（${reviewCheck.reason}；${reviewCheck.detail}）`
    : '';
  const reviewFiles = state.current === 'review'
    ? `\n\n[review_files]\n<draft>\n${readTaskArtifact(state.conversationId, 'draft', state.canvasId).slice(0, 20_000)}\n</draft>\n<storyboard>\n${readTaskArtifact(state.conversationId, 'storyboard', state.canvasId).slice(0, 20_000)}\n</storyboard>\n逐字核对：分镜的原文片段拼起来是否等于创作稿全文；再核对总时长与反碎化。结论写进 index.md 的「规划核对」分节，再 complete_task_step('review')。`
    : '';
  const position = state.preparing
    ? '准备阶段（尚未进入定稿；先确认参数，不要预设下一步）'
    : (TASK_STEPS.find((item) => item.step === state.current)?.label || state.current);
  const action = nextActionForStep(state.current);
  const stageRule = state.current === 'anchors'
    ? '\n- 硬性顺序：先 create_canvas_nodes 建真实锚点节点，再把真实节点 id 写进 anchors.md，最后 complete_task_step(\'anchors\')；不要先写文件再完成。'
    : '';
  const nextAction = currentPlan
    ? `\n- 下一步动作（由 current 推）：${action.actionType}\n- 下一步计划（上一轮落账）：intent=${currentPlan.intent} ${JSON.stringify(currentPlan.params)} 依赖:${dependencies.join('、') || '无'}`
    : `\n- 下一步动作（由 current 推）：${action.actionType}\n- 下一步计划（上一轮落账）：（上一轮计划属于旧阶段，已忽略）`;
  return missing + `\n\n[task_state]\n- 任务：${state.title}（${state.id}）\n- 当前位置：${position}\n- todo：${todo}${cursor}${nextAction}${stageRule}\n- 产物：${artifacts || '（尚未写入）'}${reviewStatus}\n- 文件是唯一权威源：写产物用 write_task_artifact，完成一步用 complete_task_step，主动读回用 read_task_artifact（kind + offset/length，单独一批调用）；核对所需的创作稿/分镜会自动附上，不要凭记忆推进。${reviewFiles}`;
}
