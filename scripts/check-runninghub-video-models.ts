import * as references from '../src/lib/videoPromptReferences';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import { once } from 'node:events';
import { VIDEO_MODELS, videoCapability, videoIssue, videoRatios, clipDurationIssue } from '../src/lib/videoModelCapabilities';
import { registerCanvasVideoRoutes } from '../src/services/canvasVideoBridge';
import { isSparkVideo20Model } from '../src/services/runningHubSparkVideo';
import { initCanvasMediaUsageSchema } from '../src/features/canvas-agent/server/llmUsageStore';
import { readCanvasTask, saveCanvasTask, saveCanvasTaskUpstreamId } from '../src/services/canvasTaskLedger';
import { persistVideoOutputs } from '../src/services/runningHubVideoResults';

import { initVideoSources } from '../src/services/videoArtifactSources';
import { initInfiniteCanvasStore, createCanvas, patchCanvas, getCanvas } from '../src/services/infiniteCanvasStore';

const root = mkdtempSync(path.join(tmpdir(), 'dg-rh-video-'));
const db = new Database(':memory:');
initCanvasMediaUsageSchema(db);
const original = globalThis.fetch;
const originalEnv = process.env;
const host = 'https://mock.invalid';
const mp4 = host + '/video.mp4';
const png = host + '/frame.png';
const results = [{ url: png, fileType: 'png' }, { url: mp4, fileType: 'mp4' }];
let asUser = 'tester';
let pauseUpgrade: Promise<void> | undefined;
let failUpgrade = false;
const app = express();
app.use(express.json(), (req, _res, next) => { Object.assign(req, { authUser: { id: asUser } }); next(); });
const recover = registerCanvasVideoRoutes(app, { projectRoot: root, db });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert(address && typeof address !== 'string');
const base = 'http://127.0.0.1:' + address.port;
const calls: Array<{ path: string; body: any }> = [];
let uploads = 0;
let immediate = true;
let charged = true;
process.env = { STORYBOARD_IMAGE_API_KEY: 'mock-only', STORYBOARD_IMAGE_API_BASE: host, STORYBOARD_IMAGE_POLL_MS: '1' };
globalThis.fetch = async (url, init) => {
  const dest = String(url);
  assert(dest.startsWith(host + '/'));
  if (dest === png) return new Response('frame', { headers: { 'Content-Type': 'image/png' } });
  if (dest === mp4) return new Response('movie', { headers: { 'Content-Type': 'video/mp4' } });
  if (dest.endsWith('/media/upload/binary')) return Response.json({ url: host + '/asset' + ++uploads });
  const body = JSON.parse(String(init?.body));
  const success = { taskId: 'external-1', status: 'SUCCESS', results, ...(charged ? { consumeMoney: 0.29 } : {}) };
  if (dest.endsWith('/openapi/v2/query')) {
    assert.equal(body.taskId, 'external-1');
    return Response.json(success);
  }
  calls.push({ path: dest.slice(host.length), body });
  if (dest.endsWith('/draft-to-video')) {
    if (pauseUpgrade) await pauseUpgrade;
    if (failUpgrade) return Response.json({message:'expired external-1'}, {status:410});
  }
  return Response.json(immediate ? success : { taskId: 'external-1', status: 'RUNNING' });
};

