import type Database from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import { calculateLlmCost, pricingNote, type LlmUsageTokens } from "../core/llmPricing.js";

export type LlmUsageRow = {
  model: string;
  input_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  output_tokens: number;
  cost_usd: number;
  cache_saved_usd: number;
  is_estimated: number;
  created_at: number;
};

function backfillEstimatedUsage(db: InstanceType<typeof Database>): void {
  const days = Math.max(1, Number(process.env.BILLING_BACKFILL_DAYS) || 90);
  const since = Date.now() - days * 86_400_000;
  let messages: Array<{
    id: string;
    conversation_id: string;
    content: string;
    metadata_json: string;
    created_at: number;
  }> = [];
  try {
    messages = db.prepare(
      `SELECT id, conversation_id, content, metadata_json, created_at
         FROM canvas_agent_messages
        WHERE role = 'assistant' AND created_at >= ?
          AND metadata_json LIKE '%contextUsage%'
        ORDER BY created_at ASC`,
    ).all(since) as typeof messages;
  } catch {
    return;
  }
  const insert = db.prepare(
    `INSERT INTO canvas_agent_llm_usage
      (id, user_id, canvas_id, conversation_id, turn_id, model,
       input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens,
       cost_usd, cache_saved_usd, is_estimated, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  );
  const conversationStmt = db.prepare(
    'SELECT user_id, canvas_id FROM canvas_agent_conversations WHERE id = ?',
  );
  const turnStmt = db.prepare(
    `SELECT id, model FROM canvas_agent_turns
      WHERE conversation_id = ? AND started_at <= ?
      ORDER BY started_at DESC LIMIT 1`,
  );
  const fallbackModel = String(process.env.TEXT_MODEL || 'anthropic/claude-sonnet-5.5');
  for (const message of messages) {
    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(message.metadata_json || '{}') as Record<string, unknown>;
    } catch {
      continue;
    }
    const rawUsage = metadata.contextUsage;
    if (!rawUsage || typeof rawUsage !== 'object') continue;
    const usage = rawUsage as { usedTokens?: unknown; cacheReadTokens?: unknown };
    const used = Math.max(0, Number(usage.usedTokens) || 0);
    const cacheRead = Math.max(0, Number(usage.cacheReadTokens) || 0);
    if (!used && !cacheRead) continue;
    const conversation = conversationStmt.get(message.conversation_id) as {
      user_id?: string;
      canvas_id?: string;
    } | undefined;
    if (!conversation?.user_id) continue;
    let turn: { id?: string; model?: string } | undefined;
    try {
      turn = turnStmt.get(message.conversation_id, message.created_at) as typeof turn;
    } catch {
      turn = undefined;
    }
    const model = String(turn?.model || fallbackModel);
    const inputTokens = Math.max(0, used - cacheRead);
    const outputTokens = Math.ceil(String(message.content || '').length / 4);
    const cost = calculateLlmCost(model, {
      inputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens: cacheRead,
      outputTokens,
    });
    insert.run(
      uuidv4(),
      conversation.user_id,
      conversation.canvas_id || '',
      message.conversation_id,
      turn?.id || '',
      model,
      inputTokens,
      0,
      cacheRead,
      outputTokens,
      cost.costUsd,
      cost.cacheSavedUsd,
      message.created_at,
    );
  }
}

export function initCanvasAgentLlmUsageSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_agent_llm_usage (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      canvas_id TEXT NOT NULL DEFAULT '',
      conversation_id TEXT NOT NULL DEFAULT '',
      turn_id TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      cache_saved_usd REAL NOT NULL DEFAULT 0,
      is_estimated INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_agent_llm_usage_user_created
      ON canvas_agent_llm_usage(user_id, created_at DESC);
  `);
  const columns = db.prepare('PRAGMA table_info(canvas_agent_llm_usage)').all() as Array<{ name?: string }>;
  if (!columns.some((column) => column.name === 'is_estimated')) {
    db.exec('ALTER TABLE canvas_agent_llm_usage ADD COLUMN is_estimated INTEGER NOT NULL DEFAULT 0');
  }
  const count = db.prepare('SELECT COUNT(*) AS n FROM canvas_agent_llm_usage').get() as { n?: number };
  if (!Number(count?.n)) backfillEstimatedUsage(db);
}

