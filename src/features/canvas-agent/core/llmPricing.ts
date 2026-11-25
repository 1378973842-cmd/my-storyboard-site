export type LlmUsageTokens = {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
};

export type LlmPricing = {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
};

export type LlmCost = {
  costUsd: number;
  cacheSavedUsd: number;
  pricing: LlmPricing;
};

const DEFAULT_PRICING: Record<string, LlmPricing> = {
  'anthropic/claude': { input: 3.0, cacheWrite: 3.75, cacheRead: 0.30, output: 15.0 },
  'qwen/': { input: 0.40, cacheWrite: 0.40, cacheRead: 0.08, output: 1.20 },
};

function envPricing(): Record<string, LlmPricing> {
  try {
    const parsed = JSON.parse(String(process.env.LLM_PRICING_JSON || '{}')) as Record<string, Partial<LlmPricing>>;
    const result: Record<string, LlmPricing> = {};
    for (const [key, value] of Object.entries(parsed || {})) {
      if (!value || typeof value !== 'object') continue;
      const base: LlmPricing = /^anthropic\/claude/i.test(key)
        ? DEFAULT_PRICING['anthropic/claude']
        : /^qwen\//i.test(key)
          ? DEFAULT_PRICING['qwen/']
          : { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
      result[key] = {
        input: Number(value.input) || base.input,
        cacheWrite: Number(value.cacheWrite) || base.cacheWrite,
        cacheRead: Number(value.cacheRead) || base.cacheRead,
        output: Number(value.output) || base.output,
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function pricingForModel(model: string): LlmPricing {
  const overrides = envPricing();
  const name = String(model || '');
  if (overrides[name]) return overrides[name];
  for (const [key, value] of Object.entries(overrides)) {
    if (name.startsWith(key)) return value;
  }
  if (/^anthropic\/claude/i.test(name)) return DEFAULT_PRICING['anthropic/claude'];
  if (/^qwen\//i.test(name)) return DEFAULT_PRICING['qwen/'];
  return { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
}

export function calculateLlmCost(model: string, tokens: LlmUsageTokens): LlmCost {
  const pricing = pricingForModel(model);
  const input = Math.max(0, Number(tokens.inputTokens) || 0);
  const cacheWrite = Math.max(0, Number(tokens.cacheCreationTokens) || 0);
  const cacheRead = Math.max(0, Number(tokens.cacheReadTokens) || 0);
  const output = Math.max(0, Number(tokens.outputTokens) || 0);
  const costUsd = (
    input * pricing.input
    + cacheWrite * pricing.cacheWrite
    + cacheRead * pricing.cacheRead
    + output * pricing.output
  ) / 1_000_000;
  const cacheSavedUsd = cacheRead * Math.max(0, pricing.input - pricing.cacheRead) / 1_000_000;
  return {
    costUsd: Math.round(costUsd * 1e8) / 1e8,
    cacheSavedUsd: Math.round(cacheSavedUsd * 1e8) / 1e8,
    pricing,
  };
}

export function pricingNote(): string {
  return '费用按单价表实时估算，可通过 .env 的 LLM_PRICING_JSON 校准中转站实际费率。';
}
