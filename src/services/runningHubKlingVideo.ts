import type { VideoJob } from './runningHubVideoAdapter.js';

export function klingFrames(images: VideoJob['images']) {
  const slots: { firstImageUrl?: string; lastImageUrl?: string } = {};
  for (const { url, role } of images) {
    if (!role || role === 'reference') continue;
    if (role !== 'first_frame' && role !== 'last_frame') throw new Error('可灵仅支持首帧和尾帧');
    const field = role === 'first_frame' ? 'firstImageUrl' : 'lastImageUrl';
    if (slots[field]) throw new Error('可灵首帧或尾帧重复');
    slots[field] = url;
  }
  for (const image of images.filter(i => !i.role || i.role === 'reference')) {
    slots[slots.firstImageUrl ? 'lastImageUrl' : 'firstImageUrl'] = image.url;
  }
  return slots;
}

export function klingVideo({ p, common: { duration, ...base }, images }: VideoJob) {
  const image = images.length > 0;
  const override = image ? process.env.RUNNINGHUB_KLING_45_IMAGE_PATH : process.env.RUNNINGHUB_KLING_45_TEXT_PATH;
  return {
    path: override?.trim() || `/openapi/v2/kling-v4.5-preview/${image ? 'image' : 'text'}-to-video`,
    body: { ...base, ...(duration === 'auto' ? {} : { duration }),
      ...(image ? klingFrames(images) : { aspectRatio: p.aspect_ratio ?? 'adaptive' }) },
  };
}
