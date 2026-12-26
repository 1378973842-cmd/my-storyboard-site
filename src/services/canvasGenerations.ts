import type { Express, Request, Response } from "express";
import type Database from "better-sqlite3";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import path from "path";
import sharp from "sharp";
import { v4 as uuidv4 } from "uuid";
import { createRequireAuth } from "./userAuth.js";
import { stripReferenceCostumeLockFromPrompt } from "../lib/nineGrid/nineGridCore.js";
import { isOssEnabled, mapUploadsPathToKey, readUploadsBytes, uploadBufferToOss, uploadsAssetExists } from "./ossStore.js";

export type PersistImageMeta = {
  userId?: string;
  prompt?: string;
  model?: string;
  params?: CanvasGenerationParams;
  canvasId?: string;
  nodeId?: string;
  channel?: 'edit' | 'text-to-image';
  referenceCount?: number;
  taskId?: string;
  slotIndex?: number;
  recordGeneration?: boolean;
};

export type CanvasGenerationParams = {
  size?: string;
  aspect_ratio?: string;
  canvas_resolution?: string;
  canvas_ratio?: string;
  quality?: string;
  provider_id?: string;
  [key: string]: unknown;
};

export type RecordCanvasGenerationInput = {
  userId: string;
  thumbnailPath: string;
  prompt?: string;
  model?: string;
  params?: CanvasGenerationParams;
  canvasId?: string;
  nodeId?: string;
};

export type CanvasGenerationRow = {
  id: string;
  user_id: string;
  thumbnail_path: string;
  prompt: string;
  model: string;
  params_json: string;
  canvas_id: string;
  node_id: string;
  favorited_at: string | null;
  shared_at: string | null;
  created_at: string;
  owner_name?: string;
};

export function createPersistImageHandler(
  db: InstanceType<typeof Database>,
  basePersist: (url: string, owner?: string) => Promise<string>
): (url: string, meta?: PersistImageMeta) => Promise<string> {
  return async (url, meta) => {
    const saved = await basePersist(url, meta?.userId);
    if (!meta?.userId) return saved;
    recordFileOwnership(db, saved, meta.userId);
    if (meta.recordGeneration === false) return saved;
    recordCanvasGeneration(db, {
      userId: meta.userId,
      thumbnailPath: saved,
      prompt: meta.prompt,
      model: meta.model,
      params: meta.params,
      canvasId: meta.canvasId,
      nodeId: meta.nodeId,
    });
    return saved;
  };
}

export function initCanvasGenerationsSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_generations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      thumbnail_path TEXT NOT NULL,
      prompt TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      params_json TEXT NOT NULL DEFAULT '{}',
      canvas_id TEXT NOT NULL DEFAULT '',
      node_id TEXT NOT NULL DEFAULT '',
      shared_at DATETIME,
      favorited_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_gen_user ON canvas_generations(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_canvas_gen_shared ON canvas_generations(shared_at);
    CREATE INDEX IF NOT EXISTS idx_canvas_gen_path ON canvas_generations(thumbnail_path);
    CREATE INDEX IF NOT EXISTS idx_canvas_gen_fav ON canvas_generations(user_id, favorited_at DESC);

    CREATE TABLE IF NOT EXISTS file_ownership (
      relative_path TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_file_owner_user ON file_ownership(user_id);
  `);
  ensureCanvasGenerationsColumn(db, "favorited_at", "DATETIME");
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_canvas_gen_fav ON canvas_generations(user_id, favorited_at DESC)"
  );
}

function ensureCanvasGenerationsColumn(
  db: InstanceType<typeof Database>,
  column: string,
  sqlType: string
): void {
  const cols = db.prepare("PRAGMA table_info(canvas_generations)").all() as { name: string }[];
  if (cols.some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE canvas_generations ADD COLUMN ${column} ${sqlType}`);
}

export function recordFileOwnership(
  db: InstanceType<typeof Database>,
  relativePath: string,
  userId: string
): void {
  const p = normalizeUploadPath(relativePath);
  if (!p || !userId) return;
  db.prepare(
    `INSERT INTO file_ownership (relative_path, user_id) VALUES (?, ?)
     ON CONFLICT(relative_path) DO NOTHING`
  ).run(p, userId);
}

