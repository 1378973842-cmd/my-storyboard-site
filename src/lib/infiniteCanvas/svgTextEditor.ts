/**
 * 轻量 SVG 活文字编辑器（Batch K3 / K3.1）：
 * - 提供纯函数 `sanitizeSvgMarkup`（安全清洗脚本与内联事件，完整保留滤镜/渐变/文字节点，可在 Node 单测）
 * - 提供 `openSvgTextEditorModal` 居中玻璃弹窗：
 *   - 左侧：透明棋盘格画布 + 缩放 + 覆盖层 Gizmo 直接拖拽/缩放/旋转 + 点选文字
 *   - 右侧：显隐/增删文字列表 + 文本/本地字体记忆/字号/对齐/旋转/透明度/渐变保留色编辑
 *   - 顶部/底部：清爽尺寸计数副标题 + 撤销/重做（含快捷键）+ 还原原稿 + 保存到画布/下载 SVG/下载高清 PNG
 */

import { mountCanvasCustomSelects } from './canvasCustomSelect.js';

export interface SvgEditorUploadResult {
  url: string;
  name?: string;
  kind?: string;
}

export interface SvgEditorSavePayload {
  pngUrl: string;
  svgUrl: string;
  width: number;
  height: number;
  name: string;
}

export interface OpenSvgTextEditorOptions {
  svgUrl: string;
  title?: string;
  lang?: 'zh' | 'en';
  mountTarget?: HTMLElement | null;
  uploadFiles: (files: File[]) => Promise<SvgEditorUploadResult[]>;
  onSaveToCanvas: (result: SvgEditorSavePayload) => void | Promise<void>;
  onNotify?: (message: string) => void;
}

interface PaintSpec {
  mode: 'keep' | 'solid' | 'none';
  raw: string;
  solidHex: string;
}

interface FontPreset {
  value: string;
  labelZh: string;
  labelEn: string;
}

interface EmbeddedFontAsset {
  family: string;
  label: string;
  dataUrl: string;
  format: string;
}

export type SvgTextAnchorMode = 'keep' | 'start' | 'middle' | 'end';

interface TextItemSnapshot {
  text: string;
  fontFamily: string; // '__orig__' 表示保持原字体
  fontSize: string;
  fontWeight: string;
  letterSpacing: string;
  offsetX: number;
  offsetY: number;
  rotation: number;
  textAnchor: SvgTextAnchorMode;
  opacity: number;
  hidden: boolean;
  deleted: boolean;
  fillMode: PaintSpec['mode'];
  fillHex: string;
  strokeMode: PaintSpec['mode'];
  strokeHex: string;
  strokeWidth: string;
}

interface EditableTextBinding {
  index: number;
  kind: 'text' | 'tspan' | 'textPath';
  isAdded: boolean;
  el: Element; // <text> | <tspan> | <textPath>
  transformHost: Element; // 对 textPath 而言是其父 <text>
  styleHost: Element;
  pivotX: number;
  pivotY: number;
  initial: TextItemSnapshot;
  origAttr: {
    fontFamily: string | null;
    fontSize: string | null;
    fontWeight: string | null;
    letterSpacing: string | null;
    textAnchor: string | null;
    opacity: string | null;
    display: string | null;
    fill: string | null;
    stroke: string | null;
    strokeWidth: string | null;
    transform: string | null;
    dx: string | null;
    dy: string | null;
  };
  origStyle: {
    fontFamily: string;
    fontSize: string;
    fontWeight: string;
    letterSpacing: string;
    textAnchor: string;
    opacity: string;
    display: string;
    fill: string;
    stroke: string;
    strokeWidth: string;
  };
  current: TextItemSnapshot;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** 模块级会话字体记忆：同一浏览器会话内跨节点/跨次打开编辑器自动延续已导入的本地字体 */
const sessionEmbeddedFonts: EmbeddedFontAsset[] = [];

const FONT_PRESETS: FontPreset[] = [
  { value: '__orig__', labelZh: '保持原字体', labelEn: 'Keep original' },
  { value: "'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif", labelZh: '现代黑体（苹方 / 思源）', labelEn: 'Modern Sans (PingFang / Noto)' },
  { value: "'Noto Serif SC', 'Songti SC', 'SimSun', serif", labelZh: '典雅宋体（衬线）', labelEn: 'Serif (Songti / Noto Serif)' },
  { value: "'Alibaba PuHuiTi', 'Microsoft YaHei', 'Heiti SC', sans-serif", labelZh: '粗犷标题黑体', labelEn: 'Bold Display Sans' },
  { value: "'KaiTi', 'STKaiti', serif", labelZh: '楷体展示', labelEn: 'KaiTi Calligraphy' },
  { value: "Impact, 'Arial Black', 'PingFang SC', sans-serif", labelZh: '冲击波粗体 (Impact)', labelEn: 'Impact / Arial Black' },
  { value: "Georgia, 'Times New Roman', serif", labelZh: '经典英文衬线 (Georgia)', labelEn: 'Georgia Serif' },
  { value: "'Inter', 'Helvetica Neue', Arial, sans-serif", labelZh: '几何英文无衬线 (Inter)', labelEn: 'Inter / Helvetica' },
];

/**
 * 纯函数：清洗原始 SVG 文本中的 `<script>`、内联 `on*` 事件和 `javascript:` 链接，
 * 同时完整保留 `<defs>`、`<filter>`、`<linearGradient>`、`<image>`、`<text>`、`<tspan>`、`<textPath>` 等视觉元素。
 */
export function sanitizeSvgMarkup(raw: string): string {
  let out = String(raw || '');
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<script\b[^>]*\/?>/gi, '');
  out = out.replace(
    /(<[a-zA-Z0-9:_-]+(?:\s+[^<>]*?)?)\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi,
    (_m, prefix: string) => prefix,
  );
  let prev = '';
  let guard = 0;
  while (prev !== out && guard < 12) {
    prev = out;
    guard += 1;
    out = out.replace(
      /(<[a-zA-Z0-9:_-]+(?:\s+[^<>]*?)?)\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi,
      '$1',
    );
  }
  out = out.replace(
    /(\s+(?:xlink:)?href\s*=\s*)(["'])\s*javascript:[\s\S]*?\2/gi,
    '$1$2#$2',
  );
  return out;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseNumericLength(raw: string | null | undefined, fallback = ''): string {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? m[0] : fallback;
}

function isUrlPaint(raw: string | null | undefined): boolean {
  return /^url\(/i.test(String(raw || '').trim());
}

function normalizeColorToHex(raw: string | null | undefined, fallback = '#ffffff'): string {
  const val = String(raw || '').trim();
  if (!val || val === 'none' || val === 'transparent' || isUrlPaint(val)) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(val)) return val.toLowerCase();
  const shortHex = val.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (shortHex) {
    return `#${shortHex[1]}${shortHex[1]}${shortHex[2]}${shortHex[2]}${shortHex[3]}${shortHex[3]}`.toLowerCase();
  }
  const rgb = val.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map((v) => Math.max(0, Math.min(255, Number(v) || 0)).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex}`;
  }
  if (typeof document !== 'undefined') {
    const probe = document.createElement('span');
    probe.style.color = val;
    if (probe.style.color) {
      const m = probe.style.color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (m) {
        const hex = [m[1], m[2], m[3]]
          .map((v) => Math.max(0, Math.min(255, Number(v) || 0)).toString(16).padStart(2, '0'))
          .join('');
        return `#${hex}`;
      }
    }
  }
  return fallback;
}

function readPaintSpec(
  attrVal: string | null,
  styleVal: string,
  computedVal: string,
  defaultHex: string,
  allowKeepNone = false,
): { mode: PaintSpec['mode']; raw: string; hex: string } {
  const direct = String(styleVal || attrVal || '').trim();
  if (direct) {
    if (direct.toLowerCase() === 'none') {
      return { mode: allowKeepNone ? 'none' : 'keep', raw: direct, hex: defaultHex };
    }
    if (isUrlPaint(direct)) {
      return { mode: 'keep', raw: direct, hex: defaultHex };
    }
    return { mode: 'solid', raw: direct, hex: normalizeColorToHex(direct, defaultHex) };
  }
  const comp = String(computedVal || '').trim();
  if (comp && comp.toLowerCase() !== 'none' && !isUrlPaint(comp)) {
    return { mode: 'keep', raw: comp, hex: normalizeColorToHex(comp, defaultHex) };
  }
  return { mode: allowKeepNone ? 'none' : 'keep', raw: direct || comp, hex: defaultHex };
}

function readSvgTextContent(el: Element): string {
  const lineSpans = Array.from(el.children).filter(
    (c) => c.tagName.toLowerCase() === 'tspan' && c.getAttribute('data-svg-editor-line') === '1',
  );
  if (lineSpans.length > 0) {
    return lineSpans.map((sp) => sp.textContent || '').join('\n');
  }
  return el.textContent || '';
}

function writeSvgTextContent(doc: Document, el: Element, kind: EditableTextBinding['kind'], text: string): void {
  const normalized = String(text ?? '');
  if (kind === 'text' && normalized.includes('\n')) {
    const lines = normalized.split(/\r?\n/);
    const xVal = el.getAttribute('x') || '0';
    while (el.firstChild) el.removeChild(el.firstChild);
    lines.forEach((line, idx) => {
      const sp = doc.createElementNS(SVG_NS, 'tspan');
      sp.setAttribute('data-svg-editor-line', '1');
      if (xVal) sp.setAttribute('x', xVal);
      sp.setAttribute('dy', idx === 0 ? '0' : '1.18em');
      sp.textContent = line || ' ';
      el.appendChild(sp);
    });
    return;
  }
  el.textContent = kind === 'text' ? normalized : normalized.replace(/\r?\n/g, ' ');
}

