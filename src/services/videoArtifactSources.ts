import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { videoCapability } from '../lib/videoModelCapabilities.js';
import type { CanvasVideoPayload } from './canvasVideoBridge.js';
import { getCanvas } from './infiniteCanvasStore.js';
import { uploadsAssetExists } from './ossStore.js';

type Db = InstanceType<typeof Database>;
const day = 86_400_000;

export function initVideoSources(db: Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_artifact_sources (
      artifact_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, url TEXT NOT NULL,
      upstream_task_id TEXT NOT NULL, source_task_id TEXT NOT NULL,
      model TEXT NOT NULL, resolution TEXT NOT NULL, duration TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      upgrade_targets TEXT NOT NULL, prompt TEXT NOT NULL, aspect_ratio TEXT NOT NULL,
      UNIQUE(user_id, url)
    );
    -- Claim at queued INSERT, release on terminal status, survive worker restarts.
    CREATE UNIQUE INDEX IF NOT EXISTS active_video_upgrade ON canvas_tasks (
      user_id, json_extract(payload_json,'$.artifactId'), json_extract(payload_json,'$.resolution')
    ) WHERE task_type='canvas-video' AND status IN ('queued','running')
      AND json_extract(payload_json,'$.operation')='upgrade';
  `);
  // Only restore still-valid legacy previews from successful, server-owned task records.
  const legacy = db.prepare(`SELECT task_id, user_id, upstream_task_id, created_at, payload_json,
    json_extract(result_json,'$.url') AS url FROM canvas_tasks t
    WHERE task_type='canvas-video' AND status='succeeded' AND user_id<>'' AND upstream_task_id<>''
      AND created_at>? AND json_extract(payload_json,'$.resolution')='480p'
      AND json_extract(result_json,'$.url') LIKE '/uploads/canvas/video_%'
      AND NOT EXISTS (SELECT 1 FROM video_artifact_sources a
        WHERE a.user_id=t.user_id AND a.url=json_extract(t.result_json,'$.url'))`)
    .all(Date.now() - 14 * day) as Array<{ task_id:string; user_id:string; upstream_task_id:string;
      created_at:number; payload_json:string; url:string }>;
  for (const row of legacy) {
    const payload = JSON.parse(row.payload_json);
    const policy = videoCapability(payload.model)?.previewUpgrade;
    if (policy && row.created_at + policy.validDays * day > Date.now())
      recordVideoSource(db, row.user_id, row.url, payload, row.upstream_task_id, row.task_id, row.created_at);
  }
}

export function recordVideoSource(db: Db, user: string, url: string, payload: CanvasVideoPayload,
  upstreamId: string, taskId: string, createdAt: number) {
  const cap = videoCapability(payload.model)!;
  const resolution = payload.resolution || cap.defaultResolution;
  const upgrade = cap.previewUpgrade;
  const eligible = payload.operation !== 'upgrade' && upstreamId && upgrade?.sourceResolutions.includes(resolution);
  const expiresAt = eligible && upgrade ? createdAt + upgrade.validDays * day : 0;
  const upgradeTargets = eligible && upgrade ? [...upgrade.targetResolutions] : [];
  const artifactId = randomUUID();
  db.prepare(`INSERT INTO video_artifact_sources
    (artifact_id,user_id,url,upstream_task_id,source_task_id,model,resolution,duration,
     created_at,expires_at,upgrade_targets,prompt,aspect_ratio) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,url) DO NOTHING`)
    .run(artifactId, user, url, upstreamId, taskId, cap.id, resolution, String(payload.duration ?? 5),
      createdAt, expiresAt, JSON.stringify(upgradeTargets), payload.prompt || '', payload.aspect_ratio || '');
  return { artifactId, resolution, expiresAt, upgradeTargets, canUpgrade: expiresAt > Date.now() };
}

type Source = {
  artifact_id: string; url: string; model: string; resolution: string; duration: string;
  expires_at: number; created_at: number; upgrade_targets: string; upstream_task_id: string;
  prompt: string; aspect_ratio: string;
};

function targets(row: Source) {
  const policy = videoCapability(row.model)?.previewUpgrade;
  if (!policy?.sourceResolutions.includes(row.resolution) || !row.upstream_task_id) return [];
  const saved: string[] = JSON.parse(row.upgrade_targets);
  return policy.targetResolutions.filter(r => saved.includes(r));
}

export function lookupVideoPreviews(db: Db, user: string, urls: string[]) {
  const rows = db.prepare(`SELECT * FROM video_artifact_sources WHERE user_id=? AND expires_at>?
    AND url IN (SELECT value FROM json_each(?))`).all(user, Date.now(), JSON.stringify(urls)) as Source[];
  const pending = db.prepare(`SELECT task_id AS taskId, canvas_id AS canvasId, node_id AS nodeId, json_extract(payload_json,'$.resolution') AS resolution
    FROM canvas_tasks WHERE user_id=? AND task_type='canvas-video' AND status IN ('queued','running')
    AND json_extract(payload_json,'$.operation')='upgrade' AND json_extract(payload_json,'$.artifactId')=?`);
  return rows.map(row => ({
    url: row.url, artifactId: row.artifact_id, expiresAt: row.expires_at, resolution: row.resolution,
    canUpgrade: targets(row).length > 0, upgradeTargets: targets(row), pending: pending.all(user, row.artifact_id),
  }));
}

function reject(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export async function prepareVideoUpgrade(db: Db | undefined, root: string, user: string, p: CanvasVideoPayload) {
  if (!db || !user) reject('无法核验样片归属，请先登录', 403);
  const row = db.prepare('SELECT * FROM video_artifact_sources WHERE user_id=? AND artifact_id=?')
    .get(user, String(p.artifactId || '')) as Source | undefined;
  if (!row) reject('样片不存在或无权访问', 404);
  const allowed = targets(row);
  if (!allowed.length) reject('该产物不是可升级的 480p 样片');
  const resolution = p.resolution ?? (row.model === 'kling-4.5-preview' ? '1080p' : '');
  if (!allowed.includes(resolution)) reject('不支持该正片分辨率');
  if (!(await uploadsAssetExists(root, row.url))) reject('样片文件已不存在', 404);
  if (Date.now() >= Math.min(row.expires_at, row.created_at + videoCapability(row.model)!.previewUpgrade!.validDays * day))
    reject('样片已超过升级有效期，未发起生成', 410);
  const canvasId = String(p.canvas_id || '');
  const nodeId = String(p.node_id || '');
  if (!canvasId || !nodeId) reject('请从原视频节点的样片历史发起升级');
  const doc = getCanvas(canvasId, false, { userId: user });
  const node = (doc.nodes as Record<string, unknown>[]).find(n => n.id === nodeId && n.type === 'video');
  if (!node || ![node.history, node.previewRoundUrls, node.generatedOutputs].some(items =>
    Array.isArray(items) && items.some(item => (item?.url || item) === row.url)))
    reject('当前节点未找到该样片，请刷新画布后重试', 409);
  if (p.outputFormat != null && !['mov','mp4'].includes(p.outputFormat)) reject('正片格式无效');
  // Never accept model, prompt, duration, media or an upstream task ID from the caller.
  const payload: CanvasVideoPayload = {
    operation: 'upgrade', artifactId: row.artifact_id, model: row.model, resolution,
    prompt: row.prompt, duration: row.duration, aspect_ratio: row.aspect_ratio, canvas_id: canvasId, node_id: nodeId,
    watermark: typeof p.watermark === 'boolean' ? p.watermark : undefined,
    ...(row.model === 'seedance-2.5-global' ? {
      outputFormat: p.outputFormat, returnLastFrame: typeof p.returnLastFrame === 'boolean' ? p.returnLastFrame : undefined,
    } : {}),
  };
  return { payload, upstreamId: row.upstream_task_id };
}
