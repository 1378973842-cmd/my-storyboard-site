/**
 * RunningHub Seedream 5.5 图层拆分（layer-decomposition）
 *
 * 文档：docs/runninghub-seedream55-layer.md
 * - 提交：POST {BASE_URL}/openapi/v2/seedream-v5.5/layer-decomposition
 * - 查询：POST {BASE_URL}/openapi/v2/query  { taskId }
 * - 入参兜底：POST {BASE_URL}/openapi/v2/media/upload/binary（multipart，字段 file）→ data.download_url
 *
 * 结果链接只有 24 小时有效，调用方必须把 results[].url 转存到站内/OSS 后再给前端。
 */
import { readUploadsBytes } from "./ossStore.js";
import { isPublicRunningHubImageUrl } from "./runningHubStoryboardImage.js";

export const LAYER_DECOMPOSE_PATH = "/openapi/v2/seedream-v5.5/layer-decomposition";
export const LAYER_DECOMPOSE_UPLOAD_PATH = "/openapi/v2/media/upload/binary";
export const LAYER_DECOMPOSE_QUERY_PATH = "/openapi/v2/query";
export const LAYER_DECOMPOSE_DEFAULT_BASE = "https://www.runninghub.ai";

/** maxImages 官方默认 30；本站默认 10，避免按上限预扣限流 */
export const LAYER_DECOMPOSE_DEFAULT_MAX_IMAGES = 10;
export const LAYER_DECOMPOSE_MIN_IMAGES = 2;
export const LAYER_DECOMPOSE_MAX_IMAGES = 100;
/** 后端轮询：2.5s 一次，最长 5 分钟 */
export const LAYER_DECOMPOSE_POLL_MS = 2500;
export const LAYER_DECOMPOSE_TIMEOUT_MS = 5 * 60 * 1000;

export const LAYER_RESOLUTIONS = ["auto", "1K", "1.5K", "2K"] as const;
export type LayerResolution = (typeof LAYER_RESOLUTIONS)[number];
export const LAYER_OUTPUT_FORMATS = ["png", "jpeg"] as const;
export type LayerOutputFormat = (typeof LAYER_OUTPUT_FORMATS)[number];

export type LayerDecomposeEnv = {
  apiBase: string;
  apiKey: string;
  submitPath: string;
  uploadPath: string;
  queryPath: string;
  pollMs: number;
  timeoutMs: number;
};

/** 绝对坐标的四元组格式：ltrb = [left, top, right, bottom]（官方默认）；xywh = [x, y, width, height] */
export type LayerBoxFormat = "ltrb" | "xywh";

/** 四元组：absolute 原样返回 + absoluteFormat 说明解释方式；normalized 固定 [left, top, right, bottom]（0-1000） */
export type LayerBoundingBox = {
  absolute?: [number, number, number, number];
  /** absolute 的解释方式，缺省按官方默认 ltrb */
  absoluteFormat?: LayerBoxFormat;
  normalized?: [number, number, number, number];
};

export type ParsedLayer = {
  id: string;
  zIndex: number;
  name: string;
  description: string;
  recognizedText: string;
  imageUrl: string;
  boundingBox?: LayerBoundingBox;
  isBase: boolean;
  /** 上游 size 字段（"1024x1024"）解析出的宽高；转存失败时给前端兜底 */
  width?: number;
  height?: number;
  /** 上游 background 字段：opaque（底图）/ transparent（透明图层） */
  background?: "opaque" | "transparent" | "";
};

export type LayerDecomposeQueryResult = {
  taskId: string;
  status: string;
  errorCode: string;
  errorMessage: string;
  failedReason: unknown;
  usage: Record<string, unknown> | null;
  results: unknown;
  raw: Record<string, unknown>;
};

