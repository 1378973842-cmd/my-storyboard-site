import type Database from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import { calculateLlmCost, pricingNote, type LlmUsageTokens } from "../core/llmPricing.js";
import { calculateMediaCost, mediaPricingNote } from "../core/mediaPricing.js";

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
      totalInputTokens: used,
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
      cached_tokens?: number;
      prompt_tokens_details?: {
        cached_tokens?: number;
        cache_creation_input_tokens?: number;
        cache_write_tokens?: number;
      };
    };
  },
): void {
  const prompt = Number(input.usage.prompt_tokens) || 0;
  const cacheCreation = Number(
    input.usage.cache_creation_input_tokens ?? input.usage.prompt_tokens_details?.cache_creation_input_tokens ?? input.usage.prompt_tokens_details?.cache_write_tokens ?? 0,
  ) || 0;
  const cacheRead = Number(
    input.usage.cache_read_input_tokens ?? input.usage.prompt_tokens_details?.cached_tokens ?? input.usage.cached_tokens ?? 0,
  ) || 0;
  const output = Number(input.usage.completion_tokens) || 0;
  const inputTokens = Math.max(0, prompt - cacheCreation - cacheRead);
  const cost = calculateLlmCost(input.model, {
    inputTokens,
    cacheCreationTokens: cacheCreation,
    cacheReadTokens: cacheRead,
    outputTokens: output,
    totalInputTokens: prompt,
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

export function initCanvasMediaUsageSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvas_media_usage (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      canvas_id TEXT NOT NULL DEFAULT '',
      node_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'runninghub',
      model TEXT NOT NULL,
      resolution TEXT NOT NULL DEFAULT '',
      duration_sec REAL NOT NULL DEFAULT 0,
      count INTEGER NOT NULL DEFAULT 1,
      cost_usd REAL NOT NULL DEFAULT 0,
      is_estimated INTEGER NOT NULL DEFAULT 1,
      task_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_media_usage_user_created
      ON canvas_media_usage(user_id, created_at DESC);
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('canvas_media_usage') WHERE name='slot_index'").get()) {
    db.exec("ALTER TABLE canvas_media_usage ADD COLUMN slot_index INTEGER NOT NULL DEFAULT 0");
  }
  // 历史重复记录不改写，新的写入由同一条 SQLite 语句原子去重。
  db.exec("CREATE INDEX IF NOT EXISTS idx_media_usage_task_slot ON canvas_media_usage(user_id, task_id, slot_index)");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('canvas_media_usage') WHERE name='unpriced'").get()) {
    db.exec("ALTER TABLE canvas_media_usage ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('canvas_media_usage') WHERE name='unit_price'").get()) {
    db.exec("ALTER TABLE canvas_media_usage ADD COLUMN unit_price REAL NOT NULL DEFAULT 0");
  }
}

export function recordMediaUsage(
  db: InstanceType<typeof Database>,
  input: {
    userId: string;
    canvasId?: string;
    nodeId?: string;
    kind: 'image' | 'video';
    model: string;
    resolution?: string;
    durationSec?: number;
    count?: number;
    channel?: 'edit' | 'text-to-image';
    referenceImages?: number;
    upstreamCostUsd?: number;
    taskId?: string;
    slotIndex?: number;
  },
): void {
  const taskId = String(input.taskId || '').trim();
  const slotIndex = Number.isSafeInteger(input.slotIndex) && Number(input.slotIndex) >= 0 ? input.slotIndex! : 0;
  const cost = calculateMediaCost(input);
  db.prepare(
    `INSERT INTO canvas_media_usage
      (id, user_id, canvas_id, node_id, kind, provider, model, resolution,
       duration_sec, count, cost_usd, is_estimated, task_id, created_at, unpriced, slot_index, unit_price)
     SELECT ?, ?, ?, ?, ?, 'runninghub', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE ? = '' OR NOT EXISTS (
       SELECT 1 FROM canvas_media_usage WHERE user_id = ? AND task_id = ? AND slot_index = ?
     )`,
  ).run(
    uuidv4(),
    input.userId,
    input.canvasId || '',
    input.nodeId || '',
    input.kind,
    input.model,
    input.resolution || '',
    input.kind === 'video' ? Math.max(0, Number(input.durationSec) || 0) : 0,
    input.kind === 'image' ? Math.max(1, Math.floor(Number(input.count) || 1)) : 1,
    cost.costUsd,
    cost.isEstimated ? 1 : 0,
    taskId,
    Date.now(),
    cost.unpriced ? 1 : 0,
    slotIndex, cost.unitPrice, taskId, input.userId, taskId, slotIndex,
  );
}

/** 智能时长只补已有任务的空秒数。保留上游实付金额，恢复轮询时重复调用无效。 */
export function backfillVideoMediaUsageDuration(
  db: InstanceType<typeof Database>,
  input: { userId: string; taskId: string; slotIndex?: number; durationSec: number; referenceImages?: number },
): void {
  const { userId, durationSec } = input;
  const taskId = input.taskId.trim();
  if (!userId || !taskId || !Number.isFinite(durationSec) || durationSec <= 0) return;
  const slot = input.slotIndex ?? 0;
  if (!Number.isSafeInteger(slot) || slot < 0) return;
  const match = "user_id = ? AND task_id = ? AND slot_index = ? AND kind = 'video' AND duration_sec = 0";
  db.transaction(() => {
    // 历史任务可能有同槽位的多条记录，实付与估价必须逐行区分。
    const rows = db.prepare(`SELECT id, model, resolution, is_estimated, cost_usd, unpriced
      FROM canvas_media_usage WHERE ${match}`).all(userId, taskId, slot) as Array<{
      id: string; model: string; resolution: string; is_estimated: number; cost_usd: number; unpriced: number;
    }>;
    for (const row of rows) {
      if (row.is_estimated === 0 && row.cost_usd > 0 && row.unpriced === 0) {
        db.prepare(`UPDATE canvas_media_usage SET duration_sec = ? WHERE id = ? AND ${match}`)
          .run(durationSec, row.id, userId, taskId, slot);
        continue;
      }
      const cost = calculateMediaCost({
        kind: 'video', model: row.model, resolution: row.resolution, durationSec, referenceImages: input.referenceImages,
      });
      const priced = Number.isFinite(cost.unitPrice) && cost.unitPrice > 0 && Number.isFinite(cost.costUsd) && !cost.unpriced;
      db.prepare(`UPDATE canvas_media_usage SET duration_sec = ?, cost_usd = ?, unit_price = ?,
        is_estimated = ?, unpriced = ? WHERE id = ? AND ${match}`)
        .run(durationSec, priced ? cost.costUsd : 0, priced ? cost.unitPrice : 0,
          priced ? 1 : 0, priced ? 0 : 1, row.id, userId, taskId, slot);
    }
  }).immediate();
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
    imageCostUsd: number;
    videoCostUsd: number;
    imageCount: number;
    videoCount: number;
    videoTotalSec: number;
    grandTotalCostUsd: number;
  };
  byModel: Array<{
    model: string;
    category: 'llm' | 'image' | 'video';
    calls: number;
    units: number;
    costUsd: number;
    unpricedCalls?: number;
    estimatedCalls: number;
  }>;
  byDate: Array<{
    date: string;
    llmCostUsd: number;
    imageCostUsd: number;
    videoCostUsd: number;
    totalCostUsd: number;
    calls: number;
    estimatedCalls: number;
  }>;
  pricingNote: string;
};