function readSvgViewBox(svgEl: SVGSVGElement): { x: number; y: number; width: number; height: number } {
  const vbRaw = String(svgEl.getAttribute('viewBox') || '').trim();
  if (vbRaw) {
    const parts = vbRaw.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2] > 0 && parts[3] > 0) {
      return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
    }
  }
  const wNum = parseFloat(String(svgEl.getAttribute('width') || '').replace(/[^\d.]/g, '')) || 1024;
  const hNum = parseFloat(String(svgEl.getAttribute('height') || '').replace(/[^\d.]/g, '')) || 1024;
  return { x: 0, y: 0, width: Math.max(16, wNum), height: Math.max(16, hNum) };
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fontFormatFromFileName(name: string): { mime: string; format: string } {
  const lower = name.toLowerCase();
  if (lower.endsWith('.woff2')) return { mime: 'font/woff2', format: 'woff2' };
  if (lower.endsWith('.woff')) return { mime: 'font/woff', format: 'woff' };
  if (lower.endsWith('.otf')) return { mime: 'font/otf', format: 'opentype' };
  return { mime: 'font/ttf', format: 'truetype' };
}

function computeTransformPivot(transformHost: Element, vb: { x: number; y: number; width: number; height: number }): { pivotX: number; pivotY: number } {
  try {
    const gEl = transformHost as unknown as SVGGraphicsElement;
    const bbox = gEl.getBBox?.();
    if (bbox && (bbox.width > 0 || bbox.height > 0)) {
      const cx = bbox.x + bbox.width / 2;
      const cy = bbox.y + bbox.height / 2;
      const consolidated = gEl.transform?.baseVal?.consolidate?.();
      const m = consolidated?.matrix;
      if (m) {
        return {
          pivotX: m.a * cx + m.c * cy + m.e,
          pivotY: m.b * cx + m.d * cy + m.f,
        };
      }
      return { pivotX: cx, pivotY: cy };
    }
  } catch {
    // 某些不可测元素直接回退
  }
  const attrX = parseFloat(String(transformHost.getAttribute('x') || ''));
  const attrY = parseFloat(String(transformHost.getAttribute('y') || ''));
  return {
    pivotX: Number.isFinite(attrX) ? attrX : vb.x + vb.width / 2,
    pivotY: Number.isFinite(attrY) ? attrY : vb.y + vb.height / 2,
  };
}

function usedSessionFontsForBindings(bindings: EditableTextBinding[]): EmbeddedFontAsset[] {
  if (!sessionEmbeddedFonts.length) return [];
  const used = new Set<EmbeddedFontAsset>();
  for (const b of bindings) {
    if (b.current.deleted) continue;
    for (const font of sessionEmbeddedFonts) {
      if (b.current.fontFamily.includes(font.family)) {
        used.add(font);
      }
    }
  }
  return Array.from(used);
}

function syncEmbeddedFontsStyle(
  doc: Document,
  svgEl: SVGSVGElement,
  bindings: EditableTextBinding[],
): void {
  const fontsToEmbed = usedSessionFontsForBindings(bindings);
  const oldStyle = svgEl.querySelector('style[data-svg-editor-fonts="1"]');
  if (fontsToEmbed.length === 0) {
    oldStyle?.remove();
    return;
  }
  let defs = svgEl.querySelector('defs');
  if (!defs) {
    defs = doc.createElementNS(SVG_NS, 'defs');
    svgEl.insertBefore(defs, svgEl.firstChild);
  }
  let styleEl = defs.querySelector('style[data-svg-editor-fonts="1"]') as SVGStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElementNS(SVG_NS, 'style') as SVGStyleElement;
    styleEl.setAttribute('data-svg-editor-fonts', '1');
    styleEl.setAttribute('type', 'text/css');
    defs.appendChild(styleEl);
  }
  styleEl.textContent = fontsToEmbed
    .map(
      (f) =>
        `@font-face { font-family: '${f.family.replace(/'/g, "\\'")}'; src: url('${f.dataUrl}') format('${f.format}'); font-display: swap; }`,
    )
    .join('\n');
}

function applyBindingToSvgDom(doc: Document, binding: EditableTextBinding): void {
  const { el, transformHost, styleHost, origAttr, origStyle, current } = binding;
  writeSvgTextContent(doc, el, binding.kind, current.text);

  // 1) 字体
  const htmlStyle = (styleHost as unknown as SVGElement).style;
  if (current.fontFamily === '__orig__') {
    if (origAttr.fontFamily !== null) styleHost.setAttribute('font-family', origAttr.fontFamily);
    else styleHost.removeAttribute('font-family');
    if (htmlStyle) htmlStyle.fontFamily = origStyle.fontFamily;
  } else {
    styleHost.setAttribute('font-family', current.fontFamily);
    if (htmlStyle) htmlStyle.fontFamily = current.fontFamily;
  }

  // 2) 字号
  const fs = current.fontSize.trim();
  if (fs === binding.initial.fontSize && origAttr.fontSize === null && !origStyle.fontSize) {
    styleHost.removeAttribute('font-size');
    if (htmlStyle) htmlStyle.fontSize = '';
  } else if (fs) {
    styleHost.setAttribute('font-size', fs);
    if (htmlStyle) htmlStyle.fontSize = `${fs}px`;
  }

  // 3) 字重
  const fw = current.fontWeight.trim();
  if (fw === binding.initial.fontWeight && origAttr.fontWeight === null && !origStyle.fontWeight) {
    styleHost.removeAttribute('font-weight');
    if (htmlStyle) htmlStyle.fontWeight = '';
  } else if (fw) {
    styleHost.setAttribute('font-weight', fw);
    if (htmlStyle) htmlStyle.fontWeight = fw;
  }

  // 4) 字距
  const ls = current.letterSpacing.trim();
  if (ls === '' || (ls === binding.initial.letterSpacing && origAttr.letterSpacing === null && !origStyle.letterSpacing)) {
    if (origAttr.letterSpacing !== null) styleHost.setAttribute('letter-spacing', origAttr.letterSpacing);
    else styleHost.removeAttribute('letter-spacing');
    if (htmlStyle) htmlStyle.letterSpacing = origStyle.letterSpacing;
  } else {
    styleHost.setAttribute('letter-spacing', ls);
    if (htmlStyle) htmlStyle.letterSpacing = `${ls}px`;
  }

  // 5) 对齐方式 (text-anchor)
  if (current.textAnchor === 'keep') {
    if (origAttr.textAnchor !== null) styleHost.setAttribute('text-anchor', origAttr.textAnchor);
    else styleHost.removeAttribute('text-anchor');
    if (htmlStyle) htmlStyle.textAnchor = origStyle.textAnchor;
  } else {
    styleHost.setAttribute('text-anchor', current.textAnchor);
    if (htmlStyle) htmlStyle.textAnchor = current.textAnchor;
  }

  // 6) 透明度
  const opPct = Math.max(0, Math.min(100, Number(current.opacity) || 0));
  if (opPct === binding.initial.opacity && origAttr.opacity === null && !origStyle.opacity) {
    styleHost.removeAttribute('opacity');
    if (htmlStyle) htmlStyle.opacity = '';
  } else if (opPct === binding.initial.opacity) {
    if (origAttr.opacity !== null) styleHost.setAttribute('opacity', origAttr.opacity);
    else styleHost.removeAttribute('opacity');
    if (htmlStyle) htmlStyle.opacity = origStyle.opacity;
  } else {
    const opVal = String(Number((opPct / 100).toFixed(2)));
    styleHost.setAttribute('opacity', opVal);
    if (htmlStyle) htmlStyle.opacity = opVal;
  }

  // 7) 填充色（仅在用户主动选色时覆写渐变/原值）
  if (current.fillMode === 'keep') {
    if (origAttr.fill !== null) styleHost.setAttribute('fill', origAttr.fill);
    else styleHost.removeAttribute('fill');
    if (htmlStyle) htmlStyle.fill = origStyle.fill;
  } else if (current.fillMode === 'none') {
    styleHost.setAttribute('fill', 'none');
    if (htmlStyle) htmlStyle.fill = 'none';
  } else {
    styleHost.setAttribute('fill', current.fillHex);
    if (htmlStyle) htmlStyle.fill = current.fillHex;
  }

  // 8) 描边色与描边宽度
  if (current.strokeMode === 'keep') {
    if (origAttr.stroke !== null) styleHost.setAttribute('stroke', origAttr.stroke);
    else styleHost.removeAttribute('stroke');
    if (htmlStyle) htmlStyle.stroke = origStyle.stroke;
  } else if (current.strokeMode === 'none') {
    styleHost.setAttribute('stroke', 'none');
    if (htmlStyle) htmlStyle.stroke = 'none';
  } else {
    styleHost.setAttribute('stroke', current.strokeHex);
    if (htmlStyle) htmlStyle.stroke = current.strokeHex;
  }

  const sw = current.strokeWidth.trim();
  if (sw === binding.initial.strokeWidth && origAttr.strokeWidth === null && !origStyle.strokeWidth) {
    styleHost.removeAttribute('stroke-width');
    if (htmlStyle) htmlStyle.strokeWidth = '';
  } else if (sw) {
    styleHost.setAttribute('stroke-width', sw);
    if (htmlStyle) htmlStyle.strokeWidth = sw;
  }

  // 9) 位置微调与旋转（不破坏原有 transform）
  const ox = Number(current.offsetX) || 0;
  const oy = Number(current.offsetY) || 0;
  const rot = Number(current.rotation) || 0;
  const translatePart = ox !== 0 || oy !== 0 ? `translate(${Number(ox.toFixed(2))}, ${Number(oy.toFixed(2))}) ` : '';
  const rotatePart =
    rot !== 0
      ? `rotate(${Number(rot.toFixed(1))}, ${Number(binding.pivotX.toFixed(1))}, ${Number(binding.pivotY.toFixed(1))}) `
      : '';

  if (binding.kind === 'tspan') {
    if (ox === 0 && oy === 0) {
      if (origAttr.dx !== null) el.setAttribute('dx', origAttr.dx);
      else el.removeAttribute('dx');
      if (origAttr.dy !== null) el.setAttribute('dy', origAttr.dy);
      else el.removeAttribute('dy');
    } else {
      const baseDx = Number(parseNumericLength(origAttr.dx, '0')) || 0;
      const baseDy = Number(parseNumericLength(origAttr.dy, '0')) || 0;
      el.setAttribute('dx', String(Number((baseDx + ox).toFixed(2))));
      el.setAttribute('dy', String(Number((baseDy + oy).toFixed(2))));
    }
    if (rot === 0) {
      if (origAttr.transform !== null) transformHost.setAttribute('transform', origAttr.transform);
      else transformHost.removeAttribute('transform');
    } else {
      transformHost.setAttribute(
        'transform',
        `${rotatePart}${origAttr.transform || ''}`.trim(),
      );
    }
  } else {
    if (ox === 0 && oy === 0 && rot === 0) {
      if (origAttr.transform !== null) transformHost.setAttribute('transform', origAttr.transform);
      else transformHost.removeAttribute('transform');
    } else {
      transformHost.setAttribute(
        'transform',
        `${translatePart}${rotatePart}${origAttr.transform || ''}`.trim(),
      );
    }
  }

  // 10) 显隐与删除标记
  const targetVisEl = binding.kind === 'textPath' ? transformHost : el;
  const visStyle = (targetVisEl as unknown as SVGElement).style;
  if (current.deleted) {
    targetVisEl.setAttribute('data-svg-editor-deleted', '1');
    targetVisEl.removeAttribute('data-svg-editor-hidden');
    targetVisEl.setAttribute('display', 'none');
    if (visStyle) visStyle.display = 'none';
  } else if (current.hidden) {
    targetVisEl.removeAttribute('data-svg-editor-deleted');
    targetVisEl.setAttribute('data-svg-editor-hidden', '1');
    targetVisEl.setAttribute('display', 'none');
    if (visStyle) visStyle.display = 'none';
  } else {
    targetVisEl.removeAttribute('data-svg-editor-deleted');
    targetVisEl.removeAttribute('data-svg-editor-hidden');
    if (origAttr.display !== null) targetVisEl.setAttribute('display', origAttr.display);
    else targetVisEl.removeAttribute('display');
    if (visStyle) visStyle.display = origStyle.display;
  }
}

