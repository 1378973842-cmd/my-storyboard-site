import type Database from "better-sqlite3";
import { isActiveWatchNode } from '../core/autoWake.js';
import { finishAgentTurn } from './agentTurnStore.js';
import { v4 as uuidv4 } from "uuid";
import { remainingRunNodes, type AgentRunRecovery } from "../core/jobPlan";
import {
  isTerminalAgentJob,
  nextAgentJobStatus,
  type AgentJobEvent,
  type AgentJobStatus,
} from "../core/jobState";

export type AgentJob = {
  id: string;
  user_id: string;
  canvas_id: string;
  conversation_id: string;
  status: AgentJobStatus;
  step: number;
  step_total: number;
  request: Record<string, unknown>;
  result: Record<string, unknown>;
  observations: Array<Record<string, unknown>>;
  recovery?: AgentRunRecovery;
  watching_node_ids: string[];
  watching_started_at: number;
  error: string;
  created_at: number;
  updated_at: number;
  heartbeat_at: number;
  finished_at: number | null;
};

/** 心跳超过这个时长、又不是终止态，就认为这轮已经丢了。 */
const STALE_MS = 15 * 60 * 1000;

type JobRow = {
  id: string;
  user_id: string;
  canvas_id: string;
  conversation_id: string;
  status: string;
  step: number;
  step_total?: number;
  request_json: string;
  result_json: string;
  observations_json?: string;
  watching_node_ids?: string;
  watching_started_at?: number;
  error: string;
  created_at: number;
  updated_at: number;
  heartbeat_at: number;
  finished_at: number | null;
};

function parseJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function rowToJob(row: JobRow): AgentJob {
  let observations: Array<Record<string, unknown>> = [];
  let watchingNodeIds: string[] = [];
  try {
    const parsed = JSON.parse(String(row.observations_json || "[]"));
    observations = Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof item === "object" && !Array.isArray(item))
      : [];
  } catch {
    observations = [];
  }
  try {
    const parsed = JSON.parse(String(row.watching_node_ids || "[]"));
    watchingNodeIds = Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    watchingNodeIds = [];
  }
  return {
    id: row.id,
    user_id: row.user_id,
    canvas_id: row.canvas_id,
    conversation_id: row.conversation_id,
    status: row.status as AgentJobStatus,
    step: Number(row.step) || 0,
    step_total: Math.max(1, Number(row.step_total) || 1),
    request: parseJson(row.request_json),
    result: parseJson(row.result_json),
    observations,
    watching_node_ids: watchingNodeIds,
    watching_started_at: Number(row.watching_started_at) || 0,
    error: String(row.error || ""),
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
    heartbeat_at: Number(row.heartbeat_at) || 0,
    finished_at: row.finished_at == null ? null : Number(row.finished_at),
  };
}

export function initCanvasAgentJobSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_agent_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      canvas_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      status TEXT NOT NULL,
      step INTEGER NOT NULL DEFAULT 0,
      step_total INTEGER NOT NULL DEFAULT 1,
      request_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT NOT NULL DEFAULT '{}',
      observations_json TEXT NOT NULL DEFAULT '[]',
      watching_node_ids TEXT NOT NULL DEFAULT '[]',
      watching_started_at INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_jobs_owner
      ON canvas_agent_jobs(user_id, conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_jobs_status
      ON canvas_agent_jobs(status, updated_at DESC);
  `);
  ensureJobColumn(db, "step_total", "INTEGER NOT NULL DEFAULT 1");
  ensureJobColumn(db, "watching_node_ids", "TEXT NOT NULL DEFAULT '[]'");
  ensureJobColumn(db, "watching_started_at", "INTEGER NOT NULL DEFAULT 0");
  ensureJobColumn(db, "observations_json", "TEXT NOT NULL DEFAULT '[]'");
}

function ensureJobColumn(
  db: InstanceType<typeof Database>,
  column: string,
  definition: string,
): void {
  const columns = db.prepare("PRAGMA table_info(canvas_agent_jobs)").all() as Array<{ name: string }>;
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE canvas_agent_jobs ADD COLUMN ${column} ${definition}`);
  }
}

