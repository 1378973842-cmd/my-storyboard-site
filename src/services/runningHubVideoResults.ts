import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isOssEnabled, uploadCanvasFile } from './ossStore.js';

const types = {
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif',
};
type Ext = keyof typeof types;
function extension(raw: unknown): Ext | undefined {
  const value = String(raw ?? '').toLowerCase().split(';')[0].trim().replace(/^\./, '');
  if (value === 'jpeg') return 'jpg';
  return (Object.keys(types) as Ext[]).find(ext => ext === value || types[ext] === value);
}

function candidates(raw: unknown, fallback: string) {
  const root = raw as Record<string, unknown>;
  const urls = new Map<string, string>();
  for (const obj of [root, root?.data as Record<string, unknown>]) {
    if (!obj) continue;
    const data = obj.results ?? obj.result ?? obj.outputs ?? obj.output;
    for (const item of Array.isArray(data) ? data : [data]) {
      const url = typeof item === 'string' ? item : item?.url ?? item?.download_url ?? item?.downloadUrl;
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) urls.set(url, item.fileType || item.mimeType || '');
    }
  }
  if (!urls.has(fallback)) urls.set(fallback, '');
  return urls;
}

async function download(url: string, hint: string, root: string) {
  const dir = path.join(root, 'public', 'uploads', 'canvas');
  await mkdir(dir, { recursive: true });
  const id = randomUUID();
  const temp = path.join(dir, id + '.part');
  const max = Number(process.env.UPSTREAM_VIDEO_PROXY_MAX_BYTES) || 200 * 1024 * 1024;
  const timeout = Number(process.env.UPSTREAM_VIDEO_PROXY_TIMEOUT_MS) || 30000;
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || !response.body) throw new Error('下载视频产物失败 HTTP ' + response.status);
      const mime = response.headers.get('content-type')?.split(';')[0].toLowerCase();
      const declared = extension(hint);
      const ext = extension(mime) || declared || extension(path.extname(new URL(url).pathname));
      if (declared && ext && types[declared].split('/')[0] !== types[ext].split('/')[0])
        throw new RangeError('上游 fileType 与下载 MIME 类型不一致');
      if (!ext || (mime && mime !== 'application/octet-stream' && !mime.startsWith(types[ext].split('/')[0] + '/')))
        throw new RangeError('无法识别视频或尾帧类型');
      const kind = types[ext].startsWith('video/') ? 'video' : 'image';
      let size = 0;
      if (Number(response.headers.get('content-length')) > max) throw new RangeError('产物超过下载大小限制');
      const reader = response.body.getReader();
      await pipeline(async function* () {
        while (true) {
          const { value: chunk, done } = await reader.read();
          if (done) break;
          size += chunk.byteLength;
          if (size > max) throw new RangeError('产物超过下载大小限制');
          yield chunk;
        }
      }, createWriteStream(temp, { flags: 'wx' }), { signal: controller.signal });
      if (!size) throw new Error('上游产物为空');
      clearTimeout(timer);
      const filename = kind + '_' + id + '.' + ext;
      const file = path.join(dir, filename);
      const local = '/uploads/canvas/' + filename;
      await rename(temp, file);
      if (isOssEnabled()) {
        try { await uploadCanvasFile(local, file, types[ext]); }
        catch { console.warn('[canvas-video] OSS 上传失败，保留本地副本'); }
      }
      return { kind, local };
    } catch (err) {
      await rm(temp, { force: true });
      if (attempt >= 2 || err instanceof RangeError) throw err;
      await new Promise(resolve => setTimeout(resolve, attempt ? 2000 : 800));
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
}

export async function persistVideoOutputs(raw: unknown, fallback: string, root: string) {
  let video: string | undefined, lastFrameUrl: string | undefined, upstream: string | undefined;
  let failedAsset: unknown;
  for (const [url, hint] of candidates(raw, fallback)) {
    let result;
    try {
      result = await download(url, hint, root);
    } catch (error) {
      // URL 顺序不保证视频在前；仍需核验至少一个真实视频成功落盘。
      failedAsset ??= error;
      continue;
    }
    if (result.kind === 'video' && !video) {
      video = result.local;
      upstream = url;
    } else if (result.kind === 'image') lastFrameUrl ??= result.local;
    if (video && lastFrameUrl) break;
  }
  if (!video) throw failedAsset || new Error('上游未返回可识别的视频，不能将尾帧当作视频');
  const warning = failedAsset && !lastFrameUrl ? '主视频已生成，尾帧转存失败。' : undefined;
  return { video, lastFrameUrl, upstream, warning };
}
