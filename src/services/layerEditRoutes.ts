/**
 * 画布「单层 AI 改图」后端代理（RunningHub Seedream 5.5 image-to-image）。
 *
 * POST /api/ai/layer-edit            提交任务，立即返回 { taskId, status }（不阻塞，避免 Nginx 504）
 * GET  /api/ai/layer-edit/status     单次代理查询 /openapi/v2/query：
 *                                    - QUEUED / RUNNING 原样透传
 *                                    - SUCCESS：下载 results[0].url → 24h 临时链接转存本地（OSS 启用时同步）→ 返回同源 imageUrl + 真实宽高
 *                                    - FAILED：返回错误码/信息
 *                                    - 未知 taskId：404 expired（前端快速失败）
 */
import type { Express, RequestHandler } from "express";
import type Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import sharp from "sharp";
import { randomUUID } from "crypto";
import {
  buildLayerEditBody,
  getLayerDecomposeEnv,
  isLayerEditFailed,
  isLayerEditSuccess,
  LayerEditPayloadError,
  queryLayerEditTask,
  resolveLayerEditImageUrls,
  submitLayerEditTask,
  type LayerEditInput,
} from "./runningHubLayerEdit.js";
import { isOssEnabled, mapUploadsPathToKey, uploadBufferToOss } from "./ossStore.js";
import { recordFileOwnership } from "./canvasGenerations.js";

export type LayerEditRouteDeps = {
  projectRoot: string;
  db?: InstanceType<typeof Database>;
  requireGate?: RequestHandler;
};

type LayerEditTask = {
  id: string;
  createdAt: number;
  status: string;
  imageUrl?: string;
  imgW?: number;
  imgH?: number;
  error?: string;
  persistError?: string;
};

const TASK_TTL_MS = 30 * 60 * 1000;
const MAX_TASKS = 120;
const MAX_RESULT_BYTES = 40 * 1024 * 1024;
const LAYER_EDIT_SUBDIR = "layers";

const tasks = new Map<string, LayerEditTask>();

function pruneTasks(): void {
  const now = Date.now();
  for (const [id, task] of tasks) {
    if (now - task.createdAt > TASK_TTL_MS) tasks.delete(id);
  }
  while (tasks.size > MAX_TASKS) {
    const oldest = tasks.keys().next().value;
    if (!oldest) break;
    tasks.delete(oldest);
  }
}

function fileName(taskId: string): string {
  return `layer_edit_${taskId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}_${randomUUID().slice(0, 8)}.png`;
}

async function downloadBinary(url: string): Promise<{ buffer: Buffer; mime: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`下载失败 (${res.status})`);
    const arr = await res.arrayBuffer();
    if (!arr.byteLength) throw new Error("下载内容为空");
    if (arr.byteLength > MAX_RESULT_BYTES) {
      throw new Error(`结果图超过 ${Math.round(MAX_RESULT_BYTES / (1024 * 1024))}MB`);
    }
    const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    return { buffer: Buffer.from(arr), mime: mime.startsWith("image/") ? mime : "image/png" };
  } finally {
    clearTimeout(timer);
  }
}

/** 结果落库：写入 /uploads/layers（OSS 启用时同步上传），返回同源地址 + sharp 实测宽高 */
async function persistEditResult(
  deps: LayerEditRouteDeps,
  taskId: string,
  sourceUrl: string,
  userId: string
): Promise<{ imageUrl: string; imgW: number; imgH: number }> {
  const { buffer, mime } = await downloadBinary(sourceUrl);
  const name = fileName(taskId);
  const webPath = `/uploads/${LAYER_EDIT_SUBDIR}/${name}`;
  const abs = path.join(deps.projectRoot, "public", "uploads", LAYER_EDIT_SUBDIR, name);
  mkdirSync(path.dirname(abs), { recursive: true });
  let imgW = 0;
  let imgH = 0;
  try {
    const meta = await sharp(buffer).metadata();
    imgW = Number(meta.width || 0);
    imgH = Number(meta.height || 0);
  } catch {
    imgW = 0;
    imgH = 0;
  }
  if (isOssEnabled()) {
    try {
      await uploadBufferToOss({
        key: mapUploadsPathToKey(webPath),
        buffer,
        mime,
        meta: { kind: "layer-edit", owner: userId || "" },
      });
    } catch (err) {
      console.warn("[ai/layer-edit] OSS 上传失败，保留本地", (err as Error)?.message);
    }
  }
  writeFileSync(abs, buffer);
  if (deps.db && userId) {
    try {
      recordFileOwnership(deps.db, webPath, userId);
    } catch (err) {
      console.warn("[ai/layer-edit] 归属登记失败", (err as Error)?.message);
    }
  }
  return { imageUrl: webPath, imgW, imgH };
}

