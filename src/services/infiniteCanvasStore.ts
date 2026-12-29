import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import { canvasEventBus } from "./canvasEventBus.js";
import { computeTimelineExportDigest, normalizeTimelineSpec, originalVideoId, timelineSourceVersion } from "../lib/timelineSpec.js";
import { detachTimelineBindings, timelineState, validTimelineTransition } from "../lib/infiniteCanvas/canvasConflictMerge.js";
import { canAccessUploadPath } from "./canvasGenerations.js";

const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type CanvasRecord = {
  id: string;
  title: string;
  icon: string;
  kind: "classic" | "smart";
  created_at: number;
  updated_at: number;
  deleted_at?: number;
  node_count: number;
  /** 列表卡片封面：从 output / image / frameStack 等节点提取的首张可用图片 */
  preview_url?: string;
};

export type CanvasDocument = {
  id: string;
  title: string;
  icon: string;
  kind: "classic" | "smart";
  created_at: number;
  updated_at: number;
  deleted_at?: number;
  /** 创建者；缺省表示登录体系上线前的团队共享画布 */
  owner_id?: string;
  nodes: unknown[];
  connections: unknown[];
  viewport: { x: number; y: number; scale: number };
  logs?: unknown[];
  settings?: Record<string, unknown>;
};

export type CanvasAccessContext = {
  userId: string;
  isAdmin?: boolean;
};

export type CanvasPatchOp =
  | { op: "upsert_node"; node: Record<string, unknown> }
  | { op: "patch_node"; nodeId: string; patch: Record<string, unknown> }
  | { op: "remove_node"; nodeId: string }
  | { op: "sync_timeline_inputs"; nodeId: string }
  | { op: "add_edges"; edges: Array<Record<string, unknown>> }
  | { op: "replace_edges"; edges: Array<Record<string, unknown>> };

let canvasDir = "";
let metaDb: InstanceType<typeof Database> | null = null;

type CanvasMetaRow = {
  id: string;
  owner_id: string;
  title: string;
  icon: string;
  kind: string;
  node_count: number;
  preview_url: string;
  collection_id: string;
  created_at: number;
  updated_at: number;
  deleted_at: number;
  mtime_ms: number;
};

function ensureCanvasesMetaSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvases_meta (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT 'Untitled',
      icon TEXT NOT NULL DEFAULT '🧩',
      kind TEXT NOT NULL DEFAULT 'classic',
      node_count INTEGER NOT NULL DEFAULT 0,
      preview_url TEXT NOT NULL DEFAULT '',
      collection_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER NOT NULL DEFAULT 0,
      mtime_ms REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_canvases_meta_owner_updated
      ON canvases_meta(owner_id, deleted_at, updated_at DESC);
  `);
}

function upsertCanvasMetaRow(
  db: InstanceType<typeof Database>,
  doc: CanvasDocument,
  mtimeMs?: number,
): void {
  const rec = toRecord(doc);
  let resolvedMtime = Number(mtimeMs || 0);
  if (!resolvedMtime) {
    try {
      const fp = filePath(rec.id);
      if (existsSync(fp)) resolvedMtime = statSync(fp).mtimeMs;
    } catch {
      resolvedMtime = 0;
    }
  }
  db.prepare(`
    INSERT INTO canvases_meta (
      id, owner_id, title, icon, kind, node_count, preview_url, collection_id,
      created_at, updated_at, deleted_at, mtime_ms
    ) VALUES (
      @id, @owner_id, @title, @icon, @kind, @node_count, @preview_url, '',
      @created_at, @updated_at, @deleted_at, @mtime_ms
    )
    ON CONFLICT(id) DO UPDATE SET
      owner_id = excluded.owner_id,
      title = excluded.title,
      icon = excluded.icon,
      kind = excluded.kind,
      node_count = excluded.node_count,
      preview_url = excluded.preview_url,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at,
      mtime_ms = excluded.mtime_ms
  `).run({
    id: rec.id,
    owner_id: String(doc.owner_id || "").trim(),
    title: rec.title,
    icon: rec.icon,
    kind: rec.kind,
    node_count: rec.node_count,
    preview_url: rec.preview_url || "",
    created_at: rec.created_at,
    updated_at: rec.updated_at,
    deleted_at: rec.deleted_at || 0,
    mtime_ms: resolvedMtime,
  });
}

function deleteCanvasMetaRow(id: string): void {
  if (!metaDb) return;
  try {
    metaDb.prepare("DELETE FROM canvases_meta WHERE id = ?").run(String(id || "").trim());
  } catch {
    /* ignore */
  }
}

function rowToRecord(row: CanvasMetaRow): CanvasRecord {
  return {
    id: row.id,
    title: row.title || "Untitled",
    icon: row.icon || "🧩",
    kind: normalizeKind(row.kind),
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0),
    deleted_at: Number(row.deleted_at || 0),
    node_count: Number(row.node_count || 0),
    ...(row.preview_url ? { preview_url: row.preview_url } : {}),
  };
}

function reconcileCanvasesMeta(db: InstanceType<typeof Database>): void {
  const existingRows = db.prepare("SELECT id, mtime_ms FROM canvases_meta").all() as Array<{
    id: string;
    mtime_ms: number;
  }>;
  const existingMap = new Map<string, number>();
  for (const row of existingRows) {
    existingMap.set(row.id, Number(row.mtime_ms || 0));
  }

  const seenIds = new Set<string>();
  const toUpsert: Array<{ doc: CanvasDocument; mtimeMs: number }> = [];

  for (const name of readdirSync(canvasDir)) {
    if (!name.endsWith(".json")) continue;
    const fileId = name.slice(0, -".json".length);
    const full = path.join(canvasDir, name);
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(full).mtimeMs;
    } catch {
      continue;
    }
    const prevMtime = existingMap.get(fileId);
    if (prevMtime !== undefined && Math.abs(prevMtime - mtimeMs) < 1) {
      seenIds.add(fileId);
      continue;
    }
    try {
      const doc = JSON.parse(readFileSync(full, "utf8")) as CanvasDocument;
      if (!doc || !doc.id) continue;
      seenIds.add(doc.id);
      seenIds.add(fileId);
      toUpsert.push({ doc, mtimeMs });
    } catch {
      /* ignore corrupt files */
    }
  }

  const toDelete: string[] = [];
  for (const id of existingMap.keys()) {
    if (!seenIds.has(id)) toDelete.push(id);
  }

  if (!toUpsert.length && !toDelete.length) return;
  const applySync = db.transaction(() => {
    for (const item of toUpsert) {
      upsertCanvasMetaRow(db, item.doc, item.mtimeMs);
    }
    if (toDelete.length) {
      const delStmt = db.prepare("DELETE FROM canvases_meta WHERE id = ?");
      for (const id of toDelete) delStmt.run(id);
    }
  });
  applySync();
}

export function initInfiniteCanvasStore(
  projectRoot: string,
  db?: InstanceType<typeof Database> | null,
) {
  canvasDir = path.join(projectRoot, "data", "canvases");
  mkdirSync(canvasDir, { recursive: true });
  metaDb = db ?? null;
  if (metaDb) {
    ensureCanvasesMetaSchema(metaDb);
    reconcileCanvasesMeta(metaDb);
  }
}

function nowMs() {
  return Date.now();
}

function sanitizeCanvasId(id: string) {
  const cleaned = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleaned || cleaned !== id || cleaned.length > 120) throw new Error("无效的画布 ID");
  return cleaned;
}

export function canAccessCanvas(doc: CanvasDocument, ctx: CanvasAccessContext | null): boolean {
  if (!ctx?.userId) return false;
  const owner = String(doc.owner_id || "").trim();
  // 无 owner_id 的旧画布仅管理员可见（迁移用）；有 owner 时管理员也只看自己的
  if (!owner) return ctx.isAdmin === true;
  return owner === ctx.userId;
}

function assertCanvasAccess(doc: CanvasDocument, ctx: CanvasAccessContext | null): void {
  if (!canAccessCanvas(doc, ctx)) {
    const err = new Error("无权访问该画布") as Error & { status?: number };
    err.status = 403;
    throw err;
  }
}

function filePath(id: string) {
  return path.join(canvasDir, `${sanitizeCanvasId(id)}.json`);
}

function normalizeKind(kind?: string): "classic" | "smart" {
  return String(kind || "").trim().toLowerCase() === "smart" ? "smart" : "classic";
}

function isImagePreviewUrl(raw: unknown): boolean {
  const url = String(raw || "").trim();
  if (!url) return false;
  const lower = url.toLowerCase().split("?")[0];
  if (lower.startsWith("data:image/")) return true;
  if (/\.(mp4|webm|mov|m4v|avi|mkv)(\b|$)/.test(lower)) return false;
  if (/\.(mp3|wav|ogg|m4a|aac|flac)(\b|$)/.test(lower)) return false;
  return (
    /\.(png|jpe?g|webp|gif|bmp|svg|avif|heic|heif)(\b|$)/.test(lower) ||
    lower.includes("/uploads/")
  );
}

/** 从画布节点中提取一张代表性预览图（优先 output，其次 generator 图台，再 image / frameStack） */
function extractPreviewUrl(doc: CanvasDocument): string {
  const nodes = Array.isArray(doc.nodes) ? (doc.nodes as Record<string, unknown>[]) : [];
  const urls: string[] = [];
  const push = (raw: unknown) => {
    const url = String(raw || "").trim();
    if (!isImagePreviewUrl(url) || urls.includes(url)) return;
    urls.push(url);
  };
  const pushHistoryLike = (node: Record<string, unknown>) => {
    if (Array.isArray(node.history)) {
      for (const item of node.history as unknown[]) {
        if (item && typeof item === "object" && "url" in (item as object)) {
          push((item as { url?: unknown }).url);
        } else {
          push(item);
        }
      }
    }
    if (Array.isArray(node.previewRoundUrls)) {
      for (const u of node.previewRoundUrls) push(u);
    }
  };

  // 自承载节点：九宫格切图/整板、批量海报成功槽、精修复刻生成结果。
  for (const node of nodes) {
    if (Array.isArray(node.croppedUrls)) {
      for (const url of node.croppedUrls as unknown[]) push(url);
    }
    if (node.gridUrl) push(node.gridUrl);
    if (Array.isArray(node.lastBatchSlots)) {
      for (const slot of node.lastBatchSlots as Record<string, unknown>[]) {
        if (String(slot?.status || '') === 'succeeded') push(slot?.url);
      }
    }
    if (
      (node.type === "imageRepairAgent" || node.type === "replicaAgent")
      && Array.isArray(node.generatedOutputs)
    ) {
      for (const out of node.generatedOutputs as unknown[]) {
        if (out && typeof out === "object" && "url" in (out as object)) {
          push((out as { url?: unknown }).url);
        } else {
          push(out);
        }
      }
    }
  }
  if (urls.length) return urls[urls.length - 1];

  for (const node of nodes) {
    if (node.type === "output" && Array.isArray(node.images)) {
      for (const img of node.images as Record<string, unknown>[]) push(img?.url);
    }
  }
  if (urls.length) return urls[urls.length - 1];

  // Gen Console：结果常只在 generator.history，无 Output
  for (const node of nodes) {
    if (node.type === "generator") pushHistoryLike(node);
  }
  if (urls.length) return urls[urls.length - 1];

  for (const node of nodes) {
    if (node.type === "image" && node.mediaKind !== "video") push(node.url);
  }
  if (urls.length) return urls[0];

  // 图层容器：优先底图（拆层结果只有图层节点时也能出封面）
  for (const node of nodes) {
    if (node.type !== "layerGroup" || !Array.isArray(node.layers)) continue;
    const layerList = node.layers as Record<string, unknown>[];
    const base = layerList.find((layer) => layer?.isBase || Number(layer?.zIndex) === 0);
    push(base?.imageUrl);
    if (!base && layerList.length) push(layerList[0]?.imageUrl);
  }
  if (urls.length) return urls[0];

  for (const node of nodes) {
    if (node.type === "frameStack" && Array.isArray(node.images)) {
      for (const img of node.images as Record<string, unknown>[]) push(img?.url);
    }
  }
  if (urls.length) return urls[0];

  for (const node of nodes) {
    if (Array.isArray(node.generatedOutputs)) {
      for (const out of node.generatedOutputs) push(out);
    }
  }
  if (urls.length) return urls[urls.length - 1];

  for (const node of nodes) {
    if (node.type === "group" && Array.isArray(node.items)) {
      for (const childId of node.items) {
        const child = nodes.find((n) => n.id === childId);
        if (child?.type === "image") push(child.url);
      }
    }
  }

  return urls[0] || "";
}

function countNodesWithUrl(nodes: unknown): number {
  if (!Array.isArray(nodes)) return 0;
  let count = 0;
  for (const item of nodes) {
    if (!item || typeof item !== "object") continue;
    const url = String((item as { url?: unknown }).url || "").trim();
    if (url) count += 1;
  }
  return count;
}

function nodeIdSet(nodes: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(nodes)) return ids;
  for (const item of nodes) {
    if (!item || typeof item !== "object") continue;
    const id = String((item as { id?: unknown }).id || "").trim();
    if (id) ids.add(id);
  }
  return ids;
}

/** 两端都还在节点集合里才算一条活边。缺任一端就指向已不存在的节点。 */
function edgeEndpointsLive(edge: unknown, ids: Set<string>): boolean {
  if (!edge || typeof edge !== "object") return false;
  const row = edge as { from?: unknown; to?: unknown };
  const from = String(row.from || "").trim();
  const to = String(row.to || "").trim();
  return Boolean(from && to && ids.has(from) && ids.has(to));
}

/** 本板日志双向合并：任一侧独有记录都保留，避免刷新竞态把今日日志盖成昨天 */
function mergeCanvasLogs(incoming: unknown, existing: unknown): unknown[] {
  const map = new Map<string, Record<string, unknown>>();
  const add = (log: unknown) => {
    if (!log || typeof log !== "object") return;
    const row = log as Record<string, unknown>;
    const id = String(row.id || "").trim();
    const key =
      id ||
      `${row.createdAt || ""}|${JSON.stringify(row.outputs || [])}|${String(row.prompt || "").slice(0, 80)}`;
    const prev = map.get(key);
    if (!prev || Number(row.createdAt || 0) >= Number(prev.createdAt || 0)) {
      map.set(key, row);
    }
  };
  (Array.isArray(existing) ? existing : []).forEach(add);
  (Array.isArray(incoming) ? incoming : []).forEach(add);
  return [...map.values()]
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .slice(0, 500);
}

function readDoc(id: string): CanvasDocument {
  const fp = filePath(id);
  if (!existsSync(fp)) throw new Error("画布不存在");
  return JSON.parse(readFileSync(fp, "utf8")) as CanvasDocument;
}

/** 历史里曾嵌入整颗节点快照 (run.node)，单板可膨胀到百兆，拖垮刷新 */
function slimHistoryEntry(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return entry;
  const item = { ...(entry as Record<string, unknown>) };
  const runRaw = item.run;
  if (!runRaw || typeof runRaw !== "object") return item;
  const run = { ...(runRaw as Record<string, unknown>) };
  delete run.node;
  const reqRaw = run.request;
  if (reqRaw && typeof reqRaw === "object") {
    const req = { ...(reqRaw as Record<string, unknown>) };
    const wf = req.workflow_json;
    if (typeof wf === "string" && wf.length > 240 && wf.trim().startsWith("{")) {
      req.workflow_json = "embedded.json";
    }
    run.request = req;
  }
  item.run = run;
  return item;
}

function slimCanvasNodes(nodes: unknown): unknown[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((node) => {
    if (!node || typeof node !== "object") return node;
    const copy = { ...(node as Record<string, unknown>) };
    if (Array.isArray(copy.history)) {
      copy.history = copy.history.map(slimHistoryEntry);
    }
    return copy;
  });
}

function slimCanvasDocument(doc: CanvasDocument): CanvasDocument {
  return {
    ...doc,
    nodes: slimCanvasNodes(doc.nodes),
  };
}

function writeDocAtomic(doc: CanvasDocument, { bumpUpdatedAt }: { bumpUpdatedAt: boolean }) {
  if (bumpUpdatedAt) doc.updated_at = Math.max(nowMs(), Number(doc.updated_at || 0) + 1);
  const fp = filePath(doc.id);
  if (existsSync(fp)) {
    try {
      const prev = JSON.parse(readFileSync(fp, "utf8")) as CanvasDocument;
      const prevNodeCount = Array.isArray(prev.nodes) ? prev.nodes.length : 0;
      // 仅在有节点的版本上刷新 .bak，避免空画布覆盖最后一次有效备份
      if (prevNodeCount > 0) {
        writeFileSync(`${fp}.bak`, readFileSync(fp));
      }
    } catch {
      /* ignore backup failure */
    }
  }
  // 紧凑 JSON：同样内容比 pretty 小约 2～3 倍，解析/传输更快
  const tmp = `${fp}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc), "utf8");
  try {
    renameSync(tmp, fp);
  } catch {
    // Windows 上目标已存在时 rename 可能失败：回退为直接覆盖写
    writeFileSync(fp, readFileSync(tmp));
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
  if (metaDb) {
    try {
      const mtimeMs = existsSync(fp) ? statSync(fp).mtimeMs : nowMs();
      upsertCanvasMetaRow(metaDb, doc, mtimeMs);
    } catch {
      /* ignore meta index sync failure */
    }
  }
}