function trimText(raw: unknown, max = 2000): string {
  return String(raw ?? "").trim().slice(0, max);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 单次上游 HTTP 的超时：避免 status 代理被一条挂住的连接拖死（前端会重试） */
function upstreamTimeoutMs(): number {
  const raw = Number(process.env.RUNNINGHUB_LAYER_HTTP_TIMEOUT_MS || 45000);
  return Number.isFinite(raw) && raw >= 5000 ? Math.floor(raw) : 45000;
}

async function fetchJson(
  url: string,
  init: RequestInit,
  label: string
): Promise<{ res: Response; raw: Record<string, unknown> }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), upstreamTimeoutMs());
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { res, raw };
  } catch (error) {
    if ((error as Error)?.name === "AbortError") {
      throw new Error(`${label}超时（${Math.round(upstreamTimeoutMs() / 1000)}s）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** RUNNINGHUB_API_KEY（企业共享 Key）+ 可选 RUNNINGHUB_BASE_URL */
export function getLayerDecomposeEnv(): LayerDecomposeEnv | null {
  let apiKey = (process.env.RUNNINGHUB_API_KEY ?? "").trim();
  if (!apiKey) apiKey = (process.env.STORYBOARD_IMAGE_API_KEY ?? "").trim();
  if (/^bearer\s+/i.test(apiKey)) apiKey = apiKey.replace(/^bearer\s+/i, "").trim();
  if (!apiKey) return null;
  const base =
    (process.env.RUNNINGHUB_BASE_URL ?? "").trim() ||
    (process.env.RUNNINGHUB_API_BASE ?? "").trim() ||
    LAYER_DECOMPOSE_DEFAULT_BASE;
  const pollRaw = Number(process.env.RUNNINGHUB_LAYER_POLL_MS || LAYER_DECOMPOSE_POLL_MS);
  const timeoutRaw = Number(process.env.RUNNINGHUB_LAYER_TIMEOUT_MS || LAYER_DECOMPOSE_TIMEOUT_MS);
  return {
    apiBase: base.replace(/\/+$/, ""),
    apiKey,
    submitPath:
      (process.env.RUNNINGHUB_LAYER_DECOMPOSE_PATH ?? "").trim() || LAYER_DECOMPOSE_PATH,
    uploadPath:
      (process.env.RUNNINGHUB_LAYER_UPLOAD_PATH ?? "").trim() || LAYER_DECOMPOSE_UPLOAD_PATH,
    queryPath: (process.env.RUNNINGHUB_LAYER_QUERY_PATH ?? "").trim() || LAYER_DECOMPOSE_QUERY_PATH,
    pollMs: Number.isFinite(pollRaw) && pollRaw >= 500 ? Math.floor(pollRaw) : LAYER_DECOMPOSE_POLL_MS,
    timeoutMs:
      Number.isFinite(timeoutRaw) && timeoutRaw >= 5000 ? Math.floor(timeoutRaw) : LAYER_DECOMPOSE_TIMEOUT_MS,
  };
}

function rhUrl(env: LayerDecomposeEnv, subPath: string): string {
  const p = subPath.startsWith("/") ? subPath : `/${subPath}`;
  return `${env.apiBase}${p}`;
}

function rhHeaders(env: LayerDecomposeEnv, json = true): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.apiKey}`,
    Accept: "application/json",
  };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

export function normalizeLayerResolution(raw: unknown): LayerResolution {
  const text = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (text === "1K") return "1K";
  if (text === "1.5K" || text === "15K" || text === "1_5K") return "1.5K";
  if (text === "2K") return "2K";
  return "auto";
}

export function normalizeLayerOutputFormat(raw: unknown): LayerOutputFormat {
  const text = String(raw ?? "")
    .trim()
    .toLowerCase();
  return text === "jpeg" || text === "jpg" ? "jpeg" : "png";
}

export function clampLayerMaxImages(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return LAYER_DECOMPOSE_DEFAULT_MAX_IMAGES;
  return Math.max(LAYER_DECOMPOSE_MIN_IMAGES, Math.min(LAYER_DECOMPOSE_MAX_IMAGES, n));
}

/** 布尔转上游要求的字符串枚举（watermark / textRecognition 必须是字符串） */
function boolFlag(raw: unknown, fallback = false): "true" | "false" {
  if (raw === undefined || raw === null || raw === "") return fallback ? "true" : "false";
  const text = String(raw).trim().toLowerCase();
  if (text === "true" || text === "1" || text === "yes" || text === "on") return "true";
  return "false";
}

export type LayerDecomposeInput = {
  imageUrl: string;
  prompt?: unknown;
  resolution?: unknown;
  maxImages?: unknown;
  textRecognition?: unknown;
  outputFormat?: unknown;
  safetyIdentifier?: unknown;
};

/**
 * 严格按文档构造请求体：
 * - imageUrl 单张字符串（不是 imageUrls 数组）
 * - prompt 为空则省略（让模型自动识别主要元素）
 * - 不传 width/height（只支持档位）
 * - watermark / optimizePromptMode / textRecognition 均为字符串
 * - safetyIdentifier 为空省略
 */
export function buildLayerDecomposeBody(
  input: LayerDecomposeInput,
  imageUrl: string
): Record<string, unknown> {
  // 文档：prompt 0–2000 字符；允许 1–4 字短中文词直接透传，不做补凑
  const rawPrompt = String(input.prompt ?? "").trim();
  if (rawPrompt.length > 2000) {
    throw new Error(`prompt 最多 2000 字符（当前 ${rawPrompt.length}）`);
  }
  const prompt = rawPrompt;
  const body: Record<string, unknown> = {
    imageUrl,
    resolution: normalizeLayerResolution(input.resolution),
    outputFormat: normalizeLayerOutputFormat(input.outputFormat),
    watermark: "false",
    optimizePromptMode: "standard",
    maxImages: clampLayerMaxImages(input.maxImages),
    textRecognition: boolFlag(input.textRecognition, false),
  };
  if (prompt) body.prompt = prompt;
  const safety = trimText(input.safetyIdentifier, 64);
  if (safety) body.safetyIdentifier = safety;
  return body;
}

async function readImageBytes(
  input: string,
  projectRoot: string
): Promise<{ buffer: Buffer; mime: string; filename: string }> {
  const text = String(input || "").trim();
  const dataMatch = /^data:(image\/[^;]+);base64,(.+)$/is.exec(text);
  if (dataMatch) {
    const mime = dataMatch[1];
    return {
      buffer: Buffer.from(dataMatch[2].replace(/\s/g, ""), "base64"),
      mime,
      filename: `layer_input.${mime.includes("png") ? "png" : "jpg"}`,
    };
  }
  if (text.startsWith("/uploads/") || text.includes("/uploads/")) {
    let pathname = text;
    try {
      if (/^https?:/i.test(text)) pathname = new URL(text).pathname;
    } catch {
      /* ignore */
    }
    const got = await readUploadsBytes(projectRoot, pathname);
    if (!got) throw new Error(`待拆分图片不存在：${pathname}`);
    return got;
  }
  if (/^https?:/i.test(text)) {
    const resp = await fetch(text);
    if (!resp.ok) throw new Error(`拉取待拆分图片失败 (${resp.status})`);
    const mime = (resp.headers.get("content-type") || "image/png").split(";")[0];
    return {
      buffer: Buffer.from(await resp.arrayBuffer()),
      mime,
      filename: `layer_input.${mime.includes("png") ? "png" : "jpg"}`,
    };
  }
  if (/^[a-z0-9+/=\r\n]+$/i.test(text) && text.length > 200) {
    return {
      buffer: Buffer.from(text.replace(/\s/g, ""), "base64"),
      mime: "image/png",
      filename: "layer_input.png",
    };
  }
  throw new Error("不支持的图片输入（需要公网 URL、/uploads/ 路径、data URL 或 base64）");
}

/** 本地二进制/内网/base64 → 先传 RunningHub 拿 1 天有效的 download_url */
export async function uploadLayerImageToRunningHub(
  env: LayerDecomposeEnv,
  input: string,
  projectRoot: string
): Promise<string> {
  const read = await readImageBytes(input, projectRoot);
  if (!read.buffer.length) throw new Error("待拆分图片为空");
  if (read.buffer.length > 30 * 1024 * 1024) throw new Error("待拆分图片超过 30MB 上限");
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(read.buffer)], { type: read.mime || "image/png" }),
    read.filename || "layer_input.png"
  );
  const { res, raw } = await fetchJson(
    rhUrl(env, env.uploadPath),
    {
      method: "POST",
      headers: rhHeaders(env, false),
      body: form as unknown as BodyInit,
    },
    "RunningHub 上传"
  );
  if (!res.ok) {
    const msg =
      typeof raw?.message === "string" ? raw.message : JSON.stringify(raw).slice(0, 800);
    throw new Error(`RunningHub 上传失败 (${res.status})：${msg}`);
  }
  const data = (raw?.data && typeof raw.data === "object" ? raw.data : {}) as Record<string, unknown>;
  const downloadUrl =
    String(data.download_url || data.downloadUrl || "").trim() ||
    String((raw as Record<string, unknown>).download_url || "").trim();
  if (!downloadUrl) {
    throw new Error(`RunningHub 上传未返回 download_url：${JSON.stringify(raw).slice(0, 500)}`);
  }
  return downloadUrl;
}

