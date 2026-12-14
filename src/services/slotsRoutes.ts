/**
 * `/slots` 工作区独立 Nano Banana 3 异步生图路由（与画布节点完全解耦）。
 *
 * POST /api/slots/nb3/submit  提交生图任务，立即返回 { success: true, taskId, status: 'RUNNING' }
 * GET  /api/slots/nb3/status  轮询任务状态，返回 { success: true, status, url?, imageUrls?, error? }
 */
import type { Express, Request, RequestHandler, Response } from "express";
import { v4 as uuidv4 } from "uuid";
import {
  getStoryboardImageEnv,
  normalizeNb3AspectRatio,
  normalizeNb3Resolution,
  runStoryboardRunningHubNb3Job,
  type Nb3Resolution,
} from "./runningHubStoryboardImage.js";

export type SlotsRouteDeps = {
  projectRoot: string;
  requireGate?: RequestHandler;
  persistImage: (input: string, userId?: string) => Promise<string>;
};

type SlotsNb3ThinkingLevel = "minimal" | "medium" | "high";

type SlotsNb3SubmitInput = {
  prompt: string;
  imageInputs: string[];
  aspectRatio?: string;
  resolution: Nb3Resolution;
  transparent: boolean;
  thinkingLevel: SlotsNb3ThinkingLevel;
  systemPrompt?: string;
};

type SlotsNb3Task = {
  taskId: string;
  userId: string;
  status: "RUNNING" | "SUCCESS" | "FAILED";
  createdAt: number;
  updatedAt: number;
  url?: string;
  imageUrls?: string[];
  error?: string;
};

const TASK_TTL_MS = 30 * 60 * 1000;
const tasks = new Map<string, SlotsNb3Task>();

function pruneTasks(): void {
  const cutoff = Date.now() - TASK_TTL_MS;
  for (const [id, task] of tasks) {
    if (task.updatedAt < cutoff) tasks.delete(id);
  }
}

function normalizeThinkingLevel(raw: unknown): SlotsNb3ThinkingLevel {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "minimal" || s === "medium" || s === "high") return s;
  return "medium";
}

function validateSlotsNb3SubmitPayload(raw: Record<string, unknown>): SlotsNb3SubmitInput {
  const prompt = String(raw.prompt || "").trim();
  if (!prompt) {
    throw Object.assign(new Error("生成提示词 prompt 不能为空"), { status: 400 });
  }
  const imageInputs = Array.isArray(raw.imageInputs)
    ? raw.imageInputs.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 14)
    : [];

  const ratioRaw = String(raw.aspectRatio || "").trim();
  const normalizedRatio = ratioRaw ? normalizeNb3AspectRatio(ratioRaw) : "";
  const resolution = normalizeNb3Resolution(String(raw.resolution || ""), "2K");
  const safeResolution: Nb3Resolution =
    resolution === "1K" || resolution === "2K" || resolution === "4K" ? resolution : "2K";
  const transparent = Boolean(raw.transparent);
  const thinkingLevel = normalizeThinkingLevel(raw.thinkingLevel);
  const systemPrompt = String(raw.systemPrompt || "").trim() || undefined;

  return {
    prompt,
    imageInputs,
    aspectRatio: normalizedRatio || undefined,
    resolution: safeResolution,
    transparent,
    thinkingLevel,
    systemPrompt,
  };
}

async function runSlotsNb3TaskAsync(
  task: SlotsNb3Task,
  input: SlotsNb3SubmitInput,
  deps: SlotsRouteDeps
): Promise<void> {
  try {
    const nb3Res = await runStoryboardRunningHubNb3Job({
      prompt: input.prompt,
      image_inputs: input.imageInputs,
      aspect_ratio: input.aspectRatio,
      image_size: input.resolution,
      nb3Mode: input.transparent ? "transparent" : "generate",
      thinkingLevel: input.thinkingLevel,
      background: input.transparent ? "transparent" : "auto",
      outputFormat: "png",
      systemPrompt: input.systemPrompt,
      projectRoot: deps.projectRoot,
    });

    const upstreamUrls = (nb3Res.imageUrls || []).map((u) => String(u || "").trim()).filter(Boolean);
    if (upstreamUrls.length === 0) {
      throw new Error("Nano Banana 3 未返回可用图片");
    }

    const persistedUrls: string[] = [];
    for (const upstreamUrl of upstreamUrls) {
      const localUrl = await deps.persistImage(upstreamUrl, task.userId || undefined);
      if (localUrl) persistedUrls.push(localUrl);
    }
    if (persistedUrls.length === 0) {
      throw new Error("图片持久化失败，请稍后重试");
    }

    task.status = "SUCCESS";
    task.url = persistedUrls[0];
    task.imageUrls = persistedUrls;
    task.updatedAt = Date.now();
    console.log("[slots-nb3] success", {
      taskId: task.taskId,
      url: persistedUrls[0],
      count: persistedUrls.length,
    });
  } catch (err) {
    task.status = "FAILED";
    task.error = err instanceof Error ? err.message : String(err);
    task.updatedAt = Date.now();
    console.warn("[slots-nb3] failed", {
      taskId: task.taskId,
      error: task.error,
    });
  }
}

export function registerSlotsRoutes(app: Express, deps: SlotsRouteDeps): void {
  const gate = deps.requireGate;

  app.post("/api/slots/nb3/submit", ...(gate ? [gate] : []), (req: Request, res: Response) => {
    try {
      const input = validateSlotsNb3SubmitPayload((req.body || {}) as Record<string, unknown>);
      const env = getStoryboardImageEnv();
      if (!env.apiKey) {
        return res.status(500).json({ error: "未配置 STORYBOARD_IMAGE_API_KEY / RUNNINGHUB_API_KEY" });
      }
      pruneTasks();
      const taskId = `slots_nb3_${uuidv4().replace(/-/g, "")}`;
      const now = Date.now();
      const task: SlotsNb3Task = {
        taskId,
        userId: req.authUser?.id || "",
        status: "RUNNING",
        createdAt: now,
        updatedAt: now,
      };
      tasks.set(taskId, task);
      void runSlotsNb3TaskAsync(task, input, deps);
      return res.json({ success: true, taskId, status: "RUNNING" });
    } catch (err) {
      const status = Number((err as { status?: unknown }).status) || 400;
      return res.status(status).json({ error: err instanceof Error ? err.message : "提交生图任务失败" });
    }
  });

  app.get("/api/slots/nb3/status", ...(gate ? [gate] : []), (req: Request, res: Response) => {
    pruneTasks();
    const taskId = String(req.query.taskId || "").trim();
    if (!taskId) {
      return res.status(400).json({ error: "缺少 taskId" });
    }
    const task = tasks.get(taskId);
    const user = req.authUser;
    if (!task || (user && task.userId && task.userId !== user.id && user.role !== "admin")) {
      return res.status(404).json({ error: "任务不存在或已过期", status: "FAILED" });
    }
    return res.json({
      success: true,
      status: task.status,
      ...(task.url ? { url: task.url } : {}),
      ...(task.imageUrls?.length ? { imageUrls: task.imageUrls } : {}),
      ...(task.error ? { error: task.error } : {}),
    });
  });
}
