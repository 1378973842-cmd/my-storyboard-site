/**
 * RunningHub Seedream 5.5 Image-to-Image（单层改图）
 *
 * 文档：https://www.runninghub.ai 开放平台 · Seedream 5.5 image-to-image
 * 关键约束（逐项对齐文档，避免上游 4xx）：
 * - imageUrls：字符串数组（1-10），字段名是 imageUrls，不是 images；
 * - resolution：仅 "1K" | "1.5K" | "2K"，传了就不要带 width/height；
 * - outputFormat 固定 png；watermark 固定字符串 "false"；optimizePromptMode 固定 "standard"；
 * - background：前景透明层传 "transparent"（原生透明通道），底图传 "opaque"；
 * - safetyIdentifier：空/未配置时从请求体中完全省略（不能传 null）。
 */
import {
  getLayerDecomposeEnv,
  resolveLayerInputImageUrl,
  type LayerDecomposeEnv,
} from "./runningHubLayerDecompose.js";

export const LAYER_EDIT_PATH = "/openapi/v2/seedream-v5.5/image-to-image";
export const LAYER_EDIT_QUERY_PATH = "/openapi/v2/query";
export const LAYER_EDIT_RESOLUTIONS = ["1K", "1.5K", "2K"] as const;
export const LAYER_EDIT_DEFAULT_RESOLUTION = "1.5K";
export const LAYER_EDIT_PROMPT_MIN = 5;
/** 2–4 字短指令自动补全前缀（中文常用短句，补足上游 5 字符下限） */
export const LAYER_EDIT_SHORT_CONTEXT = "保持主体结构与透明底不变，按要求调整：";

/** 画布节点 resolution（1k/2k/4k…）→ Seedream 的 1K/1.5K/2K */
export function mapCanvasResolutionToSeedream(raw: unknown): LayerEditResolution {
  const value = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (value === "1k" || value === "1024") return "1K";
  if (value === "2k" || value === "2048") return "2K";
  if (value === "1.5k" || value === "1536") return "1.5K";
  if (value === "4k") return "2K";
  return LAYER_EDIT_DEFAULT_RESOLUTION;
}

/** 提交后轮询到终态（通用生图任务内部使用），SUCCESS 返回结果图 URL */
export async function waitForSeedreamTask(
  env: LayerDecomposeEnv,
  taskId: string,
  timeoutMs = 5 * 60 * 1000,
  pollMs = 2500
): Promise<{ status: string; resultUrl: string; error?: string }> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const result = await queryLayerEditTask(env, taskId);
    if (isLayerEditFailed(result.status)) {
      return { status: "FAILED", resultUrl: "", error: result.error || "Seedream 任务失败" };
    }
    if (isLayerEditSuccess(result.status)) {
      if (!result.resultUrl) {
        return { status: "FAILED", resultUrl: "", error: "上游返回 SUCCESS 但没有结果图" };
      }
      return { status: "SUCCESS", resultUrl: result.resultUrl };
    }
  }
  return { status: "FAILED", resultUrl: "", error: "Seedream 任务超时（5 分钟）" };
}
export const LAYER_EDIT_PROMPT_MAX = 5000;
export const LAYER_EDIT_MAX_IMAGES = 10;

export type LayerEditResolution = (typeof LAYER_EDIT_RESOLUTIONS)[number];
export type LayerEditBackground = "transparent" | "opaque";

export type LayerEditInput = {
  prompt: string;
  imageUrls: string[];
  resolution?: string;
  background: LayerEditBackground;
  safetyIdentifier?: string;
};

export type LayerEditPayloadErrorCode = "prompt" | "imageUrls" | "resolution" | "background";

export class LayerEditPayloadError extends Error {
  readonly code: LayerEditPayloadErrorCode;
  constructor(code: LayerEditPayloadErrorCode, message: string) {
    super(message);
    this.name = "LayerEditPayloadError";
    this.code = code;
  }
}