/** 公网 HTTPS 直传；本地 / 内网 / base64 走上传兜底 */
export async function resolveLayerInputImageUrl(
  input: string,
  projectRoot: string,
  env: LayerDecomposeEnv
): Promise<{ imageUrl: string; uploaded: boolean }> {
  const text = String(input || "").trim();
  if (!text) throw new Error("缺少 imageUrl");
  if (/^https?:\/\//i.test(text) && isPublicRunningHubImageUrl(text)) {
    return { imageUrl: text, uploaded: false };
  }
  const uploadedUrl = await uploadLayerImageToRunningHub(env, text, projectRoot);
  return { imageUrl: uploadedUrl, uploaded: true };
}

function pickStatus(raw: Record<string, unknown>): string {
  const data = raw?.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : null;
  const values = [raw.status, raw.state, raw.taskStatus, raw.task_status];
  if (data) values.push(data.status, data.state, data.taskStatus, data.task_status);
  for (const value of values) {
    if (value != null && String(value).trim()) return String(value).trim().toUpperCase();
  }
  return "";
}

function pickTaskId(raw: Record<string, unknown>): string {
  const data = raw?.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : null;
  for (const key of ["taskId", "task_id", "id"]) {
    if (raw[key]) return String(raw[key]);
  }
  if (data) {
    for (const key of ["taskId", "task_id", "id"]) {
      if (data[key]) return String(data[key]);
    }
  }
  return "";
}

