import type Database from "better-sqlite3";
import path from "node:path";
import { rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { v4 as uuidv4 } from "uuid";
import { mergeEffectedNodes, parseEffectedNodes, type EffectedNode } from "../core/effectLedger";
import { citationsInUserMessage } from "../core/referencePrompt";
import { normalizePlanSpec, resolveTaskTitle, type AskCard, type AskAnswer, type PlanSpec } from "../core/askCard";
import type { ActionProposal, CanvasAction, CanvasEdgeSnapshot, CanvasNodeSnapshot } from "../types";
import { approvalBaseline } from "../core/runApproval";
import { readCanvasSnapshot } from "../../../services/infiniteCanvasStore";
import { getAgentJob, transitionAgentJob } from "./agentJobStore";

export type CanvasAgentConversation = {
  id: string;
  canvas_id: string;
  title: string;
  created_at: number;
  updated_at: number;
};

export type CanvasAgentStoredMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  metadata: Record<string, unknown>;
  created_at: number;
};

export function initCanvasAgentConversationSchema(
  db: InstanceType<typeof Database>
): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_agent_conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      canvas_id TEXT NOT NULL,
      title TEXT NOT NULL,
      title_source TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      agent_playbook_id TEXT NOT NULL DEFAULT '',
      agent_stage INTEGER,
      agent_stage_data TEXT NOT NULL DEFAULT '',
      agent_cited_nodes TEXT NOT NULL DEFAULT '',
      agent_effected_nodes TEXT NOT NULL DEFAULT '',
      agent_cancel_marker TEXT NOT NULL DEFAULT '',
      agent_compact_cache TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_conversations_owner
      ON canvas_agent_conversations(user_id, canvas_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS canvas_agent_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES canvas_agent_conversations(id)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_messages_conversation
      ON canvas_agent_messages(conversation_id, created_at ASC);
  `);
  ensureConversationColumn(db, "title_source", "TEXT DEFAULT ''");
  ensureConversationColumn(db, "agent_playbook_id", "TEXT NOT NULL DEFAULT ''");
  ensureConversationColumn(db, "agent_stage", "INTEGER");
  ensureConversationColumn(db, "agent_cited_nodes", "TEXT NOT NULL DEFAULT ''");
  ensureConversationColumn(db, "agent_effected_nodes", "TEXT NOT NULL DEFAULT ''");
  ensureConversationColumn(db, "agent_cancel_marker", "TEXT NOT NULL DEFAULT ''");
  ensureConversationColumn(db, "agent_stage_data", "TEXT NOT NULL DEFAULT ''");
  ensureConversationColumn(db, "agent_compact_cache", "TEXT NOT NULL DEFAULT ''");
}

function ensureConversationColumn(
  db: InstanceType<typeof Database>,
  column: string,
  definition: string,
): void {
  const columns = db.prepare("PRAGMA table_info(canvas_agent_conversations)").all() as { name: string }[];
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE canvas_agent_conversations ADD COLUMN ${column} ${definition}`);
  }
}

export type ConversationCompactCache = {
  hash: string;
  digest: string;
  updatedAt: number;
  compactedCount?: number;
  prefixHash?: string;
};

export function readConversationCompactCache(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): ConversationCompactCache | null {
  try {
    const row = db.prepare(
      "SELECT agent_compact_cache FROM canvas_agent_conversations WHERE id = ? AND user_id = ?",
    ).get(conversationId, userId) as { agent_compact_cache?: string } | undefined;
    const raw = String(row?.agent_compact_cache || "").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConversationCompactCache>;
    const hash = typeof parsed?.hash === "string" ? parsed.hash.trim() : "";
    const digest = typeof parsed?.digest === "string" ? parsed.digest : "";
    if (!hash || !digest.trim()) return null;
    const rawCount = Number(parsed?.compactedCount);
    const compactedCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : undefined;
    const prefixHash = typeof parsed?.prefixHash === "string" && parsed.prefixHash.trim()
      ? parsed.prefixHash.trim()
      : undefined;
    return {
      hash,
      digest,
      updatedAt: Number(parsed?.updatedAt) || 0,
      ...(compactedCount !== undefined ? { compactedCount } : {}),
      ...(prefixHash !== undefined ? { prefixHash } : {}),
    };
  } catch {
    return null;
  }
}

export function writeConversationCompactCache(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  entry: ConversationCompactCache,
): void {
  const hash = String(entry.hash || "").trim();
  const digest = String(entry.digest || "");
  if (!hash || !digest.trim()) return;
  const rawCount = Number(entry.compactedCount);
  const compactedCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : undefined;
  const prefixHash = typeof entry.prefixHash === "string" && entry.prefixHash.trim()
    ? entry.prefixHash.trim()
    : undefined;
  try {
    // 在同一条 UPDATE 中比较，防止较慢的旧任务覆盖更长的语义摘要。
    db.prepare(`
      UPDATE canvas_agent_conversations SET agent_compact_cache = ?
      WHERE id = ? AND user_id = ?
        AND CASE WHEN json_valid(agent_compact_cache)
          THEN coalesce(CAST(json_extract(agent_compact_cache, '$.compactedCount') AS INTEGER), 0)
          ELSE 0 END <= ?
    `).run(
      JSON.stringify({
        hash,
        digest,
        updatedAt: Number(entry.updatedAt) || Date.now(),
        ...(compactedCount !== undefined ? { compactedCount } : {}),
        ...(prefixHash !== undefined ? { prefixHash } : {}),
      }),
      conversationId,
      userId,
      compactedCount ?? 0,
    );
  } catch {
    /* 兼容老库未建缓存列 */
  }
}

