import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  hashCanonicalParams,
  initCanvasTaskLedger,
  readCanvasTask,
  saveCanvasTask,
  saveCanvasTaskUpstreamId,
  reserveCanvasSubmission,
  registerCanvasTaskLedgerRoutes,
} from "../src/services/canvasTaskLedger.js";

import type { Express } from "express";
import { initCanvasMediaUsageSchema, recordMediaUsage } from "../src/features/canvas-agent/server/llmUsageStore.js";
import { registerCanvasSiteImageRoutes } from "../src/services/canvasSiteImageBridge.js";
import { queryRunningHubResult, RunningHubPollDeferred } from "../src/services/runningHubStoryboardImage.js";

const db = new Database(":memory:");
initCanvasTaskLedger(db);
const now = Date.now();
assert.equal(
  hashCanonicalParams({ b: 2, a: 1, omitted: null }),
  hashCanonicalParams({ a: 1, b: 2 })
);
assert.equal(hashCanonicalParams({ value: 8 }), hashCanonicalParams({ value: 8.0 }));
assert.equal(
  hashCanonicalParams({ value: 1.12345641 }),
  hashCanonicalParams({ value: 1.12345649 })
);

saveCanvasTask(db, {
  id: "task-running",
  userId: "user-a",
  canvasId: "canvas-a",
  nodeId: "node-a",
  taskType: "canvas-image",
  payload: { prompt: "fixture" },
  status: "running",
  createdAt: now,
  updatedAt: now,
  result: null,
  error: "",
});
assert.equal(readCanvasTask(db, "task-running", "user-b"), null);

initCanvasTaskLedger(db);
const interrupted = readCanvasTask(db, "task-running", "user-a");
assert.equal(interrupted?.status, "failed");
assert.match(interrupted?.error || "", /避免重复扣费/);

saveCanvasTask(db, {
  ...interrupted!,
  status: "succeeded",
  result: { url: "/uploads/fixture.png" },
  error: "",
  updatedAt: now + 1,
});
initCanvasTaskLedger(db);
const completed = readCanvasTask<{ url: string }>(db, "task-running", "user-a");
assert.equal(completed?.status, "succeeded");
assert.equal(completed?.result?.url, "/uploads/fixture.png");
const audit = db.prepare(
  "SELECT params_hash_at_run, outcome FROM canvas_task_runs WHERE task_id = ?"
).get("task-running") as { params_hash_at_run: string; outcome: string };
assert.equal(audit.params_hash_at_run.length, 16);
assert.equal(audit.outcome, "success");

// U7.4b：真实 SQLite 事务与路由，全部请求由内存桩接管。
const slot = { canvas_id: "canvas-a", node_id: "n", prompt: "fixture", batchKey: "run", slotIndex: 0, idempotencyKey: "run:0" };
const reserve = (payload = slot, user = "u") => reserveCanvasSubmission(db, user, "canvas-image", payload, "unused");
const a = reserve();
assert.equal(a.replay, false);
assert.equal(reserve().replay, true);
assert.equal(reserve().task.id, a.task.id);
assert.throws(() => reserve({ ...slot, prompt: "changed" }), /幂等键/);
assert.notEqual(reserve(slot, "other").task.id, a.task.id);
assert.notEqual(reserve({ ...slot, canvas_id: "canvas-b" }).task.id, a.task.id);
assert.notEqual(reserve({ ...slot, node_id: "n2" }).task.id, a.task.id);
assert.notEqual(reserve({ ...slot, slotIndex: 1, idempotencyKey: "run:1" }).task.id, a.task.id);
initCanvasMediaUsageSchema(db);
for (const kind of ["image", "video"] as const) {
  for (const slotIndex of [0, 1, 1, 0]) {
    recordMediaUsage(db, { kind, taskId: kind + "-task", slotIndex, userId: "u", model: "test" });
  }
}
assert.equal(db.prepare("SELECT count(*) FROM canvas_media_usage").pluck().get(), 4);