function isSuccessStatus(status: string): boolean {
  return ["SUCCESS", "SUCCEEDED", "COMPLETED", "COMPLETE", "FINISHED", "DONE", "3"].includes(status);
}

function isFailedStatus(status: string): boolean {
  return ["FAILED", "FAIL", "ERROR", "CANCELED", "CANCELLED", "4"].includes(status);
}

export type LayerDecomposeTaskError = Error & {
  errorCode?: string;
  errorMessage?: string;
  failedReason?: unknown;
};

function taskFailure(raw: Record<string, unknown>, status: string): LayerDecomposeTaskError {
  const errorCode = trimText(raw.errorCode ?? raw.error_code, 200);
  const errorMessage = trimText(raw.errorMessage ?? raw.error_message ?? raw.message, 1000);
  const failedReason = raw.failedReason ?? raw.failed_reason ?? null;
  const detail = failedReason ? ` | failedReason=${JSON.stringify(failedReason).slice(0, 600)}` : "";
  const err = new Error(
    `${errorCode ? `[${errorCode}] ` : ""}${errorMessage || `任务失败（${status || "FAILED"}）`}${detail}`
  ) as LayerDecomposeTaskError;
  err.errorCode = errorCode;
  err.errorMessage = errorMessage;
  err.failedReason = failedReason;
  return err;
}

/** 提交拆层任务，返回 taskId */
export async function submitLayerDecomposeTask(
  env: LayerDecomposeEnv,
  body: Record<string, unknown>
): Promise<{ taskId: string; status: string; raw: Record<string, unknown> }> {
  const { res, raw } = await fetchJson(
    rhUrl(env, env.submitPath),
    {
      method: "POST",
      headers: rhHeaders(env, true),
      body: JSON.stringify(body),
    },
    "RunningHub 提交"
  );
  if (!res.ok) {
    const msg = typeof raw?.message === "string" ? raw.message : JSON.stringify(raw).slice(0, 800);
    throw new Error(`RunningHub 提交失败 (${res.status})：${msg}`);
  }
  const taskId = pickTaskId(raw);
  const status = pickStatus(raw);
  if (!taskId) {
    throw new Error(`RunningHub 未返回 taskId：${JSON.stringify(raw).slice(0, 500)}`);
  }
  if (isFailedStatus(status)) throw taskFailure(raw, status);
  return { taskId, status, raw };
}