function normalizeResolution(raw: unknown): LayerEditResolution {
  const value = String(raw ?? "").trim();
  return (LAYER_EDIT_RESOLUTIONS as readonly string[]).includes(value)
    ? (value as LayerEditResolution)
    : LAYER_EDIT_DEFAULT_RESOLUTION;
}

/**
 * 构造 /seedream-v5.5/image-to-image 请求体（纯函数，便于离线断言）。
 * 注意：`width / height` 一律不出现 —— 传 resolution 时它们互斥。
 */
export function buildLayerEditBody(input: LayerEditInput): Record<string, unknown> {
  const rawPrompt = String(input?.prompt ?? "").trim();
  // 仅空/1 字拦截；2–4 字自动补上下文（上游要求 ≥5）
  if (rawPrompt.length < 2) {
    throw new LayerEditPayloadError(
      "prompt",
      `提示词至少 2 个字符（当前 ${rawPrompt.length}）`
    );
  }
  const prompt =
    rawPrompt.length < LAYER_EDIT_PROMPT_MIN
      ? `${LAYER_EDIT_SHORT_CONTEXT}${rawPrompt}`
      : rawPrompt;
  if (prompt.length > LAYER_EDIT_PROMPT_MAX) {
    throw new LayerEditPayloadError(
      "prompt",
      `提示词最多 ${LAYER_EDIT_PROMPT_MAX} 个字符（当前 ${prompt.length}）`
    );
  }
  const imageUrls = [...(input?.imageUrls || [])]
    .map((url) => String(url || "").trim())
    .filter(Boolean);
  if (!imageUrls.length) {
    throw new LayerEditPayloadError("imageUrls", "至少需要 1 张参考图");
  }
  if (imageUrls.length > LAYER_EDIT_MAX_IMAGES) {
    throw new LayerEditPayloadError(
      "imageUrls",
      `参考图最多 ${LAYER_EDIT_MAX_IMAGES} 张（当前 ${imageUrls.length}）`
    );
  }
  const background: LayerEditBackground =
    input?.background === "transparent" ? "transparent" : "opaque";
  if (input?.background !== "transparent" && input?.background !== "opaque") {
    throw new LayerEditPayloadError("background", "background 必须是 transparent 或 opaque");
  }
  const body: Record<string, unknown> = {
    prompt,
    imageUrls,
    resolution: normalizeResolution(input?.resolution),
    outputFormat: "png",
    background,
    watermark: "false",
    optimizePromptMode: "standard",
  };
  // 留空时完全省略该字段（不要传 null，部分网关会判非法）
  const safety = String(input?.safetyIdentifier ?? "").trim();
  if (safety) body.safetyIdentifier = safety;
  return body;
}

function rhUrl(env: LayerDecomposeEnv, path: string): string {
  const base = String(env.apiBase || "").replace(/\/+$/, "");
  return `${base}${path}`;
}

function rhHeaders(env: LayerDecomposeEnv): Record<string, string> {
  return {
    Authorization: `Bearer ${env.apiKey}`,
    "Content-Type": "application/json",
  };
}