const originalFetch = globalThis.fetch;
const originalEnv = process.env;
try {
  process.env = { STORYBOARD_IMAGE_API_KEY: "mock-only", STORYBOARD_IMAGE_API_BASE: "https://mock.invalid",
    STORYBOARD_IMAGE_POLL_MS: "1", STORYBOARD_IMAGE_TIMEOUT_MS: "500" };
  let polls = 0, submits = 0;
  const calls = new Map<string, (req: any, res: any) => void>();
  const app = Object.fromEntries(["post", "get", "delete"].map(method => [method, (url: string, fn: any) => calls.set(method + url, fn)])) as unknown as Express;
  const invoke = (route: string, req: unknown) => new Promise<any>(resolve => calls.get(route)!(req, { json: resolve }));
  // 未落绑定的图片任务在重启后仍可仅靠持久化的 upstream_task_id 继续查询。
  saveCanvasTask(db, { ...a.task, id: "recover-image", nodeId: "", payload: { model: "gpt-image-2" }, status: "running" });
  saveCanvasTaskUpstreamId(db, "recover-image", "remote-1", "/saved/query");
  registerCanvasTaskLedgerRoutes(app, db);
  const abandoned = reserve();
  assert.equal(abandoned.replay, true);
  assert.equal(abandoned.task.status, "failed");
  const recover = registerCanvasSiteImageRoutes(app, { db, projectRoot: "", persistImage: async () => "/local.png" });
  assert.equal(readCanvasTask(db, "recover-image", "u")?.status, "running");
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith("/query")) {
      polls++;
      if (polls === 1) throw new TypeError("offline");
      if (polls === 2) return new Response("", { status: 503 });
      if (polls <= 3) {
        assert.equal(target, "https://mock.invalid/saved/query");
        assert.equal(JSON.parse(String(init?.body)).taskId, "remote-1");
      }
      return Response.json({ status: "SUCCESS", results: [{ url: "https://mock.invalid/result.png" }] });
    }
    submits++;
    return Response.json({ taskId: "remote-2", status: "RUNNING" });
  };
  await Promise.all([recover(), recover()]);
  assert.deepEqual({ polls, submits, status: readCanvasTask(db, "recover-image", "u")?.status },
    { polls: 3, submits: 0, status: "succeeded" });
  const post = await invoke("post/api/canvas-image-tasks", { authUser: { id: "u" }, body: { prompt: "fixture", model: "gpt-image-2" } });
  const read = () => readCanvasTask(db, post.task_id, "u");
  for (let i = 0; i < 50 && read()?.status === "running"; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(read()?.upstreamTaskId, "remote-2");
  assert.equal(read()?.status, "succeeded");
  assert.equal(submits, 1);
  const pending = reserve({ ...slot, idempotencyKey: "fresh:0" });
  saveCanvasTaskUpstreamId(db, pending.task.id, "not-public");
  const ledger = await invoke("get/api/canvas-task-ledger", { authUser: { id: "u" }, query: { canvas_id: "canvas-a" } });
  assert.equal(ledger.submissions.length, 1);
  assert.equal(ledger.submissions[0].task_id, pending.task.id);
  assert.ok(ledger.submissions[0].hasUpstream);
  assert.doesNotMatch(JSON.stringify(ledger), /not-public|fixture/);
  globalThis.fetch = async () => Response.json({ status: "FAILED", message: "explicit failure" });
  await assert.rejects(queryRunningHubResult("mock", {}, "task", Date.now() + 500, 1), /explicit failure/);
  let aborted = false;
  globalThis.fetch = async (_, init) => new Promise<Response>(() => {
    init?.signal?.addEventListener("abort", () => { aborted = true; });
  });
  await assert.rejects(queryRunningHubResult("mock", {}, "task", Date.now() + 80, 1, 5000), RunningHubPollDeferred);
  assert.ok(aborted);
  console.log("[U7.4b] scoped slot and usage dedup, unbound recovery, transient query retry, upstream id and deadline: ok");
} finally {
  process.env = originalEnv;
  globalThis.fetch = originalFetch;
}
db.close();
console.log("canvas-task-ledger self-check: ok");
