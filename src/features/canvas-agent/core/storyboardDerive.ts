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
  // Accept a single explicit model ID/name, never a partial family match.
  const mentions = VIDEO_MODELS.filter(c => [c.id, c.label, ...c.aliases].some(name => {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9_.-])${literal}(?![a-z0-9_.-])`, 'i').test(request);
  }));
  const preferred = mentions.length === 1 ? mentions[0].id : selected?.model || ledgerModel;
  const chosen = videoCapability(preferred);
  const requested = Number(request.match(/(?:^|[^\d.\-])([0-9]+)\s*(?:秒|s\b)/i)?.[1]
    || index.match(/(?:要求时长|目标时长)\s*[:：]\s*(\d+)/)?.[1] || selected?.duration);
  const model = chosen || models.find(c => requested >= c.min && requested <= c.max) || models[0] || VIDEO_MODELS[0];
  const duration = requested > 0 ? requested : model.max;
  const issue = (preferred && !chosen) || !models.includes(model)
    ? '所选视频模型不可用，请先从 availableModels.video 中选择。'
    : videoDurationIssue(model, duration);
  return {
    model, duration, issue, selected: Boolean(selected || mentions.length),
    capacityText: models.map(c => `| ${c.id} | ${c.max} | ${c.min} |`).join('\n'),
  };
}

export function videoDurationIssue(model: VideoCapability, duration: number) {
  if (duration > model.max) return `${model.label} 单段上限 ${model.max}s，目标 ${duration}s。请先选择换长时长模型或拆段尾帧接力（需支持返回尾帧）。`;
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