export function registerLayerEditRoutes(app: Express, deps: LayerEditRouteDeps): void {
  const gate: RequestHandler = deps.requireGate || ((_req, _res, next) => next());

  app.post("/api/ai/layer-edit", gate, async (req, res) => {
    const env = getLayerDecomposeEnv();
    if (!env) {
      res.status(503).json({ error: "RUNNINGHUB_API_KEY 未配置", code: "no_key" });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = buildLayerEditBody(req.body as LayerEditInput);
    } catch (err) {
      if (err instanceof LayerEditPayloadError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: (err as Error)?.message || "请求体非法", code: "bad_request" });
      return;
    }
    const userId = String((req as unknown as { authUser?: { id?: string } }).authUser?.id || "");
    try {
      const rawUrls = (body.imageUrls as string[]) || [];
      const resolved = await resolveLayerEditImageUrls(rawUrls, deps.projectRoot, env);
      body.imageUrls = resolved;
      const submitted = await submitLayerEditTask(env, body);
      pruneTasks();
      const task: LayerEditTask = {
        id: submitted.taskId,
        createdAt: Date.now(),
        status: submitted.status || "QUEUED",
      };
      tasks.set(task.id, task);
      console.info("[ai/layer-edit] submitted", {
        taskId: task.id,
        imageCount: resolved.length,
        resolution: body.resolution,
        background: body.background,
        promptLength: String(body.prompt).length,
        userId,
      });
      res.json({
        taskId: task.id,
        status: task.status,
        imageCount: resolved.length,
        pollAfterMs: 2500,
      });
    } catch (err) {
      console.error("[ai/layer-edit] submit failed", (err as Error)?.message);
      res.status(502).json({ error: (err as Error)?.message || "改图提交失败", code: "submit_failed" });
    }
  });

  app.get("/api/ai/layer-edit/status", gate, async (req, res) => {
    const taskId = String(req.query.taskId || "").trim();
    if (!taskId) {
      res.status(400).json({ error: "缺少 taskId", code: "bad_request" });
      return;
    }
    const task = tasks.get(taskId);
    if (!task || Date.now() - task.createdAt > TASK_TTL_MS) {
      res.status(404).json({ error: "任务不存在或已过期", code: "expired", expired: true });
      return;
    }
    if (isLayerEditSuccess(task.status) && task.imageUrl) {
      res.json({
        taskId,
        status: "SUCCESS",
        imageUrl: task.imageUrl,
        imgW: task.imgW || 0,
        imgH: task.imgH || 0,
        cached: true,
      });
      return;
    }
    const env = getLayerDecomposeEnv();
    if (!env) {
      res.status(503).json({ error: "RUNNINGHUB_API_KEY 未配置", code: "no_key" });
      return;
    }
    try {
      const result = await queryLayerEditTask(env, taskId);
      task.status = result.status || task.status;
      if (isLayerEditFailed(task.status)) {
        task.error = result.error || "改图任务失败";
        res.json({ taskId, status: "FAILED", error: task.error, errorCode: "layer_edit_failed" });
        return;
      }
      if (!isLayerEditSuccess(task.status)) {
        res.json({ taskId, status: task.status || "RUNNING", pollAfterMs: 2500 });
        return;
      }
      if (!result.resultUrl) {
        res.json({
          taskId,
          status: "FAILED",
          error: "上游返回 SUCCESS 但没有结果图",
          errorCode: "empty_result",
        });
        return;
      }
      const userId = String((req as unknown as { authUser?: { id?: string } }).authUser?.id || "");
      try {
        const persisted = await persistEditResult(deps, taskId, result.resultUrl, userId);
        task.imageUrl = persisted.imageUrl;
        task.imgW = persisted.imgW;
        task.imgH = persisted.imgH;
        task.status = "SUCCESS";
        console.info("[ai/layer-edit] success", {
          taskId,
          imageUrl: persisted.imageUrl,
          imgW: persisted.imgW,
          imgH: persisted.imgH,
        });
        res.json({
          taskId,
          status: "SUCCESS",
          imageUrl: persisted.imageUrl,
          imgW: persisted.imgW,
          imgH: persisted.imgH,
        });
      } catch (err) {
        // 转存失败：保留上游临时链接，前端仍可立即使用（24h 内）
        task.imageUrl = result.resultUrl;
        task.imgW = 0;
        task.imgH = 0;
        task.persistError = (err as Error)?.message || "转存失败";
        task.status = "SUCCESS";
        console.warn("[ai/layer-edit] persist failed, fallback to upstream url", task.persistError);
        res.json({
          taskId,
          status: "SUCCESS",
          imageUrl: result.resultUrl,
          imgW: 0,
          imgH: 0,
          temporary: true,
        });
      }
    } catch (err) {
      console.error("[ai/layer-edit] status failed", (err as Error)?.message);
      res.status(502).json({ error: (err as Error)?.message || "改图查询失败", code: "query_failed" });
    }
  });
}
