import type { Express, Request, Response, RequestHandler } from "express";
import type Database from "better-sqlite3";
import { admitMedia, mediaBudget, MediaTaskRegistry } from "./mediaTaskRegistry.js";
import { v4 as uuidv4 } from "uuid";
import { augmentImagePromptWithReferenceCostumeLock } from "../lib/nineGrid/nineGridCore.js";
import {
  getG2TextToImagePath,
  getNanoBanana2I2IPath,
  getNanoBanana2T2IPath,
  getNanoBanana21I2IPath,
  getNanoBanana21T2IPath,
  getNineGridG2Path,
  getStoryboardImageEnv,
  isGptImage25Model,
  isMidjourneyV81Model,
  isNanoBanana2Model,
  isNanoBanana21Model,
  isNanoBanana3Model,
  isNiji7Model,
  normalizeNb3Mode,
  normalizeNb3Resolution,
  pollRunningHubTask,
  pollRunningHubAssets,
  RunningHubPollDeferred,
  runningHubDeadline,
  withRunningHubDeadline,
  scheduleRunningHubExpiry,
  clearRunningHubExpiry,
  RUNNINGHUB_G2_OFFICIAL_I2I_PATH,
  RUNNINGHUB_G2_RATIOS,
  runStoryboardRunningHubG25Job,
  runStoryboardRunningHubG2Job,
  runStoryboardRunningHubG2TextJob,
  runStoryboardRunningHubGenerateJob,
  runStoryboardRunningHubJob,
  runStoryboardRunningHubMjV81Job,
  runStoryboardRunningHubNb3Job,
  runStoryboardRunningHubNiji7Job,
} from "./runningHubStoryboardImage.js";
import {
  buildSeedreamGeneratorBody,
  getLayerDecomposeEnv,
  mapCanvasResolutionToSeedream,
  resolveLayerEditImageUrls,
  submitLayerEditTask,
  waitForSeedreamTask,
} from "./runningHubLayerEdit.js";
import {
  initCanvasTaskLedger,
  readCanvasTask,
  saveCanvasTask,
  saveCanvasTaskUpstreamId,
  reserveCanvasSubmission,
  type CanvasSlot,
} from "./canvasTaskLedger.js";
import { writeCanvasTaskResult } from "./canvasTaskWriteback.js";

/** 与画布引擎 POST /api/canvas-image-tasks 请求体一致 */
export type CanvasOnlineImagePayload = CanvasSlot & {
  prompt?: string;
  model?: string;
  provider_id?: string;
  size?: string;
  /** 画布节点 resolution：1k | 2k | 4k */
  canvas_resolution?: string;
  /** 画布节点 ratio：square | wide | story | … */
  canvas_ratio?: string;
  canvas_custom_ratio?: string;
  quality?: string;
  reference_images?: Array<{ url?: string; name?: string; role?: string; kind?: string }>;
  mj_v81?: {
    chaos?: number;
    quality?: string;
    stylize?: number;
    raw?: boolean;
    hd?: boolean;
    iw?: number;
    sw?: number;
    sv?: number;
  };
  niji7?: {
    chaos?: number;
    stylize?: number;
    weird?: number;
    raw?: boolean;
    iw?: number;
    sw?: number;
    sv?: number;
  };
  /** 九宫格 Agent 生图任务：gpt-image-2 走官方渠道 */
  nine_grid_agent?: boolean;
  /** 扩图：透明通道单图走 RunningHub gpt-image-2 i2i（透明区=待生成） */
  expand_outpaint?: boolean;
  /** Seedream 5.5 背景：auto / transparent / opaque */
  canvas_background?: string;
  /** Nano Banana 3 专属控制字段 */
  nb3_mode?: string;
  nb3_thinking_level?: string;
  nb3_background?: string;
  nb3_output_format?: string;
  nb3_system_prompt?: string;
  nb3_web_search?: boolean;
  nb3_image_search?: boolean;
  video_url?: string;
  pdf_url?: string;
  /** 写入成片库 / 归属用 */
  canvas_id?: string;
  node_id?: string;
};

type CanvasImageTask = {
  id: string;
  userId: string;
  canvasId: string;
  nodeId: string;
  payload: CanvasOnlineImagePayload;
  status: "queued" | "running" | "succeeded" | "failed";
  created_at: number;
  updated_at: number;
  result: { images: string[]; url?: string; svgUrl?: string; model?: string } | null;
  error: string;
  canvasUpdatedAt?: number;
  upstreamTaskId?: string;
  retryPollAt?: number;
  queryPath?: string;
};

const tasks = new MediaTaskRegistry<CanvasImageTask>("canvas-image");

const CANVAS_RATIO_TO_ASPECT: Record<string, string> = {
  square: "1:1",
  portrait: "2:3",
  landscape: "3:2",
  portrait43: "3:4",
  landscape43: "4:3",
  story: "9:16",
  wide: "16:9",
};

function listenPortFromReq(req: Request): number {
  const host = req.get("host") || "";
  const portMatch = /:(\d+)\s*$/.exec(host);
  if (portMatch) return Number(portMatch[1]);
  return Number(process.env.PORT) || 3000;
}

function listenPort(): number {
  return Number(process.env.PORT) || 3000;
}

