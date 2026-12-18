import type { Express, Request, RequestHandler, Response } from "express";
import type Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { v4 as uuidv4 } from "uuid";
import { extractUpstreamCost, isIntegratedMediaModel } from "../features/canvas-agent/core/mediaPricing.js";
import { recordMediaUsage } from "../features/canvas-agent/server/llmUsageStore.js";
import {
  SEEDANCE_2_MODEL_ID,
  isSparkVideo20Model,
  runSparkVideo20Job,
} from "./runningHubSparkVideo.js";
import { getRunningHubEnv, HAILUO_H3_MODEL_ID, isHailuoH3Model, runHailuoH3VideoJob } from "./runningHubHailuoVideo.js";
import { pollRunningHubTask } from "./runningHubStoryboardImage.js";
import {
  initCanvasTaskLedger,
  readCanvasTask,
  saveCanvasTask,
  saveCanvasTaskUpstreamId,
} from "./canvasTaskLedger.js";
import { writeCanvasTaskResult } from "./canvasTaskWriteback.js";
import {
  checkCanvasContentFidelity,
  type CanvasFidelityInput,
  type FidelityIssue,
} from "./canvasContentFidelity.js";

export type CanvasVideoPayload = {
  prompt?: string;
  provider_id?: string;
  model?: string;
  duration?: number | string;
  aspect_ratio?: string;
  resolution?: string;
  images?: Array<{ url?: string; role?: string } | string>;
  videos?: string[];
  audios?: string[];
  enhance_prompt?: boolean;
  enable_upsample?: boolean;
  watermark?: boolean;
  camerafixed?: boolean;
  generate_audio?: boolean;
  real_person_mode?: boolean;
  seed?: number;
  canvas_id?: string;
  node_id?: string;
  fidelity?: CanvasFidelityInput;
};

type CanvasVideoPersistMeta = {
  prompt?: string;
  model?: string;
  duration?: number | string;
  aspect_ratio?: string;
  resolution?: string;
};

type CanvasVideoBridgeDeps = {
  projectRoot: string;
  db?: InstanceType<typeof Database>;
  requireGate?: RequestHandler;
  /** 可选：登记文件归属 / 写入生成历史 */
  onPersisted?: (localUrl: string, userId: string, meta?: CanvasVideoPersistMeta) => void;
};

type CanvasVideoResult = {
  videos: Array<{ url: string; kind: "video" }>;
  url: string;
  model: string;
  upstream_url?: string;
};

type CanvasVideoTask = {
  id: string;
  userId: string;
  canvasId: string;
  nodeId: string;
  payload: CanvasVideoPayload;
  status: "queued" | "running" | "succeeded" | "failed";
  created_at: number;
  updated_at: number;
  result: CanvasVideoResult | null;
  error: string;
  upstreamTaskId?: string;
  canvasUpdatedAt?: number;
};

const tasks = new Map<string, CanvasVideoTask>();

function persistVideoTask(task: CanvasVideoTask, deps: CanvasVideoBridgeDeps): void {
  saveCanvasTask(deps.db, {
    id: task.id,
    userId: task.userId,
    canvasId: task.canvasId,
    nodeId: task.nodeId,
    taskType: "canvas-video",
    payload: task.payload,
    status: task.status,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    result: task.result,
    error: task.error,
  });
}

function videoErrorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const parts = [error.message];
  let cause: unknown = error.cause;
  for (let depth = 0; cause && depth < 2; depth += 1) {
    if (!(cause instanceof Error)) {
      parts.push(String(cause));
      break;
    }
    const code = "code" in cause ? String((cause as { code?: unknown }).code || "") : "";
    const detail = [code, cause.message].filter(Boolean).join(" ");
    if (detail && !parts.includes(detail)) parts.push(detail);
    cause = cause.cause;
  }
  return parts.join(" | ");
}

function collectUrls(list: CanvasVideoPayload["images"]): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else if (item && typeof item === "object" && typeof item.url === "string" && item.url.trim()) {
      out.push(item.url.trim());
    }
  }
  return out;
}

