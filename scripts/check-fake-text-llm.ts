import assert from "node:assert/strict";
import {
  createFakeTextLlmResponse,
  normalizeFakeTextLlmScenario,
} from "../src/services/fakeTextLlmProvider.js";

import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";

assert.equal(normalizeFakeTextLlmScenario("unknown"), "direct");

const direct = await createFakeTextLlmResponse({ model: "fixture" }, "direct");
assert.equal(direct.status, 200);
assert.equal((await direct.json() as any).choices[0].message.content, "Fixture provider response.");

const tool = await createFakeTextLlmResponse({}, "tool_call");
const toolBody = await tool.json() as any;
assert.equal(toolBody.choices[0].message.tool_calls[0].function.name, "create_canvas_nodes");
assert.equal(
  JSON.parse(toolBody.choices[0].message.tool_calls[0].function.arguments).nodes[0].tempId,
  "fixture-prompt",
);

const rateLimit = await createFakeTextLlmResponse({}, "rate_limit");
assert.equal(rateLimit.status, 429);

const malformed = await createFakeTextLlmResponse({}, "malformed_tool");
assert.equal(
  (await malformed.json() as any).choices[0].message.tool_calls[0].function.arguments,
  "{",
);

const badJson = await createFakeTextLlmResponse({}, "bad_json");
await assert.rejects(() => badJson.json());

const controller = new AbortController();
const timeout = createFakeTextLlmResponse({}, "timeout", controller.signal);
controller.abort();
await assert.rejects(timeout, (error: unknown) => (error as Error).name === "AbortError");

// 仅内存数据库、临时画布和 loopback HTTP；所有模型请求在 fetch 边界替换。
async function checkLlmLimits() {
  const root = mkdtempSync(join(tmpdir(), "canvas-llm-limits-"));
  const db = new Database(":memory:");
  const app = express();
  const server = createServer(app);
  const environment = process.env;
  const localFetch = globalThis.fetch;
  const model = "moonshot:kimi-k3.1-pro";
  const alternate = "sub2api:gpt-6.2-sol";
  const userId = "fixture-owner";
  process.env = {
    MOONSHOT_API_BASE: "https://chat.invalid/v1", MOONSHOT_API_KEY: "fixture",
    SUB2API_BASE_URL: "https://responses.invalid/v1", SUB2API_KEY: "fixture",
    CANVAS_AGENT_TASK_DIR: join(root, "tasks"), TEXT_API_TIMEOUT_MS: "75",
  };
  let calls = 0;
  let respond: (request?: RequestInit) => Response = () => assert.fail("unexpected model request");
  globalThis.fetch = async (_url, request) => { calls++; return respond(request); };
  try {
    const { registerCanvasAgentRoutes } = await import("../src/features/canvas-agent/server/registerCanvasAgentRoutes.js");
    const { createCanvasAgentConversation } = await import("../src/features/canvas-agent/server/conversationStore.js");
    const { initInfiniteCanvasStore, createCanvas } = await import("../src/services/infiniteCanvasStore.js");
    const { registerCanvasLlmRoutes } = await import("../src/services/canvasLlmBridge.js");
    initInfiniteCanvasStore(root, db);
    const canvasId = createCanvas({ title: "测试" }, { userId }).id;
    app.use(express.json());
    app.use((req, _res, next) => {
      req.authUser = { id: userId, email: "test@local.invalid", role: "user", display_name: "test", avatar_url: "", cover_url: "" };
      next();
    });
    registerCanvasAgentRoutes(app, undefined, db);
    registerCanvasLlmRoutes(app, root);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const send = (path: string, target: string, conversationId?: string) =>
      localFetch("http://127.0.0.1:" + address.port + path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: target, message: "日常提问", canvasId, conversationId }),
        signal: AbortSignal.timeout(8000),
      });
    async function failedTurn(target: string) {
      calls = 0;
      const { id } = createCanvasAgentConversation(db, userId, canvasId, "离线会话");
      const response = await send("/api/canvas-agent/chat", target, id);
      assert.equal(response.status, 200);
      const events = (await response.text()).split("\n").filter(s => s.startsWith("data: ")).map(s => JSON.parse(s.slice(6)));
      assert.equal(events.at(-1)?.type, "error");
      assert.equal(events.some(e => e.type === "done"), false);
      assert.equal(db.prepare("SELECT status FROM canvas_agent_jobs WHERE conversation_id=?").pluck().get(id), "failed");
      return { events, turn: db.prepare("SELECT status FROM canvas_agent_turns WHERE conversation_id=?").pluck().get(id) };
    }
    // 已发 SSE 头、已创建作业，但还没进入模型调用时出错。
    db.exec("CREATE TRIGGER interrupt BEFORE INSERT ON canvas_agent_turns BEGIN SELECT RAISE(ABORT, 'fixture-prep'); END");
    assert.equal((await failedTurn(model)).turn, undefined);
    assert.equal(calls, 0);
    db.exec("DROP TRIGGER interrupt");
    for (const target of [model, alternate]) {
      process.env.CANVAS_AGENT_FALLBACK_MODEL = target === model ? alternate : model;
      for (const tools of [false, true]) {
        const chunk = target === model
          ? { choices: [{ delta: tools ? { tool_calls: [{ index: 0, id: "call", function: { name: "ask_user", arguments: "{" } }] } : { content: "首段" } }] }
          : tools ? { type: "response.function_call_arguments.delta", output_index: 0, delta: "{" }
            : { type: "response.output_text.delta", delta: "首段" };
        respond = () => new Response(new ReadableStream({
          start(writer) {
            writer.enqueue(new TextEncoder().encode("data: " + JSON.stringify(chunk) + "\n\n"));
            setImmediate(() => writer.error(new Error("fetch failed")));
          },
        }), { headers: { "content-type": "text/event-stream" } });
        const { events, turn } = await failedTurn(target);
        assert.equal(calls, 1);
        assert.equal(turn, "error");
        assert.match(events.at(-1)?.error, /停止重试/);
        if (!tools) assert.equal(events.filter(e => e.type === "delta").length, 1);
      }
    }
    // 先降级到备用通道，再遇到 429。两个通道和路由层合计不超过 3 次。
    process.env.CANVAS_AGENT_FALLBACK_MODEL = alternate;
    respond = () => Response.json({}, { status: calls === 1 ? 503 : 429 });
    await failedTurn(model);
    assert.equal(calls, 3);
    let signal: AbortSignal | null | undefined;
    let cancelled = false;
    respond = init => {
      signal = init?.signal;
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    };
    const hung = await send("/api/canvas-llm", model);
    assert.equal(hung.status, 504);
    assert.equal(signal?.aborted, true);
    assert.equal(cancelled, true);
    console.log("[U7.4c] 前置异常收口、双协议正文/工具片段不重试、跨模型预算和桥接响应体超时通过");
  } finally {
    globalThis.fetch = localFetch;
    process.env = environment;
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}
await checkLlmLimits();

console.log("fake-text-llm self-check: ok");