export function createAgentJob(
  db: InstanceType<typeof Database>,
  input: {
    userId: string;
    canvasId: string;
    conversationId: string;
    request?: Record<string, unknown>;
  },
): AgentJob {
  const now = Date.now();
  const id = uuidv4();
  db.prepare(
    `INSERT INTO canvas_agent_jobs (
       id, user_id, canvas_id, conversation_id, status, step,
       request_json, result_json, error, created_at, updated_at, heartbeat_at, finished_at
     ) VALUES (?, ?, ?, ?, 'queued', 0, ?, '{}', '', ?, ?, ?, NULL)`
  ).run(
    id,
    input.userId,
    input.canvasId,
    input.conversationId,
    JSON.stringify(input.request || {}),
    now,
    now,
    now,
  );
  const job = getAgentJob(db, input.userId, id);
  if (!job) throw new Error("作业创建失败");
  return job;
}

export function getAgentJob(
  db: InstanceType<typeof Database>,
  userId: string,
  jobId: string,
): AgentJob | null {
  const row = db.prepare(
    `SELECT * FROM canvas_agent_jobs WHERE id = ? AND user_id = ?`
  ).get(jobId, userId) as JobRow | undefined;
  return row ? rowToJob(row) : null;
}

/** 普通追问再多也不能把待核验批次挤出最近 20 条作业。 */
export function latestWatchingJob(
  db: InstanceType<typeof Database>, userId: string, conversationId: string,
): AgentJob | null {
  const row = db.prepare(
    `SELECT * FROM canvas_agent_jobs WHERE user_id = ? AND conversation_id = ?
     AND (watching_started_at > 0 OR watching_node_ids <> '[]') ORDER BY watching_started_at DESC, rowid DESC LIMIT 1`
  ).get(userId, conversationId) as JobRow | undefined;
  return row && row.status !== 'cancelled' && row.watching_node_ids !== '[]' ? rowToJob(row) : null;
}

/** 不改监听起点，否则旧回执会被当成新批次。保留空批次作为边界，避免唤回更旧的任务。 */
export function pruneDeletedWatchTargets(
  db: InstanceType<typeof Database>, job: AgentJob, nodes: readonly Record<string, unknown>[],
) {
  const live = new Set(nodes.filter(isActiveWatchNode).map(n => n.id));
  const ids = job.watching_node_ids.filter(id => live.has(id));
  if (ids.length !== job.watching_node_ids.length) {
    db.prepare("UPDATE canvas_agent_jobs SET watching_node_ids=? WHERE id=? AND user_id=? AND watching_node_ids=?")
      .run(JSON.stringify(ids), job.id, job.user_id, JSON.stringify(job.watching_node_ids));
  }
  return ids;
}

