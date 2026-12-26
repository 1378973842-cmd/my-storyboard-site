/**
 * 单图浮动工具栏 Nano Banana 3 统一异步工具路由（蒙版重绘 / 高清超分 / 一键抠图）。
 *
 * POST /api/runninghub/v2/nb3-tool/submit  提交任务，立即返回 { success: true, taskId, status: 'RUNNING' }
 * GET  /api/runninghub/v2/nb3-tool/status  查询任务态，返回 { success: true, status, url?, width?, height?, error? }
 */
import type { Express, Request, RequestHandler, Response } from "express";
import sharp from "sharp";
import { v4 as uuidv4 } from "uuid";
import { admitMedia, MediaTaskRegistry, type MediaDb } from "./mediaTaskRegistry.js";
import { readMediaBytes } from "./mediaSafety.js";
import {
  assertNb3Upsample8kMinEdge,
  getStoryboardImageEnv,
  normalizeNb3Resolution,
  readMediaBufferForInput,
  runStoryboardRunningHubNb3Job,
  type Nb3Resolution,
} from "./runningHubStoryboardImage.js";

export type Nb3ToolKind = "mask_repaint" | "upscale" | "cutout";

export type Nb3ToolSubmitInput = {
  tool: Nb3ToolKind;
  imageUrl: string;
  maskUrl: string;
  prompt: string;
  resolution?: Nb3Resolution;
  preserveOriginalSize: boolean;
};

export type RunningHubNb3ToolRouteDeps = {
  projectRoot: string;
  requireGate?: RequestHandler;
  db?: MediaDb;
  persistImage: (input: string, userId?: string) => Promise<string>;
};

type Nb3ToolTask = {
  taskId: string;
  userId: string;
  tool: Nb3ToolKind;
  status: "RUNNING" | "SUCCESS" | "FAILED";
  createdAt: number;
  updatedAt: number;
  url?: string;
  width?: number;
  height?: number;
  error?: string;
};

const tasks = new MediaTaskRegistry<Nb3ToolTask>("nb3-tool");

export function selectAutoNb3Resolution(origW: number, origH: number): "1K" | "2K" | "4K" {
  const maxEdge = Math.max(Number(origW || 0), Number(origH || 0));
  if (maxEdge > 2200) return "4K";
  if (maxEdge > 1200) return "2K";
  return "1K";
}

export function buildNb3CutoutPrompt(subject?: string): string {
  const s = String(subject || "").trim();
  if (!s) {
    return "精准抠出画面中的主体，去除背景并保留清晰边缘与透明背景";
  }
  return `精准抠出画面中的“${s}”，保留清晰边缘与透明背景`;
}

export function validateNb3ToolSubmitPayload(raw: Record<string, unknown>): Nb3ToolSubmitInput {
  const toolRaw = String(raw.tool || "").trim().toLowerCase();
  if (toolRaw !== "mask_repaint" && toolRaw !== "upscale" && toolRaw !== "cutout") {
    throw Object.assign(new Error("无效工具类型（仅支持 mask_repaint / upscale / cutout）"), {
      status: 400,
    });
  }
  const tool = toolRaw as Nb3ToolKind;
  const imageUrl = String(raw.imageUrl || "").trim();
  if (!imageUrl) {
    throw Object.assign(new Error("imageUrl 必填"), { status: 400 });
  }
  const maskUrl = String(raw.maskUrl || "").trim();
  const prompt = String(raw.prompt || "").trim();
  const preserveOriginalSize = raw.preserveOriginalSize !== false;
  const resRaw = String(raw.resolution || "").trim().toUpperCase();

  if (tool === "mask_repaint") {
    if (!maskUrl) {
      throw Object.assign(new Error("蒙版重绘缺少 maskUrl"), { status: 400 });
    }
    if (!prompt) {
      throw Object.assign(new Error("蒙版重绘缺少提示词 prompt"), { status: 400 });
    }
  }

  let resolution: Nb3Resolution | undefined;
  if (tool === "upscale") {
    if (!resRaw) {
      resolution = "2K";
    } else if (resRaw === "2K" || resRaw === "4K" || resRaw === "8K") {
      resolution = resRaw;
    } else {
      throw Object.assign(new Error("Nano Banana 3 高清超分仅支持 2K / 4K / 8K 分辨率"), {
        status: 400,
      });
    }
  } else if (resRaw) {
    resolution = normalizeNb3Resolution(resRaw, "2K");
  }

  return {
    tool,
    imageUrl,
    maskUrl,
    prompt,
    resolution,
    preserveOriginalSize,
  };
}

