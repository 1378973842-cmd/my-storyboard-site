export type MediaKind = 'image' | 'video';

export type MediaPrice = {
  image?: Record<string, number>;
  videoPerSecond?: Record<string, number>;
};

const IMAGE_DEFAULTS: Record<string, MediaPrice> = {
  'nano-banana-pro': { image: { '720p': 0.04, '1080p': 0.06, '2k': 0.08, '4k': 0.16 } },
  'nano-banana-2': { image: { '720p': 0.04, '1080p': 0.06, '2k': 0.08, '4k': 0.16 } },
  'nano-banana-2.1': { image: { '720p': 0.04, '1080p': 0.06, '2k': 0.08, '4k': 0.16 } },
  'seedream-5.5': { image: { '720p': 0.06, '1080p': 0.08, '2k': 0.12, '4k': 0.24 } },
  'gpt-image-2': { image: { '720p': 0.05, '1080p': 0.07, '2k': 0.10, '4k': 0.20 } },
  'gpt-image-2.5': { image: { '720p': 0.06, '1080p': 0.09, '2k': 0.13, '4k': 0.26 } },
  'midjourneyV8.1': { image: { '720p': 0.05, '1080p': 0.08, '2k': 0.12, '4k': 0.24 } },
  niji7: { image: { '720p': 0.04, '1080p': 0.06, '2k': 0.09, '4k': 0.18 } },
};

const VIDEO_DEFAULTS: Record<string, MediaPrice> = {
  'seedance-2.0': { videoPerSecond: { '480p': 0.03, '720p': 0.05, '1080p': 0.08, '2k': 0.12, '4k': 0.20 } },
  'hailuo-h3': { videoPerSecond: { '480p': 0.04, '720p': 0.06, '768p': 0.06, '1080p': 0.10, '2k': 0.16 } },
};

function normalizedResolution(resolution?: string): string {
  const text = String(resolution || '').trim().toLowerCase();
  if (text === '4kp' || text === '2160p') return '4k';
  if (text === '2kp' || text === '1440p') return '2k';
  if (text === '768p' || text === '720') return '720p';
  if (text === '1080') return '1080p';
  if (text === 'native4k') return '4k';
  if (text === 'native1080p') return '1080p';
  return text || '720p';
}

function alias(model: string): string {
  const name = String(model || '').trim();
  if (name === 'nano-banana-pro-稳定' || name === 'nano-banana-pro-4k') return 'nano-banana-pro';
  if (name === 'gpt-image-2-稳定') return 'gpt-image-2';
  return name;
}

function envPrices(): Record<string, MediaPrice> {
  try {
    const parsed = JSON.parse(String(process.env.MEDIA_PRICING_JSON || '{}')) as Record<string, MediaPrice>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function isIntegratedMediaModel(model: string, kind?: MediaKind): boolean {
  const key = alias(model);
  const overrides = envPrices();
  if (overrides[key]) return true;
  if (kind === 'image') return Boolean(IMAGE_DEFAULTS[key]?.image);
  if (kind === 'video') return Boolean(VIDEO_DEFAULTS[key]?.videoPerSecond);
  return Boolean(IMAGE_DEFAULTS[key]?.image || VIDEO_DEFAULTS[key]?.videoPerSecond);
}

export function calculateMediaCost(input: {
  kind: MediaKind;
  model: string;
  resolution?: string;
  durationSec?: number;
  count?: number;
  upstreamCostUsd?: number;
}): { costUsd: number; isEstimated: boolean; unitPrice: number } {
  const upstream = Number(input.upstreamCostUsd);
  if (Number.isFinite(upstream) && upstream > 0) {
    return { costUsd: Math.round(upstream * 1e6) / 1e6, isEstimated: false, unitPrice: upstream };
  }
  const key = alias(input.model);
  const override = envPrices()[key];
  const defaults = input.kind === 'image' ? IMAGE_DEFAULTS[key] : VIDEO_DEFAULTS[key];
  const table = input.kind === 'image' ? (override?.image || defaults?.image) : (override?.videoPerSecond || defaults?.videoPerSecond);
  if (!table) return { costUsd: 0, isEstimated: true, unitPrice: 0 };
  const resolution = normalizedResolution(input.resolution);
  const unit = Number(table[resolution] ?? table['720p'] ?? table.default ?? 0) || 0;
  const count = input.kind === 'image' ? Math.max(1, Math.floor(Number(input.count) || 1)) : 1;
  const duration = input.kind === 'video' ? Math.max(0, Number(input.durationSec) || 0) : 1;
  return {
    costUsd: Math.round(unit * count * duration * 1e6) / 1e6,
    isEstimated: true,
    unitPrice: unit,
  };
}

export function extractUpstreamCost(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  for (const key of ['consumeMoney', 'cost', 'fee', 'amount', 'price']) {
    const value = Number(record[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  const data = record.data;
  if (data && typeof data === 'object') return extractUpstreamCost(data);
  return null;
}

export function mediaPricingNote(): string {
  return '生图/生视频按项目已接入模型的参考单价估算，可通过 .env 的 MEDIA_PRICING_JSON 校准。';
}
