import path from "path";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import sharp from "sharp";
import { readMediaBytes } from "./mediaSafety.js";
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

  // 视频专用字段仅作兜底，保留原先跨 results、顶层及 data 的 URL 优先级。
  const videoUrls: unknown[] = [];
  for (const container of containers) {
    let results = container.results ?? container.result ?? container.outputs ?? container.output;
    if (results && typeof results === "object" && !Array.isArray(results)) results = [results];
    if (Array.isArray(results)) {
      for (const item of results) {
        if (typeof item === "string" && /^https?:\/\//i.test(item)) return item;
        if (item && typeof item === "object") {
          const { videoUrl, video_url } = item as Record<string, unknown>;
          videoUrls.push(videoUrl, video_url);
          const u =
            (item as Record<string, unknown>).url ??
            (item as Record<string, unknown>).download_url ??
            (item as Record<string, unknown>).downloadUrl;
          if (typeof u === "string" && /^https?:\/\//i.test(u)) return u;
        }
      }
    }
    videoUrls.push(container.videoUrl, container.video_url);
    for (const key of ["url", "download_url", "downloadUrl", "imageUrl", "image_url"]) {
      const v = container[key];
      if (typeof v === "string" && /^https?:\/\//i.test(v)) return v;
    }
  }
  return videoUrls.find((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url)) ?? null;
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
    const buf = await readMediaBytes(resp);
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
  opts?: RunningHubUploadOpts & { maxInputs?: number }
): Promise<string[]> {
  const maxInputs = Number.isFinite(Number(opts?.maxInputs)) && Number(opts?.maxInputs) > 0
    ? Math.floor(Number(opts?.maxInputs))
    : 10;
  const out: string[] = [];
  for (const input of inputs.slice(0, maxInputs)) {
    if (!input?.trim()) continue;
    out.push(await uploadBinaryToRunningHub(env, input.trim(), projectRoot, opts));
  }
  return out;
}

export type RunningHubTransport = { request: typeof fetch; signal: AbortSignal; deadline: number; pollMs?: number; retryQueryErrors?: boolean };

// 发单断流、网关超时或上游回执损坏，均不能证明这笔钱未扣。禁止将其当作可重发的明确失败。
async function postRunningHubSubmission(env: StoryboardImageEnv, path: string, body: Record<string, unknown>, transport?: RunningHubTransport) {
  transport?.signal.throwIfAborted();
  const res = await (transport?.request ?? fetch)(rhUrl(env, path), {
    method: "POST", headers: rhHeaders(env), body: JSON.stringify(body),
    ...(transport && { signal: transport.signal, redirect: "error" }),
  }).catch(() => { throw new RunningHubTaskUnavailable("提交回执中断"); });
  if (res.status >= 500 || res.status === 408) {
    void res.body?.cancel().catch(() => {});
    throw new RunningHubTaskUnavailable("未能确认提交结果（HTTP " + res.status + "）");
  }
  const raw = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (!res.ok) throw new Error("RunningHub 提交失败 (" + res.status + ")：" + String(raw?.message || "").slice(0, 800));
  if (!raw || typeof raw !== "object") throw new RunningHubTaskUnavailable("提交回执不完整");
  return raw;
}

export async function submitAndPollRunningHub(
  env: StoryboardImageEnv,
  submitPath: string,
  body: Record<string, unknown>,
  logTag: string,
  hooks?: { onUpstreamTaskId?: (taskId: string) => void; onSuccessPayload?: (payload: unknown) => void; onPollStart?: () => void },
  transport?: RunningHubTransport,
): Promise<string> {
  const deadline = transport?.deadline ?? Date.now() + Number(process.env.STORYBOARD_IMAGE_TIMEOUT_MS || 1800000);

  console.log(`[${logTag}] submit`, {
    path: submitPath,
    resolution: body.resolution,
    aspectRatio: body.aspectRatio,
    imageUrlCount: Array.isArray(body.imageUrls) ? body.imageUrls.length : 0,
  });

  const submitRaw = await postRunningHubSubmission(env, submitPath, body, transport);
  transport?.signal.throwIfAborted();
  const status = queryStatus(submitRaw);
  const taskId = extractTaskId(submitRaw);
  if (taskId) hooks?.onUpstreamTaskId?.(taskId);
  if (transport && (isTerminalFailed(status) || status === "-1")) throw new Error("RunningHub 提交失败");
  const immediate = extractResultUrl(submitRaw);
  if (immediate) {
    hooks?.onSuccessPayload?.(submitRaw);
    return immediate;
  }

  if (!taskId) throw new RunningHubTaskUnavailable("未返回 taskId");
  hooks?.onPollStart?.();
  return pollRunningHubTask(env, taskId, logTag, hooks?.onSuccessPayload, deadline, transport);
}

/** 恢复入口只持有查询参数，不能提交生成请求。 */
export async function pollRunningHubTask(
  env: StoryboardImageEnv,
  taskId: string,
  logTag: string,
  onSuccessPayload?: (payload: unknown) => void,
  deadline = Date.now() + Number(process.env.STORYBOARD_IMAGE_TIMEOUT_MS || 1800000),
  transport?: RunningHubTransport,
): Promise<string> {
  const raw = await queryRunningHubResult(rhUrl(env, env.queryPath), rhHeaders(env), taskId, deadline,
    transport?.pollMs, undefined, undefined, transport);
  const url = extractResultUrl(raw);
  if (!url) throw new RunningHubTaskUnavailable("任务成功但未解析到输出地址");
  onSuccessPayload?.(raw);
  console.log("[" + logTag + "] success");
  return url;
}

/** 付费任务尚无终态，只可恢复查询，不允许重新提交。 */
export class RunningHubPollDeferred extends Error {}
export class RunningHubTaskUnavailable extends Error {
  constructor(reason: string) {
    super(`RunningHub ${reason}，请人工核查上游结果及费用，未自动重提`);
  }
}

// 画布单张、多图、Seedream 和视频适配器最终共用同一查询函数。重启或换 worker 不续期。
const recoveryDeadline = new AsyncLocalStorage<number>();
export const runningHubDeadline = (createdAt: number) => createdAt + 2 * 60 * 60_000;
export function withRunningHubDeadline<T>(createdAt: number, work: () => Promise<T>): Promise<T> {
  const deadline = runningHubDeadline(createdAt);
  if (Date.now() >= deadline) throw new RunningHubTaskUnavailable("任务已达两小时查询期限");
  return recoveryDeadline.run(deadline, work);
}

// 没有客户端 GET 的休眠任务也必须收口。仅持有回查 ID，不保留媒体载荷。
const expiryTimers = new Map<string, NodeJS.Timeout>();
export function scheduleRunningHubExpiry(id: string, createdAt: number, expire: () => Promise<void>): void {
  if (expiryTimers.has(id)) return;
  expiryTimers.set(id, setTimeout(() => {
    expiryTimers.delete(id);
    if (Date.now() < runningHubDeadline(createdAt)) return scheduleRunningHubExpiry(id, createdAt, expire);
    void expire().catch(() => console.error("[canvas-task] 无法结算过期任务", id));
  }, Math.max(0, runningHubDeadline(createdAt) - Date.now())).unref());
}
export function clearRunningHubExpiry(id: string) {
  clearTimeout(expiryTimers.get(id));
  expiryTimers.delete(id);
}

function missingTask(raw: Record<string, unknown>) {
  const data = raw.data && typeof raw.data === "object" ? raw.data as Record<string, unknown> : {};
  const errors = [raw.error, data.error].filter((e): e is Record<string, unknown> => !!e && typeof e === "object");
  return [raw, data, ...errors].some(row => [row.status, row.state, row.taskStatus, row.task_status, row.code, row.errorCode,
    row.error_code, row.errorMessage, row.error_message, row.error, row.message, row.msg, row.failedReason].some(value =>
      /^(?:404|410|EXPIRED|NOT_FOUND|GONE)$|(?:找不到|未找到)(?:该)?任务|任务(?:\s*ID)?\s*(?:已)?(?:不存在|失效|过期|被删除)|(?:task|job)(?:[ _-]*id)?[ _-]+(?:(?:is|has|does)[ _-]+)?(?:not[ _-]+(?:found|exists?)|expired|deleted|invalidated)\b/i.test(String(value ?? "").trim())));
}

/** 只重试无副作用的查询。超时覆盖连接和响应体，迟到响应无法触发写回。 */
export async function queryRunningHubResult(
  url: string, headers: Record<string, string>, taskId: string, deadline: number,
  pollMs = Number(process.env.STORYBOARD_IMAGE_POLL_MS || 2000), requestMs = 45000,
  onStatus?: (status: string, raw: Record<string, unknown>) => void,
  transport?: RunningHubTransport,
): Promise<Record<string, unknown>> {
  const expiresAt = recoveryDeadline.getStore() ?? Infinity;
  deadline = Math.min(deadline, expiresAt);
  const interval = Number.isFinite(pollMs) ? Math.max(1, pollMs) : 2000;
  let delay = interval;
  while (Date.now() < deadline) {
    await sleep(Math.min(delay, Math.max(0, deadline - Date.now())), undefined, { signal: transport?.signal });
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const ctrl = new AbortController();
    const timeout = Math.min(remaining, requestMs > 0 ? requestMs : 45000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raw: Record<string, unknown>;
    try {
      const request = async () => {
        const res = await (transport?.request ?? fetch)(url, {
          method: "POST", headers, body: JSON.stringify({ taskId }), signal: ctrl.signal,
          ...(transport && { signal: AbortSignal.any([ctrl.signal, transport.signal]), redirect: "error" }),
        });
        if (res.status === 404 || res.status === 410) {
          void res.body?.cancel().catch(() => {});
          throw new RunningHubTaskUnavailable(`任务不存在、已失效或过期（HTTP ${res.status}）`);
        }
        if (res.status >= 500 || [408, 425, 429].includes(res.status)) {
          void res.body?.cancel().catch(() => {});
          throw new Error("暂时无法查询");
        }
        const body = await res.json().catch(() => null) as Record<string, unknown> | null;
        if (body && missingTask(body)) throw new RunningHubTaskUnavailable("任务不存在、已失效或过期");
        if (!res.ok) throw new RunningHubPollDeferred("查询暂不可用，保留上游任务（HTTP " + res.status + "）");
        if (!body) throw new Error("查询未返回任务数据");
        return body;
      };
      raw = await Promise.race([
        request(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { ctrl.abort(); reject(new Error("查询超时")); }, timeout);
        }),
      ]);
      transport?.signal.throwIfAborted();
      if (ctrl.signal.aborted || Date.now() >= deadline) break;
    } catch (err) {
      transport?.signal.throwIfAborted();
      if (transport?.retryQueryErrors === false || err instanceof RunningHubPollDeferred || err instanceof RunningHubTaskUnavailable) throw err;
      delay = Math.min(Math.max(interval, 15000), delay * 2);
      continue;
    } finally {
      clearTimeout(timer);
    }
    delay = interval;
    const status = queryStatus(raw);
    if (status) onStatus?.(status, raw);
    if (isTerminalSuccess(status)) return raw;
    if (isTerminalFailed(status) || status === "-1") {
      const detail = String(raw.errorMessage || raw.error_message || raw.message || raw.failedReason || status).slice(0, 500);
      const code = String(raw.errorCode || raw.error_code || raw.code || "");
      throw new Error("RunningHub 任务失败" + (code ? " [" + code + "]" : "") + "：" + detail);
    }
  }
  if (Date.now() >= expiresAt) throw new RunningHubTaskUnavailable("任务已达两小时查询期限");
  throw new RunningHubPollDeferred("查询超时，任务已保留，稍后继续查询");
}

export async function runStoryboardRunningHubJob(opts: {
  onUpstreamTaskId?: (taskId: string) => void;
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
  return submitAndPollRunningHub(env, path, body, "edit-image/runninghub", opts);
}

export async function runStoryboardRunningHubG2Job(opts: {
  onUpstreamTaskId?: (taskId: string) => void;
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
  return submitAndPollRunningHub(env, path, body, "edit-image/runninghub-g2", opts);
}

/** gpt-image-2 文生图（无参考图） */
export async function runStoryboardRunningHubG2TextJob(opts: {
  onUpstreamTaskId?: (taskId: string) => void;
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
  return submitAndPollRunningHub(env, path, body, "generate-image/runninghub-g2-t2i", opts);
}

/** gpt-image-2.5：有参考走 I2I，无参考走 T2I。不传 quality */
export async function runStoryboardRunningHubG25Job(opts: {
  onUpstreamTaskId?: (taskId: string) => void;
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
      "canvas-image/gpt-image-2.5-t2i", opts,
    );
  }
  return submitAndPollRunningHub(
    env,
    getG25I2IPath(),
    { prompt, imageUrls, resolution: g2.resolution, aspectRatio: g2.aspectRatio },
    "canvas-image/gpt-image-2.5", opts,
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
  onUpstreamTaskId?: (taskId: string) => void;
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
    return submitAndPollRunningHub(env, path, body, "generate-image/runninghub-edit", opts);
  }

  const body = { prompt: opts.prompt.trim(), resolution, aspectRatio };
  const path = (opts.pathOverride?.trim() || env.t2iPath).trim() || env.t2iPath;
  return submitAndPollRunningHub(env, path, body, "generate-image/runninghub-t2i", opts);
}

export type Nb3Mode = "generate" | "transparent" | "layer_decompose" | "svg_layering" | "upsample";
export type Nb3Resolution = "1K" | "2K" | "4K" | "8K";
export type Nb3ThinkingLevel = "minimal" | "medium" | "high";
export type Nb3Background = "auto" | "transparent" | "opaque";
export type Nb3OutputFormat = "png" | "jpeg";

export const RUNNINGHUB_NB3_T2I_PATH = "/openapi/v2/google/nano-banana-3/text-to-image";
export const RUNNINGHUB_NB3_EDIT_PATH = "/openapi/v2/google/nano-banana-3/edit";
export const RUNNINGHUB_NB3_SVG_PATH = "/openapi/v2/google/nano-banana-3/svg-layering";
export const RUNNINGHUB_NB3_UPSAMPLE_PATH = "/openapi/v2/google/nano-banana-3/upsample";

export const RUNNINGHUB_NB3_RATIOS = [
  "1:1", "1:4", "4:1", "1:8", "8:1",
  "2:3", "3:2", "3:4", "4:3", "4:5", "5:4",
  "9:16", "16:9", "21:9",
] as const;
export const RUNNINGHUB_NB3_RESOLUTIONS = ["1K", "2K", "4K", "8K"] as const;
export const RUNNINGHUB_NB3_THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export const RUNNINGHUB_NB3_LAYER_DECOMPOSE_DEFAULT_PROMPT =
  "请将这张图片拆分为独立的透明背景前景物体图层和完整背景图层（3-6层）。";

export type RunningHubMultiResult = {
  imageUrls: string[];
  svgUrl?: string;
};

export function isNanoBanana3Model(model?: string): boolean {
  return /^nano-banana-3(?:$|-)/i.test(String(model || "").trim());
}

export function normalizeNb3Mode(raw?: string): Nb3Mode {
  const s = String(raw || "").trim().toLowerCase().replace(/-/g, "_");
  if (s === "transparent") return "transparent";
  if (s === "layer_decompose") return "layer_decompose";
  if (s === "svg_layering") return "svg_layering";
  if (s === "upsample") return "upsample";
  return "generate";
}

export function normalizeNb3Resolution(raw?: string, fallback: Nb3Resolution = "1K"): Nb3Resolution {
  const up = String(raw || "").trim().toUpperCase();
  if (up === "1K" || up === "2K" || up === "4K" || up === "8K") return up;
  return fallback;
}

export function normalizeNb3AspectRatio(raw?: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower === "auto" || lower === "adapt" || s === "智能比例" || s === "自适应") return "";
  return (RUNNINGHUB_NB3_RATIOS as readonly string[]).includes(s) ? s : "";
}

/** 按原图宽高比从 Nano Banana 3 支持的 14 档比例中匹配最接近且相对误差 ≤ 8% 的一档 */
export function matchClosestNb3AspectRatio(width: number, height: number): string | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  const actual = width / height;
  let bestRatio: string | undefined;
  let bestRelErr = Infinity;
  for (const ratio of RUNNINGHUB_NB3_RATIOS) {
    const [rwStr, rhStr] = ratio.split(":");
    const rw = Number(rwStr);
    const rh = Number(rhStr);
    if (!rw || !rh) continue;
    const target = rw / rh;
    const relErr = Math.abs(actual - target) / target;
    if (relErr < bestRelErr) {
      bestRelErr = relErr;
      bestRatio = ratio;
    }
  }
  return bestRatio && bestRelErr <= 0.08 ? bestRatio : undefined;
}

function normalizeNb3ThinkingLevel(raw?: string, fallback: Nb3ThinkingLevel = "medium"): Nb3ThinkingLevel {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "minimal" || s === "medium" || s === "high") return s;
  return fallback;
}

