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
import { admitMedia, MediaTaskRegistry } from "./mediaTaskRegistry.js";
import { detectMedia, readMediaBytes } from "./mediaSafety.js";

export type LayerEditRouteDeps = {
  projectRoot: string;
  db?: InstanceType<typeof Database>;
  requireGate?: RequestHandler;
};

type LayerEditTask = {
  id: string;
  userId: string;
  createdAt: number;
  status: string;
  imageUrl?: string;
  imgW?: number;
  imgH?: number;
  error?: string;
  persistError?: string;
};

const MAX_RESULT_BYTES = 40 * 1024 * 1024;
const LAYER_EDIT_SUBDIR = "layers";

const tasks = new MediaTaskRegistry<LayerEditTask>("layer-edit");

function fileName(taskId: string): string {
  return `layer_edit_${taskId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}_${randomUUID().slice(0, 8)}.png`;
}

async function downloadBinary(url: string): Promise<{ buffer: Buffer; mime: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`下载失败 (${res.status})`);
    const buffer = await readMediaBytes(res, MAX_RESULT_BYTES);
    const media = detectMedia(buffer);
    if (media?.kind !== "image" || media.ext === ".svg") throw new Error("上游未返回受支持的位图");
    return { buffer, mime: media.mime };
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
  if (deps.db && userId) recordFileOwnership(deps.db, webPath, userId);
  writeFileSync(abs, buffer);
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
    const slot = admitMedia(req.authUser?.id, res);
    if (!slot) return;
    const { userId } = slot;
    try {
      const rawUrls = (body.imageUrls as string[]) || [];
      const resolved = await resolveLayerEditImageUrls(rawUrls, deps.projectRoot, env);
      body.imageUrls = resolved;
      const submitted = await submitLayerEditTask(env, body);
      const task: LayerEditTask = {
        userId,
        id: submitted.taskId,
        createdAt: Date.now(),
        status: submitted.status || "QUEUED",
      };
      tasks.start(task.id, task, slot, deps.db);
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
    } finally { slot.close(); }
  });

  app.get("/api/ai/layer-edit/status", gate, async (req, res) => {
    const taskId = String(req.query.taskId || "").trim();
    if (!taskId) {
      res.status(400).json({ error: "缺少 taskId", code: "bad_request" });
      return;
    }
    let task: LayerEditTask | undefined;
    try {
      task = tasks.owned(deps.db, taskId, req.authUser?.id);
    } catch (error) {
      return res.status((error as {status?: number}).status || 500).json({ error: "任务暂时无法接管，请稍后刷新" });
    }
    if (!task) {
      res.status(404).json({ error: "任务不存在或已过期", code: "expired", expired: true });
      return;
    }
    if (task.error) return res.json({taskId, status: "FAILED", error: task.error});
    if (isLayerEditSuccess(task.status) && task.imageUrl) {
      res.json({
        taskId,
        status: "SUCCESS",
        imageUrl: task.imageUrl,
        imgW: task.imgW || 0,
        imgH: task.imgH || 0,
        cached: true,
        temporary: task.persistError ? true : undefined,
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
        tasks.finish(taskId, deps.db, true);
        res.json({ taskId, status: "FAILED", error: task.error, errorCode: "layer_edit_failed" });
        return;
      }
      if (!isLayerEditSuccess(task.status)) {
        res.json({ taskId, status: task.status || "RUNNING", pollAfterMs: 2500 });
        return;
      }
      if (!result.resultUrl) {
        task.status = "FAILED";
        task.error = "上游返回 SUCCESS 但没有结果图";
        tasks.finish(taskId, deps.db, true);
        res.json({
          taskId,
          status: "FAILED",
          error: "上游返回 SUCCESS 但没有结果图",
          errorCode: "empty_result",
        });
        return;
      }
      const { userId } = task;
      try {
        const persisted = await persistEditResult(deps, taskId, result.resultUrl, userId);
        task.imageUrl = persisted.imageUrl;
        task.imgW = persisted.imgW;
        task.imgH = persisted.imgH;
        task.status = "SUCCESS";
        tasks.finish(taskId, deps.db);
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
        tasks.finish(taskId, deps.db);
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
