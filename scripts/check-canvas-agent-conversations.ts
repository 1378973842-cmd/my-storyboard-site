import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { compactHistoryWithLlm } from "../src/features/canvas-agent/core/history.js";
import { replayTurnToolHistory, storedTurnToolGroup } from "../src/features/canvas-agent/core/turnToolHistory.js";
import { normalizeResponsesToolResponse } from "../src/features/canvas-agent/server/llmClient.js";
import { confirmedVideoReviews, singleMediaReceipt } from "../src/features/canvas-agent/server/registerCanvasAgentRoutes.js";
import { TurnPreflight } from "../src/features/canvas-agent/server/visionPreflight.js";
import {
  appendCanvasAgentMessage,
  createCanvasAgentConversation,
  deleteCanvasAgentConversation,
  initCanvasAgentConversationSchema,
  listCanvasAgentConversations,
  listCanvasAgentMessages,
  renameCanvasAgentConversation,
  resolveCanvasAgentConversation,
} from "../src/features/canvas-agent/server/conversationStore.js";

const db = new Database(":memory:");
initCanvasAgentConversationSchema(db);

const first = createCanvasAgentConversation(db, "user-a", "canvas-a", "第一场雨夜");
createCanvasAgentConversation(db, "user-a", "canvas-b", "其它画布");
createCanvasAgentConversation(db, "user-b", "canvas-a", "其它用户");
assert.deepEqual(
  listCanvasAgentConversations(db, "user-a", "canvas-a").map((item) => item.id),
  [first.id],
);

appendCanvasAgentMessage(db, "user-a", first.id, "user", "创建三个镜头");
appendCanvasAgentMessage(db, "user-a", first.id, "assistant", "建议已准备", {
  proposal: { id: "proposal-fixture", status: "pending" },
});
const messages = listCanvasAgentMessages(db, "user-a", first.id);
assert.equal(messages.length, 2);
assert.equal((messages[1].metadata.proposal as { id: string }).id, "proposal-fixture");
assert.deepEqual(listCanvasAgentMessages(db, "user-b", first.id), []);

assert.throws(
  () => resolveCanvasAgentConversation(
    db,
    "user-a",
    "canvas-b",
    first.id,
    "不应跨画布",
  ),
  /不属于当前画布/,
);

const renamed = renameCanvasAgentConversation(db, "user-a", first.id, "雨夜追逐");
assert.equal(renamed?.title, "雨夜追逐");
assert.equal(deleteCanvasAgentConversation(db, "user-b", first.id), false);
assert.equal(deleteCanvasAgentConversation(db, "user-a", first.id), true);
assert.equal(listCanvasAgentMessages(db, "user-a", first.id).length, 0);