function normalizeNb3Background(raw?: string, fallback: Nb3Background = "auto"): Nb3Background {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "auto" || s === "transparent" || s === "opaque") return s;
  return fallback;
}

function normalizeNb3OutputFormat(raw?: string, fallback: Nb3OutputFormat = "png"): Nb3OutputFormat {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "jpeg" || s === "jpg") return "jpeg";
  if (s === "png") return "png";
  return fallback;
}

/** 从 RunningHub 响应提取全部输出资源（支持多图 results[] 与 .svg 矢量文件） */
export function extractAllResultAssets(raw: unknown): RunningHubMultiResult {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const data = (obj.data && typeof obj.data === "object" ? obj.data : {}) as Record<string, unknown>;
  const lists: unknown[][] = [];
  if (Array.isArray(obj.results)) lists.push(obj.results);
  if (Array.isArray(data.results)) lists.push(data.results);
  if (Array.isArray(data.outputs)) lists.push(data.outputs);
  if (Array.isArray(obj.outputs)) lists.push(obj.outputs);

  const imageUrls: string[] = [];
  const seenImages = new Set<string>();
  let svgUrl = "";

  const pushAsset = (urlRaw: unknown, hintRaw?: unknown) => {
    const url = typeof urlRaw === "string" ? urlRaw.trim() : "";
    if (!url || !/^https?:\/\//i.test(url)) return;
    const hint = String(hintRaw || "").toLowerCase();
    const isSvg = hint.includes("svg") || /\.svg(?:[?#].*)?$/i.test(url);
    if (isSvg) {
      if (!svgUrl) svgUrl = url;
      return;
    }
    if (!seenImages.has(url)) {
      seenImages.add(url);
      imageUrls.push(url);
    }
  };

  for (const list of lists) {
    for (const entry of list) {
      if (typeof entry === "string") {
        pushAsset(entry);
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const url = row.url ?? row.imageUrl ?? row.image_url ?? row.outputUrl ?? row.downloadUrl ?? row.download_url;
      const hint = row.outputType ?? row.type ?? row.format ?? row.mime ?? row.mimeType ?? row.ext;
      pushAsset(url, hint);
    }
  }

  const single = extractResultUrl(raw);
  if (single) pushAsset(single);

  return svgUrl ? { imageUrls, svgUrl } : { imageUrls };
}

export async function submitAndPollRunningHubMulti(
  env: StoryboardImageEnv,
  submitPath: string,
  body: Record<string, unknown>,
  logTag: string,
  hooks?: { onUpstreamTaskId?: (taskId: string) => void; onSuccessPayload?: (payload: unknown) => void }
): Promise<RunningHubMultiResult> {
  const deadline = Date.now() + Math.max(Number(process.env.STORYBOARD_IMAGE_TIMEOUT_MS || 1800000), 360000);
  const raw = await postRunningHubSubmission(env, submitPath, body);
  const taskId = extractTaskId(raw);
  if (taskId) hooks?.onUpstreamTaskId?.(taskId);
  const immediate = extractAllResultAssets(raw);
  if (immediate.imageUrls.length || immediate.svgUrl) {
    hooks?.onSuccessPayload?.(raw);
    return immediate;
  }
  if (!taskId) throw new RunningHubTaskUnavailable("未返回 taskId");
  return pollRunningHubAssets(env, taskId, logTag, hooks?.onSuccessPayload, deadline);
}

export async function pollRunningHubAssets(
  env: StoryboardImageEnv, taskId: string, logTag: string, success?: (raw: unknown) => void,
  deadline = Date.now() + Math.max(Number(process.env.STORYBOARD_IMAGE_TIMEOUT_MS || 1800000), 360000),
): Promise<RunningHubMultiResult> {
  const raw = await queryRunningHubResult(rhUrl(env, env.queryPath), rhHeaders(env), taskId, deadline);
  const assets = extractAllResultAssets(raw);
  if (!assets.imageUrls.length && !assets.svgUrl) throw new RunningHubTaskUnavailable("任务成功但未解析到输出资源");
  success?.(raw);
  console.log("[" + logTag + "] success");
  return assets;
}

async function readLocalInputBuffer(
  input: string,
  projectRoot: string
): Promise<{ buf: Buffer; mime: string; filename: string } | null> {
  const trimmed = String(input || "").trim();
  if (!trimmed) return null;

  const dataMatch = /^data:([^;,]+);base64,(.+)$/is.exec(trimmed);
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase();
    const ext = mime.includes("pdf")
      ? "pdf"
      : mime.includes("mp4")
        ? "mp4"
        : mime.includes("webm")
          ? "webm"
          : mime.includes("webp")
            ? "webp"
            : mime.includes("jpeg") || mime.includes("jpg")
              ? "jpg"
              : "png";
    return {
      buf: Buffer.from(dataMatch[2].replace(/\s/g, ""), "base64"),
      mime,
      filename: `upload.${ext}`,
    };
  }

  let relUploads = "";
  if (trimmed.startsWith("/uploads/")) {
    relUploads = trimmed.split("?")[0];
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (u.pathname.startsWith("/uploads/")) {
        relUploads = decodeURIComponent(u.pathname);
      }
    } catch {
      /* ignore */
    }
  }
  if (relUploads) {
    const localFile = await readUploadsBytes(projectRoot, relUploads);
    if (localFile) {
      return {
        buf: localFile.buffer,
        mime: localFile.mime,
        filename: path.basename(relUploads) || "upload.bin",
      };
    }
  }
  return null;
}

async function uploadMediaBinaryToRunningHub(
  env: StoryboardImageEnv,
  input: string,
  projectRoot: string,
  fallbackFilename: string,
  fallbackMime: string
): Promise<string> {
  const trimmed = String(input || "").trim();
  if (!trimmed) return "";

  const local = await readLocalInputBuffer(trimmed, projectRoot);
  let buf: Buffer;
  let mime = fallbackMime;
  let filename = fallbackFilename;

  if (local) {
    buf = local.buf;
    mime = local.mime || fallbackMime;
    filename = local.filename || fallbackFilename;
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (!/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(u.hostname)) {
        return trimmed;
      }
    } catch {
      return trimmed;
    }
    const r = await fetch(trimmed);
    if (!r.ok) throw new Error(`拉取参考媒体失败 (${r.status})`);
    buf = await readMediaBytes(r);
    const ct = r.headers.get("content-type")?.split(";")[0]?.trim();
    if (ct) mime = ct;
  } else {
    throw new Error(`不支持的媒体输入格式：${trimmed.slice(0, 80)}`);
  }

  const form = new FormData();
  form.append("file", new Blob([buf], { type: mime }), filename);
  const res = await fetch(rhUrl(env, env.uploadPath), {
    method: "POST",
    headers: { Authorization: `Bearer ${env.apiKey}` },
    body: form,
  });
  const raw = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`RunningHub 媒体上传失败 (${res.status})：${JSON.stringify(raw).slice(0, 500)}`);
  }
  const list = Array.isArray((raw as Record<string, unknown>)?.results)
    ? ((raw as Record<string, unknown>).results as unknown[])
    : (raw as Record<string, unknown>)?.data && typeof (raw as Record<string, unknown>).data === "object"
      ? [(raw as Record<string, unknown>).data]
      : [raw];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const u = row.download_url ?? row.downloadUrl ?? row.url;
    if (typeof u === "string" && u.startsWith("http")) return u;
  }
  throw new Error(`RunningHub 媒体上传未返回 download_url：${JSON.stringify(raw).slice(0, 400)}`);
}

