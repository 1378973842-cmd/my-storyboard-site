import type { VideoCapability } from '../lib/videoModelCapabilities.js';
import type { CanvasVideoPayload } from './canvasVideoBridge.js';
import { compressImageForGeminiVision } from './canvasReplicaAgentBridge.js';
import { getRunningHubEnv, resolveMediaUrls } from './runningHubHailuoVideo.js';
import { resolveInputsToRunningHubUrls, submitAndPollRunningHub } from './runningHubStoryboardImage.js';
import { seedanceGlobal } from './runningHubSeedanceGlobal.js';
import { happyWan } from './runningHubHappyWanVideo.js';
import { klingVideo } from './runningHubKlingVideo.js';

export interface VideoJob {
  model: VideoCapability;
  p: CanvasVideoPayload;
  common: { prompt: string; duration: string; resolution: string; watermark: boolean };
  images: { url: string; role?: string }[];
  videoUrls: string[];
  audioUrls: string[];
}

export async function runVideoAdapter(model: VideoCapability, p: CanvasVideoPayload,
  projectRoot: string, hooks: Parameters<typeof submitAndPollRunningHub>[4]) {
  const env = getRunningHubEnv();
  const images = (p.images || []).map(i => typeof i === 'string' ? { url: i } : { url: i.url!, role: i.role });
  const urls = await resolveInputsToRunningHubUrls(images.map(i => i.url), projectRoot, env, {
    maxInputs: model.maxImages, flattenAlpha: true, compress: compressImageForGeminiVision,
  });
  if (urls.length !== images.length) throw new Error('参考图上传不完整');
  const job: VideoJob = {
    model, p, common: { prompt: p.prompt!.trim(), duration: String(p.duration ?? 5),
      resolution: p.resolution ?? model.defaultResolution, watermark: Boolean(p.watermark) },
    images: images.map((i, n) => ({ ...i, url: urls[n] })),
    videoUrls: await resolveMediaUrls(p.videos || [], projectRoot, env, model.maxVideos),
    audioUrls: await resolveMediaUrls(p.audios || [], projectRoot, env, model.maxAudios),
  };
  const adapter = { seedance: seedanceGlobal, happywan: happyWan, kling: klingVideo }[model.family];
  if (!adapter) throw new Error('未注册的视频适配器');
  const { path, body } = adapter(job);
  return submitAndPollRunningHub(env, path, body, 'canvas-video/' + model.id, hooks);
}

export function upgradeVideo(p: CanvasVideoPayload, sourceId: string,
  hooks: Parameters<typeof submitAndPollRunningHub>[4]) {
  const seed = p.model === 'seedance-2.5-global';
  if (!seed && p.model !== 'kling-4.5-preview') throw new Error('不支持样片升级');
  const path = seed
    ? process.env.RUNNINGHUB_SEEDANCE_25_DRAFT_UPGRADE_PATH || '/openapi/v2/bytedance/seedance-2.5-global-token/draft-to-video'
    : process.env.RUNNINGHUB_KLING_45_DRAFT_UPGRADE_PATH || '/openapi/v2/kling-v4.5-preview/draft-to-video';
  const body = seed
    ? { draftTaskId: sourceId, resolution: p.resolution, outputFormat: p.outputFormat,
        watermark: p.watermark, returnLastFrame: p.returnLastFrame }
    : { taskId: sourceId, watermark: p.watermark };
  return submitAndPollRunningHub(getRunningHubEnv(), path, body, 'canvas-video/upgrade', hooks);
}
