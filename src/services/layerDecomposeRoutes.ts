/**
 * 画布「AI 图层拆分」后端代理 + 资产持久化。
 *
 * POST /api/ai/layer-decompose            提交任务，立即返回 { taskId, status }（不阻塞，避免 Nginx 504）
 * GET  /api/ai/layer-decompose/status     单次代理查询 /openapi/v2/query：
 *                                         - QUEUED / RUNNING 原样透传
 *                                         - 首次 SUCCESS：打印原始 query JSON、并发转存、返回图层数据（之后走缓存）
 * POST /api/ai/layer-image-tickets        为跨域图签发同源代理签名（<img> 无法带自定义 Header）
 * GET  /api/ai/layer-image-proxy          同源图片代理：登录 Cookie 或签名二选一，保留内网地址防护
 */
import type { Express, Request, RequestHandler, Response } from "express";
import type Database from "better-sqlite3";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { v4 as uuidv4 } from "uuid";
import sharp from "sharp";
import {
  buildLayerDecomposeBody,
  getLayerDecomposeEnv,
  parseLayerDecompositionResults,
  queryLayerDecomposeTask,
  resolveLayerInputImageUrl,
  submitLayerDecomposeTask,
  type LayerBoundingBox,
  type LayerDecomposeInput,
  type LayerDecomposeQueryResult,
} from "./runningHubLayerDecompose.js";
import { isOssEnabled, mapUploadsPathToKey, uploadBufferToOss } from "./ossStore.js";
import { recordFileOwnership } from "./canvasGenerations.js";
import {
  getStoryboardImageEnv,
  isPublicRunningHubImageUrl,
  matchClosestNb3AspectRatio,
  readMediaBufferForInput,
  runStoryboardRunningHubNb3Job,
} from "./runningHubStoryboardImage.js";

export type LayerDecomposeRouteDeps = {
  projectRoot: string;
  db?: InstanceType<typeof Database>;
  requireGate?: RequestHandler;
  /** 只挂 req.authUser、从不 401：给 <img>/<video> 这类无法带 Header 的同源请求用 */
  attachUser?: RequestHandler;
};

type PersistedLayer = {
  id: string;
  zIndex: number;
  name: string;
  description: string;
  recognizedText: string;
  imageUrl: string;
  boundingBox?: LayerBoundingBox;
  isBase: boolean;
  /** 上游声明：opaque=不透明底图 / transparent=透明层（PSD 底图 alpha 补全用） */
  background?: "opaque" | "transparent";
  /** 转存失败时保留 24h 上游链接，前端据此提示 */
  temporary?: boolean;
  width?: number;
  height?: number;
};

export type LayerDecomposeFinal = {
  taskId: string;
  status: "SUCCESS";
  layers: PersistedLayer[];
  baseWidth: number;
  baseHeight: number;
  usage: Record<string, unknown> | null;
  temporaryCount: number;
  inputUploaded: boolean;
};

type LayerTask = {
  taskId: string;
  userId: string;
  createdAt: number;
  updatedAt: number;
  upstreamImageUrl: string;
  inputUploaded: boolean;
  /** 提交时前端给的原始参数（回显 / 日志用） */
  options: Record<string, unknown>;
  lastStatus: string;
  rawLogged: boolean;
  engine?: "seedream" | "nano-banana-3";
  nb3Error?: string;
  final?: LayerDecomposeFinal;
  inflight?: Promise<LayerDecomposeFinal>;
};

/** 任务只在内存里保留 30 分钟：够前端轮询 + 拿结果，重启后由前端提示重试 */
const TASK_TTL_MS = Math.max(
  60_000,
  Number(process.env.LAYER_DECOMPOSE_TASK_TTL_MS || 30 * 60 * 1000)
);
/** 代理签名有效期（<img> URL 里带） */
const PROXY_TICKET_TTL_MS = Math.max(
  60_000,
  Number(process.env.LAYER_PROXY_TICKET_TTL_MS || 10 * 60 * 1000)
);
const tasks = new Map<string, LayerTask>();

