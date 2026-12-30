export const AGENT_MODEL_STORAGE_KEY = 'canvas-agent:agent-model';

export const AGENT_MODEL_OPTIONS = [
  { id: 'auto', label: '自动 · 智能匹配' },
  { id: 'moonshot:kimi-k3.1-pro', label: 'Kimi K3.1 Pro (直连) · 推荐' },
  { id: 'sub2api:gpt-6.2-sol', label: 'GPT-6.2 Sol (Sub2API)' },
  { id: 'sub2api:gpt-6.3-astra', label: 'GPT-6.3 Astra (Sub2API) · 旗舰' },
  { id: 'moonshot:kimi-k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed (直连)' },
] as const;

export type AgentModelId = typeof AGENT_MODEL_OPTIONS[number]['id'];
export const DEFAULT_AGENT_MODEL = AGENT_MODEL_OPTIONS[0].id;

// 仅迁移旧版画布 Agent 下拉选项，保留其他显式配置的模型。
const retiredAgentModels = new Set([
  'runninghub:anthropic/claude-sonnet-5.5',
  'apimart:claude-sonnet-5-5',
  'apimart:claude-opus-5-5',
  'apimart:gpt-6.1-sol',
]);

export function resolveAgentTextModel(value: unknown): string {
  const model = String(value || '').trim();
  return !model || retiredAgentModels.has(model.toLowerCase()) ? DEFAULT_AGENT_MODEL : model;
}

export function readStoredAgentModel(): AgentModelId {
  try {
    const stored = resolveAgentTextModel(localStorage.getItem(AGENT_MODEL_STORAGE_KEY));
    if (AGENT_MODEL_OPTIONS.some((item) => item.id === stored)) {
      return stored as AgentModelId;
    }
  } catch {
    /* localStorage 不可用时使用默认模型 */
  }
  return DEFAULT_AGENT_MODEL;
}

export function writeStoredAgentModel(model: string): AgentModelId {
  const next = AGENT_MODEL_OPTIONS.some((item) => item.id === model)
    ? model as AgentModelId
    : DEFAULT_AGENT_MODEL;
  try {
    localStorage.setItem(AGENT_MODEL_STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
  return next;
}
