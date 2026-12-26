import multer from 'multer';
import type { Request, RequestHandler } from 'express';

export const MAX_MEDIA_BYTES = 80 * 1024 * 1024;
const MAX_BATCH_BYTES = 128 * 1024 * 1024;
const MAX_BATCH_FILES = 24;
function tooLarge() {
  return Object.assign(new Error('媒体超过大小上限'), { status: 413 });
}

/** 首部只用于提前拒绝，累计解压后的实际字节才是最终上限。 */
export async function readMediaBytes(response: Response, maxBytes = MAX_MEDIA_BYTES): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) maxBytes = MAX_MEDIA_BYTES;
  const reader = response.body?.getReader();
  if (!reader) throw new Error('媒体响应体为空');
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) throw tooLarge();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      total += value.byteLength;
      if (total > maxBytes) throw tooLarge();
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

const formats = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', aac: 'audio/aac', m4a: 'audio/mp4',
} as const;

function signature(b: Buffer): keyof typeof formats | undefined {
  const head = b.toString('latin1', 0, 16);
  if (b.length <= 8 * 1024 * 1024 && /^(?:\xef\xbb\xbf)?\s*</.test(head)) {
    const svg = b.toString('utf8').trim().replace(/^<\?xml\s+[^?]*\?>\s*/i, '');
    if (/^<svg(?:\s|>)/.test(svg) && /<\/svg>\s*$/.test(svg)
      && !/<[!?]|<\s*(?:[\w-]+:)?(?:script|foreignObject|iframe|object|embed|animate\w*|set)\b|\son[\w-]+\s*=|javascript\s*:|@import|[\0\ufffd]/i.test(svg)
      && !/(?:href|src)\s*=\s*['"](?!#|data:image\/(?:png|jpeg|webp);base64,)/i.test(svg)) return 'svg';
    return;
  }
  if (head.startsWith('\x89PNG\r\n\x1a\n') && b.length >= 24 && head.slice(12) === 'IHDR') return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(head)) return 'gif';
  if (head.startsWith('RIFF')) {
    if (head.slice(8, 12) === 'WEBP') return 'webp';
    if (head.slice(8, 12) === 'WAVE') return 'wav';
    if (head.slice(8, 12) === 'AVI ') return 'avi';
  }
  if (head.startsWith('BM') && b.length >= 26 && b.readUInt32LE(2) === b.length) return 'bmp';
  if (head.slice(4, 8) === 'ftyp' && b.length >= 16) {
    const brand = head.slice(8, 12);
    if (/^avi[fs]/.test(brand)) return 'avif';
    if (brand === 'qt  ') return 'mov';
    if (/^M4[AB]/.test(brand)) return 'm4a';
    if (/^(iso.|mp4.|M4V.|avc1|dash|MSNV|3gp.)/.test(brand)) return 'mp4';
  }
  if (head.startsWith('\x1a\x45\xdf\xa3')) {
    const doc = b.toString('latin1', 0, 256);
    if (doc.includes('webm')) return 'webm';
    if (doc.includes('matroska')) return 'mkv';
  }
  if (head.startsWith('fLaC')) return 'flac';
  if (head.startsWith('OggS')) return 'ogg';
  if (b[0] === 255 && (b[1] & 0xf6) === 0xf0) return 'aac';
  if (head.startsWith('ID3') || (b[0] === 255 && (b[1] & 0xe6) === 0xe2)) return 'mp3';
}

export function detectMedia(bytes: Buffer) {
  const ext = signature(bytes);
  if (!ext) return null;
  const mime = formats[ext];
  return { kind: mime.split('/')[0] as 'image' | 'video' | 'audio', ext: '.' + ext, mime };
}

export function validateMediaFile(bytes: Buffer, name: string, declared: string) {
  const actual = detectMedia(bytes);
  const ext = name.toLowerCase().match(/\.[^./\\]+$/)?.[0] || '';
  const mime = declared.toLowerCase().split(';')[0].trim();
  const aliases: Record<string,string> = { '.jpeg':'.jpg', '.jfif':'.jpg', '.m4v':'.mp4', '.oga':'.ogg' };
  const mimes: Record<string,string> = { 'image/jpg':'image/jpeg', 'audio/mp3':'audio/mpeg', 'audio/x-wav':'audio/wav',
    'audio/x-m4a':'audio/mp4', 'video/x-m4v':'video/mp4', 'application/ogg':'audio/ogg' };
  if (actual?.ext === '.webm' && mime === 'audio/webm') return ext && ext !== '.webm' ? null
    : { ...actual, kind: 'audio' as const, mime };
  if (actual?.ext === '.mp4' && ext === '.m4a' && mime === 'audio/mp4') return { kind:'audio' as const, mime, ext };
  if (!actual || (ext && (aliases[ext] || ext) !== actual.ext)
      || (mime && mime !== 'application/octet-stream' && (mimes[mime] || mime) !== actual.mime)) return null;
  return actual;
}

// multer.memoryStorage 在请求结束后才给出文件数组。这里在流入时共享计数，包含 chunked 请求。
const received = new WeakMap<Request, number>();
const batchLimits = new WeakMap<Request, number>();
export const boundedMediaStorage: multer.StorageEngine = {
  _handleFile(req, file, cb) {
    const chunks: Buffer[] = [];
    let size = 0, finished = false;
    file.stream.on('data', (chunk: Buffer) => {
      if (finished) return;
      const total = (received.get(req) || 0) + chunk.length;
      received.set(req, total);
      if (total > (batchLimits.get(req) ?? MAX_BATCH_BYTES)) {
        finished = true;
        chunks.length = 0;
        cb(tooLarge());
        return;
      }
      size += chunk.length;
      chunks.push(chunk);
    });
    file.stream.once('end', () => {
      if (!finished) cb(null, { buffer: Buffer.concat(chunks, size), size });
    });
  },
  _removeFile(_req, file, cb) { file.buffer = Buffer.alloc(0); cb(null); },
};

export const boundedImageStorage: multer.StorageEngine = {
  _handleFile(req, file, cb) {
    boundedMediaStorage._handleFile(req, file, (err, info) => {
      if (err || !info?.buffer) return cb(err || new Error('未收到文件'));
      const actual = validateMediaFile(info.buffer, file.originalname, file.mimetype);
      if (!actual || !['.jpg', '.png', '.webp', '.gif'].includes(actual.ext)) {
        return cb(new Error('图片内容与类型不匹配，仅支持 JPG / PNG / WebP / GIF'));
      }
      cb(null, info);
    });
  },
  _removeFile: boundedMediaStorage._removeFile,
};

export function uploadErrorStatus(error: {status?: number; code?: string}) {
  return error.status === 413 || /^LIMIT_(FILE_SIZE|FILE_COUNT|FIELD_VALUE|FIELD_COUNT|PART_COUNT)$/.test(error.code || '') ? 413 : 400;
}

export function mediaUpload(field: string, single = false, fileSize = MAX_MEDIA_BYTES, batchSize = MAX_BATCH_BYTES): RequestHandler {
  const upload = multer({ storage: boundedMediaStorage, limits: { fileSize, files: single ? 1 : MAX_BATCH_FILES, fields: 16, fieldSize: 65536 } });
  const parse = single ? upload.single(field) : upload.array(field, MAX_BATCH_FILES);
  return (req, res, next) => {
    batchLimits.set(req, Math.min(batchSize, MAX_BATCH_BYTES));
    if (Number(req.headers['content-length']) > MAX_BATCH_BYTES + 1024 * 1024) return res.status(413).json({ error:'上传总量超过 128 MiB' });
    parse(req, res, (error: any) => {
      if (error) {
        const limited = uploadErrorStatus(error) === 413;
        return res.status(limited ? 413 : 400).json({ error: limited ? '最多 24 个文件，单文件 80 MiB，合计 128 MiB' : '上传格式不合法' });
      }
      const files = req.file ? [req.file] : (req.files || []) as Express.Multer.File[];
      if (!files.length) return res.status(400).json({ error:'未收到媒体文件' });
      for (const file of files) {
        const media = validateMediaFile(file.buffer, file.originalname, file.mimetype);
        if (!media) return res.status(400).json({ error:'文件头与媒体类型不匹配，文档请使用上传脚本入口，SVG 仅支持静态内容' });
        file.mimetype = media.mime;
      }
      next();
    });
  };
}