const LAYER_UPLOAD_SUBDIR = "layers";
const MAX_LAYER_IMAGE_BYTES = Number(process.env.LAYER_DECOMPOSE_MAX_BYTES || 60 * 1024 * 1024);
const LAYER_DOWNLOAD_TIMEOUT_MS = Number(process.env.LAYER_DECOMPOSE_DOWNLOAD_TIMEOUT_MS || 90000);
const LAYER_DOWNLOAD_CONCURRENCY = 4;

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function responseError(res: Response, error: unknown, fallback = "图层拆分失败"): void {
  const err = error as Error & {
    status?: number;
    errorCode?: string;
    errorMessage?: string;
    failedReason?: unknown;
  };
  const message = errorText(error) || fallback;
  const status = Number(err?.status) || (/超时/.test(message) ? 504 : 502);
  if (status >= 500) console.error("[ai/layer-decompose]", message);
  res.status(status).json({
    error: message,
    // 上游失败三件套原样透传，便于前端/日志定位
    ...(err?.errorCode ? { errorCode: err.errorCode } : {}),
    errorMessage: err?.errorMessage || message,
    ...(err?.failedReason ? { failedReason: err.failedReason } : {}),
  });
}

function pruneTasks(): void {
  const cutoff = Date.now() - TASK_TTL_MS;
  for (const [taskId, task] of tasks) {
    if (task.updatedAt < cutoff) tasks.delete(taskId);
  }
}

function taskForUser(taskId: string, req: Request): LayerTask | null {
  const task = tasks.get(taskId);
  if (!task) return null;
  const user = req.authUser;
  if (user && task.userId && task.userId !== user.id && user.role !== "admin") return null;
  return task;
}

function layerFileName(taskId: string, index: number): string {
  const task = String(taskId || "").replace(/[^a-zA-Z0-9]/g, "").slice(-10) || "task";
  const rand = uuidv4().replace(/-/g, "").slice(0, 6);
  return `layer_${task}_${String(index).padStart(2, "0")}_${rand}.png`;
}

async function downloadLayerImage(url: string): Promise<{ buffer: Buffer; mime: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LAYER_DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`下载失败 (${res.status})`);
    const arr = await res.arrayBuffer();
    if (!arr.byteLength) throw new Error("下载内容为空");
    if (arr.byteLength > MAX_LAYER_IMAGE_BYTES) {
      throw new Error(`单图层超过 ${Math.round(MAX_LAYER_IMAGE_BYTES / (1024 * 1024))}MB`);
    }
    const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    return { buffer: Buffer.from(arr), mime: mime.startsWith("image/") ? mime : "image/png" };
  } finally {
    clearTimeout(timer);
  }
}

/** 写入单张图层 PNG Buffer 至本地/OSS 并测出真实像素宽高 */
async function persistLayerBuffer(
  projectRoot: string,
  taskId: string,
  index: number,
  buffer: Buffer,
  mime: string,
  db: InstanceType<typeof Database> | undefined,
  userId: string
): Promise<{ url: string; width: number; height: number }> {
  const filename = layerFileName(taskId, index);
  const webPath = `/uploads/${LAYER_UPLOAD_SUBDIR}/${filename}`;
  const abs = path.join(projectRoot, "public", "uploads", LAYER_UPLOAD_SUBDIR, filename);
  mkdirSync(path.dirname(abs), { recursive: true });
  let width = 0;
  let height = 0;
  try {
    const meta = await sharp(buffer).metadata();
    width = Number(meta.width || 0);
    height = Number(meta.height || 0);
  } catch {
    width = 0;
    height = 0;
  }
  if (isOssEnabled()) {
    try {
      await uploadBufferToOss({
        key: mapUploadsPathToKey(webPath),
        buffer,
        mime,
        meta: { kind: "layer-decompose", owner: userId || "" },
      });
    } catch (e) {
      console.warn("[ai/layer-decompose] OSS 上传失败，保留本地", (e as Error)?.message);
    }
  }
  writeFileSync(abs, buffer);
  if (db && userId) {
    try {
      recordFileOwnership(db, webPath, userId);
    } catch (e) {
      console.warn("[ai/layer-decompose] 归属登记失败", (e as Error)?.message);
    }
  }
  return { url: webPath, width, height };
}

