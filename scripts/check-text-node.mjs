/**
 * U6.3 文本卡片、快捷操作、文档连线与媒体提交边界
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const eng = fs.readFileSync(path.join(root, 'src/lib/infiniteCanvas/canvasEngine.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/components/InfiniteCanvas/infinite-canvas.css'), 'utf8');
const i18n = fs.readFileSync(path.join(root, 'public/canvas/i18n-canvas.js'), 'utf8');

const checks = [
  [eng.includes('function isTextConsoleNode'), 'text console helper'],
  [eng.includes('function syncTextNodeChrome'), 'sync text chrome'],
  [!eng.includes('runTextNodeChat') && !eng.includes('remountTextNodeDock') && !eng.includes('text-node-dock'), 'no inline text chat'],
  [eng.includes('function runLLMChat') && eng.includes("apiFetch('/api/canvas-llm'"), 'independent LLM chat remains'],
  [eng.includes('function enterTextNodeEdit'), 'double-click enter edit'],
  [eng.includes('function exitTextNodeEdit'), 'exit text edit'],
  [eng.includes("e.detail >= 2"), 'dblclick to edit'],
  [eng.includes("el.getAttribute?.('contenteditable') === 'false'"), 'editable=false lets mousedown bubble'],
  [eng.includes("addEventListener('dblclick'"), 'dblclick listener fallback'],
  [eng.includes('paintTextPreview(node, editor)') && eng.includes('aria-label="Markdown"'), 'Markdown preview'],
  [eng.includes('text/markdown;charset=utf-8') && eng.includes('downloadTextMarkdown(node)'), 'Markdown download'],
  [!eng.match(/const canInput = \[[^\]]*'prompt'/) && /const canOutput = \[[^\]]*'prompt'/.test(eng), 'text card is output-only'],
  [eng.includes('text-stage-only'), 'stage-only body class'],
  [eng.includes('text-node-editor'), 'text editor stage'],
  [eng.includes('contenteditable="${editing ? \'true\' : \'false\'}"') || eng.includes("contenteditable=\"${editing ? 'true' : 'false'}\""), 'edit only when editing'],
  [eng.includes("tr('canvas.textNode')"), 'Text title i18n'],
  [eng.includes('syncTextNodeChrome()'), 'hooked from gen dock sync'],
  [eng.includes("if(type === 'prompt') return {w:260, h:0}"), 'default size matches generator width'],
  [eng.includes("canvasFitFromAspect('4 / 5', CANVAS_MEDIA_MIN_EDGE)") && css.includes('var(--text-stage-ratio, 4 / 5)'), 'portrait text frame'],
  [/\.text-node-editor \{[^}]*font-size:14px; line-height:1\.6/.test(css), 'document body typography'],
  [/\.text-node-editor table \{[^}]*font-size:12\.5px/.test(css), 'compact Markdown table'],
  [css.includes('.prompt-node .node-head') && css.includes('display:none'), 'hide head like generator'],
  [css.includes('width:496px') && css.includes('.prompt-node'), 'prompt-node CSS matches 496 media edge'],
  [css.includes('.text-node-editor') && css.includes('.text-card-expand'), 'card edit and expand'],
  [css.includes('.text-format-bar'), 'format bar CSS'],
  [eng.includes('function openTextNodeExpand') && eng.includes('text-expand-modal'), 'expand editor panel'],
  [eng.includes('insertHorizontalRule'), 'divider insert'],
  [!eng.includes('saveTextNodeToAssetLibrary'), 'no rasterized prompt preset'],
  [i18n.includes('双击开始编辑') && i18n.includes('开启你的创作'), 'placeholders match reference'],
  [css.includes('.text-card-menu') && css.includes('.text-expand-panel'), 'Agent menu and expanded editor'],
  [i18n.includes('canvas.textNode'), 'i18n textNode key'],
  [eng.includes("type:'prompt'") && eng.includes("type === 'prompt'"), 'keep prompt type for compatibility'],
  [eng.includes('prompt-ref-index') && css.includes('.prompt-ref-index'), 'numbered textual reference'],
  [eng.includes('function appendGenDockPromptRefs'), 'upstream text chips next to +'],
  [eng.includes('prompt-ref-glyph'), 'text glyph icon in + strip'],
  [eng.includes('is-prompt-ref'), 'prompt-ref chip class'],
  [eng.includes('renderGenDockImageInputs(list, gen, imageInputs, promptInputs)') || eng.includes('renderGenDockImageInputs(wrap.querySelector(\'.gen-dock-refs\'), node, imageInputs, promptInputs)'), 'dock refs render passes promptInputs'],
  [css.includes('.input-item.is-prompt-ref') && css.includes('.prompt-ref-line'), 'prompt-ref glyph CSS'],
];

let failed = 0;
for (const [ok, label] of checks) {
  if (!ok) {
    console.error(`FAIL: ${label}`);
    failed += 1;
  }
}
if (failed) process.exit(1);

// U6.3 直接执行引擎函数，画布、浏览器事件、保存回执均用内存替身。
function section(start, end) {
  const a = eng.indexOf(start), b = eng.indexOf(end, a + 1);
  assert.ok(a >= 0 && b > a, start);
  return eng.slice(a, b);
}
// U6.3.1 同一份原稿在预览、进入编辑、退出及再次保存时不得混入渲染标签。
const card = new Function(`
  const nodes = [], editor = {dataset:{}, classList:{add(){},remove(){}}, focus(){}, blur(){}};
  let textNodeEditingId = '';
  const textFormatBarNodeId = 'page', modes = [];
  const syncTextNodeChrome = () => modes.push(textNodeEditingId === textFormatBarNodeId ? 'edit' : 'browse');
  const textNodeEditorEl = () => editor, isNodeDisabled = () => false, langIsEn = () => false;
  const window = {}, scheduleSave = () => {}, syncGeneratorInputs = () => {},
    refreshGeneratorInputViews = () => {}, scheduleLinkGeometryRefresh = () => {};
  ${section('function escapeHtml(str)', '\n')}
  ${section('function escapeAttr(str)', '\n')}
  ${section('function isMarkdownTableRow(', 'function splitTextOutputDocSections(')}
  ${section('function syncTextNodePlainFromEditor(', 'function applyTextNodeStageContent(')}
  ${section('function textNodeRichHtml(', 'function removeTextFormatBar(')}
  ${section('function nodeFloatTitleCustom(', 'function imageEditOriginBadgeHtml(')}
  ${section('function floatTitleKindMeta(', 'function imageMediaFloatTitleHtml(')}
  ${section('function ensureNodeFloatIndex(', 'function groupShellFloatTitleHtml(').replace('export ', '')}
  return {nodes, editor, modes, paintTextPreview, enterTextNodeEdit, exitTextNodeEdit,
    syncTextNodePlainFromEditor, nodeFloatTitleHtml, applyNodeFloatTitleCustom};
`)();
const manuscript = ['# 秋日', '## 分镜', '### 镜头', '| 场景 | 说明 |', '|---|:---:|',
  '| **书店** | `**保留**` |', '| <img src=x onerror=alert(1)> | & |',
  '---', '- 夕阳', '* 唱片', '1. 推镜', '2. 定格', '***', '', '', '`<script>`'].join('\r\n');
const page = {type:'prompt', id:'page', title:'seedance-group-character-reveal.md',
  floatTitle:'文本节点 1', floatTitleIndex:1, text:manuscript, html:''};
card.nodes.push(page);
const {editor} = card;
card.paintTextPreview(page, editor);
const preview = editor.innerHTML;
assert.match(preview, /<h1>秋日<\/h1><h2>分镜<\/h2><h3>镜头<\/h3>/);
assert.ok(preview.includes('<table><thead><tr><th>场景</th><th>说明</th></tr></thead><tbody>'));
assert.ok(preview.includes('<td><strong>书店</strong></td><td><code>**保留**</code></td>'));
assert.ok(preview.includes('<hr><ul><li>夕阳</li><li>唱片</li></ul><ol><li>推镜</li><li>定格</li></ol><hr>'));
assert.ok(preview.includes('&lt;img') && preview.includes('<code>&lt;script&gt;</code>'));
assert.doesNotMatch(preview, /<img|<script/i);
card.syncTextNodePlainFromEditor(page, editor);
card.enterTextNodeEdit(page);
assert.equal(editor.textContent, manuscript);
editor.innerText = manuscript.replace(/\r\n/g, '\n');
card.exitTextNodeEdit(page.id);
assert.deepEqual(card.modes, ['edit','browse']);
assert.equal(page.text, manuscript);
assert.equal(page.html, '');
assert.equal(editor.innerHTML, preview);
card.enterTextNodeEdit(page);
Object.assign(editor, {innerText:'第一行\n- 新稿', innerHTML:'第一行<div>- 新稿</div>', childElementCount:1});
card.exitTextNodeEdit(page.id);
assert.equal(page.text, '第一行\n- 新稿');
assert.match(editor.innerHTML, /<ul><li>新稿<\/li><\/ul>/);
card.paintTextPreview({text:'原稿', html:'<b>原稿</b>'}, editor);
assert.equal(editor.innerHTML, '<b>原稿</b>');
card.paintTextPreview({text:'**原稿**', html:'<b onclick="fail()">旧稿</b>'}, editor);
assert.ok(!editor.innerHTML.includes('onclick') && editor.innerHTML.includes('<strong>原稿</strong>'));
assert.ok(card.nodeFloatTitleHtml(page).includes('>seedance-group-character-reveal.md</span>'));
card.applyNodeFloatTitleCustom(page, '新稿 <1>');
assert.ok(card.nodeFloatTitleHtml(page).includes('>新稿 &lt;1&gt;</span>'));
card.applyNodeFloatTitleCustom(page, '');
assert.ok(card.nodeFloatTitleHtml(page).includes('>文本节点 1</span>'));

const toolbar = section('function remountTextFormatBar(', 'function syncTextNodeChrome(');
assert.match(toolbar, /editing \? textEditControls\(en\) :/);
assert.equal(toolbar.match(/class="text-format-bar-btn"/g).length, 3);
const editControls = new Function(section('function textEditControls(', 'function remountTextFormatBar(')
  + '\nreturn textEditControls(false);')();
assert.deepEqual([...editControls.matchAll(/data-cmd="([^"]+)"/g)].map(m => m[1]),
  ['background','formatBlock','formatBlock','formatBlock','formatBlock','bold','italic','insertHorizontalRule','expand']);
assert.deepEqual([...editControls.matchAll(/data-val="([^"]+)"/g)].map(m => m[1]), ['h1','h2','h3','p']);
assert.doesNotMatch(editControls, /data-subject|复制提示词|下载/);
assert.match(toolbar, /if\(editing\) e\.preventDefault\(\)/);
assert.match(toolbar, /openCanvasBgRailMenu[\s\S]*node\.stageBg = color[\s\S]*scheduleSave\(\)/);
assert.match(toolbar, /openTextNodeExpand\(node\)[\s\S]*runTextFormatCommand\(node, cmd, btn\.dataset\.val\)/);
assert.deepEqual([...toolbar.matchAll(/data-subject="([^"]*)"/g)].map(m => m[1]), ['', '角色', '场景', '道具']);
assert.match(toolbar, /复制提示词/);
assert.match(toolbar, /下载.*\.md/);
const panel = fs.readFileSync(path.join(root, 'src/features/canvas-agent/ui/AgentFloatingPanel.tsx'), 'utf8');
assert.match(panel, /waitForSavedTextNode\(canvasId, ids\[0\]\)[\s\S]*?epoch !== sessionEpochRef.current[\s\S]*?sendText\(quickPrompt/);

const api = new Function(`
  let seq = 0;
  const nodes=[], connections=[], events=[], canvas={id:'canvas'}, canvasMediaEpoch=1;
  const uid = type => type + (++seq), ensureCanvas=()=>true, defaultPoint=()=>({x:0,y:0});
  const serializableCanvasNode=n=>n, closeOutputLightbox=()=>{}, render=()=>{}, scheduleSave=()=>{};
  const CustomEvent=class {constructor(type, init){this.type=type; this.detail=init.detail;}};
  const window={dispatchEvent:e=>events.push(e)}, setStatus=()=>{}, langIsEn=()=>false;
  const isNodeEnabled=()=>true, loopContext=null, orderedSources=(_,s)=>s, generatorSources=n=>n.sources;
  const imageRefsOnly=r=>r.filter(x=>x.kind==='image'), videoRefsOnly=r=>r.filter(x=>x.kind==='video');
  const audioRefsOnly=r=>r.filter(x=>x.kind==='audio');
  const lastAcknowledgedSnapshot={nodes:[]};
  let savingCanvasNow=false, canvasSaveInFlight=false, saveTimer=null, saveCanvasAgain=false, localCanvasDirty=true, canvasSaveState='dirty';
  function saveCanvas(){
    savingCanvasNow=true;
    queueMicrotask(()=>{lastAcknowledgedSnapshot.nodes=structuredClone(nodes);savingCanvasNow=localCanvasDirty=false;});
  }
  ${section('function attachNodesToAgent(', 'function attachImageToAgent(')}
  ${section('function attachTextCardToAgent(', 'function runTextFormatCommand(')}
  ${section('export async function waitForSavedTextNode(', 'export function flushCanvasAgentSave(').replace('export ', '')}
  ${section('function composeGeneratorPrompt(', 'function isGenConsoleNode(')}
  ${section('function llmInputText(', 'function llmInputImages(')}
  ${section('function videoReverseInputText(', 'function videoReverseInputVideos(')}
  ${section('function rhMediaSources(', 'function rhFieldIndexes(')}
  ${section('function cloneNode(', 'const NODE_DUPLICATE_BELOW_GAP')}
  ${section('function rerunFromOutputMeta(', 'function updateOutputCompareSlider(')}
  ${section('function mediaKindForUpload(', 'function isSupportedUploadFile(')}
  ${section('function pinNodePlainText(', 'function pinNodeDownloadUrl(')}
  return { nodes, connections, events, attachTextCardToAgent, waitForSavedTextNode, conflict:()=>canvasSaveState='conflict',
    composeGeneratorPrompt, llmInputText, videoReverseInputText, videoReverseConnectedPromptNodes, rhMediaSources,
    cloneNode, rerunFromOutputMeta, mediaKindForUpload, pinNodePlainText };
`)();
const doc = { id:'p', type:'prompt', text:'# 剧本', html:'', workspaceDocKey:'artifact:draft',
  workspaceDocPath:'draft.md', workspaceDocVersion:2, projectedFromWorkspace:true };
api.nodes.push(doc);
api.connections.push({from:'p',to:'down'});
assert.equal(api.pinNodePlainText(doc), doc.text);
assert.equal(await api.waitForSavedTextNode('canvas','p'), true);
api.conflict();
assert.equal(await api.waitForSavedTextNode('canvas','p'), false);
for (const subject of ['', '角色','场景','道具']) {
  api.attachTextCardToAgent(doc.id, subject);
  const {type, detail} = api.events.pop();
  assert.equal(type, 'canvas-agent:attach-nodes');
  assert.deepEqual(detail.nodeIds, ['p']);
  if (!subject) assert.deepEqual(detail, {nodeIds:['p']});
  else assert.ok(detail.autoSend && detail.prompt.includes('{{p}}') && detail.prompt.includes(subject));
}
const copy = api.cloneNode(doc,0,0);
assert.equal(copy.text, doc.text);
for (const field of ['workspaceDocKey','workspaceDocPath','workspaceDocVersion','projectedFromWorkspace']) {
  assert.ok(field in doc && !(field in copy));
}
const sources = ['prompt','promptGroup','groupPrompt'].map(type=>({ type, prompt:'整篇文档', refs:[] }));
const media = ['image','video','audio'].map(kind=>({kind,url:kind}));
sources.push({type:'image', refs:media}, ...['videoReverse','llm','loop','textOutput'].map(type=>({type,prompt:type})));
const downstream = {id:'down',type:'videoReverse',sources,prompt:'自己的提示词'};
assert.equal(api.llmInputText(downstream), doc.text);
assert.equal(api.videoReverseInputText(downstream), doc.text);
assert.equal(api.videoReverseConnectedPromptNodes(downstream)[0], doc);
const retained = ['videoReverse','llm','loop','textOutput'].join('\n\n');
assert.equal(api.composeGeneratorPrompt(downstream,sources), retained+'\n\n自己的提示词');
const rh = api.rhMediaSources(downstream);
assert.equal(rh.prompt, retained);
assert.deepEqual(rh.refs, media);
for (const ref of media) assert.deepEqual(rh[ref.kind], [ref]);
for (const nodeType of ['generator','video','msgen']) {
  api.nodes.length = api.connections.length = 0;
  const refs = Array.from({length:9}, (_,i)=>({url:i+'.png'}));
  api.rerunFromOutputMeta({run:{nodeType, prompt:'@Image9 海边', refs}});
  assert.equal(api.nodes[0].prompt, '@Image9 海边');
  assert.equal(api.nodes.some(n=>n.type==='prompt'), false);
  assert.deepEqual(api.connections.map(c=>api.nodes.find(n=>n.id===c.from).url),refs.map(r=>r.url));
}
for (const name of ['稿件.md','稿件.TXT']) assert.equal(api.mediaKindForUpload({name,type:'image/png'}),'document');
assert.equal(api.mediaKindForUpload({name:'photo.png'}),'image');
console.log('ok: text node checks passed');
