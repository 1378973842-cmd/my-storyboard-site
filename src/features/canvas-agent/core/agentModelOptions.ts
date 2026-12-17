export const AGENT_MODEL_STORAGE_KEY = 'canvas-agent:agent-model';

export const AGENT_MODEL_OPTIONS = [
  { id: 'runninghub:anthropic/claude-sonnet-5.5', label: 'RunningHub · Sonnet 5.5' },
  { id: 'apimart:claude-sonnet-5-5', label: 'APIMart · Sonnet 5.5' },
  { id: 'apimart:claude-opus-5-5', label: 'APIMart · Opus 5.5' },
  { id: 'apimart:gpt-6.1-sol', label: 'APIMart · GPT-6.1 Sol' },
  { id: 'moonshot:kimi-k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed (直连)' },
  { id: 'moonshot:kimi-k3.1-pro', label: 'Kimi K3.1 Pro (直连)' },
] as const;

export type AgentModelId = typeof AGENT_MODEL_OPTIONS[number]['id'];

export function readStoredAgentModel(): AgentModelId {
  try {
    const stored = localStorage.getItem(AGENT_MODEL_STORAGE_KEY);
    if (AGENT_MODEL_OPTIONS.some((item) => item.id === stored)) {
      return stored as AgentModelId;
    }
  } catch {
    /* localStorage 不可用时使用默认模型 */
  }
  return AGENT_MODEL_OPTIONS[0].id;
}

export function writeStoredAgentModel(model: string): AgentModelId {
  const next = AGENT_MODEL_OPTIONS.some((item) => item.id === model)
    ? model as AgentModelId
    : AGENT_MODEL_OPTIONS[0].id;
  try {
    localStorage.setItem(AGENT_MODEL_STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
  return next;
}
