import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  shouldParkTaskResult,
  canOrphanOntoCurrent,
} from '../src/lib/infiniteCanvas/canvasTaskIsolation.js';

assert.equal(shouldParkTaskResult('A', 'B'), true);
assert.equal(shouldParkTaskResult('A', 'A'), false);
assert.equal(shouldParkTaskResult('', 'B'), false);
assert.equal(shouldParkTaskResult('A', ''), false);

assert.equal(canOrphanOntoCurrent('A', 'A'), true);
assert.equal(canOrphanOntoCurrent('A', 'B'), false);
assert.equal(canOrphanOntoCurrent('', 'B'), true);
assert.equal(canOrphanOntoCurrent('A', ''), false);

// 执行引擎的实际异步入口，控制上传回包时点，避免加载整个浏览器环境。
const engine = readFileSync(new URL('../src/lib/infiniteCanvas/canvasEngine.js', import.meta.url), 'utf8');
const functions = ['canvasSourceMediaKey', 'captureCanvasOperationContext', 'commitCanvasOperation',
  'outputUrlValue', 'captureVideoFrameFromNode', 'commitVideoTrim', 'applyImageBrush', 'applyImageGridSplit', 'spawnImagesFromUrls'];
const code = functions.map(name => {
  const start = engine.indexOf('function ' + name + '(');
  assert.ok(start > 0, name);
  return engine.slice(engine.lastIndexOf('\n', start) + 1, engine.indexOf('\n}', start) + 2);
}).join('\n');

for (const mode of ['frame-switch', 'trim-switch', 'brush-switch', 'grid-switch', 'grid-replaced', 'grid-deleted', 'grid-ok', 'grid-partial']) {
  const uploaded = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  let undo = 0, saves = 0, seq = 0, alerts = 0;
  const upload = () => { waiting.resolve(); return uploaded.promise; };
  const source = {id:'src', type:'image', name:'media', url:'/source'};
  const state = {
    canvas:{id:'A'}, nodes:[source], connections:[], selected:new Set(), canvasMediaEpoch:1, openingCanvas:false,
    langIsEn:() => false, uid:() => String(++seq), softAlert:() => alerts++,
    pushUndo:() => undo++, scheduleSave:() => saves++, ensureCanvas:() => true,
    document:{createElement:() => ({getContext:() => ({drawImage(){}}), toBlob:fn => fn(new Blob())})},
    FormData, isCanvasVideoSourceNode:() => true, resolveVideoCaptureUrl:() => source.url,
    resolveVideoElementForCapture:() => ({videoWidth:32, videoHeight:32}), seekVideoForCaptureMode:async () => 0,
    apiFetch:async () => ({ok:true, json:async () => ({files:await upload()})}),
    setStatus(){}, exportTrimmedVideoBlob:async () => new Blob(), closeVideoTrimDock(){},
    imageEditApplyLock:false, editDrawDirty:true, brushTool:'label', domGet:() => null,
    editDrawCanvas:() => ({width:32,height:32}), canvasToPngBlob:async () => new Blob(),
    uploadCroppedBlob:async () => (await upload())[0],
    editExportSourceUrl:() => source.url, loadImageBitmapForExport:async () => ({naturalWidth:90,naturalHeight:90}),
    gridSplitRects:() => Array.from({length:9}, (_,i) => ({w:30,h:30,col:i%3,row:Math.floor(i/3)})),
    uploadImageBlobs:upload, findRightSpawnPoint:() => ({x:0,y:0}), canConnect:() => true,
    commitStructureDomPatch(){}, refreshSelectionVisuals(){}, closeImageEditor(){}, render(){},
  };
  runInNewContext(code, state);
  state.cropState = {nodeId:source.id, operation:state.captureCanvasOperationContext(source.id)};
  state.videoTrimState = {...state.cropState, url:source.url, start:0, end:1, duration:2};
  const job = mode === 'frame-switch' ? state.captureVideoFrameFromNode('src')
    : mode === 'trim-switch' ? state.commitVideoTrim()
    : mode === 'brush-switch' ? state.applyImageBrush() : state.applyImageGridSplit();
  await waiting.promise;
  if (mode.endsWith('switch')) {
    state.canvas = {id:'B'};
    state.nodes = [{...source}, {id:'other'}]; // B 故意复用相同的 ID 和 URL
    state.connections = [{id:'link',from:'src',to:'other'}];
  }
  if (mode === 'grid-replaced') source.url = '/different';
  if (mode === 'grid-deleted') state.nodes = [];
  const before = structuredClone([state.nodes, state.connections]);
  uploaded.resolve(Array.from({length:mode === 'grid-partial' ? 8 : 9}, (_,i) => ({url:'/out/' + i})));
  await job;
  if (mode === 'grid-ok') {
    assert.deepEqual([state.nodes.length, state.connections.length, undo, saves], [10,9,1,1]);
  } else {
    assert.deepEqual([state.nodes, state.connections], before, mode);
    assert.deepEqual([undo, saves, alerts], [0,0,1], mode);
  }
}
console.log('[Wave 2] 截帧、剪辑、标注和九宫格切板零写入，换源、删源、部分上传均拦截，九图仅一次撤销与保存');
console.log('check-canvas-task-isolation: ok');
