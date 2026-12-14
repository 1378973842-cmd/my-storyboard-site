/**
 * Slots 工作区独立前端图片上传封装（与画布 engine 完全解耦）：
 * - 校验常见图片格式（PNG / JPG / WebP / GIF / SVG）与体积上限（80MB）
 * - 优先 POST /api/uploads/presign → OSS PUT → POST /api/uploads/complete
 * - 若 via === 'local' 或预签名异常，自动回退 POST /api/ai/upload
 */

const SUPPORTED_MIME_SET = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

const SUPPORTED_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const MAX_UPLOAD_BYTES = 80 * 1024 * 1024;

export const SLOTS_NB3_ASPECT_RATIOS = [
  '1:1',
  '1:4',
  '4:1',
  '1:8',
  '8:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
] as const;

export type UploadedSlotsImage = {
  url: string;
  name: string;
  kind: string;
};

export function isSupportedSlotsImageFile(file: File): boolean {
  const mime = String(file.type || '').toLowerCase();
  if (SUPPORTED_MIME_SET.has(mime)) return true;
  return SUPPORTED_EXT_RE.test(String(file.name || '').trim());
}

async function uploadViaServerFallback(file: File, fileName: string): Promise<UploadedSlotsImage> {
  const form = new FormData();
  form.append('files', file, fileName);
  const res = await fetch('/api/ai/upload', {
    method: 'POST',
    credentials: 'same-origin',
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as {
    files?: Array<{ url?: string; name?: string; kind?: string }>;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data?.error || `上传图片失败（HTTP ${res.status}）`);
  }
  const first = Array.isArray(data?.files) ? data.files[0] : undefined;
  if (!first?.url) {
    throw new Error('服务器未返回有效的图片地址');
  }
  return {
    url: String(first.url),
    name: String(first.name || fileName),
    kind: String(first.kind || 'image'),
  };
}

export async function uploadSlotsImage(file: File): Promise<UploadedSlotsImage> {
  if (!file || !(file instanceof File)) {
    throw new Error('请选择有效的图片文件');
  }
  if (!isSupportedSlotsImageFile(file)) {
    throw new Error('仅支持 PNG、JPG、WebP、GIF 或 SVG 格式图片');
  }
  if (file.size <= 0) {
    throw new Error('图片文件为空，无法上传');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('单张图片不能超过 80MB');
  }

  const fileName = String(file.name || 'slots-asset.png').trim() || 'slots-asset.png';
  const mime = String(file.type || '').trim() || 'image/png';

  try {
    const presignRes = await fetch('/api/uploads/presign', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: fileName,
        mime,
        size: file.size,
      }),
    });

    if (!presignRes.ok) {
      throw new Error(`presign ${presignRes.status}`);
    }

    const pre = (await presignRes.json()) as {
      via?: string;
      path?: string;
      kind?: string;
      contentType?: string;
      putUrl?: string;
    };

    if (pre.via !== 'oss' || !pre.putUrl || !pre.path) {
      return await uploadViaServerFallback(file, fileName);
    }

    const putRes = await fetch(pre.putUrl, {
      method: 'PUT',
      body: file,
      headers: {
        'Content-Type': pre.contentType || mime,
      },
    });
    if (!putRes.ok) {
      throw new Error(`oss put ${putRes.status}`);
    }

    const completeRes = await fetch('/api/uploads/complete', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: pre.path,
        name: fileName,
      }),
    });
    if (!completeRes.ok) {
      throw new Error(`complete ${completeRes.status}`);
    }
    const done = (await completeRes.json()) as {
      url?: string;
      name?: string;
      kind?: string;
    };
    return {
      url: String(done.url || pre.path),
      name: String(done.name || fileName),
      kind: String(done.kind || pre.kind || 'image'),
    };
  } catch {
    return await uploadViaServerFallback(file, fileName);
  }
}