/** 单次查询 */
export async function queryLayerDecomposeTask(
  env: LayerDecomposeEnv,
  taskId: string
): Promise<LayerDecomposeQueryResult> {
  const { res, raw } = await fetchJson(
    rhUrl(env, env.queryPath),
    {
      method: "POST",
      headers: rhHeaders(env, true),
      body: JSON.stringify({ taskId }),
    },
    "RunningHub 查询"
  );
  if (!res.ok) {
    const msg = typeof raw?.message === "string" ? raw.message : JSON.stringify(raw).slice(0, 500);
    throw new Error(`RunningHub 查询失败 (${res.status})：${msg}`);
  }
  return {
    taskId: pickTaskId(raw) || taskId,
    status: pickStatus(raw),
    errorCode: trimText(raw.errorCode ?? raw.error_code, 200),
    errorMessage: trimText(raw.errorMessage ?? raw.error_message, 1000),
    failedReason: raw.failedReason ?? raw.failed_reason ?? null,
    usage: raw.usage && typeof raw.usage === "object" ? (raw.usage as Record<string, unknown>) : null,
    results: raw.results ?? null,
    raw,
  };
}

/**
 * 后端轮询到终态：QUEUED / RUNNING 继续等；SUCCESS 返回；FAILED 抛错。
 * SUCCESS 时完整打印一次 query 原始 JSON（便于实测核对字段）。
 */
export async function pollLayerDecomposeTask(
  env: LayerDecomposeEnv,
  taskId: string,
  hooks?: { onStatus?: (status: string) => void }
): Promise<LayerDecomposeQueryResult> {
  const deadline = Date.now() + env.timeoutMs;
  let lastStatus = "";
  let lastResult: LayerDecomposeQueryResult | null = null;
  while (Date.now() < deadline) {
    await sleep(env.pollMs);
    const result = await queryLayerDecomposeTask(env, taskId);
    lastResult = result;
    if (result.status && result.status !== lastStatus) {
      lastStatus = result.status;
      hooks?.onStatus?.(result.status);
      console.log(`[ai/layer-decompose] taskId=${taskId} status=${result.status}`);
    }
    if (isSuccessStatus(result.status)) {
      // 需求：SUCCESS 时在服务端日志完整打印一次 query 原始 JSON
      try {
        console.log(`[ai/layer-decompose] query raw ${JSON.stringify(result.raw)}`);
      } catch {
        console.log("[ai/layer-decompose] query raw <unserializable>");
      }
      return result;
    }
    if (isFailedStatus(result.status)) throw taskFailure(result.raw, result.status);
  }
  const tail = lastResult ? JSON.stringify(lastResult.raw).slice(0, 600) : "";
  throw new Error(`RunningHub 任务超时（${Math.round(env.timeoutMs / 1000)}s）：${tail}`);
}

/* ------------------------------------------------------------------ */
/* 图层结果解析适配器                                                   */
/* ------------------------------------------------------------------ */
/* 图层结果解析适配器                                                   */
/*                                                                    */
/* 实测 SUCCESS 应答（2026-11-11，Seedream 5.5）只长这样：              */
/*   results[i] = {                                                   */
/*     url, outputType:"png", text:null,                              */
/*     size:"1130x928",                 // 图层自身像素                */
/*     background:"opaque"|"transparent",                            */
/*     zindex:0..N,                     // 小写、无下划线              */
/*     name, description,               // 底图没有这两个字段          */
/*     boundingBox:{ absolute:[l,t,r,b], normalized:[l,t,r,b] }        */
/*   }                                                                */
/* 所以主路径按上面这套解析；容错只保留真正必要的三种：                 */
/*   1) zIndex 拼写变体 z_index / zIndex                               */
/*   2) boundingBox 只给裸数组 / 显式 xywh 或 format 声明              */
/*   3) outputType 为 json/txt 的元数据文件（文档允许，默认不会出现）   */
/* ------------------------------------------------------------------ */

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|avif)(\b|$|\?)/i;

function asNumberArray(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const nums = raw.slice(0, 4).map((item) => Number(item));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums;
}

/** 0-1 归一化（上游实测给 0-1000；个别实现给 0-1） */
function normalizeTo1000(values: number[]): [number, number, number, number] {
  const max = Math.max(...values.map((n) => Math.abs(n)));
  const scale = max <= 1.0001 ? 1000 : 1;
  const scaled = values.map((n) => Math.round(n * scale * 1000) / 1000);
  return [scaled[0], scaled[1], scaled[2], scaled[3]];
}