function cloneCleanSvgForExport(
  svgEl: SVGSVGElement,
  embeddedFonts: EmbeddedFontAsset[],
): SVGSVGElement {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute('style');
  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('xmlns:xlink', XLINK_NS);

  // 移除已删除节点
  clone.querySelectorAll('[data-svg-editor-deleted="1"]').forEach((node) => {
    node.remove();
  });

  // 剥离编辑器临时标记
  clone.querySelectorAll('[data-svg-editor-idx]').forEach((node) => {
    node.removeAttribute('data-svg-editor-idx');
  });
  clone.querySelectorAll('[data-svg-editor-selected]').forEach((node) => {
    node.removeAttribute('data-svg-editor-selected');
  });
  clone.querySelectorAll('[data-svg-editor-hidden]').forEach((node) => {
    node.removeAttribute('data-svg-editor-hidden');
  });
  clone.querySelectorAll('[data-svg-editor-added]').forEach((node) => {
    node.removeAttribute('data-svg-editor-added');
  });
  clone.querySelectorAll('.is-svg-editor-selected').forEach((node) => {
    node.classList.remove('is-svg-editor-selected');
  });

  // 嵌入用到的本地字体 @font-face
  const oldFontStyle = clone.querySelector('style[data-svg-editor-fonts="1"]');
  if (oldFontStyle) oldFontStyle.remove();
  if (embeddedFonts.length > 0) {
    let defs = clone.querySelector('defs');
    if (!defs) {
      defs = clone.ownerDocument.createElementNS(SVG_NS, 'defs');
      clone.insertBefore(defs, clone.firstChild);
    }
    const styleEl = clone.ownerDocument.createElementNS(SVG_NS, 'style');
    styleEl.setAttribute('data-svg-editor-fonts', '1');
    styleEl.setAttribute('type', 'text/css');
    styleEl.textContent = embeddedFonts
      .map(
        (f) =>
          `@font-face { font-family: '${f.family.replace(/'/g, "\\'")}'; src: url('${f.dataUrl}') format('${f.format}'); font-display: swap; }`,
      )
      .join('\n');
    defs.appendChild(styleEl);
  }
  return clone;
}

async function inlineExternalImagesForRaster(svgClone: SVGSVGElement): Promise<void> {
  const imgNodes = Array.from(svgClone.querySelectorAll('image'));
  await Promise.all(
    imgNodes.map(async (imgNode) => {
      const href = imgNode.getAttribute('href') || imgNode.getAttributeNS(XLINK_NS, 'href') || '';
      if (!href || href.startsWith('data:')) return;
      try {
        const res = await fetch(href, { credentials: 'same-origin' });
        if (!res.ok) return;
        const blob = await res.blob();
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error || new Error('FileReader error'));
          reader.readAsDataURL(blob);
        });
        if (dataUrl) {
          imgNode.setAttribute('href', dataUrl);
          if (imgNode.hasAttributeNS(XLINK_NS, 'href')) {
            imgNode.setAttributeNS(XLINK_NS, 'xlink:href', dataUrl);
          }
        }
      } catch {
        // 外链转 data URL 失败时保持原 href
      }
    }),
  );
}