function writeDoc(doc: CanvasDocument) {
  const slimmed = slimCanvasDocument(doc);
  writeDocAtomic(slimmed, { bumpUpdatedAt: true });
  doc.updated_at = slimmed.updated_at;
  return slimmed;
}

function toRecord(doc: CanvasDocument): CanvasRecord {
  const preview_url = extractPreviewUrl(doc);
  return {
    id: doc.id,
    title: doc.title || "Untitled",
    icon: doc.icon || "🧩",
    kind: normalizeKind(doc.kind),
    created_at: doc.created_at || 0,
    updated_at: doc.updated_at || 0,
    deleted_at: doc.deleted_at || 0,
    node_count: Array.isArray(doc.nodes) ? doc.nodes.length : 0,
    ...(preview_url ? { preview_url } : {}),
  };
}

function cleanupTrash() {
  const cutoff = nowMs() - TRASH_RETENTION_MS;
  if (metaDb) {
    const expired = metaDb
      .prepare("SELECT id FROM canvases_meta WHERE deleted_at > 0 AND deleted_at < ?")
      .all(cutoff) as Array<{ id: string }>;
    for (const row of expired) {
      try {
        const fp = filePath(row.id);
        if (existsSync(fp)) unlinkSync(fp);
      } catch {
        /* ignore */
      }
      deleteCanvasMetaRow(row.id);
    }
    return;
  }
  for (const name of readdirSync(canvasDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const doc = JSON.parse(readFileSync(path.join(canvasDir, name), "utf8")) as CanvasDocument;
      if (doc.deleted_at && doc.deleted_at < cutoff) {
        unlinkSync(path.join(canvasDir, name));
      }
    } catch {
      /* ignore corrupt files */
    }
  }
}