function absoluteUrl(req: Request, url: string): string {
  const u = String(url || "").trim();
  if (!u) return u;
  if (/^https?:\/\//i.test(u) || u.startsWith("data:")) return u;
  if (u.startsWith("/")) {
    const host = req.get("host") || `127.0.0.1:${listenPort()}`;
    const proto = (req.get("x-forwarded-proto") as string) || "http";
    return `${proto}://${host}${u}`;
  }
  return u;
}

/** edit-image 表单：站内 /uploads 保持相对路径，避免 loopback 无 Cookie 拉绝对 URL 401 */
function editImageRefUrl(req: Request, url: string): string {
  const u = String(url || "").trim();
  if (!u) return u;
  if (u.startsWith("/uploads/")) return u.split("?")[0];
  if (/^https?:\/\//i.test(u)) {
    try {
      const parsed = new URL(u);
      if (parsed.pathname.startsWith("/uploads/")) return parsed.pathname;
    } catch {
      /* ignore */
    }
  }
  return absoluteUrl(req, u);
}

function isGptImage2(model?: string): boolean {
  return /^gpt-image-2(-稳定)?$/i.test(String(model || "").trim());
}

function isGptImage2Stable(model?: string): boolean {
  return /^gpt-image-2-稳定$/i.test(String(model || "").trim());
}

/** gpt-image-2-稳定 / 九宫格 Agent → 官方 G2 图生图 */
function resolveG2I2IPath(model?: string, nineGridAgent?: boolean): string | undefined {
  if (nineGridAgent || isGptImage2Stable(model)) {
    return getNineGridG2Path() || RUNNINGHUB_G2_OFFICIAL_I2I_PATH;
  }
  return undefined;
}

function resolveG2T2IPath(model?: string, nineGridAgent?: boolean): string {
  if (nineGridAgent || isGptImage2Stable(model)) {
    return getG2TextToImagePath(true);
  }
  return getG2TextToImagePath(false);
}

function canvasResolutionToImageSize(res?: string): "1K" | "2K" | "4K" {
  const raw = String(res || "2k").trim().toLowerCase();
  if (raw === "1k") return "1K";
  if (raw === "4k") return "4K";
  return "2K";
}

function canvasRatioToAspectRatio(payload: CanvasOnlineImagePayload): string {
  const key = String(payload.canvas_ratio || "square").trim();
  if (/^\d+:\d+$/.test(key)) return key;
  if ((key === "custom" || key === "source") && payload.canvas_custom_ratio) {
    const raw = String(payload.canvas_custom_ratio).trim();
    if (raw.includes(":")) return raw;
    const m = raw.match(/^(\d+)\s*x\s*(\d+)$/i);
    if (m) {
      const w = Number(m[1]);
      const h = Number(m[2]);
      const candidates = [
        [1, 1],
        [16, 9],
        [9, 16],
        [3, 2],
        [2, 3],
        [4, 3],
        [3, 4],
      ];
      let best = "1:1";
      let bestD = Infinity;
      for (const [a, b] of candidates) {
        const d = Math.abs(w / h - a / b);
        if (d < bestD) {
          bestD = d;
          best = `${a}:${b}`;
        }
      }
      return best;
    }
  }
  return CANVAS_RATIO_TO_ASPECT[key] || "1:1";
}

function gcdInt(a: number, b: number): number {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a || 1;
}

function aspectRatioFromWxH(size: unknown): string | null {
  const m = /^(\d+)\s*x\s*(\d+)$/i.exec(String(size || "").trim());
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0) return null;
  const g = gcdInt(w, h);
  return `${Math.round(w / g)}:${Math.round(h / g)}`;
}

/** G2 的预设画幅与 WxH 必须映射到同一上游枚举。自定义像素和旧版仅传尺寸的请求仍以 WxH 为准。 */
function gpt2AspectRatioFromPayload(payload: CanvasOnlineImagePayload): string {
  const fromWxH = aspectRatioFromWxH(payload.size);
  const declared = String(payload.canvas_ratio || "").trim();
  const flexible = ["source", "custom", "auto"].includes(declared);
  const custom = flexible && aspectRatioFromWxH(String(payload.canvas_custom_ratio || "").replace(":", "x"));
  const preset = flexible ? (custom && nearestG2AspectRatio(custom)) : CANVAS_RATIO_TO_ASPECT[declared] || declared;
  const inferred = fromWxH && nearestG2AspectRatio(fromWxH);
  if ((flexible && !inferred && !preset)
    || (String(payload.canvas_resolution || "").trim().toLowerCase() === "custom" && !inferred)
    || (preset && (!(RUNNINGHUB_G2_RATIOS as readonly string[]).includes(preset) || (inferred && inferred !== preset)))) {
    throw Object.assign(new Error("生图画幅与提交尺寸不一致或画幅不受支持，请重新核对后提交。"), { status: 400 });
  }
  return inferred || preset || nearestG2AspectRatio(canvasRatioToAspectRatio(payload));
}

