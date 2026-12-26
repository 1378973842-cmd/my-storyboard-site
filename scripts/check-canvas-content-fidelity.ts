import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { initCanvasGenerationsSchema, recordFileOwnership, canAccessUploadPath } from "../src/services/canvasGenerations.js";
import { compositeVideos, extractVideoFrame } from "../src/services/ffmpegMediaTools.js";
import { executeInspectionTool, extractVideoFramesForVision } from "../src/features/canvas-agent/server/mediaInspector.js";
import { compressedVisionUrls } from "../src/features/canvas-agent/server/routeHelpers.js";
import { ffmpegQueueSnapshot, runFfmpegTask, runMediaProcess } from "../src/features/canvas-agent/server/mediaTaskQueue.js";
import { checkCanvasContentFidelity } from "../src/services/canvasContentFidelity.js";

const valid = {
  prompt: "{{image-1}} 作为角色外观参考。林深说：{你回来了。}",
  durationSec: 6,
  fidelity: {
    strict: true,
    source_dialogue: "林深：{你回来了。}",
    refs: [{ node_key: "image-1", role: "character_anchor" }],
    speech_duration_sec: 2.4,
    silent_beats_sec: 1,
  },
};
assert.deepEqual(checkCanvasContentFidelity(valid), []);

const landed = {
  prompt: "角色锚点：诸葛亮 作为角色外观参考。",
  durationSec: 15,
  fidelity: {
    strict: true,
    refs: [{ node_key: "gen_anchor", name: "角色锚点：诸葛亮", role: "character" }],
  },
};
assert.deepEqual(checkCanvasContentFidelity(landed), []);
const missedName = checkCanvasContentFidelity({
  ...landed,
  prompt: "帐中备战，没有提到锚点。",
}).map((item) => item.code);
assert.ok(missedName.includes("REF_NOT_EXPLAINED"));

const codes = checkCanvasContentFidelity({
  prompt: "{{unknown}} 苏晚说：{我从未离开。}",
  durationSec: 1,
  fidelity: {
    strict: true,
    source_dialogue: "林深：{你回来了。}",
    refs: [{ node_key: "image-1", role: "character_anchor" }],
    speech_duration_sec: 2.4,
    silent_beats_sec: 1,
  },
}).map((item) => item.code);
assert.ok(codes.includes("MISSING_DIALOGUE"));
assert.ok(codes.includes("UNSOURCED_DIALOGUE"));
assert.ok(codes.includes("REF_NOT_EXPLAINED"));
assert.ok(codes.includes("UNDECLARED_REF"));
assert.ok(codes.includes("SPEAKER_UNATTRIBUTED"));
assert.ok(codes.includes("DURATION_TOO_SHORT"));

const uncalibrated = checkCanvasContentFidelity({
  ...valid,
  fidelity: { ...valid.fidelity, speech_duration_sec: undefined },
});
assert.ok(uncalibrated.some((item) => item.code === "SPEECH_DURATION_UNCALIBRATED"));

async function checkMediaIsolation() {
  const root = mkdtempSync(join(tmpdir(), "canvas-media-scope-"));
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys=OFF");
    initCanvasGenerationsSchema(db);
    const access = { db, userId: "owner" }, other = { db, userId: "other" };
    const dir = join(root, "public", "uploads");
    mkdirSync(dir, { recursive: true });
    const sourceVideoPath = "/uploads/clip.mp4";
    const ffmpeg = process.env.FFMPEG_PATH || createRequire(import.meta.url)("ffmpeg-static") || "ffmpeg";
    await runMediaProcess(ffmpeg, ["-f", "lavfi", "-i", "color=c=blue:s=80x48:d=1", "-pix_fmt", "yuv420p",
      join(dir, "clip.mp4")], 15000);
    recordFileOwnership(db, sourceVideoPath, access.userId);
    const params = { projectRoot: root, access, sourceVideoPath };
    const nodes = [{ id: "clip", type: "video", url: sourceVideoPath, duration: 1 }];
    await assert.rejects(extractVideoFrame({ ...params, access: other }), { status: 403 });
    await assert.rejects(extractVideoFrame({ ...params, sourceVideoPath: join(dir, "clip.mp4") }), { status: 403 });
    await assert.rejects(compositeVideos({ ...params, videoList: [{ sourceVideoPath }],
      audioList: [{ sourceAudioPath: "/uploads/unregistered.wav" }] }), { status: 403 });
    await assert.rejects(extractVideoFramesForVision(root, nodes, { access: other }), { status: 403 });
    const frame = await extractVideoFrame({ ...params, frames: "first" });
    const output = await compositeVideos({ ...params, videoList: [{ sourceVideoPath }] });
    const sheets = await extractVideoFramesForVision(root, nodes, { access, everyFrame: true });
    assert.ok(sheets.sheetCount >= 1, sheets.error);
    const view = (owner: typeof access, url: string) => executeInspectionTool(
      { function: { name: "view_image", arguments: '{"crop":[0,0,0.5,0.5]}' } },
      [{ id: "frame", type: "image", url }], [], root, [], { access: owner },
    );
    const crop = JSON.parse(await view(access, frame.imageUrl)).images[0].url;
    assert.match(crop, /^\/uploads\/canvas\/vision-crop-/);
    for (const url of [frame.imageUrl, output.videoUrl, ...sheets.frames, crop]) {
      assert.equal(canAccessUploadPath(db, url, access.userId), true);
      assert.equal(canAccessUploadPath(db, url, other.userId), false);
    }
    await assert.rejects(view(other, "https://example.invalid" + frame.imageUrl), { status: 403 });
    assert.equal((await compressedVisionUrls(root, [frame.imageUrl], 1024, access)).length, 1);
    assert.deepEqual(await compressedVisionUrls(root, [frame.imageUrl], 1024, other), []);

    // 用实际可中断的本地子进程占住重队列。抽帧须先完成，排队请求取消不能执行。
    const pidFile = join(root, "child.pid");
    const active = new AbortController(), waiting = new AbortController();
    const heavy = runFfmpegTask(() => runMediaProcess(process.execPath, [
      "-e", "require('fs').writeFileSync(process.argv[1],String(process.pid)); setInterval(()=>{},1000);", pidFile,
    ], 15000, active.signal), { lane: "compose", signal: active.signal });
    try {
      for (let i = 0; i < 400 && !existsSync(pidFile); i++) await delay(10);
      const pid = Number(readFileSync(pidFile, "utf8"));
      assert.ok(pid > 0);
      const pending = Array.from({ length: 4 }, () =>
        runFfmpegTask(async () => assert.fail("cancelled slot executed"), { lane: "compose", signal: waiting.signal }));
      const cancelled = Promise.allSettled(pending);
      assert.equal(ffmpegQueueSnapshot("compose").pending, 4);
      await assert.rejects(runFfmpegTask(async () => {}, { lane: "compose" }), { status: 429 });
      await extractVideoFrame({ ...params, frames: "first" });
      assert.equal(ffmpegQueueSnapshot("compose").active, 1);
      waiting.abort();
      assert.ok((await cancelled).every(item => item.status === "rejected"));
      active.abort();
      await assert.rejects(heavy, { name: "AbortError" });
      assert.throws(() => process.kill(pid, 0));
      assert.deepEqual(ffmpegQueueSnapshot("compose"), { active: 0, pending: 0, limit: 1 });
    } finally {
      waiting.abort();
      active.abort();
      await heavy.catch(() => {});
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}
await checkMediaIsolation();
console.log("[U7.4c] FFmpeg ownership, vision cache, derived media, independent queues, overflow and abort: ok");
console.log("canvas-content-fidelity self-check: ok");
