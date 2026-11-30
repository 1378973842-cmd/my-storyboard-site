import type Database from "better-sqlite3";

export type AgentMemoryKind = "fact" | "preference";

export type AgentMemoryScope = "project" | "user";

export type AgentMemoryRow = {
  kind: AgentMemoryKind;
  key: string;
  value: string;
  source: string;
  updated_at: number;
  scope?: AgentMemoryScope;
};

const MAX_FACTS = 60;
const MAX_VALUE = 400;

export function initCanvasAgentMemorySchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_agent_memory (
      user_id TEXT NOT NULL,
      canvas_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'agent',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, canvas_id, kind, key)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_memory_recency
      ON canvas_agent_memory(user_id, canvas_id, updated_at DESC);
  `);
}

export function normalizeMemoryKind(value: unknown): AgentMemoryKind | null {
  const kind = String(value || "").trim();
  return kind === "fact" || kind === "preference" ? kind : null;
}

/** 返回落库后的行；key 或 value 为空时返回 null。 */
export function upsertAgentMemory(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  input: { kind: unknown; key: unknown; value: unknown; source?: string },
): AgentMemoryRow | null {
  const kind = normalizeMemoryKind(input.kind);
  const key = String(input.key || "").trim().slice(0, 80);
  const value = String(input.value || "").trim().slice(0, MAX_VALUE);
  if (!kind || !key || !value) return null;
  const now = Date.now();
  db.prepare(
    `INSERT INTO canvas_agent_memory (user_id, canvas_id, kind, key, value, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, canvas_id, kind, key) DO UPDATE SET
       value = excluded.value,
       source = excluded.source,
       updated_at = excluded.updated_at`
  ).run(userId, canvasId, kind, key, value, String(input.source || "agent").slice(0, 40), now);
  return { kind, key, value, source: String(input.source || "agent"), updated_at: now };
}

export function listAgentMemory(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  limit = 20,
): AgentMemoryRow[] {
  const rows = db.prepare(
    `SELECT kind, key, value, source, updated_at FROM canvas_agent_memory
     WHERE user_id = ? AND canvas_id = ?
     ORDER BY updated_at DESC LIMIT ?`
  ).all(userId, canvasId, Math.min(Math.max(Math.floor(limit) || 20, 1), MAX_FACTS)) as AgentMemoryRow[];
  return rows.map((row) => ({
    kind: normalizeMemoryKind(row.kind) || "fact",
    key: String(row.key || ""),
    value: String(row.value || ""),
    source: String(row.source || ""),
    updated_at: Number(row.updated_at) || 0,
  }));
}

/** 当前项目记忆 + 跨项目 user 偏好，按更新时间混排，并标明作用域。 */
export function listScopedAgentMemory(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  limit = 20,
): Array<AgentMemoryRow & { scope: AgentMemoryScope }> {
  const safeLimit = Math.min(Math.max(Math.floor(limit) || 20, 1), MAX_FACTS);
  const userLimit = Math.min(5, safeLimit);
  const projectLimit = Math.max(0, safeLimit - userLimit);
  const project = canvasId && projectLimit
    ? listAgentMemory(db, userId, canvasId, projectLimit).map((row) => ({ ...row, scope: "project" as const }))
    : [];
  const user = listAgentMemory(db, userId, "", userLimit).map((row) => ({ ...row, scope: "user" as const }));
  return [...project, ...user]
    .sort((a, b) => b.updated_at - a.updated_at)
    .slice(0, safeLimit);
}

function memoryQueryTokens(query: string): string[] {
  const text = String(query || "").toLowerCase().trim();
  if (!text) return [];
  const tokens = new Set<string>();
  const parts = text.split(/[\s,，。；;、:：!！?？()（）\[\]【】"'“”‘’]+/).filter(Boolean);
  for (const part of parts) {
    for (const word of part.match(/[a-z0-9_]+/g) || []) {
      if (word.length >= 2) tokens.add(word);
    }
    for (const sequence of part.match(/[\u4e00-\u9fff]+/g) || []) {
      if (sequence.length <= 4) tokens.add(sequence);
      for (let size = 2; size <= Math.min(3, sequence.length); size += 1) {
        for (let index = 0; index <= sequence.length - size; index += 1) {
          tokens.add(sequence.slice(index, index + size));
        }
      }
    }
  }
  return [...tokens].filter((token) => token.length >= 2);
}

export type RankedAgentMemory = {
  kind: AgentMemoryKind;
  key: string;
  value: string;
  source: string;
  updated_at: number;
  scope: AgentMemoryScope;
  score: number;
};

/**
 * 纯函数相关度排序：中英文拆词、key > value > kind、project > user、时间新鲜度。
 * 只返回真正命中的记忆，避免 recall_memory 把整张表塞回模型。
 */
export function rankAgentMemories(
  items: ReadonlyArray<{ kind: string; key: string; value: string; updated_at?: number; scope?: AgentMemoryScope }>,
  query: string,
  limit = 12,
): RankedAgentMemory[] {
  const tokens = memoryQueryTokens(query);
  if (!tokens.length) return [];
  const now = Date.now();
  const ranked = items.map((item) => {
    const key = String(item.key || "").toLowerCase();
    const value = String(item.value || "").toLowerCase();
    const kind = String(item.kind || "").toLowerCase();
    let base = 0;
    for (const token of tokens) {
      if (key.includes(token)) base += 3;
      if (value.includes(token)) base += 2;
      if (kind.includes(token)) base += 1;
    }
    if (!base) return null;
    const scope = item.scope === "user" ? "user" : "project";
    const scopeWeight = scope === "project" ? 1.15 : 1;
    const updatedAt = Number(item.updated_at) || 0;
    const age = Math.max(0, now - updatedAt);
    const freshness = Math.max(0, 1 - age / (30 * 24 * 60 * 60 * 1000));
    const score = base * scopeWeight * (1 + freshness * 0.2);
    return {
      kind: normalizeMemoryKind(item.kind) || "fact",
      key: String(item.key || ""),
      value: String(item.value || ""),
      source: "",
      updated_at: updatedAt,
      scope,
      score: Math.round(score * 1000) / 1000,
    } as RankedAgentMemory;
  }).filter((item): item is RankedAgentMemory => Boolean(item));
  return ranked
    .sort((a, b) => b.score - a.score || b.updated_at - a.updated_at)
    .slice(0, Math.max(0, Math.min(50, Math.floor(limit) || 12)));
}

export function deleteAgentMemory(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  kind: unknown,
  key: string,
): boolean {
  const normalized = normalizeMemoryKind(kind);
  if (!normalized) return false;
  const result = db.prepare(
    `DELETE FROM canvas_agent_memory WHERE user_id = ? AND canvas_id = ? AND kind = ? AND key = ?`
  ).run(userId, canvasId, normalized, String(key || "").trim());
  return Number(result.changes) > 0;
}

export function deleteAgentMemoryForCanvas(
  db: InstanceType<typeof Database>,
  canvasId: string,
): void {
  try {
    db.prepare("DELETE FROM canvas_agent_memory WHERE canvas_id = ?").run(canvasId);
  } catch {
    /* 老库还没建内存表 */
  }
}