/** 仅当尚无归属时登记，用于迁移旧画布/旧生成图，避免覆盖已有 owner */
export function ensureFileOwnership(
  db: InstanceType<typeof Database>,
  relativePath: string,
  userId: string
): boolean {
  const p = normalizeUploadPath(relativePath);
  if (!p || !userId) return false;
  const result = db
    .prepare(
      `INSERT INTO file_ownership (relative_path, user_id) VALUES (?, ?)
       ON CONFLICT(relative_path) DO NOTHING`
    )
    .run(p, userId);
  return result.changes > 0;
}

/** 登录体系上线前落盘的 AI 图（generated_images 表）补登记到管理员 */
export function backfillLegacyGeneratedImageOwnership(
  db: InstanceType<typeof Database>,
  adminUserId: string
): number {
  if (!adminUserId) return 0;
  const rows = db
    .prepare("SELECT relative_path FROM generated_images")
    .all() as { relative_path: string }[];
  let count = 0;
  for (const row of rows) {
    if (ensureFileOwnership(db, row.relative_path, adminUserId)) count += 1;
  }
  return count;
}

export function guessExtFromMime(mime: string): string {
  const m = (mime || "").toLowerCase();
  if (m.includes("svg")) return "svg";
  if (m.includes("png")) return "png";
  if (m.includes("webp")) return "webp";
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  return "png";
}