function iterRecords(deleted: boolean, ctx?: CanvasAccessContext | null): CanvasRecord[] {
  cleanupTrash();
  if (metaDb) {
    if (ctx && !ctx.userId) return [];
    const where: string[] = [deleted ? "deleted_at > 0" : "deleted_at = 0"];
    const params: unknown[] = [];
    if (ctx) {
      if (ctx.isAdmin === true) {
        where.push("(owner_id = '' OR owner_id = ?)");
        params.push(ctx.userId);
      } else {
        where.push("owner_id = ?");
        params.push(ctx.userId);
      }
    }
    const orderBy = deleted ? "deleted_at DESC" : "updated_at DESC";
    const rows = metaDb
      .prepare(`SELECT * FROM canvases_meta WHERE ${where.join(" AND ")} ORDER BY ${orderBy}`)
      .all(...params) as CanvasMetaRow[];
    return rows.map(rowToRecord);
  }
  const out: CanvasRecord[] = [];
  for (const name of readdirSync(canvasDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(readFileSync(path.join(canvasDir, name), "utf8")) as CanvasDocument;
      const doc = maybePersistSlimmed(raw);
      const isDeleted = Boolean(doc.deleted_at);
      if (isDeleted !== deleted) continue;
      if (ctx && !canAccessCanvas(doc, ctx)) continue;
      out.push(toRecord(doc));
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => (deleted ? (b.deleted_at || 0) - (a.deleted_at || 0) : b.updated_at - a.updated_at));
}

export function listCanvases(ctx?: CanvasAccessContext | null) {
  return iterRecords(false, ctx);
}

export function listDeletedCanvases(ctx?: CanvasAccessContext | null) {
  return iterRecords(true, ctx);
}

export function createCanvas(
  payload: { title?: string; icon?: string; kind?: string; owner_id?: string },
  ctx?: CanvasAccessContext | null
) {
  if (!ctx?.userId) {
    const err = new Error("请先登录后再创建画布") as Error & { status?: number };
    err.status = 401;
    throw err;
  }
  const kind = normalizeKind(payload.kind);
  const ts = nowMs();
  const doc: CanvasDocument = {
    id: uuidv4().replace(/-/g, ""),
    title: (payload.title || (kind === "smart" ? "智能画布" : "Untitled")).slice(0, 80),
    icon: (payload.icon || (kind === "smart" ? "sparkles" : "🧩")).slice(0, 32),
    kind,
    owner_id: ctx.userId,
    created_at: ts,
    updated_at: ts,
    nodes: [],
    connections: [],
    viewport: { x: 0, y: 0, scale: 1 },
    logs: [],
    settings: {},
  };
  writeDoc(doc);
  return doc;
}

function maybePersistSlimmed(doc: CanvasDocument): CanvasDocument {
  const slimmed = slimCanvasDocument(doc);
  try {
    const before = Buffer.byteLength(JSON.stringify(doc), "utf8");
    const after = Buffer.byteLength(JSON.stringify(slimmed), "utf8");
    // 打开/列表时顺带瘦身落盘（不改 updated_at），避免每次刷新都读百兆 JSON
    if (before > 2 * 1024 * 1024 && after < before * 0.6) {
      writeDocAtomic(slimmed, { bumpUpdatedAt: false });
    }
  } catch {
    /* ignore rewrite failure */
  }
  return slimmed;
}

export function readCanvasSnapshot(id: string, allowDeleted = false, ctx?: CanvasAccessContext | null) {
  const doc = readDoc(id);
  if (!allowDeleted && doc.deleted_at) throw new Error("画布已在回收站");
  assertCanvasAccess(doc, ctx ?? null);
  return doc;
}

export function getCanvas(id: string, allowDeleted = false, ctx?: CanvasAccessContext | null) {
  return maybePersistSlimmed(readCanvasSnapshot(id, allowDeleted, ctx));
}

/** Agent 回滚用：把画布文档原样拷一份（apply 之前）。 */
export function copyCanvasDocumentTo(id: string, targetPath: string): boolean {
  const fp = filePath(id);
  if (!existsSync(fp)) return false;
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, readFileSync(fp));
  return true;
}