async function post(model: string, options: Record<string, unknown>, status = 200, asyncTask = false) {
  const response = await original(base + '/api/canvas-video' + (asyncTask ? '-tasks' : ''), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'test', model, canvas_id: 'test', ...options }),
  });
  const out = await response.json();
  assert.equal(response.status, status, JSON.stringify(out));
  return out;
}
function verify(result: any) {
  assert(result.artifactId && !JSON.stringify(result).includes('external-1'));
  assert.equal(result.url, result.videos[0].url);
  assert.equal(readFileSync(path.join(root, 'public', result.url), 'utf8'), 'movie');
  assert.equal(readFileSync(path.join(root, 'public', result.lastFrameUrl), 'utf8'), 'frame');
}
try {
  const [, , seed, next, flash, wan, prime, kling] = VIDEO_MODELS;
  assert.equal(VIDEO_MODELS.length, 8);
  for (const c of [seed, next, flash]) assert.equal(isSparkVideo20Model(c.id), false);
  assert.equal(videoCapability('seedance-2.9'), undefined);
  assert.equal(videoCapability('Seedance 2.6 Flash'), flash);
  assert.equal(clipDurationIssue(seed, [2, 28], '视频'), '');
  assert(clipDurationIssue(seed, [1], '音频'));
  assert(clipDurationIssue(seed, [20, 11], '视频'));
  for (const c of [wan, prime]) {
    for (const kind of ['视频', '音频']) {
      assert.match(clipDurationIssue(c, [1], kind), /至少 2 秒/);
      assert.equal(clipDurationIssue(c, [2, 43], kind), '');
    }
  }
  assert(clipDurationIssue(wan, [20, 26], '音频'));
  for (const c of [seed, next, flash]) {
    for (const mode of ['edit', 'extend']) {
      assert.deepEqual(videoRatios(c, '720p', mode), ['adaptive']);
      const params = { omniReferenceTaskType: mode, duration: mode === 'edit' ? '-1' : 15 };
      const videos = [host + '/sample.mp4'];
      assert.match((await post(c.id, params, 400)).error, /参考视频/);
      assert.match((await post(c.id, { ...params, videos, aspect_ratio: '16:9' }, 400)).error, /画幅/);
      assert.equal(videoIssue(c, params, { images: 0, videos: 1, audios: 0 }), '');
      if (mode === 'edit') assert.match((await post(c.id, { ...params, videos, duration: 15 }, 400)).error, /智能时长/);
    }
  }
  console.log('PASS HappyWan 2s minimum and Seedance edit/extend constraints before submission');
  assert(videoRatios(prime, '4k').includes('DCI'));
  assert(!videoRatios(prime, '4k', 'extend').includes('DCI'));
  for (const [model, opts] of [
    ['seedance-2.9', {}], [seed.id, { duration: 31 }], [seed.id, { draft: true, resolution: '720p' }],
    [next.id, { resolution: '480p' }], [flash.id, { audios: Array(6).fill('a') }],
    [wan.id, { referenceTaskType: 'edit', duration: 45 }], [prime.id, { resolution: '4k', outputFormat: 'mov' }],
    [prime.id, { resolution: '720p', dynamicRange: 'hdr' }], [kling.id, { videos: ['v'] }],
  ] as const) await post(model, opts, 400);
  assert.equal(calls.length, 0);
  console.log('PASS exact model IDs, clip lengths, input limits, incompatible settings and unknown model');

  // Execute the actual browser payload builder through its first submit boundary.
  const engine = readFileSync('src/lib/infiniteCanvas/canvasEngine.js', 'utf8');
  const ui = new Function('VIDEO_MODELS', 'videoCapability', 'videoRatios', `
    const escapeHtml = String, escapeAttr = String, tr = String, langIsEn = () => false;
    const providerVideoModels = () => VIDEO_MODELS.map(c => c.id);
    const uniqueModels = ids => [...new Set(ids)];
    ${engine.slice(engine.indexOf('const DEFAULT_VIDEO_MODELS'), engine.indexOf('const AGENT_VIDEO_PARAM_CLAMP_REASONS'))}
    ${engine.slice(engine.indexOf('function videoModelOptions('), engine.indexOf('function allImageModels('))}
    ${engine.slice(engine.indexOf('function videoDockSizePanelHtml('), engine.indexOf('function videoDockAdvancedHtml('))}
    return { videoModelOptions, videoDockSizePanelHtml };
  `)(VIDEO_MODELS, videoCapability, videoRatios);
  for (const c of VIDEO_MODELS) {
    assert(ui.videoModelOptions(c.id).includes(`<option value="${c.id}" selected>${c.label}</option>`));
  }
  for (const c of [seed, next, flash, wan, prime]) {
    const modeKey = c.family === 'seedance' ? 'omniReferenceTaskType' : 'referenceTaskType';
    const node = Object.freeze({ model: c.id, [modeKey]: 'edit', duration: '15', aspectRatio: '16:9' });
    const panel = ui.videoDockSizePanelHtml(node);
    assert.equal(node.duration, '15');
    assert.equal(node.aspectRatio, '16:9');
    assert(panel.includes('data-video-aspect="adaptive" aria-pressed="true"'));
    assert.match(panel, /<select[^>]*video-duration[^>]*disabled/);
    assert(panel.includes(`<option value="${c.smart}" selected>智能</option>`));
    assert(!panel.includes('data-video-aspect="16:9"'));
  }
  console.log('PASS model option IDs and labels, adaptive edit ratio and locked smart duration');
  const from = engine.indexOf('async function runVideoNode(');
  const source = engine.slice(from, engine.indexOf('    const pendingIds =', from));
  assert(from > 0 && source.includes('const videoBody'));
  function videoRunner(model: string, duration: number, refs: any[], prompt = 'test', mutate?: (node: object) => void) {
    const node = { id: 'v', type: 'video', model, duration, prompt };
    const ctx = { nodes: [node], canvas: { id: 'test' }, isNodeDisabled: () => false, agentPendingCount: () => 0,
      loopContext: null, generatorSources: () => refs.map((r, i) => ({ id: r.id || 'ref' + i, refs: [r] })),
      ...references, isMissingAssetUrl: () => false, isVideoUrl: (u: string) => u.endsWith('.mp4'),
      isAudioUrl: (u: string) => u.endsWith('.wav'), orderedSources: (_: unknown, s: unknown) => s,
      composeGeneratorPrompt: () => 'test', resolveVideoProviderId: () => "runninghub", modelProfile: videoCapability, videoIssue, clipDurationIssue,
      captureCanvasOwner: () => ({ canvasId:'test', epoch:1 }), ownsCanvas: () => true,
      referenceSeconds: async () => { mutate?.(node); return 3; }, runSnapshot: () => ({}),
      rejectCanvasAgentPrecondition: (_: unknown, reason: string) => { throw Error(reason); },
    };
    const helpers = engine.slice(engine.indexOf('const checkingVideoInputs ='), from)
      + engine.slice(engine.indexOf('const mediaPromptSources ='), engine.indexOf('function isGenConsoleNode('))
      + engine.slice(engine.indexOf('const legacyVideoBindings'), engine.indexOf('function sparkVideoMentionItems('))
      + engine.slice(engine.indexOf('function mediaKindForRef('), engine.indexOf('function mediaKindForNode('));
    return new Function(...Object.keys(ctx), helpers + source + 'return videoBody; } return runVideoNode;')(...Object.values(ctx));
  }
  const fromDock = (...args: Parameters<typeof videoRunner>) => videoRunner(...args)('v', { agent: true });
  const audio = { kind: 'audio', url: host + '/sample.wav' };
  const video = { kind: 'video', url: host + '/sample.mp4' };
  let failProbe = false;
  const run = videoRunner(seed.id, 30, [video], 'test', () => { if (failProbe) throw Error('probe failed'); });
  const round = (index: number) => run('v', { agent: true, cascade: true, loopContext: { nodeId: 'loop', index } });
  assert.deepEqual((await Promise.all([round(1), round(2), round(1)])).map(Boolean), [true, true, false]);
  assert((await round(1)).model === seed.id);
  failProbe = true;
  await assert.rejects(round(2), /probe failed/);
  failProbe = false;
  assert((await round(2)).model === seed.id);
  assert.deepEqual((await Promise.all([run('v', { agent: true }), run('v', { agent: true })])).map(Boolean), [true, false]);
  console.log('PASS parallel video loop preflight, same-round duplicate and success/failure release');
  for (const patch of [{ count: 4 }, { duration: 8 }, { aspectRatio: '9:16' }, { resolution: '720p' }, { generateAudio: false }]) {
    await assert.rejects(fromDock(seed.id, 30, [video], 'test', n => Object.assign(n, patch)), /核验期间输入已变更/);
  }
  await assert.rejects(fromDock(flash.id, 30, Array(6).fill(audio)), /最多支持/);
  verify(await post(seed.id, { ...await fromDock(seed.id, 30, [audio, video]), returnLastFrame: true }));
  assert.equal(calls[0].path, '/openapi/v2/bytedance/seedance-2.5-global-token/multimodal-video');
  assert.equal(calls[0].body.duration, '30');
  assert.deepEqual(calls[0].body.audioUrls, [audio.url]);
  assert.deepEqual(calls[0].body.videoUrls, [video.url]);
  assert.equal(calls[0].body.returnLastFrame, true);
  await post(next.id, { duration: '-1' });
  assert(!('draft' in calls.at(-1)!.body));
  assert.equal(calls.at(-1)!.body.duration, '-1');
  await post(flash.id, await fromDock(flash.id, 30, [audio]));
  assert.deepEqual(calls.at(-1)!.body.audioUrls, [audio.url]);
  assert.match(calls.at(-1)!.path, /2\.6-flash-global-token/);
  await post(wan.id, await fromDock(wan.id, 45, [video]));
  assert.match(calls.at(-1)!.path, /happywan-standard\/reference-to-video$/);
  assert.equal(calls.at(-1)!.body.duration, '45');
  assert.equal(calls.at(-1)!.body.audio, true);
  await post(prime.id, { duration: 45, resolution: '4k', dynamicRange: 'hdr', aspect_ratio: 'UHD' });
  assert.match(calls.at(-1)!.path, /happywan-prime\/text-to-video$/);
  assert.equal(calls.at(-1)!.body.aspectRatio, 'UHD');
  console.log('PASS real dock -> HTTP -> adapters, 30/45s, audio-only Flash, HappyWan text/reference and Prime HDR');
  charged = false;
  await post(kling.id, { duration: 'auto', aspect_ratio: '9:16' });
  assert(!('duration' in calls.at(-1)!.body));
  assert.equal(calls.at(-1)!.body.aspectRatio, '9:16');
  const bytes = await (await import('sharp')).default({ create: { width: 8, height: 8, channels: 3, background: 'white' } }).png().toBuffer();
  const img = 'data:image/png;base64,' + bytes.toString('base64');
  await post(kling.id, { duration: 45, images: [{ url: img, role: 'last_frame' }, { url: img, role: 'first_frame' }] });
  const last = calls.at(-1)!;
  assert.equal(last.path, '/openapi/v2/kling-v4.5-preview/image-to-video');
  assert.equal(last.body.firstImageUrl, host + '/asset2');
  assert.equal(last.body.lastImageUrl, host + '/asset1');
  assert(!('aspectRatio' in last.body));
  assert(db.prepare('SELECT 1 FROM canvas_media_usage WHERE cost_usd=0.29 AND unpriced=0').get());
  assert(db.prepare('SELECT 1 FROM canvas_media_usage WHERE model=? AND unpriced=1').get(kling.id));
  console.log('PASS Kling ordered roles, automatic duration, upstream fees and unpriced usage records');

  const mixed = [
    { id: 'a', kind: 'image', url: img }, { id: 'motion:preview', ...video },
    { id: 'b', kind: 'image', url: img }, { id: 'song', ...audio },
  ];
  const prompt = '{{b}} {{motion}} {{a}} {{song}} {{b}}';
  for (const c of VIDEO_MODELS.filter(m => m.mentionSyntax)) {
    const body = await fromDock(c.id, 10, mixed, prompt);
    assert.equal(body.real_person_mode, c.mentionSyntax === 'seedance' ? true : undefined);
    await post(c.id, body);
    const sent = calls.at(-1)!.body;
    assert.equal(sent.prompt, c.mentionSyntax === 'seedance'
      ? '@Image2 @Video1 @Image1 @Audio1 @Image2' : '图2 视频1 图1 音频1 图2');
    assert.deepEqual(sent.imageUrls, [host + '/asset' + (uploads - 1), host + '/asset' + uploads]);
    assert.deepEqual(sent.videoUrls, [video.url]);
    assert.deepEqual(sent.audioUrls, [audio.url]);
  }
  const unique = await fromDock(seed.id, 10, [mixed[0], mixed[0], { ...mixed[2], id: 'local:b' }], '{{local:b}} {{a}} {{a}}');
  assert.equal(unique.prompt, '@Image2 @Image1 @Image1');
  assert.equal(unique.images.length, 2);
  const old = await fromDock(wan.id, 10, mixed, '@Image 2 @Video1 @Image1 @Audio 1');
  assert.equal(old.prompt, '图2 视频1 图1 音频1');
  const reordered = await fromDock(seed.id, 10, [...mixed].reverse(), prompt);
  assert.equal(reordered.prompt, '@Image1 @Video1 @Image2 @Audio1 @Image1');
  for (const bad of ['{{missing}}', '{{motion:preview}}', '@Video 2', '@Image0', '@Audio8']) {
    await assert.rejects(fromDock(seed.id, 10, mixed, bad), /引用失效/);
  }
  const removed = [...mixed];
  await assert.rejects(fromDock(seed.id, 10, removed, prompt, () => { removed.length = 0; }), /引用失效/);
  console.log('PASS six models, ordered multi-media references, legacy ordinals and stale references during duration checks');

  immediate = false;
  const task = await post(seed.id, { duration: 30 }, 200, true);
  let result;
  for (let i = 0; i < 100; i++) {
    const state = await (await original(base + '/api/canvas-video-tasks/' + task.task_id)).json();
    if (state.status === 'succeeded') { result = state.result; break; }
    await new Promise(r => setTimeout(r, 20));
  }
  verify(result);
  const now = Date.now();
  saveCanvasTask(db, { id: 'resume', userId: 'tester', nodeId: '', canvasId: 'test', taskType: 'canvas-video',
    payload: { model: seed.id, prompt: 'test' }, status: 'running', error: '', result: null, createdAt: now, updatedAt: now });
  saveCanvasTaskUpstreamId(db, 'resume', 'external-1', '/openapi/v2/query');
  const before = calls.length;
  await recover();
  assert.equal(calls.length, before);
  verify(readCanvasTask(db, 'resume', 'tester')?.result);
  await assert.rejects(persistVideoOutputs({ results: [{ url: png, fileType: 'mp4' }] }, png, root), /不一致/);
  await assert.rejects(persistVideoOutputs({}, png, root), /未返回可识别的视频/);
  // Exercise real SQLite ownership, task reservation, server writeback and recovery.
  initInfiniteCanvasStore(root);
  const owner = { userId: 'tester' };
  const board = createCanvas({ title: 'preview test' }, owner);
  const target = { canvas_id: board.id, node_id: 'video1' };
  const history = () => (getCanvas(board.id, false, owner).nodes[0] as any).history;
  const sample = await post(seed.id, { resolution:'480p', draft:true, duration:10 });
  const other = await post(wan.id, { resolution:'480p' });
  verify(sample);
  assert(sample.canUpgrade && !other.canUpgrade);
  patchCanvas(board.id, [{ op:'upsert_node', node:{ id:target.node_id, type:'video',
    history:[{url:sample.url}], previewRoundUrls:[sample.url], prompt:'edited after draft' } }], owner);
  async function finish(id: string, expected = 'succeeded') {
    for (let i = 0; i < 160; i++) {
      const state = await (await original(base + '/api/canvas-video-tasks/' + id)).json();
      assert(!JSON.stringify(state).includes('external-'));
      if (['succeeded','failed'].includes(state.status)) {
        assert.equal(state.status, expected, state.error);
        return state;
      }
      await new Promise(r => setTimeout(r, 20));
    }
    throw Error('task timeout');
  }
  const kTask = await post(kling.id, { ...target, resolution:'480p' }, 200, true);
  const kSample = (await finish(kTask.task_id)).result;
  verify(kSample);
  assert.deepEqual(kSample.upgradeTargets, ['1080p']);
  const lookup = async () => {
    const resp = await original(base + '/api/canvas-video-previews', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({urls:[sample.url,kSample.url,other.url]}),
    });
    const info = await resp.json();
    assert(!JSON.stringify(info).includes('external-'));
    return info.previews;
  };
  const upgrade = (source: any, resolution: string, status = 200) => post('ignored', {
    ...target, operation:'upgrade', artifactId:source.artifactId, resolution, taskId:'forged',
    prompt:'changed', duration:30, watermark:false, returnLastFrame:true, outputFormat:'mov',
  }, status, true);
  const start = calls.length;
  asUser = 'other-user';
  assert.deepEqual(await lookup(), []);
  await upgrade(sample, 'native4k', 404);
  asUser = 'tester';
  await upgrade(other, 'native1080p', 400);
  await upgrade(kSample, 'native4k', 400);
  await post(seed.id, {operation:'upgrade', artifactId:sample.artifactId}, 400);
  for (const [src, days] of [[sample,7],[kSample,14]] as const) {
    const row = db.prepare('SELECT * FROM video_artifact_sources WHERE artifact_id=?').get(src.artifactId) as any;
    assert.equal(row.expires_at - row.created_at, days * 86400000);
    const age = db.prepare('UPDATE video_artifact_sources SET created_at=?, expires_at=? WHERE artifact_id=?');
    age.run(Date.now() - (days+1)*86400000, Date.now()-1000, src.artifactId);
    await upgrade(src, src.upgradeTargets[0], 410);
    assert.equal((await lookup()).length, 1);
    age.run(row.created_at, row.expires_at, src.artifactId);
  }
  assert.equal(calls.length, start);
  db.prepare('DELETE FROM video_artifact_sources WHERE artifact_id=?').run(kSample.artifactId);
  initVideoSources(db);
  const restored = (await lookup()).find((p:any) => p.url === kSample.url);
  assert.deepEqual(restored.upgradeTargets, ['1080p']);
  kSample.artifactId = restored.artifactId;
  db.prepare('DELETE FROM canvas_task_runs WHERE task_id=?').run(kTask.task_id);
  db.prepare('DELETE FROM canvas_tasks WHERE task_id=?').run(kTask.task_id);
  assert.equal((await lookup()).length, 2);
  console.log('PASS ownership, non-draft, expiry, target whitelist and source retention after task deletion');

  charged = true;
  let release!: () => void;
  pauseUpgrade = new Promise<void>(resolve => { release = resolve; });
  const pending = await upgrade(sample, 'native1080p');
  await upgrade(sample, 'native1080p', 409);
  assert.equal(calls.length, start+1);
  assert((await lookup()).some((p:any) => p.pending[0]?.taskId === pending.task_id));
  release();
  pauseUpgrade = undefined;
  const hd = (await finish(pending.task_id)).result;
  assert(!hd.canUpgrade);
  assert(db.prepare('SELECT 1 FROM canvas_media_usage WHERE task_id=? AND cost_usd>0').get(pending.task_id));
  immediate = true;
  charged = false;
  const uhdTask = await upgrade(sample, 'native4k');
  const uhd = (await finish(uhdTask.task_id)).result;
  assert(db.prepare('SELECT 1 FROM canvas_media_usage WHERE task_id=? AND unpriced=1').get(uhdTask.task_id));
  const kFinal = (await finish((await upgrade(kSample,'1080p')).task_id)).result;
  assert.deepEqual(calls.slice(start), [
    ...['native1080p','native4k'].map(resolution => ({
      path:'/openapi/v2/bytedance/seedance-2.5-global-token/draft-to-video',
      body:{draftTaskId:'external-1', resolution, outputFormat:'mov', watermark:false, returnLastFrame:true},
    })),
    {path:'/openapi/v2/kling-v4.5-preview/draft-to-video',body:{taskId:'external-1', watermark:false}},
  ]);
  assert.deepEqual(history().map((item:any) => item.url), [sample,kSample,hd,uhd,kFinal].map(r=>r.url));
  assert.equal(history().at(-1).lastFrameUrl, kFinal.lastFrameUrl);
  assert.equal(history().at(-1).prompt, 'test');
  console.log('PASS native1080p/native4k/Kling 1080p, duplicate rejection, preview retention, history and billing');
  failUpgrade = true;
  const failed = await finish((await upgrade(sample,'native4k')).task_id, 'failed');
  assert.match(failed.error,/过期/);
  assert.equal(calls.length, start+4);
  assert.equal(history().length, 5);
  assert(calls.at(-1)!.path.endsWith('/draft-to-video'));
  failUpgrade = false;
  const restartCount = calls.length;
  for (const [id, operation, resolution] of [['resume-draft','generate','480p'],['resume-upgrade','upgrade','native4k']]) {
    saveCanvasTask(db, { id, userId:'tester', nodeId:target.node_id, canvasId:board.id, taskType:'canvas-video',
      payload:{...target,operation,model:seed.id,prompt:'original',resolution},status:'running',
      error:'',result:null,createdAt:Date.now(),updatedAt:Date.now() });
    saveCanvasTaskUpstreamId(db,id,'external-1','/openapi/v2/query');
    await recover();
    const recovered = (await finish(id)).result;
    verify(recovered);
    assert.equal(recovered.canUpgrade, operation === 'generate');
    assert.equal(history().at(-1).url,recovered.url);
  }
  assert.equal(restartCount,calls.length);
  const previous = history().at(-1).url;
  saveCanvasTask(db, { id:'late', userId:'tester', nodeId:target.node_id, canvasId:board.id, taskType:'canvas-video',
    payload:{...target,operation:'upgrade',model:seed.id,resolution:'native4k'},status:'running',
    error:'',result:null,createdAt:now - 20000,updatedAt:now });
  saveCanvasTaskUpstreamId(db,'late','external-1','/openapi/v2/query');
  await recover();
  const late = (await finish('late')).result;
  assert.equal(history().at(-1).url,late.url);
  assert.equal((getCanvas(board.id, false, owner).nodes[0] as any).videoUrl,previous);
  assert.equal(restartCount,calls.length);
  console.log('PASS legacy backfill and late upgrade retained without replacing newer primary');
  console.log('PASS failure without regeneration, recovery via query only for both draft and upgrade');
  // 尾帧预处理失败时仍保留主视频，先后顺序不影响结果。
  for (const list of [[{ url: png, fileType: 'mp4' }, results[1]], [results[1], { url: png, fileType: 'mp4' }]]) {
    const partial = await persistVideoOutputs({ results: list }, mp4, root);
    assert.match(partial.warning || '', /尾帧转存失败/);
    assert.equal(partial.lastFrameUrl, undefined);
    assert.equal(readFileSync(path.join(root, 'public', partial.video), 'utf8'), 'movie');
  }
  process.env.UPSTREAM_VIDEO_PROXY_MAX_BYTES = '2';
  await assert.rejects(persistVideoOutputs({}, mp4, root), /大小限制/);
  console.log('PASS reversed PNG/MP4, stream limit, synchronous, polling and recovery without resubmission');
} finally {
  globalThis.fetch = original;
  process.env = originalEnv;
  server.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
}