async function fetchVideoWithRetry(
  input: string,
  timeoutMs: number,
): Promise<{ buffer: Buffer; contentType: string }> {
  const maxAttempts = 3;
  const retryDelays = [800, 2000, 4000];
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error("VIDEO_PERSIST_FETCH_TIMEOUT")), timeoutMs);
    try {
      const res = await fetch(input, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`下载视频失败 (${res.status})`);
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      const arr = await res.arrayBuffer();
      if (arr.byteLength <= 0) throw new Error("上游视频为空");
      return { buffer: Buffer.from(arr), contentType };
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (attempt < maxAttempts) {
        const delay = retryDelays[attempt - 1] || 4000;
        console.warn("[canvas-video] upstream download failed, retrying", {
          attempt,
          maxAttempts,
          delay,
          error: lastErr.message,
          url: input.slice(0, 160),
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("下载视频失败");
}

async function persistRemoteVideo(url: string, projectRoot: string): Promise<string> {
  const input = String(url || "").trim();
  if (!input) throw new Error("空视频 URL");
  if (input.startsWith("/uploads/")) return input;

  const uploadsDir = path.join(projectRoot, "public", "uploads", "canvas");
  mkdirSync(uploadsDir, { recursive: true });

  const maxBytes = Number(process.env.UPSTREAM_VIDEO_PROXY_MAX_BYTES || 200 * 1024 * 1024);
  const timeoutMs = Number(process.env.UPSTREAM_VIDEO_PROXY_TIMEOUT_MS || 30000);
  const { buffer, contentType: ct } = await fetchVideoWithRetry(input, timeoutMs);
  if (buffer.byteLength > maxBytes) {
    throw new Error(`视频过大（上限 ${(maxBytes / (1024 * 1024)).toFixed(0)} MB）`);
  }
  let ext = ".mp4";
  try {
    const pathname = new URL(input).pathname.toLowerCase();
    if (pathname.endsWith(".webm")) ext = ".webm";
    else if (pathname.endsWith(".mov")) ext = ".mov";
    else if (pathname.endsWith(".mp4")) ext = ".mp4";
  } catch {
    /* ignore */
  }
  if (ct.includes("webm")) ext = ".webm";
  else if (ct.includes("quicktime") || ct.includes("mov")) ext = ".mov";

  const filename = `video_${uuidv4().replace(/-/g, "").slice(0, 16)}${ext}`;
  const webPath = `/uploads/canvas/${filename}`;
  const abs = path.join(uploadsDir, filename);
  // OSS 私有读：启用时优先写入 OSS，本地仍写一份兜底
  try {
    const oss = await import("./ossStore.js");
    if (oss.isOssEnabled()) {
      await oss.uploadBufferToOss({
        key: oss.mapUploadsPathToKey(webPath),
        buffer,
        mime: ct || "video/mp4",
        meta: { kind: "canvas-video" },
      });
    }
  } catch (e) {
    console.warn("[canvas-video] OSS 上传失败，保留本地", (e as Error)?.message);
  }
  writeFileSync(abs, buffer);
  return webPath;
}

function validateVideoPayload(payload: CanvasVideoPayload): { prompt: string; model: string } {
  const prompt = String(payload.prompt || "").trim();
  const model = String(payload.model || "").trim();
  if (!prompt) throw Object.assign(new Error("缺少 prompt"), { status: 400 });
  if (prompt.includes("__FROM_VIDEO_PROMPT_TAG__")) {
    throw Object.assign(
      new Error("节点提示词包含未解析占位符，已拦截提交避免无效扣费"),
      { status: 400 },
    );
  }
  if (!isHailuoH3Model(model) && !isSparkVideo20Model(model)) {
    throw Object.assign(
      new Error(
        `视频模型「${model || "(空)"}」尚未接入本站。当前已支持：hailuo-h3（海螺 H3）、seedance-2.0（Seedance 2.0）。`
      ),
      { status: 501 }
    );
  }
  if (payload.fidelity && payload.fidelity.strict !== false) {
    const fidelityIssues = checkCanvasContentFidelity({
      prompt,
      durationSec: Number(payload.duration || 0),
      fidelity: payload.fidelity,
    });
    if (fidelityIssues.length) {
      throw Object.assign(new Error(
        `内容保真门禁未通过：${fidelityIssues.map((item) => item.message).join("；")}`
      ), { status: 422, fidelityIssues });
    }
  }
  return { prompt, model };
}

async function executeCanvasVideoJob(
  userId: string,
  payload: CanvasVideoPayload,
  deps: CanvasVideoBridgeDeps,
  hooks?: { onUpstreamTaskId?: (taskId: string) => void }
): Promise<CanvasVideoResult> {
  const { prompt, model } = validateVideoPayload(payload);
  const images = collectUrls(payload.images);
  const videos = Array.isArray(payload.videos)
    ? payload.videos.map((v) => String(v || "").trim()).filter(Boolean)
    : [];
  const audios = Array.isArray(payload.audios)
    ? payload.audios.map((v) => String(v || "").trim()).filter(Boolean)
    : [];
  const spark = isSparkVideo20Model(model);
  const logTag = spark ? "canvas-video/seedance-2.0" : "canvas-video/hailuo-h3";
  let upstreamCostUsd: number | undefined;

  console.log(`[${logTag}]`, {
    images: images.length,
    videos: videos.length,
    audios: audios.length,
    resolution: payload.resolution,
    duration: payload.duration,
    ratio: payload.aspect_ratio,
    generateAudio: payload.generate_audio,
    promptChars: prompt.length,
    promptPreview: prompt.slice(0, 40),
  });

  const upstreamUrl = spark
    ? await runSparkVideo20Job({
        prompt,
        images,
        videos,
        audios,
        resolution: payload.resolution,
        duration: payload.duration,
        ratio: payload.aspect_ratio,
        generateAudio: payload.generate_audio,
        realPersonMode: payload.real_person_mode,
        watermark: payload.watermark,
        seed: payload.seed,
        projectRoot: deps.projectRoot,
        onUpstreamTaskId: hooks?.onUpstreamTaskId,
        onSuccessPayload: (response) => {
          const cost = extractUpstreamCost(response);
          if (cost != null) upstreamCostUsd = cost;
        },
      })
    : await runHailuoH3VideoJob({
        prompt,
        images,
        videos,
        audios,
        resolution: payload.resolution,
        duration: payload.duration,
        ratio: payload.aspect_ratio,
        projectRoot: deps.projectRoot,
        onUpstreamTaskId: hooks?.onUpstreamTaskId,
        onSuccessPayload: (response) => {
          const cost = extractUpstreamCost(response);
          if (cost != null) upstreamCostUsd = cost;
        },
      });

  return persistVideoResult(userId, payload, deps, upstreamUrl, upstreamCostUsd);
}

async function persistVideoResult(
  userId: string, payload: CanvasVideoPayload, deps: CanvasVideoBridgeDeps,
  upstreamUrl: string, upstreamCostUsd?: number,
): Promise<CanvasVideoResult> {
  const resolvedModel = isSparkVideo20Model(String(payload.model || "")) ? SEEDANCE_2_MODEL_ID : HAILUO_H3_MODEL_ID;
  const localUrl = await persistRemoteVideo(upstreamUrl, deps.projectRoot);
  try {
    if (deps.db && payload.canvas_id && isIntegratedMediaModel(resolvedModel, 'video')) {
      const duration = Number(payload.duration) > 0 ? Number(payload.duration) : 5;
      recordMediaUsage(deps.db, {
        userId,
        canvasId: payload.canvas_id,
        nodeId: payload.node_id,
        kind: 'video',
        model: resolvedModel,
        resolution: payload.resolution,
        durationSec: duration,
        count: 1,
        referenceImages: collectUrls(payload.images).length,
        upstreamCostUsd,
      });
    }
  } catch (error) {
    console.warn('[billing] media video record failed:', error instanceof Error ? error.message : String(error));
  }
  deps.onPersisted?.(localUrl, userId, {
    prompt: String(payload.prompt || "").trim(),
    model: resolvedModel,
    duration: payload.duration,
    aspect_ratio: payload.aspect_ratio,
    resolution: payload.resolution,
  });

  console.log(`[canvas-video/${resolvedModel}] done`, {
    localUrl,
    upstream: String(upstreamUrl || "").slice(0, 120),
  });

  return {
    videos: [{ url: localUrl, kind: "video" }],
    url: localUrl,
    model: resolvedModel,
    upstream_url: upstreamUrl,
  };
}

async function runCanvasVideoTask(
  task: CanvasVideoTask,
  deps: CanvasVideoBridgeDeps,
  execute: () => Promise<CanvasVideoResult>,
): Promise<void> {
  const { payload } = task;
  task.status = "running";
  task.updated_at = Date.now();
  persistVideoTask(task, deps);
  try {
    const result = await execute();
    task.status = "succeeded";
    task.result = result;
    task.error = "";
    task.updated_at = Date.now();
    const writeback = writeCanvasTaskResult({
      canvasId: task.canvasId,
      nodeId: task.nodeId,
      userId: task.userId,
      kind: "video",
      urls: [result.url, ...result.videos.map((item) => item.url)],
      prompt: String(payload.prompt || ""),
      model: result.model,
      taskId: task.id,
      taskStartedAt: task.created_at,
    }, deps.db);
    task.canvasUpdatedAt = writeback.updatedAt || undefined;
    persistVideoTask(task, deps);
  } catch (e) {
    task.status = "failed";
    task.error = videoErrorText(e);
    task.updated_at = Date.now();
    const writeback = writeCanvasTaskResult({
      canvasId: task.canvasId,
      nodeId: task.nodeId,
      userId: task.userId,
      kind: "failure",
      error: task.error,
      taskId: task.id,
      taskStartedAt: task.created_at,
    }, deps.db);
    task.canvasUpdatedAt = writeback.updatedAt || undefined;
    persistVideoTask(task, deps);
    console.error("[canvas-video-task] failed:", task.id, task.error);
  }
}

export async function recoverInterruptedCanvasTasks(deps: CanvasVideoBridgeDeps): Promise<void> {
  const { db } = deps;
  if (!db) return;
  const rows = db.prepare(`SELECT task_id, user_id, upstream_query_path FROM canvas_tasks
    WHERE task_type = 'canvas-video' AND status IN ('queued', 'running') ORDER BY rowid`
  ).all() as Array<{ task_id: string; user_id: string; upstream_query_path: string }>;
  await Promise.all(rows.map(async (row) => {
    try {
      if (tasks.has(row.task_id)) return;
      const saved = readCanvasTask<CanvasVideoResult>(db, row.task_id, row.user_id);
      if (!saved || !["queued", "running"].includes(saved.status)) return;
      const task: CanvasVideoTask = {
        ...saved, payload: (saved.payload || {}) as CanvasVideoPayload,
        created_at: saved.createdAt, updated_at: saved.updatedAt,
      };
      tasks.set(task.id, task);
      await runCanvasVideoTask(task, deps, async () => {
        const upstreamId = task.upstreamTaskId?.trim();
        if (!upstreamId) throw new Error("服务重启中断，缺少上游任务 ID。请核对后手动重试，未自动重提。");
        // 两种视频模型共用 RunningHub 查询接口。旧记录没有路径时沿用服务端配置。
        const env = getRunningHubEnv();
        if (row.upstream_query_path) env.queryPath = row.upstream_query_path;
        let cost: number | undefined;
        const url = await pollRunningHubTask(env, upstreamId, "canvas-video/recover", (response) => {
          cost = extractUpstreamCost(response) ?? undefined;
        });
        return persistVideoResult(task.userId, task.payload, deps, url, cost);
      });
    } catch {
      console.error("[canvas-video] recovery failed", row.task_id);
    }
  }));
}

async function handleCanvasVideoSync(
  req: Request,
  res: Response,
  deps: CanvasVideoBridgeDeps
): Promise<void> {
  const payload = (req.body || {}) as CanvasVideoPayload;
  try {
    validateVideoPayload(payload);
    const result = await executeCanvasVideoJob(req.authUser?.id || "", payload, deps);
    res.json(result);
  } catch (e) {
    const err = e as Error & { status?: number; fidelityIssues?: FidelityIssue[] };
    const status = Number(err.status) || 502;
    const msg = videoErrorText(e);
    if (status >= 500) console.error("[canvas-video] failed:", msg);
    res.status(status).json({
      error: msg,
      ...(err.fidelityIssues ? { fidelity_issues: err.fidelityIssues } : {}),
    });
  }
}

export function registerCanvasVideoRoutes(app: Express, deps: CanvasVideoBridgeDeps) {
  const gate = deps.requireGate;
  if (deps.db) initCanvasTaskLedger(deps.db);

  app.post("/api/canvas-video-tasks", ...(gate ? [gate] : []), (req, res) => {
    try {
      const payload = (req.body || {}) as CanvasVideoPayload;
      validateVideoPayload(payload);
      const taskId = `canvas_vid_${uuidv4().replace(/-/g, "")}`;
      const now = Date.now();
      tasks.set(taskId, {
        id: taskId,
        userId: req.authUser?.id || "",
        canvasId: String(payload.canvas_id || ""),
        nodeId: String(payload.node_id || ""),
        payload,
        status: "queued",
        created_at: now,
        updated_at: now,
        result: null,
        error: "",
      });
      const task = tasks.get(taskId)!;
      persistVideoTask(task, deps);
      void runCanvasVideoTask(task, deps, () => executeCanvasVideoJob(task.userId, payload, deps, {
        onUpstreamTaskId(upstreamId) {
          task.upstreamTaskId = upstreamId;
          task.updated_at = Date.now();
          saveCanvasTaskUpstreamId(deps.db, task.id, upstreamId, getRunningHubEnv().queryPath);
        },
      }));
      res.json({ task_id: taskId, status: "queued" });
    } catch (e) {
      const err = e as Error & { status?: number; fidelityIssues?: FidelityIssue[] };
      res.status(Number(err.status) || 400).json({
        error: err instanceof Error ? err.message : String(e),
        ...(err.fidelityIssues ? { fidelity_issues: err.fidelityIssues } : {}),
      });
    }
  });

  app.get("/api/canvas-video-tasks/:taskId", ...(gate ? [gate] : []), (req, res) => {
    const userId = req.authUser?.id || "";
    const memoryTask = tasks.get(req.params.taskId);
    const task = memoryTask?.userId === userId
      ? memoryTask
      : readCanvasTask<CanvasVideoTask["result"]>(deps.db, req.params.taskId, userId);
    if (!task) {
      return res.status(404).json({
        error: "视频任务不存在，可能服务已重启或任务已过期",
        status: "failed",
      });
    }
    return res.json({
      id: task.id,
      status: task.status,
      result: task.status === "succeeded" ? task.result : null,
      error: task.error || undefined,
      upstream_task_id: task.upstreamTaskId || undefined,
      canvasUpdatedAt: "canvasUpdatedAt" in task ? task.canvasUpdatedAt : undefined,
      updated_at: "updated_at" in task ? task.updated_at : task.updatedAt,
    });
  });

  const syncHandlers: RequestHandler[] = [
    ...(gate ? [gate] : []),
    (req, res) => {
      void handleCanvasVideoSync(req, res, deps);
    },
  ];
  app.post("/api/canvas-video", ...syncHandlers);
  return () => recoverInterruptedCanvasTasks(deps);
}