/** 技能阶段数据（目前只有特效打斗用）：stage + 已确认的事实。 */
export type TaskSpec = PlanSpec & {
  taskId: string;
  revision: number;
  mode: "light" | "production";
  vetoes: string[];
  refNodeIds?: string[];
  /** 服务端记录本版重型展示计划开始前的消息边界，避免同毫秒旧回执跨版。 */
  afterMessageSeq?: number;
  updatedAt: number;
};

export type TaskSpecInput = Omit<TaskSpec, "revision" | "updatedAt" | "vetoes"> & { vetoes?: string[] };

function storedTaskSpec(input: TaskSpecInput, revision: number, updatedAt: number, priorVetoes: string[] = []): TaskSpec {
  const spec = normalizePlanSpec(input);
  const ids = Array.isArray(input.refNodeIds)
    ? input.refNodeIds.filter(id => typeof id === "string" && id.trim()) : [];
  return {
    ...spec, taskId: input.taskId, mode: input.mode, revision, updatedAt,
    ...(Number.isSafeInteger(input.afterMessageSeq) ? { afterMessageSeq: input.afterMessageSeq } : {}),
    vetoes: [...new Set([...priorVetoes, ...(spec.vetoes || [])])],
    ...(ids.length ? { refNodeIds: [...new Set(ids)] } : {}),
  };
}

// 服务端专用。与可由模型更新的 facts 分开，常规阶段写入不能覆盖授权或在途任务。
export type EraseSource = { id: string; version: string };
export type EraseApproval = {
  operation: 'erase_subtitles'; userId: string; canvasId: string; conversationId: string;
  sources: EraseSource[]; expiresAt: number;
} & ({ cardId: string; turnId: string; jobId: string } | { messageId: string; force: boolean });

type EraseStage = {
  eraseApproval?: EraseApproval;
  eraseFlight?: { id: string; keys: string[]; expiresAt: number };
};

export function readConversationStageData(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): EraseStage & { stage: string; facts: Record<string, unknown>; playbookId?: string; taskSpec?: TaskSpec } {
  const row = db.prepare(
    "SELECT agent_stage_data FROM canvas_agent_conversations WHERE id = ? AND user_id = ?"
  ).get(conversationId, userId) as { agent_stage_data?: string } | undefined;
  const raw = String(row?.agent_stage_data || "").trim();
  if (!raw) return { stage: "", facts: {} };
  try {
    const parsed = JSON.parse(raw) as EraseStage & { stage?: unknown; facts?: unknown; playbookId?: unknown; taskSpec?: TaskSpec };
    const spec = parsed.taskSpec;
    return {
      ...(parsed.eraseApproval && { eraseApproval: parsed.eraseApproval }),
      ...(parsed.eraseFlight && { eraseFlight: parsed.eraseFlight }),
      stage: typeof parsed.stage === "string" ? parsed.stage : "",
      facts: parsed.facts && typeof parsed.facts === "object" && !Array.isArray(parsed.facts)
        ? parsed.facts as Record<string, unknown>
        : {},
      ...(typeof parsed.playbookId === "string" && parsed.playbookId ? { playbookId: parsed.playbookId } : {}),
      ...(spec && typeof spec.taskId === "string" && spec.taskId && ["light", "production"].includes(spec.mode)
        && Number.isSafeInteger(spec.revision) && spec.revision > 0 && Number.isFinite(spec.updatedAt)
        ? { taskSpec: storedTaskSpec(spec, spec.revision, spec.updatedAt) } : {}),
    };
  } catch {
    return { stage: "", facts: {} };
  }
}

export function writeConversationStageData(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  next: EraseStage & { stage?: string; facts?: Record<string, unknown>; playbookId?: string; taskSpec?: TaskSpecInput },
): void {
  db.transaction(() => {
    const current = readConversationStageData(db, userId, conversationId);
    const now = Date.now();
    // 普通阶段写入保留规格及其版本。显式换版只继承否决记录，不回填旧风格或旧规格。
    const taskSpec = next.taskSpec
      ? storedTaskSpec(next.taskSpec, (current.taskSpec?.revision ?? 0) + 1, now, current.taskSpec?.vetoes)
      : current.taskSpec;
    if (next.taskSpec && taskSpec?.mode === "production" && taskSpec.steps?.[0]?.phase) {
      const row = db.prepare("SELECT max(rowid) AS seq FROM canvas_agent_messages WHERE user_id = ? AND conversation_id = ?")
        .get(userId, conversationId) as { seq: number | null };
      taskSpec.afterMessageSeq = row.seq || 0;
    }
    const merged = {
      eraseApproval: 'eraseApproval' in next ? next.eraseApproval : current.eraseApproval,
      eraseFlight: 'eraseFlight' in next ? next.eraseFlight : current.eraseFlight,
      stage: next.stage ?? current.stage,
      facts: { ...current.facts, ...(next.facts || {}) },
      playbookId: next.playbookId ?? current.playbookId ?? "",
      taskSpec,
      updatedAt: now,
    };
    db.prepare(
      "UPDATE canvas_agent_conversations SET agent_stage_data = ? WHERE id = ? AND user_id = ?"
    ).run(JSON.stringify(merged), conversationId, userId);
  })();
}