function asQuad(raw: number[]): [number, number, number, number] {
  return [raw[0], raw[1], raw[2], raw[3]];
}

/** 显式声明：format:"ltrb"|"xywh"（认不出返回空） */
function readFormatHint(obj: Record<string, unknown>): LayerBoxFormat | "" {
  const raw = String(obj.format ?? obj.absoluteFormat ?? "").trim().toLowerCase();
  if (raw === "xywh" || raw === "x_y_w_h") return "xywh";
  if (raw === "ltrb" || raw === "xyxy" || raw === "l_t_r_b") return "ltrb";
  return "";
}

/** 四元组是否像 ltrb（right>left && bottom>top） */
function looksLikeLtrb(values: number[]): boolean {
  return values[2] > values[0] && values[3] > values[1];
}

/**
 * 裸四元组：全部 ≤1000 且符合 ltrb 形状 → 0-1000 归一化；
 * 否则按绝对像素，形状像 ltrb 用官方默认 ltrb，否则按 xywh。
 */
function boxFromNumbers(values: number[], formatHint: LayerBoxFormat | ""): LayerBoundingBox {
  const max = Math.max(...values.map((n) => Math.abs(n)));
  if (formatHint !== "xywh" && max <= 1000.0001 && looksLikeLtrb(values)) {
    return { normalized: normalizeTo1000(values) };
  }
  const format: LayerBoxFormat =
    formatHint || (looksLikeLtrb(values) || !(values[2] > 0 && values[3] > 0) ? "ltrb" : "xywh");
  return { absolute: asQuad(values), absoluteFormat: format };
}

/**
 * 命中路径（实测）：`{ absolute:[l,t,r,b], normalized:[l,t,r,b] }`
 * 容错路径：裸数组 / 显式 `xywh`·`ltrb` 字段 / `format` 声明。
 */
function readBox(raw: unknown): LayerBoundingBox | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const nums = asNumberArray(raw);
    return nums ? boxFromNumbers(nums, "") : undefined;
  }
  if (typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const formatHint = readFormatHint(obj);
  const out: LayerBoundingBox = {};

  // 显式格式字段：最不可能误判，优先
  const explicitLtrb = asNumberArray(obj.ltrb);
  const explicitXywh = asNumberArray(obj.xywh);
  if (explicitLtrb) {
    out.absolute = asQuad(explicitLtrb);
    out.absoluteFormat = "ltrb";
  } else if (explicitXywh) {
    out.absolute = asQuad(explicitXywh);
    out.absoluteFormat = "xywh";
  }

  // 实测字段：absolute 是 [left, top, right, bottom]；normalized 同为 ltrb（0-1000）
  const absolute = asNumberArray(obj.absolute);
  const normalized = asNumberArray(obj.normalized);
  if (!out.absolute && absolute) {
    out.absolute = asQuad(absolute);
    out.absoluteFormat = formatHint === "xywh" ? "xywh" : "ltrb";
  }
  if (normalized) out.normalized = normalizeTo1000(normalized);
  if (out.absolute || out.normalized) return out;

  // 兜底：整个对象就是四元组 / 内层包裹
  const flat = asNumberArray(obj.bounding_box ?? obj.bbox ?? obj.box);
  return flat ? boxFromNumbers(flat, formatHint) : undefined;
}

type LayerMeta = {
  name: string;
  description: string;
  recognizedText: string;
  zIndex: number | null;
  box?: LayerBoundingBox;
};

/** 上游 size 字段："1024x1024"（也兼容 { width, height }） */
function readSize(raw: unknown): { width: number; height: number } | null {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const w = Number(obj.width ?? obj.w);
    const h = Number(obj.height ?? obj.h);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: Math.round(w), height: Math.round(h) };
    }
    return null;
  }
  const match = /^(\d+)\s*[x×X*]\s*(\d+)$/.exec(String(raw ?? "").trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0 && height > 0)) return null;
  return { width, height };
}

/** 上游 background 字段：opaque = 底图，transparent = 前景透明层 */
function readBackground(raw: unknown): "opaque" | "transparent" | "" {
  const text = String(raw ?? "").trim().toLowerCase();
  if (text === "opaque" || text === "transparent") return text;
  return "";
}