/** 24h → 永久：写 OSS（启用时）+ 本地兜底，返回站内同源路径 */
async function persistLayerImage(
  projectRoot: string,
  taskId: string,
  index: number,
  sourceUrl: string,
  db: InstanceType<typeof Database> | undefined,
  userId: string
): Promise<{ url: string; width: number; height: number }> {
  const { buffer, mime } = await downloadLayerImage(sourceUrl);
  return persistLayerBuffer(projectRoot, taskId, index, buffer, mime, db, userId);
}

/** 并发转存所有图层（失败重试一次，仍失败则保留上游临时链接） */
async function persistAllLayers(
  layers: ReturnType<typeof parseLayerDecompositionResults>,
  taskId: string,
  deps: LayerDecomposeRouteDeps,
  userId: string
): Promise<PersistedLayer[]> {
  const out: PersistedLayer[] = new Array(layers.length);
  let cursor = 0;
  const total = layers.length;

  const persistOne = async (index: number): Promise<void> => {
    const layer = layers[index];
    let done: { url: string; width: number; height: number } | null = null;
    for (let attempt = 0; attempt < 2 && !done; attempt += 1) {
      try {
        done = await persistLayerImage(
          deps.projectRoot,
          taskId,
          index,
          layer.imageUrl,
          deps.db,
          userId
        );
      } catch (e) {
        console.warn(
          `[ai/layer-decompose] 图层 ${index} 转存失败（第 ${attempt + 1} 次）`,
          (e as Error)?.message
        );
      }
    }
    const base: PersistedLayer = {
      id: layer.id,
      zIndex: layer.zIndex,
      name: layer.name,
      description: layer.description,
      recognizedText: layer.recognizedText,
      imageUrl: done?.url || layer.imageUrl,
      isBase: layer.isBase,
    };
    if (layer.boundingBox) base.boundingBox = layer.boundingBox;
    if (layer.background) base.background = layer.background;
    // sharp 读到的真实像素优先；读不出时用上游 size 字段兜底（"1130x928"）
    const width = done?.width || layer.width || 0;
    const height = done?.height || layer.height || 0;
    if (width) base.width = width;
    if (height) base.height = height;
    if (!done) base.temporary = true;
    out[index] = base;
  };

  const workers = Array.from({ length: Math.min(LAYER_DOWNLOAD_CONCURRENCY, total) }, async () => {
    while (cursor < total) {
      const index = cursor;
      cursor += 1;
      await persistOne(index);
    }
  });
  await Promise.all(workers);
  return out.filter(Boolean);
}

/**
 * SUCCESS 只落盘一次：并发轮询共用同一个 Promise，避免重复下载/重复扣带宽。
 * 首次成功时在服务端完整打印一次上游 query 原始 JSON（便于实测核对字段）。
 */
