import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { existsSync } from "fs";
import path from "path";
import { canAccessUploadPath, isPublishedUpload, ensureGalleryThumbnail, recordFileOwnership } from "./canvasGenerations.js";
import {
  headUploadsObject,
  isOssEnabled,
  signUploadsPutUrl,
  signUploadsUrl,
  signedReadExpiryMs,
  streamUploadsObject,
} from "./ossStore.js";
import { randomUUID, createHash } from "crypto";
import { Readable } from "node:stream";
import { readMediaBytes, validateMediaFile } from "./mediaSafety.js";
import { mapUploadsPathToKey, removePendingUpload, uploadBufferToOss } from "./ossStore.js";

export function decodeUploadWebPath(rawPath: string): string {
  const input = String(rawPath || "");
  let decoded = input;
  try {
    decoded = decodeURIComponent(input);
  } catch {
    decoded = input;
  }
  const normalized = decoded.replace(/\\/g, "/");
  return normalized.startsWith("/uploads/") ? normalized : `/uploads${normalized}`;
}

export function uploadsAbsPath(projectRoot: string, webPath: string): string | null {
  const rel = decodeUploadWebPath(webPath)
    .replace(/^\/uploads\//, "")
    .replace(/\\/g, "/");
  if (!rel || rel.includes("..")) return null;
  const root = path.resolve(projectRoot, "public", "uploads");
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}

function guessContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
  };
  return map[ext] || "application/octet-stream";
}

const PRESIGN_MAX_BYTES = 80 * 1024 * 1024;

