import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import type Database from 'better-sqlite3';
import { canAccessUploadPath, recordFileOwnership } from './canvasGenerations.js';

type Store = InstanceType<typeof Database>;
type Principal = { db: Store; userId: string };
const requestOwner = new AsyncLocalStorage<Principal>();
export const resourceUserId = () => requestOwner.getStore()?.userId;
function denied() {
  return Object.assign(new Error('资源不存在或无权访问'), { status: 403 });
}

export function assertOwnedCanvas(canvasId: string, principal = requestOwner.getStore()) {
  if (!principal) return; // 非请求上下文（离线任务）由调用方显式传入身份
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(canvasId)
    || !principal.db.prepare('SELECT 1 FROM canvases_meta WHERE id = ? AND owner_id = ?')
      .get(canvasId, principal.userId)) throw denied();
}

export function assertOwnedConversation(id: string, canvasId?: string) {
  const principal = requestOwner.getStore();
  if (!principal) return;
  const row = principal.db.prepare('SELECT canvas_id FROM canvas_agent_conversations WHERE id=? AND user_id=?')
    .get(id, principal.userId) as { canvas_id: string } | undefined;
  if (!row || (canvasId && row.canvas_id !== canvasId)) throw denied();
  assertOwnedCanvas(row.canvas_id, principal);
}

export function assertMediaRead(path: string) {
  const owner = requestOwner.getStore();
  if (owner && !canAccessUploadPath(owner.db, path, owner.userId)) throw denied();
}

export function ownDerivedMedia(path: string) {
  const owner = requestOwner.getStore();
  if (owner) recordFileOwnership(owner.db, path, owner.userId);
}

// 只识别独立的站内媒体值，兼容画布里存下的绝对 URL。正文中的普通路径文字不触发读取。
function checkMediaFields(input: unknown) {
  const seen = new Set<string>();
  const pending = [input];
  while (pending.length) {
    const value = pending.pop();
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child);
    } else if (typeof value === 'string' && /^(?:https?:|[\\/]|%2f)/i.test(value.trimStart())) {
      let file = value.trim().replace(/\\/g, '/').split(/[?#]/,1)[0];
      if (/^https?:/i.test(file)) {
        try { file = new URL(file).pathname; } catch { continue; }
      }
      if (!/uploads/i.test(file) && !file.includes('%')) continue;
      try { file = decodeURIComponent(file); } catch { throw denied(); }
      if (!/^\/uploads\//i.test(file) || seen.has(file)) continue;
      assertMediaRead(file);
      seen.add(file);
    }
  }
}

/** Cookie 与 Agent Key 共用。先验证，再允许创建会话、写台账、读素材或触发付费工作。 */
export function resourceGuard(db: Store): RequestHandler {
  return (req, res, next) => {
    const userId = req.authUser?.id;
    if (!userId) return res.status(401).json({ error:'请先登录' });
    if (requestOwner.getStore()?.userId === userId && !req.is('multipart/form-data')) return next();
    return requestOwner.run({ db, userId }, () => {
      try {
        const route = String(req.route?.path || req.path);
        const body = req.body || {}, query = req.query;
        const ids = [body.canvasId, body.canvas_id, query.canvasId, query.canvas_id];
        const canvases = new Set(ids.map(value => String(value || '').trim()).filter(Boolean));
        if (canvases.size > 1) throw denied();
        const canvasId = [...canvases][0];
        if (canvasId) assertOwnedCanvas(canvasId);
        if (route.startsWith('/api/canvas-agent/')) {
          const conversation = route.startsWith('/api/canvas-agent/conversations/')
            ? req.params.conversationId || req.params.id : undefined;
          for (const id of new Set([conversation, body.conversationId, body.conversation_id, query.conversationId, query.conversation_id])) {
            if (id) assertOwnedConversation(String(id), canvasId);
          }
        }
        if (!route.startsWith('/api/uploads/') && !route.startsWith('/uploads/')) {
          checkMediaFields(body);
          checkMediaFields(query);
        }
      } catch {
        return res.status(403).json({ error:'资源不存在或无权访问' });
      }
      return next();
    });
  };
}
