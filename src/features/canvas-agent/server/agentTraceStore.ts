import type Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';

export type AgentTraceKind = 'llm' | 'tool' | 'compact';

export type AgentTraceInput = {
  userId: string;
  canvasId?: string;
  conversationId?: string;
  turnId: string;
  seq?: number;
  round?: number;
  kind: AgentTraceKind;
  name: string;
  ok?: boolean;
  durationMs?: number;
  argsJson?: unknown;
  resultSummary?: unknown;
  error?: unknown;
  inputTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  finishReason?: string;
  createdAt?: number;
};

export type AgentTraceRow = {
  id: string;
  user_id: string;
  canvas_id: string;
  conversation_id: string;
  turn_id: string;
  seq: number;
  round: number;
  kind: AgentTraceKind;
  name: string;
  ok: number;
  duration_ms: number;
  args_json: string;
  result_summary: string;
  error: string;
  input_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  output_tokens: number;
  finish_reason: string;
  created_at: number;
};

/** 同一 turn 共用路由时钟。提问卡可能晚于生成它的 LLM Trace 才发布。 */
export function turnLatency(start: number, onFirst: () => void, now = Date.now) {
  const timings = {
    routePrepMs: null as number | null,
    firstVisibleDeltaMs: null as number | null,
    firstAskMs: null as number | null,
  };
  return {
    timings,
    mark(key: 'firstVisibleDeltaMs' | 'firstAskMs') {
      if (timings[key] !== null) return false;
      const first = timings.firstVisibleDeltaMs === null && timings.firstAskMs === null;
      timings[key] = Math.max(0, now() - start);
      if (first) onFirst();
      return true;
    },
  };
}

export function updateVisibleTimings(db: InstanceType<typeof Database>, userId: string, turnId: string,
  timings: ReturnType<typeof turnLatency>['timings']) {
  try {
    db.prepare(`UPDATE canvas_agent_traces SET args_json=json_set(args_json,
      '$.firstVisibleDeltaMs', ?, '$.firstAskMs', ?)
      WHERE turn_id=? AND user_id=? AND kind='llm' AND json_valid(args_json)`)
      .run(timings.firstVisibleDeltaMs, timings.firstAskMs, turnId, userId);
  } catch { /* 观测写入失败不能影响已发送的正文或卡片。 */ }
}

const MAX_TRACE_TEXT = 2000;
const IMAGE_DATA_RE = /data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=\s]+/gi;

export function initCanvasAgentTraceSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_agent_traces (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      canvas_id TEXT NOT NULL DEFAULT '',
      conversation_id TEXT NOT NULL DEFAULT '',
      turn_id TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      round INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      ok INTEGER NOT NULL DEFAULT 1,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      args_json TEXT NOT NULL DEFAULT '',
      result_summary TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      finish_reason TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_traces_turn_seq
      ON canvas_agent_traces(turn_id, seq ASC);
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_traces_user_created
      ON canvas_agent_traces(user_id, created_at DESC);
  `);
}

function traceText(value: unknown, max = MAX_TRACE_TEXT): string {
  if (value === undefined || value === null || value === '') return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  text = String(text || '').replace(IMAGE_DATA_RE, '[image/base64 omitted]');
  if (!text) return '';
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function finiteInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

function nextSeq(db: InstanceType<typeof Database>, turnId: string): number {
  const row = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM canvas_agent_traces WHERE turn_id = ?').get(turnId) as { seq?: number };
  return finiteInt(row?.seq) + 1;
}

/** Pure best-effort write. Trace persistence must never break the agent turn. */
export function recordAgentTrace(
  db: InstanceType<typeof Database> | null | undefined,
  input: AgentTraceInput,
): void {
  if (!db || !input?.turnId) return;
  try {
    const seq = finiteInt(input.seq) || nextSeq(db, String(input.turnId));
    db.prepare(`
      INSERT INTO canvas_agent_traces (
        id, user_id, canvas_id, conversation_id, turn_id, seq, round, kind, name,
        ok, duration_ms, args_json, result_summary, error,
        input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens,
        finish_reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uuidv4(),
      String(input.userId || ''),
      String(input.canvasId || ''),
      String(input.conversationId || ''),
      String(input.turnId),
      seq,
      finiteInt(input.round),
      input.kind === 'llm' ? 'llm' : input.kind === 'compact' ? 'compact' : 'tool',
      String(input.name || ''),
      input.ok === false ? 0 : 1,
      finiteInt(input.durationMs),
      traceText(input.argsJson),
      traceText(input.resultSummary),
      traceText(input.error),
      finiteInt(input.inputTokens),
      finiteInt(input.cacheCreationTokens),
      finiteInt(input.cacheReadTokens),
      finiteInt(input.outputTokens),
      String(input.finishReason || ''),
      finiteInt(input.createdAt) || Date.now(),
    );
  } catch {
    // Observability is intentionally fail-open: never block model/tool execution.
  }
}

export function listTurnTraces(
  db: InstanceType<typeof Database>,
  userId: string,
  turnId: string,
): AgentTraceRow[] {
  return db.prepare(`
    SELECT * FROM canvas_agent_traces
    WHERE user_id = ? AND turn_id = ?
    ORDER BY seq ASC, created_at ASC
  `).all(String(userId || ''), String(turnId || '')) as AgentTraceRow[];
}

export function listRecentTraces(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId = '',
  limit = 30,
  conversationId = '',
): AgentTraceRow[] {
  const safeLimit = Math.max(1, Math.min(200, finiteInt(limit) || 30));
  const where = ['user_id = ?'];
  const params: unknown[] = [String(userId || '')];
  if (canvasId) {
    where.push('canvas_id = ?');
    params.push(String(canvasId));
  }
  if (conversationId) {
    where.push('conversation_id = ?');
    params.push(String(conversationId));
  }
  params.push(safeLimit);
  return db.prepare(`
    SELECT * FROM canvas_agent_traces
    WHERE ${where.join(' AND ')}
    ORDER BY created_at DESC, seq DESC
    LIMIT ?
  `).all(...params) as AgentTraceRow[];
}