export function readConversationStage(  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): { playbookId: string; stage: number | null } {
  const row = db.prepare(
    `SELECT agent_playbook_id, agent_stage
     FROM canvas_agent_conversations WHERE id = ? AND user_id = ?`
  ).get(conversationId, userId) as { agent_playbook_id?: string; agent_stage?: number | null } | undefined;
  const stage = row?.agent_stage;
  return {
    playbookId: String(row?.agent_playbook_id || ""),
    stage: typeof stage === "number" && Number.isInteger(stage) ? stage : null,
  };
}

export function recordConversationStage(
  db: InstanceType<typeof Database>,
  userId: string,
  proposalId: string,
  playbookId: string,
  stage: number,
): void {
  const row = db.prepare(
    `SELECT conversation_id FROM canvas_agent_messages
     WHERE user_id = ? AND json_extract(metadata_json, '$.proposal.id') = ?`
  ).get(userId, proposalId) as { conversation_id?: string } | undefined;
  const conversationId = String(row?.conversation_id || "");
  if (!conversationId) return;
  db.prepare(
    `UPDATE canvas_agent_conversations
     SET agent_playbook_id = ?, agent_stage = ?
     WHERE id = ? AND user_id = ?`
  ).run(playbookId, stage, conversationId, userId);
}

function parseCitedNodeIds(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((item) => String(item || "").trim()).filter(Boolean))].sort();
  } catch {
    return [];
  }
}

export function readConversationCitedNodes(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): string[] {
  const row = db.prepare(
    `SELECT agent_cited_nodes
     FROM canvas_agent_conversations WHERE id = ? AND user_id = ?`
  ).get(conversationId, userId) as { agent_cited_nodes?: string } | undefined;
  return parseCitedNodeIds(row?.agent_cited_nodes);
}

/** 只并用户消息里的 {{节点}}。确认、使用模型、模型写进提案的 id 都不写。 */
export function recordConversationCitations(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  message: string,
): string[] {
  const current = readConversationCitedNodes(db, userId, conversationId);
  const incoming = [...citationsInUserMessage(message).nodes];
  if (!incoming.length) return current;
  const merged = [...new Set([...current, ...incoming])].sort();
  if (merged.length === current.length && merged.every((id, index) => id === current[index])) return current;
  db.prepare(
    `UPDATE canvas_agent_conversations
     SET agent_cited_nodes = ?
     WHERE id = ? AND user_id = ?`
  ).run(JSON.stringify(merged), conversationId, userId);
  return merged;
}

export function readConversationEffected(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): EffectedNode[] {
  const row = db.prepare(
    `SELECT agent_effected_nodes
     FROM canvas_agent_conversations WHERE id = ? AND user_id = ?`
  ).get(conversationId, userId) as { agent_effected_nodes?: string } | undefined;
  return parseEffectedNodes(row?.agent_effected_nodes);
}

/** 只并这一次落板新建的节点。别的会话的节点不写进来。 */
export function recordConversationEffected(
  db: InstanceType<typeof Database>,
  userId: string,
  proposalId: string,
  incoming: EffectedNode[],
  changelog: string,
): EffectedNode[] {
  const row = db.prepare(
    `SELECT id, conversation_id FROM canvas_agent_messages
     WHERE user_id = ? AND json_extract(metadata_json, '$.proposal.id') = ?`
  ).get(userId, proposalId) as { id?: string; conversation_id?: string } | undefined;
  const conversationId = String(row?.conversation_id || "");
  if (!conversationId) return [];
  const merged = mergeEffectedNodes(readConversationEffected(db, userId, conversationId), incoming);
  db.prepare(
    `UPDATE canvas_agent_conversations
     SET agent_effected_nodes = ?
     WHERE id = ? AND user_id = ?`
  ).run(JSON.stringify(merged), conversationId, userId);
  if (row?.id && (incoming.length || changelog)) {
    db.prepare(
      `UPDATE canvas_agent_messages
       SET metadata_json = json_set(
         metadata_json,
         '$.proposal.effectedNodes', json(?),
         '$.proposal.changelog', ?
       )
       WHERE id = ? AND user_id = ?`
    ).run(JSON.stringify(incoming), changelog, row.id, userId);
  }
  return merged;
}

/** 下一轮读一次「刚发生了什么」，读完就标掉，避免后面每轮都复读。 */
export function takeConversationChangelog(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): string {
  const row = db.prepare(
    `SELECT id, json_extract(metadata_json, '$.proposal.changelog') AS changelog
     FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ?
       AND json_extract(metadata_json, '$.proposal.status') IN ('applied', 'partial', 'exec_failed')
       AND coalesce(json_extract(metadata_json, '$.proposal.changelogRead'), 0) = 0
       AND length(coalesce(json_extract(metadata_json, '$.proposal.changelog'), '')) > 0
     ORDER BY created_at DESC LIMIT 1`
  ).get(conversationId, userId) as { id?: string; changelog?: string } | undefined;
  const changelog = String(row?.changelog || "").trim();
  if (!row?.id || !changelog) return "";
  db.prepare(
    `UPDATE canvas_agent_messages
     SET metadata_json = json_set(metadata_json, '$.proposal.changelogRead', 1)
     WHERE id = ? AND user_id = ?`
  ).run(row.id, userId);
  return changelog;
}

