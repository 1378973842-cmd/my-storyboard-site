import { createHash } from 'node:crypto';
import type { MediaAccess } from '../../../services/ffmpegMediaTools.js';
import type { DeliveredVersion } from '../core/effectLedger.js';
import { isAnthropicTextModel, parseTextLlmModel } from '../../../services/canvasTextLlmBridge.js';
import { VISION_IMAGE_CAP } from '../core/contextSerializer.js';
import { compressImageForGeminiVision } from '../../../services/canvasReplicaAgentBridge.js';
import { compressedVisionUrls, userContentWithImages } from './routeHelpers.js';

type Message = Record<string, unknown>;
export type VisionInput = {
  url: string; source?: string; crop?: number[] | null; label: string; high?: boolean;
  references?: DeliveredVersion[];
};
export function reviewStamp(values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/** 与验收账本同口径。在取图的那份画布快照上签名，避免用回包时的新版本认领旧图。 */
export function referenceImageVersion(node: Record<string, unknown>, url: string): DeliveredVersion {
  return {
    id: String(node.id),
    output: reviewStamp([node.lastCompletedTaskId, node.lastCompletedTaskAt, url]),
    config: reviewStamp([node.prompt, node.model, node.ratio, node.aspectRatio, node.resolution, node.params]),
  };
}
export type ModelContextProfile = {
  hardLimit: number; workingLimit: number; maxOutputTokens: number;
  closingOutputTokens: number; maxBytes: number;
};

function positive(value: unknown, fallback: number) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function modelContextProfile(id: string): ModelContextProfile {
  const { provider, model } = parseTextLlmModel(id);
  // 代理实际窗口由部署配置决定，不能推断为原厂标称窗口。
  const directKimi = provider === 'moonshot' && /^kimi-k3\.1-pro(?:-highspeed)?$/i.test(model);
  const channel = provider.toUpperCase();
  const hardLimit = positive(process.env[`CANVAS_AGENT_HARD_LIMIT_${channel}`],
    directKimi ? 1_000_000 : provider === 'sub2api' || isAnthropicTextModel(id) ? 200_000 : 128_000);
  const workingLimit = Math.min(hardLimit, positive(process.env.CANVAS_AGENT_CONTEXT_LIMIT, 200_000));
  const maxOutputTokens = positive(process.env.CANVAS_AGENT_MAX_TOKENS, 16_384);
  return { hardLimit, workingLimit, maxOutputTokens, closingOutputTokens: Math.min(4096, maxOutputTokens),
    maxBytes: positive(process.env.CANVAS_AGENT_MAX_REQUEST_BYTES, 16 * 1024 * 1024) };
}

export function availableInputBudget(profile: ModelContextProfile, output = profile.maxOutputTokens) {
  const limit = Math.min(profile.workingLimit, profile.hardLimit);
  return limit - output - Math.min(4096, Math.ceil(limit * 0.03));
}

export class PreflightLimit extends Error {}

export function realInputTokens(model: string, usage: Record<string, unknown>) {
  const input = Number(usage.input_tokens ?? usage.prompt_tokens ?? 0);
  // Chat 和 Responses 的 input 已含缓存。仅 Anthropic 分项记账。
  if (!isAnthropicTextModel(model)) return input;
  const details = usage.prompt_tokens_details as Record<string, number> | undefined;
  return input + Number(usage.cache_creation_input_tokens ?? details?.cache_creation_input_tokens ?? details?.cache_write_tokens ?? 0)
    + Number(usage.cache_read_input_tokens ?? details?.cached_tokens ?? usage.cached_tokens ?? 0);
}

export function batchImages(inputs: VisionInput[]) {
  const unique = new Map<string, VisionInput>();
  for (const item of inputs) {
    const key = JSON.stringify([item.source || item.url, item.crop || null]);
    const existing = unique.get(key);
    if (!existing) unique.set(key, { ...item });
    else {
      existing.high ||= item.high;
      if (item.references?.length) existing.references = [...(existing.references || []), ...item.references];
    }
  }
  return [...unique.values()];
}

// 仅估算新增文本。Base64 按图片预算计入，传输字节另按完整序列化结果核算。
function estimateText(value: unknown) {
  const text = JSON.stringify(value, (key, item) => key === 'image_url' ? undefined : item);
  return Math.ceil(Buffer.byteLength(text) / 2) + 8;
}

type Batch = { message: Message; images: VisionInput[]; text: string; temporary: boolean };
type Snapshot = { model: string; messages: Message[]; temporary?: Message; imageTokens: number; images: VisionInput[] };

/** 校验最终出站的视觉块，不能把工具返回的 URL、降级提示文字当作图像。 */
function wireImages(body: Message, tail: number): string[] {
  const messages = body.input ?? body.messages;
  // 视觉消息之后可能还有本轮的上下文预算提醒。不能回溯到历史轮次中相同的图片。
  const content = Array.isArray(messages) ? messages.slice(-tail).flatMap(m => m?.content) : [];
  const images: string[] = [];
  for (const part of content) {
    if (part?.type === 'image_url') images.push(part.image_url?.url);
    if (part?.type === 'input_image') images.push(part.image_url);
    if (part?.type === 'image' && part.source?.type === 'base64') {
      images.push('data:' + part.source.media_type + ';base64,' + part.source.data);
    }
  }
  return images;
}

/** 每个用户 turn 独占。只有尚未送出的批次可变，已发送的前缀绝不重写。 */
export class TurnPreflight {
  private batch?: Batch;
  private sent?: Snapshot;
  private pending?: Snapshot;
  private lastInput = 0;
  visionMs = 0;
  constructor(private root: string, private profileFor = modelContextProfile,
    private compress = compressedVisionUrls, private access?: MediaAccess) {}

  attach(message: Message, text: string, images: VisionInput[], temporary = true) {
    this.batch = { message, text, images: batchImages(images), temporary };
  }

  /** 只在当前请求得到完整回复时确认，失败/截断/被预算丢弃均无回执。 */
  private confirmedImages(result: Message): readonly VisionInput[] {
    if (!this.pending || result.error) return [];
    const choice = Array.isArray(result.choices) ? result.choices[0] : undefined;
    if (choice?.finish_reason !== 'stop' && choice?.finish_reason !== 'tool_calls') return [];
    const reply = choice.message;
    if (reply?.refusal || (!reply?.tool_calls?.length && !String(reply?.content || '').trim())) return [];
    return this.pending.images;
  }

  confirmedToolImages(message: Message, result: Message): readonly string[] {
    if (this.pending?.temporary !== message) return [];
    return this.confirmedImages(result).map(image => image.url);
  }

  confirmedReferences(result: Message): DeliveredVersion[] {
    return this.confirmedImages(result).flatMap(image => image.crop ? [] : image.references || []);
  }

  recordInput(tokens: number) {
    this.sent = this.pending;
    this.pending = undefined;
    if (this.sent) {
      this.sent.imageTokens = Math.min(this.sent.imageTokens, Math.max(0, tokens - this.lastInput));
    }
    this.lastInput = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
    this.batch = undefined;
  }

  async prepare(model: string, messages: Message[], output: number, build: () => Message,
    wire: (body: Message) => Message = body => body) {
    this.pending = undefined;
    const timed = this.batch?.images.length && messages.includes(this.batch.message);
    const start = timed ? Date.now() : 0;
    try {
      return await this.prepareRequest(model, messages, output, build, wire);
    } finally {
      if (timed) this.visionMs += Math.max(0, Date.now() - start);
    }
  }

  private async prepareRequest(model: string, messages: Message[], output: number, build: () => Message,
    wire: (body: Message) => Message) {
    const profile = this.profileFor(model);
    const batch = this.batch && messages.includes(this.batch.message) ? this.batch : undefined;
    const previous = this.sent;
    const anchored = previous?.model === model && this.lastInput > 0;
    const retained = new Set(anchored ? previous.messages : []);
    const removed = anchored && previous.temporary && !messages.includes(previous.temporary);
    const available = availableInputBudget(profile, output);
    const added = messages.filter(m => !retained.has(m) && m !== batch?.message);
    // 只回收明确摘除的临时图片，保留前缀的缓存命中量始终计入窗口。
    const baseline = anchored ? Math.max(0, this.lastInput - (removed ? previous.imageTokens : 0)) : 0;
    const input = baseline + added.reduce((sum, msg) => sum + estimateText(msg), 0);
    const candidates = batch?.images || [];
    const deferred: string[] = [];
    const stages = new Set<string>();
    const reasons = new Set<string>();
    const chosen: Array<{ image: VisionInput; data: string; edge: number }> = [];
    const priority = [...candidates].sort((a, b) => Number(!!b.high) - Number(!!a.high));
    // 每批不超过剩余名额，按优先级收结果。读失败再补位，不预读超限图片。
    for (let i = 0; i < priority.length;) {
      const slots = Math.min(3, VISION_IMAGE_CAP - chosen.length);
      if (!slots) {
        reasons.add('image_cap');
        deferred.push(...priority.slice(i).map(image => image.label));
        break;
      }
      const batchResults = await Promise.all(priority.slice(i, i + slots).map(async image => {
        const edge = image.high ? 1536 : 1024;
        const [data] = await this.compress(this.root, [image.url], edge, this.access);
        return { image, data, edge };
      }));
      for (const item of batchResults) {
        if (item.data) chosen.push(item);
        else { reasons.add('read_failed'); deferred.push(item.image.label + '（读取失败）'); }
      }
      i += batchResults.length;
    }
    chosen.sort((a, b) => candidates.indexOf(a.image) - candidates.indexOf(b.image));
    const lowerFirst = [...chosen].reverse().sort((a, b) => Number(!!a.image.high) - Number(!!b.image.high));
    for (;;) {
      if (batch) {
        const order = chosen.map(c => c.image.label).join('、') || '无';
        const notice = deferred.length
          ? `\n因预算或读取限制未送达：${deferred.join('、')}。不得声称已核验。实际附图顺序以此为准：${order}。`
          : `\n实际附图顺序：${order}。`;
        batch.message.content = userContentWithImages(batch.text + notice, chosen.map(c => c.data));
      }
      const body = build();
      let outbound = wire(body);
      let bytes = Buffer.byteLength(JSON.stringify(outbound));
      // 收口保留工具定义仅为复用缓存，不能因此挤掉视觉证据或突破网关上限。
      if (body.tool_choice === 'none' && bytes > profile.maxBytes && !isAnthropicTextModel(model)) {
        stages.add('omit_tools');
        reasons.add('bytes');
        delete body.tools;
        delete body.tool_choice;
        outbound = wire(body);
        bytes = Buffer.byteLength(JSON.stringify(outbound));
      }
      // 以最长边对应的正方形保守预留视觉 patch 和消息开销。
      const pixels = chosen.reduce((sum, item) => sum + Math.ceil(item.edge / 24) ** 2 + 128, 0);
      const tokens = input + pixels + (batch ? estimateText(batch.message) : 0)
        + (!anchored && body.tools ? estimateText(body.tools) : 0);
      const fits = bytes <= profile.maxBytes && (tokens <= available || (!anchored && !chosen.length));
      if (bytes > profile.maxBytes) reasons.add('bytes');
      if (tokens > available && (anchored || chosen.length)) reasons.add('tokens');
      if (fits || !chosen.length) {
        if (deferred.length) stages.add('defer_image');
        if (!fits) stages.add('blocked');
        console.log('[canvas-agent] preflight', JSON.stringify({
          requestBytes: bytes, estimatedTokens: tokens, availableInput: available, maxBytes: profile.maxBytes,
          degradeStage: [...stages].join('+') || 'none', limitReason: [...reasons].join('+') || 'none',
        }));
      }
      if (fits) {
        // 移除时的抵扣不能超过实际输入增量，避免小图按最大分辨率过度返还。
        const wireData = batch ? wireImages(outbound, messages.length - messages.lastIndexOf(batch.message)) : [];
        const images: VisionInput[] = [];
        for (const item of chosen) {
          const i = wireData.indexOf(item.data);
          if (i < 0) continue;
          wireData.splice(i, 1);
          images.push(item.image);
        }
        this.pending = { model, messages: messages.slice(), temporary: batch?.temporary ? batch.message : undefined,
          images, imageTokens: Math.floor(pixels / 2) };
        return body;
      }
      const normal = lowerFirst.find(c => !c.image.high && c.edge > 512);
      if (normal) {
        stages.add('resize_512');
        const small = await compressImageForGeminiVision(Buffer.from(normal.data.split(',')[1], 'base64'), 512);
        normal.data = 'data:image/jpeg;base64,' + small.toString('base64');
        normal.edge = 512;
        continue;
      }
      const drop = lowerFirst.shift();
      if (!drop) throw new PreflightLimit('新增内容超过请求预算，需停止调用工具。'
        + (deferred.length ? '未送达图片：' + deferred.join('、') + '。' : ''));
      chosen.splice(chosen.indexOf(drop), 1);
      deferred.push(drop.image.label);
    }
  }
}