async function fetchJson(
  url: string,
  init: RequestInit,
  label: string
): Promise<{ res: Response; raw: Record<string, unknown> }> {
  const timeoutMs = Number(process.env.RUNNINGHUB_LAYER_HTTP_TIMEOUT_MS || 45000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Number.isFinite(timeoutMs) ? timeoutMs : 45000);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { res, raw };
  } catch (error) {
    if ((error as Error)?.name === "AbortError") throw new Error(`${label}超时`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function pickTaskId(raw: Record<string, unknown>): string {
  const data = raw?.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : null;
  for (const key of ["taskId", "task_id", "id"]) if (raw[key]) return String(raw[key]);
  if (data) for (const key of ["taskId", "task_id", "id"]) if (data[key]) return String(data[key]);
  return "";
}

function pickStatus(raw: Record<string, unknown>): string {
  const data = raw?.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : null;
  const values: unknown[] = [raw.status, raw.state, raw.taskStatus, raw.task_status];
  if (data) values.push(data.status, data.state, data.taskStatus, data.task_status);
  for (const value of values) if (value != null && String(value).trim()) return String(value).trim().toUpperCase();
  return "";
}

export function isLayerEditSuccess(status: string): boolean {
  return ["SUCCESS", "SUCCEEDED", "COMPLETED", "COMPLETE", "FINISHED", "DONE", "3"].includes(status);
}

export function isLayerEditFailed(status: string): boolean {
  return ["FAILED", "FAIL", "ERROR", "CANCELLED", "CANCELED", "-1"].includes(status);
}

/** 从 query 响应里取第一张结果图 URL */
export function pickLayerEditResultUrl(raw: Record<string, unknown>): string {
  const data = raw?.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : null;
  const list = Array.isArray(raw?.results)
    ? (raw.results as unknown[])
    : data && Array.isArray(data.results)
      ? (data.results as unknown[])
      : null;
  if (!list || !list.length) return "";
  const first = list[0] as unknown;
  if (typeof first === "string") return first.trim();
  if (first && typeof first === "object") {
    const obj = first as Record<string, unknown>;
    for (const key of ["url", "imageUrl", "image_url", "outputUrl"]) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return "";
}

export async function submitLayerEditTask(
  env: LayerDecomposeEnv,
  body: Record<string, unknown>
): Promise<{ taskId: string; status: string; raw: Record<string, unknown> }> {
  const { res, raw } = await fetchJson(
    rhUrl(env, LAYER_EDIT_PATH),
    { method: "POST", headers: rhHeaders(env), body: JSON.stringify(body) },
    "RunningHub 改图提交"
  );
  if (!res.ok) {
    const msg = typeof raw?.message === "string" ? raw.message : JSON.stringify(raw).slice(0, 800);
    throw new Error(`RunningHub 改图提交失败 (${res.status})：${msg}`);
  }
  const taskId = pickTaskId(raw);
  const status = pickStatus(raw);
  if (!taskId) throw new Error(`RunningHub 未返回 taskId：${JSON.stringify(raw).slice(0, 500)}`);
  return { taskId, status, raw };
}

export async function queryLayerEditTask(
  env: LayerDecomposeEnv,
  taskId: string
): Promise<{ status: string; resultUrl: string; raw: Record<string, unknown>; error?: string }> {
  const { res, raw } = await fetchJson(
    rhUrl(env, LAYER_EDIT_QUERY_PATH),
    { method: "POST", headers: rhHeaders(env), body: JSON.stringify({ taskId }) },
    "RunningHub 改图查询"
  );
  if (!res.ok) {
    const msg = typeof raw?.message === "string" ? raw.message : JSON.stringify(raw).slice(0, 500);
    throw new Error(`RunningHub 改图查询失败 (${res.status})：${msg}`);
  }
  const status = pickStatus(raw);
  const resultUrl = isLayerEditSuccess(status) ? pickLayerEditResultUrl(raw) : "";
  const error = isLayerEditFailed(status)
    ? String(raw.errorMessage ?? raw.failedReason ?? raw.message ?? "改图任务失败").slice(0, 500)
    : undefined;
  return { status, resultUrl, raw, error };
}

/** 把前端传回的站内/外链图片转成 RunningHub 可访问的公网 URL（已有公网直链则原样返回） */
export async function resolveLayerEditImageUrls(
  imageUrls: string[],
  projectRoot: string,
  env: LayerDecomposeEnv
): Promise<string[]> {
  const out: string[] = [];
  for (const url of imageUrls) {
    const resolved = await resolveLayerInputImageUrl(url, projectRoot, env);
    out.push(resolved.imageUrl);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 画布通用生图/改图模型：Seedream 5.5                                  */
/* ------------------------------------------------------------------ */

export type SeedreamBackground = "auto" | "transparent" | "opaque";

export type SeedreamGeneratorInput = {
  prompt: string;
  imageUrls: string[];
  resolution?: string;
  background?: SeedreamBackground | string;
  width?: number;
  height?: number;
  safetyIdentifier?: string;
};

export const SEEDREAM_MIN_SIDE = 240;
export const SEEDREAM_MAX_SIDE = 11520;
export const SEEDREAM_MIN_AREA = 921600;
export const SEEDREAM_MAX_AREA = 8294400;
export const SEEDREAM_MIN_RATIO = 1 / 16;
export const SEEDREAM_MAX_RATIO = 16;

/**
 * 通用生成器（`seedream-5.5`）请求载荷：
 * - background auto/transparent/opaque；transparent 强制 outputFormat png；
 * - 传 resolution 时绝不带 width/height；自定义宽高必须过像素/比例校验；
 * - imageUrls 1-10、prompt 5-5000，固定 watermark/optimizePromptMode。
 */
export function buildSeedreamGeneratorBody(
  input: SeedreamGeneratorInput
): Record<string, unknown> {
  const prompt = String(input?.prompt ?? "").trim();
  if (prompt.length < LAYER_EDIT_PROMPT_MIN) {
    throw new LayerEditPayloadError("prompt", `提示词至少 ${LAYER_EDIT_PROMPT_MIN} 个字符（当前 ${prompt.length}）`);
  }
  if (prompt.length > LAYER_EDIT_PROMPT_MAX) {
    throw new LayerEditPayloadError("prompt", `提示词最多 ${LAYER_EDIT_PROMPT_MAX} 个字符（当前 ${prompt.length}）`);
  }
  const imageUrls = [...(input?.imageUrls || [])]
    .map((url) => String(url || "").trim())
    .filter(Boolean);
  if (!imageUrls.length) {
    throw new LayerEditPayloadError("imageUrls", "Seedream 5.5 图生图模型需至少提供 1 张参考图");
  }
  if (imageUrls.length > LAYER_EDIT_MAX_IMAGES) {
    throw new LayerEditPayloadError("imageUrls", `参考图最多 ${LAYER_EDIT_MAX_IMAGES} 张（当前 ${imageUrls.length}）`);
  }
  const background: SeedreamBackground =
    input?.background === "transparent"
      ? "transparent"
      : input?.background === "opaque"
        ? "opaque"
        : "auto";
  const body: Record<string, unknown> = {
    prompt,
    imageUrls,
    // 透明底必须 png；其余也统一 png（与单层改图保持一致）
    outputFormat: "png",
    watermark: "false",
    optimizePromptMode: "standard",
  };
  if (background !== "auto") body.background = background;
  const width = Math.round(Number(input?.width || 0));
  const height = Math.round(Number(input?.height || 0));
  const customSize = width > 0 && height > 0;
  if (customSize) {
    if (
      width < SEEDREAM_MIN_SIDE ||
      width > SEEDREAM_MAX_SIDE ||
      height < SEEDREAM_MIN_SIDE ||
      height > SEEDREAM_MAX_SIDE
    ) {
      throw new LayerEditPayloadError(
        "resolution",
        `宽高必须在 ${SEEDREAM_MIN_SIDE}-${SEEDREAM_MAX_SIDE} 之间（当前 ${width}×${height}）`
      );
    }
    const area = width * height;
    if (area < SEEDREAM_MIN_AREA || area > SEEDREAM_MAX_AREA) {
      throw new LayerEditPayloadError(
        "resolution",
        `像素面积必须在 ${SEEDREAM_MIN_AREA}-${SEEDREAM_MAX_AREA} 之间（当前 ${area}）`
      );
    }
    const ratio = width / height;
    if (ratio < SEEDREAM_MIN_RATIO || ratio > SEEDREAM_MAX_RATIO) {
      throw new LayerEditPayloadError(
        "resolution",
        `宽高比必须在 1/16-16 之间（当前 ${ratio.toFixed(3)}）`
      );
    }
    body.width = width;
    body.height = height;
  } else {
    const value = String(input?.resolution ?? "").trim();
    body.resolution = (LAYER_EDIT_RESOLUTIONS as readonly string[]).includes(value)
      ? value
      : LAYER_EDIT_DEFAULT_RESOLUTION;
  }
  const safety = String(input?.safetyIdentifier ?? "").trim();
  if (safety) body.safetyIdentifier = safety;
  return body;
}

export { getLayerDecomposeEnv };
export type { LayerDecomposeEnv };