/** 最近一张审批卡之后，还没有用户在卡上点过批准或拒绝。建、连、改已自动落板，只有这张卡还在等人。 */
export function hasPendingRunApproval(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): boolean {
  const card = db.prepare(
    `SELECT created_at FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'assistant'
       AND EXISTS (SELECT 1 FROM json_each(metadata_json, '$.asks') WHERE json_extract(value, '$.mode') = 'approve_run_node')
       AND coalesce(json_extract(metadata_json, '$.proposal.status'), 'pending') = 'pending'
     ORDER BY created_at DESC, rowid DESC LIMIT 1`
  ).get(conversationId, userId) as { created_at?: number } | undefined;
  if (card?.created_at == null) return false;
  const answered = db.prepare(
    `SELECT 1 AS ok FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'user' AND created_at >= ?
       AND (json_extract(metadata_json, '$.askAnswer.mode') = 'approve_run_node'
         OR EXISTS (SELECT 1 FROM json_each(metadata_json, '$.askAnswers') WHERE json_extract(value, '$.mode') = 'approve_run_node'))
     LIMIT 1`
  ).get(conversationId, userId, card.created_at);
  return !answered;
}

type SettledProposal = { conversationId: string; jobId: string | null; proposalId: string };

// 同一作业可以继续下一步。迟到的旧卡只能结算仍在等待该提案的作业。
function finishWaitingProposals(
  db: InstanceType<typeof Database>, userId: string, rows: SettledProposal[], status: string,
) {
  for (const { conversationId, jobId, proposalId } of rows) {
    if (!jobId || !proposalId) continue;
    const job = getAgentJob(db, userId, jobId);
    if (job?.status !== 'waiting_approval' || job.conversation_id !== conversationId
      || job.result.proposalId !== proposalId) continue;
    transitionAgentJob(db, userId, jobId, 'finish', { result: { proposalStatus: status } });
  }
  return rows.length;
}

/** 新运行审批卡出现前，把同一会话旧的 pending 运行提案统一作废。 */
export function discardPendingRunProposals(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): number {
  const discard = db.prepare(
    `UPDATE canvas_agent_messages
     SET metadata_json = json_set(metadata_json, '$.proposal.status', 'discarded')
     WHERE conversation_id = ? AND user_id = ? AND role = 'assistant'
       AND json_extract(metadata_json, '$.proposal.status') = 'pending'
       AND EXISTS (
         SELECT 1 FROM json_each(metadata_json, '$.asks')
         WHERE json_extract(value, '$.mode') = 'approve_run_node'
       )
     RETURNING conversation_id AS conversationId, json_extract(metadata_json, '$.proposal.jobId') AS jobId,
       json_extract(metadata_json, '$.proposal.id') AS proposalId`
  );
  return db.transaction(() => finishWaitingProposals(db, userId,
    discard.all(conversationId, userId) as SettledProposal[], 'discarded'))();
}

/**
 * 最近一条带提问卡的助手消息里，还没有用户答复的题。
 * 审批卡不算：它走 hasPendingRunApproval，那套是「没点批准就不跑」。
 * 这里只回答一件事：用户有没有理那张卡。没理不是同意，不能替他按默认值走。
 */