/** Agent 回滚用：读回当时那份文档。 */
export function readCanvasDocumentFile(
  targetPath: string,
): { nodes?: unknown; connections?: unknown; updated_at?: number } | null {
  try {
    return JSON.parse(readFileSync(targetPath, "utf8")) as {
      nodes?: unknown;
      connections?: unknown;
      updated_at?: number;
    };
  } catch {
    return null;
  }
}

/** 每个画布只留最近 keep 份回滚快照，防止数据盘被历史副本吃满。 */
export function pruneCanvasSnapshots(dir: string, keep = 30): number {
  try {
    const names = readdirSync(dir).filter((name) => name.endsWith(".json"));
    if (names.length <= keep) return 0;
    const stamped = names.map((name) => {
      const full = path.join(dir, name);
      let mtime = 0;
      try {
        mtime = statSync(full).mtimeMs;
      } catch {
        /* ignore */
      }
      return { full, mtime };
    }).sort((a, b) => b.mtime - a.mtime);
    const drop = stamped.slice(Math.max(1, Math.floor(keep)));
    drop.forEach((item) => {
      try {
        unlinkSync(item.full);
      } catch {
        /* ignore */
      }
    });
    return drop.length;
  } catch {
    return 0;
  }
}

export function getCanvasMeta(id: string, ctx?: CanvasAccessContext | null) {
  const doc = getCanvas(id, false, ctx);
  return {
    id: doc.id,
    updated_at: doc.updated_at,
    title: doc.title,
    icon: doc.icon,
    kind: doc.kind,
  };
}

type StoredNode = Record<string, unknown>;