async function rasterizeSvgToPngBlob(
  svgEl: SVGSVGElement,
  embeddedFonts: EmbeddedFontAsset[],
): Promise<{ blob: Blob; width: number; height: number; svgText: string }> {
  const clone = cloneCleanSvgForExport(svgEl, embeddedFonts);
  const vb = readSvgViewBox(svgEl);
  const maxViewSide = Math.max(vb.width, vb.height, 1);
  let scale = maxViewSide < 1024 ? 1024 / maxViewSide : 1;
  if (maxViewSide * scale > 4096) {
    scale = 4096 / maxViewSide;
  }
  const outW = Math.max(1, Math.round(vb.width * scale));
  const outH = Math.max(1, Math.round(vb.height * scale));

  const serializer = new XMLSerializer();
  const svgXml = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(clone)}`;

  const rasterClone = clone.cloneNode(true) as SVGSVGElement;
  if (!rasterClone.getAttribute('viewBox')) {
    rasterClone.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.width} ${vb.height}`);
  }
  rasterClone.setAttribute('width', String(outW));
  rasterClone.setAttribute('height', String(outH));
  await inlineExternalImagesForRaster(rasterClone);

  const rasterXml = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(rasterClone)}`;
  const svgBlob = new Blob([rasterXml], { type: 'image/svg+xml;charset=utf-8' });
  const blobUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.decoding = 'sync';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('SVG 栅格化加载失败'));
      image.src = blobUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 上下文不可用');
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('导出 PNG 失败'))),
        'image/png',
      );
    });
    return { blob: pngBlob, width: outW, height: outH, svgText: svgXml };
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 800);
}

function sanitizeBaseName(raw: string | undefined): string {
  const clean = String(raw || 'svg-edited')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim();
  return clean || 'svg-edited';
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return Boolean(el.isContentEditable);
}

const EYE_OPEN_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
const TRASH_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

export async function openSvgTextEditorModal(options: OpenSvgTextEditorOptions): Promise<void> {
  const en = options.lang === 'en';
  const t = (zh: string, enStr: string) => (en ? enStr : zh);
  const svgUrl = String(options.svgUrl || '').trim();
  if (!svgUrl) {
    options.onNotify?.(t('未找到可编辑的 SVG 文件', 'No editable SVG found'));
    return;
  }

  document.querySelectorAll('.svg-editor-backdrop').forEach((el) => el.remove());

  const mount = options.mountTarget || document.body;
  const backdrop = document.createElement('div');
  backdrop.className = 'studio-modal-backdrop open svg-editor-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', t('编辑 SVG 文字', 'Edit SVG text'));

  const panel = document.createElement('div');
  panel.className = 'studio-modal-panel svg-editor-panel';
  panel.innerHTML = `
    <div class="studio-modal-head svg-editor-head">
      <div class="svg-editor-title-wrap">
        <div class="studio-modal-title">${escapeHtml(t('SVG 活文字编辑器', 'SVG Live Text Editor'))}</div>
        <div class="svg-editor-subtitle" data-svg-ref="subtitle">${escapeHtml(t('正在解析矢量文字与图层...', 'Loading SVG text layers...'))}</div>
      </div>
      <div class="svg-editor-head-actions">
        <button type="button" class="svg-editor-ghost-btn" data-svg-act="undo" disabled>${escapeHtml(t('撤销', 'Undo'))}</button>
        <button type="button" class="svg-editor-ghost-btn" data-svg-act="redo" disabled>${escapeHtml(t('重做', 'Redo'))}</button>
        <button type="button" class="svg-editor-ghost-btn" data-svg-act="reset-all" disabled>${escapeHtml(t('还原原稿', 'Reset'))}</button>
        <button type="button" class="studio-modal-close svg-editor-close" data-svg-act="close" aria-label="${escapeHtml(t('关闭', 'Close'))}">✕</button>
      </div>
    </div>
    <div class="svg-editor-body">
      <div class="svg-editor-preview-col">
        <div class="svg-editor-zoom-bar">
          <div class="svg-editor-zoom-group" role="group" aria-label="${escapeHtml(t('预览缩放', 'Preview zoom'))}">
            <button type="button" class="svg-editor-zoom-btn" data-zoom="0.5">50%</button>
            <button type="button" class="svg-editor-zoom-btn" data-zoom="0.75">75%</button>
            <button type="button" class="svg-editor-zoom-btn" data-zoom="1">100%</button>
            <button type="button" class="svg-editor-zoom-btn" data-zoom="1.5">150%</button>
            <button type="button" class="svg-editor-zoom-btn" data-zoom="2">200%</button>
            <button type="button" class="svg-editor-zoom-btn is-active" data-zoom="fit">${escapeHtml(t('适应', 'Fit'))}</button>
          </div>
          <span class="svg-editor-zoom-readout" data-svg-ref="zoomReadout">100%</span>
        </div>
        <div class="svg-editor-stage" data-svg-ref="stage">
          <div class="svg-editor-loading" data-svg-ref="loading">${escapeHtml(t('正在读取 SVG...', 'Loading SVG...'))}</div>
        </div>
      </div>
      <div class="svg-editor-controls-col">
        <div class="svg-editor-section-head">
          <span>${escapeHtml(t('可编辑文字', 'Editable text items'))}</span>
          <div class="svg-editor-section-actions">
            <button type="button" class="svg-editor-mini-btn" data-act="add-text" disabled>${escapeHtml(t('+ 新增文字', '+ Add Text'))}</button>
            <span class="svg-editor-count" data-svg-ref="count">0</span>
          </div>
        </div>
        <div class="svg-editor-list" data-svg-ref="list"></div>
        <div class="svg-editor-form" data-svg-ref="form"></div>
      </div>
    </div>
    <div class="svg-editor-foot">
      <div class="svg-editor-foot-hint" data-svg-ref="hint">${escapeHtml(t('提示：直接在左侧画布拖动框内/四角/旋转点，即可移动、缩放或旋转文字；Ctrl+Z 撤销', 'Tip: Drag box, corners, or top dot to move, resize, or rotate text directly'))}</div>
      <div class="svg-editor-foot-btns">
        <button type="button" class="svg-editor-btn" data-svg-act="download-svg" disabled>${escapeHtml(t('下载 SVG', 'Download SVG'))}</button>
        <button type="button" class="svg-editor-btn" data-svg-act="download-png" disabled>${escapeHtml(t('下载高清 PNG', 'Download HD PNG'))}</button>
        <button type="button" class="svg-editor-btn is-primary" data-svg-act="save-canvas" disabled>${escapeHtml(t('保存到画布', 'Save to Canvas'))}</button>
      </div>
    </div>
  `;

  backdrop.appendChild(panel);
  mount.appendChild(backdrop);

  const stageEl = panel.querySelector('[data-svg-ref="stage"]') as HTMLElement;
  const listEl = panel.querySelector('[data-svg-ref="list"]') as HTMLElement;
  const formEl = panel.querySelector('[data-svg-ref="form"]') as HTMLElement;
  const countEl = panel.querySelector('[data-svg-ref="count"]') as HTMLElement;
  const subtitleEl = panel.querySelector('[data-svg-ref="subtitle"]') as HTMLElement;
  const zoomReadoutEl = panel.querySelector('[data-svg-ref="zoomReadout"]') as HTMLElement;
  const undoBtn = panel.querySelector('[data-svg-act="undo"]') as HTMLButtonElement;
  const redoBtn = panel.querySelector('[data-svg-act="redo"]') as HTMLButtonElement;
  const resetAllBtn = panel.querySelector('[data-svg-act="reset-all"]') as HTMLButtonElement;
  const addTextBtn = panel.querySelector('[data-act="add-text"]') as HTMLButtonElement;
  const dlSvgBtn = panel.querySelector('[data-svg-act="download-svg"]') as HTMLButtonElement;
  const dlPngBtn = panel.querySelector('[data-svg-act="download-png"]') as HTMLButtonElement;
  const saveCanvasBtn = panel.querySelector('[data-svg-act="save-canvas"]') as HTMLButtonElement;

  let closed = false;
  let busy = false;
  let liveSvg: SVGSVGElement | null = null;
  let liveDoc: Document | null = null;
  let canvasWrapEl: HTMLElement | null = null;
  let gizmoEl: HTMLElement | null = null;
  let bindings: EditableTextBinding[] = [];
  let selectedIdx = -1;
  let zoomMode: 'fit' | number = 'fit';
  const undoStack: TextItemSnapshot[][] = [];
  const redoStack: TextItemSnapshot[][] = [];
  let pendingTextInputDirty = false;
  let cleanupDragListeners: (() => void) | null = null;

  function visibleBindings(): EditableTextBinding[] {
    return bindings.filter((b) => !b.current.deleted);
  }

  function updateSubtitle(): void {
    if (!liveSvg) return;
    const vb = readSvgViewBox(liveSvg);
    const visCount = visibleBindings().length;
    subtitleEl.textContent = en
      ? `${Math.round(vb.width)} × ${Math.round(vb.height)} · ${visCount} editable text items`
      : `${Math.round(vb.width)} × ${Math.round(vb.height)} · 共 ${visCount} 条可编辑文字`;
  }

  function syncHistoryButtons(): void {
    undoBtn.disabled = busy || undoStack.length === 0;
    redoBtn.disabled = busy || redoStack.length === 0;
  }

  function snapshotAll(): TextItemSnapshot[] {
    return bindings.map((b) => ({ ...b.current }));
  }

  function pushUndo(): void {
    if (!bindings.length) return;
    undoStack.push(snapshotAll());
    if (undoStack.length > 50) undoStack.shift();
    redoStack.length = 0;
    syncHistoryButtons();
  }

  function applySnapshot(snap: TextItemSnapshot[]): void {
    if (!liveDoc || !liveSvg) return;
    bindings.forEach((b, i) => {
      if (snap[i]) {
        b.current = { ...snap[i] };
      } else if (b.isAdded) {
        b.current = { ...b.initial, deleted: true };
      }
      applyBindingToSvgDom(liveDoc!, b);
    });
    syncEmbeddedFontsStyle(liveDoc, liveSvg, bindings);
    if (selectedIdx >= 0 && (!bindings[selectedIdx] || bindings[selectedIdx].current.deleted)) {
      const nextVis = visibleBindings()[0];
      selectedIdx = nextVis ? nextVis.index : -1;
    }
    updateSubtitle();
    renderList();
    syncSelectionHighlight();
    renderForm();
    requestAnimationFrame(() => syncGizmoBox());
  }

  function performUndo(): void {
    if (!liveDoc || undoStack.length === 0 || busy) return;
    redoStack.push(snapshotAll());
    const snap = undoStack.pop()!;
    syncHistoryButtons();
    applySnapshot(snap);
  }

  function performRedo(): void {
    if (!liveDoc || redoStack.length === 0 || busy) return;
    undoStack.push(snapshotAll());
    const snap = redoStack.pop()!;
    syncHistoryButtons();
    applySnapshot(snap);
  }

  const handleDocumentKeydown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest?.('.canvas-custom-select-trigger[aria-expanded="true"]')) return;
    if (e.key === 'Escape' && !busy) {
      e.stopPropagation();
      closeModal();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !busy && !isEditableKeyboardTarget(e.target)) {
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        performUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        e.stopPropagation();
        performRedo();
      }
    }
  };
  document.addEventListener('keydown', handleDocumentKeydown, true);

  function closeModal(): void {
    if (closed) return;
    closed = true;
    cleanupDragListeners?.();
    cleanupDragListeners = null;
    document.removeEventListener('keydown', handleDocumentKeydown, true);
    backdrop.remove();
  }

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !busy) closeModal();
  });
  panel.querySelector('[data-svg-act="close"]')?.addEventListener('click', () => {
    if (!busy) closeModal();
  });

  function syncGizmoBox(): void {
    if (!gizmoEl || !canvasWrapEl || !liveSvg) return;
    const binding = bindings[selectedIdx];
    if (!binding || binding.current.hidden || binding.current.deleted) {
      gizmoEl.hidden = true;
      return;
    }
    const wrapRect = canvasWrapEl.getBoundingClientRect();
    let rect = binding.el.getBoundingClientRect();
    if (rect.width < 1 && rect.height < 1) {
      rect = binding.transformHost.getBoundingClientRect();
    }
    if ((rect.width < 1 && rect.height < 1) || wrapRect.width < 1) {
      gizmoEl.hidden = true;
      return;
    }
    const pad = 4;
    const left = rect.left - wrapRect.left - pad;
    const top = rect.top - wrapRect.top - pad;
    const width = Math.max(20, rect.width + pad * 2);
    const height = Math.max(20, rect.height + pad * 2);
    gizmoEl.style.left = `${left}px`;
    gizmoEl.style.top = `${top}px`;
    gizmoEl.style.width = `${width}px`;
    gizmoEl.style.height = `${height}px`;
    gizmoEl.hidden = false;
  }

  function applyZoom(): void {
    if (!liveSvg) return;
    const vb = readSvgViewBox(liveSvg);
    let scale = 1;
    if (zoomMode === 'fit') {
      const availW = Math.max(200, stageEl.clientWidth - 40);
      const availH = Math.max(200, stageEl.clientHeight - 40);
      scale = Math.min(availW / vb.width, availH / vb.height, 2);
      scale = Math.max(0.15, scale);
    } else {
      scale = zoomMode;
    }
    const wPx = Math.max(24, Math.round(vb.width * scale));
    const hPx = Math.max(24, Math.round(vb.height * scale));
    liveSvg.style.width = `${wPx}px`;
    liveSvg.style.height = `${hPx}px`;
    zoomReadoutEl.textContent = `${Math.round(scale * 100)}%`;
    panel.querySelectorAll('.svg-editor-zoom-btn').forEach((btn) => {
      const target = btn.getAttribute('data-zoom');
      btn.classList.toggle('is-active', String(zoomMode) === target);
    });
    requestAnimationFrame(() => syncGizmoBox());
  }

  panel.querySelectorAll('.svg-editor-zoom-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-zoom');
      zoomMode = val === 'fit' ? 'fit' : Number(val) || 1;
      applyZoom();
    });
  });

  function syncSelectionHighlight(): void {
    if (!liveSvg) return;
    liveSvg.querySelectorAll('[data-svg-editor-idx]').forEach((node) => {
      const idx = Number(node.getAttribute('data-svg-editor-idx'));
      const isSel = idx === selectedIdx && Boolean(bindings[idx] && !bindings[idx].current.deleted);
      node.toggleAttribute('data-svg-editor-selected', isSel);
      node.classList.toggle('is-svg-editor-selected', isSel);
    });
    listEl.querySelectorAll('.svg-editor-item-row').forEach((row) => {
      const idx = Number(row.getAttribute('data-item-idx'));
      row.classList.toggle('is-active', idx === selectedIdx);
    });
    requestAnimationFrame(() => syncGizmoBox());
  }

  function renderList(): void {
    const visible = visibleBindings();
    countEl.textContent = String(visible.length);
    if (!visible.length) {
      listEl.innerHTML = `<div class="svg-editor-empty">${escapeHtml(t('暂无可见文字，可点击右上角「+ 新增文字」创建', 'No text items. Click "+ Add Text" above to create one'))}</div>`;
      return;
    }
    listEl.innerHTML = visible
      .map((b, visPos) => {
        const kindTag = b.isAdded
          ? t('新增', 'New')
          : b.kind === 'textPath'
            ? 'Path'
            : b.kind === 'tspan'
              ? 'Span'
              : 'Text';
        const preview = b.current.text.replace(/\s+/g, ' ').trim() || t('(空)', '(empty)');
        const hideTitle = b.current.hidden ? t('显示文字', 'Show text') : t('隐藏文字', 'Hide text');
        return `
          <div class="svg-editor-item-row ${b.index === selectedIdx ? 'is-active' : ''} ${b.current.hidden ? 'is-hidden' : ''}" data-item-idx="${b.index}">
            <button type="button" class="svg-editor-item-main" data-item-select="${b.index}">
              <span class="svg-editor-item-num">${visPos + 1}</span>
              <span class="svg-editor-item-text">${escapeHtml(preview)}</span>
              <span class="svg-editor-item-tag">${escapeHtml(kindTag)}</span>
            </button>
            <div class="svg-editor-item-actions">
              <button type="button" class="svg-editor-item-act ${b.current.hidden ? 'is-off' : ''}" data-item-act="toggle-hide" data-item-idx="${b.index}" title="${escapeHtml(hideTitle)}" aria-label="${escapeHtml(hideTitle)}">
                ${b.current.hidden ? EYE_OFF_ICON : EYE_OPEN_ICON}
              </button>
              <button type="button" class="svg-editor-item-act is-danger" data-item-act="delete" data-item-idx="${b.index}" title="${escapeHtml(t('删除此文字', 'Delete text'))}" aria-label="${escapeHtml(t('删除', 'Delete'))}">
                ${TRASH_ICON}
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-item-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-item-select'));
        selectTextItem(idx);
      });
    });

    listEl.querySelectorAll('[data-item-act="toggle-hide"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!liveDoc) return;
        const idx = Number(btn.getAttribute('data-item-idx'));
        const b = bindings[idx];
        if (!b || b.current.deleted) return;
        pushUndo();
        b.current.hidden = !b.current.hidden;
        applyBindingToSvgDom(liveDoc, b);
        renderList();
        syncSelectionHighlight();
      });
    });

    listEl.querySelectorAll('[data-item-act="delete"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!liveDoc || !liveSvg) return;
        const idx = Number(btn.getAttribute('data-item-idx'));
        const b = bindings[idx];
        if (!b || b.current.deleted) return;
        pushUndo();
        b.current.deleted = true;
        applyBindingToSvgDom(liveDoc, b);
        syncEmbeddedFontsStyle(liveDoc, liveSvg, bindings);
        if (selectedIdx === idx) {
          const nextVis = visibleBindings()[0];
          selectedIdx = nextVis ? nextVis.index : -1;
        }
        updateSubtitle();
        renderList();
        syncSelectionHighlight();
        renderForm();
      });
    });
  }

  function buildFontOptionsHtml(selectedFont: string): string {
    const importedOpts = sessionEmbeddedFonts.map((f) => {
      const val = `'${f.family}', sans-serif`;
      return `<option value="${escapeHtml(val)}" ${selectedFont === val ? 'selected' : ''}>${escapeHtml(t('本地：', 'Local: ') + f.label)}</option>`;
    });
    const presetOpts = FONT_PRESETS.map(
      (p) =>
        `<option value="${escapeHtml(p.value)}" ${selectedFont === p.value ? 'selected' : ''}>${escapeHtml(en ? p.labelEn : p.labelZh)}</option>`,
    );
    const hasMatch =
      FONT_PRESETS.some((p) => p.value === selectedFont) ||
      sessionEmbeddedFonts.some((f) => `'${f.family}', sans-serif` === selectedFont);
    const customOpt =
      !hasMatch && selectedFont && selectedFont !== '__orig__'
        ? `<option value="${escapeHtml(selectedFont)}" selected>${escapeHtml(selectedFont)}</option>`
        : '';
    return [...presetOpts, ...importedOpts, customOpt].join('');
  }

  function renderForm(): void {
    const binding = bindings[selectedIdx];
    if (!binding || binding.current.deleted) {
      formEl.innerHTML = `<div class="svg-editor-empty">${escapeHtml(t('请从上方列表或左侧预览中选择一条文字', 'Select a text item above or in the preview'))}</div>`;
      return;
    }
    const c = binding.current;
    const origFillIsGradient = isUrlPaint(binding.origStyle.fill || binding.origAttr.fill);
    const origStrokeIsGradient = isUrlPaint(binding.origStyle.stroke || binding.origAttr.stroke);
    const fillBadgeText =
      c.fillMode === 'keep'
        ? origFillIsGradient
          ? t('原渐变（保留）', 'Gradient (kept)')
          : t('原填充（保留）', 'Original (kept)')
        : c.fillMode === 'none'
          ? t('无填充', 'None')
          : c.fillHex;
    const strokeBadgeText =
      c.strokeMode === 'keep'
        ? origStrokeIsGradient
          ? t('原渐变（保留）', 'Gradient (kept)')
          : t('原描边（保留）', 'Original (kept)')
        : c.strokeMode === 'none'
          ? t('无描边', 'None')
          : c.strokeHex;

    formEl.innerHTML = `
      <div class="svg-editor-field">
        <label class="svg-editor-label">${escapeHtml(t('文字内容', 'Text Content'))}</label>
        <textarea class="svg-editor-textarea" rows="3" data-field="text" placeholder="${escapeHtml(t('输入文字...', 'Enter text...'))}">${escapeHtml(c.text)}</textarea>
      </div>

      <div class="svg-editor-field">
        <div class="svg-editor-label-row">
          <label class="svg-editor-label">${escapeHtml(t('字体', 'Font Family'))}</label>
          <button type="button" class="svg-editor-mini-btn" data-act="import-font">${escapeHtml(t('导入本地字体 (.ttf/.otf/.woff2)', 'Import font (.ttf/.otf/.woff2)'))}</button>
          <input type="file" accept=".ttf,.otf,.woff2,.woff" class="svg-editor-hidden-input" data-act="font-file" />
        </div>
        <select class="svg-editor-select" data-field="fontFamily">
          ${buildFontOptionsHtml(c.fontFamily)}
        </select>
      </div>

      <div class="svg-editor-grid-3">
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('字号 (px)', 'Size'))}</label>
          <input type="number" class="svg-editor-input" min="6" max="500" step="1" data-field="fontSize" value="${escapeHtml(c.fontSize)}" />
        </div>
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('字重', 'Weight'))}</label>
          <select class="svg-editor-select" data-field="fontWeight">
            ${['300', '400', '500', '600', '700', '800', '900']
              .map((w) => `<option value="${w}" ${c.fontWeight === w ? 'selected' : ''}>${w}</option>`)
              .join('')}
          </select>
        </div>
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('字距 (px)', 'Tracking'))}</label>
          <input type="number" class="svg-editor-input" min="-30" max="120" step="0.5" data-field="letterSpacing" value="${escapeHtml(c.letterSpacing)}" />
        </div>
      </div>

      <div class="svg-editor-grid-2">
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('对齐方式', 'Align'))}</label>
          <div class="svg-editor-seg-group" role="group" aria-label="${escapeHtml(t('文字对齐', 'Text alignment'))}">
            <button type="button" class="svg-editor-seg-btn ${c.textAnchor === 'start' ? 'is-active' : ''}" data-align="start">${escapeHtml(t('左', 'L'))}</button>
            <button type="button" class="svg-editor-seg-btn ${c.textAnchor === 'middle' ? 'is-active' : ''}" data-align="middle">${escapeHtml(t('中', 'C'))}</button>
            <button type="button" class="svg-editor-seg-btn ${c.textAnchor === 'end' ? 'is-active' : ''}" data-align="end">${escapeHtml(t('右', 'R'))}</button>
          </div>
        </div>
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('旋转 (°)', 'Rotation (°)'))}</label>
          <input type="number" class="svg-editor-input" min="-180" max="180" step="1" data-field="rotation" value="${escapeHtml(String(c.rotation))}" />
        </div>
      </div>

      <div class="svg-editor-grid-2">
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('X 偏移', 'Offset X'))}</label>
          <input type="number" class="svg-editor-input" step="1" data-field="offsetX" value="${escapeHtml(String(c.offsetX))}" />
        </div>
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('Y 偏移', 'Offset Y'))}</label>
          <input type="number" class="svg-editor-input" step="1" data-field="offsetY" value="${escapeHtml(String(c.offsetY))}" />
        </div>
      </div>

      <div class="svg-editor-field">
        <div class="svg-editor-label-row">
          <label class="svg-editor-label">${escapeHtml(t('透明度', 'Opacity'))}</label>
          <span class="svg-editor-range-val" data-svg-ref="opacityReadout">${Math.round(c.opacity)}%</span>
        </div>
        <input type="range" class="svg-editor-range" min="0" max="100" step="1" data-field="opacity" value="${escapeHtml(String(Math.round(c.opacity)))}" />
      </div>

      <div class="svg-editor-grid-2">
        <div class="svg-editor-field">
          <div class="svg-editor-label-row">
            <label class="svg-editor-label">${escapeHtml(t('填充色', 'Fill'))}</label>
            <button type="button" class="svg-editor-link-btn" data-act="reset-fill">${escapeHtml(t('还原原色/渐变', 'Reset'))}</button>
          </div>
          <div class="svg-editor-color-row">
            <input type="color" class="svg-editor-color" data-field="fillHex" value="${escapeHtml(c.fillHex)}" />
            <span class="svg-editor-color-badge ${c.fillMode === 'keep' ? 'is-kept' : ''}" data-svg-ref="fillBadge">${escapeHtml(fillBadgeText)}</span>
          </div>
        </div>
        <div class="svg-editor-field">
          <div class="svg-editor-label-row">
            <label class="svg-editor-label">${escapeHtml(t('描边色', 'Stroke'))}</label>
            <button type="button" class="svg-editor-link-btn" data-act="reset-stroke">${escapeHtml(t('还原原色/渐变', 'Reset'))}</button>
          </div>
          <div class="svg-editor-color-row">
            <input type="color" class="svg-editor-color" data-field="strokeHex" value="${escapeHtml(c.strokeHex)}" />
            <span class="svg-editor-color-badge ${c.strokeMode === 'keep' ? 'is-kept' : ''}" data-svg-ref="strokeBadge">${escapeHtml(strokeBadgeText)}</span>
          </div>
        </div>
      </div>

      <div class="svg-editor-field">
        <label class="svg-editor-label">${escapeHtml(t('描边粗细 (px)', 'Stroke Width'))}</label>
        <input type="number" class="svg-editor-input" min="0" max="60" step="0.5" data-field="strokeWidth" value="${escapeHtml(c.strokeWidth)}" />
      </div>
    `;

    bindFormEvents(binding);
  }

  function updateListRowPreview(binding: EditableTextBinding): void {
    const row = listEl.querySelector(`.svg-editor-item-row[data-item-idx="${binding.index}"] .svg-editor-item-text`);
    if (row) {
      row.textContent = binding.current.text.replace(/\s+/g, ' ').trim() || t('(空)', '(empty)');
    }
  }

  function bindFormEvents(binding: EditableTextBinding): void {
    pendingTextInputDirty = false;

    mountCanvasCustomSelects(formEl);
    const textArea = formEl.querySelector('[data-field="text"]') as HTMLTextAreaElement | null;
    textArea?.addEventListener('focus', () => {
      pendingTextInputDirty = false;
    });
    textArea?.addEventListener('input', () => {
      if (!liveDoc) return;
      if (!pendingTextInputDirty) {
        pushUndo();
        pendingTextInputDirty = true;
      }
      binding.current.text = textArea.value;
      applyBindingToSvgDom(liveDoc, binding);
      updateListRowPreview(binding);
      requestAnimationFrame(() => syncGizmoBox());
    });

    const fontSelect = formEl.querySelector('[data-field="fontFamily"]') as HTMLSelectElement | null;
    fontSelect?.addEventListener('change', () => {
      if (!liveDoc || !liveSvg) return;
      pushUndo();
      binding.current.fontFamily = fontSelect.value;
      applyBindingToSvgDom(liveDoc, binding);
      syncEmbeddedFontsStyle(liveDoc, liveSvg, bindings);
      requestAnimationFrame(() => syncGizmoBox());
    });

    const importBtn = formEl.querySelector('[data-act="import-font"]') as HTMLButtonElement | null;
    const fileInput = formEl.querySelector('[data-act="font-file"]') as HTMLInputElement | null;
    importBtn?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file || !liveDoc || !liveSvg) return;
      try {
        const buf = await file.arrayBuffer();
        const rawLabel = file.name.replace(/\.[a-z0-9]+$/i, '').trim() || 'CustomFont';
        const safeFamily = `SvgUserFont_${rawLabel.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]/g, '_')}_${Date.now().toString(36)}`;
        const face = new FontFace(safeFamily, buf);
        await face.load();
        document.fonts.add(face);
        const { mime, format } = fontFormatFromFileName(file.name);
        const dataUrl = `data:${mime};base64,${arrayBufferToBase64(buf)}`;
        const existIdx = sessionEmbeddedFonts.findIndex(
          (f) => f.label.toLowerCase() === rawLabel.toLowerCase(),
        );
        const fontAsset: EmbeddedFontAsset = { family: safeFamily, label: rawLabel, dataUrl, format };
        if (existIdx >= 0) sessionEmbeddedFonts[existIdx] = fontAsset;
        else sessionEmbeddedFonts.push(fontAsset);

        pushUndo();
        binding.current.fontFamily = `'${safeFamily}', sans-serif`;
        applyBindingToSvgDom(liveDoc, binding);
        syncEmbeddedFontsStyle(liveDoc, liveSvg, bindings);
        renderForm();
        requestAnimationFrame(() => syncGizmoBox());
        options.onNotify?.(t(`已加载本地字体：${rawLabel}`, `Loaded font: ${rawLabel}`));
      } catch (err) {
        options.onNotify?.((err as Error)?.message || t('字体加载失败', 'Failed to load font'));
      } finally {
        fileInput.value = '';
      }
    });

    const wireSimpleField = (fieldName: 'fontSize' | 'fontWeight' | 'letterSpacing' | 'strokeWidth') => {
      const input = formEl.querySelector(`[data-field="${fieldName}"]`) as HTMLInputElement | HTMLSelectElement | null;
      let pushed = false;
      input?.addEventListener('focus', () => { pushed = false; });
      const handler = () => {
        if (!liveDoc || !input) return;
        if (!pushed) {
          pushUndo();
          pushed = true;
        }
        binding.current[fieldName] = input.value;
        applyBindingToSvgDom(liveDoc, binding);
        requestAnimationFrame(() => syncGizmoBox());
      };
      input?.addEventListener('input', handler);
      input?.addEventListener('change', handler);
    };
    wireSimpleField('fontSize');
    wireSimpleField('fontWeight');
    wireSimpleField('letterSpacing');
    wireSimpleField('strokeWidth');

    // 对齐三态按钮（再次点击已激活项则恢复默认 'keep'）
    formEl.querySelectorAll('[data-align]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!liveDoc) return;
        const mode = btn.getAttribute('data-align') as 'start' | 'middle' | 'end';
        pushUndo();
        binding.current.textAnchor = binding.current.textAnchor === mode ? 'keep' : mode;
        applyBindingToSvgDom(liveDoc, binding);
        formEl.querySelectorAll('[data-align]').forEach((el) => {
          el.classList.toggle('is-active', el.getAttribute('data-align') === binding.current.textAnchor);
        });
        requestAnimationFrame(() => syncGizmoBox());
      });
    });

    // 数值轴：offsetX / offsetY / rotation
    (['offsetX', 'offsetY', 'rotation'] as const).forEach((axis) => {
      const input = formEl.querySelector(`[data-field="${axis}"]`) as HTMLInputElement | null;
      let pushed = false;
      input?.addEventListener('focus', () => { pushed = false; });
      const handler = () => {
        if (!liveDoc || !input) return;
        if (!pushed) {
          pushUndo();
          pushed = true;
        }
        const n = Number(input.value);
        if (axis === 'rotation') {
          binding.current.rotation = Number.isFinite(n) ? Math.max(-180, Math.min(180, n)) : 0;
        } else {
          binding.current[axis] = Number.isFinite(n) ? n : 0;
        }
        applyBindingToSvgDom(liveDoc, binding);
        requestAnimationFrame(() => syncGizmoBox());
      };
      input?.addEventListener('input', handler);
      input?.addEventListener('change', handler);
    });

    // 透明度滑块
    const opacitySlider = formEl.querySelector('[data-field="opacity"]') as HTMLInputElement | null;
    const opacityReadout = formEl.querySelector('[data-svg-ref="opacityReadout"]') as HTMLElement | null;
    let opPushed = false;
    opacitySlider?.addEventListener('pointerdown', () => { opPushed = false; });
    opacitySlider?.addEventListener('input', () => {
      if (!liveDoc) return;
      if (!opPushed) {
        pushUndo();
        opPushed = true;
      }
      const n = Math.max(0, Math.min(100, Number(opacitySlider.value) || 0));
      binding.current.opacity = n;
      if (opacityReadout) opacityReadout.textContent = `${Math.round(n)}%`;
      applyBindingToSvgDom(liveDoc, binding);
    });

    const fillPicker = formEl.querySelector('[data-field="fillHex"]') as HTMLInputElement | null;
    const fillBadge = formEl.querySelector('[data-svg-ref="fillBadge"]') as HTMLElement | null;
    let fillPushed = false;
    fillPicker?.addEventListener('pointerdown', () => { fillPushed = false; });
    fillPicker?.addEventListener('input', () => {
      if (!liveDoc) return;
      if (!fillPushed) {
        pushUndo();
        fillPushed = true;
      }
      binding.current.fillMode = 'solid';
      binding.current.fillHex = fillPicker.value;
      if (fillBadge) {
        fillBadge.textContent = fillPicker.value;
        fillBadge.classList.remove('is-kept');
      }
      applyBindingToSvgDom(liveDoc, binding);
    });

    formEl.querySelector('[data-act="reset-fill"]')?.addEventListener('click', () => {
      if (!liveDoc) return;
      pushUndo();
      binding.current.fillMode = binding.initial.fillMode;
      binding.current.fillHex = binding.initial.fillHex;
      applyBindingToSvgDom(liveDoc, binding);
      renderForm();
    });

    const strokePicker = formEl.querySelector('[data-field="strokeHex"]') as HTMLInputElement | null;
    const strokeBadge = formEl.querySelector('[data-svg-ref="strokeBadge"]') as HTMLElement | null;
    let strokePushed = false;
    strokePicker?.addEventListener('pointerdown', () => { strokePushed = false; });
    strokePicker?.addEventListener('input', () => {
      if (!liveDoc) return;
      if (!strokePushed) {
        pushUndo();
        strokePushed = true;
      }
      binding.current.strokeMode = 'solid';
      binding.current.strokeHex = strokePicker.value;
      if (!Number(binding.current.strokeWidth)) {
        binding.current.strokeWidth = '2';
        const swInput = formEl.querySelector('[data-field="strokeWidth"]') as HTMLInputElement | null;
        if (swInput) swInput.value = '2';
      }
      if (strokeBadge) {
        strokeBadge.textContent = strokePicker.value;
        strokeBadge.classList.remove('is-kept');
      }
      applyBindingToSvgDom(liveDoc, binding);
    });

    formEl.querySelector('[data-act="reset-stroke"]')?.addEventListener('click', () => {
      if (!liveDoc) return;
      pushUndo();
      binding.current.strokeMode = binding.initial.strokeMode;
      binding.current.strokeHex = binding.initial.strokeHex;
      binding.current.strokeWidth = binding.initial.strokeWidth;
      applyBindingToSvgDom(liveDoc, binding);
      renderForm();
    });
  }

  function selectTextItem(idx: number): void {
    if (idx < 0 || idx >= bindings.length || bindings[idx]?.current.deleted) {
      selectedIdx = -1;
    } else {
      selectedIdx = idx;
    }
    syncSelectionHighlight();
    renderForm();
  }

  function bindGizmoPointerInteractions(gizmo: HTMLElement): () => void {
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !liveSvg || !liveDoc) return;
      const handleEl = (e.target as Element | null)?.closest?.('[data-gizmo-handle]') as HTMLElement | null;
      const mode = handleEl?.getAttribute('data-gizmo-handle');
      if (!mode) return;
      const binding = bindings[selectedIdx];
      if (!binding || binding.current.hidden || binding.current.deleted) return;

      e.preventDefault();
      e.stopPropagation();

      const vb = readSvgViewBox(liveSvg);
      const svgRect = liveSvg.getBoundingClientRect();
      const scaleX = Math.max(0.01, svgRect.width / Math.max(1, vb.width));
      const scaleY = Math.max(0.01, svgRect.height / Math.max(1, vb.height));
      const gizmoRect = gizmo.getBoundingClientRect();
      const centerX = gizmoRect.left + gizmoRect.width / 2;
      const centerY = gizmoRect.top + gizmoRect.height / 2;

      const startX = e.clientX;
      const startY = e.clientY;
      const startOffsetX = Number(binding.current.offsetX) || 0;
      const startOffsetY = Number(binding.current.offsetY) || 0;
      const startFontSize = Math.max(8, Number(parseNumericLength(binding.current.fontSize, '36')) || 36);
      const startRotation = Number(binding.current.rotation) || 0;
      const startDist = Math.max(12, Math.hypot(startX - centerX, startY - centerY));
      const startAngle = Math.atan2(startY - centerY, startX - centerX) * (180 / Math.PI);
      let dragUndoPushed = false;

      const onPointerMove = (ev: PointerEvent) => {
        if (!liveDoc) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!dragUndoPushed && (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)) {
          pushUndo();
          dragUndoPushed = true;
        }
        if (!dragUndoPushed) return;

        if (mode === 'move') {
          const nextX = Number((startOffsetX + dx / scaleX).toFixed(1));
          const nextY = Number((startOffsetY + dy / scaleY).toFixed(1));
          binding.current.offsetX = nextX;
          binding.current.offsetY = nextY;
          const xInput = formEl.querySelector('[data-field="offsetX"]') as HTMLInputElement | null;
          const yInput = formEl.querySelector('[data-field="offsetY"]') as HTMLInputElement | null;
          if (xInput) xInput.value = String(nextX);
          if (yInput) yInput.value = String(nextY);
        } else if (mode === 'nw' || mode === 'ne' || mode === 'sw' || mode === 'se') {
          const curDist = Math.max(6, Math.hypot(ev.clientX - centerX, ev.clientY - centerY));
          const ratio = curDist / startDist;
          const nextSize = Math.round(Math.max(8, Math.min(500, startFontSize * ratio)));
          binding.current.fontSize = String(nextSize);
          const sizeInput = formEl.querySelector('[data-field="fontSize"]') as HTMLInputElement | null;
          if (sizeInput) sizeInput.value = String(nextSize);
        } else if (mode === 'rotate') {
          const curAngle = Math.atan2(ev.clientY - centerY, ev.clientX - centerX) * (180 / Math.PI);
          const delta = curAngle - startAngle;
          let nextRot = (((startRotation + delta + 180) % 360) + 360) % 360 - 180;
          nextRot = ev.shiftKey ? Math.round(nextRot / 15) * 15 : Math.round(nextRot);
          if (nextRot === 180 || nextRot === -180) nextRot = 180;
          binding.current.rotation = nextRot;
          const rotInput = formEl.querySelector('[data-field="rotation"]') as HTMLInputElement | null;
          if (rotInput) rotInput.value = String(nextRot);
        }

        applyBindingToSvgDom(liveDoc, binding);
        syncGizmoBox();
      };

      const stopDrag = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', stopDrag);
        window.removeEventListener('pointercancel', stopDrag);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', stopDrag);
      window.addEventListener('pointercancel', stopDrag);
    };

    gizmo.addEventListener('pointerdown', onPointerDown);
    return () => gizmo.removeEventListener('pointerdown', onPointerDown);
  }

  // 新增文字节点
  addTextBtn.addEventListener('click', () => {
    if (!liveDoc || !liveSvg || busy) return;
    const vb = readSvgViewBox(liveSvg);
    const shortSide = Math.min(vb.width, vb.height);
    const defaultSize = Math.round(Math.max(18, Math.min(180, shortSide * 0.08)));
    const strokeW = String(Number(Math.max(1, defaultSize * 0.06).toFixed(1)));
    const cx = Number((vb.x + vb.width / 2).toFixed(1));
    const cy = Number((vb.y + vb.height / 2).toFixed(1));
    const defaultLabel = t('新文字', 'New Text');

    const newEl = liveDoc.createElementNS(SVG_NS, 'text');
    const newIdx = bindings.length;
    newEl.setAttribute('data-svg-editor-idx', String(newIdx));
    newEl.setAttribute('data-svg-editor-added', '1');
    newEl.setAttribute('x', String(cx));
    newEl.setAttribute('y', String(cy));
    newEl.setAttribute('text-anchor', 'middle');
    newEl.setAttribute('dominant-baseline', 'middle');
    newEl.setAttribute('font-family', "'PingFang SC', 'Microsoft YaHei', sans-serif");
    newEl.setAttribute('font-size', String(defaultSize));
    newEl.setAttribute('font-weight', '700');
    newEl.setAttribute('fill', '#ffffff');
    newEl.setAttribute('stroke', '#111827');
    newEl.setAttribute('stroke-width', strokeW);
    newEl.setAttribute('paint-order', 'stroke fill');
    newEl.textContent = defaultLabel;
    liveSvg.appendChild(newEl);

    const { pivotX, pivotY } = computeTransformPivot(newEl, vb);
    const baseSnap: TextItemSnapshot = {
      text: defaultLabel,
      fontFamily: '__orig__',
      fontSize: String(defaultSize),
      fontWeight: '700',
      letterSpacing: '0',
      offsetX: 0,
      offsetY: 0,
      rotation: 0,
      textAnchor: 'middle',
      opacity: 100,
      hidden: false,
      deleted: true,
      fillMode: 'solid',
      fillHex: '#ffffff',
      strokeMode: 'solid',
      strokeHex: '#111827',
      strokeWidth: strokeW,
    };

    const newBinding: EditableTextBinding = {
      index: newIdx,
      kind: 'text',
      isAdded: true,
      el: newEl,
      transformHost: newEl,
      styleHost: newEl,
      pivotX,
      pivotY,
      initial: { ...baseSnap, deleted: true },
      origAttr: {
        fontFamily: "'PingFang SC', 'Microsoft YaHei', sans-serif",
        fontSize: String(defaultSize),
        fontWeight: '700',
        letterSpacing: null,
        textAnchor: 'middle',
        opacity: null,
        display: null,
        fill: '#ffffff',
        stroke: '#111827',
        strokeWidth: strokeW,
        transform: null,
        dx: null,
        dy: null,
      },
      origStyle: {
        fontFamily: '',
        fontSize: '',
        fontWeight: '',
        letterSpacing: '',
        textAnchor: '',
        opacity: '',
        display: '',
        fill: '',
        stroke: '',
        strokeWidth: '',
      },
      current: { ...baseSnap, deleted: true },
    };

    bindings.push(newBinding);
    pushUndo();
    newBinding.current.deleted = false;
    applyBindingToSvgDom(liveDoc, newBinding);

    selectedIdx = newIdx;
    updateSubtitle();
    renderList();
    syncSelectionHighlight();
    renderForm();
    resetAllBtn.disabled = false;
    requestAnimationFrame(() => syncGizmoBox());
  });

  undoBtn.addEventListener('click', performUndo);
  redoBtn.addEventListener('click', performRedo);

  resetAllBtn.addEventListener('click', () => {
    if (!liveDoc || !liveSvg || !bindings.length) return;
    pushUndo();
    bindings.forEach((b) => {
      b.current = { ...b.initial };
      applyBindingToSvgDom(liveDoc!, b);
    });
    syncEmbeddedFontsStyle(liveDoc, liveSvg, bindings);
    const nextVis = visibleBindings()[0];
    selectedIdx = nextVis ? nextVis.index : -1;
    updateSubtitle();
    renderList();
    syncSelectionHighlight();
    renderForm();
    requestAnimationFrame(() => syncGizmoBox());
  });

  function setActionsBusy(nextBusy: boolean, label?: string): void {
    busy = nextBusy;
    [dlSvgBtn, dlPngBtn, saveCanvasBtn, resetAllBtn, addTextBtn].forEach((b) => {
      b.disabled = nextBusy || !liveSvg;
    });
    syncHistoryButtons();
    if (nextBusy && label) {
      saveCanvasBtn.textContent = label;
    } else {
      saveCanvasBtn.textContent = t('保存到画布', 'Save to Canvas');
    }
  }

  dlSvgBtn.addEventListener('click', () => {
    if (!liveSvg || busy) return;
    const clean = cloneCleanSvgForExport(liveSvg, usedSessionFontsForBindings(bindings));
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clean)}`;
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    triggerBrowserDownload(blob, `${sanitizeBaseName(options.title)}-edited.svg`);
  });

  dlPngBtn.addEventListener('click', async () => {
    if (!liveSvg || busy) return;
    setActionsBusy(true, t('正在导出...', 'Exporting...'));
    try {
      const { blob } = await rasterizeSvgToPngBlob(liveSvg, usedSessionFontsForBindings(bindings));
      triggerBrowserDownload(blob, `${sanitizeBaseName(options.title)}-edited.png`);
    } catch (err) {
      options.onNotify?.((err as Error)?.message || t('导出 PNG 失败', 'PNG export failed'));
    } finally {
      setActionsBusy(false);
    }
  });

  saveCanvasBtn.addEventListener('click', async () => {
    if (!liveSvg || busy) return;
    setActionsBusy(true, t('保存中...', 'Saving...'));
    try {
      const { blob: pngBlob, width, height, svgText } = await rasterizeSvgToPngBlob(
        liveSvg,
        usedSessionFontsForBindings(bindings),
      );
      const baseName = sanitizeBaseName(options.title);
      const svgFile = new File([svgText], `${baseName}-edited.svg`, { type: 'image/svg+xml' });
      const pngFile = new File([pngBlob], `${baseName}-edited.png`, { type: 'image/png' });
      const uploaded = await options.uploadFiles([svgFile, pngFile]);
      const svgRes = uploaded.find((u) => /\.svg(?:[?#]|$)/i.test(String(u?.url || '')) || /svg/i.test(String(u?.name || '')));
      const pngRes = uploaded.find((u) => u !== svgRes) || uploaded[1];
      if (!svgRes?.url || !pngRes?.url) {
        throw new Error(t('上传 SVG 或 PNG 失败', 'Failed to upload edited SVG/PNG'));
      }
      await options.onSaveToCanvas({
        pngUrl: pngRes.url,
        svgUrl: svgRes.url,
        width,
        height,
        name: `${baseName}-edited.png`,
      });
      closeModal();
    } catch (err) {
      options.onNotify?.((err as Error)?.message || t('保存到画布失败', 'Failed to save to canvas'));
      setActionsBusy(false);
    }
  });

  // 加载并解析 SVG
  try {
    const res = await fetch(svgUrl, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawMarkup = await res.text();
    if (closed) return;

    const cleanMarkup = sanitizeSvgMarkup(rawMarkup);
    const parsed = new DOMParser().parseFromString(cleanMarkup, 'image/svg+xml');
    const parseErr = parsed.querySelector('parsererror');
    const parsedSvg = parsed.documentElement;
    if (parseErr || !parsedSvg || parsedSvg.tagName.toLowerCase() !== 'svg') {
      throw new Error(t('SVG 文件解析失败', 'Failed to parse SVG document'));
    }

    const adopted = document.importNode(parsedSvg, true) as unknown as SVGSVGElement;
    liveDoc = document;
    liveSvg = adopted;

    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'svg-editor-canvas-wrap';
    canvasWrap.setAttribute('data-svg-ref', 'canvasWrap');

    const gizmo = document.createElement('div');
    gizmo.className = 'svg-editor-gizmo';
    gizmo.setAttribute('data-svg-ref', 'gizmo');
    gizmo.hidden = true;
    gizmo.innerHTML = `
      <div class="svg-editor-gizmo-rot-stem"></div>
      <button type="button" class="svg-editor-gizmo-rotate" data-gizmo-handle="rotate" title="${escapeHtml(t('拖动旋转（按住 Shift 吸附 15°）', 'Drag to rotate (Shift snaps 15°)'))}" aria-label="${escapeHtml(t('旋转', 'Rotate'))}"></button>
      <div class="svg-editor-gizmo-box" data-gizmo-handle="move">
        <span class="svg-editor-gizmo-handle is-nw" data-gizmo-handle="nw"></span>
        <span class="svg-editor-gizmo-handle is-ne" data-gizmo-handle="ne"></span>
        <span class="svg-editor-gizmo-handle is-sw" data-gizmo-handle="sw"></span>
        <span class="svg-editor-gizmo-handle is-se" data-gizmo-handle="se"></span>
      </div>
    `;

    canvasWrap.appendChild(adopted);
    canvasWrap.appendChild(gizmo);
    stageEl.innerHTML = '';
    stageEl.appendChild(canvasWrap);
    canvasWrapEl = canvasWrap;
    gizmoEl = gizmo;
    cleanupDragListeners = bindGizmoPointerInteractions(gizmo);

    const vb = readSvgViewBox(adopted);

    // 提取可编辑文本条目（支持 <textPath>、叶子 <tspan>、纯 <text>）
    const extracted: Array<{ kind: EditableTextBinding['kind']; el: Element; transformHost: Element; styleHost: Element }> = [];
    Array.from(adopted.querySelectorAll('text')).forEach((textEl) => {
      const textPaths = Array.from(textEl.querySelectorAll('textPath')).filter(
        (tp) => (tp.textContent || '').trim().length > 0,
      );
      if (textPaths.length > 0) {
        textPaths.forEach((tp) => {
          extracted.push({ kind: 'textPath', el: tp, transformHost: textEl, styleHost: tp });
        });
        return;
      }
      const allTspans = Array.from(textEl.querySelectorAll('tspan'));
      if (allTspans.length > 0) {
        const leafTspans = allTspans.filter(
          (sp) => sp.querySelectorAll('tspan').length === 0 && (sp.textContent || '').trim().length > 0,
        );
        leafTspans.forEach((sp) => {
          extracted.push({ kind: 'tspan', el: sp, transformHost: textEl, styleHost: sp });
        });
        return;
      }
      if ((textEl.textContent || '').trim().length > 0) {
        extracted.push({ kind: 'text', el: textEl, transformHost: textEl, styleHost: textEl });
      }
    });

    bindings = extracted.map((item, idx) => {
      const { el, styleHost, transformHost, kind } = item;
      el.setAttribute('data-svg-editor-idx', String(idx));
      const inlineStyle = (styleHost as unknown as SVGElement).style;
      const targetVisEl = kind === 'textPath' ? transformHost : el;
      const visInlineStyle = (targetVisEl as unknown as SVGElement).style;
      const computed = window.getComputedStyle(styleHost);

      const origAttr = {
        fontFamily: styleHost.getAttribute('font-family'),
        fontSize: styleHost.getAttribute('font-size'),
        fontWeight: styleHost.getAttribute('font-weight'),
        letterSpacing: styleHost.getAttribute('letter-spacing'),
        textAnchor: styleHost.getAttribute('text-anchor'),
        opacity: styleHost.getAttribute('opacity'),
        display: targetVisEl.getAttribute('display'),
        fill: styleHost.getAttribute('fill'),
        stroke: styleHost.getAttribute('stroke'),
        strokeWidth: styleHost.getAttribute('stroke-width'),
        transform: transformHost.getAttribute('transform'),
        dx: el.getAttribute('dx'),
        dy: el.getAttribute('dy'),
      };
      const origStyle = {
        fontFamily: inlineStyle?.fontFamily || '',
        fontSize: inlineStyle?.fontSize || '',
        fontWeight: inlineStyle?.fontWeight || '',
        letterSpacing: inlineStyle?.letterSpacing || '',
        textAnchor: inlineStyle?.textAnchor || '',
        opacity: inlineStyle?.opacity || '',
        display: visInlineStyle?.display || '',
        fill: inlineStyle?.fill || '',
        stroke: inlineStyle?.stroke || '',
        strokeWidth: inlineStyle?.strokeWidth || '',
      };

      const fillSpec = readPaintSpec(origAttr.fill, origStyle.fill, computed.fill, '#ffffff', false);
      const strokeSpec = readPaintSpec(origAttr.stroke, origStyle.stroke, computed.stroke, '#000000', true);
      const rawFontWeight = String(origStyle.fontWeight || origAttr.fontWeight || computed.fontWeight || '700');
      const normalizedWeight =
        rawFontWeight === 'bold'
          ? '700'
          : rawFontWeight === 'normal'
            ? '400'
            : ['300', '400', '500', '600', '700', '800', '900'].includes(rawFontWeight)
              ? rawFontWeight
              : '700';

      const rawAnchor = String(origStyle.textAnchor || origAttr.textAnchor || '').trim().toLowerCase();
      const textAnchor: SvgTextAnchorMode =
        rawAnchor === 'start' || rawAnchor === 'middle' || rawAnchor === 'end' ? rawAnchor : 'keep';

      const rawOpacity = parseFloat(String(origStyle.opacity || origAttr.opacity || computed.opacity || '1'));
      const opacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(100, Math.round(rawOpacity * 100))) : 100;

      const { pivotX, pivotY } = computeTransformPivot(transformHost, vb);

      const initial: TextItemSnapshot = {
        text: readSvgTextContent(el),
        fontFamily: '__orig__',
        fontSize: parseNumericLength(origStyle.fontSize || origAttr.fontSize || computed.fontSize, '36'),
        fontWeight: normalizedWeight,
        letterSpacing: parseNumericLength(origStyle.letterSpacing || origAttr.letterSpacing || computed.letterSpacing, '0'),
        offsetX: 0,
        offsetY: 0,
        rotation: 0,
        textAnchor,
        opacity,
        hidden: false,
        deleted: false,
        fillMode: fillSpec.mode,
        fillHex: fillSpec.hex,
        strokeMode: strokeSpec.mode,
        strokeHex: strokeSpec.hex,
        strokeWidth: parseNumericLength(origStyle.strokeWidth || origAttr.strokeWidth || computed.strokeWidth, '0'),
      };

      return {
        index: idx,
        kind,
        isAdded: false,
        el,
        transformHost,
        styleHost,
        pivotX,
        pivotY,
        initial: { ...initial },
        origAttr,
        origStyle,
        current: { ...initial },
      };
    });

    // 预览点击文字即选中
    adopted.addEventListener('click', (ev) => {
      const target = (ev.target as Element | null)?.closest?.('[data-svg-editor-idx]');
      if (!target) return;
      const idx = Number(target.getAttribute('data-svg-editor-idx'));
      if (Number.isFinite(idx)) selectTextItem(idx);
    });

    updateSubtitle();
    applyZoom();
    renderList();
    selectTextItem(bindings.length > 0 ? 0 : -1);
    setActionsBusy(false);
    resetAllBtn.disabled = bindings.length === 0;
  } catch (err) {
    if (closed) return;
    subtitleEl.textContent = t('加载失败', 'Load failed');
    stageEl.innerHTML = `<div class="svg-editor-error">${escapeHtml((err as Error)?.message || t('加载 SVG 失败', 'Failed to load SVG'))}</div>`;
    renderList();
    renderForm();
  }
}