export function hasConversationAskHistory(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): boolean {
  const row = db.prepare(
    `SELECT 1 AS ok FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'assistant'
       AND EXISTS (SELECT 1 FROM json_each(metadata_json, '$.asks'))
     LIMIT 1`
  ).get(conversationId, userId) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

/** 在追加用户消息的同一事务内，只结算实际发卡的 Job。问题与运行审批各有自己的最新批次。 */
export function settleAskReply(
  db: InstanceType<typeof Database>, userId: string, conversationId: string, canvasId: string,
  replies: AskAnswer[], target?: { jobId: string; turnId: string },
) {
  const stale = () => Object.assign(new Error('卡片已过期、已回答或不属于当前轮次，请刷新会话。'), { status: 409 });
  const approval = replies[0].mode === 'approve_run_node';
  const row = db.prepare(`SELECT rowid AS seq, id, metadata_json FROM canvas_agent_messages
    WHERE user_id=? AND conversation_id=? AND role='assistant'
      AND EXISTS (SELECT 1 FROM json_each(metadata_json, '$.asks')
        WHERE (json_extract(value,'$.mode')='approve_run_node')=?)
    ORDER BY rowid DESC LIMIT 1`).get(userId, conversationId, Number(approval)) as
    { seq:number; id:string; metadata_json:string } | undefined;
  if (!row) throw stale();
  const meta = JSON.parse(row.metadata_json) as {
    asks: AskCard[]; askBinding?: {jobId:string; turnId:string}; proposal?: {id:string; jobId?:string; status:string};
  };
  const binding = meta.askBinding;
  if (binding?.jobId !== target?.jobId || binding?.turnId !== target?.turnId) throw stale();
  if (approval && ['discarded', 'expired'].includes(meta.proposal?.status || '')) throw stale();
  const later = db.prepare(`SELECT metadata_json FROM canvas_agent_messages
    WHERE user_id=? AND conversation_id=? AND role='user' AND rowid>?`).all(userId, conversationId, row.seq) as
    Array<{metadata_json:string}>;
  const answered = new Set<string>();
  for (const item of later) {
    const data = JSON.parse(item.metadata_json);
    for (const a of data.askAnswers || (data.askAnswer ? [data.askAnswer] : [])) answered.add(a.cardId);
  }
  for (const answer of replies) {
    if ((answer.mode === 'approve_run_node') !== approval || answered.has(answer.cardId)
      || !meta.asks.some(card => card.id === answer.cardId && card.mode === answer.mode)) throw stale();
    answered.add(answer.cardId);
  }
  if (!approval && meta.asks.some(c => c.mode !== 'approve_run_node' && !answered.has(c.id))) throw stale();
  // 旧消息仅使用明确的提案关联，不猜测等待中的作业。
  const jobId = binding?.jobId || meta.proposal?.jobId;
  if (jobId) {
    const job = getAgentJob(db, userId, jobId);
    if (!job || job.canvas_id !== canvasId || job.conversation_id !== conversationId) throw stale();
    if (binding) {
      const turn = db.prepare(`SELECT id, status FROM canvas_agent_turns
        WHERE job_id=? AND user_id=? AND conversation_id=? AND canvas_id=? ORDER BY rowid DESC LIMIT 1`)
        .get(jobId, userId, conversationId, canvasId) as {id:string; status:string} | undefined;
      if (turn?.id !== binding.turnId || turn.status !== 'ok' || !job.result.asks) throw stale();
    } else if (job.result.proposalId !== meta.proposal?.id) throw stale();
    if (job.status === 'waiting_approval') {
      if (meta.asks.every(c => answered.has(c.id))) {
        transitionAgentJob(db, userId, jobId, 'finish', { result: { answered: true, answeredMessageId: row.id } });
      }
    } else if (!(meta.proposal && job.result.proposalId === meta.proposal.id
        && (job.status === 'done' || job.status === 'executing') && !job.result.answered)) throw stale();
  }
  // 答复、发卡作业及其提案共用外层事务，旧请求不能提前关闭新卡。
  const reply = replies[0];
  if (approval && meta.proposal?.status === 'pending' && (reply.skipped || reply.selected[0] !== '批准')) {
    const status = reply.selected[0] === '已过期' ? 'expired' : 'discarded';
    db.prepare("UPDATE canvas_agent_messages SET metadata_json=json_set(metadata_json,'$.proposal.status',?) WHERE id=? AND user_id=?")
      .run(status, row.id, userId);
  }
  return row.id;
}

export function pendingAskQuestions(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): string[] {
  const row = db.prepare(
    `SELECT id, created_at, metadata_json FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'assistant'
       AND EXISTS (SELECT 1 FROM json_each(metadata_json, '$.asks') WHERE json_extract(value, '$.mode') <> 'approve_run_node')
     ORDER BY created_at DESC, rowid DESC LIMIT 1`
  ).get(conversationId, userId) as { id?: string; created_at?: number; metadata_json?: string } | undefined;
  if (!row?.id) return [];
  let cards: AskCard[] = [];
  try {
    const parsed = JSON.parse(String(row.metadata_json || "{}")) as { asks?: AskCard[] };
    cards = Array.isArray(parsed.asks) ? parsed.asks : [];
  } catch {
    return [];
  }
  const questions = cards.filter((card) => (
    card && card.mode !== "approve_run_node" && String(card.question || "").trim()
  ));
  if (!questions.length) return [];
  const answered = new Set<string>();
  const later = db.prepare(
    `SELECT metadata_json FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'user' AND created_at >= ?
     ORDER BY created_at ASC, rowid ASC`
  ).all(conversationId, userId, Number(row.created_at) || 0) as Array<{ metadata_json?: string }>;
  later.forEach((item) => {
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(String(item.metadata_json || "{}")) as Record<string, unknown>;
    } catch {
      return;
    }
    const one = meta.askAnswer && typeof meta.askAnswer === "object" ? [meta.askAnswer] : [];
    const many = Array.isArray(meta.askAnswers) ? meta.askAnswers : [];
    [...one, ...many].forEach((answer) => {
      const cardId = String((answer as { cardId?: string }).cardId || "");
      if (cardId) answered.add(cardId);
    });
  });
  return questions.filter((card) => !answered.has(card.id)).map((card) => card.question);
}

export type ConversationCancelMarker = { at: number; messageId: string };

/** 取消只有用户可以发起，所以只能由显式接口写；落在会话上，不落在聊天流里。 */
export function setConversationCancelMarker(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): ConversationCancelMarker | null {
  const row = db.prepare(
    `SELECT id FROM canvas_agent_conversations WHERE id = ? AND user_id = ?`
  ).get(conversationId, userId) as { id?: string } | undefined;
  if (!row?.id) return null;
  const last = db.prepare(
    `SELECT id FROM canvas_agent_messages
     WHERE conversation_id = ? AND user_id = ? AND role = 'user'
     ORDER BY created_at DESC, rowid DESC LIMIT 1`
  ).get(conversationId, userId) as { id?: string } | undefined;
  const marker = { at: Date.now(), messageId: String(last?.id || "") };
  db.prepare(
    `UPDATE canvas_agent_conversations SET agent_cancel_marker = ? WHERE id = ? AND user_id = ?`
  ).run(JSON.stringify(marker), conversationId, userId);
  return marker;
}

/** 下一轮读一次「用户取消过」，读完清空，避免后面每轮都复读。 */
export function takeConversationCancelMarker(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
): ConversationCancelMarker | null {
  const row = db.prepare(
    `SELECT agent_cancel_marker FROM canvas_agent_conversations WHERE id = ? AND user_id = ?`
  ).get(conversationId, userId) as { agent_cancel_marker?: string } | undefined;
  if (!row) return null;
  const raw = String(row.agent_cancel_marker || "");
  if (!raw) return null;
  db.prepare(
    `UPDATE canvas_agent_conversations SET agent_cancel_marker = '' WHERE id = ? AND user_id = ?`
  ).run(conversationId, userId);
  try {
    const parsed = JSON.parse(raw) as { at?: number; messageId?: string };
    return { at: Number(parsed?.at) || 0, messageId: String(parsed?.messageId || "") };
  } catch {
    return { at: 0, messageId: "" };
  }
}