/** 读取站内 /uploads、data URL 或 http(s) 图片为 Buffer（用于尺寸检测与 sharp 后处理） */
export async function readMediaBufferForInput(
  input: string,
  projectRoot: string
): Promise<{ buf: Buffer; mime: string } | null> {
  const trimmed = String(input || "").trim();
  if (!trimmed) return null;
  const local = await readLocalInputBuffer(trimmed, projectRoot);
  if (local) return { buf: local.buf, mime: local.mime };
  if (/^https?:\/\//i.test(trimmed)) {
    const res = await fetch(trimmed);
    if (!res.ok) return null;
    const buf = await readMediaBytes(res);
    const mime = (res.headers.get("content-type") || "image/png").split(";")[0].trim() || "image/png";
    return { buf, mime };
  }
  return null;
}

/**
 * Nano Banana 3 8K 超分前尺寸核验：若任一本地可读参考图最长边 < 1800px，明确报错拦截，避免上游无效扣费。
 */
export async function assertNb3Upsample8kMinEdge(inputs: string[], projectRoot: string): Promise<void> {
  for (const input of inputs) {
    const got = await readMediaBufferForInput(input, projectRoot).catch(() => null);
    if (!got?.buf) continue;
    try {
      const meta = await sharp(got.buf).metadata();
      const maxEdge = Math.max(Number(meta.width || 0), Number(meta.height || 0));
      if (maxEdge > 0 && maxEdge < 1800) {
        throw new Error("Nano Banana 3 的 8K 超分要求原图已达到 2K 档，请先超分到 2K 后再升 8K");
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("8K 超分要求原图已达到 2K 档")) {
        throw err;
      }
    }
  }
}

