import type { Express, Request, RequestHandler, Response } from "express";
import type Database from "better-sqlite3";
import { admitMedia, mediaBudget, MediaTaskRegistry } from "./mediaTaskRegistry.js";
import { videoCapability, videoIssue, type VideoOptions } from "../lib/videoModelCapabilities.js";
import { initVideoSources, lookupVideoPreviews, prepareVideoUpgrade, recordVideoSource } from "./videoArtifactSources.js";
import { runVideoAdapter, upgradeVideo } from "./runningHubVideoAdapter.js";
import { persistVideoOutputs } from "./runningHubVideoResults.js";
import { v4 as uuidv4 } from "uuid";
import { extractUpstreamCost, isIntegratedMediaModel } from "../features/canvas-agent/core/mediaPricing.js";
import { probeTimelineDuration } from "./ffmpegMediaTools.js";
import { backfillVideoMediaUsageDuration, recordMediaUsage } from "../features/canvas-agent/server/llmUsageStore.js";
import {
  isSparkVideo20Model,
  runSparkVideo20Job,
} from "./runningHubSparkVideo.js";
import { getRunningHubEnv, runHailuoH3VideoJob } from "./runningHubHailuoVideo.js";
import {
  pollRunningHubTask, RunningHubPollDeferred, RunningHubTaskUnavailable,
  runningHubDeadline, withRunningHubDeadline, scheduleRunningHubExpiry, clearRunningHubExpiry,
} from "./runningHubStoryboardImage.js";
import {
  initCanvasTaskLedger,
  type CanvasSlot,
  reserveCanvasSubmission,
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

export type CanvasVideoPayload = VideoOptions & CanvasSlot & {
  operation?: 'generate' | 'upgrade';
  artifactId?: string;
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
  probeDuration?: typeof probeTimelineDuration;
  /** 可选：登记文件归属 / 写入生成历史 */
  onFramePersisted?: (localUrl: string, userId: string) => void;
  onPersisted?: (localUrl: string, userId: string, meta?: CanvasVideoPersistMeta) => void;
};

type CanvasVideoResult = {
  videos: Array<{ url: string; kind: "video" }>;
  url: string;
  model: string;
  artifactId?: string;
  resolution?: string;
  expiresAt?: number;
  canUpgrade?: boolean;
  upgradeTargets?: string[];
  lastFrameUrl?: string;
  warning?: string;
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
  retryPollAt?: number;
  queryPath?: string;
};

const tasks = new MediaTaskRegistry<CanvasVideoTask>("canvas-video");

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
  const text = parts.join(" | ");
  return /task_?id["']?\s*[:=]/i.test(text)
    ? '上游视频任务异常，请核验任务状态后再尝试' : text;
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
  if (payload.operation !== undefined && payload.operation !== 'generate')
    throw Object.assign(new Error('升级仅支持异步视频任务接口'), { status: 400 });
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
  hooks?: { onUpstreamTaskId?: (taskId: string) => void; sourceId?: string; taskId: string; createdAt: number }
): Promise<CanvasVideoResult> {
  const createdAt = hooks?.createdAt ?? Date.now();
  const { prompt, model } = payload.operation === 'upgrade'
    ? { prompt: payload.prompt || '', model: payload.model! }
    : validateVideoPayload(payload);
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
  if (payload.operation === 'upgrade' && !hooks?.sourceId) throw new Error('缺少样片来源');
  const upstreamUrl = payload.operation === 'upgrade'
    ? await upgradeVideo(payload, hooks!.sourceId!, callbacks)
    : isSparkVideo20Model(model)
    ? await runSparkVideo20Job({ ...legacy, generateAudio: payload.generate_audio,
        realPersonMode: payload.real_person_mode, watermark: payload.watermark, seed: payload.seed })
    : capability.family === 'hailuo'
      ? await runHailuoH3VideoJob(legacy)
      : await runVideoAdapter(capability, payload, deps.projectRoot, callbacks);
  return persistVideoResult(userId, payload, deps, upstreamUrl, response, upstreamTaskId, hooks?.taskId || uuidv4(), createdAt);
}

async function persistVideoResult(
  userId: string, payload: CanvasVideoPayload, deps: CanvasVideoBridgeDeps,
  upstreamUrl: string, response: unknown, upstreamTaskId: string | undefined, taskId: string, createdAt: number,
): Promise<CanvasVideoResult> {
  const cap = videoCapability(payload.model)!;
  const resolvedModel = cap.id;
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
        upstreamCostUsd, taskId, slotIndex: payload.slotIndex,
      });
    }
  } catch (error) {
    console.warn('[billing] media video record failed:', error instanceof Error ? error.message : String(error));
  }
  // A successful paid job stays billable even when a later transfer fails.
  const { video: localUrl, lastFrameUrl, warning } = await persistVideoOutputs(response, upstreamUrl, deps.projectRoot);
  const artifact = deps.db && userId
    ? recordVideoSource(deps.db, userId, localUrl, payload, upstreamTaskId || '', taskId, createdAt)
    : undefined;
  if (lastFrameUrl) deps.onFramePersisted?.(lastFrameUrl, userId);
  deps.onPersisted?.(localUrl, userId, {
    prompt: String(payload.prompt || "").trim(),
    model: resolvedModel,
    duration: payload.duration,
    aspect_ratio: payload.aspect_ratio,
    resolution: payload.resolution,
  });

  // 文件归属已登记，沿用时间线的视频轨时长。探测或补账异常不改变生成结果。
  if (deps.db && userId && cap.smart && String(payload.duration) === cap.smart) {
    try {
      const durationSec = await (deps.probeDuration ?? probeTimelineDuration)(
        deps.projectRoot, localUrl, { db: deps.db, userId },
      );
      if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error("无效的视频时长");
      backfillVideoMediaUsageDuration(deps.db, {
        userId, taskId, slotIndex: payload.slotIndex, durationSec, referenceImages: collectUrls(payload.images).length,
      });
    } catch (error) {
      console.warn("[billing] video duration backfill failed:", taskId, error instanceof Error ? error.message : String(error));
    }
  }

  return {
    videos: [{ url: localUrl, kind: "video" }],
    url: localUrl,
    model: resolvedModel,
    lastFrameUrl, warning, ...artifact,
  };
}