export function listAgentJobs(
  db: InstanceType<typeof Database>,
  userId: string,
  filter: { conversationId?: string; activeOnly?: boolean; limit?: number } = {},
): AgentJob[] {
  const limit = Math.min(Math.max(Math.floor(Number(filter.limit) || 20), 1), 100);
  const conversationId = String(filter.conversationId || "").trim();
  // 先过滤再限条数，避免最近的普通问答遮住仍在执行的作业。
  const rows = db.prepare(`SELECT * FROM canvas_agent_jobs WHERE user_id = ?
    ${conversationId ? 'AND conversation_id = ?' : ''}
    ${filter.activeOnly ? "AND status IN ('queued','running','waiting_approval','executing')" : ''}
    ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).all(userId, ...(conversationId ? [conversationId] : []), limit) as JobRow[];
  return rows.map(rowToJob);
}

/** 服务重启和刷新共用同一份付费任务证据。只返回本作业目标的状态，不暴露上游编号。 */
export function reconcileAgentJob(
  db: InstanceType<typeof Database>, job: AgentJob, boot = false,
): AgentJob {
  const interrupted = boot || isStaleAgentJob(job);
  const settle = (error?: string) => transitionAgentJob(db, job.user_id, job.id, error ? 'fail' : 'finish',
    { error, result: { recovered: true } }) || job;
  const reason = boot ? '服务端重启，上一轮已中断' : '太久没有心跳：服务端重启或页面已关闭';
  if (job.status === 'running' && interrupted) return settle(reason);
  if (job.status !== 'executing') return job;
  const targets = Array.isArray(job.result.runNodeIds) ? job.result.runNodeIds.map(String).filter(Boolean) : job.watching_node_ids;
  if (!targets.length) return interrupted ? settle(reason) : job;
  // 旧库未就绪时不给出可续跑证明。只有下游已受理、尚未生成观察的窗口也必须防重。
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='canvas_tasks'").get()) {
    return interrupted ? settle('未能核实媒体任务账本，已停止自动恢复') : job;
  }
  const rows = db.prepare(`
    SELECT node_id, status, upstream_task_id <> '' AS paid FROM canvas_tasks
    WHERE user_id = ? AND canvas_id = ? AND node_id IN (SELECT value FROM json_each(?))
      AND (created_at >= ? OR status IN ('queued', 'running')
        OR (upstream_task_id <> '' AND status NOT IN ('succeeded', 'failed')))`
  ).all(job.user_id, job.canvas_id, JSON.stringify(targets), job.created_at) as Array<{
    node_id: string; status: string; paid: number;
  }>;
  const recovery: AgentRunRecovery = {
    submittedNodeIds: [...new Set(rows.filter(row => row.paid || ['queued', 'running', 'succeeded', 'failed'].includes(row.status))
      .map(row => row.node_id))],
    pendingNodeIds: [...new Set(rows.filter(row => row.status === 'queued' || row.status === 'running'
      || (row.paid && row.status !== 'succeeded' && row.status !== 'failed')).map(row => row.node_id))],
  };
  if (recovery.pendingNodeIds.length) return { ...job, recovery };
  const failure = job.observations.find(item => item.outcome === 'failed' && targets.includes(String(item.nodeId)));
  if (failure || rows.some(row => row.status === 'failed')) {
    return settle(String(failure?.error || '部分生成任务失败，已提交的任务不会重复提交'));
  }
  if (!remainingRunNodes(targets, job.observations, recovery).length) return settle();
  if (interrupted && (!boot || !rows.length)) return settle(reason);
  return { ...job, recovery };
}

/**
 * 用事件推进一步。状态机不认的事件返回 null，调用方当作「已经推进过」处理，不重复写。
 */
export function transitionAgentJob(
  db: InstanceType<typeof Database>,
  userId: string,
  jobId: string,
  event: AgentJobEvent,
  patch: { step?: number; result?: Record<string, unknown>; error?: string } = {},
): AgentJob | null {
  const current = getAgentJob(db, userId, jobId);
  if (!current) return null;
  // 旧面板在普通追问前也会发送 superseded。
  if (event === 'finish' && patch.result?.superseded && current.status === 'waiting_approval'
    && current.result.proposalId) return current;
  if (event === 'finish' && current.status === 'executing') {
    if (patch.result?.superseded) return current;
    const failure = current.observations.find(item => item.outcome === 'failed');
    if (failure || ['failed', 'exec_failed'].includes(String(patch.result?.status))) {
      event = 'fail';
      patch = { ...patch, error: String(patch.error || failure?.error || '生成任务执行失败') };
    }
  }
  const next = nextAgentJobStatus(current.status, event);
  if (!next) return null;
  const now = Date.now();
  const result = patch.result
    ? { ...current.result, ...patch.result }
    : current.result;
  db.prepare(
    `UPDATE canvas_agent_jobs
     SET status = ?, step = ?, result_json = ?, error = ?, updated_at = ?, heartbeat_at = ?, finished_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(
    next,
    patch.step == null ? current.step : Math.floor(Number(patch.step) || 0),
    JSON.stringify(result),
    patch.error == null ? current.error : patch.error,
    now,
    now,
    isTerminalAgentJob(next) ? now : null,
    jobId,
    userId,
  );
  return getAgentJob(db, userId, jobId);
}

/** 一步跑完的观察。多步续跑（C）和服务端判定（B）都从这里接。 */
export function appendAgentJobObservation(
  db: InstanceType<typeof Database>,
  userId: string,
  jobId: string,
  observation: Record<string, unknown>,
): AgentJob | null {
  const current = getAgentJob(db, userId, jobId);
  if (!current) return null;
  const now = Date.now();
  const observations = [...current.observations, observation].slice(-50);
  const step = Math.min(current.step_total, current.step + 1);
  db.prepare(
    `UPDATE canvas_agent_jobs
     SET observations_json = ?, step = ?, updated_at = ?, heartbeat_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(JSON.stringify(observations), step, now, now, jobId, userId);
  return getAgentJob(db, userId, jobId);
}

/** 计划有几步。一步一批时是 1；拆成逐节点执行（C）时就是节点数。 */
export function setAgentJobSteps(
  db: InstanceType<typeof Database>,
  userId: string,
  jobId: string,
  stepTotal: number,
): void {
  const total = Math.max(1, Math.floor(Number(stepTotal) || 1));
  db.prepare(
    `UPDATE canvas_agent_jobs SET step_total = ?, updated_at = ? WHERE id = ? AND user_id = ?`
  ).run(total, Date.now(), jobId, userId);
}

/** 记录一批等待生成完成的节点；刷新/离线后 pending-wakeup 用它续接。 */
export function setAgentJobWatchingNodeIds(
  db: InstanceType<typeof Database>,
  userId: string,
  jobId: string,
  nodeIds: unknown[],
): void {
  const watching = [...new Set(nodeIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 60);
  const now = Date.now();
  db.prepare(
    `UPDATE canvas_agent_jobs SET watching_node_ids = ?, watching_started_at = ?, updated_at = ?, heartbeat_at = ? WHERE id = ? AND user_id = ?`
  ).run(JSON.stringify(watching), now, now, now, jobId, userId);
}

/** 流还开着就说明这轮还活着，顺手续心跳。 */
export function touchAgentJob(
  db: InstanceType<typeof Database>,
  userId: string,
  jobId: string,
): void {
  const now = Date.now();
  db.prepare(
    `UPDATE canvas_agent_jobs SET heartbeat_at = ? WHERE id = ? AND user_id = ?`
  ).run(now, jobId, userId);
}

/** 同一 Job 可 continue 多次。只接受当前会话最新一轮的精确停止请求。 */
export function cancelAgentJobTurn(
  db: InstanceType<typeof Database>, userId: string, conversationId: string, jobId: string, turnId: string,
): boolean {
  if (!jobId || !turnId) return false;
  const turn = db.prepare(`SELECT id, job_id, status FROM canvas_agent_turns
    WHERE user_id=? AND conversation_id=? ORDER BY rowid DESC LIMIT 1`)
    .get(userId, conversationId) as { id: string; job_id: string; status: string } | undefined;
  if (turn?.id !== turnId || turn.job_id !== jobId) return false;
  const job = getAgentJob(db, userId, jobId);
  if (job?.conversation_id !== conversationId) return false;
  // 浏览器先 abort 时，close 回调可能已结算该轮。此时只补用户停止标记。
  if (turn.status === 'aborted' && job.status === 'cancelled') return true;
  if (turn.status !== 'running' || job.status !== 'running') return false;
  if (!transitionAgentJob(db, userId, jobId, 'cancel')) return false;
  finishAgentTurn(db, turnId, { status: 'aborted' });
  db.prepare("UPDATE canvas_agent_jobs SET watching_node_ids='[]' WHERE id=? AND user_id=?").run(jobId, userId);
  return true;
}

/** 心跳停了、又没结束的作业。重连时用它判断「这轮是不是已经丢了」。 */
export function isStaleAgentJob(job: AgentJob, now = Date.now()): boolean {
  if (isTerminalAgentJob(job.status)) return false;
  const beat = job.heartbeat_at || job.updated_at || job.created_at;
  return now - beat > STALE_MS;
}

export function deleteAgentJobsForConversation(
  db: InstanceType<typeof Database>,
  conversationId: string,
): void {
  db.prepare("DELETE FROM canvas_agent_jobs WHERE conversation_id = ?").run(conversationId);
}

export function deleteAgentJobsForCanvas(
  db: InstanceType<typeof Database>,
  canvasId: string,
): void {
  db.prepare("DELETE FROM canvas_agent_jobs WHERE canvas_id = ?").run(canvasId);
}
