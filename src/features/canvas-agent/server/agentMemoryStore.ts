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

export type AgentMemoryRecallScope = "all" | "project" | "user";

export type AgentMemoryRecallOptions = {
  query?: string;
  scope?: AgentMemoryRecallScope;
  limit?: number;
};

export type RecalledAgentMemory = AgentMemoryRow & { scope: AgentMemoryScope };

const PREFERENCE_QUERY_ALIASES = [
  '偏好', '风格', '忌口', '雷区', '否决', '禁止', '禁忌', '画风', '调性', '口味', '审美', '不要',
  'preference', 'veto', 'style', 'ban', 'avoid',
] as const;

const FACT_QUERY_ALIASES = [
  '设定', '事实', '角色', '锚点', '背景', '世界观', '人物', '场景',
  'fact', 'character', 'anchor', 'setting',
] as const;

/**
 * 纯函数记忆按需检索引擎：
 * - 无 query 时返回作用域内最近更新的 limit 条（all 作用域下项目记忆优先）；
 * - 有 query 时按空白/标点分词做大小写不敏感匹配，并结合 kind 中英文语义别名与 user 全局兜底。
 */
export function recallFromMemoryItems(
  items: ReadonlyArray<{
    kind: string;
    key: string;
    value: string;
    source?: string;
    updated_at?: number;
    scope?: AgentMemoryScope;
  }>,
  options?: AgentMemoryRecallOptions,
): RecalledAgentMemory[] {
  const scope: AgentMemoryRecallScope =
    options?.scope === "project" || options?.scope === "user" ? options.scope : "all";
  const rawLimit = options?.limit !== undefined ? Math.floor(Number(options.limit)) : 10;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(30, rawLimit) : 10;

  const candidates: RecalledAgentMemory[] = items
    .map((item) => ({
      kind: normalizeMemoryKind(item.kind) || "fact",
      key: String(item.key || ""),
      value: String(item.value || ""),
      source: String(item.source || ""),
      updated_at: Number(item.updated_at) || 0,
      scope: (item.scope === "user" ? "user" : "project") as AgentMemoryScope,
    }))
    .filter((item) => item.key.trim() && item.value.trim())
    .filter((item) => (scope === "all" ? true : item.scope === scope));

  const query = String(options?.query || "").trim();
  if (!query) {
    return candidates
      .sort((a, b) => {
        if (scope === "all" && a.scope !== b.scope) {
          return a.scope === "project" ? -1 : 1;
        }
        return b.updated_at - a.updated_at;
      })
      .slice(0, limit);
  }

  let tokens = memoryQueryTokens(query);
  if (!tokens.length) {
    const fallback = query
      .toLowerCase()
      .split(/[\s,，。；;、:：!！?？()（）\[\]【】"'“”‘’]+/)
      .map((part) => part.trim())
      .filter(Boolean);
    tokens = fallback.length ? [...new Set(fallback)] : [query.toLowerCase()];
  }

  const queryLower = query.toLowerCase();
  const wantsPreference = PREFERENCE_QUERY_ALIASES.some((alias) => queryLower.includes(alias) || tokens.includes(alias));
  const wantsFact = FACT_QUERY_ALIASES.some((alias) => queryLower.includes(alias) || tokens.includes(alias));

  const matchedItems = candidates
    .map((item) => {
      const key = item.key.toLowerCase();
      const value = item.value.toLowerCase();
      const kind = item.kind.toLowerCase();
      let base = 0;
      for (const token of tokens) {
        if (key.includes(token)) base += 3;
        if (value.includes(token)) base += 2;
        if (kind.includes(token)) base += 1;
      }
      if (item.kind === "preference" && wantsPreference) base += 1.5;
      if (item.kind === "fact" && wantsFact) base += 1.5;
      if (!base) return null;
      const scopeWeight = item.scope === "project" ? 1.15 : 1;
      const score = Math.round(base * scopeWeight * 1000) / 1000;
      return { item, score };
    })
    .filter((entry): entry is { item: RecalledAgentMemory; score: number } => Boolean(entry))
    .sort((a, b) => (
      b.score - a.score
      || (a.item.scope === b.item.scope ? 0 : a.item.scope === "project" ? -1 : 1)
      || b.item.updated_at - a.item.updated_at
    ))
    .map((entry) => entry.item);

  // 若用户在 user 全局作用域有长期记录，但本次 query 因用词差异未命中任何 scope='user' 条目，
  // 兜底附带最近最多 5 条全局记忆，避免跨画布开局漏掉硬雷区或长期偏好。
  if (scope !== "project" && !matchedItems.some((item) => item.scope === "user")) {
    const fallbackUserItems = candidates
      .filter((item) => item.scope === "user")
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 5);
    if (fallbackUserItems.length > 0) {
      const deduped: RecalledAgentMemory[] = [];
      const seen = new Set<string>();
      const pushUnique = (item: RecalledAgentMemory) => {
        const sig = `${item.scope}:${item.kind}:${item.key}`;
        if (seen.has(sig)) return;
        seen.add(sig);
        deduped.push(item);
      };
      const headBudget = matchedItems.length + fallbackUserItems.length <= limit
        ? matchedItems.length
        : Math.max(0, limit - fallbackUserItems.length);
      for (const item of matchedItems.slice(0, headBudget)) pushUnique(item);
      for (const item of fallbackUserItems) pushUnique(item);
      return deduped.slice(0, limit);
    }
  }

  return matchedItems.slice(0, limit);
}

/**
 * Pull-only 数据库记忆检索入口：支持 scope=all/project/user、关键词匹配与最近更新降序。
 */
export function recallAgentMemory(
  db: InstanceType<typeof Database>,
  userId: string,
  canvasId: string,
  options?: AgentMemoryRecallOptions,
): RecalledAgentMemory[] {
  const scope: AgentMemoryRecallScope =
    options?.scope === "project" || options?.scope === "user" ? options.scope : "all";
  const project = scope !== "user" && canvasId
    ? listAgentMemory(db, userId, canvasId, MAX_FACTS).map((row) => ({ ...row, scope: "project" as const }))
    : [];
  const user = scope !== "project"
    ? listAgentMemory(db, userId, "", MAX_FACTS).map((row) => ({ ...row, scope: "user" as const }))
    : [];
  return recallFromMemoryItems([...project, ...user], { ...options, scope });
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
