import type { Express, Request, Response, RequestHandler } from "express";
import { mediaUpload, validateMediaFile } from "./mediaSafety.js";
import { resourceGuard } from "./resourceAccess.js";
import path from "path";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { v4 as uuidv4 } from "uuid";
import {
  createCanvas,
  getCanvas,
  getCanvasMeta,
  initInfiniteCanvasStore,
  listCanvases,
  listDeletedCanvases,
  patchCanvas,
  purgeCanvas,
  restoreCanvas,
  saveCanvas,
  softDeleteCanvas,
  readCanvasSnapshot,
  type CanvasAccessContext,
  type CanvasDocument,
  type CanvasPatchOp,
} from "./infiniteCanvasStore.js";
import { canvasEventBus, type CanvasRealtimeEvent } from "./canvasEventBus.js";
import { registerCanvasSiteImageRoutes } from "./canvasSiteImageBridge.js";
import { registerCanvasLlmRoutes } from "./canvasLlmBridge.js";
import { agentPlaybooks } from "../features/canvas-agent/tools/skillRegistry.js";
import { loadCustomAgentPlaybooks } from "../features/canvas-agent/core/skillAssistant.js";
import { registerCanvasAgentRoutes } from "../features/canvas-agent/server/registerCanvasAgentRoutes.js";
import { deleteCanvasAgentArtifacts } from "../features/canvas-agent/server/conversationStore.js";
import { registerCanvasBatchPosterRoutes } from "./canvasBatchPosterBridge.js";
import { registerCanvasSlotsLoopVideoRoutes } from "./canvasSlotsLoopVideoBridge.js";
import { mxShellCameraMovesInjection, registerCanvasMxShellPromptRoutes } from "./canvasMxShellPromptBridge.js";
import { registerCanvasViewpointAgentRoutes } from "./canvasViewpointAgentBridge.js";
import { registerCanvasDeepWhiteShotRoutes } from "./canvasDeepWhiteShotBridge.js";
import { registerCanvasDeepWhiteExportRoutes } from "./canvasDeepWhiteExportBridge.js";
import { registerCanvasScreenwritingRoutes } from "./canvasScreenwritingBridge.js";
import { registerCanvasPixarAdScriptRoutes } from "./canvasPixarAdScriptBridge.js";
import { registerCanvasReplicaAgentRoutes } from "./canvasReplicaAgentBridge.js";
import { registerCanvasImageRepairAgentRoutes } from "./canvasImageRepairAgentBridge.js";
import { registerCanvasVideoRoutes } from "./canvasVideoBridge.js";
import { decodeUploadFilename } from "../lib/decodeUploadFilename.js";
import { VIDEO_MODELS } from "../lib/videoModelCapabilities.js";
import { publicMediaPrices } from "../features/canvas-agent/core/mediaPricing.js";
import {
  deleteUserWorkflowTemplate,
  getWorkflowTemplate,
  initCanvasWorkflowTemplatesStore,
  listWorkflowTemplates,
  saveUserWorkflowTemplate,
} from "./canvasWorkflowTemplates.js";
import {
  addAssetItem,
  addAssetItemFromBuffer,
  createAssetCategory,
  deleteAssetCategory,
  deleteAssetItem,
  duplicateAssetCategory,
  getAssetLibrary,
  initAssetLibraryStore,
  moveAssetItem,
  renameAssetCategory,
  renameAssetItem,
} from "./assetLibraryStore.js";
import {
  addCanvasToCollection,
  createCanvasCollection,
  deleteCanvasCollection,
  initCanvasCollectionsStore,
  listCanvasCollections,
  pruneCanvasFromAllCollections,
  removeCanvasFromCollection,
  updateCanvasCollection,
} from "./canvasCollectionsStore.js";
import { requireSiteGate } from "./siteAccessGate.js";
import {
  isOssEnabled,
  mapUploadsPathToKey,
  uploadBufferToOss,
  uploadsAssetExists,
} from "./ossStore.js";
import { ensureGalleryThumbnail, recordCanvasGeneration, recordFileOwnership } from "./canvasGenerations.js";
import {
  listRunningHubApiKeysForClient,
  listRunningHubAppsForConfig,
  listRunningHubWorkflowsForConfig,
  registerRunningHubWorkflowRoutes,
} from "./runningHubWorkflows.js";
import type Database from "better-sqlite3";
import { registerCanvasTaskLedgerRoutes } from "./canvasTaskLedger.js";
import { exportCanvasTimeline } from "./timelineExport.js";
import { transcribeCanvasTimeline, type Transcriber } from "./audioTranscription.js";
import { eraseVideoSubtitles, type EraseRuntime } from "./runninghubSubtitleErase.js";
import { generateSeedAudio15, type AudioRuntime } from "./runninghubAudio.js";

export const canvasMediaUpload: RequestHandler[] = [mediaUpload("files")];

// 计划在存储和 Agent 侧为 text。旧画布引擎只为 prompt 提供可编辑的文本卡。
export function planNodeForCanvas<T>(value: T, saving = false): T {
  const node = value as Record<string, unknown>;
  if (node?.planNode !== true || node.type !== (saving ? 'prompt' : 'text')) return value;
  return { ...value, type:saving ? 'text' : 'prompt' };
}