/** PUT 使用整板基线，PATCH 的工程改动只能从当前修订前进一版。整批校验后才写盘。 */
function checkTimelineWrites(previous: StoredNode[], next: StoredNode[], ctx: CanvasAccessContext | null | undefined,
  mode: 'put' | 'unversioned' | 'patch', exportingProject?: string) {
  const hasTimeline = (n: StoredNode) => n?.type === 'timeline' || n?.timelineSpec !== undefined
    || n?.sourceTimelineId !== undefined || n?.exportedRevision !== undefined || n?.exportDigest !== undefined;
  if (!previous.some(hasTimeline) && !next.some(hasTimeline)) return;
  const before = new Map(previous.map(n => [n?.id, n]));
  const after = new Map(next.map(n => [n?.id, n]));
  const conflict = () => { throw Object.assign(new Error('剪辑工程或成片版本冲突，请刷新后再试'), { status: 409 }); };
  if (after.size !== next.length) conflict();
  for (const old of previous) {
    if (!timelineState(old)) continue;
    const node = after.get(old.id);
    if (mode === 'unversioned' && JSON.stringify(timelineState(old)) !== JSON.stringify(timelineState(node))) conflict();
    if (node && old.sourceTimelineId && !node.sourceTimelineId && after.has(old.sourceTimelineId)) conflict();
    if (node && old.type === 'timeline' && old.outputNodeId && old.outputNodeId !== node.outputNodeId && after.has(old.outputNodeId)) {
      // 仅服务端导出可从锁定成片分叉，且只能指向本次新建的成片。
      if (exportingProject !== old.id || old.locked === true || before.get(old.outputNodeId)?.locked !== true
        || !node.outputNodeId || before.has(node.outputNodeId)) conflict();
    }
  }
  for (const node of next) {
    const old = before.get(node?.id);
    if (!hasTimeline(node) && !timelineState(old)) continue;
    if (typeof node.id !== 'string' || !node.id.trim()) throw new Error('剪辑节点 ID 无效');
    if (node.type === 'timeline') {
      const spec = normalizeTimelineSpec(node.timelineSpec);
      if (!Number.isSafeInteger(node.revision) || Number(node.revision) < 1) throw new Error('剪辑工程版本无效');
      if (old && (old.type !== 'timeline' || (mode === 'patch' && Number(node.revision) > Number(old.revision) + 1))) conflict();
      if (node.outputNodeId !== undefined && (typeof node.outputNodeId !== 'string' || after.get(node.outputNodeId)?.sourceTimelineId !== node.id)) conflict();
      for (const track of spec.audioTracks) {
        if (track.sourcePath && (!metaDb || !ctx?.userId || !canAccessUploadPath(metaDb, track.sourcePath, ctx.userId))) {
          throw Object.assign(new Error('剪辑音轨无权访问'), { status: 403 });
        }
      }
      node.timelineSpec = spec;
      node.title = String(node.title || '').trim() || '智能剪辑';
    } else if (node.timelineSpec !== undefined) throw new Error('仅剪辑工程可存储 TimelineSpec');
    if (node.sourceTimelineId !== undefined || node.exportedRevision !== undefined || node.exportDigest !== undefined) {
      const project = after.get(node.sourceTimelineId);
      if (node.type !== 'video' || node.model !== 'ffmpeg' || project?.type !== 'timeline') return conflict();
      // 分叉后旧成片保留来源与历史回执。未绑定的副本不能伪造来源或改写回执。
      if (project.outputNodeId !== node.id && (!old?.sourceTimelineId
        || JSON.stringify(timelineState(old)) !== JSON.stringify(timelineState(node)))) conflict();
      if (node.exportedRevision !== undefined || node.exportDigest !== undefined) {
        if (!Number.isSafeInteger(node.exportedRevision) || Number(node.exportedRevision) < 1
          || Number(node.exportedRevision) > Number(project.revision) || typeof node.exportDigest !== 'string' || !node.exportDigest.trim()) conflict();
        // 旧成片可留在画布上对照。覆盖既有回执时，同时复核工程版本和有序素材版本。
        if ((!old && exportingProject === project.id) || (old?.sourceTimelineId && (old.exportDigest !== node.exportDigest
          || old.exportedRevision !== node.exportedRevision || old.url !== node.url))) {
          const spec = normalizeTimelineSpec(project.timelineSpec);
          const versions = [...spec.clips, ...spec.audioTracks].map(item =>
            'sourcePath' in item && item.sourcePath || timelineSourceVersion(after.get(item.sourceNodeId)));
          if (node.exportedRevision !== project.revision || versions.includes('')
            || node.exportDigest !== computeTimelineExportDigest(spec, versions)) conflict();
        }
      }
      node.noGenConsole = true;
    }
    if (!validTimelineTransition(old, node)) conflict();
  }
}

function originalInputs(project: StoredNode, byId: Map<unknown,StoredNode>) {
  const spec = project.timelineSpec as ReturnType<typeof normalizeTimelineSpec>;
  if (!Array.isArray(spec?.clips)) return new Set<string>();
  return new Set(spec.clips.map(clip => originalVideoId(byId.get(clip?.sourceNodeId))).filter(id => id && byId.has(id)));
}

