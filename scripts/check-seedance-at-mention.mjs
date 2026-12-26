// Run the actual editor functions in a temporary, offline Chromium document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const engine = read('src/lib/infiniteCanvas/canvasEngine.js');
const css = read('src/components/InfiniteCanvas/infinite-canvas.css');
const i18n = read('public/canvas/i18n-canvas.js');
for (const name of ['.spark-at-picker', '.video-mention-icon', '.is-invalid-reference']) assert(css.includes(name));
for (const key of ['canvas.videoAtPickerTitle', 'canvas.videoPromptAtHint']) assert(i18n.includes(key));

function section(start, end) {
  const i = engine.indexOf(start), j = engine.indexOf(end, i + 1);
  assert(i >= 0 && j > i, start);
  return engine.slice(i, j);
}

assert(engine.slice(engine.indexOf('export function disposeInfiniteCanvasEngine(')).includes('removeImageGenDock();'));
function exerciseEditor() {
  let checks = 0;
  function check(value, label) {
    if (!value) throw Error(label);
    checks++;
  }
  const wrap = document.createElement('div');
  const el = document.createElement('div');
  el.className = 'gen-dock-prompt';
  el.contentEditable = 'true';
  el.dataset.promptCapsules = '1';
  wrap.className = 'video-dock';
  const counter = document.createElement('span');
  counter.className = 'prompt-counter';
  wrap.append(el, counter);
  document.body.append(wrap);
  const node = { type: 'video', id: 'host', model: 'seedance-2.5-global', prompt: '' };
  const photo = { type: 'image', id: 'p', url: 'p.png' };
  const movie = { type: 'video', id: 'v', previews: ['v.mp4'] };
  const audio = { type: 'image', id: 'a', url: 'music.wav', mediaKind: 'image' };
  const child = { type: 'image', id: 'child', url: 'child.png' };
  const batch = { type: 'imageBatch', id: 'batch', items: ['child'] };
  nodes.push(node, photo, movie, audio, child, batch);
  const connect = n => connections.push({ from: n.id, to: node.id });
  [photo, movie, audio, batch].forEach(connect);
  const submit = () => videoSubmission(node, orderedSources({...node}, generatorSources(node)), modelProfile(node.model).mentionSyntax);
  const key = key => el.dispatchEvent(new KeyboardEvent('keydown', {key, cancelable:true}));
  const paint = () => refreshVideoCapsules(el, node);
  bindVideoDockControls(wrap, node);
  check(VIDEO_MODELS.filter(c => supportsVideoMentions(c.id)).length === 6, 'model count');
  check(!hasSeedanceControls('happywan-prime') && hasSeedanceControls('seedance-2.0'), 'separate controls');
  const ids = ['p','v','a','child'];
  for (const mode of ['click','Enter','Tab']) {
    node.model = mode === 'Tab' ? 'happywan-prime' : 'seedance-2.0';
    for (const [i, id] of ids.entries()) {
      el.focus();
      el.textContent = '前@后';
      placePromptCaret(el, 2);
      el.dispatchEvent(new InputEvent('input'));
      check(counter.textContent === '3 字', 'typing counter');
      const buttons = wrap.querySelectorAll('[data-spark-at-index]');
      check(buttons.length === 4 && buttons[2].textContent.includes('参考音频1'), 'picker labels');
      check(!buttons[1].querySelector('img') && !buttons[2].querySelector('img'), 'media in picker');
      if (mode === 'click') buttons[i].click();
      else {
        for (let k = 0; k < i; k++) key('ArrowDown');
        key(mode);
      }
      const expected = '前{{' + id + '}} 后';
      check(counter.textContent === Array.from(expected).length + ' 字', 'serialized mention counter');
      const chip = el.querySelector('[data-mention-id]');
      check(node.prompt === expected && promptEditorValue(el) === expected, mode + ' ' + id);
      check(chip?.contentEditable === 'false' && chip.dataset.mentionId === id, 'noneditable ' + id);
      check(!!chip.querySelector('img') === (i === 0 || i === 3), 'image only thumbnail');
      check(promptEditorCaret(el) === expected.length - 1, 'caret');
      const agent = el.cloneNode(false);
      paintVideoPrompt(agent, expected, node);
      check(agent.innerHTML === el.innerHTML, 'Agent parity');
    }
  }
  el.blur();
  const count = saves;
  const legacy = '@Image 1 @Video1 @Audio 1 @Image2 @Image1';
  node.prompt = legacy;
  paint();
  el.focus();
  el.blur();
  check(promptEditorValue(el) === '{{p}} {{v}} {{a}} {{child}} {{p}}', 'legacy binding');
  check(submit().prompt === '图1 视频1 音频1 图2 图1', 'wan');
  node.inputs = ['batch:child','a','p','v:preview'];
  node.model = 'seedance-2.6-global';
  paint();
  check(submit().prompt === '@Image2 @Video1 @Audio1 @Image1 @Image2', 'reordered');
  check(submit().refs.length === 4 && node.prompt === legacy && saves === count, 'no write on paint or run');
  const ordered = orderedSources({...node}, generatorSources(node));
  const documents = ['prompt', 'promptGroup', 'groupPrompt'].map(type => ({ id:type, type, prompt:'文档 {{missing}}', refs:[] }));
  const withDocs = videoSubmission(node, [...documents, ...ordered], modelProfile(node.model).mentionSyntax);
  check(withDocs.prompt === submit().prompt && withDocs.signature === submit().signature, 'document links preserve video reference order');
  el.focus();
  el.append('!');
  el.dispatchEvent(new InputEvent('input'));
  check(node.prompt === '{{p}} {{v}} {{a}} {{child}} {{p}}!', 'lazy migration');
  node.prompt = '{{child}}';
  paint();
  check(el.textContent.endsWith('!'), 'remote refresh respects focus');
  el.blur();
  el.dispatchEvent(new FocusEvent('blur')); // --dump-dom may lack OS window focus.
  check(promptEditorValue(el) === node.prompt, 'refresh after blur');
  function invalid(label) {
    paint();
    check(el.querySelector('.is-invalid-reference'), label + ' UI');
    let error;
    try { submit(); } catch(e) { error = e.message; }
    check(/引用失效|无法无歧义绑定/.test(error), label + ' blocked');
  }
  node.prompt = '{{p}}';
  photo.disabled = true;
  invalid('disabled');
  photo.disabled = false;
  missingAssetUrls.add(photo.url);
  invalid('missing URL');
  missingAssetUrls.clear();
  connections.shift();
  invalid('disconnected');
  connect(photo);
  nodes.splice(nodes.indexOf(photo), 1);
  invalid('deleted');
  nodes.push(photo);
  node.prompt = '{{v}}';
  movie.previews = [];
  invalid('no output');
  node.prompt = '@Audio 9';
  invalid('legacy out of range');
  const stack = { type:'stack', id:'frames', images:['f1.png','f2.png'] };
  nodes.push(stack);
  connect(stack);
  node.prompt = '{{frames}}';
  invalid('ambiguous stack');
  paintVideoPrompt(el, '图{{p}}', {id:'image-generator', type:'generator'});
  check(promptEditorValue(el) === '图{{p}}' && el.querySelector('[data-mention-id="p"] img'), 'image prompt');
  const preset = { id:'preset', type:'video', model:'happywan-prime', prompt:'海边🌊', count:2 };
  nodes.push(preset);
  remountImageGenDock(preset);
  const find = selector => imageGenDockEl.querySelector(selector);
  const click = selector => find(selector).click();
  check(find('.prompt-counter').textContent === '3 字', 'mount counter');
  const prompt = find('.gen-dock-prompt');
  prompt.focus();
  placePromptCaret(prompt, preset.prompt.length);
  prompt.onpaste({ preventDefault(){}, clipboardData:{ getData:() => '落日' } });
  check(preset.prompt === '海边🌊落日' && find('.prompt-counter').textContent === '5 字', 'paste counter');
  check(find('.video-spec-panel').hidden && find('.gen-dock-advanced .video-provider'), 'compact spec and provider');
  click('.video-spec');
  check(!find('.video-spec-panel').hidden && !find('[data-video-aspect="DCI"]'), 'model default ratios');
  click('[data-video-resolution="4k"]');
  check(preset.resolution === '4k' && !find('.video-spec-panel').hidden && find('[data-video-field="dynamicRange"]'), '4K HDR');
  click('[data-video-aspect="DCI"]');
  click('[data-count-delta="1"]');
  check(preset.aspectRatio === 'DCI' && preset.count === 3 && /DCI.*4k.*3×/i.test(find('.video-spec').textContent), 'spec summary');
  click('.gen-dock-gear');
  check(find('.video-spec-panel').hidden && !find('.gen-dock-advanced').hidden, 'mutually exclusive');
  click('[data-video-toggle="generateAudio"]');
  check(preset.generateAudio === false && find('.prompt-counter').textContent === '5 字', 'toggle and remount');
  const changeModel = model => {
    const select = find('.video-model');
    select.value = model;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  };
  changeModel('hailuo-h3');
  check(!find('[data-video-toggle="generateAudio"]') && !find('[data-video-resolution="4k"]')
    && preset.resolution === '768P' && preset.aspectRatio === 'adaptive', 'Hailuo reset and unsupported sound hidden');
  changeModel('seedance-2.5-global');
  check(find('[data-video-toggle="generateAudio"]').getAttribute('aria-pressed') === 'true', 'sound default restored');
  check(find('.gen-dock-chip-model button').title === 'Seedance 2.5 Global', 'full model title');
  click('.video-spec');
  click('[data-video-resolution="480p"]');
  check(find('[data-video-toggle="draft"]'), 'preview mode');
  find('.video-spec').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}));
  check(find('.video-spec-panel').hidden, 'Escape');

  // Exercise the real remount and teardown paths, including the document-level select portal.
  const menuSignals = new Set();
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function(type, fn, options) {
    if ((this === document || this === window) && options?.signal) menuSignals.add(options.signal);
    return add.call(this, type, fn, options);
  };
  const zoom = host => host.dispatchEvent(new WheelEvent('wheel', {ctrlKey:true, cancelable:true}));
  try {
    for (let i = 0; i < 12; i++) {
      const old = imageGenDockEl;
      old.style.cssText = 'position:fixed;left:0;top:0';
      const model = find('.video-model');
      const quantity = find('.gen-dock-count-input');
      const editor = find('.gen-dock-prompt');
      editor.dispatchEvent(new MouseEvent('mousedown'));
      check(textSelectionGuard?.el === editor && !zoom(old), 'active dock wheel and selection');
      click('.gen-dock-chip-model button');
      check(document.querySelector('.canvas-custom-select-menu-portal') && menuSignals.size === i+1, 'one menu signal per open');
      if (i % 3 === 1) removeImageGenDock({animate:true});
      if (i % 3 === 2) {
        imageGenDockEl = null;
        purgeOrphanImageGenDocks();
      }
      remountImageGenDock(preset);
      check(!textSelectionGuard && !old.isConnected && zoom(old) && !quantity.onwheel, 'stale host released');
      check(!model.__canvasCustomSelect && !document.querySelector('.canvas-custom-select-menu-portal')
        && [...menuSignals].every(signal => signal.aborted), 'menu and global bindings released');
      check(disposers.length === 0 && board.querySelectorAll('.image-gen-dock-host').length === 1, 'no disposal backlog');
    }
    // The first position() can synchronously close a zero-sized trigger before bind returns.
    const hiddenTrigger = find('.gen-dock-chip-model button');
    hiddenTrigger.style.display = 'none';
    hiddenTrigger.click();
    check(menuSignals.size === 13 && [...menuSignals].every(signal => signal.aborted)
      && !hiddenTrigger.hasAttribute('aria-activedescendant'), 'synchronous select close releases listeners');
    removeImageGenDock();
    check(!board.querySelector('.image-gen-dock-host'), 'final dock removed');
  } finally {
    EventTarget.prototype.addEventListener = add;
  }
  return checks;
}