export function normalizeUploadPath(raw: string): string {
  const text = String(raw || "").trim().replace(/\\/g, "/");
  if (!text.startsWith("/uploads/")) return "";
  const rel = text.slice("/uploads/".length);
  if (!rel || rel.split('/').some(part => !part || part === '.' || part.includes('..') || /[:%?#\x00-\x1f]|[. ]$/.test(part))) return "";
  return `/uploads/${rel}`;
}

/** 画廊列表存缩略图路径；预览时尽量还原 uploads 下的原图。 */
export function resolveFullUploadPath(projectRoot: string, thumbnailPath: string): string {
  const normalized = normalizeUploadPath(thumbnailPath);
  if (!normalized) return thumbnailPath;
  const galleryMatch = normalized.match(/^\/uploads\/gallery\/(.+)_thumb\.webp$/i);
  if (!galleryMatch) return normalized;
  const baseName = galleryMatch[1];
  const uploadsDir = path.join(projectRoot, "public", "uploads");
  for (const ext of [".jpg", ".jpeg", ".png", ".webp", ".gif"]) {
    const abs = path.join(uploadsDir, `${baseName}${ext}`);
    if (existsSync(abs)) return `/uploads/${baseName}${ext}`;
  }
  return normalized;
}

/**
 * 生成 /uploads/gallery/{base}_thumb.webp 缩略图（画布节点渲染与画廊/成片库共用）。
 * 尺寸取 1024：画布图片节点最短边 496、最长边约 882，1024 保证放大到画布尺寸仍清晰，
 * 同时把 4K 原图压到 WebP，省带宽与解码成本。放大查看/编辑/下载仍走原图。
 */
export async function ensureGalleryThumbnail(
  projectRoot: string,
  sourcePath: string
): Promise<string> {
  const normalized = normalizeUploadPath(sourcePath);
  if (!normalized) return sourcePath;
  if (/\.svg$/i.test(normalized)) return normalized;
  const abs = path.join(projectRoot, "public", normalized.replace(/^\/uploads\//, "uploads/"));
  const base = path.basename(abs, path.extname(abs));
  const thumbRel = `/uploads/gallery/${base}_thumb.webp`;
  const galleryDir = path.join(projectRoot, "public", "uploads", "gallery");
  const thumbAbs = path.join(galleryDir, `${base}_thumb.webp`);
  if (existsSync(thumbAbs) || (await uploadsAssetExists(projectRoot, thumbRel))) return thumbRel;

  const source = existsSync(abs) ? abs : await readUploadsBytes(projectRoot, normalized);
  if (!source) return normalized;

  mkdirSync(galleryDir, { recursive: true });
  try {
    const buf = await sharp(typeof source === "string" ? source : source.buffer)
      .rotate()
      .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    writeFileSync(thumbAbs, buf);
    if (isOssEnabled()) {
      try {
        await uploadBufferToOss({
          key: mapUploadsPathToKey(thumbRel),
          buffer: buf,
          mime: "image/webp",
        });
      } catch (e) {
        console.warn("[thumb] OSS 上传失败，保留本地", (e as Error)?.message);
      }
    }
    return thumbRel;
  } catch {
    return normalized;
  }
}

export function deleteCanvasGenerationByPath(
  db: InstanceType<typeof Database>,
  userId: string,
  thumbnailPath: string
): boolean {
  const thumb = normalizeUploadPath(thumbnailPath);
  if (!thumb || !userId) return false;
  const result = db
    .prepare("DELETE FROM canvas_generations WHERE user_id = ? AND thumbnail_path = ?")
    .run(userId, thumb);
  return result.changes > 0;
}

export function toggleCanvasFavorite(
  db: InstanceType<typeof Database>,
  userId: string,
  input: RecordCanvasGenerationInput
): { favorited: boolean; id: string } {
  const thumb = normalizeUploadPath(input.thumbnailPath);
  if (!thumb || !userId) throw new Error("无效图片路径");

  if (!canAccessUploadPath(db, thumb, userId)) throw Object.assign(new Error("素材不存在或无权访问"), { status: 403 });

  const existing = db
    .prepare(
      "SELECT id, favorited_at, shared_at FROM canvas_generations WHERE user_id = ? AND thumbnail_path = ?"
    )
    .get(userId, thumb) as
    | { id: string; favorited_at: string | null; shared_at: string | null }
    | undefined;

  if (existing?.favorited_at) {
    if (existing.shared_at) {
      db.prepare("UPDATE canvas_generations SET favorited_at = NULL WHERE id = ?").run(existing.id);
    } else {
      db.prepare("DELETE FROM canvas_generations WHERE id = ?").run(existing.id);
    }
    return { favorited: false, id: existing.id };
  }

  const prompt = String(input.prompt ?? "").slice(0, 8000);
  const model = String(input.model ?? "").slice(0, 120);
  const paramsJson = JSON.stringify(input.params ?? {});
  const canvasId = String(input.canvasId ?? "").slice(0, 80);
  const nodeId = String(input.nodeId ?? "").slice(0, 80);

  if (existing) {
    db.prepare(
      `UPDATE canvas_generations
       SET favorited_at = CURRENT_TIMESTAMP, prompt = ?, model = ?, params_json = ?, canvas_id = ?, node_id = ?
       WHERE id = ?`
    ).run(prompt, model, paramsJson, canvasId, nodeId, existing.id);
    return { favorited: true, id: existing.id };
  }

  const id = uuidv4();
  db.prepare(
    `INSERT INTO canvas_generations
      (id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id, favorited_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
  ).run(id, userId, thumb, prompt, model, paramsJson, canvasId, nodeId);
  return { favorited: true, id };
}

export function recordCanvasGeneration(
  db: InstanceType<typeof Database>,
  input: RecordCanvasGenerationInput
): string {
  const thumb = normalizeUploadPath(input.thumbnailPath);
  if (!thumb) return "";
  recordFileOwnership(db, thumb, input.userId);
  const id = uuidv4();
  db.prepare(
    `INSERT INTO canvas_generations
      (id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.userId,
    thumb,
    String(input.prompt ?? "").slice(0, 8000),
    String(input.model ?? "").slice(0, 120),
    JSON.stringify(input.params ?? {}),
    String(input.canvasId ?? "").slice(0, 80),
    String(input.nodeId ?? "").slice(0, 80)
  );
  return id;
}

/** 写入或删除只接受直接归属，已公开的只读路径不能作为所有权凭证。 */
export function ownsUpload(db: InstanceType<typeof Database>, p: string, userId: string) {
  return !!userId && !!db.prepare("SELECT 1 FROM file_ownership WHERE relative_path=? AND user_id=?")
    .get(normalizeUploadPath(p), userId);
}

export function canAccessUploadPath(
  db: InstanceType<typeof Database>,
  relativePath: string,
  userId: string | null
): boolean {
  const p = normalizeUploadPath(relativePath);
  if (!p) return false;
  if (!userId) return false;

  const owner = db.prepare("SELECT user_id FROM file_ownership WHERE relative_path = ?")
    .get(p) as { user_id: string } | undefined;
  // 历史缩略图未单独登记。只按可能的原图主键回查，避免文件名中的下划线被当作通配符。
  const legacyThumb = !owner && p.match(/^\/uploads\/gallery\/([\w-]+)_thumb\.webp$/i);
  if (legacyThumb) {
    const candidates = ["/uploads/", "/uploads/canvas/"].flatMap(dir =>
      ["png", "jpg", "jpeg", "webp", "gif"].map(ext => dir + legacyThumb[1] + "." + ext));
    const src = db.prepare("SELECT user_id FROM file_ownership WHERE relative_path IN (?,?,?,?,?,?,?,?,?,?)")
      .get(...candidates) as { user_id: string } | undefined;
    return !!src && (src.user_id === userId || isPublishedUpload(db, p, src));
  }
  // 旧素材库按登录用户隔离，兼容已入库但尚未登记归属的文件。
  if (!owner) return /^[a-zA-Z0-9_-]+$/.test(userId) && p.startsWith('/uploads/asset-library/' + userId + '/');
  if (owner.user_id === userId) return true;
  return isPublishedUpload(db, p, owner);
}

export function isPublishedUpload(db: InstanceType<typeof Database>, p: string, owner?: {user_id:string}): boolean {
  owner ??= db.prepare("SELECT user_id FROM file_ownership WHERE relative_path=?").get(p) as {user_id:string} | undefined;
  if (!owner) return false;
  // 仅已发布的共享资源可跨账号读取，上传目录本身不构成授权。
  try {
    if (/^\/uploads\/(avatars|covers)\//.test(p))
      return !!db.prepare("SELECT 1 FROM users WHERE id=? AND (avatar_url=? OR cover_url=?)").get(owner.user_id, p, p);
    if (p.startsWith("/uploads/voice/"))
      return !!db.prepare("SELECT 1 FROM studio_voice_posts WHERE author_id=? AND EXISTS (SELECT 1 FROM json_each(images_json) WHERE value=?) LIMIT 1").get(owner.user_id, p);
    if (p.startsWith("/uploads/home-carousel/"))
      return !!db.prepare("SELECT 1 FROM home_carousel WHERE image_url=?").get(p);
  } catch { return false; }
  const shared = db.prepare(
    'SELECT 1 FROM canvas_generations WHERE user_id = ? AND thumbnail_path = ? AND shared_at IS NOT NULL LIMIT 1'
  ).get(owner.user_id, p);
  if (shared) return true;
  // 历史成片库会把主图路径改存为同一作者的缩略图。
  const original = p.match(/^\/uploads\/(?:canvas\/)?([\w-]+)\.(?:jpe?g|png|gif|webp)$/i);
  if (original && db.prepare(`SELECT 1 FROM canvas_generations AS g
    JOIN file_ownership AS f ON f.relative_path=g.thumbnail_path AND f.user_id=g.user_id
    WHERE g.user_id=? AND g.thumbnail_path=? AND g.shared_at IS NOT NULL LIMIT 1`)
    .get(owner.user_id, '/uploads/gallery/' + original[1] + '_thumb.webp')) return true;
  // 仅接受归属者明确发布的完整路径，不匹配正文子串或 SQL 通配符。
  try {
    if (db.prepare(`SELECT 1 FROM gallery_works AS w
      WHERE w.user_id=? AND w.published=1 AND (w.image_path=?
        OR EXISTS (SELECT 1 FROM json_tree(w.images_json) WHERE atom=?)
        OR EXISTS (SELECT 1 FROM json_tree(w.process_steps_json) WHERE atom=?))
      LIMIT 1`).get(owner.user_id, p, p, p)) return true;
  } catch { /* 尚未启用公共画廊 */ }
  return false;
}

function generationMediaKindFromItem(item: {
  thumbnail_path?: string;
  preview_path?: string;
  media_kind?: string;
  kind?: string;
  params?: Record<string, unknown>;
}): "image" | "video" | "audio" {
  const params = item.params && typeof item.params === "object" ? item.params : {};
  const explicit = String(
    item.media_kind || item.kind || params.media_kind || params.kind || ""
  ).toLowerCase();
  if (explicit === "video" || explicit === "audio" || explicit === "image") return explicit;
  const url = String(item.preview_path || item.thumbnail_path || "").split("?")[0].toLowerCase();
  if (/\.(mp4|webm|mov|m4v)$/.test(url)) return "video";
  if (/\.(mp3|wav|m4a|aac|ogg|flac)$/.test(url)) return "audio";
  return "image";
}

export function registerCanvasGenerationsRoutes(
  app: Express,
  db: InstanceType<typeof Database>,
  projectRoot: string
): void {
  const requireAuth = createRequireAuth(db);

  app.get("/api/favorites/paths", requireAuth, (req, res) => {
    try {
      const userId = req.authUser!.id;
      const rows = db
        .prepare(
          `SELECT thumbnail_path FROM canvas_generations
           WHERE user_id = ? AND favorited_at IS NOT NULL`
        )
        .all(userId) as { thumbnail_path: string }[];
      res.json({ paths: rows.map((row) => row.thumbnail_path) });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : "加载收藏失败" });
    }
  });

  app.post("/api/favorites/toggle", requireAuth, (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const result = toggleCanvasFavorite(db, req.authUser!.id, {
        userId: req.authUser!.id,
        thumbnailPath: String(body.thumbnail_path || ""),
        prompt: String(body.prompt || ""),
        model: String(body.model || ""),
        params: (body.params as CanvasGenerationParams) || {},
        canvasId: String(body.canvas_id || ""),
        nodeId: String(body.node_id || ""),
      });
      const row = db
        .prepare(
          `SELECT id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id,
                  favorited_at, shared_at, created_at
           FROM canvas_generations WHERE id = ?`
        )
        .get(result.id) as CanvasGenerationRow | undefined;
      res.json({
        favorited: result.favorited,
        item: row ? parseGenerationRow(row, projectRoot) : null,
      });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : "收藏失败" });
    }
  });

  app.get("/api/my-favorites", requireAuth, (req, res) => {
    try {
      const userId = req.authUser!.id;
      const rows = db
        .prepare(
          `SELECT id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id,
                  favorited_at, shared_at, created_at
           FROM canvas_generations
           WHERE user_id = ? AND favorited_at IS NOT NULL
           ORDER BY favorited_at DESC
           LIMIT 500`
        )
        .all(userId) as CanvasGenerationRow[];
      res.json({ items: rows.map((row) => parseGenerationRow(row, projectRoot)) });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : "加载收藏失败" });
    }
  });

  /** 跨画布历史生成浏览（含未收藏的落盘记录） */
  app.get("/api/canvas-generations", requireAuth, (req, res) => {
    try {
      const userId = req.authUser!.id;
      const q = String(req.query.q || "").trim().slice(0, 120).toLowerCase();
      const kindRaw = String(req.query.kind || "").trim().toLowerCase();
      const kindFilter =
        kindRaw === "video" || kindRaw === "audio" || kindRaw === "image" ? kindRaw : "";
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 80));
      const rows = db
        .prepare(
          `SELECT id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id,
                  favorited_at, shared_at, created_at
           FROM canvas_generations
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT 500`
        )
        .all(userId) as CanvasGenerationRow[];
      const items = rows
        .map((row) => {
          const item = parseGenerationRow(row, projectRoot);
          return { ...item, media_kind: generationMediaKindFromItem(item) };
        })
        .filter((item) => {
          if (kindFilter && item.media_kind !== kindFilter) return false;
          if (!q) return true;
          const hay = `${item.prompt} ${item.model} ${item.canvas_id}`.toLowerCase();
          return hay.includes(q);
        })
        .slice(0, limit);
      res.json({ items });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : "加载历史生成失败" });
    }
  });

  /** 客户端登记一次生成（RH / 其它本地落盘结果 → 成片库） */
  app.post("/api/canvas-generations", requireAuth, (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const thumbnailPath = String(body.thumbnail_path || body.url || "").trim();
      if (!normalizeUploadPath(thumbnailPath)) {
        return res.status(400).json({ error: "无效的本地素材路径" });
      }
      if (!ownsUpload(db, thumbnailPath, req.authUser!.id)) return res.status(403).json({error:"无权登记该文件"});
      const params = (body.params && typeof body.params === "object"
        ? (body.params as CanvasGenerationParams)
        : {}) as CanvasGenerationParams;
      const id = recordCanvasGeneration(db, {
        userId: req.authUser!.id,
        thumbnailPath,
        prompt: String(body.prompt || ""),
        model: String(body.model || ""),
        params,
        canvasId: String(body.canvas_id || body.canvasId || ""),
        nodeId: String(body.node_id || body.nodeId || ""),
      });
      if (!id) return res.status(400).json({ error: "登记失败" });
      const row = db
        .prepare(
          `SELECT id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id,
                  favorited_at, shared_at, created_at
           FROM canvas_generations WHERE id = ?`
        )
        .get(id) as CanvasGenerationRow | undefined;
      res.json({
        success: true,
        id,
        item: row ? parseGenerationRow(row, projectRoot) : null,
      });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : "登记历史生成失败" });
    }
  });

  // GET /api/gallery 已迁至 galleryWorks.ts（含 gallery_works + 旧分享兼容）

  app.post("/api/my-favorites/:id/share", requireAuth, async (req, res) => {
    try {
      const row = getOwnedFavorite(db, req.params.id, req.authUser!.id);
      if (!row) return res.status(404).json({ error: "收藏不存在" });
      if (!ownsUpload(db, row.thumbnail_path, req.authUser!.id)) return res.status(403).json({error:"无权分享该文件"});
      const thumb = await ensureGalleryThumbnail(projectRoot, row.thumbnail_path);
      if (thumb !== row.thumbnail_path) {
        recordFileOwnership(db, thumb, req.authUser!.id);
      }
      db.prepare(
        `UPDATE canvas_generations SET shared_at = CURRENT_TIMESTAMP, thumbnail_path = ? WHERE id = ?`
      ).run(thumb, row.id);
      const updated = db
        .prepare(
          `SELECT id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id,
                  favorited_at, shared_at, created_at FROM canvas_generations WHERE id = ?`
        )
        .get(row.id) as CanvasGenerationRow;
      res.json({ item: parseGenerationRow(updated, projectRoot) });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : "分享失败" });
    }
  });

  app.post("/api/my-favorites/:id/unshare", requireAuth, (req, res) => {
    const row = getOwnedFavorite(db, req.params.id, req.authUser!.id);
    if (!row) return res.status(404).json({ error: "收藏不存在" });
    db.prepare("UPDATE canvas_generations SET shared_at = NULL WHERE id = ?").run(row.id);
    const updated = db
      .prepare(
        `SELECT id, user_id, thumbnail_path, prompt, model, params_json, canvas_id, node_id,
                favorited_at, shared_at, created_at FROM canvas_generations WHERE id = ?`
      )
      .get(row.id) as CanvasGenerationRow;
    res.json({ item: parseGenerationRow(updated, projectRoot) });
  });

  app.delete("/api/my-favorites/:id", requireAuth, (req, res) => {
    const row = getOwnedFavorite(db, req.params.id, req.authUser!.id);
    if (!row) return res.status(404).json({ error: "收藏不存在" });
    if (row.shared_at) {
      db.prepare("UPDATE canvas_generations SET favorited_at = NULL WHERE id = ?").run(row.id);
    } else {
      db.prepare("DELETE FROM canvas_generations WHERE id = ?").run(row.id);
    }
    res.json({ ok: true });
  });
}