function ensureFinal(
  task: LayerTask,
  result: LayerDecomposeQueryResult,
  deps: LayerDecomposeRouteDeps
): Promise<LayerDecomposeFinal> {
  if (task.final) return Promise.resolve(task.final);
  if (task.inflight) return task.inflight;
  const job = (async () => {
    if (!task.rawLogged) {
      task.rawLogged = true;
      const textMode =
        String(task.options?.textRecognition ?? "").trim().toLowerCase() === "true";
      try {
        // textRecognition 打开时同样保证完整打印一次（便于实测 OCR 真实返回结构）
        console.log(
          `[ai/layer-decompose] query raw${textMode ? " (textRecognition=true)" : ""} ${JSON.stringify(result.raw)}`
        );
      } catch {
        console.log("[ai/layer-decompose] query raw <unserializable>");
      }
    }
    const parsed = parseLayerDecompositionResults(result.results, { en: false });
    if (!parsed.length) {
      throw Object.assign(new Error("拆层任务成功但未解析到任何图层结果"), { status: 502 });
    }
    const layers = await persistAllLayers(parsed, task.taskId, deps, task.userId);
    const base = layers.find((layer) => layer.isBase) || layers[0];
    const final: LayerDecomposeFinal = {
      taskId: task.taskId,
      status: "SUCCESS",
      layers,
      baseWidth: Number(base?.width || 0),
      baseHeight: Number(base?.height || 0),
      usage: result.usage,
      temporaryCount: layers.filter((layer) => layer.temporary).length,
      inputUploaded: task.inputUploaded,
    };
    task.final = final;
    console.log("[ai/layer-decompose] done", {
      taskId: task.taskId,
      layers: layers.length,
      base: `${final.baseWidth}x${final.baseHeight}`,
      temporaryCount: final.temporaryCount,
    });
    return final;
  })();
  task.inflight = job;
  return job.finally(() => {
    if (task.inflight === job) task.inflight = undefined;
  });
}

