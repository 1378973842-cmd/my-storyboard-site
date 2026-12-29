import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const enginePath = path.join(root, 'src/lib/infiniteCanvas/canvasEngine.js');
const source = fs.readFileSync(enginePath, 'utf8');

const signature = 'export function canvasAgentConnectRejectReason(';
const start = source.indexOf(signature);
assert.ok(start >= 0, 'canvasAgentConnectRejectReason missing');
const open = source.indexOf('{', start);
const close = source.indexOf('\n}', open);
assert.ok(close > open, 'canvasAgentConnectRejectReason unclosed');
const extracted = source.slice(start, close + 2);
assert.equal(extracted.includes('wouldCreateGeneratorCycle'), false);
assert.equal(extracted.includes('成环'), false);
assert.ok(extracted.indexOf('端点 id 为空或自连') < extracted.indexOf('端点不存在'));
assert.ok(extracted.indexOf('端点不存在') < extracted.indexOf('框组无端口'));
assert.ok(extracted.indexOf('框组无端口') < extracted.indexOf('这个类型组合不被允许'));

const reason = new Function(
  'nodes',
  `${extracted.replace(/^export /, '')}\nreturn canvasAgentConnectRejectReason;`,
);

const nodes = [
  { id: 'grp-1', type: 'group' },
  { id: 'gen-1', type: 'generator' },
  { id: 'prompt-1', type: 'prompt' },
];
const reject = reason(nodes);

assert.equal(reject('', 'gen-1'), '端点 id 为空或自连： -> gen-1');
assert.equal(reject('grp-1', 'grp-1'), '端点 id 为空或自连：grp-1 -> grp-1');
assert.equal(reject('ghost-id', 'grp-1'), '端点不存在：ghost-id 不在画布上');
assert.equal(extracted.includes('框组无端口'), true);
assert.equal(reject('ghost-id', 'grp-1').includes('框组无端口'), false);
assert.equal(reject('gen-1', 'grp-1'), '框组无端口，不能作为连线端点：grp-1');
assert.equal(
  reject('gen-1', 'prompt-1'),
  'generator → prompt 这个类型组合不被允许。端点：gen-1 (generator) → prompt-1 (prompt)',
);

const orderNote = '这里的检查顺序必须和 canConnect 的前三行 return 一致';
assert.equal(source.split(orderNote).length - 1, 2);

const canConnectCalls = source.match(/canConnect\(/g) || [];
const canConnectDefs = source.match(/function canConnect\(/g) || [];
assert.equal(canConnectDefs.length, 1);
// 28 → 30：图层拆分新增 2 处（原图 → 图层节点、图层节点 → 合并图）都带 canConnect 守卫
// 30 → 32：图层扩展再增 2 处（图层节点 → 单层拆出图片、图层节点 → 识别文字文本节点）
// 32 → 36：批量拆图、单图各 1 处；图生视频 2 处（锚点 → 首帧 → 视频）。
// 36 → 38：NB3 生成器 → 多结果图片、生成器 → 拆分图层组各 1 处。
// U6.3 移除了文本内嵌聊天上传建立图片入边的一处调用，手动文本出边仍须通过清理。
// P1.2b：候选素材过滤和提交前复核各一处，不能抵消原有 37 处守卫。
const editor = source.slice(source.indexOf('function openTimelineEditor('), source.indexOf('function renderTimelineBody('));
const timelineGuards = [...editor.matchAll(/!canConnect\(([^)]+)\)/g)].map(match => match[1]);
assert.deepEqual(timelineGuards, ['node.id, id', 'sourceId, id']);
assert.equal(canConnectCalls.length - canConnectDefs.length - timelineGuards.length, 37);
assert.ok(!source.includes('function attachFilesToTextNode('));
const edgeRules = source.slice(source.indexOf('function canConnect(fromId, toId){'), source.indexOf('function endDrag('));
const keepLinks = new Function('nodes', 'connections', 'CANVAS_GENERATOR_TYPES', 'isMxShellFamilyAgent',
  edgeRules + '\nsanitizeConnections(); return connections;');
const targets = ['generator', 'video', 'llm', 'videoReverse'];
const edges = targets.map(to => ({ from: 'prompt-1', to }));
assert.deepEqual(keepLinks([...nodes, ...targets.map(type => ({id:type, type}))],
  [...edges, {from:'ghost', to:'video'}], ['generator','video'], () => false), edges);
// U6.3.1 只收起手动输入端口。识别文字、历史入边与手动出边都要能通过 sanitizeConnections。
const inputs = [{id:'layers',type:'layerGroup'}, {id:'photo',type:'image'}];
const history = inputs.map(n => ({from:n.id, to:'prompt-1'}));
assert.deepEqual(keepLinks([...nodes, ...inputs], history, ['generator','video'], () => false), history);
const drawPorts = new Function('node', 'el', 'tr',
  source.slice(source.indexOf('const canInput = ['), source.indexOf('// 生成类节点（生图/生视频 Gen Console')));
const ports = [];
drawPorts(nodes.find(n => n.type === 'prompt'), {insertAdjacentHTML:(_, html) => ports.push(html)}, key => key);
assert.equal(ports.length, 1);
assert.match(ports[0], /class="port out"/);
const nearest = new Function('document', 'nodesEl', 'ensureLiveCanvasDom',
  source.slice(source.indexOf('function nearestPort('), source.indexOf('function wouldCreateGeneratorCycle(')) +
  '\nreturn nearestPort;');
const prompt = {classList:{contains:name=>name==='prompt-node'}, querySelector:sel=>sel==='.port.out' ? 'out' : null};
const hit = {closest:sel=>sel==='.node' ? prompt : null};
const pick = nearest({elementFromPoint:()=>hit}, {querySelectorAll:()=>assert.fail('不应吸附邻近输入端口')}, ()=>{});
assert.equal(pick(0, 0, 'in'), null);
assert.equal(pick(0, 0, 'out'), 'out');
// 同时检查新增守卫所在的函数和端点，避免其他调用恰好抵消缺失的守卫。
for (const [name, endpoints] of [
  ['createTextNodeFromLayerText', ['group.id, created.id']],
  ['spawnImagesFromUrls', ['anchorNode.id, imageNode.id']],
  ['spawnImageFromImageUrl', ['anchorNode.id, imageNode.id']],
  ['spawnVideoFromImageUrl', ['anchorNode.id, imageNode.id', 'imageNode.id, videoNode.id']],
  ['spawnNb3MultiResultNodes', ['gen.id, next.id']],
  ['spawnNb3LayerGroupFromImages', ['gen.id, group.id']],
]) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, `missing ${name}`);
  const guards = [...source.slice(start, end).matchAll(/if\s*\(\s*canConnect\(([^)]+)\)/g)];
  assert.deepEqual(guards.map((match) => match[1]), endpoints, name);
}
assert.equal((source.match(/canvasAgentConnectRejectReason\(/g) || []).length, 2);
assert.equal(source.includes('Invalid canvas connection'), false);
assert.equal(
  source.split('connections.filter(c => c.to !== node.id || canConnect(c.from, node.id))').length - 1,
  2,
);
assert.equal(
  source.includes('connections = (connections || []).filter(c => canConnect(c.from, c.to));'),
  true,
);
assert.match(source, /function canConnect\(fromId, toId\)\{/);

for (const rel of [
  'canvas_source/static/js/canvas.js',
  'scripts/check-image-edit-spawn.mjs',
]) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8');
  assert.equal(text.includes('canvasAgentConnectRejectReason'), false, rel);
}

console.log('canvas-connect-reason self-check: ok');
