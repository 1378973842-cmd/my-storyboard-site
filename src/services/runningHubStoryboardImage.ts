import sharp from "sharp";
import { readUploadsBytes } from "./ossStore.js";

export type StoryboardImageEnv = {
  apiBase: string;
  apiKey: string;
  editPath: string;
  gptPath: string;
  t2iPath: string;
  queryPath: string;
  uploadPath: string;
  gptQuality: string;
};

/** gpt-image-2-稳定 / 九宫格 Agent：官方稳定图生图 */
export const RUNNINGHUB_G2_OFFICIAL_I2I_PATH = "/openapi/v2/rhart-image-g-2-official/image-to-image";
/** gpt-image-2 文生图（无参考图时禁止误走 nano T2I） */
export const RUNNINGHUB_G2_T2I_PATH = "/openapi/v2/rhart-image-g-2/text-to-image";
export const RUNNINGHUB_G2_OFFICIAL_T2I_PATH = "/openapi/v2/rhart-image-g-2-official/text-to-image";
/** nano-banana-2（Gemini 3.1 Flash / 低价渠道）图生图 */
export const RUNNINGHUB_NANO2_I2I_PATH = "/openapi/v2/rhart-image-n-g31-flash/image-to-image";
/** nano-banana-2 文生图（与 I2I 同渠道） */
export const RUNNINGHUB_NANO2_T2I_PATH = "/openapi/v2/rhart-image-n-g31-flash/text-to-image";
/** nano-banana-2.1 图生图 */
export const RUNNINGHUB_NANO21_I2I_PATH = "/openapi/v2/rhart-image-n-nb21/image-to-image";
/** nano-banana-2.1 文生图（与 I2I 同渠道） */
export const RUNNINGHUB_NANO21_T2I_PATH = "/openapi/v2/rhart-image-n-nb21/text-to-image";
/** gpt-image-2.5 图生图（有参考） */
export const RUNNINGHUB_G25_I2I_PATH = "/openapi/v2/rhart-image-g-2.5/sunburst/image-to-image";
/** gpt-image-2.5 文生图（无参考） */
export const RUNNINGHUB_G25_T2I_PATH = "/openapi/v2/rhart-image-g-2.5/sunburst/text-to-image";

export function isNanoBanana2Model(model?: string): boolean {
  return /^nano-banana-2$/i.test(String(model || "").trim());
}

export function isNanoBanana21Model(model?: string): boolean {
  return /^nano-banana-2\.1$/i.test(String(model || "").trim());
}

export function isGptImage25Model(model?: string): boolean {
  const m = String(model || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  return m === "gpt-image-2.5" || m === "gpt-image-2-5";
}

export function getG25I2IPath(): string {
  return (
    (process.env.STORYBOARD_IMAGE_GPT25_PATH ?? RUNNINGHUB_G25_I2I_PATH).trim() || RUNNINGHUB_G25_I2I_PATH
  );
}

export function getG25T2IPath(): string {
  return (
    (process.env.STORYBOARD_IMAGE_GPT25_T2I_PATH ?? RUNNINGHUB_G25_T2I_PATH).trim() || RUNNINGHUB_G25_T2I_PATH
  );
}

export function getNanoBanana2I2IPath(): string {
  return (
    (process.env.STORYBOARD_IMAGE_NANO2_I2I_PATH ?? RUNNINGHUB_NANO2_I2I_PATH).trim() ||
    RUNNINGHUB_NANO2_I2I_PATH
  );
}

export function getNanoBanana2T2IPath(): string {
  return (
    (process.env.STORYBOARD_IMAGE_NANO2_T2I_PATH ?? RUNNINGHUB_NANO2_T2I_PATH).trim() ||
    RUNNINGHUB_NANO2_T2I_PATH
  );
}

export function getNanoBanana21I2IPath(): string {
  return (
    (process.env.STORYBOARD_IMAGE_NANO21_I2I_PATH ?? RUNNINGHUB_NANO21_I2I_PATH).trim() ||
    RUNNINGHUB_NANO21_I2I_PATH
  );
}

export function getNanoBanana21T2IPath(): string {
  return (
    (process.env.STORYBOARD_IMAGE_NANO21_T2I_PATH ?? RUNNINGHUB_NANO21_T2I_PATH).trim() ||
    RUNNINGHUB_NANO21_T2I_PATH
  );
}

export function getNineGridG2Path(): string {
  return (
    (process.env.NINE_GRID_GPT_PATH ?? RUNNINGHUB_G2_OFFICIAL_I2I_PATH).trim() || RUNNINGHUB_G2_OFFICIAL_I2I_PATH
  );
}

export function getG2TextToImagePath(official = false): string {
  if (official) {
    return (
      (process.env.STORYBOARD_IMAGE_GPT_T2I_OFFICIAL_PATH ?? RUNNINGHUB_G2_OFFICIAL_T2I_PATH).trim() ||
      RUNNINGHUB_G2_OFFICIAL_T2I_PATH
    );
  }
  return (
    (process.env.STORYBOARD_IMAGE_GPT_T2I_PATH ?? RUNNINGHUB_G2_T2I_PATH).trim() || RUNNINGHUB_G2_T2I_PATH
  );
}

export const RUNNINGHUB_G2_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "4:5",
  "5:4",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
  "21:9",
  "9:21",
  "2:1",
  "1:2",
  "3:1",
  "1:3",
] as const;

