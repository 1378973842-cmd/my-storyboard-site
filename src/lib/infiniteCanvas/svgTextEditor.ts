/**
 * 轻量 SVG 活文字编辑器（Batch K3）：
 * - 提供纯函数 `sanitizeSvgMarkup`（安全清洗脚本与内联事件，完整保留滤镜/渐变/文字节点，可在 Node 单测）
 * - 提供 `openSvgTextEditorModal` 居中玻璃弹窗：左预览+缩放+点选，右列表+属性/字体/颜色微调，底部落盘与导出
 */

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

interface TextItemSnapshot {
  text: string;
  fontFamily: string; // '__orig__' 表示保持原字体
  fontSize: string;
  fontWeight: string;
  letterSpacing: string;
  offsetX: number;
  offsetY: number;
  fillMode: PaintSpec['mode'];
  fillHex: string;
  strokeMode: PaintSpec['mode'];
  strokeHex: string;
  strokeWidth: string;
}

interface EditableTextBinding {
  index: number;
  kind: 'text' | 'tspan' | 'textPath';
  el: Element; // <text> | <tspan> | <textPath>
  transformHost: Element; // 对 textPath 而言是其父 <text>
  styleHost: Element;
  initial: TextItemSnapshot;
  origAttr: {
    fontFamily: string | null;
    fontSize: string | null;
    fontWeight: string | null;
    letterSpacing: string | null;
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
    fill: string;
    stroke: string;
    strokeWidth: string;
  };
  current: TextItemSnapshot;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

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
  // 1) 移除 <script>...</script> 区块及自闭合/孤立 <script> 标签
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<script\b[^>]*\/?>/gi, '');
  // 2) 移除标签内部内联 on* 事件属性（onclick, onload, onmouseover 等）
  out = out.replace(
    /(<[a-zA-Z0-9:_-]+(?:\s+[^<>]*?)?)\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi,
    (_m, prefix: string) => prefix,
  );
  // 循环一次以防同一标签含多个连续 on* 事件属性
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
  // 3) 剥离 href / xlink:href 中的 javascript: 协议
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

  // 5) 填充色（仅在用户主动选色时覆写渐变/原值）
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

  // 6) 描边色与描边宽度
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

  // 7) 位置微调（不破坏原有 transform）
  const ox = Number(current.offsetX) || 0;
  const oy = Number(current.offsetY) || 0;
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
  } else {
    if (ox === 0 && oy === 0) {
      if (origAttr.transform !== null) transformHost.setAttribute('transform', origAttr.transform);
      else transformHost.removeAttribute('transform');
    } else {
      const prefix = `translate(${Number(ox.toFixed(2))}, ${Number(oy.toFixed(2))})`;
      transformHost.setAttribute(
        'transform',
        origAttr.transform ? `${prefix} ${origAttr.transform}` : prefix,
      );
    }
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

  clone.querySelectorAll('[data-svg-editor-idx]').forEach((node) => {
    node.removeAttribute('data-svg-editor-idx');
  });
  clone.querySelectorAll('[data-svg-editor-selected]').forEach((node) => {
    node.removeAttribute('data-svg-editor-selected');
  });
  clone.querySelectorAll('.is-svg-editor-selected').forEach((node) => {
    node.classList.remove('is-svg-editor-selected');
  });

  // 将导入的本地字体以内联 @font-face 注入 <defs><style data-svg-editor-fonts="1">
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
  // 至少 1:1 原 viewBox 像素，且最长边不低于 1024px（上限 4096px 保护内存）
  let scale = maxViewSide < 1024 ? 1024 / maxViewSide : 1;
  if (maxViewSide * scale > 4096) {
    scale = 4096 / maxViewSide;
  }
  const outW = Math.max(1, Math.round(vb.width * scale));
  const outH = Math.max(1, Math.round(vb.height * scale));

  // 保存与下载的 SVG 保留干净尺寸
  const serializer = new XMLSerializer();
  const svgXml = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(clone)}`;

  // 栅格化用的副本需要显式 width/height 并内联相对图片 URL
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

export async function openSvgTextEditorModal(options: OpenSvgTextEditorOptions): Promise<void> {
  const en = options.lang === 'en';
  const t = (zh: string, enStr: string) => (en ? enStr : zh);
  const svgUrl = String(options.svgUrl || '').trim();
  if (!svgUrl) {
    options.onNotify?.(t('未找到可编辑的 SVG 文件', 'No editable SVG found'));
    return;
  }

  // 防重复打开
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
        <div class="svg-editor-subtitle">${escapeHtml(options.title || t('实时改字并保留渐变/阴影/路径效果', 'Edit text live while preserving gradients, filters & paths'))}</div>
      </div>
      <div class="svg-editor-head-actions">
        <button type="button" class="svg-editor-ghost-btn" data-svg-act="undo" disabled>${escapeHtml(t('撤销', 'Undo'))}</button>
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
          <span class="svg-editor-count" data-svg-ref="count">0</span>
        </div>
        <div class="svg-editor-list" data-svg-ref="list"></div>
        <div class="svg-editor-form" data-svg-ref="form"></div>
      </div>
    </div>
    <div class="svg-editor-foot">
      <div class="svg-editor-foot-hint" data-svg-ref="hint">${escapeHtml(t('提示：点击左侧任意文字可直接选中；保存到画布将在原图右侧生成高清图文节点', 'Tip: Click any text on the left to select; saving spawns a connected HD node on canvas'))}</div>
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
  const zoomReadoutEl = panel.querySelector('[data-svg-ref="zoomReadout"]') as HTMLElement;
  const undoBtn = panel.querySelector('[data-svg-act="undo"]') as HTMLButtonElement;
  const resetAllBtn = panel.querySelector('[data-svg-act="reset-all"]') as HTMLButtonElement;
  const dlSvgBtn = panel.querySelector('[data-svg-act="download-svg"]') as HTMLButtonElement;
  const dlPngBtn = panel.querySelector('[data-svg-act="download-png"]') as HTMLButtonElement;
  const saveCanvasBtn = panel.querySelector('[data-svg-act="save-canvas"]') as HTMLButtonElement;

  let closed = false;
  let busy = false;
  let liveSvg: SVGSVGElement | null = null;
  let liveDoc: Document | null = null;
  let bindings: EditableTextBinding[] = [];
  let selectedIdx = -1;
  let zoomMode: 'fit' | number = 'fit';
  const embeddedFonts: EmbeddedFontAsset[] = [];
  const undoStack: TextItemSnapshot[][] = [];
  let pendingTextInputDirty = false;

  const stopEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) {
      e.stopPropagation();
      closeModal();
    }
  };
  document.addEventListener('keydown', stopEsc, true);

  function closeModal(): void {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', stopEsc, true);
    backdrop.remove();
  }

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !busy) closeModal();
  });
  panel.querySelector('[data-svg-act="close"]')?.addEventListener('click', () => {
    if (!busy) closeModal();
  });

  function snapshotAll(): TextItemSnapshot[] {
    return bindings.map((b) => ({ ...b.current }));
  }

  function pushUndo(): void {
    if (!bindings.length) return;
    undoStack.push(snapshotAll());
    if (undoStack.length > 40) undoStack.shift();
    undoBtn.disabled = undoStack.length === 0;
  }

  function applyZoom(): void {
    if (!liveSvg) return;
    const vb = readSvgViewBox(liveSvg);
    let scale = 1;
    if (zoomMode === 'fit') {
      const availW = Math.max(200, stageEl.clientWidth - 36);
      const availH = Math.max(200, stageEl.clientHeight - 36);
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
      const isSel = idx === selectedIdx;
      node.toggleAttribute('data-svg-editor-selected', isSel);
      node.classList.toggle('is-svg-editor-selected', isSel);
    });
    listEl.querySelectorAll('.svg-editor-item').forEach((row) => {
      const idx = Number(row.getAttribute('data-item-idx'));
      row.classList.toggle('is-active', idx === selectedIdx);
    });
  }

  function renderList(): void {
    countEl.textContent = String(bindings.length);
    if (!bindings.length) {
      listEl.innerHTML = `<div class="svg-editor-empty">${escapeHtml(t('未检测到可编辑的 SVG 文字节点', 'No editable SVG text nodes detected'))}</div>`;
      return;
    }
    listEl.innerHTML = bindings
      .map((b) => {
        const kindTag = b.kind === 'textPath' ? 'Path' : b.kind === 'tspan' ? 'Span' : 'Text';
        const preview = b.current.text.replace(/\s+/g, ' ').trim() || t('(空)', '(empty)');
        return `
          <button type="button" class="svg-editor-item ${b.index === selectedIdx ? 'is-active' : ''}" data-item-idx="${b.index}">
            <span class="svg-editor-item-num">${b.index + 1}</span>
            <span class="svg-editor-item-text">${escapeHtml(preview)}</span>
            <span class="svg-editor-item-tag">${kindTag}</span>
          </button>
        `;
      })
      .join('');

    listEl.querySelectorAll('.svg-editor-item').forEach((row) => {
      row.addEventListener('click', () => {
        const idx = Number(row.getAttribute('data-item-idx'));
        selectTextItem(idx);
      });
    });
  }

  function buildFontOptionsHtml(selectedFont: string): string {
    const importedOpts = embeddedFonts.map((f) => {
      const val = `'${f.family}', sans-serif`;
      return `<option value="${escapeHtml(val)}" ${selectedFont === val ? 'selected' : ''}>${escapeHtml(t('本地：', 'Local: ') + f.label)}</option>`;
    });
    const presetOpts = FONT_PRESETS.map(
      (p) =>
        `<option value="${escapeHtml(p.value)}" ${selectedFont === p.value ? 'selected' : ''}>${escapeHtml(en ? p.labelEn : p.labelZh)}</option>`,
    );
    const hasMatch =
      FONT_PRESETS.some((p) => p.value === selectedFont) ||
      embeddedFonts.some((f) => `'${f.family}', sans-serif` === selectedFont);
    const customOpt =
      !hasMatch && selectedFont && selectedFont !== '__orig__'
        ? `<option value="${escapeHtml(selectedFont)}" selected>${escapeHtml(selectedFont)}</option>`
        : '';
    return [...presetOpts, ...importedOpts, customOpt].join('');
  }

  function renderForm(): void {
    const binding = bindings[selectedIdx];
    if (!binding) {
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
          <label class="svg-editor-label">${escapeHtml(t('X 偏移', 'Offset X'))}</label>
          <input type="number" class="svg-editor-input" step="1" data-field="offsetX" value="${escapeHtml(String(c.offsetX))}" />
        </div>
        <div class="svg-editor-field">
          <label class="svg-editor-label">${escapeHtml(t('Y 偏移', 'Offset Y'))}</label>
          <input type="number" class="svg-editor-input" step="1" data-field="offsetY" value="${escapeHtml(String(c.offsetY))}" />
        </div>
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
    const row = listEl.querySelector(`.svg-editor-item[data-item-idx="${binding.index}"] .svg-editor-item-text`);
    if (row) {
      row.textContent = binding.current.text.replace(/\s+/g, ' ').trim() || t('(空)', '(empty)');
    }
  }

  function bindFormEvents(binding: EditableTextBinding): void {
    pendingTextInputDirty = false;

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
    });

    const fontSelect = formEl.querySelector('[data-field="fontFamily"]') as HTMLSelectElement | null;
    fontSelect?.addEventListener('change', () => {
      if (!liveDoc) return;
      pushUndo();
      binding.current.fontFamily = fontSelect.value;
      applyBindingToSvgDom(liveDoc, binding);
    });

    const importBtn = formEl.querySelector('[data-act="import-font"]') as HTMLButtonElement | null;
    const fileInput = formEl.querySelector('[data-act="font-file"]') as HTMLInputElement | null;
    importBtn?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file || !liveDoc) return;
      try {
        const buf = await file.arrayBuffer();
        const rawLabel = file.name.replace(/\.[a-z0-9]+$/i, '').trim() || 'CustomFont';
        const safeFamily = `SvgUserFont_${rawLabel.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]/g, '_')}_${Date.now().toString(36)}`;
        const face = new FontFace(safeFamily, buf);
        await face.load();
        document.fonts.add(face);
        const { mime, format } = fontFormatFromFileName(file.name);
        const dataUrl = `data:${mime};base64,${arrayBufferToBase64(buf)}`;
        embeddedFonts.push({ family: safeFamily, label: rawLabel, dataUrl, format });

        // 实时写入当前内联 <svg>，立刻生效并能导出
        if (liveSvg) {
          let defs = liveSvg.querySelector('defs');
          if (!defs) {
            defs = liveDoc.createElementNS(SVG_NS, 'defs');
            liveSvg.insertBefore(defs, liveSvg.firstChild);
          }
          let styleEl = defs.querySelector('style[data-svg-editor-fonts="1"]') as SVGStyleElement | null;
          if (!styleEl) {
            styleEl = liveDoc.createElementNS(SVG_NS, 'style') as SVGStyleElement;
            styleEl.setAttribute('data-svg-editor-fonts', '1');
            styleEl.setAttribute('type', 'text/css');
            defs.appendChild(styleEl);
          }
          styleEl.textContent = embeddedFonts
            .map((f) => `@font-face { font-family: '${f.family}'; src: url('${f.dataUrl}') format('${f.format}'); }`)
            .join('\n');
        }

        pushUndo();
        binding.current.fontFamily = `'${safeFamily}', sans-serif`;
        applyBindingToSvgDom(liveDoc, binding);
        renderForm();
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
      };
      input?.addEventListener('input', handler);
      input?.addEventListener('change', handler);
    };
    wireSimpleField('fontSize');
    wireSimpleField('fontWeight');
    wireSimpleField('letterSpacing');
    wireSimpleField('strokeWidth');

    (['offsetX', 'offsetY'] as const).forEach((axis) => {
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
        binding.current[axis] = Number.isFinite(n) ? n : 0;
        applyBindingToSvgDom(liveDoc, binding);
      };
      input?.addEventListener('input', handler);
      input?.addEventListener('change', handler);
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
    if (idx < 0 || idx >= bindings.length) {
      selectedIdx = -1;
    } else {
      selectedIdx = idx;
    }
    syncSelectionHighlight();
    renderForm();
  }

  undoBtn.addEventListener('click', () => {
    if (!liveDoc || undoStack.length === 0) return;
    const snap = undoStack.pop()!;
    bindings.forEach((b, i) => {
      if (snap[i]) {
        b.current = { ...snap[i] };
        applyBindingToSvgDom(liveDoc!, b);
      }
    });
    undoBtn.disabled = undoStack.length === 0;
    renderList();
    renderForm();
  });

  resetAllBtn.addEventListener('click', () => {
    if (!liveDoc || !bindings.length) return;
    pushUndo();
    bindings.forEach((b) => {
      b.current = { ...b.initial };
      applyBindingToSvgDom(liveDoc!, b);
    });
    renderList();
    renderForm();
  });

  function setActionsBusy(nextBusy: boolean, label?: string): void {
    busy = nextBusy;
    [dlSvgBtn, dlPngBtn, saveCanvasBtn, resetAllBtn].forEach((b) => {
      b.disabled = nextBusy || !liveSvg;
    });
    undoBtn.disabled = nextBusy || undoStack.length === 0;
    if (nextBusy && label) {
      saveCanvasBtn.textContent = label;
    } else {
      saveCanvasBtn.textContent = t('保存到画布', 'Save to Canvas');
    }
  }

  dlSvgBtn.addEventListener('click', () => {
    if (!liveSvg || busy) return;
    const clean = cloneCleanSvgForExport(liveSvg, embeddedFonts);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clean)}`;
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    triggerBrowserDownload(blob, `${sanitizeBaseName(options.title)}-edited.svg`);
  });

  dlPngBtn.addEventListener('click', async () => {
    if (!liveSvg || busy) return;
    setActionsBusy(true, t('正在导出...', 'Exporting...'));
    try {
      const { blob } = await rasterizeSvgToPngBlob(liveSvg, embeddedFonts);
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
      const { blob: pngBlob, width, height, svgText } = await rasterizeSvgToPngBlob(liveSvg, embeddedFonts);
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
    stageEl.innerHTML = '';
    stageEl.appendChild(adopted);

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
      const computed = window.getComputedStyle(styleHost);

      const origAttr = {
        fontFamily: styleHost.getAttribute('font-family'),
        fontSize: styleHost.getAttribute('font-size'),
        fontWeight: styleHost.getAttribute('font-weight'),
        letterSpacing: styleHost.getAttribute('letter-spacing'),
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

      const initial: TextItemSnapshot = {
        text: readSvgTextContent(el),
        fontFamily: '__orig__',
        fontSize: parseNumericLength(origStyle.fontSize || origAttr.fontSize || computed.fontSize, '36'),
        fontWeight: normalizedWeight,
        letterSpacing: parseNumericLength(origStyle.letterSpacing || origAttr.letterSpacing || computed.letterSpacing, '0'),
        offsetX: 0,
        offsetY: 0,
        fillMode: fillSpec.mode,
        fillHex: fillSpec.hex,
        strokeMode: strokeSpec.mode,
        strokeHex: strokeSpec.hex,
        strokeWidth: parseNumericLength(origStyle.strokeWidth || origAttr.strokeWidth || computed.strokeWidth, '0'),
      };

      return {
        index: idx,
        kind,
        el,
        transformHost,
        styleHost,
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

    requestAnimationFrame(() => applyZoom());
    renderList();
    selectTextItem(bindings.length > 0 ? 0 : -1);
    setActionsBusy(false);
    resetAllBtn.disabled = bindings.length === 0;
  } catch (err) {
    if (closed) return;
    stageEl.innerHTML = `<div class="svg-editor-error">${escapeHtml((err as Error)?.message || t('加载 SVG 失败', 'Failed to load SVG'))}</div>`;
    renderList();
    renderForm();
  }
}