function canvasForClient(canvas?: CanvasDocument) {
  return canvas && { ...canvas, nodes: canvas.nodes.map(n => planNodeForCanvas(n)) };
}

// PATCH 可以只带 type，标识须从所属画布或本批较早的写入继承，不能转换普通 prompt。
function planOpsForStorage(ops: CanvasPatchOp[], id: string, ctx: CanvasAccessContext | null) {
  const flags = new Map<string, boolean>();
  let stored: Set<string> | undefined;
  return ops.map(op => {
    if (op?.op === 'remove_node') flags.set(String(op.nodeId).trim(), false);
    if (op?.op !== 'upsert_node' && op?.op !== 'patch_node') return op;
    const fields = op.op === 'upsert_node' ? op.node : op.patch;
    if (!fields || typeof fields !== 'object') return op;
    const key = String(op.op === 'upsert_node' ? fields.id : op.nodeId).trim();
    if (Object.hasOwn(fields, 'planNode')) flags.set(key, fields.planNode === true);
    if (fields.type !== 'prompt') return op;
    if (!flags.has(key)) {
      stored ??= new Set((readCanvasSnapshot(id, false, ctx).nodes as Record<string, unknown>[])
        .filter(n => n?.planNode === true).map(n => String(n.id)));
      flags.set(key, stored.has(key));
    }
    if (!flags.get(key)) return op;
    const node = planNodeForCanvas({ ...fields, planNode: true }, true);
    return op.op === 'upsert_node' ? { ...op, node } : { ...op, patch: node };
  });
}

function canvasError(res: Response, err: unknown, fallback = "操作失败") {
  const e = err as Error & { status?: number; canvas?: CanvasDocument; updated_at?: number };
  if (e.status === 409) {
    return res.status(409).json({
      detail: {
        message: e.message,
        canvas: canvasForClient(e.canvas),
        updated_at: e.updated_at,
      },
    });
  }
  const msg = e?.message || fallback;
  const code =
    e.status === 403 ? 403 : e.status === 401 ? 401 : /不存在/.test(msg) ? 404 : 400;
  return res.status(code).json({ error: msg, detail: msg });
}

function canvasAccessCtx(req: Request): CanvasAccessContext | null {
  const u = req.authUser;
  if (!u) return null;
  return { userId: u.id, isAdmin: u.role === "admin" };
}

export type PersistImageMeta = { userId?: string };

export type InfiniteCanvasRouteDeps = {
  persistImage: (url: string, meta?: PersistImageMeta) => Promise<string>;
  /** 与生图/LLM 共用的登录 Cookie 校验；缺省 requireSiteGate（仅独立画布服务） */
  requireGate?: RequestHandler;
  /** RH 工作流/应用配置管理：仅管理员 */
  requireAdmin?: RequestHandler;
  db?: InstanceType<typeof Database>;
};

function readPromptFile(relativePath: string, baseDir: string): string {
  try {
    const full = path.join(baseDir, relativePath);
    return readFileSync(full, "utf8");
  } catch (e) {
    return "";
  }
}

export function readRegisteredPlaybookText(projectRoot: string, playbookId: string): string {
  const id = String(playbookId || "").trim();
  const item = agentPlaybooks.find((entry) => entry.id === id);
  if (!item) return "";
  return readPromptFile(item.path, projectRoot).trim();
}

/** 自定义技能由 skill_assistant 落盘，只在 load_skill 时读正文。 */
export function readCustomSkillText(projectRoot: string, skillId: string, userId?: string): string {
  const item = loadCustomAgentPlaybooks(projectRoot, userId).find((entry) => entry.id === String(skillId || '').trim());
  return item ? readPromptFile(item.path, projectRoot).trim() : '';
}