export function saveCanvas(
  id: string,
  payload: {
    title?: string;
    icon?: string;
    nodes?: unknown[];
    connections?: unknown[];
    viewport?: { x: number; y: number; scale: number };
    logs?: unknown[];
    settings?: Record<string, unknown>;
    base_updated_at?: number;
    allow_empty_nodes?: boolean;
    /** 本次页面里用户删了节点或边。草稿重放不带这个标记。 */
    intentional_delete?: boolean;
  },
  ctx?: CanvasAccessContext | null
) {
  const doc = getCanvas(id, true, ctx);
  const current = Number(doc.updated_at || 0);
  // 仅改标题/图标时不做乐观锁：重命名常与自动保存并发，卡 409 会表现为「重命名失败」
  const touchesContent =
    payload.nodes !== undefined
    || payload.connections !== undefined
    || payload.viewport !== undefined
    || payload.logs !== undefined
    || payload.settings !== undefined;
  if (
    touchesContent
    && payload.base_updated_at
    && current
    && Number(payload.base_updated_at) < current
  ) {
    const err = new Error("画布已被其他页面更新") as Error & { status?: number; canvas?: CanvasDocument; updated_at?: number };
    err.status = 409;
    err.canvas = doc;
    err.updated_at = current;
    throw err;
  }
  if (payload.title !== undefined) {
    const nextTitle = String(payload.title || "").trim();
    if (nextTitle) doc.title = nextTitle.slice(0, 80);
  }
  if (payload.icon !== undefined) {
    doc.icon = (String(payload.icon || "").trim() || doc.icon || "🧩").slice(0, 32);
  }
  const existingNodeCount = Array.isArray(doc.nodes) ? doc.nodes.length : 0;
  const existingUrlCount = countNodesWithUrl(doc.nodes);
  const incomingNodes = payload.nodes;
  if (
    Array.isArray(incomingNodes) &&
    incomingNodes.length === 0 &&
    existingNodeCount > 0 &&
    payload.allow_empty_nodes !== true
  ) {
    console.warn(
      `[canvas-store] blocked empty nodes overwrite for ${id} (existing ${existingNodeCount} nodes)`
    );
  } else if (incomingNodes !== undefined) {
    const incomingCount = incomingNodes.length;
    const incomingUrlCount = countNodesWithUrl(incomingNodes);
    const nodeDrop = existingNodeCount - incomingCount;
    const urlDrop = existingUrlCount - incomingUrlCount;
    // 刷新/多页竞态常见：用更瘦的内存稿覆盖磁盘。显式删除带 intentional_delete，重放不带。
    if (
      payload.allow_empty_nodes !== true &&
      payload.intentional_delete !== true &&
      existingNodeCount >= 8 &&
      nodeDrop >= 3 &&
      urlDrop >= 2 &&
      incomingCount < existingNodeCount * 0.92
    ) {
      console.warn(
        `[canvas-store] blocked suspicious shrink for ${id} (nodes ${existingNodeCount}->${incomingCount}, urls ${existingUrlCount}->${incomingUrlCount})`
      );
    } else {
      checkTimelineWrites(doc.nodes as StoredNode[], incomingNodes as StoredNode[], ctx,
        payload.base_updated_at === current ? 'put' : 'unversioned');
      doc.nodes = incomingNodes;
    }
  }
  const keptNodeIds = nodeIdSet(doc.nodes);
  const storedConnections = Array.isArray(doc.connections) ? doc.connections : [];
  const storedLive = storedConnections.filter((edge) => edgeEndpointsLive(edge, keptNodeIds));
  // 删节点后级联摘掉指向它的边。缺端点的边不是数据，不留给下一笔保存。
  doc.connections = storedLive;
  const incomingConnections = payload.connections;
  if (Array.isArray(incomingConnections)) {
    const incomingLive = incomingConnections.filter((edge) => edgeEndpointsLive(edge, keptNodeIds));
    const wipingLiveEdges = incomingLive.length === 0 && storedLive.length > 0;
    if (wipingLiveEdges && payload.allow_empty_nodes !== true && payload.intentional_delete !== true) {
      console.warn(
        `[canvas-store] blocked empty connections overwrite for ${id} (existing ${storedLive.length} live connections)`
      );
    } else {
      // 编辑器按可见轨道同步入边；仍在使用的净片还依赖原声节点。
      let byId: Map<unknown,StoredNode> | undefined;
      for (const item of storedLive) {
        const edge = item as StoredNode;
        if (edge.role !== 'original_audio') continue;
        byId ??= new Map((doc.nodes as StoredNode[]).map(node => [node.id, node]));
        const project = byId.get(edge.to);
        if (project?.type === 'timeline' && originalInputs(project, byId).has(String(edge.from))
          && !incomingLive.some(other => (other as StoredNode).from === edge.from && (other as StoredNode).to === edge.to)) {
          incomingLive.push(item);
        }
      }
      doc.connections = incomingLive;
    }
  }
  doc.viewport = payload.viewport ?? doc.viewport ?? { x: 0, y: 0, scale: 1 };
  if (payload.logs !== undefined) {
    doc.logs = mergeCanvasLogs(payload.logs, doc.logs);
  } else if (!Array.isArray(doc.logs)) {
    doc.logs = [];
  }
  doc.settings = payload.settings ?? doc.settings ?? {};
  if (!String(doc.owner_id || "").trim() && ctx?.userId) {
    doc.owner_id = ctx.userId;
  }
  writeDoc(doc);
  return doc;
}