async function runCanvasVideoTask(
  task: CanvasVideoTask,
  deps: CanvasVideoBridgeDeps,
  execute: () => Promise<CanvasVideoResult>,
): Promise<void> {
  const { payload } = task;
  tasks.setWaiting(task.id, false);
  delete task.retryPollAt;
  task.status = "running";
  task.updated_at = Date.now();
  try {
    persistVideoTask(task, deps);
    const result = await withRunningHubDeadline(task.created_at, execute);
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
      upgradeResolution: payload.operation === 'upgrade' ? payload.resolution : undefined,
      taskId: task.id,
      taskStartedAt: task.created_at,
    }, deps.db);
    if (payload.operation === 'upgrade' && !writeback.mutated)
      task.error = '正片已转存，但原节点无法写入。请在生成历史查看，勿重复付费。';
    task.canvasUpdatedAt = writeback.updatedAt || undefined;
    persistVideoTask(task, deps);
  } catch (e) {
    if (e instanceof RunningHubPollDeferred && task.upstreamTaskId) {
      task.retryPollAt = Math.min(Date.now() + 30_000, runningHubDeadline(task.created_at));
      watchVideoExpiry(deps, task.id, task.userId, task.created_at);
      if (deps.db) tasks.setWaiting(task.id, true);
      return;
    }
    task.status = "failed";
    task.error = payload.operation === 'upgrade' && !(e instanceof RunningHubTaskUnavailable)
      ? (/expired|invalid|过期|失效|不存在/i.test(videoErrorText(e))
        ? '样片任务已失效或过期，无法升级，未重新生成'
        : '正片升级失败，请核查上游任务状态及费用，未重新生成')
      : videoErrorText(e);
    task.updated_at = Date.now();
    // An upgrade failure must not mark an already successful preview as failed.
    const writeback = payload.operation === 'upgrade' ? { updatedAt: 0 } : writeCanvasTaskResult({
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
  } finally {
    if (task.status === "succeeded" || task.status === "failed") {
      clearRunningHubExpiry(task.id);
      tasks.finish(task.id);
      // 大图与参考素材已经入账，轮询回执只需结果。
      task.payload = {};
    }
  }
}

function watchVideoExpiry(deps: CanvasVideoBridgeDeps, id: string, userId: string, createdAt: number) {
  scheduleRunningHubExpiry(id, createdAt, async () => {
    if (deps.db && !deps.db.open) return;
    const task = tasks.get(id);
    if (task) {
      if (task.retryPollAt) await resumeCanvasVideo(task, deps);
      return;
    }
    const row = readCanvasTask<CanvasVideoResult>(deps.db, id, userId);
    if (row?.taskType === "canvas-video" && ["queued", "running"].includes(row.status)) {
      await resumeCanvasVideo({ ...row, payload: row.payload as CanvasVideoPayload,
        created_at: row.createdAt, updated_at: row.updatedAt }, deps);
    }
  });
}

function resumeCanvasVideo(task: CanvasVideoTask, deps: CanvasVideoBridgeDeps) {
  return runCanvasVideoTask(task, deps, async () => {
    const upstreamId = task.upstreamTaskId?.trim();
    if (!upstreamId) throw new Error("服务重启中断，缺少上游任务 ID。请核对后手动重试，未自动重提。");
    // 两种视频模型共用 RunningHub 查询接口。旧记录没有路径时沿用服务端配置。
    let env;
    try { env = getRunningHubEnv(); }
    catch { throw new RunningHubPollDeferred("暂时无法恢复查询"); }
    if (task.queryPath) env.queryPath = task.queryPath;
    let response: unknown;
    const url = await pollRunningHubTask(env, upstreamId, "canvas-video/recover", raw => { response = raw; });
    return persistVideoResult(task.userId, task.payload, deps, url, response, upstreamId, task.id, task.created_at);
  });
}

export async function recoverInterruptedCanvasTasks(deps: CanvasVideoBridgeDeps): Promise<void> {
  const { db } = deps;
  if (!db) return;
  initVideoSources(db);
  const rows = db.prepare(`SELECT task_id, user_id, upstream_query_path FROM canvas_tasks
    WHERE task_type = 'canvas-video' AND status IN ('queued', 'running') ORDER BY rowid`
  ).all() as Array<{ task_id: string; user_id: string; upstream_query_path: string }>;
  await Promise.all(rows.map(async (row) => {
    try {
      if (tasks.has(row.task_id)) return;
      const saved = readCanvasTask<CanvasVideoResult>(db, row.task_id, row.user_id);
      if (!saved || !["queued", "running"].includes(saved.status)) return;
      // 启动时避免全量抢占，未放行的付费记录在用户下一次 GET 继续接管。
      const expired = Date.now() >= runningHubDeadline(saved.createdAt);
      if (!expired && saved.upstreamTaskId && !mediaBudget.available(saved.userId)) {
        return watchVideoExpiry(deps, saved.id, saved.userId, saved.createdAt);
      }
      const task: CanvasVideoTask = {
        ...saved, payload: (saved.payload || {}) as CanvasVideoPayload,
        created_at: saved.createdAt, updated_at: saved.updatedAt,
      };
      if (saved.upstreamTaskId && !expired) tasks.start(task.id, task);
      task.queryPath = row.upstream_query_path;
      await resumeCanvasVideo(task, deps);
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
  const slot = admitMedia(req.authUser?.id, res);
  if (!slot) return;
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
  } finally { slot.close(); }
}

export function registerCanvasVideoRoutes(app: Express, deps: CanvasVideoBridgeDeps) {
  const gate = deps.requireGate;
  if (deps.db) {
    initCanvasTaskLedger(deps.db);
    initVideoSources(deps.db);
  }

  app.post("/api/canvas-video-previews", ...(gate ? [gate] : []), (req, res) => {
    const user = req.authUser?.id;
    const urls = req.body?.urls;
    if (!user || !deps.db) return res.json({ previews: [] });
    if (!Array.isArray(urls) || urls.length > 200 || urls.some(u => typeof u !== 'string'))
      return res.status(400).json({ error: '无效的样片列表' });
    return res.json({ previews: lookupVideoPreviews(deps.db, user, urls) });
  });

  app.post("/api/canvas-video-tasks", ...(gate ? [gate] : []), async (req, res) => {
    try {
      const input = (req.body || {}) as CanvasVideoPayload;
      const upgrade = input.operation === 'upgrade'
        ? await prepareVideoUpgrade(deps.db, deps.projectRoot, req.authUser?.id || '', input)
        : null;
      const payload = upgrade ? { ...upgrade.payload, idempotencyKey: input.idempotencyKey,
        slotIndex: input.slotIndex, batchKey: input.batchKey } : input;
      if (!upgrade) validateVideoPayload(payload);
      let reservation;
      try {
        reservation = reserveCanvasSubmission(deps.db, req.authUser?.id || "", "canvas-video", payload,
          `canvas_vid_${uuidv4().replace(/-/g, "")}`, owner => mediaBudget.check(owner));
      } catch (err) {
        if (upgrade && (err as {code?: string}).code === 'SQLITE_CONSTRAINT_UNIQUE')
          return res.status(409).json({ error: '该样片的同规格正片正在升级，请勿重复提交' });
        if ((err as {status?: number}).status) throw err;
        throw new Error('无法保存视频任务，未发起付费提交');
      }
      const { task: record, replay } = reservation;
      const { id: taskId, createdAt: now } = record;
      const active = tasks.get(taskId);
      if (replay || active) return res.json({ task_id: taskId, status: active?.status ?? record.status });
      const task: CanvasVideoTask = {
        ...record, payload, result: null, created_at: now, updated_at: now,
      };
      tasks.start(taskId, task);
      void runCanvasVideoTask(task, deps, () => executeCanvasVideoJob(task.userId, payload, deps, {
        taskId, createdAt: now, sourceId: upgrade?.upstreamId,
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
    let task = memoryTask?.userId === userId
      ? memoryTask
      : readCanvasTask<CanvasVideoTask["result"]>(deps.db, req.params.taskId, userId);
    if (!task || ("taskType" in task && task.taskType !== "canvas-video")) {
      return res.status(404).json({
        error: "视频任务不存在，可能服务已重启或任务已过期",
        status: "failed",
      });
    }
    if (!memoryTask && "taskType" in task && task.upstreamTaskId && ["queued", "running"].includes(task.status)) {
      const recovered: CanvasVideoTask = { ...task, payload: task.payload as CanvasVideoPayload,
        created_at: task.createdAt, updated_at: task.updatedAt };
      if (Date.now() < runningHubDeadline(task.createdAt)) {
        const slot = admitMedia(userId, res);
        if (!slot) return;
        tasks.start(task.id, recovered, slot);
      }
      task = recovered;
      void resumeCanvasVideo(recovered, deps);
    } else if ("retryPollAt" in task && task.retryPollAt && Date.now() >= task.retryPollAt) {
      void resumeCanvasVideo(task, deps);
    }
    // Whitelist public fields even for legacy task results stored before upgrade support.
    const r = task.status === 'succeeded' ? task.result : null;
    return res.json({
      id: task.id,
      status: task.status,
      result: r ? { model: r.model, url: r.url, videos: r.videos, lastFrameUrl: r.lastFrameUrl,
        artifactId: r.artifactId, resolution: r.resolution, expiresAt: r.expiresAt,
        canUpgrade: Boolean(r.canUpgrade && Number(r.expiresAt) > Date.now()), upgradeTargets: r.upgradeTargets } : null,
      warning: r?.warning,
      error: task.error || undefined,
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
