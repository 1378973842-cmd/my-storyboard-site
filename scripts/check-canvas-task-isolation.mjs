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

// U7.4b：运行生产函数，控制任务创建、网络回执和切板时刻，无真实请求。
const block = (from, to) => {
  const start = engine.indexOf(from), end = engine.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, from);
  return engine.slice(start, end).replace(/^export /gm, '');
};
const makePayment = new Function(`
  let canvas = {id:'A'}, canvasMediaEpoch = 1, openingCanvas = false;
  const node = {id:'gen',_pending:[{id:'p0'}, {id:'p1'}, {id:'p2'}]}, nodes = [node];
  const ledger = new Map(), notices = [], terminal = [], delays = [], bound = [], deleted = [];
  const pendingHostForNode = () => node, canvasTaskLedgerRaw = id => ledger.get(id);
  const update = (id, info) => ledger.set(id, info), registerCanvasTaskLedger = update;
  const stampPendingCanvasTask = (_, id, task) => {
    bound.push([id, task]); update(task, {canvasId:canvas.id}); return true;
  };
  const softAlert = text => notices.push(text), setStatus = softAlert, scheduleSave = () => {};
  let hydrateServerCanvasTaskLedger = () => {};
  const dropUnboundGenPending = (_, ids) => deleted.push(...ids);
  const completed = id => terminal.push(['success',id]), failed = id => terminal.push(['failed',id]);
  const completeCanvasImageTask = completed, completeCanvasVideoTask = completed, completeRunningHubTask = completed;
  const failCanvasImageTask = failed, failCanvasVideoTask = failed, failRunningHubTask = failed;
  const isCanvasTaskTracked = id => ledger.has(id), tr = s => s, observeRemoteVersion = () => {};
  const sleep = async ms => { delays.push(ms); };
  let apiFetch;
  ${block('export function captureCanvasOwner(', 'function trackCanvasUpload(')}
  ${block('function updateUnboundSlots(', 'async function runGeneratorSingle(')}
  ${block('const canvasImagePolls =', 'function normalizeTaskResultVideos(')}
  return {
    submit:(create,taskType='online-image') => submitPaidSlots(node,captureCanvasOwner(),{intentId:'job'},
      ['p0','p1','p2'],[{}, {}, {}],create,taskType),
    retry:(create,verifyApproval,taskType='online-image') => submitPaidSlots(node,captureCanvasOwner(),
      {intentId:{retryOf:'job'},verifyApproval}, ['p0','p1','p2'],[{}, {}, {}],create,taskType),
    poll:pollPaidTask, read:url => readTaskProgress(url,Date.now()+40,captureCanvasOwner()),
    net: fn => { apiFetch=fn; }, switchTo:id => {canvas={id}; canvasMediaEpoch++;},
    hydrate:fn=>{hydrateServerCanvasTaskLedger=()=>fn(node);},
    bound, ledger, terminal, delays, deleted, notices
  };
`);
{
  const h = makePayment(), wait = Promise.withResolvers();
  let settled = false;
  h.hydrate(async node => {
    await wait.promise;
    node._pending[1].canvasTaskId = 'already-paid';
  });
  const pending = h.submit(async () => {throw Error('POST 回执中断');}, 'canvas-video')
    .finally(()=>{settled=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(settled,false);
  wait.resolve();
  assert.deepEqual(await pending,[{task_id:'already-paid'}]);
  assert.deepEqual(h.deleted,['p0','p2']);
}
// 丢回执和明确失败是两种状态。只对明确失败槽位推进一代，已受理的直接查，未知的复用原键。
for(const type of ['canvas-image','canvas-video','image-repair-agent','replica-agent']){
  const h = makePayment(), posted = [];
  const create = async body => { posted.push(body.idempotencyKey); return {task_id:'new'+body.slotIndex}; };
  const retry = verify => h.retry(create, verify, type === 'canvas-image' ? 'online-image' : type);
  const slot = (slotIndex,status,generation = 0) => ({
    node_id:'gen',task_type:type,slotIndex,status,task_id:'old'+slotIndex,
    batchKey:'job:gen',idempotencyKey:'job:gen:'+slotIndex+(generation ? ':retry'+generation : ''),
  });
  let submissions = [slot(0,'succeeded'),slot(1,'failed'),slot(2,'running')];
  h.net(async (url,{signal}) => {
    assert.equal(url,'/api/canvas-task-ledger?canvas_id=A&batch_key=job%3Agen');
    assert.ok(signal instanceof AbortSignal);
    return {ok:true,json:async()=>({submissions})};
  });
  const tasks = await retry(count => assert.equal(count,3));
  assert.deepEqual(posted,['job:gen:1:retry1']);
  assert.deepEqual(tasks.map(t=>t.task_id),['new1','old2']);
  assert.deepEqual(h.deleted,['p0']);
  submissions = [slot(1,'queued',1),slot(1,'failed'),slot(2,'succeeded')];
  posted.length = 0;
  await retry();
  assert.deepEqual(posted,['job:gen:0']);
  submissions = [slot(0,'succeeded'),slot(1,'failed',1),slot(1,'failed'),slot(2,'succeeded')];
  await retry();
  assert.deepEqual(posted,['job:gen:0','job:gen:1:retry2']);
  posted.length = 0;
  submissions = [0,1,2].map(i=>slot(i,'succeeded'));
  assert.deepEqual(await retry(),[]);
  submissions = [{...slot(0,'failed'),manualCheck:true}];
  await assert.rejects(retry(),/人工核查/);
  submissions = [slot(0,'failed')];
  await assert.rejects(retry(()=>{throw Error('审批变化');}),/审批变化/);
  h.net(async()=>({ok:false,status:503}));
  await assert.rejects(retry(),/无法核对/);
  h.net(async()=>({ok:true,json:async()=>{h.switchTo('B');return {submissions};}}));
  await assert.rejects(retry(),/画布/);
  assert.deepEqual(posted,[]);
}
console.log('[U7.4.1] 已受理接管、已成功跳过、未知沿用原键、仅失败槽换代、失联和切板禁止新提交通过');
for(const kind of ['image','video']){
  const h = makePayment(), late = Promise.withResolvers(), keys = [];
  const work = h.submit(async payload => {
    keys.push(payload.idempotencyKey);
    assert.equal(payload.canvas_id, 'A');
    if(payload.slotIndex === 1) throw Error('拒绝 1');
    if(payload.slotIndex === 2) return late.promise;
    return {task_id:'ok0'};
  }, kind === 'video' ? 'canvas-video' : 'online-image');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.bound, [['p0','ok0']]); // 第三槽没返回时第一槽已可恢复
  late.resolve({task_id:'ok2'});
  assert.deepEqual((await work).map(t => t.task_id), ['ok0','ok2']);
  assert.deepEqual(h.deleted, ['p1']);
  const replay = [];
  await h.submit(async body => { replay.push(body.idempotencyKey); return {task_id:'ok'+body.slotIndex}; });
  assert.deepEqual(replay,keys);
  assert.equal(new Set(keys).size,3);
  let calls = 0;
  h.net(async (_, {signal}) => {
    assert.ok(signal instanceof AbortSignal);
    if(++calls===1) throw Error('offline');
    if(calls===2) return {ok:false,status:503};
    assert.equal(h.terminal.length,0);
    return {ok:true,json:async()=>({status:'succeeded',result:{url:'/ok'}})};
  });
  assert.equal(await h.poll('ok0',kind),'succeeded');
  assert.deepEqual(h.terminal,[['success','ok0']]);
  assert.deepEqual(h.delays,[800,1600]);
  h.net(async () => ({ok:true,json:async()=>({status:'failed',error:'明确失败'})}));
  assert.equal(await h.poll('ok2',kind),'failed');
  assert.deepEqual(h.terminal[1],['failed','ok2']);
}
{
  const h = makePayment(), first = Promise.withResolvers();
  const work = h.submit(() => first.promise);
  h.switchTo('B');
  first.resolve({task_id:'parked'});
  await work;
  assert.equal(h.ledger.get('parked').canvasId,'A');
  assert.deepEqual(h.bound,[]);
  assert.equal(await h.poll('parked','image'),'parked');
  h.switchTo('A');
  h.net(async () => ({ok:true,json:async()=>{h.switchTo('B');h.switchTo('A');return {status:'succeeded'};}}));
  assert.equal(await h.poll('parked','image'),'parked'); // 相同 id，旧世代
  assert.deepEqual(h.terminal,[]);
  let aborted = false;
  h.net((_, {signal}) => new Promise((_,reject) => signal.addEventListener('abort', () => {
    aborted=true; reject(signal.reason);
  })));
  assert.equal(await h.read('/test'),null);
  assert.ok(aborted && h.ledger.has('parked'));
}
{
  const h = makePayment();
  h.ledger.set('audio',{canvasId:'A'});
  let calls = 0;
  h.net(async () => ++calls===1 ? {ok:false,status:502} : {ok:true,json:async()=>({data:{status:'SUCCESS'}})});
  assert.equal(await h.poll('audio','rh'),'succeeded');
  assert.deepEqual(h.terminal,[['success','audio']]);
}
{
  const test = new Function(`
    const uploads=[], node={id:'src',url:'/old'}, nodes=[node], canvas={id:'A'}, openingCanvas=false, canvasMediaEpoch=1;
    const canvasUploads=new Map(), mediaKindForUpload=()=> 'image', render=()=>{}, ensureCanvas=()=>true;
    const revokeCanvasPreviewUrl=()=>{}, URL={createObjectURL:f=>'blob:'+f.name,revokeObjectURL:()=>{}};
    const uploadFilesToCanvas=()=>{ const u=Promise.withResolvers(); uploads.push(u); return u.promise; };
    const swapCanvasBlobMediaUrl=(from,to)=>{ if(node.url===from) node.url=to; };
    ${block('export function captureCanvasOwner(', 'function queueCanvasWrite(')}
    ${block('const imageReplacements =', 'function setImageNodeFromOutput(')}
    return {uploads,node,replace:name=>fillImageNode('src',[{name}])};
  `)();
  const a=test.replace('first'), b=test.replace('last');
  test.uploads[1].resolve([{url:'/last'}]); await b;
  test.uploads[0].resolve([{url:'/first'}]); await a;
  assert.equal(test.node.url,'/last');
}
console.log('[U7.4b] 槽位幂等、部分成功即时入账、断线退避、截止时间、跨画布与同 ID 重开、连续换图通过');

{
  const h=makePayment();
  h.net(async () => ({ok:true,json:()=>new Promise(()=>{})}));
  assert.equal(await h.read('/slow-body'),null);
}
{
  // 模拟刷新：服务端已收单，但浏览器尚未来得及持久化 binding。
  const h = new Function(`
    let canvas={id:'A'}, canvasMediaEpoch=1, openingCanvas=false, apiFetch, resumed=0;
    const nodes=[{id:'g'}], canvasTaskLedger=new Map(), serverLedgerHydratedCanvasIds=new Set();
    const completedCanvasTaskIds=new Set(['consumed']), missing={'intent:g:1':123};
    const pendingHostForNode=n=>n, persistCanvasTaskLedger=()=>{}, uid=()=> 'p', nowMs=()=>100;
    const updateUnboundSlots=(_,fn)=>{fn?.(missing);return {...missing};};
    const resumeCanvasImageTasks=()=>{ resumed++; };
    const canOrphanOntoCurrent=(a,b)=>a===b, outputUrlValue=v=>v, defaultPoint=()=>({x:0,y:0});
    const addNode=n=>n, buildUploadedVideoNode=url=>({type:'video',url}), isVideoUrl=()=>false;
    const addGenerationLog=()=>{}, setStatus=()=>{}, langIsEn=()=>false;
    ${block('export function captureCanvasOwner(', 'function trackCanvasUpload(')}
    ${block('const taskBindingWrites =', 'function canvasTaskLedgerRaw(')}
    ${block('function orphanImagesOntoCanvas(', 'function normalizeTaskResultImages(')}
    return {hydrate:hydrateServerCanvasTaskLedger, net:fn=>{apiFetch=fn;}, ledger:canvasTaskLedger,
      missing, resumed:()=>resumed, change:()=>{canvas={id:'B'};canvasMediaEpoch++;},
      bind:registerCanvasTaskLedger, clear:unregisterCanvasTaskLedger, writes:taskBindingWrites,
      orphan:orphanImagesOntoCanvas};
  `)();
  const row = {node_id:'g',task_type:'canvas-video',status:'succeeded',hasUpstream:true,created_at:456};
  const response = {tasks:[{task_id:'consumed',info:{}}],submissions:[
    {...row,task_id:'live',status:'running',slotIndex:0}, {...row,task_id:'absent',slotIndex:1,idempotencyKey:'intent:g:1'},
    {...row,task_id:'old',idempotencyKey:'other'},
    ...['replica-agent','image-repair-agent'].map(type => ({...row,task_id:type,task_type:type,
      node_id:type,status:'running',slotIndex:0,idempotencyKey:'job:'+type+':0'}))]};
  h.net(async (url,opts)=>{
    assert.match(url,/canvas_id=A&since=123/);
    assert.equal(opts.method,undefined);
    return {ok:true,json:async()=>response};
  });
  await h.hydrate('A');
  assert.deepEqual([...h.ledger.keys()],['live','absent','replica-agent','image-repair-agent']);
  for(const type of ['replica-agent','image-repair-agent']){
    assert.equal(h.ledger.get(type).canvasTaskType,type);
    assert.equal(h.ledger.get(type).idempotencyKey,'job:'+type+':0');
  }
  assert.equal(h.ledger.get('absent').slotIndex,1);
  assert.deepEqual(h.missing,{});
  assert.equal(h.resumed(),1);
  assert.equal(h.orphan(['/opaque'],h.ledger.get('absent'))[0].type,'video');
  const delayed=Promise.withResolvers(),writes=[];
  h.net(async (_,opts)=>{writes.push(opts.method);if(opts.method==='POST')await delayed.promise;});
  h.bind('tx',{canvasId:'A'});h.clear('tx');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes,['POST']);
  delayed.resolve();await h.writes.get('tx');
  assert.deepEqual(writes,['POST','DELETE']);
  h.net(async()=>({ok:true,json:async()=>{h.change();return {tasks:[{task_id:'wrong',info:{}}]};}}));
  await h.hydrate('A');
  assert.equal(h.ledger.has('wrong'),false);
  assert.equal(h.resumed(),1);
}
console.log('[U7.4b] 收单后刷新只接管轮询、终态精确匹配、孤儿视频类型、慢绑定先写后删通过');
{
  const h = new Function(`
    let canvas={id:'A'}, canvasMediaEpoch=1, openingCanvas=false, writes=0, canvasSwitchTicket=0;
    let createCanvasInFlight=false, nodes=[{id:'rh'}];
    const pending=Promise.withResolvers(), apiFetch=url=>url==='/api/canvases'
      ? Promise.resolve({ok:true,json:async()=>({canvas:{id:'B'}})}) : pending.promise;
    const langIsEn=()=>false, setStatus=()=>{}, refreshNodes=()=>{}, pushUndo=()=>writes++, scheduleSave=()=>writes++;
    const fetchWorkflowTemplate=async()=>({title:'test'}), window={}, openCanvas=async()=>{canvasSwitchTicket++;};
    const instantiateWorkflowTemplate=()=>{writes++;return {nodes:[],connections:[]};};
    ${block('export function captureCanvasOwner(', 'function trackCanvasUpload(')}
    ${block('function rhSetSlotMediaUrl(', 'function rhAcceptForKind(')}
    ${block('async function createCanvasFromWorkflowTemplate(', 'async function saveCurrentCanvasAsWorkflowTemplate(')}
    return {run:createCanvasFromWorkflowTemplate, writes:()=>writes,
      upload:()=>rhUploadLocalFileToSlot(nodes[0],'audio','test'),
      finish:()=>{canvasMediaEpoch++;pending.resolve({ok:true,json:async()=>({files:[{url:'/audio'}]})});}};
  `)();
  await h.run('template'); // 新板未打开，原板不得换成模板
  assert.equal(h.writes(),0);
  const started=h.upload();h.finish();await started;
  assert.equal(h.writes(),0);
}
console.log('[U7.4b] 模板切板未成功与旧画布音频槽回执均无写入');
console.log('check-canvas-task-isolation: ok');