function metaFromObject(raw: Record<string, unknown>): LayerMeta {
  // textRecognition 打开后上游可能把 OCR 文本放在 text / recognized_text / recognizedText / ocr_text / ocrText
  const recognized = String(
    raw.text ?? raw.recognized_text ?? raw.recognizedText ?? raw.ocr_text ?? raw.ocrText ?? ""
  ).trim();
  const z = Number(raw.zindex ?? raw.z_index ?? raw.zIndex);
  return {
    name: String(raw.name ?? "").trim(),
    description: String(raw.description ?? "").trim(),
    recognizedText: recognized,
    zIndex: Number.isFinite(z) ? z : null,
    // 实测字段是 boundingBox（驼峰）；元数据文件里可能写 bounding_box
    box: readBox(raw.boundingBox ?? raw.bounding_box),
  };
}

function collectJsonDocs(raw: unknown, depth = 0): Record<string, unknown>[] {
  if (!raw || depth > 3) return [];
  if (Array.isArray(raw)) {
    return raw.flatMap((item) => collectJsonDocs(item, depth + 1));
  }
  if (typeof raw === "object") {
    const out: Record<string, unknown>[] = [raw as Record<string, unknown>];
    const obj = raw as Record<string, unknown>;
    for (const key of ["layers", "layer", "items"]) {
      if (obj[key]) out.push(...collectJsonDocs(obj[key], depth + 1));
    }
    return out;
  }
  return [];
}

/** 元数据里按 z_index / index 建立索引，供按数组顺序回填 */
function indexMetas(docs: Record<string, unknown>[]): Map<number, LayerMeta> {
  const map = new Map<number, LayerMeta>();
  let fallback = 0;
  for (const doc of docs) {
    const meta = metaFromObject(doc);
    // 容器对象（只有 layers/items 字段、本身没有任何图层信息）不占位，
    // 否则会把真正的第 0 层挤到 1，导致名称/bbox 错位。
    const empty = !meta.name && !meta.description && !meta.recognizedText && meta.zIndex == null && !meta.box;
    if (empty) continue;
    const key = meta.zIndex != null ? meta.zIndex : fallback;
    if (!map.has(key)) map.set(key, meta);
    fallback += 1;
  }
  return map;
}