export function listCanvasAgentConversations(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string
): CanvasAgentConversation[] {
  return db.prepare(
    `SELECT id, canvas_id, title, created_at, updated_at
     FROM canvas_agent_conversations
     WHERE user_id = ? AND canvas_id = ?
     ORDER BY updated_at DESC LIMIT 100`
  ).all(userId, canvasId) as CanvasAgentConversation[];
}

export function createCanvasAgentConversation(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  title = "探索创作方向"
): CanvasAgentConversation {
  const now = Date.now();
  const row = {
    id: uuidv4(),
    canvas_id: canvasId.slice(0, 120),
    title: normalizeTitle(title),
    created_at: now,
    updated_at: now,
  };
  db.prepare(
    `INSERT INTO canvas_agent_conversations
      (id, user_id, canvas_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(row.id, userId, row.canvas_id, row.title, now, now);
  return row;
}

export function getOwnedCanvasAgentConversation(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string
): CanvasAgentConversation | null {
  return (db.prepare(
    `SELECT id, canvas_id, title, created_at, updated_at
     FROM canvas_agent_conversations WHERE id = ? AND user_id = ?`
  ).get(conversationId, userId) as CanvasAgentConversation | undefined) || null;
}

export function renameCanvasAgentConversation(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  title: string
): CanvasAgentConversation | null {
  db.prepare(
    `UPDATE canvas_agent_conversations
     SET title = ?, title_source = 'manual', updated_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(normalizeTitle(title), Date.now(), conversationId, userId);
  return getOwnedCanvasAgentConversation(db, userId, conversationId);
}

export function setAutoCanvasAgentConversationTitle(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  value: string,
): boolean {
  const title = normalizeTitle(value, "").replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "").slice(0, 24);
  if (!title) return false;
  return db.prepare(
    `UPDATE canvas_agent_conversations SET title = ?, title_source = 'auto'
     WHERE id = ? AND user_id = ? AND COALESCE(title_source, '') != 'manual'`
  ).run(title, conversationId, userId).changes > 0;
}

export function deleteCanvasAgentConversation(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string
): boolean {
  const transaction = db.transaction(() => {
    const owned = getOwnedCanvasAgentConversation(db, userId, conversationId);
    if (!owned) return false;
    db.prepare(
      "DELETE FROM canvas_agent_messages WHERE conversation_id = ? AND user_id = ?"
    ).run(conversationId, userId);
    db.prepare(
      "DELETE FROM canvas_agent_conversations WHERE id = ? AND user_id = ?"
    ).run(conversationId, userId);
    try {
      db.prepare("DELETE FROM canvas_agent_jobs WHERE conversation_id = ?").run(conversationId);
    } catch {
      /* 老库还没建 jobs 表 */
    }
    return true;
  });
  return transaction();
}

/**
 * 画布被彻底清空时，连它的 Agent 会话一起删。
 * 软删除不删：画布可以恢复，历史也得跟着回来。
 */