export function recordLlmUsage(
  db: InstanceType<typeof Database>,
  input: {
    userId: string;
    canvasId?: string;
    conversationId?: string;
    turnId?: string;
    model: string;
    usage: {
      prompt_tokens?: number;
      completion_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  },
): void {
  const prompt = Number(input.usage.prompt_tokens) || 0;
  const cacheCreation = Number(input.usage.cache_creation_input_tokens) || 0;
  const cacheRead = Number(input.usage.cache_read_input_tokens) || 0;
  const output = Number(input.usage.completion_tokens) || 0;
  const inputTokens = Math.max(0, prompt - cacheCreation - cacheRead);
  const cost = calculateLlmCost(input.model, {
    inputTokens,
    cacheCreationTokens: cacheCreation,
    cacheReadTokens: cacheRead,
    outputTokens: output,
  });
  db.prepare(
    `INSERT INTO canvas_agent_llm_usage
      (id, user_id, canvas_id, conversation_id, turn_id, model,
       input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens,
       cost_usd, cache_saved_usd, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uuidv4(),
    input.userId,
    input.canvasId || '',
    input.conversationId || '',
    input.turnId || '',
    input.model,
    inputTokens,
    cacheCreation,
    cacheRead,
    output,
    cost.costUsd,
    cost.cacheSavedUsd,
    Date.now(),
  );
}

function localDate(ms: number): string {
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export type BillingSummary = {
  summary: {
    totalCostUsd: number;
    claudeCostUsd: number;
    qwenCostUsd: number;
    otherCostUsd: number;
    cacheSavedUsd: number;
    totalCalls: number;
    totalInputTokens: number;
    totalCacheReadTokens: number;
    totalOutputTokens: number;
  };
  byModel: Array<{
    model: string;
    calls: number;
    inputTokens: number;
    cacheCreationTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    costUsd: number;
    cacheSavedUsd: number;
    estimatedCalls: number;
  }>;
  byDate: Array<{
    date: string;
    calls: number;
    claudeCostUsd: number;
    qwenCostUsd: number;
    otherCostUsd: number;
    totalCostUsd: number;
    estimatedCalls: number;
  }>;
  pricingNote: string;
};

export function queryBillingSummary(
  db: InstanceType<typeof Database>,
  userId: string,
  startAt: number,
  endAt: number,
): BillingSummary {
  const rows = db.prepare(
    `SELECT model, input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens,
            cost_usd, cache_saved_usd, is_estimated, created_at
       FROM canvas_agent_llm_usage
      WHERE user_id = ? AND created_at >= ? AND created_at < ?
      ORDER BY created_at DESC`,
  ).all(userId, startAt, endAt) as LlmUsageRow[];
  const summary = {
    totalCostUsd: 0, claudeCostUsd: 0, qwenCostUsd: 0, otherCostUsd: 0,
    cacheSavedUsd: 0, totalCalls: 0, totalInputTokens: 0, totalCacheReadTokens: 0, totalOutputTokens: 0,
  };
  const models = new Map<string, BillingSummary['byModel'][number]>();
  const dates = new Map<string, BillingSummary['byDate'][number]>();
  for (const row of rows) {
    const cost = Number(row.cost_usd) || 0;
    const isClaude = /^anthropic\/claude/i.test(row.model);
    const isQwen = /^qwen\//i.test(row.model);
    summary.totalCostUsd += cost;
    if (isClaude) summary.claudeCostUsd += cost;
    else if (isQwen) summary.qwenCostUsd += cost;
    else summary.otherCostUsd += cost;
    summary.cacheSavedUsd += Number(row.cache_saved_usd) || 0;
    summary.totalCalls += 1;
    summary.totalInputTokens += Number(row.input_tokens) || 0;
    summary.totalCacheReadTokens += Number(row.cache_read_tokens) || 0;
    summary.totalOutputTokens += Number(row.output_tokens) || 0;
    const model = models.get(row.model) || {
      model: row.model, calls: 0, inputTokens: 0, cacheCreationTokens: 0,
      cacheReadTokens: 0, outputTokens: 0, costUsd: 0, cacheSavedUsd: 0, estimatedCalls: 0,
    };
    model.calls += 1;
    if (Number(row.is_estimated)) model.estimatedCalls += 1;
    model.inputTokens += Number(row.input_tokens) || 0;
    model.cacheCreationTokens += Number(row.cache_creation_tokens) || 0;
    model.cacheReadTokens += Number(row.cache_read_tokens) || 0;
    model.outputTokens += Number(row.output_tokens) || 0;
    model.costUsd += cost;
    model.cacheSavedUsd += Number(row.cache_saved_usd) || 0;
    models.set(row.model, model);
    const date = localDate(Number(row.created_at) || 0);
    const day = dates.get(date) || { date, calls: 0, claudeCostUsd: 0, qwenCostUsd: 0, otherCostUsd: 0, totalCostUsd: 0, estimatedCalls: 0 };
    day.calls += 1;
    if (Number(row.is_estimated)) day.estimatedCalls += 1;
    day.totalCostUsd += cost;
    if (isClaude) day.claudeCostUsd += cost;
    else if (isQwen) day.qwenCostUsd += cost;
    else day.otherCostUsd += cost;
    dates.set(date, day);
  }
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  for (const item of [...models.values()]) {
    item.costUsd = round(item.costUsd);
    item.cacheSavedUsd = round(item.cacheSavedUsd);
  }
  return {
    summary: {
      totalCostUsd: round(summary.totalCostUsd),
      claudeCostUsd: round(summary.claudeCostUsd),
      qwenCostUsd: round(summary.qwenCostUsd),
      otherCostUsd: round(summary.otherCostUsd),
      cacheSavedUsd: round(summary.cacheSavedUsd),
      totalCalls: summary.totalCalls,
      totalInputTokens: summary.totalInputTokens,
      totalCacheReadTokens: summary.totalCacheReadTokens,
      totalOutputTokens: summary.totalOutputTokens,
    },
    byModel: [...models.values()].sort((a, b) => b.costUsd - a.costUsd),
    byDate: [...dates.values()].sort((a, b) => b.date.localeCompare(a.date)).map((day) => ({
      ...day,
      claudeCostUsd: round(day.claudeCostUsd),
      qwenCostUsd: round(day.qwenCostUsd),
      otherCostUsd: round(day.otherCostUsd),
      totalCostUsd: round(day.totalCostUsd),
    })),
    pricingNote: pricingNote(),
  };
}