function getOwnedFavorite(
  db: InstanceType<typeof Database>,
  id: string,
  userId: string
): CanvasGenerationRow | undefined {
  return db
    .prepare(
      "SELECT * FROM canvas_generations WHERE id = ? AND user_id = ? AND favorited_at IS NOT NULL"
    )
    .get(id, userId) as CanvasGenerationRow | undefined;
}

function parseGenerationRow(row: CanvasGenerationRow, projectRoot?: string) {
  let params: Record<string, unknown> = {};
  try {
    params = JSON.parse(row.params_json || "{}") as Record<string, unknown>;
  } catch {
    params = {};
  }
  const thumbnail_path = row.thumbnail_path;
  const preview_path = projectRoot
    ? resolveFullUploadPath(projectRoot, thumbnail_path)
    : thumbnail_path;
  return {
    id: row.id,
    user_id: row.user_id,
    thumbnail_path,
    preview_path,
    prompt: stripReferenceCostumeLockFromPrompt(row.prompt),
    model: row.model,
    params,
    canvas_id: row.canvas_id,
    node_id: row.node_id,
    favorited_at: row.favorited_at,
    shared_at: row.shared_at,
    created_at: row.created_at,
    owner_name: row.owner_name,
  };
}

export function createProtectedUploadsMiddleware(
  db: InstanceType<typeof Database>,
  projectRoot: string
) {
  return (req: Request, res: Response, next: () => void) => {
    const urlPath = decodeURIComponent(req.path || "");
    if (!urlPath.startsWith("/uploads/")) return next();

    const userId = req.authUser?.id ?? null;
    if (!userId) {
      res.status(401).json({ error: "请先登录" });
      return;
    }

    if (canAccessUploadPath(db, urlPath, userId)) {
      const rel = urlPath.replace(/^\/uploads\//, "");
      const abs = path.join(projectRoot, "public", "uploads", rel);
      if (!abs.startsWith(path.join(projectRoot, "public", "uploads")) || !existsSync(abs)) {
        res.status(404).end();
        return;
      }
      res.sendFile(abs);
      return;
    }

    res.status(403).json({ error: "无权访问此文件" });
  };
}