export type BuildNanoBanana3RequestInput = {
  prompt?: string;
  nb3Mode?: string;
  resolution?: string;
  aspectRatio?: string;
  imageUrls?: string[];
  videoUrl?: string;
  pdfUrl?: string;
  maskUrl?: string;
  background?: string;
  outputFormat?: string;
  thinkingLevel?: string;
  systemPrompt?: string;
  enableWebSearch?: boolean;
  enableImageSearch?: boolean;
};

/** 构造 Nano Banana 3 请求端点与严格过滤后的 JSON 参数体 */
export function buildNanoBanana3Request(
  input: BuildNanoBanana3RequestInput
): { endpoint: string; body: Record<string, unknown>; mode: Nb3Mode } {
  const mode = normalizeNb3Mode(input.nb3Mode);
  const imageUrls = (input.imageUrls || []).map((u) => String(u || "").trim()).filter(Boolean).slice(0, 14);
  const videoUrl = String(input.videoUrl || "").trim();
  const pdfUrl = String(input.pdfUrl || "").trim();
  const maskUrl = String(input.maskUrl || "").trim();
  const aspectRatio = normalizeNb3AspectRatio(input.aspectRatio);
  const systemPrompt = String(input.systemPrompt || "").trim();

  if (mode === "upsample") {
    if (imageUrls.length === 0) {
      throw new Error("Nano Banana 3 高清超分（upsample）至少需要 1 张参考图");
    }
    let resolution = normalizeNb3Resolution(input.resolution, "2K");
    if (resolution === "1K") resolution = "2K";
    return {
      mode,
      endpoint: RUNNINGHUB_NB3_UPSAMPLE_PATH,
      body: {
        imageUrls,
        resolution,
      },
    };
  }

  if (mode === "svg_layering") {
    const prompt = String(input.prompt || "").trim();
    if (!prompt) {
      throw new Error("Nano Banana 3 SVG 分层模式必须填写提示词");
    }
    const resolution = normalizeNb3Resolution(input.resolution, "1K");
    const thinkingLevel = normalizeNb3ThinkingLevel(input.thinkingLevel, "medium");
    const body: Record<string, unknown> = {
      prompt,
      resolution,
      thinkingLevel,
    };
    if (imageUrls.length > 0) body.imageUrls = imageUrls;
    if (aspectRatio) body.aspectRatio = aspectRatio;
    if (systemPrompt) body.systemPrompt = systemPrompt;
    return {
      mode,
      endpoint: RUNNINGHUB_NB3_SVG_PATH,
      body,
    };
  }

  if (mode === "layer_decompose") {
    if (imageUrls.length === 0) {
      throw new Error("Nano Banana 3 图层拆分（layer_decompose）至少需要 1 张参考图");
    }
    const prompt = String(input.prompt || "").trim() || RUNNINGHUB_NB3_LAYER_DECOMPOSE_DEFAULT_PROMPT;
    let resolution = normalizeNb3Resolution(input.resolution, "2K");
    if (resolution === "1K") resolution = "2K";
    const thinkingLevel = normalizeNb3ThinkingLevel(input.thinkingLevel, "medium");
    const background = normalizeNb3Background(input.background, "auto");
    const outputFormat = background === "transparent"
      ? "png"
      : normalizeNb3OutputFormat(input.outputFormat, "png");
    const body: Record<string, unknown> = {
      prompt,
      imageUrls,
      resolution,
      background,
      outputFormat,
      thinkingLevel,
    };
    if (aspectRatio) body.aspectRatio = aspectRatio;
    if (systemPrompt) body.systemPrompt = systemPrompt;
    if (maskUrl) body.maskUrl = maskUrl;
    return {
      mode,
      endpoint: RUNNINGHUB_NB3_EDIT_PATH,
      body,
    };
  }

  const prompt = String(input.prompt || "").trim();
  if (!prompt) {
    throw new Error("Nano Banana 3 生图提示词不能为空");
  }
  const hasMediaInput = imageUrls.length > 0 || Boolean(videoUrl || pdfUrl || maskUrl);
  const resolution = normalizeNb3Resolution(input.resolution, "1K");
  const background = mode === "transparent"
    ? "transparent"
    : normalizeNb3Background(input.background, "auto");
  const outputFormat = background === "transparent"
    ? "png"
    : normalizeNb3OutputFormat(input.outputFormat, "png");
  const thinkingLevel = normalizeNb3ThinkingLevel(input.thinkingLevel, "medium");

  const body: Record<string, unknown> = {
    prompt,
    resolution,
    background,
    outputFormat,
    thinkingLevel,
  };
  if (aspectRatio) body.aspectRatio = aspectRatio;
  if (systemPrompt) body.systemPrompt = systemPrompt;
  if (input.enableWebSearch === true) body.enableWebSearch = true;
  if (input.enableImageSearch === true) body.enableImageSearch = true;
  if (hasMediaInput) {
    if (imageUrls.length > 0) body.imageUrls = imageUrls;
    if (videoUrl) body.videoUrl = videoUrl;
    if (pdfUrl) body.pdfUrl = pdfUrl;
    if (maskUrl) body.maskUrl = maskUrl;
  }

  return {
    mode,
    endpoint: hasMediaInput ? RUNNINGHUB_NB3_EDIT_PATH : RUNNINGHUB_NB3_T2I_PATH,
    body,
  };
}

