import { VIDEO_MODELS, videoCapability } from '../../../lib/videoModelCapabilities.js';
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

export const SUBTITLE_ERASE_MODEL = 'volc-subtitle-erase-pro';
const VIDEO_DEFAULTS: Record<string, MediaPrice> = {
  [SUBTITLE_ERASE_MODEL]: { videoPerSecond: { default: 0.002 } },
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
  if (overrides[key] || (key === SUBTITLE_ERASE_MODEL && kind !== 'image')) return true;
  if (kind === 'image') return Boolean(IMAGE_DEFAULTS[key]?.image || IMAGE_DEFAULTS[key]?.textToImage);
  if (kind === 'video') return Boolean(videoCapability(model));
  return Boolean(
    IMAGE_DEFAULTS[key]?.image
    || IMAGE_DEFAULTS[key]?.textToImage
    || videoCapability(model)
  );
}

export type MediaPriceTable = Readonly<Record<string, MediaPrice>>;

// 仅投影画布公开模型与计费白名单字段。与记账一致，配置按整个模型替换，不补混默认档位。
export function publicMediaPrices(models: readonly string[], overrides: MediaPriceTable = envPrices()): MediaPriceTable {
  const result: Record<string, MediaPrice> = Object.create(null);
  for (const key of new Set([...models, ...Object.keys(IMAGE_DEFAULTS), ...Object.keys(VIDEO_DEFAULTS)].map(alias))) {
    const source = Object.hasOwn(overrides, key) ? overrides[key] : IMAGE_DEFAULTS[key] || VIDEO_DEFAULTS[key];
    if (!source || typeof source !== 'object') continue;
    const price: MediaPrice = {};
    for (const field of ['image', 'videoPerSecond'] as const) {
      const rates = source[field];
      if (!rates || typeof rates !== 'object') continue;
      price[field] = Object.fromEntries(Object.entries(rates).filter(([tier, value]) =>
        /^(?:default|custom|\d+(?:\.\d+)?[kp]|\d+x\d+)$/.test(tier) && Number.isFinite(value) && value >= 0));
    }
    for (const field of ['textToImage', 'extraReferenceThreshold', 'extraReferenceImageUsd'] as const) {
      const value = source[field];
      if (value !== undefined && Number.isFinite(value) && value >= 0) price[field] = value;
    }
    result[key] = price;
  }
  return result;
}

type MediaCostInput = {
  kind: MediaKind;
  model: string;
  resolution?: string;
  durationSec?: number;
  count?: number;
  channel?: 'edit' | 'text-to-image';
  referenceImages?: number;
  upstreamCostUsd?: number;
};

export function calculateMediaCost(input: MediaCostInput): { costUsd: number; isEstimated: boolean; unitPrice: number; unpriced?: boolean } {
  const upstream = Number(input.upstreamCostUsd);
  if (Number.isFinite(upstream) && upstream > 0) {
    return { costUsd: Math.round(upstream * 1e6) / 1e6, isEstimated: false, unitPrice: upstream };
  }
  const key = alias(input.model);
  const override = envPrices()[key];
  const defaults = input.kind === 'image' ? IMAGE_DEFAULTS[key] : VIDEO_DEFAULTS[key];
  return referenceCost(input, override || defaults);
}

// 结算保留历史的跨档回退。审批前只接受当前档位或明确配置的 default。
function referenceCost(input: MediaCostInput, source: MediaPrice | undefined, preview = false) {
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
    const unit = Number(table[resolution] ?? (preview ? table.default : table['1k'] ?? table['720p'] ?? table.default)) || 0;
    return {
      costUsd: Math.round(unit * count * 1e6) / 1e6,
      isEstimated: true,
      unitPrice: unit,
    };
  }
  const table = source.videoPerSecond;
  if (!table) return { costUsd: 0, isEstimated: true, unitPrice: 0 };
  const resolution = normalizedResolution(input.resolution);
  const unit = Number(table[resolution] ?? (preview ? table.default : table['768p'] ?? table.default)) || 0;
  if (!unit) return { costUsd: 0, isEstimated: false, unpriced: true, unitPrice: 0 };
  const extras = Math.max(0, (Number(input.referenceImages) || 0) - (Number(source.extraReferenceThreshold) || 0));
  const extraCost = extras * (Number(source.extraReferenceImageUsd) || 0);
  return {
    costUsd: Math.round((unit * duration + extraCost) * 1e6) / 1e6,
    isEstimated: true,
    unitPrice: unit,
  };
}

export type RunCostInput = Omit<MediaCostInput, 'upstreamCostUsd'> & {
  aspectRatio?: string;
  referenceVideos?: number;
} | { kind: 'local' } | { kind: 'audio'; model: string; durationSec?: number };

export type RunEstimate =
  | { status: 'priced'; currency: 'USD'; costUsd: number; detail: string }
  | { status: 'unpriced'; detail: string };

