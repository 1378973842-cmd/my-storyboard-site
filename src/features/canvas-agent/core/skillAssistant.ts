import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { AgentPlaybook } from '../tools/skillRegistry';

export type SkillAssistantNode = Record<string, unknown>;

export type SkillAssistantContext = {
  projectRoot: string;
  userId?: string;
  canvasNodes: SkillAssistantNode[];
  taskSummary?: string;
};

export type SkillAssistantResult =
  | { status: 'needs_user_input'; questions: string[]; msg: string }
  | { status: 'completed'; skillId: string; path: string; draft: string; msg: string };

/** 扫描 skill_assistant 生成的自定义技能；只读目录。 */
function privateSkillFolder(userId: string) {
  return 'data/agent-skills/' + createHash('sha256').update(userId).digest('hex');
}

export function loadCustomAgentPlaybooks(projectRoot: string, userId?: string): AgentPlaybook[] {
  if (!userId) return [];
  const folder = privateSkillFolder(userId);
  const dir = join(projectRoot, folder);
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return [];
  return readdirSync(dir)
    .filter((file) => /^[a-z0-9-]+\.md$/.test(file) && lstatSync(join(dir, file)).isFile())
    .sort()
    .map((file) => {
      const slug = file.replace(/\.md$/, '');
      const full = join(dir, file);
      const text = readFileSync(full, 'utf8');
      const title = (text.match(/^#\s+(.+)$/m)?.[1] || slug).trim().slice(0, 80);
      return {
        id: `custom-${slug}`,
        title,
        when: '用户自定义技能；仅在用户点名或请求明确匹配时按需加载',
        path: `${folder}/${file}`,
        videoShape: 'single',
        knowledgeFiles: [],
      };
    });
}

/** 只允许安全的单段 slug；`../`、绝对路径、分隔符一律拒绝。 */
export function safeSkillSlug(input: unknown): string {
  const raw = String(input || '').trim().toLowerCase();
  if (!raw || raw.includes('..') || raw.includes('/') || raw.includes('\\') || raw.includes('\0')) {
    throw new Error('技能 slug 不合法：只接受单段文件名，禁止路径穿越。');
  }
  const slug = raw
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || `custom-skill-${Date.now().toString(36)}`;
}

function activeNodes(nodes: SkillAssistantNode[]): SkillAssistantNode[] {
  return nodes.filter((node) => node.deprecated !== true && node.agentLifecycle !== 'discarded');
}

function short(value: unknown, limit = 120): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function canvasFacts(nodes: SkillAssistantNode[]): string {
  return nodes.slice(0, 20).map((node, index) => {
    const title = short(node.title || node.name || node.id, 48) || `节点${index + 1}`;
    const model = short(node.model || node.aiModel || node.modelName, 40) || '未标注';
    const ratio = short(node.ratio || node.aspectRatio, 16) || '未标注';
    const prompt = short(node.prompt || node.instruction || '', 180);
    return `- ${title}｜模型：${model}｜比例：${ratio}${prompt ? `｜提示词特征：${prompt}` : ''}`;
  }).join('\n');
}

function buildDraft(turnInput: string, nodes: SkillAssistantNode[], taskSummary: string): string {
  const facts = canvasFacts(nodes);
  return `# ${short(turnInput, 36) || '画布归纳技能'}

## 适用边界

当用户请求与「${short(turnInput, 80)}」属于同一类内容形态时使用；只覆盖该形态的创作判断，不自动升级为整片制作流程。一次能交付的请求直接按本技能输出，不另立制作资产。

## 输出形态

默认在聊天正文给出结果；需要跨轮保存时写入当前任务的内容载体。参考当前画布的真实产物形态，不擅自新建节点或改动已生效节点。

## 创作规则

以下规则来自当前画布的活跃节点归纳（已自动跳过废弃节点）：

${facts || '- 当前没有可用活跃节点；请补充具体示例。'}

${taskSummary ? `当前任务账本摘要：\n${short(taskSummary, 1200)}\n` : ''}
把上述节点中重复出现的构图、光线、色彩与提示词写法收敛为可复用的判断；不要照抄单条提示词。

## 阶段作用域

本技能只覆盖「${short(turnInput, 60)}」对应的创作环节；制作流程、账本落盘、审批与工具契约仍按当前编排执行，不由本技能取消。

## 提问粒度

只有会显著改变结果的歧义才提问：主体/场景不明确、输出形态冲突、比例或时长无法从现有节点推断。能从画布与账本读到的信息不重复问。

## 领域红线

不输出侵权、真人肖像滥用、违法暴力或平台禁止的内容；不把用户画布中的私有素材用于本技能之外的项目。
`;
}

export function skillAssistant(
  args: { turn_input?: unknown; summarize_from_canvas?: unknown },
  context: SkillAssistantContext,
): SkillAssistantResult {
  const turnInput = String(args.turn_input || '').trim();
  const active = activeNodes(context.canvasNodes);
  if (!active.length) {
    return {
      status: 'needs_user_input',
      questions: [
        '这次要沉淀成技能的是哪一类请求？请给一个真实例子。',
        '这个技能应该输出文字、图片，还是画布节点？',
        '哪些输入或画面属于它的适用边界，哪些明确不适用？',
      ],
      msg: '当前画布没有可归纳的活跃节点，也缺少足够的技能边界信息；请先回答这几项，我再生成技能草稿。',
    };
  }
  if (!turnInput) {
    return {
      status: 'needs_user_input',
      questions: ['要用哪个名字或一句需求来命名并约束这个技能？'],
      msg: '画布已有内容，但还缺少技能名称/目标描述。',
    };
  }
  const slug = safeSkillSlug(turnInput.replace(/^[#\s]+/, '').slice(0, 48));
  const skillId = `custom-${slug}`;
  if (!context.userId) throw new Error('未登录，无法保存私有技能');
  const folder = privateSkillFolder(context.userId);
  const dir = resolve(context.projectRoot, folder);
  const file = resolve(dir, `${slug}.md`);
  if (!file.startsWith(`${dir}${sep}`)) throw new Error('技能路径越界，已拒绝写入。');
  mkdirSync(dir, { recursive: true });
  if (lstatSync(dir).isSymbolicLink() || (existsSync(file) && !lstatSync(file).isFile())) throw new Error('技能路径不合法');
  const draft = buildDraft(turnInput, active, context.taskSummary || '');
  writeFileSync(file, draft, 'utf8');
  return {
    status: 'completed',
    skillId,
    path: `${folder}/${slug}.md`,
    draft,
    msg: `已从 ${active.length} 个活跃节点归纳并保存技能「${skillId}」。本轮不再调用其他工具。`,
  };
}