function gpt2ImageSizeFromPayload(payload: CanvasOnlineImagePayload): string {
  // 预设档位由审批选定，不能按长边把 2880×2880 的 4K 方图误判为 2K。
  if (/^[124]k$/i.test(String(payload.canvas_resolution || "").trim())) {
    return canvasResolutionToImageSize(payload.canvas_resolution);
  }
  const explicit = String(payload.size || "").trim();
  if (/^\d+\s*x\s*\d+$/i.test(explicit)) return explicit;
  return canvasResolutionToImageSize(payload.canvas_resolution);
}

function nearestG2AspectRatio(ratio: string): string {
  const target = ratio.trim();
  if ((RUNNINGHUB_G2_RATIOS as readonly string[]).includes(target)) return target;
  const m = /^(\d+):(\d+)$/.exec(target);
  if (!m) return "1:1";
  const tr = Number(m[1]) / Number(m[2]);
  let best: string = "1:1";
  let bestScore = Infinity;
  for (const cand of RUNNINGHUB_G2_RATIOS) {
    const [a, b] = cand.split(":").map(Number);
    const score = Math.abs(Math.log(tr / (a / b)));
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

/** 与 StandaloneImageEditorPage 的 edit / edit_gpt2 请求体一致 */
export function mapCanvasToEditorRequest(
  req: Request,
  payload: CanvasOnlineImagePayload
): { path: "/api/edit-image"; body: Record<string, unknown> } {
  const refItems = (payload.reference_images || [])
    .map((r) => ({
      url: String(r?.url || "").trim(),
      name: String(r?.name || "").trim(),
      role: String(r?.role || "").trim(),
    }))
    .filter((r) => r.url);
  const maskItem =
    refItems.find((r) => r.role === "mask" || /mask/i.test(r.name)) || null;
  const sourceItems = maskItem ? refItems.filter((r) => r !== maskItem) : refItems;
  const prompt = payload.nine_grid_agent && sourceItems.length
    ? augmentImagePromptWithReferenceCostumeLock(
        String(payload.prompt || "").trim() || "Edit the reference images.",
        sourceItems
      )
    : String(payload.prompt || "").trim() || "Edit the reference images.";
  const model = String(payload.model || "").trim();
  const images = sourceItems.map((r) => editImageRefUrl(req, r.url)).filter(Boolean);
  const mask = maskItem ? editImageRefUrl(req, maskItem.url) : "";
  const aspect_ratio = isGptImage2(model)
    ? gpt2AspectRatioFromPayload(payload)
    : canvasRatioToAspectRatio(payload);
  const image_size = isGptImage2(model)
    ? gpt2ImageSizeFromPayload(payload)
    : canvasResolutionToImageSize(payload.canvas_resolution);

  if (isGptImage2(model)) {
    return {
      path: "/api/edit-image",
      body: {
        prompt,
        images,
        ...(mask ? { mask } : {}),
        model: "gpt-image-2",
        image_size,
        aspect_ratio,
        expand_outpaint: Boolean(payload.expand_outpaint),
      },
    };
  }

  return {
    path: "/api/edit-image",
    body: {
      prompt,
      images,
      ...(mask ? { mask } : {}),
      ...(model ? { model } : {}),
      image_size,
      aspect_ratio,
      expand_outpaint: Boolean(payload.expand_outpaint),
    },
  };
}

export type CanvasImageBridgeDeps = {
  projectRoot: string;
  db?: InstanceType<typeof Database>;
  persistImage: (
    url: string,
    meta?: {
      userId?: string;
      prompt?: string;
      model?: string;
      canvasId?: string;
      nodeId?: string;
      channel?: "edit" | "text-to-image";
      referenceCount?: number;
      taskId?: string;
      slotIndex?: number;
      params?: Record<string, unknown>;
    }
  ) => Promise<string>;
  requireGate?: RequestHandler;
};

function persistImageTask(task: CanvasImageTask, deps: CanvasImageBridgeDeps): void {
  saveCanvasTask(deps.db, {
    id: task.id,
    userId: task.userId,
    canvasId: task.canvasId,
    nodeId: task.nodeId,
    taskType: "canvas-image",
    payload: task.payload,
    status: task.status,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    result: task.result,
    error: task.error,
  });
}

async function callSiteEditImage(
  req: Request,
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const port = listenPortFromReq(req);
  const cookie = req.headers.cookie;
  const timeoutMs = Number(process.env.IMAGE_API_TIMEOUT_MS || 60000);
  const hasDataUrl = JSON.stringify(body).includes("data:image/");
  const waitMs = Math.max(timeoutMs, hasDataUrl ? 300000 : 240000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`EDIT_IMAGE_LOOPBACK_TIMEOUT_${waitMs}ms`)), waitMs);
  let fetchRes: globalThis.Response;
  try {
    fetchRes = await fetch(`http://127.0.0.1:${port}/api/edit-image`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: String(cookie) } : {}),
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await fetchRes.json()) as Record<string, unknown>;
  } catch {
    data = { error: await fetchRes.text().catch(() => `HTTP ${fetchRes.status}`) };
  }
  return { ok: fetchRes.ok, status: fetchRes.status, data };
}

/**
 * 无限画布 API 生成：有参考图时与主页「编辑模式 / GPT 编辑」相同（/api/edit-image + RunningHub）。
 * 仅无图纯文案时走文生图（/api/generate-image）。
 */