/** 后台执行 Nano Banana 3 图层拆分并写入任务终态 */
async function runNb3LayerDecomposeJob(
  task: LayerTask,
  imageUrl: string,
  origW: number,
  origH: number,
  nb3Resolution: "2K" | "4K",
  prompt: string,
  preserveOriginalSize: boolean,
  nb3ThinkingLevel: "medium" | "high",
  deps: LayerDecomposeRouteDeps
): Promise<void> {
  try {
    const matchedAspectRatio = matchClosestNb3AspectRatio(origW, origH);
    const trimmedPrompt = String(prompt || "").trim();
    const effectivePrompt = trimmedPrompt
      ? `请将这张图片拆分为独立的透明背景前景物体图层和完整背景图层（3-6层），拆分对象：${trimmedPrompt}。直接输出各图层图片，不要返回文字说明。`
      : "";
    const result = await runStoryboardRunningHubNb3Job({
      prompt: effectivePrompt,
      image_inputs: [imageUrl],
      ...(matchedAspectRatio ? { aspect_ratio: matchedAspectRatio } : {}),
      nb3Mode: "layer_decompose",
      image_size: nb3Resolution,
      thinkingLevel: nb3ThinkingLevel,
      projectRoot: deps.projectRoot,
    });
    const urls = (result.imageUrls || []).filter(Boolean);
    if (!urls.length) {
      throw new Error("Nano Banana 3 拆层任务未返回任何图片");
    }
    const persisted: PersistedLayer[] = [];
    for (let index = 0; index < urls.length; index += 1) {
      const { buffer, mime } = await downloadLayerImage(urls[index]);
      let finalBuffer = buffer;
      let finalMime = mime;
      if (preserveOriginalSize && origW > 0 && origH > 0) {
        finalBuffer = await sharp(buffer)
          .resize(origW, origH, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
        finalMime = "image/png";
      }
      const saved = await persistLayerBuffer(
        deps.projectRoot,
        task.taskId,
        index,
        finalBuffer,
        finalMime,
        deps.db,
        task.userId
      );
      const isBase = index === 0;
      persisted.push({
        id: isBase ? "layer_0" : `layer_${index}`,
        zIndex: isBase ? 0 : index,
        name: isBase ? "背景图层" : `图层 ${index}`,
        description: "",
        recognizedText: "",
        imageUrl: saved.url,
        boundingBox: { normalized: [0, 0, 1000, 1000] },
        isBase,
        background: isBase ? "opaque" : "transparent",
        width: saved.width || origW || 0,
        height: saved.height || origH || 0,
      });
    }
    const base = persisted[0];
    const baseWidth = origW || Number(base?.width || 0);
    const baseHeight = origH || Number(base?.height || 0);
    task.final = {
      taskId: task.taskId,
      status: "SUCCESS",
      layers: persisted,
      baseWidth,
      baseHeight,
      usage: null,
      temporaryCount: 0,
      inputUploaded: false,
    };
    task.lastStatus = "SUCCESS";
    task.updatedAt = Date.now();
    console.log("[ai/layer-decompose:nb3] done", {
      taskId: task.taskId,
      layers: persisted.length,
      base: `${baseWidth}x${baseHeight}`,
    });
  } catch (err) {
    task.lastStatus = "FAILED";
    task.nb3Error = errorText(err) || "Nano Banana 3 图层拆分失败";
    task.updatedAt = Date.now();
    console.warn("[ai/layer-decompose:nb3] failed", {
      taskId: task.taskId,
      error: task.nb3Error,
    });
  }
}

/** 提交：立即返回 taskId，后端不再阻塞轮询 */
async function handleSubmit(
  req: Request,
  res: Response,
  deps: LayerDecomposeRouteDeps
): Promise<void> {
  const payload = (req.body || {}) as Record<string, unknown>;
  const imageUrl = String(payload.imageUrl ?? "").trim();
  if (!imageUrl) {
    res.status(400).json({ error: "缺少 imageUrl（待拆分的图片）" });
    return;
  }
  const engine =
    String(payload.engine || "seedream").trim().toLowerCase() === "nano-banana-3"
      ? "nano-banana-3"
      : "seedream";
  const preserveOriginalSize = payload.preserveOriginalSize !== false;

  if (engine === "nano-banana-3") {
    const sbEnv = getStoryboardImageEnv();
    if (!sbEnv.apiKey) {
      res.status(500).json({ error: "未配置 STORYBOARD_IMAGE_API_KEY / RUNNINGHUB_API_KEY" });
      return;
    }
    pruneTasks();
    let origW = 0;
    let origH = 0;
    try {
      const src = await readMediaBufferForInput(imageUrl, deps.projectRoot);
      if (src?.buf) {
        const meta = await sharp(src.buf).metadata();
        origW = Number(meta.width || 0);
        origH = Number(meta.height || 0);
      }
    } catch {
      /* ignore size probe failures */
    }
    const rawRes = String(payload.resolution ?? "").trim().toUpperCase();
    const nb3Resolution: "2K" | "4K" = rawRes === "4K" ? "4K" : "2K";
    const nb3ThinkingLevel: "medium" | "high" =
      String(payload.thinkingLevel ?? "").trim().toLowerCase() === "high" ? "high" : "medium";
    const prompt = String(payload.prompt ?? "").trim();
    const taskId = `nb3_ld_${uuidv4().replace(/-/g, "")}`;
    const now = Date.now();
    const task: LayerTask = {
      taskId,
      userId: req.authUser?.id || "",
      createdAt: now,
      updatedAt: now,
      upstreamImageUrl: imageUrl,
      inputUploaded: false,
      options: { ...payload, engine: "nano-banana-3", preserveOriginalSize },
      lastStatus: "RUNNING",
      rawLogged: false,
      engine: "nano-banana-3",
    };
    tasks.set(taskId, task);
    console.log("[ai/layer-decompose:nb3] submit", {
      taskId,
      resolution: nb3Resolution,
      origSize: `${origW}x${origH}`,
      preserveOriginalSize,
      promptChars: prompt.length,
    });
    void runNb3LayerDecomposeJob(
      task,
      imageUrl,
      origW,
      origH,
      nb3Resolution,
      prompt,
      preserveOriginalSize,
      nb3ThinkingLevel,
      deps
    );
    res.json({
      taskId,
      status: "RUNNING",
      inputUploaded: false,
      pollAfterMs: 2500,
    });
    return;
  }

  const env = getLayerDecomposeEnv();
  if (!env) {
    res.status(500).json({ error: "未配置 RUNNINGHUB_API_KEY（企业级共享 Key）" });
    return;
  }
  pruneTasks();
  console.log("[ai/layer-decompose] submit", {
    source: imageUrl.slice(0, 160),
    promptChars: String(payload.prompt ?? "").trim().length,
    maxImages: payload.maxImages,
    resolution: payload.resolution,
    textRecognition: payload.textRecognition,
  });

  // 1) 入参兜底：公网 HTTPS 直传，本地 / 内网 / base64 先上传拿 download_url
  const resolved = await resolveLayerInputImageUrl(imageUrl, deps.projectRoot, env);
  if (resolved.uploaded) {
    console.log("[ai/layer-decompose] input uploaded to RunningHub", resolved.imageUrl.slice(0, 160));
  }

  // 2) 提交（不轮询）
  const body = buildLayerDecomposeBody(payload as unknown as LayerDecomposeInput, resolved.imageUrl);
  const submitted = await submitLayerDecomposeTask(env, body);
  const now = Date.now();
  tasks.set(submitted.taskId, {
    taskId: submitted.taskId,
    userId: req.authUser?.id || "",
    createdAt: now,
    updatedAt: now,
    upstreamImageUrl: resolved.imageUrl,
    inputUploaded: resolved.uploaded,
    options: payload,
    lastStatus: submitted.status || "QUEUED",
    rawLogged: false,
  });
  console.log("[ai/layer-decompose] taskId=", submitted.taskId, "status=", submitted.status);
  res.json({
    taskId: submitted.taskId,
    status: submitted.status || "QUEUED",
    inputUploaded: resolved.uploaded,
    pollAfterMs: env.pollMs,
  });
}

/** 单次查询：运行中透传真实状态；SUCCESS 首次执行转存并返回图层数据 */
async function handleStatus(
  req: Request,
  res: Response,
  deps: LayerDecomposeRouteDeps
): Promise<void> {
  const taskId = String(req.query.taskId ?? req.body?.taskId ?? "").trim();
  if (!taskId) {
    res.status(400).json({ error: "缺少 taskId" });
    return;
  }
  pruneTasks();
  const task = taskForUser(taskId, req);
  if (!task) {
    res.status(404).json({
      error: "任务不存在或已过期（服务可能已重启），请重新拆分",
      expired: true,
    });
    return;
  }
  if (task.engine === "nano-banana-3") {
    if (task.final) {
      res.json({ ...task.final, upstreamStatus: "SUCCESS", cached: true });
      return;
    }
    if (task.lastStatus === "FAILED") {
      tasks.delete(taskId);
      res.json({
        taskId,
        status: "FAILED",
        error: task.nb3Error || "Nano Banana 3 图层拆分失败",
        errorMessage: task.nb3Error || "Nano Banana 3 图层拆分失败",
      });
      return;
    }
    res.json({
      taskId,
      status: "RUNNING",
      pollAfterMs: 2500,
      elapsedMs: Date.now() - task.createdAt,
    });
    return;
  }
  const env = getLayerDecomposeEnv();
  if (!env) {
    res.status(500).json({ error: "未配置 RUNNINGHUB_API_KEY" });
    return;
  }
  // 已转过存：直接回缓存，不再打扰上游（上游 24h 链接过期也不影响）
  if (task.final) {
    res.json({ ...task.final, upstreamStatus: "SUCCESS", cached: true });
    return;
  }
  const result = await queryLayerDecomposeTask(env, taskId);
  task.lastStatus = (result.status || task.lastStatus).toUpperCase();
  task.updatedAt = Date.now();

  const failed = ["FAILED", "FAIL", "ERROR", "CANCELED", "CANCELLED"].some((prefix) =>
    task.lastStatus.startsWith(prefix)
  );
  if (failed) {
    tasks.delete(taskId);
    res.json({
      taskId,
      status: "FAILED",
      error: result.errorMessage || "上游任务失败",
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
      failedReason: result.failedReason,
    });
    return;
  }

  const succeeded = ["SUCCESS", "SUCCEEDED", "COMPLETED", "COMPLETE", "FINISHED", "DONE"].some(
    (prefix) => task.lastStatus.startsWith(prefix)
  );
  if (succeeded) {
    const final = await ensureFinal(task, result, deps);
    res.json({ ...final, upstreamStatus: result.status });
    return;
  }

  res.json({
    taskId,
    status: task.lastStatus || "RUNNING",
    pollAfterMs: env.pollMs,
    elapsedMs: Date.now() - task.createdAt,
  });
}

/* ------------------------------------------------------------------ */
/* 同源图片代理：<img> 无法带 Authorization Header，改用 Cookie 或签名  */
/* ------------------------------------------------------------------ */

function proxySecret(): string {
  return (
    (process.env.LAYER_PROXY_SECRET ?? "").trim() ||
    (process.env.SESSION_SECRET ?? "").trim() ||
    "dev-only-layer-proxy-secret"
  );
}

function signProxyUrl(url: string, exp: number): string {
  return createHmac("sha256", proxySecret()).update(`${url}\n${exp}`).digest("hex");
}

function verifyProxySig(url: string, expRaw: unknown, sigRaw: unknown): boolean {
  const exp = Number(expRaw);
  const sig = String(sigRaw ?? "").trim();
  if (!Number.isFinite(exp) || !sig) return false;
  if (exp < Date.now()) return false;
  const expected = signProxyUrl(url, exp);
  if (sig.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

function handleTicket(req: Request, res: Response): void {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls : [];
  const exp = Date.now() + PROXY_TICKET_TTL_MS;
  const tickets: Record<string, string> = {};
  for (const raw of urls.slice(0, 80)) {
    const url = String(raw ?? "").trim();
    if (!url || !isPublicRunningHubImageUrl(url)) continue;
    tickets[url] = signProxyUrl(url, exp);
  }
  res.json({ exp, tickets });
}

async function handleImageProxy(req: Request, res: Response): Promise<void> {
  const raw = String(req.query.url || "").trim();
  if (!/^https?:\/\//i.test(raw)) {
    res.status(400).json({ error: "bad url" });
    return;
  }
  if (!isPublicRunningHubImageUrl(raw)) {
    res.status(403).json({ error: "仅允许公网 http(s) 图片地址" });
    return;
  }
  // 登录 Cookie（同源 <img> 自动携带）或同源签名，二者其一即可；绝不放行内网地址
  const sigOk = verifyProxySig(raw, req.query.exp, req.query.sig);
  if (!req.authUser && !sigOk) {
    res.status(401).json({ error: "需要登录（Cookie）或有效的同源签名" });
    return;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LAYER_DOWNLOAD_TIMEOUT_MS);
  try {
    const upstream = await fetch(raw, { signal: ctrl.signal });
    if (!upstream.ok) {
      res.status(502).json({ error: `上游图片不可用 (${upstream.status})` });
      return;
    }
    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (!buffer.length) {
      res.status(502).json({ error: "上游图片为空" });
      return;
    }
    if (buffer.length > MAX_LAYER_IMAGE_BYTES) {
      res.status(413).json({ error: "上游图片过大" });
      return;
    }
    const mime = (upstream.headers.get("content-type") || "image/png").split(";")[0].trim();
    res.setHeader("Content-Type", mime.startsWith("image/") ? mime : "image/png");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(buffer);
  } finally {
    clearTimeout(timer);
  }
}

export function registerLayerDecomposeRoutes(app: Express, deps: LayerDecomposeRouteDeps): void {
  const gate = deps.requireGate;
  const attachUser = deps.attachUser;

  app.post("/api/ai/layer-decompose", ...(gate ? [gate] : []), (req, res) => {
    void handleSubmit(req, res, deps).catch((error) => responseError(res, error));
  });

  app.get("/api/ai/layer-decompose/status", ...(gate ? [gate] : []), (req, res) => {
    void handleStatus(req, res, deps).catch((error) => responseError(res, error));
  });

  app.post("/api/ai/layer-image-tickets", ...(gate ? [gate] : []), (req, res) => {
    handleTicket(req, res);
  });

  // <img src> 带不了自定义 Header：只挂 attachUser（失败不拦），再由 Cookie / 签名自行裁决
  app.get("/api/ai/layer-image-proxy", ...(attachUser ? [attachUser] : []), (req, res) => {
    void handleImageProxy(req, res).catch((error) => {
      if (!res.headersSent) res.status(502).json({ error: errorText(error) });
    });
  });
}