function parseMaybeJsonText(text: string): unknown {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  if (!/^[[{]/.test(trimmed)) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function looksLikeJsonDoc(item: Record<string, unknown>): boolean {
  const outputType = String(item.outputType ?? item.output_type ?? "").trim().toLowerCase();
  if (outputType === "json" || outputType === "txt" || outputType === "text") return true;
  const url = String(item.url ?? "").trim().toLowerCase();
  if (url.endsWith(".json") || url.endsWith(".txt")) return true;
  if (item.text && parseMaybeJsonText(String(item.text))) return true;
  return false;
}

function isImageResult(item: Record<string, unknown>): boolean {
  const url = String(item.url ?? item.download_url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return false;
  const outputType = String(item.outputType ?? item.output_type ?? "").trim().toLowerCase();
  if (outputType && !["png", "jpg", "jpeg", "webp", "bmp", "avif", "image"].includes(outputType)) {
    return false;
  }
  if (outputType) return true;
  return IMAGE_EXT.test(url);
}

function layerNameFor(index: number, metaName: string, isBase: boolean, en: boolean): string {
  if (metaName) return metaName.slice(0, 80);
  if (isBase) return en ? "Background" : "背景";
  return en ? `Layer ${index}` : `图层 ${index}`;
}

/**
 * 解析 SUCCESS 的 results：
 * - 主路径（实测）：按 `zindex` 升序，第 0 张为底图（background=opaque），其余为透明前景层；
 *   `boundingBox.absolute` 是 [left, top, right, bottom]，`normalized` 是 0-1000 的 ltrb。
 * - 容错：无 zindex 时按数组顺序；json/txt 元数据文件按 layers[] 回填名称与 bbox；
 *   textRecognition 打开时，额外的纯文本结果项按顺序回填到没有文字的图片层。
 */
export function parseLayerDecompositionResults(
  results: unknown,
  opts: { en?: boolean } = {}
): ParsedLayer[] {
  const listRaw = Array.isArray(results)
    ? results
    : results && typeof results === "object"
      ? (() => {
          const obj = results as Record<string, unknown>;
          const nested = obj.results ?? obj.result ?? obj.outputs ?? obj.output;
          return Array.isArray(nested) ? nested : [obj];
        })()
      : [];

  const items = listRaw.filter(
    (item): item is Record<string, unknown> => Boolean(item && typeof item === "object")
  );
  if (!items.length) return [];

  // 1) 非图片结果：能解析成 JSON 的当元数据；纯文本当 OCR 候选（textRecognition 场景）
  const metaDocs: Record<string, unknown>[] = [];
  const ocrTextItems: string[] = [];
  for (const item of items) {
    if (isImageResult(item)) continue;
    const text = String(item.text ?? item.content ?? "").trim();
    if (!text) continue;
    const parsed = parseMaybeJsonText(text);
    if (parsed && looksLikeJsonDoc(item)) {
      metaDocs.push(...collectJsonDocs(parsed));
      continue;
    }
    if (!parsed) ocrTextItems.push(text);
  }
  const metaByIndex = indexMetas(metaDocs);

  // 2) 抽图片结果，保留数组顺序
  const images = items.filter(isImageResult);
  if (!images.length) return [];

  const layers: ParsedLayer[] = images.map((item, index) => {
    const own = metaFromObject(item);
    const fallbackMeta = metaByIndex.get(index) || metaByIndex.get(own.zIndex ?? index);
    const zIndexRaw = own.zIndex ?? fallbackMeta?.zIndex ?? index;
    const zIndex = Math.max(0, Math.round(zIndexRaw));
    const box = own.box || fallbackMeta?.box;
    const url = String(item.url ?? item.download_url ?? "").trim();
    // 名称先留空：等 zIndex 规范化后再按最终序号补「背景 / 图层 N」
    const nameSource = own.name || fallbackMeta?.name || "";
    const description = own.description || fallbackMeta?.description || "";
    const recognizedText = own.recognizedText || fallbackMeta?.recognizedText || "";
    const layer: ParsedLayer = {
      id: `layer_${zIndex}`,
      zIndex,
      name: nameSource.slice(0, 80),
      description,
      recognizedText,
      imageUrl: url,
      isBase: false,
    };
    if (box) layer.boundingBox = box;
    // 实测 results[i] 自带 size:"1130x928" 与 background:"transparent"
    const size = readSize(item.size ?? item.imageSize ?? item.image_size);
    if (size) {
      layer.width = size.width;
      layer.height = size.height;
    }
    const background = readBackground(item.background ?? item.bg);
    if (background) layer.background = background;
    return layer;
  });

  // 3) 规范化 zIndex：底图固定 0，其余按出现顺序排 1、2…（避免上游重复/缺失）
  const en = Boolean(opts.en);
  const ordered = layers.slice();
  ordered.sort((a, b) => a.zIndex - b.zIndex);
  // 底图判定：zindex 0 → background=opaque → 数组第 0 张
  const baseLayer =
    ordered.find((item) => item.zIndex === 0) ||
    ordered.find((item) => item.background === "opaque") ||
    ordered[0];
  const result: ParsedLayer[] = [];
  baseLayer.isBase = true;
  baseLayer.zIndex = 0;
  baseLayer.id = "layer_0";
  if (!baseLayer.name) baseLayer.name = layerNameFor(0, "", true, en);
  delete baseLayer.boundingBox;
  result.push(baseLayer);
  let next = 1;
  for (const layer of ordered) {
    if (layer === baseLayer) continue;
    layer.isBase = false;
    layer.zIndex = next;
    layer.id = `layer_${next}`;
    if (!layer.name) layer.name = layerNameFor(next, "", false, en);
    result.push(layer);
    next += 1;
  }

  // 4) 额外的纯文本结果项 → OCR 文本回填（只在图层自己没有文字时补）
  if (ocrTextItems.length) {
    if (ocrTextItems.length === result.length) {
      result.forEach((layer, index) => {
        if (!layer.recognizedText) layer.recognizedText = ocrTextItems[index];
      });
    } else {
      let cursor = 0;
      for (const layer of result) {
        if (layer.recognizedText) continue;
        const piece = ocrTextItems[cursor];
        if (!piece) break;
        layer.recognizedText = piece;
        cursor += 1;
      }
    }
    console.log(
      `[ai/layer-decompose] text-only results=${ocrTextItems.length}，已按顺序回填到无文字的图层`
    );
  }
  return result;
}