function persistMetaFromPayload(userId: string | undefined, payload: CanvasOnlineImagePayload, taskId?: string) {
  return {
    userId, taskId, slotIndex: payload.slotIndex,
    prompt: String(payload.prompt || "").trim(),
    model: String(payload.model || "").trim(),
    canvasId: String(payload.canvas_id || "").trim(),
    nodeId: String(payload.node_id || "").trim(),
    channel: (Array.isArray(payload.reference_images) && payload.reference_images.length ? "edit" : "text-to-image") as "edit" | "text-to-image",
    referenceCount: Array.isArray(payload.reference_images) ? payload.reference_images.length : 0,
    params: {
      size: payload.size,
      canvas_resolution: payload.canvas_resolution,
      canvas_ratio: payload.canvas_ratio,
      quality: payload.quality,
      provider_id: payload.provider_id,
    },
  };
}

async function executeCanvasGeneration(
  req: Request,
  payload: CanvasOnlineImagePayload,
  deps: CanvasImageBridgeDeps,
  task?: CanvasImageTask,
): Promise<{ images: string[]; url: string; svgUrl?: string }> {
  const rawPrompt = String(payload.prompt || "").trim();
  const model = String(payload.model || "").trim();
  const nb3Mode = normalizeNb3Mode(payload.nb3_mode);
  const allowEmptyPrompt =
    isNanoBanana3Model(model) && (nb3Mode === "upsample" || nb3Mode === "layer_decompose");
  if (!rawPrompt && !allowEmptyPrompt) {
    throw Object.assign(new Error("节点提示词为空，已拦截提交避免无效扣费"), { status: 400 });
  }
  if (rawPrompt.includes("__FROM_VIDEO_PROMPT_TAG__")) {
    throw Object.assign(new Error("节点提示词包含未解析占位符，已拦截提交避免无效扣费"), { status: 400 });
  }
  const prompt = rawPrompt;
  const persistMeta = persistMetaFromPayload(req.authUser?.id, payload, task?.id);
  const rawRefs = payload.reference_images || [];
  const refItems = rawRefs
    .map((r) => ({
      url: String(r?.url || "").trim(),
      name: String(r?.name || "").trim(),
      role: String(r?.role || "").trim(),
      kind: String(r?.kind || "").trim(),
    }))
    .filter((r) => r.url);
  const imageUrls = refItems.map((r) => absoluteUrl(req, r.url)).filter(Boolean);
  const hasMaskRef = refItems.some((r) => r.role === "mask" || /mask/i.test(r.name));
  // 前端已连参考图但 URL 解析失败时，禁止静默掉进 nano 文生图
  if (rawRefs.length > 0 && imageUrls.length === 0) {
    throw new Error("参考图地址无效，无法按所选模型生成");
  }
  const enrichedPrompt = payload.nine_grid_agent && refItems.length
    ? augmentImagePromptWithReferenceCostumeLock(prompt, refItems)
    : prompt;
  const image_size = canvasResolutionToImageSize(payload.canvas_resolution);
  const aspect_ratio = isGptImage2(model) || isGptImage25Model(model)
    ? gpt2AspectRatioFromPayload(payload)
    : canvasRatioToAspectRatio(payload);
  const rhEnv = getStoryboardImageEnv();
  const onUpstreamTaskId = (id: string) => {
    if (!task) return;
    task.upstreamTaskId = id;
    saveCanvasTaskUpstreamId(deps.db, task.id, id, model === "seedream-5.5" ? "" : rhEnv?.queryPath);
  };
  if (model === "seedream-5.5") {
    const rhEnv = getLayerDecomposeEnv();
    if (!rhEnv) throw new Error("未配置 RUNNINGHUB_API_KEY，无法使用 Seedream 5.5");
    if (!imageUrls.length) {
      throw new Error("Seedream 5.5 图生图模型需至少连接 1 张参考图");
    }
    const publicRefs = await resolveLayerEditImageUrls(imageUrls, deps.projectRoot, rhEnv);
    const body = buildSeedreamGeneratorBody({
      prompt: enrichedPrompt,
      imageUrls: publicRefs,
      resolution: mapCanvasResolutionToSeedream(payload.canvas_resolution),
      background: payload.canvas_background,
    });
    const submitted = await submitLayerEditTask(rhEnv, body);
    onUpstreamTaskId(submitted.taskId);
    const final = await waitForSeedreamTask(rhEnv, submitted.taskId);
    if (final.status !== "SUCCESS") throw new Error(final.error || "Seedream 5.5 生成失败");
    const localUrl = await deps.persistImage(final.resultUrl, { ...persistMeta, model });
    console.log("[canvas-image/seedream]", { taskId: submitted.taskId, url: localUrl });
    return { images: [localUrl], url: localUrl };
  }
  console.log("[canvas-image/route]", {
    model,
    refs: imageUrls.length,
    nine_grid_agent: Boolean(payload.nine_grid_agent),
    provider_id: payload.provider_id,
    promptChars: enrichedPrompt.length,
    promptPreview: enrichedPrompt.slice(0, 40),
  });

  if (isNiji7Model(model)) {
    if (!rhEnv) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY，无法使用 niji7");
    const niji = payload.niji7 || {};
    console.log("[canvas-image/niji7]", {
      aspect_ratio,
      weird: niji.weird,
      sv: niji.sv,
      images: imageUrls.length,
    });
    const upstreamUrl = await runStoryboardRunningHubNiji7Job({
      onUpstreamTaskId,
      prompt,
      aspect_ratio,
      chaos: niji.chaos,
      stylize: niji.stylize,
      weird: niji.weird,
      raw: niji.raw,
      iw: niji.iw,
      sw: niji.sw,
      sv: niji.sv,
      imageUrl: imageUrls[0] || null,
      sref: imageUrls[1] || null,
      projectRoot: deps.projectRoot,
    });
    const localUrl = await deps.persistImage(upstreamUrl, persistMeta);
    return { images: [localUrl], url: localUrl };
  }

  if (isMidjourneyV81Model(model)) {
    if (!rhEnv) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY，无法使用 midjourneyV8.1");
    const mj = payload.mj_v81 || {};
    console.log("[canvas-image/mj-v81]", {
      aspect_ratio,
      hd: mj.hd,
      quality: mj.quality,
      images: imageUrls.length,
    });
    const upstreamUrl = await runStoryboardRunningHubMjV81Job({
      onUpstreamTaskId,
      prompt,
      aspect_ratio,
      chaos: mj.chaos,
      quality: mj.quality,
      stylize: mj.stylize,
      raw: mj.raw,
      hd: mj.hd,
      iw: mj.iw,
      sw: mj.sw,
      sv: mj.sv,
      imageUrl: imageUrls[0] || null,
      sref: imageUrls[1] || null,
      projectRoot: deps.projectRoot,
    });
    const localUrl = await deps.persistImage(upstreamUrl, persistMeta);
    return { images: [localUrl], url: localUrl };
  }

  if (isGptImage25Model(model)) {
    if (!rhEnv) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY，无法使用 gpt-image-2.5");
    const g25Images = refItems
      .filter((r) => r.role !== "mask" && !/mask/i.test(r.name))
      .map((r) => absoluteUrl(req, r.url))
      .filter(Boolean);
    console.log("[canvas-image/runninghub-g25]", {
      resolution: gpt2ImageSizeFromPayload(payload),
      aspect_ratio,
      images: g25Images.length,
      mode: g25Images.length ? "i2i" : "t2i",
    });
    const upstreamUrl = await runStoryboardRunningHubG25Job({
      onUpstreamTaskId,
      prompt,
      images: g25Images,
      image_size: gpt2ImageSizeFromPayload(payload),
      aspect_ratio,
      projectRoot: deps.projectRoot,
    });
    const localUrl = await deps.persistImage(upstreamUrl, persistMeta);
    return { images: [localUrl], url: localUrl };
  }

  if (isNanoBanana3Model(model)) {
    if (!rhEnv) throw new Error("未配置 STORYBOARD_IMAGE_API_KEY，无法使用 nano-banana-3");
    const maskItem = refItems.find((r) => r.role === "mask" || /mask/i.test(r.name));
    const videoRef = refItems.find(
      (r) => r.kind === "video" || /\.(mp4|mov|webm|mkv)(?:[?#].*)?$/i.test(r.url)
    );
    const pdfRef = refItems.find(
      (r) => r.kind === "pdf" || /\.pdf(?:[?#].*)?$/i.test(r.url)
    );
    const nb3Images = refItems
      .filter((r) => r !== maskItem && r !== videoRef && r !== pdfRef)
      .map((r) => absoluteUrl(req, r.url))
      .filter(Boolean);
    const videoInput = String(
      payload.video_url || (videoRef ? absoluteUrl(req, videoRef.url) : "")
    ).trim();
    const pdfInput = String(
      payload.pdf_url || (pdfRef ? absoluteUrl(req, pdfRef.url) : "")
    ).trim();
    const maskInput = maskItem ? absoluteUrl(req, maskItem.url) : "";
    const ratioRaw = String(payload.canvas_ratio || "").trim();
    const nb3AspectRatio = !ratioRaw || ratioRaw.toLowerCase() === "auto" || ratioRaw === "智能比例"
      ? ""
      : canvasRatioToAspectRatio(payload);
    const nb3Resolution = normalizeNb3Resolution(
      payload.canvas_resolution,
      nb3Mode === "layer_decompose" || nb3Mode === "upsample" ? "2K" : "1K"
    );

    console.log("[canvas-image/runninghub-nb3]", {
      mode: nb3Mode,
      resolution: nb3Resolution,
      aspect_ratio: nb3AspectRatio || "auto",
      images: nb3Images.length,
      hasVideo: Boolean(videoInput),
      hasPdf: Boolean(pdfInput),
      hasMask: Boolean(maskInput),
    });

    const nb3Result = await runStoryboardRunningHubNb3Job({
      onUpstreamTaskId,
      prompt,
      image_inputs: nb3Images,
      video_input: videoInput || undefined,
      pdf_input: pdfInput || undefined,
      mask_input: maskInput || undefined,
      aspect_ratio: nb3AspectRatio,
      image_size: nb3Resolution,
      nb3Mode,
      thinkingLevel: payload.nb3_thinking_level,
      background: payload.nb3_background || payload.canvas_background,
      outputFormat: payload.nb3_output_format,
      systemPrompt: payload.nb3_system_prompt,
      enableWebSearch: payload.nb3_web_search,
      enableImageSearch: payload.nb3_image_search,
      projectRoot: deps.projectRoot,
    });

    return persistImageAssets(nb3Result, persistMeta, deps);
  }

  if (imageUrls.length > 0) {
    let upstreamUrl: string;
    // 有独立 mask 时必须走 /api/edit-image 表单（RH G2 会把 mask 当普通参考图吃掉）
    if (rhEnv && !hasMaskRef) {
      if (isGptImage2(model)) {
        const g2Path = resolveG2I2IPath(model, payload.nine_grid_agent);
        console.log("[canvas-image/runninghub-g2]", {
          resolution: image_size,
          aspect_ratio,
          size: payload.size,
          canvas_ratio: payload.canvas_ratio,
          quality: payload.quality,
          images: imageUrls.length,
          model,
          nine_grid_agent: Boolean(payload.nine_grid_agent),
          g2_path: g2Path || rhEnv.gptPath,
        });
        upstreamUrl = await runStoryboardRunningHubG2Job({
          onUpstreamTaskId,
          prompt: enrichedPrompt,
          images: imageUrls,
          image_size: gpt2ImageSizeFromPayload(payload),
          aspect_ratio,
          quality: payload.quality,
          projectRoot: deps.projectRoot,
          pathOverride: g2Path,
          flattenAlpha: !payload.expand_outpaint,
        });
      } else {
        const nanoPath = isNanoBanana21Model(model)
          ? getNanoBanana21I2IPath()
          : isNanoBanana2Model(model)
            ? getNanoBanana2I2IPath()
            : undefined;
        console.log("[canvas-image/runninghub]", {
          model,
          resolution: image_size,
          aspect_ratio,
          images: imageUrls.length,
          path: nanoPath || rhEnv.editPath,
        });
        upstreamUrl = await runStoryboardRunningHubJob({
          onUpstreamTaskId,
          prompt: enrichedPrompt,
          images: imageUrls,
          image_size,
          aspect_ratio,
          projectRoot: deps.projectRoot,
          pathOverride: nanoPath,
        });
      }
    } else {
      console.log("[canvas-image/edit-form]", {
        model,
        images: imageUrls.length,
        has_mask: hasMaskRef,
        expand_outpaint: Boolean(payload.expand_outpaint),
      });
      const { body } = mapCanvasToEditorRequest(req, payload);
      const upstream = await callSiteEditImage(req, body);
      if (!upstream.ok) {
        throw new Error(
          typeof upstream.data.error === "string" ? upstream.data.error : `编辑失败 (${upstream.status})`
        );
      }
      upstreamUrl = typeof upstream.data.url === "string" ? upstream.data.url : "";
      if (!upstreamUrl) throw new Error("接口未返回图片 URL");
      return { images: [upstreamUrl], url: upstreamUrl };
    }
    console.log("[canvas-image] persist upstream", {
      model,
      nine_grid_agent: Boolean(payload.nine_grid_agent),
      url: upstreamUrl.slice(0, 160),
    });
    const localUrl = await deps.persistImage(upstreamUrl, persistMeta);
    return { images: [localUrl], url: localUrl };
  }

  if (rhEnv) {
    if (isGptImage2(model)) {
      const g2T2i = resolveG2T2IPath(model, payload.nine_grid_agent);
      console.log("[canvas-image/runninghub-g2-t2i]", {
        model,
        g2_path: g2T2i,
        resolution: image_size,
        aspect_ratio,
      });
      const upstreamUrl = await runStoryboardRunningHubG2TextJob({
        onUpstreamTaskId,
        prompt,
        image_size: gpt2ImageSizeFromPayload(payload),
        aspect_ratio,
        quality: payload.quality,
        projectRoot: deps.projectRoot,
        pathOverride: g2T2i,
      });
      const localUrl = await deps.persistImage(upstreamUrl, persistMeta);
      return { images: [localUrl], url: localUrl };
    }
    const nano21 = isNanoBanana21Model(model);
    const nano2 = !nano21 && isNanoBanana2Model(model);
    const nanoT2i = nano21 ? getNanoBanana21T2IPath() : nano2 ? getNanoBanana2T2IPath() : undefined;
    const nanoI2i = nano21 ? getNanoBanana21I2IPath() : nano2 ? getNanoBanana2I2IPath() : undefined;
    console.log("[canvas-image/runninghub-t2i]", {
      model,
      resolution: image_size,
      aspect_ratio,
      path: nanoT2i || rhEnv.t2iPath,
    });
    const upstreamUrl = await runStoryboardRunningHubGenerateJob({
      onUpstreamTaskId,
      prompt,
      image_size,
      aspect_ratio,
      references: [],
      projectRoot: deps.projectRoot,
      pathOverride: nanoT2i,
      pathOverrideI2I: nanoI2i,
    });
    const localUrl = await deps.persistImage(upstreamUrl, persistMeta);
    return { images: [localUrl], url: localUrl };
  }

  const port = listenPort();
  const cookie = req.headers.cookie;
  const res = await fetch(`http://127.0.0.1:${port}/api/generate-image`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: String(cookie) } : {}),
    },
    body: JSON.stringify({
      scope: "storyboard",
      prompt,
      image_size,
      aspect_ratio,
      references: [],
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error === "string" ? data.error : `生图失败 (${res.status})`);
  }
  const url = typeof data.url === "string" ? data.url : "";
  if (!url) throw new Error("接口未返回图片 URL");
  return { images: [url], url };
}

async function persistImageAssets(
  nb3Result: Awaited<ReturnType<typeof pollRunningHubAssets>>,
  persistMeta: ReturnType<typeof persistMetaFromPayload>, deps: CanvasImageBridgeDeps,
) {
  const persistedImages: string[] = [];
  for (const upstreamImageUrl of nb3Result.imageUrls) {
    const localUrl = await deps.persistImage(upstreamImageUrl, persistMeta);
    if (localUrl) persistedImages.push(localUrl);
  }
  let persistedSvgUrl = "";
  if (nb3Result.svgUrl) {
    persistedSvgUrl = await deps.persistImage(nb3Result.svgUrl, persistMeta);
  }
  if (persistedImages.length === 0 && persistedSvgUrl) {
    persistedImages.push(persistedSvgUrl);
  }
  if (persistedImages.length === 0) {
    throw new Error("Nano Banana 3 未返回可保存的结果文件");
  }
  return {
    images: persistedImages,
    url: persistedImages[0],
    ...(persistedSvgUrl ? { svgUrl: persistedSvgUrl } : {}),
  };
}

// 恢复入口只查已付费任务，绝不重提。
async function resumeCanvasImage(task: CanvasImageTask, deps: CanvasImageBridgeDeps) {
  const { payload, upstreamTaskId } = task;
  if (!upstreamTaskId) throw new Error("缺少图片上游任务 ID，未自动重提");
  const model = String(payload.model || "").trim();
  const meta = persistMetaFromPayload(task.userId, payload, task.id);
  let url: string;
  if (model === "seedream-5.5") {
    const env = getLayerDecomposeEnv();
    if (!env) throw new RunningHubPollDeferred("暂时无法恢复查询");
    url = (await waitForSeedreamTask(env, upstreamTaskId)).resultUrl;
  } else {
    const env = getStoryboardImageEnv();
    if (!env) throw new RunningHubPollDeferred("暂时无法恢复查询");
    if (task.queryPath) env.queryPath = task.queryPath;
    if (isNanoBanana3Model(model)) {
      return persistImageAssets(await pollRunningHubAssets(env, upstreamTaskId, "canvas-image/recover"), meta, deps);
    }
    url = await pollRunningHubTask(env, upstreamTaskId, "canvas-image/recover");
  }
  const saved = await deps.persistImage(url, meta);
  return { images: [saved], url: saved };
}

function watchImageExpiry(deps: CanvasImageBridgeDeps, id: string, userId: string, createdAt: number) {
  scheduleRunningHubExpiry(id, createdAt, async () => {
    if (deps.db && !deps.db.open) return;
    const task = tasks.get(id);
    if (task) {
      if (task.retryPollAt) await runCanvasImageTask(task, deps);
      return;
    }
    const row = readCanvasTask<CanvasImageTask["result"]>(deps.db, id, userId);
    if (row?.taskType === "canvas-image" && ["queued", "running"].includes(row.status)) {
      await runCanvasImageTask({ ...row, payload: row.payload as CanvasOnlineImagePayload,
        created_at: row.createdAt, updated_at: row.updatedAt }, deps);
    }
  });
}

async function runCanvasImageTask(task: CanvasImageTask, deps: CanvasImageBridgeDeps, req?: Request) {
  const { payload } = task;
  tasks.setWaiting(task.id, false);
  delete task.retryPollAt;
  task.status = "running";
  task.updated_at = Date.now();
  try {
    persistImageTask(task, deps);
    const result = await withRunningHubDeadline(task.created_at, () => req
      ? executeCanvasGeneration(req, payload, deps, task)
      : resumeCanvasImage(task, deps));
    task.status = "succeeded";
    task.result = { ...result, model: String(payload.model || "") };
    task.error = "";
    task.updated_at = Date.now();
    const writeback = writeCanvasTaskResult({
      canvasId: task.canvasId,
      nodeId: task.nodeId,
      userId: task.userId,
      kind: "image",
      urls: result.images,
      svgUrl: "svgUrl" in result ? result.svgUrl : undefined,
      prompt: String(payload.prompt || ""),
      model: String(payload.model || ""),
      taskId: task.id,
      taskStartedAt: task.created_at,
    }, deps.db);
    task.canvasUpdatedAt = writeback.updatedAt || undefined;
    persistImageTask(task, deps);
  } catch (e) {
    if (e instanceof RunningHubPollDeferred && task.upstreamTaskId) {
      task.retryPollAt = Math.min(Date.now() + 30_000, runningHubDeadline(task.created_at));
      watchImageExpiry(deps, task.id, task.userId, task.created_at);
      if (deps.db) tasks.setWaiting(task.id, true);
      return;
    }
    task.status = "failed";
    task.error = e instanceof Error ? e.message : String(e);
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
    persistImageTask(task, deps);
  } finally {
    if (task.status === "succeeded" || task.status === "failed") {
      clearRunningHubExpiry(task.id);
      tasks.finish(task.id);
      // 大图与参考素材已经入账，轮询回执只需结果。
      task.payload = {};
    }
  }
}

export function registerCanvasSiteImageRoutes(app: Express, deps: CanvasImageBridgeDeps) {
  const gate = deps.requireGate;
  if (deps.db) initCanvasTaskLedger(deps.db);
  app.post("/api/canvas-image-tasks", ...(gate ? [gate] : []), (req, res) => {
    const payload = (req.body || {}) as CanvasOnlineImagePayload;
    const userId = req.authUser?.id || "";
    try {
      const { task: record, replay } = reserveCanvasSubmission(deps.db, userId, "canvas-image", payload,
        `canvas_img_${uuidv4().replace(/-/g, "")}`, owner => {
          // 只校验新发单，不妨碍旧槽位按原请求对账。
          if (isGptImage2(payload.model) || isGptImage25Model(payload.model)) gpt2AspectRatioFromPayload(payload);
          mediaBudget.check(owner);
        });
      const active = tasks.get(record.id);
      if (replay || active) return res.json({ task_id: record.id, status: active?.status ?? record.status });
      const task: CanvasImageTask = {
        ...record, payload, result: null, created_at: record.createdAt, updated_at: record.updatedAt,
      };
      tasks.start(task.id, task);
      void runCanvasImageTask(task, deps, req);
      res.json({ task_id: task.id, status: "queued" });
    } catch (err) {
      const status = Number((err as {status?: number}).status) || 500;
      res.status(status).json({ error: status === 500 ? "无法保存图片任务，未发起付费提交" : (err as Error).message });
    }
  });

  app.get("/api/canvas-image-tasks/:taskId", ...(gate ? [gate] : []), (req, res) => {
    const userId = req.authUser?.id || "";
    const memoryTask = tasks.get(req.params.taskId);
    let task = memoryTask?.userId === userId
      ? memoryTask
      : readCanvasTask<CanvasImageTask["result"]>(deps.db, req.params.taskId, userId);
    if (!task || ("taskType" in task && task.taskType !== "canvas-image")) {
      return res.status(404).json({
        error: "画布任务不存在，可能服务已重启或任务已过期",
        status: "failed",
      });
    }
    if (!memoryTask && "taskType" in task && task.upstreamTaskId && ["queued", "running"].includes(task.status)) {
      const recovered: CanvasImageTask = { ...task, payload: task.payload as CanvasOnlineImagePayload,
        created_at: task.createdAt, updated_at: task.updatedAt };
      if (Date.now() < runningHubDeadline(task.createdAt)) {
        const slot = admitMedia(userId, res);
        if (!slot) return;
        tasks.start(task.id, recovered, slot);
      }
      task = recovered;
      void runCanvasImageTask(recovered, deps);
    } else if ("retryPollAt" in task && task.retryPollAt && Date.now() >= task.retryPollAt) {
      void runCanvasImageTask(task, deps);
    }
    return res.json({
      id: task.id,
      status: task.status,
      result: task.status === "succeeded" ? task.result : null,
      error: task.error || undefined,
      canvasUpdatedAt: "canvasUpdatedAt" in task ? task.canvasUpdatedAt : undefined,
      updated_at: "updated_at" in task ? task.updated_at : task.updatedAt,
    });
  });

  app.post("/api/online-image", ...(gate ? [gate] : []), async (req, res) => {
    const slot = admitMedia(req.authUser?.id, res);
    if (!slot) return;
    try {
      const payload = (req.body || {}) as CanvasOnlineImagePayload;
      const result = await executeCanvasGeneration(req, payload, deps);
      return res.json({
        images: result.images,
        url: result.url,
        ...(result.svgUrl ? { svgUrl: result.svgUrl } : {}),
        model: payload.model,
      });
    } catch (e) {
      const status = Number((e as { status?: unknown }).status) || 500;
      return res.status(status).json({ error: e instanceof Error ? e.message : "生图失败" });
    } finally { slot.close(); }
  });

  return async () => {
    const { db } = deps;
    if (!db) return;
    const rows = db.prepare(`SELECT task_id, user_id, upstream_query_path FROM canvas_tasks
      WHERE task_type='canvas-image' AND status IN ('running','queued') AND upstream_task_id <> '' ORDER BY rowid`
    ).all() as Array<{ task_id: string; user_id: string; upstream_query_path: string }>;
    await Promise.all(rows.map(async row => {
      if (tasks.has(row.task_id)) return;
      const saved = readCanvasTask<CanvasImageTask["result"]>(db, row.task_id, row.user_id);
      if (!saved || !["queued", "running"].includes(saved.status)) return;
      // 启动时避免全量抢占，未放行的付费记录在用户下一次 GET 继续接管。
      const expired = Date.now() >= runningHubDeadline(saved.createdAt);
      if (!expired && saved.upstreamTaskId && !mediaBudget.available(saved.userId)) {
        return watchImageExpiry(deps, saved.id, saved.userId, saved.createdAt);
      }
      const task = { ...saved, payload: saved.payload as CanvasOnlineImagePayload,
        queryPath: row.upstream_query_path, created_at: saved.createdAt, updated_at: saved.updatedAt };
      if (!expired) tasks.start(task.id, task);
      await runCanvasImageTask(task, deps);
    }));
  };
}
