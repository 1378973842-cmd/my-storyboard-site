import type { Express, Request, RequestHandler, Response } from "express";
import type Database from "better-sqlite3";
import { videoCapability, videoIssue, type VideoOptions } from "../lib/videoModelCapabilities.js";
import { runVideoAdapter } from "./runningHubVideoAdapter.js";
import { persistVideoOutputs } from "./runningHubVideoResults.js";
import { v4 as uuidv4 } from "uuid";
import { extractUpstreamCost, isIntegratedMediaModel } from "../features/canvas-agent/core/mediaPricing.js";
import { recordMediaUsage } from "../features/canvas-agent/server/llmUsageStore.js";
import {
  isSparkVideo20Model,
  runSparkVideo20Job,
} from "./runningHubSparkVideo.js";
import { getRunningHubEnv, runHailuoH3VideoJob } from "./runningHubHailuoVideo.js";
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

export type CanvasVideoPayload = VideoOptions & {
  prompt?: string;
  provider_id?: string;
  model?: string;
  aspect_ratio?: string;
  images?: Array<{ url?: string; role?: string } | string>;
  videos?: string[];
  audios?: string[];
  enhance_prompt?: boolean;
  enable_upsample?: boolean;
  watermark?: boolean;
  camerafixed?: boolean;
  generate_audio?: boolean;
  real_person_mode?: boolean;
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
  onFramePersisted?: (localUrl: string, userId: string) => void;
  onPersisted?: (localUrl: string, userId: string, meta?: CanvasVideoPersistMeta) => void;
};

type CanvasVideoResult = {
  videos: Array<{ url: string; kind: "video" }>;
  url: string;
  model: string;
  upstream_url?: string;
  upstreamTaskId?: string;
  lastFrameUrl?: string;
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
  const capability = videoCapability(model);
  if (!capability) throw Object.assign(new Error('不支持的视频模型 ' + model), { status: 400 });
  const { images = [], videos = [], audios = [] } = payload;
  if (![images, videos, audios].every(Array.isArray) || collectUrls(images).length !== images.length ||
      [...videos, ...audios].some(url => typeof url !== 'string' || !url.trim())) {
    throw Object.assign(new Error('无效的参考素材'), { status: 400 });
  }
  if (capability.frameRoles) {
    const roles = images.map(i => typeof i === 'string' ? '' : i.role).filter(role => role && role !== 'reference');
    if (roles.some(role => !['first_frame','last_frame'].includes(role)) || new Set(roles).size !== roles.length)
      throw Object.assign(new Error('可灵首尾帧角色重复或无效'), { status: 400 });
  }
  const issue = videoIssue(capability, { ...payload, aspectRatio: payload.aspect_ratio }, {
    images: images.length, videos: videos.length, audios: audios.length,
  });
  if (issue) throw Object.assign(new Error(issue), { status: 400 });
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
  const capability = videoCapability(model)!;
  let upstreamTaskId: string | undefined;
  let response: unknown;
  const callbacks = {
    onUpstreamTaskId(id: string) {
      upstreamTaskId = id;
      hooks?.onUpstreamTaskId?.(id);
    },
    onSuccessPayload(raw: unknown) { response = raw; },
  };
  const legacy = {
    prompt, images, videos, audios, resolution: payload.resolution, duration: payload.duration,
    ratio: payload.aspect_ratio, projectRoot: deps.projectRoot, ...callbacks,
  };
  const upstreamUrl = isSparkVideo20Model(model)
    ? await runSparkVideo20Job({ ...legacy, generateAudio: payload.generate_audio,
        realPersonMode: payload.real_person_mode, watermark: payload.watermark, seed: payload.seed })
    : capability.family === 'hailuo'
      ? await runHailuoH3VideoJob(legacy)
      : await runVideoAdapter(capability, payload, deps.projectRoot, callbacks);
  return persistVideoResult(userId, payload, deps, upstreamUrl, response, upstreamTaskId);
}

async function persistVideoResult(
  userId: string, payload: CanvasVideoPayload, deps: CanvasVideoBridgeDeps,
  upstreamUrl: string, response: unknown, upstreamTaskId?: string,
): Promise<CanvasVideoResult> {
  const resolvedModel = videoCapability(payload.model)!.id;
  const upstreamCostUsd = extractUpstreamCost(response) ?? undefined;
  try {
    if (deps.db && isIntegratedMediaModel(resolvedModel, 'video')) {
      const duration = payload.duration == null ? 5 : Math.max(0, Number(payload.duration) || 0);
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
  // A successful paid job stays billable even when a later transfer fails.
  const { video: localUrl, lastFrameUrl, upstream } = await persistVideoOutputs(response, upstreamUrl, deps.projectRoot);
  if (lastFrameUrl) deps.onFramePersisted?.(lastFrameUrl, userId);
  deps.onPersisted?.(localUrl, userId, {
    prompt: String(payload.prompt || "").trim(),
    model: resolvedModel,
    duration: payload.duration,
    aspect_ratio: payload.aspect_ratio,
    resolution: payload.resolution,
  });

  return {
    videos: [{ url: localUrl, kind: "video" }],
    url: localUrl,
    model: resolvedModel,
    upstream_url: upstream, lastFrameUrl, upstreamTaskId,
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
      lastFrameUrl: result.lastFrameUrl,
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
        let response: unknown;
        const url = await pollRunningHubTask(env, upstreamId, "canvas-video/recover", raw => { response = raw; });
        return persistVideoResult(task.userId, task.payload, deps, url, response, upstreamId);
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