export function patchCanvas(
  id: string,
  ops: CanvasPatchOp[],
  ctx?: CanvasAccessContext | null,
  timelineExport?: { projectId: string; baseUpdatedAt: number },
) {
  const doc = getCanvas(id, true, ctx);
  if (timelineExport && (doc.deleted_at || doc.updated_at !== timelineExport.baseUpdatedAt)) {
    throw Object.assign(new Error('导出写回前画布已变化，请重新导出'), { status: 409 });
  }
  const baseUpdatedAt = doc.updated_at;
  const nodes = Array.isArray(doc.nodes) ? doc.nodes as Array<Record<string, unknown>> : [];
  const previous = nodes.map(n => timelineState(n) ? { ...n } : { id:n?.id, type:n?.type });
  const connections = Array.isArray(doc.connections) ? doc.connections as Array<Record<string, unknown>> : [];
  const mutated = new Map<string, Record<string, unknown>>();
  const removedNodeIds: string[] = [];
  let edgesMutated = false;

  const edgeEndpoints = (edge: Record<string, unknown>) => ({
    from: String(edge.from ?? edge.sourceNodeId ?? edge.source ?? "").trim(),
    to: String(edge.to ?? edge.targetNodeId ?? edge.target ?? "").trim(),
  });
  const appendEdges = (incoming: Array<Record<string, unknown>>) => {
    const seen = new Set(connections.map((edge) => {
      const { from, to } = edgeEndpoints(edge);
      return `${from}\u0000${to}`;
    }));
    for (const raw of Array.isArray(incoming) ? incoming : []) {
      if (!raw || typeof raw !== "object") continue;
      const edge = { ...raw };
      const { from, to } = edgeEndpoints(edge);
      if (!from || !to || seen.has(`${from}\u0000${to}`)) continue;
      seen.add(`${from}\u0000${to}`);
      connections.push({
        ...edge,
        id: String(edge.id || `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
        from,
        to,
      });
    }
  };

  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== "object") continue;
    if (op.op === "upsert_node") {
      const raw = op.node && typeof op.node === "object" ? { ...op.node } : null;
      const nodeId = String(raw?.id || "").trim();
      if (!raw || !nodeId) continue;
      const existing = nodes.find((node) => String(node.id || "") === nodeId);
      if (existing) Object.assign(existing, raw);
      else nodes.push(raw);
      mutated.set(nodeId, existing || raw);
      continue;
    }
    if (op.op === "patch_node") {
      const nodeId = String(op.nodeId || "").trim();
      const existing = nodes.find((node) => String(node.id || "") === nodeId);
      if (!existing) continue;
      const patch = op.patch && typeof op.patch === "object" ? { ...op.patch } : {};
      delete patch.id;
      Object.assign(existing, patch);
      mutated.set(nodeId, existing);
      continue;
    }
    if (op.op === "remove_node") {
      const nodeId = String(op.nodeId || "").trim();
      if (!nodeId) continue;
      let removed = false;
      for (let index = nodes.length - 1; index >= 0; index -= 1) {
        if (String(nodes[index]?.id || "") === nodeId) {
          nodes.splice(index, 1);
          removed = true;
        }
      }
      if (removed && !removedNodeIds.includes(nodeId)) {
        removedNodeIds.push(nodeId);
        mutated.delete(nodeId);
      }
      for (let index = connections.length - 1; index >= 0; index -= 1) {
        const { from, to } = edgeEndpoints(connections[index]);
        if (from === nodeId || to === nodeId) {
          connections.splice(index, 1);
          edgesMutated = true;
        }
      }
      continue;
    }
    if (op.op === "sync_timeline_inputs") {
      // 只按已校验的工程内容维护入边，不允许 Agent 替换整板连线。
      const project = nodes.find(n => n.id === op.nodeId && n.type === 'timeline');
      if (!project || project.locked === true) throw Object.assign(new Error('剪辑工程不存在或已锁定'), { status:409 });
      const spec = normalizeTimelineSpec(project.timelineSpec);
      const originals = originalInputs(project, new Map(nodes.map(node => [node.id, node])));
      const missing = new Set([...spec.clips, ...spec.audioTracks].map(item => item.sourceNodeId).filter(Boolean));
      for (const id of originals) missing.add(id);
      for (let i = connections.length - 1; i >= 0; i--) {
        const { from, to } = edgeEndpoints(connections[i]);
        if (to !== op.nodeId) continue;
        if (!missing.delete(from)) connections.splice(i, 1);
        else if (originals.has(from)) connections[i].role = 'original_audio';
      }
      appendEdges([...missing].map(from => ({ from, to:op.nodeId, ...(from && originals.has(from) ? {role:'original_audio'} : {}) })));
      edgesMutated = true;
      continue;
    }
    if (op.op === "add_edges") {
      appendEdges(op.edges);
      edgesMutated = true;
      continue;
    }
    if (op.op === "replace_edges") {
      connections.splice(0, connections.length);
      appendEdges(op.edges);
      edgesMutated = true;
    }
  }

  if (removedNodeIds.length) {
    for (const item of detachTimelineBindings(nodes, new Set(removedNodeIds))) mutated.set(String(item.id), item);
  }
  checkTimelineWrites(previous, nodes, ctx, 'patch', timelineExport?.projectId);
  if (timelineExport) {
    // 只维护本工程出边，保留其余连线（包括不同端口的同源同目标连线）。
    const from = timelineExport.projectId;
    const to = nodes.find(node => node.id === from)?.outputNodeId;
    let linked = false;
    for (let i = connections.length - 1; i >= 0; i--) {
      const edge = edgeEndpoints(connections[i]);
      if (edge.from !== from) continue;
      if (!linked && edge.to === to) linked = true;
      else { connections.splice(i, 1); edgesMutated = true; }
    }
    if (!linked) {
      appendEdges([{ from, to }]);
      edgesMutated = true;
    }
  }
  doc.nodes = nodes;
  doc.connections = connections;
  const saved = writeDoc(doc);
  if (mutated.size > 0 || removedNodeIds.length > 0 || edgesMutated) {
    const connectionsChanged = edgesMutated || removedNodeIds.length > 0;
    canvasEventBus.publish({
      canvasId: doc.id,
      type: "canvas.ops",
      baseUpdatedAt,
      updatedAt: Number(doc.updated_at || 0),
      nodes: (saved.nodes as Record<string, unknown>[]).filter(node => mutated.has(String(node?.id))),
      connectionsChanged,
      connections: connectionsChanged ? connections : [],
      ...(removedNodeIds.length ? { removedNodeIds } : {}),
      actor: {
        kind: "server",
        ...(ctx?.userId ? { userId: ctx.userId } : {}),
      },
    });
  }
  return {
    canvas: doc,
    updated_at: Number(doc.updated_at || 0),
    mutatedNodes: [...mutated.values()],
    connections,
  };
}

export function softDeleteCanvas(id: string, ctx?: CanvasAccessContext | null) {
  const doc = getCanvas(id, false, ctx);
  doc.deleted_at = nowMs();
  writeDoc(doc);
  return { ok: true as const };
}

export function restoreCanvas(id: string, ctx?: CanvasAccessContext | null) {
  const doc = readDoc(id);
  assertCanvasAccess(doc, ctx ?? null);
  delete doc.deleted_at;
  writeDoc(doc);
  return doc;
}

export function purgeCanvas(id: string, ctx?: CanvasAccessContext | null) {
  const doc = readDoc(id);
  assertCanvasAccess(doc, ctx ?? null);
  const fp = filePath(id);
  if (existsSync(fp)) unlinkSync(fp);
  deleteCanvasMetaRow(doc.id);
  return { ok: true as const };
}
