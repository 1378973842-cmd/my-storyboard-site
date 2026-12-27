/**
 * Ctrl+Z / redo：回滚后必须 force render，避免 DOM 未刷新却已 scheduleSave
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const eng = fs.readFileSync(path.join(root, 'src/lib/infiniteCanvas/canvasEngine.js'), 'utf8');

const start = eng.indexOf('function applyCanvasHistoryState(');
const end = eng.indexOf('function performUndo(', start);
const body = eng.slice(start, end);

const saveStart = eng.indexOf('async function saveCanvas(');
const saveHead = eng.slice(saveStart, saveStart + 2200);

const checks = [
  [Boolean(body), 'applyCanvasHistoryState found'],
  [body.includes('render({ force: true })') || body.includes('render({force: true})'), 'undo/redo force render'],
  [body.includes('sanitizeConnections()'), 'undo sanitizes connections'],
  [body.includes('scheduleSave()'), 'undo schedules save'],
  [body.includes('syncGeneratorInputs()'), 'undo syncs generator inputs'],
  [/sanitizeConnections\(\);\s*const savedConnections = connections;/.test(saveHead), 'save uses post-sanitize connections'],
  [eng.includes('undoStack = [];') && eng.includes('redoStack = [];'), 'open canvas clears undo stacks'],
];

let failed = 0;
for(const [ok, label] of checks){
  if(!ok){
    console.error('FAIL:', label);
    failed++;
  } else console.log('OK:', label);
}
if(failed){
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
// 执行真实的快照、服务端确认、撤销/重做和克隆逻辑；替代浏览器绘制和磁盘写入。
function section(from, to) {
  const a = eng.indexOf(from), b = eng.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, from);
  return eng.slice(a, b);
}
const history = new Function(`
  const noop = () => {}, restoreVideoRuntime = noop, selected = new Set(), UNDO_MAX = 20, notes = [];
  const canvas = {id:'c'}, canvasSaveState = 'clean', openingCanvas = false;
  let nodes = [{id:'n', type:'generator', prompt:'v1'}], connections = [], undoStack = [], redoStack = [];
  let serverStructureRevision = 0, observedVersion = 0, previousMergeBase, lastAcknowledgedSnapshot, lastKnownSavedNodeCount;
  const canvasRoot = { querySelector: noop, appendChild: el => notes.push(el.textContent) };
  const setTimeout = noop, document = { createElement: () => ({setAttribute:noop}) };
  const langIsEn = () => false, settleMutationWaiters = noop, serializableCanvasNodes = () => nodes;
  const dismissCurrentEmptyGuide = noop, sanitizeConnections = noop, syncCanvasEmptyGuide = noop,
    syncGeneratorInputs = noop, render = noop, scheduleSave = noop;
  ${section('function acknowledgeServerSnapshot(', 'let models = {gpt:')}
  ${section('function cloneCanvasHistoryPayload(', 'function cloneNode(n, dx, dy)')}
  return { pushUndo, performUndo, performRedo, notes, read: () => nodes,
    set: text => { nodes[0].prompt = text; },
    observe: version => { observedVersion = version; },
    acknowledge: (version, mode) => acknowledgeServerSnapshot({ id:'c', updated_at:version, nodes, connections }, mode)
  };
`)();
history.acknowledge(1);
history.pushUndo();
history.set('v2');
history.acknowledge(2); // 本地保存回执
history.performUndo();
assert.equal(history.read()[0].prompt, 'v1');
history.performRedo();
assert.equal(history.read()[0].prompt, 'v2');
history.observe(3); // 水位先到
history.performUndo();
assert.equal(history.read()[0].prompt, 'v2');
history.set('from-agent');
history.read().push({id:'agent-created'});
history.acknowledge(3, 'merge');
history.performUndo();
assert.deepEqual(history.read().map(n => n.id), ['n','agent-created']);
assert.equal(history.read()[0].prompt, 'from-agent');
assert.equal(history.notes.length, 2);
history.pushUndo();
history.set('local');
history.performUndo();
assert.equal(history.read()[0].prompt, 'from-agent');
history.set('remote-edit');
history.acknowledge(4, 'merge');
history.performRedo();
assert.equal(history.read()[0].prompt, 'remote-edit');
assert.equal(history.notes.length, 3);

const clone = new Function('nodes','connections', `
  let seq = 0;
  const serializableCanvasNode = n => n, uid = () => 'copy' + ++seq, pushUndo = () => {};
  ${section('function cloneNode(n, dx, dy)', '/** 图片 / 生图 / 生视频：右键')}
  ${section('function isGroupNodeType(type)', 'function collectDuplicateRoots(')}
  ${section('function remapClonedReferences(', '/** Ctrl/Cmd+D')}
  const result = duplicateNodeSet([...nodes]);
  return { ...result, connections };
`);
const source = [
  {id:'batch',type:'imageBatch',items:['img:1'],handoffLinks:[{edgeId:'link',to:'v',sources:['img:1']}]},
  {id:'img:1',type:'image'},
  {id:'v',type:'video',prompt:'{{img:1}} + {{ img:1 }} + {{outside}}',inputs:['batch:img:1','img:1:preview']},
];
const { copies, connections } = clone(source,[{id:'link',from:'batch',to:'v'}]);
assert.equal(copies[2].prompt, '{{copy2}} + {{copy2}} + {{outside}}');
assert.deepEqual(copies[2].inputs, ['copy1:copy2','copy2:preview']);
assert.deepEqual(copies[0].items, ['copy2']);
assert.deepEqual(copies[0].handoffLinks, [{edgeId:connections[1].id,to:'copy3',sources:['copy2']}]);
assert.equal(source[2].prompt, '{{img:1}} + {{ img:1 }} + {{outside}}');
assert.match(section('function pasteNodes()', 'function clearWindowPointerHandlers()'), /duplicateNodeSet\(/);
assert.match(section('function instantiateWorkflowTemplate(', 'async function fetchWorkflowTemplate('), /remapClonedReferences\(/);
console.log('OK: remote/Agent undo and redo boundaries, cloned prompt and ordered references');
// 真实运行生成、快照、撤销、重做和锁判定。仅替换 DOM、素材预检与外部提交/回执。
const functions = (...names) => names.map(name => {
  const match = eng.match(new RegExp('^(?:async )?function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(match, name);
  return match[0];
}).join('\n');
const videoHistory = new Function('separateOutput', `
  const noop = () => {}, none = () => [], selected = new Set(), UNDO_MAX = 20;
  const canvas = {id:'A'}, canvasSaveState = 'clean', openingCanvas = false;
  const serverStructureRevision = 1, observedVersion = 1, lastAcknowledgedSnapshot = {updated_at:1};
  let nodes = [{id:'v',type:'video',prompt:'go',count:2},{id:'txt',type:'prompt',x:0}];
  if(separateOutput) nodes.push({id:'out',type:'output'});
  const host = () => separateOutput ? nodes[2] : nodes[0];
  let connections = [], undoStack = [], redoStack = [];
  const dismissCurrentEmptyGuide = noop, sanitizeConnections = noop, syncCanvasEmptyGuide = noop,
    syncGeneratorInputs = noop, render = noop, scheduleSave = noop, saveCanvas = noop;
  const canvasTaskLedger = new Map(), loopContext = null, captureCanvasOwner = () => ({canvasId:canvas.id}),
    ownsCanvas = owner => canvas.id === owner.canvasId, pullFocusedEditableIntoModel = noop,
    syncGeneratorDockFieldsIntoNode = noop, generatorSources = none, orderedSources = none, modelProfile = () => ({}),
    composeGeneratorPrompt = n => n.prompt, imageRefsOnly = none, videoRefsOnly = none, audioRefsOnly = none,
    videoIssue = noop, runSnapshot = n => ({node:{id:n.id}}), resolveVideoProviderId = noop, nowMs = Date.now,
    isGenConsoleNode = n => n.type === 'video', pendingHostForNode = host, genStageAspectLabelFromNode = noop,
    noteCanvasAgentOutputHost = noop, registerPendingLedger = noop, refreshRunNodes = noop, refreshNodes = noop,
    reserveGeneratorPendingSlots = (n, ids) => n._stageSlots = ids.map(id => ({id,kind:'pending'})),
    revealGeneratorResultsWhileRunning = noop, createCanvasVideoTask = noop, softAlert = noop, tr = noop,
    pollCanvasVideoTask = async () => 'deferred';
  let seq=0;
  const uid = () => 'p' + ++seq, calls=[];
  function submitPaidSlots(node, owner, opts, ids) {
    return new Promise((resolve, reject) => calls.push(ok => {
      if(!ok) return reject(new Error('rejected'));
      resolve(ids.map(id => {
        const task_id = 't' + id;
        canvasTaskLedger.set(task_id, {canvasId:'A',genNodeId:'v',hostNodeId:host().id,pendingId:id,canvasTaskType:'canvas-video'});
        return {task_id};
      }));
    }));
  }
  ${functions('serializableCanvasNode','serializableCanvasNodes','isNodeDisabled','agentPendingCount','makePending',
    'pushNodePending','syncAgentRunStatusAfterTask','syncAppendableNodeRunState','clearNodePending','dropUnboundGenPending')}
  ${section('const submittingVideoSlots =', 'async function callCanvasLLM(')}
  ${section('function cloneCanvasHistoryPayload(', 'function cloneNode(n, dx, dy)')}
  return { start:()=>runVideoNode('v'), calls, read:()=>nodes[0], host, performUndo, performRedo,
    move:()=>{ pushUndo(); nodes[1].x+=8; }, active:id=>activeVideoSlots(id,'v').size,
    reconcile:()=>{canvasTaskLedger.clear(); restoreVideoRuntime();} };
`);
for (const separateOutput of [false, true]) {
  const run = videoHistory(separateOutput);
  const first = run.start();
  run.move();
  run.performUndo(); // 提交中还没有 taskId
  assert.equal(run.active('A'), 2);
  assert.equal(run.active('B'), 0);
  assert.equal(run.read().running, true);
  assert.equal(run.host()._pending.length, 2);
  await run.start();
  assert.equal(run.calls.length, 1);
  run.calls[0](true);
  await first;
  assert.deepEqual(run.host()._pending.map(p=>p.canvasTaskId), ['tp1','tp2']);
  run.performRedo();
  run.performUndo();
  assert.deepEqual(run.host()._pending.map(p=>p.canvasTaskId), ['tp1','tp2']);
  assert.equal(run.read().runStatus, 'running');
  assert.equal(run.read()._stageSlots.length, 2);
  run.host()._pending = [];
  run.read().running = false;
  await run.start(); // 即使界面占位也丢失，原任务仍在轮询
  assert.equal(run.calls.length, 1);
  run.reconcile();
  assert.equal(run.read().running, false);
  const second = run.start();
  assert.equal(run.calls.length, 2);
  run.calls[1](false);
  await second;
  assert.equal(run.active('A'), 0);
  assert.equal(run.host()._pending.length, 0);
}
console.log('OK: video pending survives undo and redo before and after task binding, with or without Output');

// 真实键盘路径，选中视频后将其移出框；历史错组、重复归属均不可级联误删。
const groups = new Function(`
  const canvas={}, noop=()=>{}, nodesEl={querySelector:()=>null}, document={}, outputLightbox=null;
  const frame={id:'G',type:'group',items:['v','txt'],x:0,y:0,w:700,h:320};
  const video={id:'v',type:'video',x:380,y:60,w:280,h:180};
  let nodes=[frame,video,{id:'txt',type:'prompt',x:40,y:60,w:180,h:180},{id:'out',type:'output',x:1350,y:60,w:200,h:160}];
  let connections=[{from:'v',to:'out'}], lastArrowNudgeUndoAt=0,lastArrowNudgeSelKey='';
  const selected=new Set(['v']), isEditableTarget=()=>false, ARROW_NUDGE_UNDO_WINDOW_MS=400;
  const render=noop, scheduleSave=noop, destroyLTXEditor=noop, syncGeneratorInputs=noop, commitStructureDomPatch=noop,
    markIntentionalStructureDelete=noop, syncNodeGroupMemberClass=noop, reflowGroupsForMovedChildren=noop,
    refreshNodes=noop, relayoutGroupsWithMeasuredChrome=noop, requestAnimationFrame=noop, syncLinkDomToConnections=noop,
    prunePromptGroupItems=()=>false, scheduleLinkGeometryRefresh=noop, scheduleMinimapRender=noop, pushUndo=noop,
    handoffExistingInputsToGroup=()=>false, isChildDropTargetForGroup=()=>false;
  ${section('const GROUP_MEMBERSHIP_PAIRS =', 'function isCenterInGroupRect(')}
  ${functions('getSelectedLayoutNodes','expandWithGroupMembers','isGroupNodeType','nodeRect','findGroupForChild',
    'findContainingGroupForChild','isCenterInGroupRect','updateGroupMembership','markManualFrameExit',
    'detachGroupMember','purgeNodeFromGroups','syncGroupConsumers','consumerNeighborIdsAfterDelete','deleteSelectedNodes')}
  function press(e) {
    ${section("    if(!e.ctrlKey && !e.metaKey && !e.altKey && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight']", '    // Ctrl/Cmd+B')}
  }
  return {frame,video,selectGroup(){selected.clear();selected.add('G');},
    move:()=>press({key:'ArrowRight',shiftKey:true,preventDefault:noop}),
    addOther:()=>nodes.push({...frame,id:'G2',items:['v']}),
    remove(){deleteSelectedNodes();return {ids:nodes.map(n=>n.id),connections};}};
`);
for(const mode of ['arrow','legacy','ambiguous','whole']){
  const board = groups();
  if(mode==='arrow'){
    for(let i=0;i<16;i++) board.move();
    assert.equal(board.video.x, 764);
    assert.deepEqual(board.frame.items,['txt']);
  }
  if(mode==='legacy') board.video.x=764;
  if(mode==='ambiguous') board.addOther();
  board.selectGroup();
  if(mode==='whole'){
    board.move();
    assert.equal(board.frame.x,24);
    assert.equal(board.video.x,404);
    assert.deepEqual(board.remove(),{ids:['out'],connections:[]});
  } else {
    const result = board.remove();
    assert.ok(result.ids.includes('v') && !result.ids.includes('txt'));
    assert.deepEqual(result.connections,[{from:'v',to:'out'}]);
  }
}
console.log('OK: arrow detach, stale and ambiguous membership deletion guard, intact whole-frame movement');

console.log('\ncheck-undo-force-render: all passed');
