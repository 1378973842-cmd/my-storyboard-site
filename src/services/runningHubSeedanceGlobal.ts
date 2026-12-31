import type { VideoJob } from './runningHubVideoAdapter.js';

const endpoints: Record<string, [string, string]> = {
  'seedance-2.5-global': ['RUNNINGHUB_SEEDANCE_25_GLOBAL_PATH', '/openapi/v2/bytedance/seedance-2.5-global-token/multimodal-video'],
  'seedance-2.6-global': ['RUNNINGHUB_SEEDANCE_26_GLOBAL_PATH', '/openapi/v2/bytedance/seedance-2.6-global-token/multimodal-video'],
  'seedance-2.6-flash-global': ['RUNNINGHUB_SEEDANCE_26_FLASH_GLOBAL_PATH', '/openapi/v2/bytedance/seedance-2.6-flash-global-token/multimodal-video'],
};

export function seedanceGlobal({ model, p, common, images, videoUrls, audioUrls }: VideoJob) {
  const [override, path] = endpoints[model.id];
  const mode = p.omniReferenceTaskType ?? 'auto';
  return {
    path: process.env[override]?.trim() || path,
    body: {
      ...common, duration: mode === 'edit' ? '-1' : common.duration,
      ratio: mode === 'edit' || mode === 'extend' ? 'adaptive' : p.aspect_ratio ?? 'adaptive',
      imageUrls: images.map(i => i.url), videoUrls, audioUrls,
      generateAudio: p.generate_audio ?? true, realPersonMode: p.real_person_mode ?? true,
      conversionSlots: p.conversionSlots ?? ['all'], returnLastFrame: p.returnLastFrame ?? false,
      bitrateMode: p.bitrateMode ?? 'standard', seed: p.seed, outputFormat: p.outputFormat ?? 'mp4',
      omniReferenceTaskType: mode,
      ...(model.previewUpgrade ? { draft: p.draft ?? false } : {}),
    },
  };
}
