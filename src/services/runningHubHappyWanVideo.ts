import type { VideoJob } from './runningHubVideoAdapter.js';

export function happyWan({ model, p, common, images, videoUrls, audioUrls }: VideoJob) {
  const refs = Boolean(images.length || videoUrls.length || audioUrls.length);
  const override = `RUNNINGHUB_HAPPYWAN_${model.hdr ? 'PRIME' : 'STANDARD'}_${refs ? 'REFERENCE' : 'TEXT'}_PATH`;
  return {
    path: process.env[override]?.trim() || `/openapi/v2/alibaba/${model.id}/${refs ? 'reference' : 'text'}-to-video`,
    body: {
      ...common, aspectRatio: p.aspect_ratio ?? 'adaptive', audio: p.generate_audio ?? true,
      returnLastFrame: p.returnLastFrame ?? false, outputFormat: p.outputFormat ?? 'mp4',
      ...(model.hdr ? { dynamicRange: p.dynamicRange ?? 'sdr' } : {}),
      ...(refs ? { referenceTaskType: p.referenceTaskType ?? 'reference',
        imageUrls: images.map(i => i.url), videoUrls, audioUrls } : {}),
    },
  };
}