export function estimateNodeRunCost(input: RunCostInput | undefined, prices: MediaPriceTable): RunEstimate {
  const unknown: RunEstimate = { status: 'unpriced', detail: '暂无预估' };
  // Seed Audio 按生成时长计费，当前没有可核验的音频秒价，不能借用视频价表。
  if (!input || input.kind === 'audio') return unknown;
  if (input.kind === 'local') return { status: 'priced', currency: 'USD', costUsd: 0, detail: '本地处理' };
  const count = input.count ?? 1;
  const refs = input.referenceImages ?? 0;
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(refs) || refs < 0) return unknown;
  const video = input.kind === 'video';
  const cap = video ? videoCapability(input.model) : undefined;
  if (cap?.inputVideoBilledPerSecond && input.referenceVideos) {
    return { status: 'unpriced', detail: '视频参考按秒计费' };
  }
  if (video && (input.durationSec == null || !Number.isFinite(input.durationSec) || input.durationSec <= 0)) {
    return { status: 'unpriced', detail: '时长待定' };
  }
  const key = alias(cap?.id || input.model);
  const price = Object.hasOwn(prices, key) ? prices[key] : undefined;
  if (!price) return unknown;
  const extras = video ? Math.max(0, refs - (price.extraReferenceThreshold ?? 0)) : 0;
  if (extras && price.extraReferenceThreshold != null && price.extraReferenceImageUsd == null) return unknown;
  // 生成台按份提交，参考图附加费也按每份计入。与每次记账一致，按微美元合计。
  const single = referenceCost({
    ...input, count: 1, channel: input.channel ?? (refs ? 'edit' : 'text-to-image'),
  }, price, true);
  const micros = Math.round(single.costUsd * 1e6) * count;
  if (!(single.unitPrice > 0) || !Number.isSafeInteger(micros) || micros <= 0) return unknown;
  const detail = video
    ? `${input.durationSec}s × ${count} 份${extras && price.extraReferenceImageUsd ? ` · 每份另计 ${extras} 张参考图` : ''}`
    : `${count} 张`;
  return { status: 'priced', currency: 'USD', costUsd: micros / 1e6, detail };
}

export function estimateBatchRunCost(
  nodes: readonly { input?: RunCostInput; selected: boolean }[], prices: MediaPriceTable,
) {
  let totalMicros = 0, pricedCount = 0, unpricedCount = 0;
  const estimates = nodes.map(({ input, selected }) => {
    const estimate = estimateNodeRunCost(input, prices);
    if (selected && estimate.status === 'priced') {
      totalMicros += Math.round(estimate.costUsd * 1e6);
      pricedCount++;
    } else if (selected) unpricedCount++;
    return estimate;
  });
  return { estimates, pricedTotal: totalMicros / 1e6, pricedCount, unpricedCount, selectedCount: pricedCount + unpricedCount };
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

/** 只投影公开计价白名单，未知档位不借用相邻价格。 */
export function mediaPriceSummary(overrides?: MediaPriceTable): string {
  const prices = publicMediaPrices(VIDEO_MODELS.map(m => m.id), overrides);
  const rows: string[] = [];
  for (const [model, price] of Object.entries(prices)) {
    const parts: string[] = [];
    for (const field of ['image','videoPerSecond'] as const) {
      const tiers = new Map<number,string[]>();
      for (const [tier, usd] of Object.entries(price[field] || {})) {
        if (!(usd > 0)) continue;
        const group = tiers.get(usd) || [];
        group.push(tier === 'default' ? '默认' : tier);
        tiers.set(usd,group);
      }
      for (const [usd, group] of tiers) parts.push(group.join('/') + ' $' + usd + (field === 'image' ? '/张' : '/秒'));
    }
    if (price.textToImage) parts.push('纯文生图 $' + price.textToImage + '/张');
    if (!parts.length) continue;
    if (price.extraReferenceImageUsd) parts.push('参考图超出' + (price.extraReferenceThreshold ?? 0) + '张的部分每份另计 $' + price.extraReferenceImageUsd + '/张');
    if (videoCapability(model)?.inputVideoBilledPerSecond) parts.push('含视频参考时暂无预估');
    if (model === SUBTITLE_ERASE_MODEL) parts.push('按原片全长');
    rows.push(model + ' ' + parts.join('，'));
  }
  return '\n\n[媒体参考价 USD] 仅按下列公开单价和实际秒数、份数估算。未列模型或档位请回答“暂无预估，按实际消耗计费”，禁止猜价。纯询价不启动制作。\n' + rows.join('\n');
}

export function mediaPricingNote(): string {
  return '生图/生视频按项目已接入模型的官方参考单价估算，可通过 .env 的 MEDIA_PRICING_JSON 校准。';
}