const contents = `
import { mountCanvasCustomSelects } from './src/lib/infiniteCanvas/canvasCustomSelect.js';
import { VIDEO_MODELS, videoCapability, videoRatios } from './src/lib/videoModelCapabilities.ts';
import { buildVideoReferenceIndex, bindLegacyVideoPrompt, videoPromptParts, compileVideoPrompt } from './src/lib/videoPromptReferences.ts';
import { referenceCapsuleLabel, referenceConnectionOrder } from './src/features/canvas-agent/core/referencePrompt.ts';
const nodes=[], connections=[], canvas={id:'sample'}, loopContext=null, missingAssetUrls=new Set();
let saves=0, sparkAtPickerState=null;
const scheduleSave=()=>saves++, touchBoardInteraction=()=>{};
const langIsEn=()=>false, tr=s=>s, escapeHtml=s=>s, escapeAttr=s=>s;
const canvasThumbUrl=()=> 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
const resolveVideoProviderId=s=>s, providerVideoModels=()=>DEFAULT_VIDEO_MODELS, uniqueModels=ids=>[...new Set(ids)];
const noop=()=>{}, agentPendingRunState=()=>({label:'生成'}), hasUpstreamLoop=()=>false;
const agentGenRunActionsHtml=noop, cascadeBtnHtml=()=>'', retryBarHtml=()=>'';
const videoProviderOptions=()=>'<option>RunningHub</option>';
const renderGenDockImageInputs=noop, annotateVideoDockFrameRoles=noop, bindCascadeButtons=noop;
const morphEmptyGenStageToConsoleRatio=noop;
let imageGenDockNodeId='', imageGenDockEl, textSelectionGuard=null;
const board=document.body, canvasRoot=board, nodesEl=null, disposers=[];
const scheduleImageGenDockFollow=noop, refreshIcons=noop;
${section('function on(target, type, handler, opts)', '// ---- Custom tooltip')}
${section('function bindScrollableText(', 'function startLLMPaneResize(')}
${section('function playCanvasChromeEnter(', 'function positionImageGenDock(')}
${section('function remountImageGenDock(', 'function syncImageGenDock(')}
const CANVAS_MEDIA_OUTPUT_TYPES=['video'], isGenConsoleNode=()=>true, generatorPreviewUrls=n=>n.previews;
const outputImageName=s=>s, outputUrlValue=s=>s, isImageStackNode=n=>n.type==='stack', isMxShellFamilyAgent=()=>false;
${section('const DEFAULT_VIDEO_MODELS', 'const AGENT_VIDEO_PARAM_CLAMP_REASONS')}
${section('function videoModelOptions(', 'function allImageModels(')}
${section('function isNodeDisabled(', 'function toggleSelectedNodesDisabled(')}
${section('function isMissingAssetUrl(', '/**')}
${section('function isAudioUrl(', 'function nodeTitleForMedia(')}
${section('function isVideoUrl(', '/**')}
${section('function imageStackGeneratorSources(', '/**')}
${section('function mediaRefsFromNode(', 'function imageSourceIdsFor(')}
${section('const mediaPromptSources =', 'function isGenConsoleNode(')}
${section('function videoDockSizePanelHtml(', 'function buildVideoDockContent(')}
try { document.body.textContent = 'PASS ' + (${exerciseEditor.toString()})(); }
catch(e) { document.body.textContent = 'FAIL ' + e.stack; }
`;
const js = buildSync({ stdin:{contents, resolveDir:root}, bundle:true, platform:'browser', write:false }).outputFiles[0].text;
const browser = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && fs.existsSync(p));
assert(browser, 'Set CHROME_PATH to a Chromium executable');
const dir = fs.mkdtempSync(path.join(tmpdir(), 'video-mentions-'));
try {
  const page = path.join(dir, 'test.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><body><script>' + js.replace(/<\/script/gi, '<\\/script') + '</script>');
  const result = spawnSync(browser, ['--headless','--disable-gpu','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--user-data-dir=' + path.join(dir,'profile'),
    '--dump-dom', pathToFileURL(page).href], {encoding:'utf8', windowsHide:true, timeout:30000});
  assert.equal(result.status, 0, result.error?.message);
  const output = result.stdout.match(/<body>([^<]*)<\/body>/)?.[1];
  assert.match(output || '', /^PASS \d+$/, output || 'Browser harness did not finish');
  console.log('check-seedance-at-mention:', output, 'DOM checks (picker, capsules, reorder, lazy migration, stale inputs, presets, counter, dock teardown)');
} finally {
  fs.rmSync(dir, { recursive:true, force:true, maxRetries:4 });
}