function canvasUploadKind(mimeRaw: string, name: string): { kind: string; ext: string } {
  const mime = String(mimeRaw || "").toLowerCase();
  let ext = path.extname(name || "").toLowerCase();
  if (mime.startsWith("video/") || [".mp4", ".webm", ".mov", ".m4v"].includes(ext)) {
    return { kind: "video", ext: ext || ".mp4" };
  }
  if (mime.startsWith("audio/") || [".mp3", ".wav", ".m4a", ".aac", ".ogg"].includes(ext)) {
    return { kind: "audio", ext: ext || ".mp3" };
  }
  if (mime.includes("svg") || ext === ".svg") {
    return { kind: "image", ext: ".svg" };
  }
  if (!ext || ![".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(ext)) ext = ".png";
  return { kind: "image", ext };
}

function serveProtectedUpload(
  db: InstanceType<typeof Database>,
  projectRoot: string,
  req: Request,
  res: Response
): void {
  const webPath = decodeUploadWebPath(req.path);
  const userId = req.authUser?.id ?? null;
  if (!canAccessUploadPath(db, webPath, userId)) {
    res.status(403).json({ error: "无权访问该文件" });
    return;
  }
  // 必须同源输出：302 到 OSS 签名 URL 会让 <img>/<video> 跨域，canvas toBlob/画笔/截帧全部失败。
  // 本地有文件走 sendFile（支持 Range）；否则把 OSS 流经本站发出（同样支持 Range）。
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  const abs = uploadsAbsPath(projectRoot, webPath);
  if (abs && existsSync(abs)) {
    serveLocalFallback(res, projectRoot, webPath);
    return;
  }
  if (!isOssEnabled()) {
    res.status(404).json({ error: "文件不存在" });
    return;
  }
  void serveOssProxy(req, res, projectRoot, webPath);
}

async function serveOssProxy(
  req: Request,
  res: Response,
  projectRoot: string,
  webPath: string
): Promise<void> {
  try {
    if (req.method === "HEAD") {
      const meta = await headUploadsObject(projectRoot, webPath);
      if (!meta) {
        res.status(404).json({ error: "文件不存在" });
        return;
      }
      res.setHeader("Cache-Control", cacheControlForUpload(webPath));
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", meta.mime || guessContentType(webPath));
      if (meta.size > 0) res.setHeader("Content-Length", String(meta.size));
      res.status(200).end();
      return;
    }
    const range = typeof req.headers.range === "string" ? req.headers.range : "";
    const got = await streamUploadsObject(webPath, range ? { range } : undefined);
    if (!got?.stream) {
      res.status(404).json({ error: "文件不存在" });
      return;
    }
    const mime = got.headers["content-type"] || got.headers["Content-Type"] || guessContentType(webPath);
    const length = got.headers["content-length"] || got.headers["Content-Length"];
    const contentRange = got.headers["content-range"] || got.headers["Content-Range"];
    res.status(got.status === 206 || contentRange ? 206 : 200);
    res.setHeader("Cache-Control", cacheControlForUpload(webPath));
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", mime);
    if (length) res.setHeader("Content-Length", length);
    if (contentRange) res.setHeader("Content-Range", contentRange);
    req.on("close", () => {
      try {
        (got.stream as { destroy?: () => void }).destroy?.();
      } catch {
        /* ignore */
      }
    });
    got.stream.pipe(res);
  } catch (err) {
    console.warn("[uploads] OSS 读取失败", (err as Error)?.message);
    if (!res.headersSent) res.status(404).json({ error: "文件不存在" });
  }
}

function serveLocalFallback(
  res: Response,
  projectRoot: string,
  webPath: string
): void {
  const abs = uploadsAbsPath(projectRoot, webPath);
  if (!abs || !existsSync(abs)) {
    res.status(404).json({ error: "文件不存在" });
    return;
  }
  res.setHeader("Cache-Control", cacheControlForUpload(webPath));
  res.type(guessContentType(abs));
  res.sendFile(abs);
}

/** 命中本地缓存也要重新校验当前账号，避免同一浏览器切换账号后复用私有响应。 */
function cacheControlForUpload(_webPath: string): string {
  return "private, no-cache";
}

// 私有媒体必须经过登录态复核，避免可转发的签名 URL 绕过账号权限。
function signedReadForPath(db: InstanceType<typeof Database>, webPath: string): { url: string; via: "oss" | "local"; exp: number } {
  if (/\.svg$/i.test(webPath) || !isPublishedUpload(db, webPath) || !isOssEnabled()) {
    return { url: webPath, via: "local", exp: Date.now() + 8 * 1000 };
  }
  try {
    return { url: signUploadsUrl(webPath), via: "oss", exp: signedReadExpiryMs() };
  } catch (err) {
    console.warn("[uploads/signed]", (err as Error)?.message);
    return { url: webPath, via: "local", exp: Date.now() + 8 * 1000 };
  }
}

/**
 * 登录后可访问 /uploads/*；按 file_ownership / 公共画廊 shared_at 校验。
 * 须在 express.static(public) 之前注册。
 */
export function registerProtectedUploadRoutes(
  app: Express,
  db: InstanceType<typeof Database>,
  projectRoot: string,
  requireAuth: (req: Request, res: Response, next: NextFunction) => void
): void {
  /** 灯箱/预览：只允许已公开的素材使用 OSS 直链。 */
  app.get("/api/uploads/signed", requireAuth, (req, res) => {
    const raw = String(req.query.path || req.query.url || "").trim().split("?")[0];
    let webPath = raw;
    try {
      webPath = decodeURIComponent(raw);
    } catch {
      webPath = raw;
    }
    webPath = webPath.replace(/\\/g, "/");
    if (!webPath.startsWith("/uploads/") || webPath.includes("..")) {
      res.status(400).json({ error: "bad path" });
      return;
    }
    const userId = req.authUser?.id ?? null;
    if (!canAccessUploadPath(db, webPath, userId)) {
      res.status(403).json({ error: "无权访问该文件" });
      return;
    }
    const signed = signedReadForPath(db, webPath);
    res.json({ url: signed.url, via: signed.via, exp: signed.exp });
  });

  /** 开板：视口内缩略图一次签名，避免每张图各打一趟。 */
  app.post("/api/uploads/signed-batch", requireAuth, (req, res) => {
    const rawPaths = Array.isArray(req.body?.paths) ? req.body.paths : [];
    const userId = req.authUser?.id ?? null;
    const urls: Record<string, string> = {};
    let exp = Date.now() + 8 * 1000;
    let via: "oss" | "local" = "local";
    for (const raw of rawPaths.slice(0, 80)) {
      const stripped = String(raw || "").trim().split("?")[0];
      let webPath = stripped;
      try {
        webPath = decodeURIComponent(stripped);
      } catch {
        webPath = stripped;
      }
      webPath = webPath.replace(/\\/g, "/");
      if (!webPath.startsWith("/uploads/") || webPath.includes("..")) continue;
      if (!canAccessUploadPath(db, webPath, userId)) continue;
      const signed = signedReadForPath(db, webPath);
      urls[webPath] = signed.url;
      via = signed.via;
      exp = signed.exp;
    }
    res.json({ urls, via, exp });
  });

  app.post("/api/uploads/presign", requireAuth, (req, res) => {
    const name = String(req.body?.name || "file").slice(0, 180);
    const mime = String(req.body?.mime || "application/octet-stream").slice(0, 120);
    const size = Number(req.body?.size || 0);
    if (!Number.isSafeInteger(size) || size <= 0 || size > PRESIGN_MAX_BYTES) {
      res.status(413).json({ error: "file too large" });
      return;
    }
    const { kind } = canvasUploadKind(mime, name);
    const userId = req.authUser?.id;
    if (!userId) return res.sendStatus(401);
    // PUT 凭据只授予临时对象，不能覆盖校验后已发布的文件。
    const folder = createHash("sha256").update(userId).digest("hex");
    const webPath = '/uploads/pending/' + folder + '/' + randomUUID().replace(/-/g, '');
    if (!isOssEnabled()) {
      res.json({ via: "local", path: webPath, kind });
      return;
    }
    try {
      const contentType = mime || guessContentType(webPath);
      res.json({
        via: "oss",
        path: webPath,
        kind,
        contentType,
        putUrl: signUploadsPutUrl(webPath, { mime: contentType }),
      });
    } catch (err) {
      console.warn("[uploads/presign]", (err as Error)?.message);
      res.json({ via: "local", path: webPath, kind });
    }
  });

  app.post("/api/uploads/complete", requireAuth, async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) return res.sendStatus(401);
    const temp = String(req.body?.path || '');
    const name = String(req.body?.name || '').slice(0, 180);
    const folder = createHash("sha256").update(userId).digest("hex");
    if (!/^\/uploads\/pending\/[a-f0-9]{64}\/[a-f0-9]{32}$/.test(temp) || !temp.startsWith('/uploads/pending/' + folder + '/')) {
      return res.status(403).json({error:'无权完成该上传'});
    }
    try {
      const obj = await streamUploadsObject(temp);
      if (!obj) return res.sendStatus(404);
      const stream = Readable.toWeb(obj.stream as Readable);
      const data = await readMediaBytes(new Response(stream as ReadableStream<Uint8Array>), PRESIGN_MAX_BYTES);
      const media = validateMediaFile(data, name, obj.headers['content-type'] || '');
      if (!media) return res.status(400).json({error:'文件内容与类型不匹配'});
      const url = '/uploads/canvas/canvas_' + randomUUID().replace(/-/g, '') + media.ext;
      await uploadBufferToOss({ key:mapUploadsPathToKey(url), buffer:data, mime:media.mime, meta:{ owner:userId } });
      recordFileOwnership(db, url, userId);
      if (media.kind === 'image') {
        void ensureGalleryThumbnail(projectRoot, url).then(thumb => recordFileOwnership(db, thumb, userId)).catch(() => {});
      }
      return res.json({url, name, kind:media.kind});
    } catch (err) {
      return res.status((err as {status?:number}).status === 413 ? 413 : 502).json({error:'媒体校验或转存失败'});
    } finally {
      void removePendingUpload(temp).catch(() => {});
    }
  });

  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    // public、Vite 与 dist 共用入口，禁止通过别名绕过归属检查。
    let decoded: string;
    try { decoded = decodeURIComponent(req.path).replace(/\\/g, '/'); }
    catch { return res.sendStatus(400); }
    const clean = path.posix.normalize(decoded);
    if (/^\/(?:data|prompts\/custom-skills|projects\.db[^/]*|@fs\/.*\/(?:data|public\/uploads|prompts\/custom-skills)|(?:public|dist)\/uploads)(?:\/|$)/i.test(clean))
      return res.sendStatus(404);
    if (!/^\/uploads(?:\/|$)/i.test(clean)) return next();
    if (!req.path.startsWith('/uploads/') || decoded !== clean || clean.startsWith('/uploads/pending/')) return res.sendStatus(404);
    return requireAuth(req, res, () => serveProtectedUpload(db, projectRoot, req, res));
  });
}

/** 静态资源中间件：跳过 /uploads（由 registerProtectedUploadRoutes 处理） */
export function publicStaticExceptUploads(projectRoot: string) {
  const publicRoot = path.join(projectRoot, "public");
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.path === "/uploads" || req.path.startsWith("/uploads/")) {
      return next();
    }
    return express.static(publicRoot)(req, res, next);
  };
}