const panel = readFileSync(
  "src/features/canvas-agent/ui/AgentFloatingPanel.tsx",
  "utf8",
);
const css = readFileSync(
  "src/features/canvas-agent/ui/canvas-agent.css",
  "utf8",
);
assert.match(panel, /loadAgentConversation/);
// 重开时的状态保持由 check.ts 直接调用 proposalOnReopen 测，
// 不在这里锁源码文本——
// 这个字面量现在在 proposalPersistence.ts，
// 文本锁锁的是实现位置而不是行为。
assert.match(panel, /canvas-agent-open/);
assert.match(panel, /aria-label=\{expanded && !floating \? '停靠回右侧' : '展开居中浮窗'\}/);
assert.match(panel, /title=\{expanded && !floating \? '停靠回右侧' : '展开居中浮窗'\}/);
assert.match(panel, /beginPanelDrag/);
assert.match(panel, /requestAnimationFrame\(paint\)/);
assert.match(panel, /resolveFloatingPlacement/);
assert.match(panel, /FLOATING_OBSTACLE_SELECTOR/);
assert.match(panel, /原节点重做/);
assert.match(panel, /mentionQueryAt/);
assert.match(css, /\.canvas-agent-mentions/);
// finish 定义在 move 之前；不能让跨函数的正则把结束时落位误判成逐帧 setState。
const drag = panel.slice(panel.indexOf('const beginPanelDrag'), panel.indexOf('const beginResize'));
const finish = drag.match(/const finish = \(\) => \{[\s\S]*?\n      \};/)?.[0];
assert.ok(finish, '拖拽缺少结束回调');
assert.match(finish, /setFloatingPosition\(\{ x: placement\.x, y: placement\.y \}\)/);
assert.doesNotMatch(drag.replace(finish, ''), /setFloatingPosition\s*\(|setExpandedRect\s*\(/);
assert.match(drag, /const move = [\s\S]*moveEvent\.clientX[\s\S]*requestAnimationFrame\(paint\)/);
assert.match(css, /\.infinite-canvas-root\.canvas-agent-open \.minimap/);
assert.match(css, /html\.canvas-image-edit-open \.canvas-agent-layer/);
assert.match(css, /\.canvas-agent-panel\.is-expanded\s*\{\s*top:\s*72px/);
assert.match(css, /\.canvas-agent-panel\.is-floating/);
assert.match(css, /\.canvas-agent-panel\.is-floating\.is-dragging/);
assert.match(css, /@media \(max-width: 720px\)/);

// U7.4d 同正文、跨压缩边界、同一毫秒追加消息都只能命中实际持久化 ID。
const thread = createCanvasAgentConversation(db, "owner", "canvas", "重复回复");
const reply = "已完成".repeat(60);
for (const id of ["first", "second"]) {
  appendCanvasAgentMessage(db, "owner", thread.id, "user", "继续");
  appendCanvasAgentMessage(db, "owner", thread.id, "assistant", reply, { turnToolMessages: [
    { role: "assistant", tool_calls: [{ id, function: { name: "get_node_details", arguments: "{}" } }] },
    { role: "tool", tool_call_id: id, content: id },
  ] });
}
const boundary = appendCanvasAgentMessage(db, "owner", thread.id, "user", "继续");
appendCanvasAgentMessage(db, "owner", thread.id, "assistant", reply);
db.prepare("UPDATE canvas_agent_messages SET created_at=1 WHERE conversation_id=?").run(thread.id);
const prior = listCanvasAgentMessages(db, "owner", thread.id, boundary);
assert.equal(prior.length, 4);
const groups = prior.flatMap(row => Array.isArray(row.metadata.turnToolMessages)
  ? [storedTurnToolGroup(row.id, row.metadata.turnToolMessages)] : []);
const history = prior.map(({id, role, content}) => ({id, role, content}));
const traceIds = (rows: typeof history) => replayTurnToolHistory(rows, groups)
  .filter(row => row.role === "tool").map(row => row.tool_call_id);
assert.deepEqual(traceIds(history), ["first", "second"]);
assert.deepEqual(traceIds(history.slice(-2)), ["second"]);
assert.deepEqual(traceIds([{ ...history[3], content: "已截短" }]), ["second"]);
assert.deepEqual(traceIds([{ ...history[3], id: "" }]), []);

// 使用模拟上游校验真实 Chat Completions 响应分支，不向外发送请求。
const savedEnv = process.env;
const savedFetch = globalThis.fetch;
const model = "moonshot:kimi-k3.1-pro";
const response = (finish_reason: string, content: string) => ({ choices: [{ finish_reason, message: { content } }] });
try {
  process.env = { MOONSHOT_API_KEY: "fixture", MOONSHOT_API_BASE: "https://compact.invalid/v1" };
  let writes = 0;
  const options = { model, onPersistCache: () => { writes++; } };
  for (const [reason, text] of [["length","截断"], ["", "无结束原因"], ["stop","  "], ["stop","<think>仅思考</think>"]]) {
    globalThis.fetch = async () => Response.json(response(reason, text));
    const failed = await compactHistoryWithLlm(history, 2, options);
    assert.deepEqual(failed.kept, history);
    assert.equal(failed.digest, "");
    assert.equal(writes, 0);
  }
  globalThis.fetch = async () => Response.json(response("stop", "已确认保留原构图"));
  const ok = await compactHistoryWithLlm(history, 2, options);
  assert.deepEqual(ok.kept, history.slice(-2));
  assert.equal(writes, 1);
} finally {
  process.env = savedEnv;
  globalThis.fetch = savedFetch;
}

// 工具抽帧成功并不证明发给模型。使用真正的预检管线覆盖读取失败、预算丢图和响应中断。
const frame = "/uploads/agent-frames/frame.jpg";
const video = { node: { id: "vid_1", type: "video" }, seq: 1, since: 1, output: "v1", config: "c1",
  ready: true, manual: false, reviewed: false, versionChanged: false };
const logs = [{ id: "inspect", name: "view_video", state: "done" as const, label: "抽帧",
  media: [{ kind: "video_frame" as const, nodeId: video.node.id, url: frame }] }];
const proofs = new Map([[frame, { id: video.node.id, output: video.output, config: video.config, reviewed: true as const }]]);
const reviewed = (sent: readonly string[]) => Boolean(singleMediaReceipt(video, video, "", "", logs, true,
  confirmedVideoReviews(sent, proofs)).mediaVersion?.reviewed);
assert.equal(singleMediaReceipt(video, video, "", "", logs, true, confirmedVideoReviews([frame])).mediaVersion?.reviewed, undefined);
assert.equal(reviewed([]), false);
assert.equal(reviewed(["/other.jpg"]), false);
for (const mode of ["ok", "read_failed", "budget", "wire_omitted"]) {
  const preflight = new TurnPreflight("", () => ({ hardLimit: 128000, workingLimit: 128000, maxOutputTokens: 1000,
    closingOutputTokens: 1000, maxBytes: mode === "budget" ? 512 : 8192 }),
    async () => mode === "read_failed" ? [] : ["data:image/jpeg;base64," + "A".repeat(2048)]);
  const message = { role: "user", content: "抽帧" };
  preflight.attach(message, message.content, [{ url: frame, label: "frame", high: true }]);
  await preflight.prepare(model, [message], 1000, () => ({ messages: [message] }),
    body => mode === "wire_omitted" ? { messages: [] } : body);
  const valid = response("stop", "已审片");
  const rejected = normalizeResponsesToolResponse({ status: "failed", output_text: "部分回复" });
  assert.equal(reviewed(preflight.confirmedToolImages(message, rejected)), false);
  assert.equal(reviewed(preflight.confirmedToolImages(message, response("length", "截断"))), false);
  assert.equal(reviewed(preflight.confirmedToolImages(message, response("interrupted", "中断"))), false);
  assert.equal(reviewed(preflight.confirmedToolImages(message, valid)), mode === "ok");
  preflight.recordInput(100);
  assert.equal(reviewed(preflight.confirmedToolImages(message, valid)), false);
}
console.log("[U7.4d] exact persisted history IDs, compaction failure preservation, acknowledged video frames: ok");
db.close();
console.log("canvas-agent-conversations self-check: ok");
