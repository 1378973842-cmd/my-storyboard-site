import { videoCapability } from '../../../lib/videoModelCapabilities.js';
export type MediaKind = 'image' | 'video';

export type MediaPrice = {
  image?: Record<string, number>;
  /** 官方稳定文生图通道：按次固定价，优先于分辨率档位。 */
  textToImage?: number;
  videoPerSecond?: Record<string, number>;
  extraReferenceThreshold?: number;
  extraReferenceImageUsd?: number;
};

const IMAGE_DEFAULTS: Record<string, MediaPrice> = {
  'nano-banana-pro': {
    image: { '1k': 0.06, '2k': 0.06, '4k': 0.07 },
    textToImage: 0.12,
  },
  'nano-banana-2': { image: { '1k': 0.027, '2k': 0.027, '4k': 0.027 } },
  'nano-banana-2.1': { image: { '1k': 0.03, '2k': 0.03, '4k': 0.03 } },
  'nano-banana-3': { image: { '1k': 0.04, '2k': 0.06, '4k': 0.09, '8k': 0.14 } },
  'seedream-5.5': {
    image: { '1k': 0.06, '1.5k': 0.06, '720p': 0.06, '1080p': 0.08, '2k': 0.12, '4k': 0.24 },
  },
  'gpt-image-2': { image: { '1k': 0.015, '2k': 0.015, '4k': 0.015 } },
  'gpt-image-2-稳定': { image: { '1k': 0.009, '2k': 0.009, '4k': 0.009 } },
  'gpt-image-2.5': { image: { '1k': 0.05, '2k': 0.05, '4k': 0.05 } },
  'midjourneyV8.1': { image: { '1k': 0.09, '2k': 0.09, '4k': 0.09 } },
  niji7: { image: { '1k': 0.09, '2k': 0.09, '4k': 0.09 } },
};

const VIDEO_DEFAULTS: Record<string, MediaPrice> = {
  'seedance-2.0': { videoPerSecond: { default: 0.10 } },
  'hailuo-h3': {
    videoPerSecond: { '768p': 0.077, '2k': 0.12 },
    extraReferenceThreshold: 5,
    extraReferenceImageUsd: 0.04,
  },
};

function normalizedResolution(resolution?: string): string {
  const text = String(resolution || '').trim().toLowerCase();
  if (text === '8kp' || text === '4320p') return '8k';
  if (text === '4kp' || text === '2160p' || text === 'native4k') return '4k';
  if (text === '2kp' || text === '1440p') return '2k';
  if (text === '768p' || text === '768') return '768p';
  if (text === '720' || text === '720p' || text === 'native1080p') return text === 'native1080p' ? '1080p' : '720p';
  if (text === '1080') return '1080p';
  if (text === '1.5k' || text === '1536') return '1.5k';
  return text || '1k';
}

function alias(model: string): string {
  const name = String(model || '').trim();
  if (name === 'nano-banana-pro-稳定' || name === 'nano-banana-pro-4k') return 'nano-banana-pro';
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
  if (kind === 'image') return Boolean(IMAGE_DEFAULTS[key]?.image || IMAGE_DEFAULTS[key]?.textToImage);
  if (kind === 'video') return Boolean(videoCapability(model));
  return Boolean(
    IMAGE_DEFAULTS[key]?.image
    || IMAGE_DEFAULTS[key]?.textToImage
    || videoCapability(model)
  );
}

export function calculateMediaCost(input: {
  kind: MediaKind;
  model: string;
  resolution?: string;
  durationSec?: number;
  count?: number;
  channel?: 'edit' | 'text-to-image';
  referenceImages?: number;
  upstreamCostUsd?: number;
}): { costUsd: number; isEstimated: boolean; unitPrice: number; unpriced?: boolean } {
  const upstream = Number(input.upstreamCostUsd);
  if (Number.isFinite(upstream) && upstream > 0) {
    return { costUsd: Math.round(upstream * 1e6) / 1e6, isEstimated: false, unitPrice: upstream };
  }
  const key = alias(input.model);
  const override = envPrices()[key];
  const defaults = input.kind === 'image' ? IMAGE_DEFAULTS[key] : VIDEO_DEFAULTS[key];
  const source = override || defaults;
  const count = input.kind === 'image' ? Math.max(1, Math.floor(Number(input.count) || 1)) : 1;
  const duration = input.kind === 'video' ? Math.max(0, Number(input.durationSec) || 0) : 1;
  if (input.kind === 'video' && (!source?.videoPerSecond || !duration)) return { costUsd: 0, isEstimated: false, unpriced: true, unitPrice: 0 };
  if (!source) return { costUsd: 0, isEstimated: true, unitPrice: 0 };
  if (input.kind === 'image') {
    if (input.channel === 'text-to-image') {
      const flat = Number(source.textToImage) || 0;
      if (flat > 0) return { costUsd: Math.round(flat * count * 1e6) / 1e6, isEstimated: true, unitPrice: flat };
    }
    const table = source.image;
    if (!table) return { costUsd: 0, isEstimated: true, unitPrice: 0 };
    const resolution = normalizedResolution(input.resolution);
    const unit = Number(table[resolution] ?? table['1k'] ?? table['720p'] ?? table.default ?? 0) || 0;
    return {
      costUsd: Math.round(unit * count * 1e6) / 1e6,
      isEstimated: true,
      unitPrice: unit,
    };
  }
  const table = source.videoPerSecond;
  if (!table) return { costUsd: 0, isEstimated: true, unitPrice: 0 };
  const resolution = normalizedResolution(input.resolution);
  const unit = Number(table[resolution] ?? table['768p'] ?? table.default ?? 0) || 0;
  if (!unit) return { costUsd: 0, isEstimated: false, unpriced: true, unitPrice: 0 };
  const extras = Math.max(0, (Number(input.referenceImages) || 0) - (Number(source.extraReferenceThreshold) || 0));
  const extraCost = extras * (Number(source.extraReferenceImageUsd) || 0);
  return {
    costUsd: Math.round((unit * duration + extraCost) * 1e6) / 1e6,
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
  return '生图/生视频按项目已接入模型的官方参考单价估算，可通过 .env 的 MEDIA_PRICING_JSON 校准。';
}