export type RunningHubG2AspectRatio = (typeof RUNNINGHUB_G2_RATIOS)[number];

export function getStoryboardImageEnv(): StoryboardImageEnv | null {
  let apiKey = (process.env.STORYBOARD_IMAGE_API_KEY ?? "").trim();
  if (!apiKey) apiKey = (process.env.RUNNINGHUB_API_KEY ?? "").trim();
  if (/^bearer\s+/i.test(apiKey)) apiKey = apiKey.replace(/^bearer\s+/i, "").trim();
  if (!apiKey) return null;

  const apiBase = (process.env.STORYBOARD_IMAGE_API_BASE ?? "https://www.runninghub.cn").replace(/\/+$/, "");
  const editPath =
    (process.env.STORYBOARD_IMAGE_EDIT_PATH ?? "/openapi/v2/rhart-image-n-pro/edit").trim() ||
    "/openapi/v2/rhart-image-n-pro/edit";
  const gptPath =
    (process.env.STORYBOARD_IMAGE_GPT_PATH ?? "/openapi/v2/rhart-image-g-2/image-to-image").trim() ||
    "/openapi/v2/rhart-image-g-2/image-to-image";
  const t2iPath =
    (process.env.STORYBOARD_IMAGE_T2I_PATH ?? "/openapi/v2/rhart-image-n-pro-official/text-to-image").trim() ||
    "/openapi/v2/rhart-image-n-pro-official/text-to-image";

  return {
    apiBase,
    apiKey,
    editPath,
    gptPath,
    t2iPath,
    queryPath: (process.env.STORYBOARD_IMAGE_QUERY_PATH ?? "/openapi/v2/query").trim() || "/openapi/v2/query",
    uploadPath:
      (process.env.STORYBOARD_IMAGE_UPLOAD_PATH ?? "/openapi/v2/media/upload/binary").trim() ||
      "/openapi/v2/media/upload/binary",
    gptQuality: (process.env.STORYBOARD_IMAGE_GPT_QUALITY ?? "medium").trim().toLowerCase() || "medium",
  };
}

export function mapRunningHubResolution(imageSize: unknown): "1k" | "2k" | "4k" {
  const raw = String(imageSize ?? "2K").trim();
  const wxh = /^(\d+)\s*[xX]\s*(\d+)$/.exec(raw);
  if (wxh) {
    const maxEdge = Math.max(Number(wxh[1]), Number(wxh[2]));
    if (maxEdge >= 3000) return "4k";
    if (maxEdge >= 1800) return "2k";
    return "1k";
  }
  const upper = raw.toUpperCase();
  if (upper === "1K") return "1k";
  if (upper === "4K") return "4k";
  return "2k";
}