// 正文先读完。词典是后接的基础设施，不写进 md，也不占正文上限。
export function readPlaybookKnowledge(projectRoot: string, playbookId: string): string {  const item = agentPlaybooks.find((entry) => entry.id === String(playbookId || "").trim());
  if (!item) return "";
  const files = item.knowledgeFiles?.length
    ? item.knowledgeFiles.filter((entry) => entry.needsRead !== true).map((entry) => ({ path: entry.path, use: entry.use }))
    : item.knowledgePath
      ? [{ path: item.knowledgePath, use: 'prompt' }]
      : [];
  return files
    .map((entry) => {
      const text = readPromptFile(entry.path, projectRoot).trim();
      if (!text) return "";
      // 段标签：选择器按 use 选，不按「是不是 video 轮」猜。
      return `<!-- knowledge-file: ${entry.path}; use=${entry.use} -->\n${text}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

export function readPlaybookSkillFile(projectRoot: string, playbookId: string, fileInput: string): string {
  const item = agentPlaybooks.find((entry) => entry.id === String(playbookId || "").trim());
  const paths = item?.knowledgeFiles?.length
    ? item.knowledgeFiles.map((entry) => entry.path)
    : item?.knowledgePath
      ? [item.knowledgePath]
      : [];
  const file = String(fileInput || "").trim();
  if (!file || file.includes("..") || path.isAbsolute(file)) {
    throw new Error("read_skill_file 的路径不合法：只接受主规范列出的 relative_path。");
  }
  const target = paths.find((entry) => (
    entry === file
    || path.basename(entry) === file
    || entry.endsWith(`/${file}`)
    || entry.endsWith(file)
  ));
  if (!target) {
    const legal = paths.map((entry) => path.basename(entry)).join("、") || "（当前技能没有知识文件）";
    throw new Error(`read_skill_file 的文件不合法：${file || "（空）"}。合法值：${legal}。请传加载表里的文件名。`);
  }
  const body = readPromptFile(target, projectRoot).trim();
  if (!body) throw new Error(`知识文件为空：${path.basename(target)}。先补内容再读。`);
  return body;
}

// 骨架按需：有 playbookId 才拼。制作编排是三条 skill 共用的中间层，同一条件加载。
// 现在只给真正有 videoShape 的制作技能拼接，普通提示词技能只返回自己的主正文。
export function readPlaybookForAgent(projectRoot: string, playbookId: string): string {
  const skeleton = readRegisteredPlaybookText(projectRoot, playbookId);
  if (!skeleton) return "";
  const playbook = agentPlaybooks.find((entry) => entry.id === String(playbookId || "").trim());
  const orchestration = playbook?.videoShape
    ? readPromptFile("prompts/production-orchestration.md", projectRoot).trim()
    : "";
  const isSelfCheckRuntime = process.argv.some((arg) => arg.includes("check.ts"));
  const inputs = playbookId === "canvas-combat-fx" && !isSelfCheckRuntime
    ? readPromptFile("prompts/playbook_combat_fx.inputs.md", projectRoot).trim()
    : "";
  return [orchestration, skeleton, inputs].filter(Boolean).join("\n\n");
}

export function registerSubtitleEraseRoute(
  app: Express, projectRoot: string, db: InstanceType<typeof Database>, gate: RequestHandler, runtime?: EraseRuntime,
) {
  app.post("/api/canvases/:id/video/erase-subtitles", gate, async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) return res.status(401).json({ error: "请先登录" });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", cancel);
    res.set("Cache-Control", "private, no-store");
    try {
      const result = await eraseVideoSubtitles(req.body, {
        projectRoot, canvasId: req.params.id, access: { db, userId, signal: controller.signal },
      }, runtime);
      if (!controller.signal.aborted) res.status(result.configured ? 200 : 503).json(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      const e = error as Error & { status?: number };
      if (e.status && [400, 403, 404, 502, 504].includes(e.status)) return res.status(e.status).json({ error: e.message });
      if (["画布不存在", "画布已在回收站", "无效的画布 ID"].includes(e.message)) return res.status(404).json({ error: "画布不存在" });
      res.status(502).json({ error: "字幕擦除失败，请核查上游任务及费用，未自动重提" });
    } finally {
      res.off("close", cancel);
    }
  });
}

export function registerCanvasAudioRoute(
  app: Express, projectRoot: string, db: InstanceType<typeof Database>, gate: RequestHandler, runtime?: AudioRuntime,
) {
  app.post("/api/canvases/:id/audio/generate", gate, async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) return res.status(401).json({ error: "请先登录" });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", cancel);
    res.set("Cache-Control", "private, no-store");
    try {
      const result = await generateSeedAudio15(req.body, {
        projectRoot, canvasId: req.params.id, access: { db, userId, signal: controller.signal },
      }, runtime);
      if (!controller.signal.aborted) res.status(result.configured ? 200 : 503).json(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      const e = error as Error & { status?: number };
      if (e.status && [400, 403, 502].includes(e.status)) return res.status(e.status).json({ error: e.message });
      if (["画布不存在", "画布已在回收站", "无效的画布 ID"].includes(e.message)) return res.status(404).json({ error: "画布不存在" });
      res.status(502).json({ error: "音频生成失败，请核查上游任务及费用" });
    } finally {
      res.off("close", cancel);
    }
  });
}

export function registerTimelineExportRoute(
  app: Express, projectRoot: string, db: InstanceType<typeof Database>, gate: RequestHandler,
  transcribe?: Transcriber | null,
) {
  app.post("/api/canvases/:id/timelines/:nodeId/transcribe", gate, async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) return res.status(401).json({ error: "请先登录" });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", cancel);
    res.set("Cache-Control", "private, no-store");
    try {
      const result = await transcribeCanvasTimeline({
        projectRoot, canvasId: req.params.id, projectId: req.params.nodeId,
        expectedRevision: req.body?.expectedRevision, expectedVideoDigest: req.body?.expectedVideoDigest,
        clipId: req.body?.clipId, access: { db, userId, signal: controller.signal },
      }, transcribe);
      if (!result.configured) return res.status(503).json({ ...result, error: "尚未配置 ASR 转写服务，可继续手动添加字幕。" });
      res.json(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      const e = error as Error & { status?: number };
      if (e.status && [400, 403, 404, 409, 413, 422, 429, 502, 504].includes(e.status)) {
        return res.status(e.status).json({ error: e.message });
      }
      if (e.message === "画布不存在" || e.message === "画布已在回收站") return res.status(404).json({ error: e.message });
      res.status(400).json({ error: "音频分析失败，请检查工程参数与素材" });
    } finally {
      res.off("close", cancel);
    }
  });
  app.post("/api/canvases/:id/timelines/:nodeId/export", gate, async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) return res.status(401).json({ error: "请先登录" });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", cancel);
    try {
      const receipt = await exportCanvasTimeline({
        projectRoot, canvasId: req.params.id, projectId: req.params.nodeId,
        expectedRevision: req.body?.expectedRevision,
        access: { db, userId, signal: controller.signal },
      });
      res.json(receipt);
    } catch (error) {
      if (controller.signal.aborted) return;
      const e = error as Error & { status?: number };
      if (e.status === 409) return canvasError(res, e);
      if (e.status && [400, 403, 404, 429].includes(e.status)) return res.status(e.status).json({ error: e.message });
      if (e.message === "画布不存在" || e.message === "画布已在回收站") return res.status(404).json({ error: e.message });
      // FFmpeg 诊断信息包含服务器文件路径，不直接透传。
      res.status(400).json({ error: "剪辑导出失败，请检查工程参数与素材" });
    } finally {
      res.off("close", cancel);
    }
  });
}

export function registerInfiniteCanvasRoutes(
  app: Express,
  projectRoot: string,
  deps?: InfiniteCanvasRouteDeps
) {
  initInfiniteCanvasStore(projectRoot, deps?.db);
  initCanvasWorkflowTemplatesStore(projectRoot);
  initCanvasCollectionsStore(projectRoot);
  initAssetLibraryStore(projectRoot);
  const auth = deps?.requireGate ?? requireSiteGate;
  const gate: RequestHandler = (req, res, next) => auth(req, res, (error) => {
    if (error || !deps?.db) return next(error);
    return resourceGuard(deps.db)(req, res, next);
  });
  // multipart 的字段在上传中间件完成后才可见。
  const checkForm: RequestHandler = (req, res, next) => deps?.db ? resourceGuard(deps.db)(req, res, next) : next();
  if (deps?.db) registerCanvasTaskLedgerRoutes(app, deps.db, gate);
  if (deps?.db) registerTimelineExportRoute(app, projectRoot, deps.db, gate);
  if (deps?.db) registerCanvasAudioRoute(app, projectRoot, deps.db, gate);
  if (deps?.db) registerSubtitleEraseRoute(app, projectRoot, deps.db, gate);
  console.log(
    "[infinite-canvas] routes ready: /api/canvases, /api/canvas-collections, /api/asset-library, /api/canvas-workflow-templates, /api/config (login required)"
  );
  const uploadsDir = path.join(projectRoot, "public", "uploads", "canvas");
  mkdirSync(uploadsDir, { recursive: true });

  app.get("/api/canvases", gate, (req, res) => {
    res.json({ canvases: listCanvases(canvasAccessCtx(req)) });
  });

  app.get("/api/canvases/trash", gate, (req, res) => {
    res.json({ canvases: listDeletedCanvases(canvasAccessCtx(req)), retention_days: 30 });
  });

  app.post("/api/canvases", gate, (req, res) => {
    try {
      const body = req.body || {};
      const canvas = createCanvas(
        {
          title: body.title,
          icon: body.icon,
          kind: body.kind,
        },
        canvasAccessCtx(req)
      );
      res.json({ canvas: canvasForClient(canvas) });
    } catch (err) {
      canvasError(res, err, "创建画布失败");
    }
  });

  app.get("/api/canvases/:id/meta", gate, (req, res) => {
    try {
      res.json(getCanvasMeta(req.params.id, canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err);
    }
  });

  app.get("/api/canvases/:id/events", gate, (req, res) => {
    let meta: ReturnType<typeof getCanvasMeta>;
    try {
      meta = getCanvasMeta(req.params.id, canvasAccessCtx(req));
    } catch (err) {
      canvasError(res, err);
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let closed = false;
    let sentMaxSeq = 0;
    const flush = () => {
      (res as Response & { flush?: () => void }).flush?.();
    };
    const writeEvent = (event: CanvasRealtimeEvent) => {
      if (closed || res.writableEnded) return;
      res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({...event, nodes:event.nodes.map(n => planNodeForCanvas(n))})}\n\n`);
      flush();
    };

    res.write(": connected\n\n");
    flush();

    const rawLastId = req.get("Last-Event-ID") ?? req.query.lastEventId;
    const parsedLastSeq = rawLastId !== undefined ? Number(String(rawLastId).trim()) : NaN;
    if (Number.isInteger(parsedLastSeq) && parsedLastSeq >= 0) {
      for (const missed of canvasEventBus.replaySince(meta.id, parsedLastSeq)) {
        if (missed.seq > sentMaxSeq) sentMaxSeq = missed.seq;
        writeEvent(missed);
      }
    }

    const unsubscribe = canvasEventBus.subscribe(meta.id, (event) => {
      if (event.seq <= sentMaxSeq) return;
      sentMaxSeq = event.seq;
      writeEvent(event);
    });
    const unsubscribeActivity = canvasEventBus.subscribeActivity(meta.id, (activity) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${activity.type}\ndata: ${JSON.stringify(activity)}\n\n`);
      flush();
    });

    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      res.write(": heartbeat\n\n");
      flush();
    }, 25_000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeActivity();
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  });

  app.get("/api/canvases/:id", gate, (req, res) => {
    try {
      const canvas = getCanvas(req.params.id, false, canvasAccessCtx(req));
      res.json({ canvas: canvasForClient(canvas) });
    } catch (err) {
      canvasError(res, err);
    }
  });

  app.put("/api/canvases/:id", gate, (req, res) => {
    try {
      const body = req.body || {};
      const canvas = saveCanvas(
        req.params.id,
        {
          title: body.title,
          icon: body.icon,
          nodes: Array.isArray(body.nodes) ? body.nodes.map((node:unknown) => planNodeForCanvas(node, true)) : body.nodes,
          connections: body.connections,
          viewport: body.viewport,
          logs: body.logs,
          settings: body.settings,
          base_updated_at: body.base_updated_at,
          allow_empty_nodes: body.allow_empty_nodes === true,
          intentional_delete: body.intentional_delete === true,
        },
        canvasAccessCtx(req)
      );
      res.json({ canvas: canvasForClient(canvas) });
    } catch (err) {
      canvasError(res, err, "保存画布失败");
    }
  });

  app.patch("/api/canvases/:id/patch", gate, (req, res) => {
    try {
      const ops = Array.isArray(req.body?.ops) ? req.body.ops : [];
      const ctx = canvasAccessCtx(req);
      const result = patchCanvas(req.params.id, planOpsForStorage(ops, req.params.id, ctx), ctx);
      res.json({ canvas: canvasForClient(result.canvas), updated_at: result.updated_at });
    } catch (err) {
      canvasError(res, err, "更新画布失败");
    }
  });

  app.delete("/api/canvases/:id", gate, (req, res) => {
    try {
      const result = softDeleteCanvas(req.params.id, canvasAccessCtx(req));
      pruneCanvasFromAllCollections(req.params.id, canvasAccessCtx(req));
      res.json(result);
    } catch (err) {
      canvasError(res, err);
    }
  });

  app.post("/api/canvases/:id/restore", gate, (req, res) => {
    try {
      res.json({ canvas: canvasForClient(restoreCanvas(req.params.id, canvasAccessCtx(req))) });
    } catch (err) {
      canvasError(res, err);
    }
  });

  app.delete("/api/canvases/:id/purge", gate, (req, res) => {
    try {
      const result = purgeCanvas(req.params.id, canvasAccessCtx(req));
      pruneCanvasFromAllCollections(req.params.id, canvasAccessCtx(req));
      // 画布文件删了，Agent 会话留着就是孤儿。软删除不在这儿删：画布还能恢复。
      if (deps?.db) deleteCanvasAgentArtifacts(deps.db, req.params.id);
      res.json(result);
    } catch (err) {
      canvasError(res, err);
    }
  });

  app.get("/api/canvas-collections", gate, (req, res) => {
    try {
      res.json({ collections: listCanvasCollections(canvasAccessCtx(req)) });
    } catch (err) {
      canvasError(res, err, "加载合集失败");
    }
  });

  app.post("/api/canvas-collections", gate, (req, res) => {
    try {
      const body = req.body || {};
      const collection = createCanvasCollection(
        { name: body.name, canvas_ids: body.canvas_ids },
        canvasAccessCtx(req)
      );
      res.status(201).json({ collection });
    } catch (err) {
      canvasError(res, err, "创建合集失败");
    }
  });

  app.patch("/api/canvas-collections/:id", gate, (req, res) => {
    try {
      const body = req.body || {};
      const collection = updateCanvasCollection(
        req.params.id,
        { name: body.name, canvas_ids: body.canvas_ids },
        canvasAccessCtx(req)
      );
      res.json({ collection });
    } catch (err) {
      canvasError(res, err, "更新合集失败");
    }
  });

  app.delete("/api/canvas-collections/:id", gate, (req, res) => {
    try {
      res.json(deleteCanvasCollection(req.params.id, canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err, "删除合集失败");
    }
  });

  app.post("/api/canvas-collections/:id/canvases", gate, (req, res) => {
    try {
      const canvasId = String((req.body || {}).canvas_id || "");
      const collection = addCanvasToCollection(req.params.id, canvasId, canvasAccessCtx(req));
      res.json({ collection });
    } catch (err) {
      canvasError(res, err, "加入合集失败");
    }
  });

  app.delete("/api/canvas-collections/:id/canvases/:canvasId", gate, (req, res) => {
    try {
      const collection = removeCanvasFromCollection(
        req.params.id,
        req.params.canvasId,
        canvasAccessCtx(req)
      );
      res.json({ collection });
    } catch (err) {
      canvasError(res, err, "移出合集失败");
    }
  });

  app.get("/api/asset-library", gate, (req, res) => {
    try {
      res.json({ library: getAssetLibrary(canvasAccessCtx(req)) });
    } catch (err) {
      canvasError(res, err, "加载素材库失败");
    }
  });

  app.post("/api/asset-library/categories", gate, (req, res) => {
    try {
      const body = req.body || {};
      const parentId = body.parent_id == null || body.parent_id === "" ? null : String(body.parent_id);
      res.json(createAssetCategory(String(body.name || "新建文件夹"), canvasAccessCtx(req), parentId));
    } catch (err) {
      canvasError(res, err, "创建文件夹失败");
    }
  });

  app.patch("/api/asset-library/categories/:id", gate, (req, res) => {
    try {
      const body = req.body || {};
      res.json(renameAssetCategory(req.params.id, String(body.name || ""), canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err, "重命名文件夹失败");
    }
  });

  app.delete("/api/asset-library/categories/:id", gate, (req, res) => {
    try {
      res.json(deleteAssetCategory(req.params.id, canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err, "删除文件夹失败");
    }
  });

  app.post("/api/asset-library/categories/:id/duplicate", gate, (req, res) => {
    try {
      res.json(duplicateAssetCategory(req.params.id, canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err, "复制文件夹失败");
    }
  });

  app.post("/api/asset-library/items", gate, async (req, res) => {
    try {
      const body = req.body || {};
      res.json(
        await addAssetItem(
          {
            category_id: String(body.category_id || ""),
            url: String(body.url || ""),
            name: body.name ? String(body.name) : undefined,
          },
          canvasAccessCtx(req)
        )
      );
    } catch (err) {
      canvasError(res, err, "添加素材失败");
    }
  });

  app.post("/api/asset-library/upload", gate, mediaUpload("file", true), async (req, res) => {
    try {
      const file = req.file;
      if (!file?.buffer?.length) return res.status(400).json({ error: "缺少文件" });
      const categoryId = String(req.body?.category_id || "");
      res.json(
        await addAssetItemFromBuffer(
          {
            category_id: categoryId,
            buffer: file.buffer,
            filename: decodeUploadFilename(file.originalname),
            mime: file.mimetype,
          },
          canvasAccessCtx(req)
        )
      );
    } catch (err) {
      canvasError(res, err, "上传素材失败");
    }
  });

  app.patch("/api/asset-library/items/:id", gate, (req, res) => {
    try {
      const body = req.body || {};
      if (body.category_id) {
        res.json(moveAssetItem(req.params.id, String(body.category_id), canvasAccessCtx(req)));
        return;
      }
      res.json(renameAssetItem(req.params.id, String(body.name || ""), canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err, "更新素材失败");
    }
  });

  app.delete("/api/asset-library/items/:id", gate, (req, res) => {
    try {
      res.json(deleteAssetItem(req.params.id, canvasAccessCtx(req)));
    } catch (err) {
      canvasError(res, err, "删除素材失败");
    }
  });

  app.get("/api/canvas-workflow-templates", gate, (_req, res) => {
    res.json({ templates: listWorkflowTemplates(_req.authUser?.id || '') });
  });

  app.get("/api/canvas-workflow-templates/:id", gate, (req, res) => {
    try {
      res.json({ template: getWorkflowTemplate(req.params.id, req.authUser?.id || '') });
    } catch (err) {
      canvasError(res, err);
    }
  });

  app.post("/api/canvas-workflow-templates", gate, (req, res) => {
    try {
      const template = saveUserWorkflowTemplate(req.body || {}, req.authUser?.id || '');
      res.json({ template });
    } catch (err) {
      canvasError(res, err, "保存工作流模板失败");
    }
  });

  app.delete("/api/canvas-workflow-templates/:id", gate, (req, res) => {
    try {
      res.json(deleteUserWorkflowTemplate(req.params.id, req.authUser?.id || ''));
    } catch (err) {
      canvasError(res, err);
    }
  });

  /** 画布 API 生成：与主页图片编辑（编辑模式 / GPT 编辑）同一套 /api/edit-image + RunningHub */
  const recoverImages = registerCanvasSiteImageRoutes(app, {
    projectRoot, persistImage: deps?.persistImage ?? (async (url) => url),
    requireGate: gate, db: deps?.db,
  });

  registerCanvasLlmRoutes(app, projectRoot, gate);
  registerCanvasAgentRoutes(app, gate, deps?.db, (playbookId) => readPlaybookForAgent(projectRoot, playbookId), (playbookId) => readPlaybookKnowledge(projectRoot, playbookId), (playbookId, file) => readPlaybookSkillFile(projectRoot, playbookId, file));
  const recoverInterruptedCanvasTasks = registerCanvasVideoRoutes(app, {
    projectRoot,
    requireGate: gate,
    db: deps?.db,
    onFramePersisted: (url, owner) => { if (owner && deps?.db) recordFileOwnership(deps.db, url, owner); },
    onPersisted: (localUrl, userId, meta) => {
      if (!userId || !deps?.db) return;
      recordFileOwnership(deps.db, localUrl, userId);
      recordCanvasGeneration(deps.db, {
        userId,
        thumbnailPath: localUrl,
        prompt: meta?.prompt || "",
        model: meta?.model || "hailuo-h3",
        params: {
          media_kind: "video",
          duration: meta?.duration,
          aspect_ratio: meta?.aspect_ratio,
          resolution: meta?.resolution,
        },
      });
    },
  });
  registerCanvasBatchPosterRoutes(app, projectRoot, gate);
  registerCanvasSlotsLoopVideoRoutes(app, projectRoot, gate);
  registerCanvasMxShellPromptRoutes(app, projectRoot, gate);
  registerCanvasDeepWhiteShotRoutes(app, projectRoot, gate);
  registerCanvasDeepWhiteExportRoutes(app, projectRoot, gate);
  registerCanvasScreenwritingRoutes(app, projectRoot, gate);
  registerCanvasViewpointAgentRoutes(app, projectRoot, gate);
  registerCanvasPixarAdScriptRoutes(app, projectRoot, gate);
  registerRunningHubWorkflowRoutes(app, {
    projectRoot, db: deps?.db,
    requireGate: gate,
    requireAdmin: deps?.requireAdmin,
  });

  const agentMedia = { projectRoot, db: deps?.db, persistImage: deps?.persistImage ?? (async (url: string) => url), requireGate: gate };
  registerCanvasReplicaAgentRoutes(app, agentMedia);
  registerCanvasImageRepairAgentRoutes(app, agentMedia);

  /** 画布前端 loadConfig（模型列表与 .env 一致） */
  app.get("/api/config", gate, (req, res) => {
    const defaultImage = (process.env.IMAGE_MODEL || "nano-banana-pro-稳定").trim();
    const editModel = (process.env.IMAGE_EDIT_MODEL || "").trim();
    const imageModels = Array.from(
      new Set([
        defaultImage,
        editModel,
        "gpt-image-2",
        "gpt-image-2-稳定",
        "gpt-image-2.5",
        "nano-banana-pro",
        "nano-banana-pro-稳定",
        "nano-banana-2",
        "nano-banana-2.1",
        "nano-banana-3",
        "midjourneyV8.1",
        "niji7",
      ].filter(Boolean))
    );
    if (req.query.fields === "media_pricing") {
      res.set("Cache-Control", "private, no-store");
      return res.json({ media_pricing: publicMediaPrices([...imageModels, ...VIDEO_MODELS.map(m => m.id)]) });
    }
    const chatModels = Array.from(
      new Set(
        [
          (process.env.TEXT_MODEL || "").trim(),
          "gemini-3.5-flash",
          "glm-5.1",
          "gemini-3.1-pro-preview",
          "gemini-1.5-pro-preview-05-08",
          "gpt-4o-mini",
        ].filter(Boolean)
      )
    );
    const videoModels = VIDEO_MODELS.map(m => m.id);
    res.json({
      base_url: process.env.THIRD_PARTY_API_BASE || "",
      chat_model: chatModels[0],
      image_model: imageModels[0],
      chat_models: chatModels,
      image_models: imageModels,
      video_models: videoModels,
      video_capabilities: VIDEO_MODELS,
      api_providers: [
        {
          id: "runninghub",
          name: "RunningHub",
          label: "RunningHub",
          image_models: imageModels,
          video_models: videoModels,
          has_key: Boolean((process.env.RUNNINGHUB_API_KEY || process.env.STORYBOARD_IMAGE_API_KEY || "").trim()),
          has_wallet_key: Boolean((process.env.RUNNINGHUB_WALLET_API_KEY || "").trim()),
          // 仅 id + 显示名；密钥正文不下发前端
          rh_api_keys: listRunningHubApiKeysForClient(),
          rh_apps: listRunningHubAppsForConfig(),
          rh_workflows: listRunningHubWorkflowsForConfig(),
        },
      ],
      has_api_key: Boolean(
        process.env.STORYBOARD_IMAGE_API_KEY?.trim() || process.env.THIRD_PARTY_API_KEY?.trim()
      ),
      ms_chat_models: [],
      has_ms_key: false,
    });
  });

  app.post("/api/canvas-assets/check", gate, async (req, res) => {
    const urls: string[] = Array.isArray(req.body?.urls) ? req.body.urls : [];
    const exists: Record<string, boolean> = {};
    for (const url of urls.slice(0, 3000)) {
      const text = String(url || "").trim();
      if (!text) continue;
      if (text.startsWith("/uploads/")) {
        exists[text] = await uploadsAssetExists(projectRoot, text);
      } else {
        exists[text] = true;
      }
    }
    res.json({ exists });
  });

  app.post("/api/ai/upload", gate, ...canvasMediaUpload, async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    const uploaded: { url: string; name: string; kind: string }[] = [];
    const userId = req.authUser?.id;
    for (const file of files) {
      if (!file?.buffer?.length) continue;
      const displayName = decodeUploadFilename(file.originalname) || "";
      const { kind, ext, mime } = validateMediaFile(file.buffer, file.originalname, file.mimetype)!;
      const filename = `canvas_${uuidv4().replace(/-/g, "").slice(0, 12)}${ext}`;
      const url = `/uploads/canvas/${filename}`;
      const abs = path.join(uploadsDir, filename);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, file.buffer);
      if (userId && deps?.db) recordFileOwnership(deps.db, url, userId);
      if (isOssEnabled()) {
        const ossBuf = file.buffer;
        const ossMime = file.mimetype || mime;
        const ossMeta = userId ? { owner: userId } : undefined;
        void uploadBufferToOss({
          key: mapUploadsPathToKey(url),
          buffer: ossBuf,
          mime: ossMime,
          meta: ossMeta,
        }).catch((e) => {
          console.warn("[ai/upload] OSS 上传失败，保留本地", mapUploadsPathToKey(url), (e as Error)?.message);
        });
      }
      if (kind === "image") {
        void ensureGalleryThumbnail(projectRoot, url).then(thumb => {
          if (userId && deps?.db) recordFileOwnership(deps.db, thumb, userId);
        }).catch((e) => {
          console.warn("[ai/upload] thumb 失败", (e as Error)?.message);
        });
      }
      uploaded.push({
        url,
        name: displayName || filename,
        kind,
      });
    }
    res.json({ files: uploaded });
  });

  /** 框选重绘：仅贴选区 + 同管道对比底图（避免 JPEG vs canvas-PNG 框外假偏移） */
  app.post(
    "/api/canvas/box-repaint-composite",
    gate,
    mediaUpload("patch", true, 40 * 1024 * 1024), checkForm,
    async (req, res) => {
      try {
        if (!deps?.persistImage) {
          res.status(500).json({ error: "persistImage 未配置" });
          return;
        }
        const sourceUrl = String(req.body?.sourceUrl || "").trim();
        if (!sourceUrl) {
          res.status(400).json({ error: "缺少 sourceUrl" });
          return;
        }
        let box: { x: number; y: number; w: number; h: number };
        try {
          box = typeof req.body?.box === "string" ? JSON.parse(req.body.box) : req.body?.box;
        } catch {
          res.status(400).json({ error: "box 无效" });
          return;
        }
        if (!box || !(box.w > 0) || !(box.h > 0)) {
          res.status(400).json({ error: "box 无效" });
          return;
        }
        const patchFile = req.file;
        if (!patchFile?.buffer?.length) {
          res.status(400).json({ error: "缺少 patch PNG" });
          return;
        }
        const { compositeBoxRepaintPatch } = await import("./boxRepaintComposite.js");
        const composed = await compositeBoxRepaintPatch({
          projectRoot,
          sourceUrl,
          patchPng: patchFile.buffer,
          box,
        });
        const userId = req.authUser?.id;
        const [url, compareUrl] = await Promise.all([
          deps.persistImage(`data:image/png;base64,${composed.resultPng.toString("base64")}`, {
            userId,
          }),
          deps.persistImage(`data:image/png;base64,${composed.comparePng.toString("base64")}`, {
            userId,
          }),
        ]);
        res.json({
          url,
          compareUrl,
          width: composed.width,
          height: composed.height,
          box: composed.box,
        });
      } catch (err) {
        console.warn("[box-repaint-composite]", err);
        canvasError(res, err, "框选贴回失败");
      }
    }
  );

  /** 蒙版等：原图同管道 PNG 底图，供灯箱对比（消 JPEG↔结果 PNG 假偏移） */
  app.post("/api/canvas/edit-compare-baseline", gate, async (req, res) => {
    try {
      if (!deps?.persistImage) {
        res.status(500).json({ error: "persistImage 未配置" });
        return;
      }
      const sourceUrl = String(req.body?.sourceUrl || "").trim();
      if (!sourceUrl) {
        res.status(400).json({ error: "缺少 sourceUrl" });
        return;
      }
      const { encodeEditCompareBaseline } = await import("./boxRepaintComposite.js");
      const encoded = await encodeEditCompareBaseline({ projectRoot, sourceUrl });
      const userId = req.authUser?.id;
      const compareUrl = await deps.persistImage(
        `data:image/png;base64,${encoded.comparePng.toString("base64")}`,
        { userId }
      );
      res.json({
        compareUrl,
        width: encoded.width,
        height: encoded.height,
      });
    } catch (err) {
      console.warn("[edit-compare-baseline]", err);
      canvasError(res, err, "对比底图生成失败");
    }
  });

  app.post("/api/canvas/novel-view-depth", gate, (req, res, next) => {
    const ct = String(req.headers["content-type"] || "");
    if (ct.includes("multipart/form-data")) return mediaUpload("image", true)(req, res, next);
    next();
  }, checkForm, async (req, res) => {
    try {
      const sourceUrl = String(req.body?.sourceUrl || "").trim();
      const fileBuf = req.file?.buffer;
      if (!sourceUrl && !fileBuf?.length) {
        res.status(400).json({ error: "缺少 sourceUrl 或 image" });
        return;
      }
      const { estimateNovelViewDepthOnServer } = await import("./novelViewDepthServer.js");
      const map = await estimateNovelViewDepthOnServer({
        projectRoot,
        sourceUrl: sourceUrl || undefined,
        imageBuffer: fileBuf,
      });
      res.json(map);
    } catch (err) {
      console.warn("[novel-view-depth]", err);
      canvasError(res, err, "深度估算失败");
    }
  });

  /** Comfy 等：尚未接入本站（视频已走 registerCanvasVideoRoutes） */
  const aiStub = (_req: Request, res: Response) => {
    res.status(501).json({
      error: "该节点 API 尚未接入本站后端，可在 .env 配置 CANVAS_API_ORIGIN 转发到原 Python 服务。",
    });
  };
  app.post("/api/generate", gate, aiStub);
  app.post("/api/upload", gate, aiStub);
  return async () => { await Promise.all([recoverInterruptedCanvasTasks(), recoverImages()]); };
}