export function deleteCanvasAgentArtifacts(
  db: InstanceType<typeof Database>,
  canvasId: string
): number {
  const id = String(canvasId || "").trim();
  if (!id) return 0;
  try {
    const rows = db.prepare(
      "SELECT id FROM canvas_agent_conversations WHERE canvas_id = ?"
    ).all(id) as Array<{ id?: string }>;
    const ids = rows.map((row) => String(row.id || "")).filter(Boolean);
    if (!ids.length) return 0;
    const removeMessages = db.prepare(
      "DELETE FROM canvas_agent_messages WHERE conversation_id = ?"
    );
    const transaction = db.transaction(() => {
      ids.forEach((conversationId) => removeMessages.run(conversationId));
      db.prepare("DELETE FROM canvas_agent_conversations WHERE canvas_id = ?").run(id);
      try {
        db.prepare("DELETE FROM canvas_agent_jobs WHERE canvas_id = ?").run(id);
      } catch {
        /* 老库还没建 jobs 表 */
      }
      try {
        db.prepare("DELETE FROM canvas_agent_memory WHERE canvas_id = ?").run(id);
      } catch {
        /* 老库还没建内存表 */
      }
    });
    // 快照是磁盘文件，跟着画布一起清，别留孤儿目录。
    try {
      const snapshotDir = path.join(
        path.dirname(String(db.name || ".")),
        "data",
        "canvas-snapshots",
        id.replace(/[^a-zA-Z0-9_-]/g, ""),
      );
      rmSync(snapshotDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    transaction();
    return ids.length;
  } catch (error) {
    console.warn("[canvas-agent] 清理画布会话失败:", error);
    return 0;
  }
}

/** 回滚要用的上下文：提案落在哪个画布、它当初要做什么、真正建出了哪些节点。 */
export function readProposalRollbackContext(
  db: InstanceType<typeof Database>,
  userId: string,
  proposalId: string,
): { canvasId: string; actions: CanvasAction[]; effectedNodeIds: string[] } | null {
  const row = db.prepare(
    `SELECT c.canvas_id AS canvas_id, m.metadata_json AS metadata_json
     FROM canvas_agent_messages m
     JOIN canvas_agent_conversations c ON c.id = m.conversation_id
     WHERE m.user_id = ? AND json_extract(m.metadata_json, '$.proposal.id') = ?
     LIMIT 1`
  ).get(userId, proposalId) as { canvas_id?: string; metadata_json?: string } | undefined;
  if (!row?.canvas_id) return null;
  let proposal: Record<string, unknown> = {};
  try {
    proposal = (JSON.parse(String(row.metadata_json || "{}")) as { proposal?: Record<string, unknown> }).proposal || {};
  } catch {
    return null;
  }
  const actions = Array.isArray(proposal.actions) ? proposal.actions as CanvasAction[] : [];
  const effected = Array.isArray(proposal.effectedNodes)
    ? proposal.effectedNodes as Array<{ id?: string }>
    : [];
  return {
    canvasId: String(row.canvas_id),
    actions,
    effectedNodeIds: effected.map((item) => String(item?.id || "")).filter(Boolean),
  };
}

export function listCanvasAgentMessages(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  beforeMessageId = "",
): CanvasAgentStoredMessage[] {
  if (!getOwnedCanvasAgentConversation(db, userId, conversationId)) return [];
  const rows = db.prepare(
    `SELECT id, role, content, metadata_json, created_at
     FROM (
       SELECT id, role, content, metadata_json, created_at, rowid AS seq
       FROM canvas_agent_messages
       WHERE conversation_id = @conversationId AND user_id = @userId
         AND (@beforeMessageId = '' OR rowid < (
           SELECT rowid FROM canvas_agent_messages WHERE id = @beforeMessageId
             AND conversation_id = @conversationId AND user_id = @userId
         ))
       ORDER BY created_at DESC, rowid DESC LIMIT 500
     ) ORDER BY created_at ASC, seq ASC`
  ).all({ conversationId, userId, beforeMessageId }) as Array<{
    id: string;
    role: "user" | "assistant";
    content: string;
    metadata_json: string;
    created_at: number;
  }>;
  return rows.map(({ metadata_json, ...row }) => ({
    ...row,
    metadata: parseMetadata(metadata_json),
  }));
}

// 只给已落板的纯运行提案签发凭据。逐目标存摘要，允许手动执行后缩小原卡，不能扩大或换绑。
function runTargets(metadata: Record<string, unknown>) {
  const proposal = metadata.proposal as ActionProposal | undefined;
  const binding = metadata.askBinding as { jobId: string; turnId: string } | undefined;
  const card = (metadata.asks as AskCard[] | undefined)?.find(c => c.mode === 'approve_run_node');
  const ids = card?.node_keys;
  if (!binding?.turnId || !binding.jobId || proposal?.status !== 'pending' || proposal.jobId !== binding.jobId
    || !ids?.length || !proposal.actions?.length || new Set(ids).size !== ids.length
    || proposal.actions.length !== ids.length || proposal.actions.some(a => a.type !== 'execute_node_skill')
    || !ids.every(id => proposal.actions.some(a => a.type === 'execute_node_skill' && a.nodeId === id))) return;
  return { proposal, binding, ids };
}

function approvalSnapshot(userId: string, canvasId: string) {
  try {
    const doc = readCanvasSnapshot(canvasId, false, { userId });
    return { nodes: doc.nodes as CanvasNodeSnapshot[], connections: doc.connections as CanvasEdgeSnapshot[] };
  } catch {
    // 已删除、无法读取或无权访问的画布绝不补签，也不阻断历史读取。
    return { nodes: [], connections: [] };
  }
}

function runFingerprints(snapshot: ReturnType<typeof approvalSnapshot>, ids: string[]) {
  return Object.fromEntries(ids.map(id => {
    const baseline = approvalBaseline(snapshot, [id]);
    return [id, baseline && createHash('sha256').update(baseline).digest('hex')];
  }));
}

/** 仅 /messages 返回当前待审批卡的可比对基线。不能用重开时的内容给历史卡补签。 */
export function verifiedRunApproval(
  db: InstanceType<typeof Database>, userId: string, thread: CanvasAgentConversation, messages: CanvasAgentStoredMessage[],
) {
  const message = [...messages].reverse().find(m => m.role === 'assistant'
    && (m.metadata.asks as AskCard[] | undefined)?.some(c => c.mode === 'approve_run_node'));
  if (!message) return;
  const target = runTargets(message.metadata);
  const issued = message.metadata.runFingerprints as Record<string, string> | undefined;
  if (!target || !issued) return;
  const { proposal, binding, ids } = target;
  const job = getAgentJob(db, userId, binding.jobId);
  if (job?.status !== 'waiting_approval' || job.canvas_id !== thread.canvas_id || job.conversation_id !== thread.id
    || job.result.proposalId !== proposal.id || !job.result.asks || job.result.answered) return;
  const turn = db.prepare(`SELECT id, status FROM canvas_agent_turns WHERE job_id=? AND user_id=?
    AND conversation_id=? AND canvas_id=? ORDER BY rowid DESC LIMIT 1`)
    .get(job.id, userId, thread.id, thread.canvas_id) as { id:string; status:string } | undefined;
  if (turn?.id !== binding.turnId || turn.status !== 'ok') return;
  const snapshot = approvalSnapshot(userId, thread.canvas_id);
  const current = runFingerprints(snapshot, ids);
  if (ids.some(id => !current[id] || issued[id] !== current[id])) return;
  return { messageId: message.id, baseline: approvalBaseline(snapshot, ids) };
}

export function appendCanvasAgentMessage(
  db: InstanceType<typeof Database>,
  userId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  metadata: Record<string, unknown> = {}
): string {
  const thread = getOwnedCanvasAgentConversation(db, userId, conversationId);
  if (!thread) {
    throw Object.assign(new Error("Agent 会话不存在"), { status: 404 });
  }
  const targets = role === 'assistant' && runTargets(metadata);
  if (targets) {
    metadata = { ...metadata, runFingerprints: runFingerprints(approvalSnapshot(userId, thread.canvas_id), targets.ids) };
  }
  const id = uuidv4();
  const now = Date.now();
  const transaction = db.transaction(() => {
    db.prepare(
      `INSERT INTO canvas_agent_messages
        (id, conversation_id, user_id, role, content, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      conversationId,
      userId,
      role,
      content.slice(0, 30_000),
      JSON.stringify(metadata),
      now
    );
    db.prepare(
      `UPDATE canvas_agent_conversations SET updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(now, conversationId, userId);
  });
  transaction();
  return id;
}

export type CanvasAgentProposalOutcome = {
  manualNodeIds?: string[];
  status: string;
  idMap?: Record<string, string>;
  error: string | null;
  partialSkipped: number | null;
  droppedConnects: number | null;
  reason: string | null;
};

// 无索引，靠会话消息 LIMIT 500 兜住。这条 UPDATE 本身不加 LIMIT，扫描的是该用户的消息行。
export function updateCanvasAgentProposalOutcome(
  db: InstanceType<typeof Database>,
  userId: string,
  proposalId: string,
  outcome: CanvasAgentProposalOutcome,
): number {
  // 手动完成部分目标时只允许缩小原审批范围，迟到的结果不能重新打开已结算卡。
  if (!['pending', 'applying', 'applied', 'partial', 'failed', 'exec_failed', 'expired', 'discarded'].includes(outcome.status)) return 0;
  if (outcome.manualNodeIds) {
    const done = new Set(outcome.manualNodeIds);
    return db.transaction(() => {
      const row = db.prepare(`SELECT id, metadata_json FROM canvas_agent_messages WHERE user_id = ?
        AND json_extract(metadata_json, '$.proposal.id') = ?
        AND json_extract(metadata_json, '$.proposal.status') = 'pending'`).get(userId, proposalId) as
        { id: string; metadata_json: string } | undefined;
      if (!row) return 0;
      const data = JSON.parse(row.metadata_json);
      const card = data.asks?.find((item: AskCard) => item.mode === 'approve_run_node') as AskCard | undefined;
      if (!card?.node_keys?.length || !Array.isArray(data.proposal.actions)) return 0;
      const keep = card.node_keys.filter(id => !done.has(data.proposal.idMap?.[id] || id));
      if (!keep.length || keep.length === card.node_keys.length) return 0;
      card.node_keys = keep;
      data.proposal.actions = data.proposal.actions.filter((a: CanvasAction) =>
        a.type !== 'execute_node_skill' || !done.has(data.proposal.idMap?.[a.nodeId] || a.nodeId));
      return db.prepare('UPDATE canvas_agent_messages SET metadata_json = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(data), row.id, userId).changes;
    })();
  }
  const update = db.prepare(
    `UPDATE canvas_agent_messages
     SET metadata_json = json_set(
       metadata_json,
       '$.proposal.status', ?,
       '$.proposal.error', ?,
       '$.proposal.partialSkipped', ?,
       '$.proposal.droppedConnects', ?,
       '$.proposal.reason', ?,
       '$.proposal.idMap', json(COALESCE(?, json_extract(metadata_json, '$.proposal.idMap'), '{}'))
     )
     WHERE user_id = ?
       AND json_extract(metadata_json, '$.proposal.id') = ?
       AND coalesce(json_extract(metadata_json, '$.proposal.status'), 'pending') NOT IN ('expired','discarded')
       AND (? = 0 OR json_extract(metadata_json, '$.proposal.status') = 'pending')
     RETURNING conversation_id AS conversationId, json_extract(metadata_json, '$.proposal.jobId') AS jobId,
       json_extract(metadata_json, '$.proposal.id') AS proposalId`
  );
  const params = [
    outcome.status,
    outcome.error,
    outcome.partialSkipped,
    outcome.droppedConnects,
    outcome.reason,
    outcome.idMap ? JSON.stringify(outcome.idMap) : null,
    userId,
    proposalId,
    outcome.reason === '已手动运行' || outcome.status === 'expired' ? 1 : 0,
  ];
  return db.transaction(() => {
    const rows = update.all(...params) as SettledProposal[];
    if (outcome.status !== 'discarded' && outcome.status !== 'expired') return rows.length;
    return finishWaitingProposals(db, userId, rows, outcome.status);
  })();
}

export function resolveCanvasAgentConversation(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  conversationId: string,
  firstMessage: string
): CanvasAgentConversation {
  const existing = conversationId
    ? getOwnedCanvasAgentConversation(db, userId, conversationId)
    : null;
  if (existing) {
    if (existing.canvas_id !== canvasId) {
      throw Object.assign(new Error("Agent 会话不属于当前画布"), { status: 403 });
    }
    return existing;
  }
  return createCanvasAgentConversation(db, userId, canvasId, resolveTaskTitle({ text: firstMessage }));
}

function normalizeTitle(value: string, fallback = "未命名对话"): string {
  const cleaned = String(value || "")
    // 标题里不要出现 {{节点}} 引用，读起来像乱码
    .replace(/\{\{[^{}]*\}\}/g, " ")
    .replace(/\{\{[^{}]*$/, " ")
    .replace(/@\S+/g, " ")
    .replace(/^[\s，,。.、:：;；\-–—]+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function parseMetadata(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
