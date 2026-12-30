import { VIDEO_MODELS, videoCapability, type VideoCapability } from '../../../lib/videoModelCapabilities.js';
import type { CanvasContextPayload } from '../types.js';
import { draftNarrativeBody } from './planCheck.js';

// Clients choose among registered models. Never accept client-supplied limits as authority.
export function storyboardVideoPlan(context: string, index = '', request = '') {
  let data: Partial<CanvasContextPayload> = {};
  const json = context.match(/```json\s*\n([^\n]+)\n```/)?.[1];
  if (json) {
    try { data = JSON.parse(json) || {}; } catch { /* legacy context */ }
  }
  const ids = data.availableModels?.video;
  const models = Array.isArray(ids)
    ? [...new Set(ids.map(videoCapability).filter((c): c is VideoCapability => Boolean(c)))]
    : VIDEO_MODELS;
  const selected = Array.isArray(data.activeSelectedNodes)
    ? data.activeSelectedNodes.find(n => n?.type === 'video') : undefined;
  const ledgerModel = index.match(/(?:选定模型|模型)\s*[:：]\s*([^\n|]+)/)?.[1]?.trim();
  // 仅采纳明确的型号或单段要求，排除“不要一镜到底”“不用 HappyWan”。
  const positive = request.replace(/(?:不要求|不用|不必|不要|无需|别|拒绝)\s*(?:用\s*)?(?:一镜到底|单段(?:不拆|生成|直出)?|一次生成|happywan(?:[- ](?:standard|prime))?)/gi, '');
  const mentions = VIDEO_MODELS.filter(c => [c.id, c.label, ...c.aliases].some(name => {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9_.-])${literal}(?![a-z0-9_.-])`, 'i').test(positive);
  }));
  const time = request.match(/(?:总时长|全片|共计|合计)\s*[:：]?\s*(\d+)\s*(秒|s\b|分钟)/i)
    || request.match(/(?:^|[^\d.\-])(\d+)\s*(秒|s\b|分钟)/i);
  const requested = time ? Number(time[1]) * (time[2] === '分钟' ? 60 : 1)
    : Number(index.match(/(?:要求时长|目标时长)\s*[:：]\s*(\d+)/)?.[1] || selected?.duration);
  // “一条成片”只描述交付物。只把肯定的单段要求视作长镜头授权。
  const wan = /\bhappywan\b|万相\s*3\.0/i.test(positive);
  const single = /一镜到底|单段不拆|不拆段|单段(?:生成|直出)/.test(positive)
    || (wan && /一次生成|一次出片|单段/.test(positive));
  const named = mentions.length === 1 ? mentions[0].id
    : !mentions.length && wan ? 'happywan-standard' : '';
  const preferred = named || selected?.model || ledgerModel
    || (single && requested > 15 ? 'happywan-standard' : '');
  const chosen = videoCapability(preferred);
  // 按分段选默认档，不能因为整片放得下便自动升级为长视频模型。
  const fitsMin = (c: VideoCapability) => !requested || requested >= c.min;
  const model = chosen || models.find(c => c.max === 15 && fitsMin(c))
    || models.find(fitsMin) || models[0] || VIDEO_MODELS[0];
  const duration = requested > 0 ? requested : model.max;
  const durationSource: 'request' | 'inherited' | 'default' = requested > 0 ? (time ? 'request' : 'inherited') : 'default';
  const unavailable = (preferred && !chosen) || !models.includes(model);
  const defaultSplit = !unavailable && !single && requested > 15
    && (!preferred || (Boolean(named) && model.family === 'happywan'));
  const issue = unavailable
    ? '所选视频模型不可用，请先从 availableModels.video 中选择。'
    : defaultSplit ? `目标 ${duration}s，默认每段不超过 15s，请先发执行计划确认分段与规格，再分段生成并本地拼接。`
      : videoDurationIssue(model, duration);
  return {
    model, duration, durationSource, issue, defaultSplit, selected: Boolean(selected || named),
    capacityText: models.map(c => `| ${c.id} | ${c.max} | ${c.min} |`).join('\n'),
  };
}

export function videoDurationIssue(model: VideoCapability, duration: number) {
  if (duration > model.max) return `${model.label} 单段上限 ${model.max}s，目标 ${duration}s。请确认分段或调整模型与时长，换场并行，仅同镜连续动作才接尾帧。`;
  if (duration < model.min) return `${model.label} 单段最短 ${model.min}s，请调整时长或换模型。`;
  return '';
}

/**
 * 只从 draft 正文切原文，禁止模型重写剧情。
 * 片段拼接必须逐字等于 draftNarrativeBody(draft)。
 */
export function deriveStoryboardFromDraft(
  draft: string,
  totalDuration?: number,
  model: VideoCapability = VIDEO_MODELS[0],
): { storyboard: string; sources: string[] } {
  const body = draftNarrativeBody(draft)
    .replace(/<!--\s*正文结束\s*-->/g, '')
    .trim();
  if (!body) return { storyboard: '', sources: [] };
  const chunks = body
    .split(/(?<=[。！？!?；;])|\n+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  const sources: string[] = [];
  if (chunks.length >= 3) {
    sources.push(...chunks);
  } else {
    const count = Math.min(3, Math.max(1, body.length));
    const size = Math.ceil(body.length / count);
    for (let i = 0; i < count; i += 1) {
      const part = body.slice(i * size, (i + 1) * size);
      if (part) sources.push(part);
    }
  }
  const total = Number(totalDuration) > 0 ? Number(totalDuration) : model.max;
  const boundary = (i: number) => Math.round(total * 10 * i / sources.length);
  const lines: string[] = ['# 分镜表（draft 派生）', ''];
  sources.forEach((source, index) => {
    const duration = (boundary(index + 1) - boundary(index)) / 10;
    lines.push(`## SB-${String(index + 1).padStart(2, '0')}`);
    lines.push(`原文：${source}`);
    lines.push(`时长：${duration}s`);
    lines.push('镜头：待补');
    lines.push('');
  });
  return { storyboard: lines.join('\n'), sources };
}
