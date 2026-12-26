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
  const noop = () => {}, selected = new Set(), UNDO_MAX = 20, notes = [];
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
console.log('\ncheck-undo-force-render: all passed');