export function mapRunningHubG2OutputParams(imageSize: unknown, aspectRatio: unknown, qualityOverride?: unknown): {
  resolution: "1k" | "2k" | "4k";
  aspectRatio: string;
  quality: "low" | "medium" | "high";
} {
  const env = getStoryboardImageEnv();
  const override = String(qualityOverride ?? "").trim().toLowerCase();
  let quality: "low" | "medium" | "high" = "medium";
  if (override === "low" || override === "medium" || override === "high") {
    quality = override;
  } else {
    const q = (env?.gptQuality || "medium").toLowerCase();
    quality = q === "low" || q === "high" ? q : "medium";
  }
  const ratio = String(aspectRatio ?? "1:1").trim();
  const allowed = new Set<string>(RUNNINGHUB_G2_RATIOS as unknown as string[]);
  return {
    resolution: mapRunningHubResolution(imageSize),
    aspectRatio: allowed.has(ratio) ? ratio : "1:1",
    quality,
  };
}

function rhUrl(env: StoryboardImageEnv, subPath: string): string {
  const p = subPath.startsWith("/") ? subPath : `/${subPath}`;
  return `${env.apiBase}${p}`;
}

function rhHeaders(env: StoryboardImageEnv, json = true): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${env.apiKey}`,
    Accept: "application/json",
  };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function queryStatus(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const o = raw as Record<string, unknown>;
  const data = o.data;
  const values = [o.status, o.state, o.taskStatus, o.task_status];
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    values.push(d.status, d.state, d.taskStatus, d.task_status);
  }
  for (const v of values) {
    if (v != null && String(v).trim()) return String(v).trim().toUpperCase();
  }
  return "";
}

function extractTaskId(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const o = raw as Record<string, unknown>;
  for (const key of ["taskId", "task_id", "id"]) {
    if (o[key]) return String(o[key]);
  }
  const data = o.data;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    for (const key of ["taskId", "task_id", "id"]) {
      if (d[key]) return String(d[key]);
    }
  }
  return "";
}

function extractResultUrl(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const containers: Record<string, unknown>[] = [raw as Record<string, unknown>];
  const data = (raw as Record<string, unknown>).data;
  if (data && typeof data === "object") containers.push(data as Record<string, unknown>);

  for (const container of containers) {
    let results = container.results ?? container.result ?? container.outputs ?? container.output;
    if (results && typeof results === "object" && !Array.isArray(results)) results = [results];
    if (Array.isArray(results)) {
      for (const item of results) {
        if (typeof item === "string" && /^https?:\/\//i.test(item)) return item;
        if (item && typeof item === "object") {
          const u =
            (item as Record<string, unknown>).url ??
            (item as Record<string, unknown>).download_url ??
            (item as Record<string, unknown>).downloadUrl;
          if (typeof u === "string" && /^https?:\/\//i.test(u)) return u;
        }
      }
    }
    for (const key of ["url", "download_url", "downloadUrl", "imageUrl", "image_url"]) {
      const v = container[key];
      if (typeof v === "string" && /^https?:\/\//i.test(v)) return v;
    }
  }
  return null;
}

function isTerminalSuccess(status: string): boolean {
  return ["SUCCESS", "SUCCEEDED", "COMPLETED", "COMPLETE", "FINISHED", "DONE", "3"].includes(status);
}

function isTerminalFailed(status: string): boolean {
  return ["FAILED", "FAIL", "ERROR", "CANCELED", "CANCELLED", "4"].includes(status);
}

async function readImageBytes(input: string, projectRoot: string): Promise<{ buffer: Buffer; mime: string; filename: string }> {
  const trimmed = input.trim();
  const dataMatch = /^data:(image\/[^;]+);base64,(.+)$/is.exec(trimmed);
  if (dataMatch) {
    const mime = dataMatch[1];
    const buf = Buffer.from(dataMatch[2].replace(/\s/g, ""), "base64");
    return { buffer: buf, mime, filename: `upload.${mime.includes("png") ? "png" : "jpg"}` };
  }
  if (trimmed.startsWith("/uploads/")) {
    const got = await readUploadsBytes(projectRoot, trimmed);
    if (!got) throw new Error(`图片不存在：${trimmed}`);
    return got;
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const resp = await fetch(trimmed);
    if (!resp.ok) throw new Error(`拉取图片失败 (${resp.status})`);
    const mime = (resp.headers.get("content-type") || "image/png").split(";")[0];
    const buf = Buffer.from(await resp.arrayBuffer());
    return { buffer: buf, mime, filename: "remote.jpg" };
  }
  if (/^[a-z0-9+/=\r\n]+$/i.test(trimmed) && trimmed.length > 200) {
    const buf = Buffer.from(trimmed.replace(/\s/g, ""), "base64");
    return { buffer: buf, mime: "image/png", filename: "base64.png" };
  }
  throw new Error("不支持的图片输入（需要 data URL、/uploads/ 路径或 http(s) URL）");
}

/** RunningHub / 第三方云端无法访问 localhost / 内网 URL */
export function isPublicRunningHubImageUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    // 站内 /uploads 要登录，RH 拉不到；必须读盘/OSS 再上传
    if (u.pathname.startsWith("/uploads/")) return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) {
      return false;
    }
    if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      return false;
    }
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    if (port !== "80" && port !== "443") return false;
    return true;
  } catch {
    return false;
  }
}

/** 将本站绝对 URL 还原为 /uploads/…，便于读本地/OSS 再上传到 RunningHub（即使磁盘上没有文件） */
export function normalizeImageInputForUpload(input: string, _projectRoot: string): string {
  const trimmed = input.trim();
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return trimmed;
  try {
    const u = new URL(trimmed);
    if (!u.pathname.startsWith("/uploads/")) return trimmed;
    const rel = u.pathname.replace(/^\/uploads\//, "").replace(/\\/g, "/");
    if (rel.includes("..")) return trimmed;
    return u.pathname;
  } catch {
    /* ignore */
  }
  return trimmed;
}

export type FlattenedImageBytes = { buffer: Buffer; mime: string; filename: string };
export type RunningHubUploadOpts = {
  /** true：有 alpha 则铺白再传。扩图必须 false */
  flattenAlpha?: boolean;
  /** 视频参考图：铺白之后再压。生图上传不传这个 */
  compress?: (input: Buffer) => Promise<Buffer>;
};

const MODEL_REF_FLATTEN_BG = { r: 255, g: 255, b: 255 };

/** 生图/生视频参考图：有 alpha 则铺白底。扩图不要调用。 */
export async function flattenAlphaForModelRef(
  buffer: Buffer,
  mime = "image/png",
  filename = "upload.png"
): Promise<FlattenedImageBytes> {
  try {
    const meta = await sharp(buffer).metadata();
    if (!meta.hasAlpha) return { buffer, mime, filename };
    const out = await sharp(buffer)
      .rotate()
      .flatten({ background: MODEL_REF_FLATTEN_BG })
      .png()
      .toBuffer();
    const base = String(filename || "upload").replace(/\.[^.]+$/, "") || "upload";
    return { buffer: out, mime: "image/png", filename: `${base}.png` };
  } catch {
    return { buffer, mime, filename };
  }
}

export async function uploadBinaryToRunningHub(
  env: StoryboardImageEnv,
  input: string,
  projectRoot: string,
  opts?: RunningHubUploadOpts
): Promise<string> {
  const flattenAlpha = Boolean(opts?.flattenAlpha);
  const normalized = normalizeImageInputForUpload(input, projectRoot);
  const publicUrl = isPublicRunningHubImageUrl(normalized) ? normalized.trim() : "";
  if (publicUrl && !flattenAlpha) return publicUrl;
  const read = await readImageBytes(normalized, projectRoot);
  const packed = flattenAlpha
    ? await flattenAlphaForModelRef(read.buffer, read.mime, read.filename)
    : read;
  let buffer = packed.buffer;
  let mime = packed.mime;
  let filename = packed.filename;
  if (opts?.compress) {
    const rawBytes = buffer.length;
    buffer = Buffer.from(await opts.compress(buffer));
    mime = "image/jpeg";
    const base = String(filename || "upload").replace(/\.[^.]+$/, "") || "upload";
    filename = `${base}.jpg`;
    console.log("[canvas-video] reference image", {
      rawKB: Math.round(rawBytes / 1024),
      jpegKB: Math.round(buffer.length / 1024),
    });
  }
  if (publicUrl && buffer.equals(read.buffer)) return publicUrl;
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buffer)], { type: mime }), filename);
  const res = await fetch(rhUrl(env, env.uploadPath), {
    method: "POST",
    headers: { Authorization: `Bearer ${env.apiKey}`, Accept: "application/json" },
    body: form as unknown as BodyInit,
  });
  const raw = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      typeof (raw as Record<string, unknown>)?.message === "string"
        ? String((raw as Record<string, unknown>).message)
        : JSON.stringify(raw).slice(0, 800);
    throw new Error(`RunningHub 上传失败 (${res.status})：${msg}`);
  }
  const candidates = [raw, (raw as Record<string, unknown>)?.data].filter(Boolean);
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const u =
      (item as Record<string, unknown>).download_url ??
      (item as Record<string, unknown>).downloadUrl ??
      (item as Record<string, unknown>).url;
    if (typeof u === "string" && u.startsWith("http")) return u;
  }
  throw new Error(`RunningHub 上传未返回 download_url：${JSON.stringify(raw).slice(0, 500)}`);
}

export async function resolveInputsToRunningHubUrls(
  inputs: string[],
  projectRoot: string,
  env: StoryboardImageEnv,
  opts?: RunningHubUploadOpts
): Promise<string[]> {
  const out: string[] = [];
  for (const input of inputs.slice(0, 10)) {
    if (!input?.trim()) continue;
    out.push(await uploadBinaryToRunningHub(env, input.trim(), projectRoot, opts));
  }
  return out;
}

export async function submitAndPollRunningHub(
  env: StoryboardImageEnv,
  submitPath: string,
  body: Record<string, unknown>,
  logTag: string,
  hooks?: { onUpstreamTaskId?: (taskId: string) => void; onSuccessPayload?: (payload: unknown) => void }
): Promise<string> {
  const pollMs = Number(process.env.STORYBOARD_IMAGE_POLL_MS || 2000);
  const deadline = Date.now() + Number(process.env.STORYBOARD_IMAGE_TIMEOUT_MS || 1800000);

  console.log(`[${logTag}] submit`, {
    path: submitPath,
    resolution: body.resolution,
    aspectRatio: body.aspectRatio,
    imageUrlCount: Array.isArray(body.imageUrls) ? body.imageUrls.length : 0,
  });

  const submitRes = await fetch(rhUrl(env, submitPath), {
    method: "POST",
    headers: rhHeaders(env),
    body: JSON.stringify(body),
  });
  const submitRaw = await submitRes.json().catch(() => ({}));
  if (!submitRes.ok) {
    const msg =
      typeof (submitRaw as Record<string, unknown>)?.message === "string"
        ? String((submitRaw as Record<string, unknown>).message)
        : JSON.stringify(submitRaw).slice(0, 800);
    throw new Error(`RunningHub 提交失败 (${submitRes.status})：${msg}`);
  }

  const immediate = extractResultUrl(submitRaw);
  if (immediate) {
    hooks?.onSuccessPayload?.(submitRaw);
    return immediate;
  }

  const taskId = extractTaskId(submitRaw);
  if (!taskId) throw new Error(`RunningHub 未返回 taskId：${JSON.stringify(submitRaw).slice(0, 500)}`);

  hooks?.onUpstreamTaskId?.(taskId);
  console.log(`[${logTag}] taskId=${taskId}, polling…`);

  let lastPayload: unknown = null;
  let lastStatus = "";
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const qRes = await fetch(rhUrl(env, env.queryPath), {
      method: "POST",
      headers: rhHeaders(env),
      body: JSON.stringify({ taskId }),
    });
    const qRaw = await qRes.json().catch(() => ({}));
    lastPayload = qRaw;
    if (!qRes.ok) {
      const msg =
        typeof (qRaw as Record<string, unknown>)?.message === "string"
          ? String((qRaw as Record<string, unknown>).message)
          : JSON.stringify(qRaw).slice(0, 500);
      throw new Error(`RunningHub 查询失败 (${qRes.status})：${msg}`);
    }
    const status = queryStatus(qRaw);
    if (status && status !== lastStatus) {
      lastStatus = status;
      console.log(`[${logTag}] taskId=${taskId} status=${status}`);
    }
    if (isTerminalSuccess(status)) {
      const url = extractResultUrl(qRaw);
      if (!url) throw new Error(`RunningHub 任务成功但未解析到 results[0].url：${JSON.stringify(qRaw).slice(0, 500)}`);
      hooks?.onSuccessPayload?.(qRaw);
      console.log(`[${logTag}] taskId=${taskId} success`);
      return url;
    }
    if (isTerminalFailed(status)) {
      const qObj = (qRaw && typeof qRaw === "object" ? qRaw : {}) as Record<string, unknown>;
      const msg = String(qObj.errorMessage || qObj.error_message || qObj.message || "").trim();
      const code = String(qObj.errorCode || qObj.error_code || qObj.code || "").trim();
      if (msg) throw new Error(code ? `RunningHub 任务失败 [${code}]：${msg}` : `RunningHub 任务失败：${msg}`);
      throw new Error(`RunningHub 任务失败：${JSON.stringify(qRaw).slice(0, 800)}`);
    }
  }
  throw new Error(`RunningHub 任务超时：${JSON.stringify(lastPayload).slice(0, 500)}`);
}

export async function runStoryboardRunningHubJob(opts: {
  prompt: string;
  images: string[];
  image_size?: unknown;
  aspect_ratio?: unknown;
  projectRoot: string;
  /** 覆盖 STORYBOARD_IMAGE_EDIT_PATH（如 nano-banana-2 → g31-flash/image-to-image） */
  pathOverride?: string;
}): Promise<string> {
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const imageUrls = await resolveInputsToRunningHubUrls(opts.images, opts.projectRoot, env, {
    flattenAlpha: true,
  });
  if (!imageUrls.length) throw new Error("缺少参考图");
  const body = {
    prompt: opts.prompt.trim(),
    imageUrls,
    resolution: mapRunningHubResolution(opts.image_size),
    aspectRatio: String(opts.aspect_ratio || "1:1").trim() || "1:1",
  };
  const path = (opts.pathOverride?.trim() || env.editPath).trim() || env.editPath;
  return submitAndPollRunningHub(env, path, body, "edit-image/runninghub");
}

export async function runStoryboardRunningHubG2Job(opts: {
  prompt: string;
  images: string[];
  image_size?: unknown;
  aspect_ratio?: unknown;
  quality?: unknown;
  projectRoot: string;
  /** 覆盖 STORYBOARD_IMAGE_GPT_PATH（如九宫格 Agent 走官方渠道） */
  pathOverride?: string;
  /** false：扩图保留透明通道。默认 true（生图节点铺白） */
  flattenAlpha?: boolean;
}): Promise<string> {
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const imageUrls = await resolveInputsToRunningHubUrls(opts.images, opts.projectRoot, env, {
    flattenAlpha: opts.flattenAlpha !== false,
  });
  if (!imageUrls.length) throw new Error("缺少参考图");
  const g2 = mapRunningHubG2OutputParams(opts.image_size, opts.aspect_ratio, opts.quality);
  const body = {
    prompt: opts.prompt.trim(),
    imageUrls,
    resolution: g2.resolution,
    aspectRatio: g2.aspectRatio,
    quality: g2.quality,
  };
  const path = (opts.pathOverride?.trim() || env.gptPath).trim() || env.gptPath;
  return submitAndPollRunningHub(env, path, body, "edit-image/runninghub-g2");
}

/** gpt-image-2 文生图（无参考图） */
export async function runStoryboardRunningHubG2TextJob(opts: {
  prompt: string;
  image_size?: unknown;
  aspect_ratio?: unknown;
  quality?: unknown;
  projectRoot: string;
  pathOverride?: string;
}): Promise<string> {
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const g2 = mapRunningHubG2OutputParams(opts.image_size, opts.aspect_ratio, opts.quality);
  const body = {
    prompt: opts.prompt.trim(),
    resolution: g2.resolution,
    aspectRatio: g2.aspectRatio,
    quality: g2.quality,
  };
  const path =
    (opts.pathOverride?.trim() || getG2TextToImagePath(false)).trim() || getG2TextToImagePath(false);
  return submitAndPollRunningHub(env, path, body, "generate-image/runninghub-g2-t2i");
}

/** gpt-image-2.5：有参考走 I2I，无参考走 T2I。不传 quality */
export async function runStoryboardRunningHubG25Job(opts: {
  prompt: string;
  images?: string[];
  image_size?: unknown;
  aspect_ratio?: unknown;
  projectRoot: string;
}): Promise<string> {
  const prompt = String(opts.prompt || "").trim();
  if (!prompt) throw new Error("缺少提示词");
  if (prompt.length > 20000) throw new Error("提示词过长（上限 20000）");
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const imageUrls = await resolveInputsToRunningHubUrls((opts.images || []).slice(0, 10), opts.projectRoot, env, {
    flattenAlpha: true,
  });
  const g2 = mapRunningHubG2OutputParams(opts.image_size, opts.aspect_ratio);
  if (!imageUrls.length) {
    return submitAndPollRunningHub(
      env,
      getG25T2IPath(),
      { prompt, resolution: g2.resolution, aspectRatio: g2.aspectRatio },
      "canvas-image/gpt-image-2.5-t2i",
    );
  }
  return submitAndPollRunningHub(
    env,
    getG25I2IPath(),
    { prompt, imageUrls, resolution: g2.resolution, aspectRatio: g2.aspectRatio },
    "canvas-image/gpt-image-2.5",
  );
}

export function extractCitedReferenceIndices(text: string, maxReferences: number): number[] {
  const re = /(?:@资产|@图|图)\s*\[?\s*(\d{1,3})\s*\]?/gu;
  const out = new Set<number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const n = Number.parseInt(m[1], 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    const idx = n - 1;
    if (idx >= 0 && idx < maxReferences) out.add(idx);
  }
  return Array.from(out);
}

export async function runStoryboardRunningHubGenerateJob(opts: {
  prompt: string;
  image_size?: unknown;
  aspect_ratio?: unknown;
  references?: Array<{ url?: string } | string>;
  projectRoot: string;
  /** 文生图路径覆盖；有引用图时回落到 editPath（可用 pathOverrideI2I） */
  pathOverride?: string;
  pathOverrideI2I?: string;
}): Promise<string> {
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const refs = (opts.references || [])
    .map((r) => (typeof r === "string" ? r : r?.url))
    .filter((u): u is string => typeof u === "string" && u.trim().length > 0);

  const cited = extractCitedReferenceIndices(opts.prompt, refs.length);
  const resolution = mapRunningHubResolution(opts.image_size);
  const aspectRatio = String(opts.aspect_ratio || "16:9").trim() || "16:9";

  if (cited.length > 0 && refs.length > 0) {
    const urls = cited.map((i) => refs[i]).filter(Boolean);
    const imageUrls = await resolveInputsToRunningHubUrls(urls, opts.projectRoot, env, {
      flattenAlpha: true,
    });
    const body = { prompt: opts.prompt.trim(), imageUrls, resolution, aspectRatio };
    const path =
      (opts.pathOverrideI2I?.trim() || env.editPath).trim() || env.editPath;
    return submitAndPollRunningHub(env, path, body, "generate-image/runninghub-edit");
  }

  const body = { prompt: opts.prompt.trim(), resolution, aspectRatio };
  const path = (opts.pathOverride?.trim() || env.t2iPath).trim() || env.t2iPath;
  return submitAndPollRunningHub(env, path, body, "generate-image/runninghub-t2i");
}

export const RUNNINGHUB_YOUCHUAN_RATIOS = ["1:1", "4:3", "3:2", "16:9", "3:4", "2:3", "9:16"] as const;
/** @deprecated use RUNNINGHUB_YOUCHUAN_RATIOS */
export const RUNNINGHUB_MJ_V81_RATIOS = RUNNINGHUB_YOUCHUAN_RATIOS;

function clampRhNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function isMidjourneyV81Model(model?: string): boolean {
  return /^midjourneyv8\.1$/i.test(String(model || "").trim());
}

export function isNiji7Model(model?: string): boolean {
  return /^niji7$/i.test(String(model || "").trim());
}

async function resolveYouchuanImageRefs(
  imageUrl: string | null | undefined,
  sref: string | null | undefined,
  projectRoot: string,
  env: StoryboardImageEnv
): Promise<{ imageUrl: string | null; sref: string | null }> {
  let resolvedImageUrl: string | null = null;
  if (imageUrl?.trim()) {
    const urls = await resolveInputsToRunningHubUrls([imageUrl.trim()], projectRoot, env, {
      flattenAlpha: true,
    });
    resolvedImageUrl = urls[0] || null;
  }
  let resolvedSref: string | null = null;
  if (sref?.trim()) {
    const urls = await resolveInputsToRunningHubUrls([sref.trim()], projectRoot, env, {
      flattenAlpha: true,
    });
    resolvedSref = urls[0] || null;
  }
  return { imageUrl: resolvedImageUrl, sref: resolvedSref };
}

function mapYouchuanAspectRatio(aspect_ratio?: unknown): string {
  const allowed = new Set<string>(RUNNINGHUB_YOUCHUAN_RATIOS as unknown as string[]);
  const aspectRatioRaw = String(aspect_ratio || "1:1").trim() || "1:1";
  return allowed.has(aspectRatioRaw) ? aspectRatioRaw : "1:1";
}

export async function runStoryboardRunningHubMjV81Job(opts: {
  prompt: string;
  aspect_ratio?: unknown;
  chaos?: unknown;
  quality?: unknown;
  stylize?: unknown;
  raw?: unknown;
  imageUrl?: string | null;
  iw?: unknown;
  sref?: string | null;
  sw?: unknown;
  sv?: unknown;
  hd?: unknown;
  projectRoot: string;
}): Promise<string> {
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const mjPath =
    (process.env.STORYBOARD_IMAGE_MJ_V81_PATH ?? "/openapi/v2/youchuan/text-to-image-v81").trim() ||
    "/openapi/v2/youchuan/text-to-image-v81";

  const { imageUrl, sref } = await resolveYouchuanImageRefs(opts.imageUrl, opts.sref, opts.projectRoot, env);
  const aspectRatio = mapYouchuanAspectRatio(opts.aspect_ratio);
  const qualityRaw = String(opts.quality ?? "1").trim();
  const quality = qualityRaw === "4" ? "4" : "1";

  const body: Record<string, unknown> = {
    prompt: opts.prompt.trim(),
    chaos: Math.round(clampRhNum(opts.chaos, 0, 100, 0)),
    quality,
    stylize: Math.round(clampRhNum(opts.stylize, 0, 1000, 0)),
    raw: Boolean(opts.raw),
    imageUrl,
    iw: clampRhNum(opts.iw, 0, 3, 1),
    sref,
    sw: Math.round(clampRhNum(opts.sw, 0, 1000, 100)),
    sv: 6,
    aspectRatio,
    hd: Boolean(opts.hd),
  };

  return submitAndPollRunningHub(env, mjPath, body, "canvas-image/mj-v81");
}

export async function runStoryboardRunningHubNiji7Job(opts: {
  prompt: string;
  aspect_ratio?: unknown;
  chaos?: unknown;
  stylize?: unknown;
  weird?: unknown;
  raw?: unknown;
  imageUrl?: string | null;
  iw?: unknown;
  sref?: string | null;
  sw?: unknown;
  sv?: unknown;
  projectRoot: string;
}): Promise<string> {
  const env = getStoryboardImageEnv();
  if (!env) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY");
  const nijiPath =
    (process.env.STORYBOARD_IMAGE_NIJI7_PATH ?? "/openapi/v2/youchuan/text-to-image-niji7").trim() ||
    "/openapi/v2/youchuan/text-to-image-niji7";

  const { imageUrl, sref } = await resolveYouchuanImageRefs(opts.imageUrl, opts.sref, opts.projectRoot, env);
  const aspectRatio = mapYouchuanAspectRatio(opts.aspect_ratio);

  const body: Record<string, unknown> = {
    prompt: opts.prompt.trim(),
    chaos: Math.round(clampRhNum(opts.chaos, 0, 100, 0)),
    stylize: Math.round(clampRhNum(opts.stylize, 0, 1000, 0)),
    weird: Math.round(clampRhNum(opts.weird, 0, 3000, 0)),
    raw: Boolean(opts.raw),
    imageUrl,
    iw: clampRhNum(opts.iw, 0, 2, 1),
    sref,
    sw: Math.round(clampRhNum(opts.sw, 0, 1000, 100)),
    sv: Math.round(clampRhNum(opts.sv, 1, 4, 4)),
    aspectRatio,
  };

  return submitAndPollRunningHub(env, nijiPath, body, "canvas-image/niji7");
}