export async function runStoryboardRunningHubNb3Job(opts: {
  onUpstreamTaskId?: (taskId: string) => void;
  prompt?: string;
  image_inputs?: string[];
  video_input?: string;
  pdf_input?: string;
  mask_input?: string;
  aspect_ratio?: string;
  image_size?: string;
  nb3Mode?: string;
  thinkingLevel?: string;
  background?: string;
  outputFormat?: string;
  systemPrompt?: string;
  enableWebSearch?: boolean;
  enableImageSearch?: boolean;
  flattenAlpha?: boolean;
  projectRoot: string;
}): Promise<RunningHubMultiResult> {
  const env = getStoryboardImageEnv();
  if (!env.apiKey) {
    throw new Error("未配置 RunningHub API Key（STORYBOARD_IMAGE_API_KEY / RUNNINGHUB_API_KEY）");
  }

  const mode = normalizeNb3Mode(opts.nb3Mode);
  const resolution = normalizeNb3Resolution(
    opts.image_size,
    mode === "layer_decompose" || mode === "upsample" ? "2K" : "1K"
  );
  const rawImages = (opts.image_inputs || []).map((u) => String(u || "").trim()).filter(Boolean).slice(0, 14);

  if (mode === "upsample" && resolution === "8K") {
    await assertNb3Upsample8kMinEdge(rawImages, opts.projectRoot);
  }

  const imageUrls = rawImages.length > 0
    ? await resolveInputsToRunningHubUrls(rawImages, opts.projectRoot, env, {
        maxInputs: 14,
        ...(opts.flattenAlpha ? { flattenAlpha: true } : {}),
      })
    : [];

  let videoUrl = "";
  let pdfUrl = "";
  let maskUrl = "";
  if (mode === "generate" || mode === "transparent") {
    if (opts.video_input?.trim()) {
      videoUrl = await uploadMediaBinaryToRunningHub(env, opts.video_input, opts.projectRoot, "reference.mp4", "video/mp4");
    }
    if (opts.pdf_input?.trim()) {
      pdfUrl = await uploadMediaBinaryToRunningHub(env, opts.pdf_input, opts.projectRoot, "reference.pdf", "application/pdf");
    }
    if (opts.mask_input?.trim()) {
      maskUrl = await uploadMediaBinaryToRunningHub(env, opts.mask_input, opts.projectRoot, "mask.png", "image/png");
    }
  } else if (mode === "layer_decompose" && opts.mask_input?.trim()) {
    maskUrl = await uploadMediaBinaryToRunningHub(env, opts.mask_input, opts.projectRoot, "mask.png", "image/png");
  }

  const { endpoint, body } = buildNanoBanana3Request({
    prompt: opts.prompt,
    nb3Mode: mode,
    resolution,
    aspectRatio: opts.aspect_ratio,
    imageUrls,
    videoUrl,
    pdfUrl,
    maskUrl,
    background: opts.background,
    outputFormat: opts.outputFormat,
    thinkingLevel: opts.thinkingLevel,
    systemPrompt: opts.systemPrompt,
    enableWebSearch: opts.enableWebSearch,
    enableImageSearch: opts.enableImageSearch,
  });

  return submitAndPollRunningHubMulti(env, endpoint, body, `generate-image/runninghub-nb3:${mode}`, opts);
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
  onUpstreamTaskId?: (taskId: string) => void;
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

  return submitAndPollRunningHub(env, mjPath, body, "canvas-image/mj-v81", opts);
}

export async function runStoryboardRunningHubNiji7Job(opts: {
  onUpstreamTaskId?: (taskId: string) => void;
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

  return submitAndPollRunningHub(env, nijiPath, body, "canvas-image/niji7", opts);
}
