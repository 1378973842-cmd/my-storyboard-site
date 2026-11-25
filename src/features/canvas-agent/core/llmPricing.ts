export type LlmUsageTokens = {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  /** 单次请求的总输入 token（含缓存命中/写入），用于阶梯定价判断。 */
  totalInputTokens?: number;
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
  'anthropic/claude': { input: 1.6, cacheWrite: 2.0, cacheRead: 0.08, output: 8.0 },
  'qwen/': { input: 0.295, cacheWrite: 0.368, cacheRead: 0.03, output: 1.177 },
  'qwen/#high': { input: 0.883, cacheWrite: 1.103, cacheRead: 0.089, output: 3.53 },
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

export function pricingForModel(model: string, totalInputTokens = 0): LlmPricing {
  const overrides = envPricing();
  const name = String(model || '');
  if (overrides[name]) return overrides[name];
  for (const [key, value] of Object.entries(overrides)) {
    if (name.startsWith(key)) return value;
  }
  if (/^anthropic\/claude/i.test(name)) return DEFAULT_PRICING['anthropic/claude'];
  if (/^qwen\//i.test(name)) {
    return totalInputTokens > 256_000 ? DEFAULT_PRICING['qwen/#high'] : DEFAULT_PRICING['qwen/'];
  }
  return { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
}

export function calculateLlmCost(model: string, tokens: LlmUsageTokens): LlmCost {
  const input = Math.max(0, Number(tokens.inputTokens) || 0);
  const cacheWrite = Math.max(0, Number(tokens.cacheCreationTokens) || 0);
  const cacheRead = Math.max(0, Number(tokens.cacheReadTokens) || 0);
  const output = Math.max(0, Number(tokens.outputTokens) || 0);
  const totalInputTokens = Math.max(0, Number(tokens.totalInputTokens) || input + cacheWrite + cacheRead);
  const pricing = pricingForModel(model, totalInputTokens);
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
