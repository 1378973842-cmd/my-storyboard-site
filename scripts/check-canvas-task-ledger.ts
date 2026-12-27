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
import { recoverInterruptedCanvasTasks } from "../src/services/canvasVideoBridge.js";
import { queryRunningHubResult, RunningHubPollDeferred, RunningHubTaskUnavailable, submitAndPollRunningHub, submitAndPollRunningHubMulti } from "../src/services/runningHubStoryboardImage.js";
import { MediaBudget, mediaBudget, MediaTaskRegistry } from "../src/services/mediaTaskRegistry.js";
import { registerCanvasImageRepairAgentRoutes } from "../src/services/canvasImageRepairAgentBridge.js";
import { registerCanvasReplicaAgentRoutes } from "../src/services/canvasReplicaAgentBridge.js";
import { registerLayerDecomposeRoutes } from "../src/services/layerDecomposeRoutes.js";
import { registerLayerEditRoutes } from "../src/services/layerEditRoutes.js";
import { registerSlotsRoutes } from "../src/services/slotsRoutes.js";
import { registerRunningHubNb3ToolRoutes } from "../src/services/runningHubNb3Tools.js";
import { registerRunningHubWorkflowRoutes } from "../src/services/runningHubWorkflows.js";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
const scratch = tmpdir();
const originalEnv = process.env;
try {
  process.env = { STORYBOARD_IMAGE_API_KEY: "mock-only", STORYBOARD_IMAGE_API_BASE: "https://mock.invalid",
    STORYBOARD_IMAGE_POLL_MS: "1", STORYBOARD_IMAGE_TIMEOUT_MS: "500" };
  let polls = 0, submits = 0;
  const calls = new Map<string, (req: any, res: any) => void>();
  const app = Object.fromEntries(["post", "get", "delete", "put"].map(method => [method,
    (url: string, ...handlers: any[]) => calls.set(method + url, handlers.at(-1))])) as unknown as Express;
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

  // U7.4c: 休眠任务恢复时只查已存地址，不重复提交。
  saveCanvasTask(db, { ...a.task, id: "sleep-image", nodeId: "", payload: { model: "gpt-image-2" }, status: "running" });
  saveCanvasTaskUpstreamId(db, "sleep-image", "remote-id", "/saved/query");
  let adopted = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://mock.invalid/saved/query");
    assert.equal(JSON.parse(String(init?.body)).taskId, "remote-id");
    adopted++;
    return Response.json({ status: "SUCCESS", results: [{url: "https://mock.invalid/sleep.png"}] });
  };
  const takeover = {authUser:{id:"u"}, params:{taskId:"sleep-image"}};
  await invoke("get/api/canvas-image-tasks/:taskId", takeover);
  const sleepRead = () => readCanvasTask(db, "sleep-image", "u");
  for (let i = 0; i < 50 && sleepRead()?.status === "running"; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(sleepRead()?.status, "succeeded");
  assert.equal(adopted, 1);

  // U7.4.1：404/410 和明确失效不可无限延后，429 仍可恢复。
  for (const [status, body] of [[404, {}], [410, {}], [200, { msg: "任务已失效" }],
    [400, { data: { error: { code: "TASK_NOT_FOUND" } } }]] as const) {
    let attempts = 0;
    globalThis.fetch = async () => { attempts++; return Response.json(body, { status }); };
    await assert.rejects(queryRunningHubResult("mock", {}, "task", Date.now() + 500, 1), RunningHubTaskUnavailable);
    assert.equal(attempts, 1);
  }
  const fixture = { apiBase: "https://mock.invalid", apiKey: "", editPath: "", gptPath: "", t2iPath: "", queryPath: "", uploadPath: "", gptQuality: "" };
  for (const submit of [submitAndPollRunningHub, submitAndPollRunningHubMulti]) {
    for (const receipt of [null, new Response("{"), new Response("", {status: 502}), Response.json({})]) {
      let attempts = 0;
      globalThis.fetch = async () => { attempts++; if (!receipt) throw Error("offline"); return receipt; };
      await assert.rejects(submit(fixture, "/submit", {}, "test"), /人工核查/);
      assert.equal(attempts, 1);
    }
  }
  let throttled = 0;
  globalThis.fetch = async () => ++throttled === 1
    ? new Response("", { status: 429 }) : Response.json({ status: "SUCCESS" });
  assert.equal((await queryRunningHubResult("mock", {}, "task", Date.now() + 500, 1)).status, "SUCCESS");
  assert.equal(throttled, 2);

  const recoveryDb = new Database(":memory:");
  try {
    initCanvasTaskLedger(recoveryDb);
    const deps = { db: recoveryDb, projectRoot: "" };
    const recoverImages = registerCanvasSiteImageRoutes({ post() {}, get() {} } as unknown as Express,
      { ...deps, persistImage: async () => assert.fail("失效任务不可落图") });
    const recoverBoth = () => Promise.all([recoverImages(), recoverInterruptedCanvasTasks(deps)]);
    const ids: string[] = [];
    const requests: string[] = [];
    let killed = false;
    globalThis.fetch = async (url, init) => {
      const upstream = JSON.parse(String(init?.body)).taskId;
      requests.push(String(url) + "#" + upstream);
      if (upstream === "up-hanging") return new Promise<Response>(() => {
        init?.signal?.addEventListener("abort", () => { killed = true; });
      });
      return new Response("", { status: 403 });
    };
    const seed = (id: string, taskType: string, remaining: number) => {
      ids.push(id);
      saveCanvasTask(recoveryDb, { ...a.task, id, taskType, canvasId: "", nodeId: "", status: "running",
        payload: { model: "fixture" }, createdAt: Date.now() - 7_200_000 + remaining });
      saveCanvasTaskUpstreamId(recoveryDb, id, "up-" + id, "/saved/query");
    };
    for (const type of ["canvas-image", "canvas-video"]) {
      seed("expired-" + type, type, -1);
      seed("sleep-" + type, type, 350);
    }
    await recoverBoth();
    for (const type of ["canvas-image", "canvas-video"]) {
      assert.equal(readCanvasTask(recoveryDb, "sleep-" + type, "u")?.status, "running");
      assert.equal(readCanvasTask(recoveryDb, "expired-" + type, "u")?.status, "failed");
    }
    seed("hanging", "canvas-video", 200);
    await recoverBoth();
    assert.ok(killed);
    // 没有客户端 GET，退避休眠中的任务仍应到期收口。重启也不得续期或付费重提。
    await new Promise(resolve => setTimeout(resolve, 400));
    for (const id of ids) {
      const row = readCanvasTask(recoveryDb, id, "u");
      assert.equal(row?.status, "failed");
      assert.match(row?.error || "", /人工核查/);
      assert.equal(row?.upstreamTaskId, "up-" + id);
    }
    await recoverBoth();
    assert.deepEqual(requests.sort(), ["hanging", "sleep-canvas-image", "sleep-canvas-video"]
      .map(id => "https://mock.invalid/saved/query#up-" + id));
  } finally { recoveryDb.close(); }
  console.log("[U7.4.1] permanent RH errors, backoff, paid image/video recovery expiry and no resubmit: ok");

  // TTL 和容量只淘汰终态与停止轮询的任务，过期后按用户和类型回读回执。
  globalThis.fetch = async () => assert.fail("授权和配额拒绝必须先于任何上游请求");
  const tiny = new MediaBudget(2, 3);
  const free = [tiny.acquire("u"), tiny.acquire("u")];
  assert.throws(() => tiny.acquire("u"), { status: 429 });
  free.push(tiny.acquire("second"));
  assert.throws(() => tiny.acquire("third"), { status: 429 });
  free.forEach(release => { release(); release(); });
  tiny.acquire("u")();

  const cache = new MediaTaskRegistry<{userId:string; value:number}>("test-cache", undefined, 1, 5000);
  cache.start("active", {userId:"u", value:0});
  for (const id of ["older","newer"]) {
    cache.start(id, {userId:"u", value:1});
    cache.finish(id, db);
  }
  assert.ok(cache.has("newer") && !cache.has("older") && cache.has("active"));
  assert.equal(cache.owned(db, "older", "u")?.value, 1);
  assert.equal(cache.owned(db, "older", "other"), undefined);
  cache.sweep(Date.now() + 5001);
  assert.ok(!cache.has("newer") && cache.has("active"));
  cache.start("sleep", {userId:"u", value:2});
  cache.setWaiting("sleep", true);
  cache.sweep(Date.now() + 30*60_000 + 1);
  assert.ok(!cache.has("sleep") && cache.has("active"));
  cache.finish("active", db, true);
  assert.equal(readCanvasTask(db, "test-cache:active", "u")?.status, "failed");

  const probe = (route: string, req: unknown) => new Promise<{status:number, body:any}>(resolve => {
    let status = 200;
    calls.get(route)!(req, {status(n:number) { status = n; return this; }, json(body:unknown) { resolve({status, body}); }});
  });
  const bind = (user: string, task: string, canvas = "canvas-a") => probe("post/api/canvas-task-ledger", {
    authUser: { id: user }, body: { task_id: task, canvas_id: canvas, info: { genNodeId: "n" } },
  });
  assert.equal((await bind("u", pending.task.id)).status, 200);
  assert.equal((await bind("other", pending.task.id, "canvas-b")).status, 404);
  assert.equal((await bind("u", pending.task.id, "canvas-b")).status, 409);
  assert.deepEqual(db.prepare("SELECT user_id, canvas_id FROM canvas_task_bindings WHERE task_id = ?").all(pending.task.id),
    [{ user_id: "u", canvas_id: "canvas-a" }]);
  // 仅在内存中运行且尚无 SQLite 回执的旧任务依然允许保存绑定。
  assert.equal((await bind("u", "replica_legacy")).status, 200);
  const slots = Array.from({length:mediaBudget.perUser}, () => mediaBudget.acquire("u"));
  try {
    const create = (body: unknown) => probe("post/api/canvas-image-tasks", {authUser:{id:"u"}, body});
    assert.equal((await create(slot)).body.task_id, a.task.id); // 幂等回放不消费新配额
    const before = db.prepare("SELECT count(*) FROM canvas_tasks").pluck().get();
    assert.equal((await create({...slot, idempotencyKey:"over-limit"})).status, 429);
    assert.equal(db.prepare("SELECT count(*) FROM canvas_tasks").pluck().get(), before);
    assert.equal((await probe("post/api/online-image",{authUser:{id:"u"}})).status,429);
    const retry = {authUser:{id:"u"}, params:{taskId:pending.task.id}};
    assert.equal((await probe("get/api/canvas-image-tasks/:taskId", retry)).status, 429);
    assert.equal(readCanvasTask(db, pending.task.id, "u")?.status, "queued");
  } finally {
    slots.forEach(release => release());
  }
  const projectRoot = mkdtempSync(path.join(scratch, "media-scope-"));
  const deps = {db, projectRoot, persistImage: async () => assert.fail("读回执不可触发转存")};
  registerCanvasReplicaAgentRoutes(app, deps);
  registerCanvasImageRepairAgentRoutes(app, deps);
  registerLayerDecomposeRoutes(app, deps);
  registerLayerEditRoutes(app, deps);
  registerSlotsRoutes(app, deps);
  registerRunningHubNb3ToolRoutes(app, deps);
  registerRunningHubWorkflowRoutes(app, deps);
  rmdirSync(path.join(projectRoot, "data"));
  rmdirSync(projectRoot);
  for (const [kind, route] of [
    ["replica-agent", "/api/canvas/replica-agent-tasks/:taskId"],
    ["repair-agent", "/api/canvas/image-repair-agent-tasks/:taskId"],
    ["layer-decompose", "/api/ai/layer-decompose/status"],
    ["layer-edit", "/api/ai/layer-edit/status"],
    ["slots-nb3", "/api/slots/nb3/status"],
    ["nb3-tool", "/api/runninghub/v2/nb3-tool/status"],
    ["rh-workflow", "/api/runninghub/query"],
  ]) {
    const taskId = "known-" + kind;
    const result = { userId:"owner", id:taskId, status:"SUCCESS", imageUrl:"/ok", final:{status:"SUCCESS"} };
    saveCanvasTask(db, {...a.task, id:kind+":"+taskId, taskType:kind, userId:"owner", result, status:"succeeded"});
    assert.equal((await bind("stranger", taskId)).status, 404, kind);
    assert.equal((await bind("owner", taskId)).status, 200, kind);
    const req = {query:{taskId}, params:{taskId}, authUser:{id:"stranger", role:"admin"}};
    assert.equal((await probe("get"+route, req)).status, 404, route);
    if (route.endsWith(":taskId")) assert.equal((await probe("post"+route+"/cancel",req)).status,404);
    assert.equal((await probe("get"+route, {...req,authUser:{id:"owner"}})).status,200,route);
  }
  console.log("[U7.4c] media TTL, capacity, SQLite fallback, scoped bindings/reads/cancel and shared 429 quota: ok");
} finally {
  process.env = originalEnv;
  globalThis.fetch = originalFetch;
}
db.close();
console.log("canvas-task-ledger self-check: ok");