async function downloadRemoteBuffer(url: string): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  if (!res.ok) throw new Error(`下载上游生成结果失败 (${res.status})`);
  const arr = await readMediaBytes(res);
  if (!arr.byteLength) throw new Error("上游生成结果为空");
  return arr;
}

async function runNb3ToolAsync(
  task: Nb3ToolTask,
  input: Nb3ToolSubmitInput,
  deps: RunningHubNb3ToolRouteDeps
): Promise<void> {
  try {
    let origBuf: Buffer | null = null;
    let origW = 0;
    let origH = 0;
    try {
      const orig = await readMediaBufferForInput(input.imageUrl, deps.projectRoot);
      if (orig?.buf) {
        origBuf = orig.buf;
        const meta = await sharp(origBuf).metadata();
        origW = Number(meta.width || 0);
        origH = Number(meta.height || 0);
      }
    } catch {
      /* ignore metadata probe failures */
    }

    const effectiveResolution =
      input.tool === "upscale"
        ? (input.resolution || "2K")
        : (input.resolution || selectAutoNb3Resolution(origW, origH));

    let finalPersistInput = "";
    let outW = origW;
    let outH = origH;

    if (input.tool === "mask_repaint") {
      const nb3Res = await runStoryboardRunningHubNb3Job({
        nb3Mode: "generate",
        image_inputs: [input.imageUrl],
        mask_input: input.maskUrl,
        prompt: input.prompt,
        image_size: effectiveResolution,
        thinkingLevel: "high",
        flattenAlpha: true,
        projectRoot: deps.projectRoot,
      });
      const resultUrl = nb3Res.imageUrls?.[0];
      if (!resultUrl) throw new Error("Nano Banana 3 蒙版重绘未返回图片");

      const maskMedia = await readMediaBufferForInput(input.maskUrl, deps.projectRoot).catch(() => null);
      if (origBuf && maskMedia?.buf && origW > 0 && origH > 0) {
        const resBuf = await downloadRemoteBuffer(resultUrl);
        const resizedRgb = await sharp(resBuf)
          .resize(origW, origH, { fit: "fill", kernel: "lanczos3" })
          .removeAlpha()
          .raw()
          .toBuffer();
        const alphaMask = await sharp(maskMedia.buf)
          .resize(origW, origH, { fit: "fill", kernel: "lanczos3" })
          .toColourspace("b-w")
          .extractChannel(0)
          .blur(1.5)
          .raw()
          .toBuffer();
        const maskedPatch = await sharp(resizedRgb, {
          raw: { width: origW, height: origH, channels: 3 },
        })
          .joinChannel(alphaMask, {
            raw: { width: origW, height: origH, channels: 1 },
          })
          .png()
          .toBuffer();
        const composited = await sharp(origBuf)
          .ensureAlpha()
          .composite([{ input: maskedPatch, blend: "over" }])
          .png()
          .toBuffer();
        finalPersistInput = `data:image/png;base64,${composited.toString("base64")}`;
      } else {
        finalPersistInput = resultUrl;
      }
    } else if (input.tool === "cutout") {
      const nb3Res = await runStoryboardRunningHubNb3Job({
        nb3Mode: "transparent",
        image_inputs: [input.imageUrl],
        prompt: buildNb3CutoutPrompt(input.prompt),
        image_size: effectiveResolution,
        projectRoot: deps.projectRoot,
      });
      const resultUrl = nb3Res.imageUrls?.[0];
      if (!resultUrl) throw new Error("Nano Banana 3 抠图未返回图片");

      if (input.preserveOriginalSize && origW > 0 && origH > 0) {
        const resBuf = await downloadRemoteBuffer(resultUrl);
        const aligned = await sharp(resBuf)
          .resize(origW, origH, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
        finalPersistInput = `data:image/png;base64,${aligned.toString("base64")}`;
      } else {
        finalPersistInput = resultUrl;
      }
    } else {
      const nb3Res = await runStoryboardRunningHubNb3Job({
        nb3Mode: "upsample",
        image_inputs: [input.imageUrl],
        image_size: effectiveResolution,
        projectRoot: deps.projectRoot,
      });
      const resultUrl = nb3Res.imageUrls?.[0];
      if (!resultUrl) throw new Error("Nano Banana 3 高清超分未返回图片");
      finalPersistInput = resultUrl;
    }

    const persistedUrl = await deps.persistImage(finalPersistInput, task.userId || undefined);
    try {
      const saved = await readMediaBufferForInput(persistedUrl, deps.projectRoot);
      if (saved?.buf) {
        const meta = await sharp(saved.buf).metadata();
        if (meta.width && meta.height) {
          outW = meta.width;
          outH = meta.height;
        }
      }
    } catch {
      /* keep probed orig dimensions */
    }

    task.status = "SUCCESS";
    task.url = persistedUrl;
    if (outW > 0) task.width = outW;
    if (outH > 0) task.height = outH;
    task.updatedAt = Date.now();
    console.log(`[nb3-tool:${input.tool}] success`, {
      taskId: task.taskId,
      url: persistedUrl,
      width: outW,
      height: outH,
    });
  } catch (err) {
    task.status = "FAILED";
    task.error = err instanceof Error ? err.message : String(err);
    task.updatedAt = Date.now();
    console.warn(`[nb3-tool:${input.tool}] failed`, {
      taskId: task.taskId,
      error: task.error,
    });
  }
}

export function registerRunningHubNb3ToolRoutes(
  app: Express,
  deps: RunningHubNb3ToolRouteDeps
): void {
  const gate = deps.requireGate;

  app.post("/api/runninghub/v2/nb3-tool/submit", ...(gate ? [gate] : []), async (req: Request, res: Response) => {
    try {
      const input = validateNb3ToolSubmitPayload((req.body || {}) as Record<string, unknown>);
      const env = getStoryboardImageEnv();
      if (!env.apiKey) {
        return res.status(500).json({ error: "未配置 STORYBOARD_IMAGE_API_KEY / RUNNINGHUB_API_KEY" });
      }
      if (input.tool === "upscale" && input.resolution === "8K") {
        try {
          await assertNb3Upsample8kMinEdge([input.imageUrl], deps.projectRoot);
        } catch (err) {
          return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
        }
      }
      const slot = admitMedia(req.authUser?.id, res);
      if (!slot) return;
      const taskId = `nb3_tool_${uuidv4().replace(/-/g, "")}`;
      const now = Date.now();
      const task: Nb3ToolTask = {
        taskId,
        userId: slot.userId,
        tool: input.tool,
        status: "RUNNING",
        createdAt: now,
        updatedAt: now,
      };
      tasks.start(taskId, task, slot);
      void runNb3ToolAsync(task, input, deps).finally(() => tasks.finish(taskId, deps.db, task.status === "FAILED"));
      return res.json({ success: true, taskId, status: "RUNNING" });
    } catch (err) {
      const status = Number((err as { status?: unknown }).status) || 400;
      return res.status(status).json({ error: err instanceof Error ? err.message : "提交失败" });
    }
  });

  app.get("/api/runninghub/v2/nb3-tool/status", ...(gate ? [gate] : []), (req: Request, res: Response) => {
    const taskId = String(req.query.taskId || "").trim();
    if (!taskId) {
      return res.status(400).json({ error: "缺少 taskId" });
    }
    const task = tasks.owned(deps.db, taskId, req.authUser?.id);
    if (!task) {
      return res.status(404).json({ error: "任务不存在或已过期", status: "FAILED" });
    }
    return res.json({
      success: true,
      status: task.status,
      ...(task.url ? { url: task.url } : {}),
      ...(task.width ? { width: task.width } : {}),
      ...(task.height ? { height: task.height } : {}),
      ...(task.error ? { error: task.error } : {}),
    });
  });
}
