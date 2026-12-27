import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { register } from "tsx/esm/api";

const engine = readFileSync("src/lib/infiniteCanvas/canvasEngine.js", "utf8");
const ledger = readFileSync("src/services/canvasTaskLedger.ts", "utf8");
const routes = readFileSync("src/services/infiniteCanvasRoutes.ts", "utf8");

assert.match(ledger, /CREATE TABLE IF NOT EXISTS canvas_task_bindings/);
assert.match(ledger, /app\.get\("\/api\/canvas-task-ledger"/);
assert.match(ledger, /app\.post\("\/api\/canvas-task-ledger"/);
assert.match(ledger, /app\.delete\("\/api\/canvas-task-ledger\/:taskId"/);
assert.match(routes, /registerCanvasTaskLedgerRoutes\(app, deps\.db, gate\)/);
assert.match(engine, /hydrateServerCanvasTaskLedger/);
assert.match(engine, /apiFetch\('\/api\/canvas-task-ledger'/);
assert.match(engine, /canvasTaskType === 'runninghub'/);

// 直接调路由，同步截取「服务端已受理，客户端还没来得及登记 observation」的窗口。
const unregister = register();
const db = new Database(":memory:");
const previousFetch = globalThis.fetch;
const previousEnv = process.env;
let upstream = 0;
try {
  process.env = {};
  globalThis.fetch = async () => { upstream++; throw new Error("offline"); };
  const { initCanvasTaskLedger, readCanvasTask, saveCanvasTask, reserveCanvasSubmission,
    registerCanvasTaskLedgerRoutes } = await import("../src/services/canvasTaskLedger.ts");
  const { AgentMediaRegistry, mediaBudget } = await import("../src/services/mediaTaskRegistry.ts");
  const { registerCanvasImageRepairAgentRoutes } = await import("../src/services/canvasImageRepairAgentBridge.ts");
  const { registerCanvasReplicaAgentRoutes } = await import("../src/services/canvasReplicaAgentBridge.ts");
  const { reconcileAgentJob } = await import("../src/features/canvas-agent/server/agentJobStore.ts");
  const { remainingRunNodes } = await import("../src/features/canvas-agent/core/jobPlan.ts");
  initCanvasTaskLedger(db);
  db.exec("CREATE TEMP VIEW canvases_meta AS SELECT 'board' AS id, 'owner' AS owner_id");
  const routes = new Map();
  const app = { get: (path, fn) => routes.set(path, fn), post: (path, fn) => routes.set(path, fn) };
  const response = () => ({
    code: 200, status(code) { this.code = code; return this; }, json(body) { return { code: this.code, body }; },
  });
  const deps = { db, projectRoot: "", persistImage: async () => assert.fail("offline") };
  registerCanvasImageRepairAgentRoutes(app, deps);
  registerCanvasReplicaAgentRoutes(app, deps);
  for (const [kind, source] of [["image-repair-agent", "source_image_url"], ["replica-agent", "background_image_url"]]) {
    const path = "/api/canvas/" + kind;
    const body = { canvas_id: "board", node_id: kind, batchKey: "job:" + kind, slotIndex: 0,
      idempotencyKey: "job:" + kind + ":0", [source]: "/uploads/canvas/input.png" };
    const post = (user = "owner", params = body) => routes.get(path + "-run")({ authUser: { id: user }, body: params }, response());
    assert.equal(post("other").code, 403);
    const started = Date.now();
    const { task_id: id } = post().body;
    const row = readCanvasTask(db, id, "owner");
    assert.equal(row.status, "running");
    assert.equal(row.canvasId, "board");
    assert.equal(row.nodeId, kind);
    assert.equal(row.taskType, kind);
    assert.equal(row.payload.idempotencyKey, body.idempotencyKey);
    assert.equal(row.payload[source], undefined);
    const releases = Array.from({length: mediaBudget.perUser - 1}, () => mediaBudget.acquire("owner"));
    try {
      assert.equal(post().body.task_id, id); // 同键回放不占配额
      assert.equal(post("owner", { ...body, [source]: "/uploads/canvas/changed.png" }).code, 409);
      assert.equal(post("owner", { ...body, slotIndex: 1, idempotencyKey: body.batchKey + ":1" }).code, 429);
    } finally {
      releases.forEach(release => release());
    }
    const job = reconcileAgentJob(db, { user_id: "owner", canvas_id: "board", status: "executing",
      created_at: started, heartbeat_at: started, result: { runNodeIds: [kind] }, observations: [] });
    assert.deepEqual(job.recovery.pendingNodeIds, [kind]);
    assert.deepEqual(remainingRunNodes([kind], [], job.recovery), []);
    const req = { authUser: { id: "other" }, params: { taskId: id } };
    assert.equal(routes.get(path + "-tasks/:taskId")(req, response()).code, 404);
    assert.equal(routes.get(path + "-tasks/:taskId/cancel")(req, response()).code, 404);
    // 无上游配置，工作流明确失败；同键重放仍返回原单。
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(post().body.task_id, id);
    const cold = new AgentMediaRegistry(kind);
    assert.equal(cold.owned(db, id, "other"), undefined);
    assert.equal(cold.owned(db, id, "owner").status, "failed");
    assert.equal(db.prepare("SELECT outcome FROM canvas_task_runs WHERE task_id=?").pluck().get(id), "failed");

    // 进程在工作流执行中退出：重启结算后不回放过期的 processing，不放行新一代槽位。
    saveCanvasTask(db, row);
    initCanvasTaskLedger(db);
    const interrupted = cold.owned(db, id, "owner");
    assert.equal(interrupted.status, "failed");
    assert.match(interrupted.error, /未自动重试/);
    assert.equal(post("owner", { ...body, idempotencyKey: body.idempotencyKey + ":retry1" }).code, 409);

    // 成功回执在内存淘汰后仍可从同一 SQLite 记录恢复。
    let executed = 0;
    const start = () => cold.submit(db, "owner", response(),
      { ...body, slotIndex: 1, idempotencyKey: body.batchKey + ":1" }, "unused",
      taskId => ({ id: taskId, userId: "owner", status: "processing", error: "", updated_at: Date.now() }),
      async taskId => {
        executed++;
        Object.assign(cold.get(taskId), { status: "completed", final_image_url: "/done.png" });
      }).body.task_id;
    const completed = start();
    await new Promise(resolve => setImmediate(resolve));
    cold.sweep(Date.now() + 3600000);
    assert.equal(cold.has(completed), false);
    assert.equal(cold.owned(db, completed, "owner").final_image_url, "/done.png");
    assert.equal(start(), completed);
    assert.equal(executed, 1);
    assert.equal(readCanvasTask(db, completed, "owner").status, "succeeded");
  }
  assert.equal(upstream, 0);
  assert.equal(db.prepare("SELECT count(*) FROM canvas_tasks").pluck().get(), 4);
  assert.equal(db.prepare("SELECT count(*) FROM canvas_task_runs").pluck().get(), 4);
  console.log("[U7.4.1] repair / replica: scoped slots, replay, refresh, restart, ownership, quota and SQLite receipts: ok");

  // exec_failed：即使前端未收到回执，旧键也必须命中原任务，只有确切失败才可逐代重提。
  let getLedger;
  registerCanvasTaskLedgerRoutes({ get: (_, fn) => { getLedger = fn; }, post() {}, delete() {} }, db);
  const batchKey = "job:node";
  const lookup = (owner = "owner", batch = batchKey) => getLedger({ authUser: { id: owner },
    query: { canvas_id: "board", batch_key: batch } }, response()).body.submissions;
  let admitted = 0;
  const reserve = (slotIndex, retry = 0) => reserveCanvasSubmission(db, "owner", "canvas-image", {
    canvas_id: "board", node_id: "node", batchKey, slotIndex,
    idempotencyKey: batchKey + ":" + slotIndex + (retry ? ":retry" + retry : ""),
  }, "unused", () => admitted++);
  const mark = (entry, status, error = "") => saveCanvasTask(db, { ...entry.task, status, error });
  const deny = (slot, retry) => assert.throws(() => reserve(slot, retry), { status: 409 });
  const original = reserve(0);
  deny(0, 1); // queued
  mark(original, "running");
  deny(0, 1);
  assert.equal(reserve(0).task.id, original.task.id);
  mark(original, "failed", "上游明确失败");
  deny(0, 2); // 不可跳过一代
  const pair = await Promise.all([0, 1].map(async () => reserve(0, 1)));
  assert.deepEqual(pair.map(r => r.replay), [false, true]);
  assert.equal(pair[0].task.id, pair[1].task.id);
  assert.equal(admitted, 2);
  mark(pair[0], "running");
  deny(0, 2);
  mark(pair[0], "failed", "上游明确失败");
  const last = reserve(0, 2);
  mark(last, "succeeded");
  deny(0, 3);
  const sibling = reserve(1);
  mark(sibling, "failed", "上游回执丢失，请人工核查");
  deny(1, 1);
  assert.equal(admitted, 4);
  assert.deepEqual(lookup().map(r => [r.idempotencyKey, r.status, !!r.manualCheck]), [
    ["job:node:0", "failed", false], ["job:node:0:retry1", "failed", false],
    ["job:node:0:retry2", "succeeded", false], ["job:node:1", "failed", true],
  ]);
  assert.deepEqual(lookup("other"), []);
  assert.deepEqual(lookup("owner", "other:node"), []);
  console.log("[U7.4.1] exec_failed: slot replay, retry generations, terminal receipts and manual review: ok");
} finally {
  db.close();
  globalThis.fetch = previousFetch;
  process.env = previousEnv;
  await unregister();
}

console.log("server-task-ledger self-check: ok");