type MediaUsageRow = {
  unpriced: number;
  kind: 'image' | 'video';
  model: string;
  duration_sec: number;
  count: number;
  cost_usd: number;
  is_estimated: number;
  created_at: number;
};

export function queryBillingSummary(
  db: InstanceType<typeof Database>,
  userId: string,
  startAt: number,
  endAt: number,
): BillingSummary {
  const llmRows = db.prepare(
    `SELECT model, input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens,
            cost_usd, cache_saved_usd, is_estimated, created_at
       FROM canvas_agent_llm_usage
      WHERE user_id = ? AND created_at >= ? AND created_at < ?
      ORDER BY created_at DESC`,
  ).all(userId, startAt, endAt) as LlmUsageRow[];
  const mediaRows = db.prepare(
    `SELECT kind, model, unpriced, duration_sec, count, cost_usd, is_estimated, created_at
       FROM canvas_media_usage
      WHERE user_id = ? AND created_at >= ? AND created_at < ?
      ORDER BY created_at DESC`,
  ).all(userId, startAt, endAt) as MediaUsageRow[];
  const summary = {
    totalCostUsd: 0, claudeCostUsd: 0, qwenCostUsd: 0, otherCostUsd: 0,
    cacheSavedUsd: 0, totalCalls: 0, totalInputTokens: 0, totalCacheReadTokens: 0, totalOutputTokens: 0,
    imageCostUsd: 0, videoCostUsd: 0, imageCount: 0, videoCount: 0, videoTotalSec: 0,
    grandTotalCostUsd: 0,
  };
  const models = new Map<string, BillingSummary['byModel'][number]>();
  const dates = new Map<string, BillingSummary['byDate'][number]>();
  const dayOf = (ms: number) => {
    const date = localDate(ms);
    let day = dates.get(date);
    if (!day) {
      day = { date, llmCostUsd: 0, imageCostUsd: 0, videoCostUsd: 0, totalCostUsd: 0, calls: 0, estimatedCalls: 0 };
      dates.set(date, day);
    }
    return day;
  };
  for (const row of llmRows) {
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
    const key = `llm:${row.model}`;
    const model = models.get(key) || {
      model: row.model, category: 'llm' as const, calls: 0, units: 0, costUsd: 0, estimatedCalls: 0,
    };
    model.calls += 1;
    model.units += (Number(row.input_tokens) || 0) + (Number(row.cache_read_tokens) || 0) + (Number(row.output_tokens) || 0);
    model.costUsd += cost;
    if (Number(row.is_estimated)) model.estimatedCalls += 1;
    models.set(key, model);
    const day = dayOf(Number(row.created_at) || 0);
    day.calls += 1;
    day.llmCostUsd += cost;
    day.totalCostUsd += cost;
    if (Number(row.is_estimated)) day.estimatedCalls += 1;
  }
  for (const row of mediaRows) {
    const cost = Number(row.cost_usd) || 0;
    const count = Math.max(1, Number(row.count) || 1);
    const duration = Math.max(0, Number(row.duration_sec) || 0);
    if (row.kind === 'image') {
      summary.imageCostUsd += cost;
      summary.imageCount += count;
    } else {
      summary.videoCostUsd += cost;
      summary.videoCount += 1;
      summary.videoTotalSec += duration;
    }
    summary.totalCalls += 1;
    const key = `${row.kind}:${row.model}`;
    const model = models.get(key) || {
      model: row.model, category: row.kind, calls: 0, units: 0, costUsd: 0, estimatedCalls: 0,
    };
    if (row.unpriced) model.unpricedCalls = (model.unpricedCalls || 0) + 1;
    model.calls += count;
    model.units += row.kind === 'image' ? count : duration;
    model.costUsd += cost;
    if (Number(row.is_estimated)) model.estimatedCalls += 1;
    models.set(key, model);
    const day = dayOf(Number(row.created_at) || 0);
    day.calls += count;
    if (row.kind === 'image') day.imageCostUsd += cost;
    else day.videoCostUsd += cost;
    day.totalCostUsd += cost;
    if (Number(row.is_estimated)) day.estimatedCalls += 1;
  }
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  summary.grandTotalCostUsd = summary.totalCostUsd + summary.imageCostUsd + summary.videoCostUsd;
  for (const item of models.values()) item.costUsd = round(item.costUsd);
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
      imageCostUsd: round(summary.imageCostUsd),
      videoCostUsd: round(summary.videoCostUsd),
      imageCount: summary.imageCount,
      videoCount: summary.videoCount,
      videoTotalSec: round(summary.videoTotalSec),
      grandTotalCostUsd: round(summary.grandTotalCostUsd),
    },
    byModel: [...models.values()].sort((a, b) => b.costUsd - a.costUsd),
    byDate: [...dates.values()].sort((a, b) => b.date.localeCompare(a.date)).map((day) => ({
      ...day,
      llmCostUsd: round(day.llmCostUsd),
      imageCostUsd: round(day.imageCostUsd),
      videoCostUsd: round(day.videoCostUsd),
      totalCostUsd: round(day.totalCostUsd),
    })),
    pricingNote: `${pricingNote()} ${mediaPricingNote()}${mediaRows.some(r => r.unpriced) ? ' 未定价的调用不计入费用合计。' : ''}`,
  };
}
