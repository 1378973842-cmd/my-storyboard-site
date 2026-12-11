/**
 * 画布「AI 图层拆分」前端模块：图层容器节点（layerGroup）的渲染 / 交互 / 本地零成本合并导出。
 *
 * 只做纯 DOM 与几何计算，不直接持有画布状态：
 * 节点数据的读写、保存、上传、生成新图片节点都通过 host 回调交给 canvasEngine。
 */

export const LAYER_GROUP_TYPE = 'layerGroup';

/** 面板宽度 / 舞台内边距 / 底部操作条高度 */
export const LG_PANEL_W = 256;
export const LG_STAGE_PAD = 16;
export const LG_FOOTER_H = 52;
export const LG_CANVAS_MAX_W = 560;
export const LG_CANVAS_MIN_W = 300;

export type BoxQuad = [number, number, number, number];

/** 绝对坐标四元组格式：ltrb = [left, top, right, bottom]（官方默认）；xywh = [x, y, width, height] */
export type LayerBoxFormat = 'ltrb' | 'xywh';

export type LayerBoundingBox = {
  absolute?: BoxQuad;
  /** 缺省按官方默认 ltrb；后端会带回上游声明的格式 */
  absoluteFormat?: LayerBoxFormat;
  normalized?: BoxQuad;
};

/** 相对底图显示区（0-1 归一化）的位置与尺寸：随节点缩放自动等比 */
export type LayerRect = { x: number; y: number; w: number; h: number };

export type CanvasLayer = {
  id: string;
  zIndex: number;
  name?: string;
  description?: string;
  recognizedText?: string;
  imageUrl: string;
  boundingBox?: LayerBoundingBox;
  isBase?: boolean;
  locked?: boolean;
  visible?: boolean;
  /** 上游声明：opaque=不透明底图 / transparent=透明层 */
  background?: 'opaque' | 'transparent' | '';
  rect?: LayerRect;
  /** rect 是由「自身比例居中适配」自动算出的（拿到真实像素后可重算）；用户拖拽/缩放过则为 false */
  rectAuto?: boolean;
  /** 图层原图尺寸（后端 sharp 读到的宽高，缺省时按 <img> 自然尺寸兜底） */
  imgW?: number;
  imgH?: number;
  /** 单层水平翻转（纯前端烘焙，不改原图） */
  flipX?: boolean;
  /** 单层垂直翻转 */
  flipY?: boolean;
  /** 单层旋转角度（度，顺时针；0/缺省表示不旋转） */
  rotation?: number;
  /** 单层改图历史栈：新格式为完整快照对象，旧数据可能是纯 URL 字符串（兼容读取） */
  historyUrls?: Array<LayerEditHistoryEntry | string>;
  temporary?: boolean;
};

/** 单层改图历史快照（可零成本完整回退图像 + 几何） */
export type LayerEditHistoryEntry = {
  imageUrl: string;
  imgW?: number;
  imgH?: number;
  rect?: LayerRect;
  flipX?: boolean;
  flipY?: boolean;
  rotation?: number;
  /** 生成时间戳（便于诊断排序） */
  at?: number;
};

/** 内联标注（坐标统一归一化到「图层视觉外框」0-1，便于按烘焙分辨率还原） */
export type LayerAnnotation =
  | { type: "mark"; index: number; x: number; y: number }
  | { type: "brush"; points: Array<{ x: number; y: number }> }
  | { type: "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { type: "text"; x: number; y: number; text: string };

export type LayerGroupRunStatus = 'idle' | 'queued' | 'running' | 'done' | 'failed';

export type LayerGroupNodeLike = {
  id: string;
  type?: string;
  w?: number;
  h?: number;
  title?: string;
  name?: string;
  floatTitle?: string;
  runStatus?: LayerGroupRunStatus;
  error?: string;
  layers?: CanvasLayer[];
  baseWidth?: number;
  baseHeight?: number;
  selectedLayerId?: string;
  sourceNodeId?: string;
  sourceUrl?: string;
  /** 原图名（拆出节点/导出命名用） */
  sourceName?: string;
  /** 上游原图的真实像素宽高（「原始像素」导出档位用；旧节点可缺省） */
  sourceWidth?: number;
  sourceHeight?: number;
  /** 导出/合并分辨率：model=模型返回底图尺寸（默认，行为不变），source=原图真实像素 */
  exportSizeMode?: 'model' | 'source';
  decomposeOptions?: LayerDecomposeOptions;
  merging?: boolean;
  mergeError?: string;
  /** 正在导出的格式（'psd' | 'png-aligned' | 'original'），空表示空闲 */
  exporting?: string;
  exportError?: string;
  /** PS 原位锚点（导入 PSD / 裁边 PNG / AI 派生继承）；缺失表示不参与原位往返 */
  psAnchor?: PsAnchor;
  /** 右侧图层面板展开态（纯内存视图态，不写库） */
  layersDrawerOpen?: boolean;
  /** 全屏编辑中的图层 id（运行时状态；关闭时清空） */
  focusLayerId?: string;
  /** 正在内联改图的图层 id（空表示未进入编辑态） */
  editLayerId?: string;
  editPrompt?: string;
  editResolution?: '1K' | '1.5K' | '2K';
  editBusy?: boolean;
  /** 内联改图的错误提示（渲染在面板顶部，禁止静默失败） */
  editError?: string;
  /** 内联标注（提交/退出后清空） */
  editAnnotations?: LayerAnnotation[];
  editAnnotTool?: 'mark' | 'brush' | 'arrow' | 'text' | 'eraser';
  editAnnotRedo?: LayerAnnotation[];
  [key: string]: unknown;
};

export type LayerDecomposeEngine = 'seedream' | 'nano-banana-3';

export type LayerDecomposeOptions = {
  prompt?: string;
  maxImages?: number;
  resolution?: 'auto' | '1K' | '1.5K' | '2K' | '4K';
  textRecognition?: boolean;
  outputFormat?: 'png' | 'jpeg';
  engine?: LayerDecomposeEngine;
  preserveOriginalSize?: boolean;
  /** NB3 思考档位（仅 nano-banana-3 生效，默认 medium） */
  thinkingLevel?: 'medium' | 'high';
};

export const LAYER_DECOMPOSE_DEFAULTS: Required<LayerDecomposeOptions> = {
  prompt: '',
  maxImages: 10,
  resolution: 'auto',
  textRecognition: false,
  outputFormat: 'png',
  engine: 'seedream',
  preserveOriginalSize: true,
  thinkingLevel: 'medium',
};

export type LayerDecomposeResultLayer = {
  id: string;
  zIndex: number;
  name?: string;
  description?: string;
  recognizedText?: string;
  imageUrl: string;
  boundingBox?: LayerBoundingBox;
  isBase?: boolean;
  background?: 'opaque' | 'transparent';
  width?: number;
  height?: number;
  temporary?: boolean;
};

export type LayerDecomposeResponse = {
  taskId?: string;
  status?: string;
  layers?: LayerDecomposeResultLayer[];
  baseWidth?: number;
  baseHeight?: number;
  temporaryCount?: number;
  inputUploaded?: boolean;
  error?: string;
  errorCode?: string;
  errorMessage?: string;
  failedReason?: unknown;
};

export type LayerGroupHost = {
  en: boolean;
  /** 浅合并节点字段（自动安排保存） */
  patch(nodeId: string, patch: Record<string, unknown>): void;
  /** 重建该节点 DOM */
  rerender(nodeId: string): void;
  /** 安排一次画布保存 */
  save(): void;
  /** lucide 图标刷新 */
  icons(el: Element | null): void;
  alert(message: string): void;
  upload(blob: Blob, name: string): Promise<{ url: string; name?: string } | null>;
  createMergedImage(input: { nodeId: string; url: string; name: string; width: number; height: number }): void;
  copyText(text: string): Promise<boolean>;
  status(text: string): void;
  /** 失败后按原参数重跑拆层 */
  retryDecompose(nodeId: string): void;
  /** 把某一层拆成独立图片节点（原图尺寸 + Alpha 原样保留） */
  extractLayer(nodeId: string, layerId: string): void;
  /** 把某层的识别文字提取为文本节点 */
  createTextNode(nodeId: string, layerId: string): void;
};

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function finite(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function text(en: boolean, zh: string, enText: string): string {
  return en ? enText : zh;
}

/* ------------------------------------------------------------------ */
/* 几何                                                                */
/* ------------------------------------------------------------------ */

export function sortedLayers(node: LayerGroupNodeLike): CanvasLayer[] {
  const list = Array.isArray(node.layers) ? node.layers.slice() : [];
  return list.sort((a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0));
}

/**
 * 底图层：
 * - 显式 `isBase === true` 才算底图；
 * - 旧数据（没有 isBase 字段）仍按 zIndex 0 兼容；
 * - 全部层都显式 `isBase: false`（如导入的局部悬浮 PSD）→ 返回 null（透明底容器）。
 */
export function baseLayerOf(node: LayerGroupNodeLike): CanvasLayer | null {
  const list = sortedLayers(node);
  if (!list.length) return null;
  const explicit = list.find((layer) => layer.isBase === true);
  if (explicit) return explicit;
  const legacy = list.find((layer) => layer.isBase === undefined && Number(layer.zIndex) === 0);
  if (legacy) return legacy;
  if (list.some((layer) => layer.isBase === undefined)) return list[0];
  return null;
}

export function foregroundLayers(node: LayerGroupNodeLike): CanvasLayer[] {
  const base = baseLayerOf(node);
  return sortedLayers(node).filter((layer) => layer !== base);
}

/** 图层是否带可用于精确还原的 boundingBox（底图除外） */
export function layerHasBox(layer: CanvasLayer | null | undefined): boolean {
  if (!layer || layer.isBase === true) return false;
  const box = layer.boundingBox;
  return Boolean(box && (box.absolute || box.normalized));
}

/**
 * boundingBox → 归一化 rect（0-1，相对底图显示区）。
 * - absolute 原样四元组：可能是 [left, top, right, bottom]（官方默认）或 [x, y, width, height]
 *   → 先按声明/官方默认解释，再用底图真实宽高做越界判别，两种都不合法时返回 null（走自然适配）
 * - normalized：[left, top, right, bottom]（0-1000）
 */
export function rectFromBoundingBox(
  box: LayerBoundingBox | undefined,
  baseW: number,
  baseH: number
): LayerRect | null {
  if (!box) return null;
  const W = baseW > 0 ? baseW : 0;
  const H = baseH > 0 ? baseH : 0;
  if (box.absolute && box.absolute.length >= 4 && W > 0 && H > 0) {
    const [a, b, c, d] = box.absolute;
    const ltrb: LayerRect = { x: a, y: b, w: c - a, h: d - b };
    const xywh: LayerRect = { x: a, y: b, w: c, h: d };
    const declared = box.absoluteFormat === 'xywh' ? xywh : ltrb;
    const other = box.absoluteFormat === 'xywh' ? ltrb : xywh;
    const declaredScore = boxOverflowPx(declared, W, H);
    const otherScore = boxOverflowPx(other, W, H);
    // 声明的解释若明显越界、另一种正好落在图内，就采用另一种（实测防错位）
    const chosen = otherScore < declaredScore - 0.5 ? other : declared;
    const score = Math.min(declaredScore, otherScore);
    if (!Number.isFinite(score)) return null;
    return pxRectToFraction(chosen, W, H);
  }
  if (box.normalized && box.normalized.length >= 4) {
    // 0-1000 归一化：前两位是左上角，后两位是右下角（也兼容 0-1 记法）
    const raw = box.normalized;
    const max = Math.max(...raw.map((n) => Math.abs(Number(n) || 0)));
    const scale = max <= 1.0001 ? 1000 : max <= 1000.0001 ? 1000 : max;
    const [left, top, right, bottom] = raw.map((n) => (Number(n) || 0) / scale);
    return {
      x: clamp(left, -1, 2),
      y: clamp(top, -1, 2),
      w: clamp(right - left, 0.01, 4),
      h: clamp(bottom - top, 0.01, 4),
    };
  }
  return null;
}

/** 框越界扣分：宽高非正直接判死；超出底图越多分越高（用于 ltrb / xywh 二选一） */
function boxOverflowPx(rect: LayerRect, baseW: number, baseH: number): number {
  if (!(rect.w > 0.5) || !(rect.h > 0.5)) return Number.POSITIVE_INFINITY;
  let over = 0;
  if (rect.x < -1) over += -rect.x;
  if (rect.y < -1) over += -rect.y;
  const right = rect.x + rect.w;
  const bottom = rect.y + rect.h;
  if (right > baseW * 1.02) over += right - baseW;
  if (bottom > baseH * 1.02) over += bottom - baseH;
  return over;
}

function pxRectToFraction(rect: LayerRect, baseW: number, baseH: number): LayerRect {
  return {
    x: clamp(rect.x / baseW, -1, 2),
    y: clamp(rect.y / baseH, -1, 2),
    w: clamp(rect.w / baseW, 0.01, 4),
    h: clamp(rect.h / baseH, 0.01, 4),
  };
}

/** 没有 bbox 时按自身宽高比居中适配（绝不拉伸填满） */
export function containedRect(
  imgW: number,
  imgH: number,
  baseW: number,
  baseH: number
): LayerRect {
  const iw = imgW > 0 ? imgW : 1;
  const ih = imgH > 0 ? imgH : 1;
  const bw = baseW > 0 ? baseW : 1;
  const bh = baseH > 0 ? baseH : 1;
  const layerAspect = iw / ih;
  const baseAspect = bw / bh;
  // 以底图归一化空间表示：宽 1 / 高 1 的底图，视觉等比 ⇔ 尺寸乘以 1:1 比例
  if (layerAspect >= baseAspect) {
    const h = baseAspect / layerAspect;
    return { x: 0, y: (1 - h) / 2, w: 1, h };
  }
  const w = layerAspect / baseAspect;
  return { x: (1 - w) / 2, y: 0, w, h: 1 };
}

export function resolveLayerRect(
  layer: CanvasLayer,
  baseW: number,
  baseH: number
): LayerRect {
  // 真正的底图永远铺满容器；透明底容器（全部 isBase:false）的底层按自己的 rect 摆放
  if (layer.isBase === true || (layer.isBase === undefined && Number(layer.zIndex) === 0)) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const fromBox = rectFromBoundingBox(layer.boundingBox, baseW, baseH);
  if (fromBox) return fromBox;
  const iw = Number(layer.imgW || 0);
  const ih = Number(layer.imgH || 0);
  // 自动适配的 rect 只是「当时已知尺寸」下的结果：真实像素到手后重算，避免 1:1 猜测固化导致错位
  if (layer.rectAuto && iw > 0 && ih > 0) {
    return containedRect(iw, ih, baseW, baseH);
  }
  if (layer.rect && Number.isFinite(layer.rect.w) && Number.isFinite(layer.rect.h)) {
    return layer.rect;
  }
  return containedRect(iw, ih, baseW, baseH);
}

export function layerBoxStyle(rect: LayerRect): string {
  return [
    `left:${(rect.x * 100).toFixed(3)}%`,
    `top:${(rect.y * 100).toFixed(3)}%`,
    `width:${(rect.w * 100).toFixed(3)}%`,
    `height:${(rect.h * 100).toFixed(3)}%`,
  ].join(';');
}

/* ------------------------------------------------------------------ */
/* 单层几何变换（翻转 / 旋转）：预览与所有导出共用的唯一实现            */
/* ------------------------------------------------------------------ */

/** 归一化到 [0,360)；非法值按 0 处理 */
export function layerRotationDegrees(layer: Pick<CanvasLayer, 'rotation'> | null | undefined): number {
  const raw = Number(layer?.rotation);
  if (!Number.isFinite(raw)) return 0;
  const mod = ((raw % 360) + 360) % 360;
  return Math.abs(mod) < 1e-6 ? 0 : mod;
}

export function layerHasTransform(layer: Pick<CanvasLayer, 'rotation' | 'flipX' | 'flipY'> | null | undefined): boolean {
  return layerRotationDegrees(layer) !== 0 || Boolean(layer?.flipX) || Boolean(layer?.flipY);
}

/** 预览用 CSS transform（围绕图层中心），无变换时返回空串 */
export function layerTransformCss(
  layer: Pick<CanvasLayer, 'rotation' | 'flipX' | 'flipY'> | null | undefined
): string {
  const rotation = layerRotationDegrees(layer);
  const sx = layer?.flipX ? -1 : 1;
  const sy = layer?.flipY ? -1 : 1;
  if (!rotation && sx === 1 && sy === 1) return '';
  const parts: string[] = [];
  if (rotation) parts.push(`rotate(${rotation}deg)`);
  if (sx !== 1 || sy !== 1) parts.push(`scale(${sx}, ${sy})`);
  return parts.join(' ');
}

/** 旋转后的外接矩形（宽高交换式公式），用于 PSD 临时画布扩容 */
export function rotatedContentBounds(
  width: number,
  height: number,
  rotationDeg: number
): { width: number; height: number } {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return {
    width: width * cos + height * sin,
    height: width * sin + height * cos,
  };
}

/**
 * 把一段内容框旋转/翻转后绘制到 ctx：以框中心为原点，
 * 顺序固定为 translate → rotate → scale → draw(-w/2,-h/2,w,h)。
 * 无任何变换时保持旧路径（直接按绝对坐标绘制），保证像素级行为不变。
 */
export function drawLayerTransformed(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement | null,
  box: { dx: number; dy: number; dw: number; dh: number },
  layer: Pick<CanvasLayer, 'rotation' | 'flipX' | 'flipY'> | null | undefined
): void {
  if (!ctx || !img) return;
  const rotation = layerRotationDegrees(layer);
  const sx = layer?.flipX ? -1 : 1;
  const sy = layer?.flipY ? -1 : 1;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (!rotation && sx === 1 && sy === 1) {
    ctx.drawImage(img, box.dx, box.dy, box.dw, box.dh);
    return;
  }
  ctx.save();
  ctx.translate(box.dx + box.dw / 2, box.dy + box.dh / 2);
  if (rotation) ctx.rotate((rotation * Math.PI) / 180);
  if (sx === -1 || sy === -1) ctx.scale(sx, sy);
  ctx.drawImage(img, -box.dw / 2, -box.dh / 2, box.dw, box.dh);
  ctx.restore();
}

/**
 * 图层的「视觉外框」：把旋转后的外接矩形换算回容器归一化坐标。
 * 标注层、改图烘焙、UI 预览都以它为准，保证「所见即所发」。
 */
export function layerVisualRect(
  layer: Pick<CanvasLayer, 'rect' | 'rotation' | 'imgW' | 'imgH' | 'rectAuto' | 'boundingBox' | 'isBase' | 'zIndex'>,
  frame: { w: number; h: number }
): LayerRect {
  const rect = resolveLayerRect(
    { ...(layer as CanvasLayer), imageUrl: '' },
    Math.max(1, frame.w),
    Math.max(1, frame.h)
  );
  const rotation = layerRotationDegrees(layer);
  if (!rotation) return rect;
  const width = Math.max(1, frame.w);
  const height = Math.max(1, frame.h);
  const boxW = rect.w * width;
  const boxH = rect.h * height;
  const bounds = rotatedContentBounds(boxW, boxH, rotation);
  const cx = rect.x * width + boxW / 2;
  const cy = rect.y * height + boxH / 2;
  return {
    x: (cx - bounds.width / 2) / width,
    y: (cy - bounds.height / 2) / height,
    w: bounds.width / width,
    h: bounds.height / height,
  };
}

/** 改图前快照：图像 + 完整几何，用于零成本回退 */
export function snapshotLayerForHistory(layer: CanvasLayer): LayerEditHistoryEntry {
  return {
    imageUrl: String(layer.imageUrl || ''),
    imgW: Number(layer.imgW || 0) || undefined,
    imgH: Number(layer.imgH || 0) || undefined,
    rect: layer.rect ? { ...layer.rect } : undefined,
    flipX: Boolean(layer.flipX) || undefined,
    flipY: Boolean(layer.flipY) || undefined,
    rotation: layerRotationDegrees(layer) || undefined,
    at: Date.now(),
  };
}

/** 回退到某个快照（兼容旧数据里的纯 URL 字符串：只回图像） */
export function restoreLayerSnapshot(
  layer: CanvasLayer,
  entry: LayerEditHistoryEntry | string
): boolean {
  if (!entry) return false;
  if (typeof entry === "string") {
    layer.imageUrl = entry;
    return true;
  }
  layer.imageUrl = String(entry.imageUrl || layer.imageUrl);
  if (entry.imgW) layer.imgW = entry.imgW;
  if (entry.imgH) layer.imgH = entry.imgH;
  if (entry.rect) {
    layer.rect = { ...entry.rect };
    layer.rectAuto = false;
    delete layer.boundingBox;
  }
  layer.flipX = Boolean(entry.flipX) || undefined;
  layer.flipY = Boolean(entry.flipY) || undefined;
  layer.rotation = layerRotationDegrees({ rotation: entry.rotation }) || undefined;
  return true;
}

/**
 * 应用 AI 改图结果：更新图像/尺寸，并把当前层变换清零。
 * 若改图前有旋转：rect 同步换成「旋转后外接框」比例且保持视觉中心不变，
 * 否则新图会被旧比例压扁、或视觉上被二次旋转。
 */
export function applyLayerEditResult(
  layer: CanvasLayer,
  result: { imageUrl: string; imgW?: number; imgH?: number },
  frame: { w: number; h: number }
): { rectChanged: boolean } {
  const rotation = layerRotationDegrees(layer);
  const rect = layer.rect ? { ...layer.rect } : null;
  layer.imageUrl = String(result.imageUrl || layer.imageUrl);
  if (result.imgW && result.imgW > 0) layer.imgW = Math.round(result.imgW);
  if (result.imgH && result.imgH > 0) layer.imgH = Math.round(result.imgH);
  // 发出去的参考图已经是「视觉正立」的烘焙结果，回来必须清零变换，避免二次旋转
  layer.flipX = undefined;
  layer.flipY = undefined;
  layer.rotation = undefined;
  if (!rotation || !rect || !(frame.w > 0) || !(frame.h > 0)) return { rectChanged: false };
  const boxW = rect.w * frame.w;
  const boxH = rect.h * frame.h;
  const bounds = rotatedContentBounds(boxW, boxH, rotation);
  const cx = rect.x * frame.w + boxW / 2;
  const cy = rect.y * frame.h + boxH / 2;
  layer.rect = {
    x: (cx - bounds.width / 2) / frame.w,
    y: (cy - bounds.height / 2) / frame.h,
    w: bounds.width / frame.w,
    h: bounds.height / frame.h,
  };
  layer.rectAuto = false;
  delete layer.boundingBox;
  return { rectChanged: true };
}

/** 标注图约束说明：追加在用户提示词后面，避免 AI 把笔迹当成画面内容 */
export function annotationsConstraintText(en = false): string {
  return en
    ? " Use image 1 as the clean transparent subject and the transparency reference. Strictly follow the positions and instructions marked in image 2, and do not keep any numbered dots, arrows, brush strokes or text annotations in the output."
    : " 以第1张图为准作为干净透明主体与透明底基准，严格参照第2张图中的标注位置与指令进行修改；输出不得保留任何序号圆点、箭头、画笔或文字标注痕迹。";
}

/** 2–4 字中文短指令的自动补全前缀（补足上游 5 字符下限） */
export const SHORT_PROMPT_CONTEXT = "保持主体结构与透明底不变，按要求调整：";

/** 组装最终 prompt：带标注时追加约束；2–4 字短词自动补上下文；空/1 字原样返回（由校验拦截） */
export function buildLayerEditPrompt(
  prompt: string,
  annotations: LayerAnnotation[] | undefined,
  en = false
): string {
  const base = String(prompt || "").trim();
  if (!base) return base;
  const padded =
    base.length >= 2 && base.length < 5 ? `${SHORT_PROMPT_CONTEXT}${base}` : base;
  const hasAnnotations = Boolean(annotations && annotations.length);
  if (!hasAnnotations) return padded;
  const context = en
    ? `Edit the subject according to the annotations.`
    : `按标注图上的标记修改主体：`;
  const merged = padded ? `${context}${padded}` : context;
  return `${merged}${annotationsConstraintText(en)}`.trim();
}

/**
 * PSD 单层落位：PSD 普通像素层没有旋转字段，必须把旋转后的内容
 * 烘焙进「扩容后的临时透明画布」，并调整 left/top 让旋转中心保持不变。
 * rotation === 0 时只做翻转，画布尺寸 = round(dw)×round(dh)。
 */
export function layerPsdPlacement(
  box: { dx: number; dy: number; dw: number; dh: number },
  layer: Pick<CanvasLayer, 'rotation'> | null | undefined
): {
  canvasW: number;
  canvasH: number;
  left: number;
  top: number;
  drawW: number;
  drawH: number;
  drawX: number;
  drawY: number;
} {
  const rotation = layerRotationDegrees(layer);
  const centerX = box.dx + box.dw / 2;
  const centerY = box.dy + box.dh / 2;
  if (!rotation) {
    const canvasW = Math.max(1, Math.round(box.dw));
    const canvasH = Math.max(1, Math.round(box.dh));
    return { canvasW, canvasH, left: Math.round(box.dx), top: Math.round(box.dy), drawW: box.dw, drawH: box.dh, drawX: 0, drawY: 0 };
  }
  const bounds = rotatedContentBounds(box.dw, box.dh, rotation);
  const canvasW = Math.max(1, Math.ceil(bounds.width - 1e-6));
  const canvasH = Math.max(1, Math.ceil(bounds.height - 1e-6));
  return {
    canvasW,
    canvasH,
    left: Math.round(centerX - canvasW / 2),
    top: Math.round(centerY - canvasH / 2),
    drawW: box.dw,
    drawH: box.dh,
    drawX: canvasW / 2 - box.dw / 2,
    drawY: canvasH / 2 - box.dh / 2,
  };
}

/** 把像素位移换算成归一化位移（画布宽高 = 底图显示区尺寸） */
export function pixelToFraction(dx: number, dy: number, canvasW: number, canvasH: number) {
  return {
    dx: canvasW > 0 ? dx / canvasW : 0,
    dy: canvasH > 0 ? dy / canvasH : 0,
  };
}

export function normalizeLayerOrder(layers: CanvasLayer[]): CanvasLayer[] {
  const list = layers.slice().sort((a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0));
  const base = list.find((layer) => layer.isBase) || null;
  const ordered = list.filter((layer) => layer !== base);
  const out: CanvasLayer[] = [];
  if (base) {
    base.zIndex = 0;
    base.isBase = true;
    base.locked = true;
    out.push(base);
  }
  ordered.forEach((layer, index) => {
    layer.isBase = false;
    layer.zIndex = out.length;
    out.push(layer);
  });
  return out;
}

export function layerDisplayName(layer: CanvasLayer, en: boolean): string {
  const name = String(layer.name || '').trim();
  if (name) return name;
  if (layer.isBase || Number(layer.zIndex) === 0) return text(en, '背景', 'Background');
  return text(en, `图层 ${Number(layer.zIndex) || 1}`, `Layer ${Number(layer.zIndex) || 1}`);
}

/**
 * 底图坐标系尺寸：优先节点上记录的 baseWidth/baseHeight（后端 sharp 实测），
 * 缺失时退回图层自身 size（"1024x1024"）——保证「显示用的框」与「合并用的画布」同比例，
 * 否则 base 会在框内 letterbox，图层就会相对底图错位。
 */
export function layerFrameSize(node: LayerGroupNodeLike): { w: number; h: number } {
  const base = baseLayerOf(node);
  const w = Number(node.baseWidth || 0) || Number(base?.imgW || 0) || 0;
  const h = Number(node.baseHeight || 0) || Number(base?.imgH || 0) || 0;
  return { w, h };
}

/* ------------------------------------------------------------------ */
/* 导出分辨率档位（模型 / 原始像素）                                     */
/* ------------------------------------------------------------------ */

export type LayerExportSizeMode = 'model' | 'source';

/** 默认 model：旧节点没有该字段时行为与之前 100% 一致 */
export function layerExportSizeMode(node: LayerGroupNodeLike): LayerExportSizeMode {
  return node.exportSizeMode === 'source' ? 'source' : 'model';
}

/** 原图真实像素（缺任一项视为不可用） */
export function layerSourceSize(node: LayerGroupNodeLike): { w: number; h: number } | null {
  const w = Math.round(Number(node.sourceWidth || 0));
  const h = Math.round(Number(node.sourceHeight || 0));
  return w > 0 && h > 0 ? { w, h } : null;
}

/** 只有「原图尺寸有效且与模型底图尺寸不一致」时才显示切换胶囊 */
export function layerSizeToggleAvailable(node: LayerGroupNodeLike): boolean {
  const source = layerSourceSize(node);
  if (!source) return false;
  const base = layerFrameSize(node);
  const baseW = Math.round(base.w);
  const baseH = Math.round(base.h);
  if (!(baseW > 0 && baseH > 0)) return false;
  return source.w !== baseW || source.h !== baseH;
}

/**
 * 当前节点的导出/合并目标画布：
 * - model：沿用底图（模型返回）原始分辨率，几何完全走 layerFrameSize / containedDrawBox；
 * - source：严格使用原图真实像素，底图整幅铺满（消除模型档位取整带来的 1px 透明缝）。
 */
export function layerExportFrameSrc(node: LayerGroupNodeLike): {
  mode: LayerExportSizeMode;
  useSource: boolean;
  sourceWidth: number;
  sourceHeight: number;
} {
  const mode = layerExportSizeMode(node);
  const source = layerSourceSize(node);
  return {
    mode,
    useSource: mode === 'source' && Boolean(source),
    sourceWidth: source?.w || 0,
    sourceHeight: source?.h || 0,
  };
}

/* ------------------------------------------------------------------ */
/* 尺寸                                                                */
/* ------------------------------------------------------------------ */

/** 新建（或拆层完成）时给节点的默认尺寸：画布保底 520 宽 + 面板 + 底条 */
export function layerGroupNodeSize(baseW: number, baseH: number): { w: number; h: number } {
  const aspect = baseW > 0 && baseH > 0 ? baseW / baseH : 16 / 9;
  const canvasW = Math.round(clamp(520, LG_CANVAS_MIN_W, LG_CANVAS_MAX_W));
  const canvasH = Math.max(140, Math.round(canvasW / (aspect || 1)));
  return {
    w: canvasW + LG_PANEL_W + LG_STAGE_PAD * 2,
    h: canvasH + LG_FOOTER_H + LG_STAGE_PAD * 2 + 42,
  };
}

/* ------------------------------------------------------------------ */
/* 渲染：节点主体                                                       */
/* ------------------------------------------------------------------ */

function layerThumbSrc(layer: CanvasLayer): string {
  return String(layer.imageUrl || '').trim();
}

function layerCanvasHtml(node: LayerGroupNodeLike, en: boolean): string {
  const layers = sortedLayers(node);
  const base = baseLayerOf(node);
  // 帧尺寸必须与「合并」用的底图原始分辨率同比例，否则底图 letterbox、图层会错位
  const frame = layerFrameSize(node);
  const baseW = frame.w;
  const baseH = frame.h;
  const aspect = baseW > 0 && baseH > 0 ? baseW / baseH : 16 / 9;
  const selectedId = String(node.selectedLayerId || '');
  const baseUrl = base ? layerThumbSrc(base) : '';
  const baseHidden = base ? base.visible === false : false;
  const stack = layers
    .filter((layer) => layer !== base)
    .map((layer) => {
      if (layer.visible === false) return '';
      const rect = resolveLayerRect(layer, baseW, baseH);
      const selected = layer.id === selectedId;
      const locked = Boolean(layer.locked);
      const transform = layerTransformCss(layer);
      // 手柄常驻 DOM、仅选中时显示（切换选中框不需要重建节点，避免打断拖拽）
      const handles = locked
        ? ''
        : ['nw', 'ne', 'sw', 'se']
            .map((corner) => `<span class="lg-handle" data-lg-handle="${corner}"></span>`)
            .join('');
      return `<div class="lg-layer${selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}" data-lg-layer="${escapeHtml(layer.id)}" style="${layerBoxStyle(rect)}${
        transform ? `;transform:${transform}` : ''
      }">
            <img src="${escapeHtml(layerThumbSrc(layer))}" alt="" draggable="false" decoding="async">
            ${handles}
        </div>`;
    })
    .join('');
  // base 为 null = 透明底容器（导入的局部悬浮 PSD）：不显示「底图缺失」，直接透出棋盘格
  const baseTransform = base ? layerTransformCss(base) : '';
  const baseImg = !base
    ? ''
    : baseUrl && !baseHidden
      ? `<img class="lg-base-img" src="${escapeHtml(baseUrl)}" alt="" draggable="false" decoding="async"${
          baseTransform ? ` style="transform:${baseTransform};transform-origin:50% 50%"` : ''
        }>`
      : `<div class="lg-base-missing">${escapeHtml(text(en, '底图缺失', 'Base image missing'))}</div>`;
  const selectedLayer = findLayer(node, String(node.selectedLayerId || ''));
  const editing = Boolean(selectedLayer) && String(node.editLayerId || '') === selectedLayer!.id;
  const toolbar =
    selectedLayer && selectedLayer.visible !== false && !editing
      ? layerToolbarHtml(node, selectedLayer, en, resolveLayerRect(selectedLayer, baseW, baseH))
      : '';
  const editUi =
    selectedLayer &&
    selectedLayer.visible !== false &&
    editing
      ? layerEditUiHtml(node, selectedLayer, en, layerVisualRect(selectedLayer, frame))
      : '';
  return `<div class="lg-stage">
        <div class="lg-canvas" style="--lg-aspect:${aspect.toFixed(4)}">
            ${baseImg}
            ${stack}
            ${toolbar}
            ${editUi}
            ${layerFloatToolsHtml(node, layers.length, en)}
        </div>
    </div>`;
}

/** 画布预览区右上角双浮标：全屏编辑 + 图层面板展开/收起（收起态显示层数） */
function layerFloatToolsHtml(node: LayerGroupNodeLike, count: number, en: boolean): string {
  const open = node.layersDrawerOpen === true;
  return `<div class="lg-float-tools" role="toolbar" aria-label="${escapeHtml(
    text(en, '图层容器操作', 'Layer container')
  )}">
        <button type="button" class="lg-float-btn" data-lg-focus-toggle title="${escapeHtml(
          text(en, '全屏编辑', 'Focus view')
        )}" aria-label="focus"><i data-lucide="maximize-2"></i></button>
        <button type="button" class="lg-count-pill${open ? ' is-open' : ''}" data-lg-drawer-toggle aria-expanded="${open}" title="${escapeHtml(
          open ? text(en, '收起图层列表', 'Collapse layers') : text(en, '展开图层列表', 'Expand layers')
        )}">
            <i data-lucide="layers" class="lg-count-icon"></i>
            <span class="lg-count-num">${count}</span>
            <i data-lucide="${open ? 'chevron-left' : 'chevron-right'}" class="lg-count-arrow"></i>
        </button>
    </div>`;
}

/** 拖拽重排（纯函数）：底图固定最底，其余在非底图层内移动 */
export function reorderLayersByDrag(
  layers: CanvasLayer[],
  layerId: string,
  targetIndex: number
): CanvasLayer[] {
  const list = [...(layers || [])];
  const base = list.find((layer) => layer.isBase === true) || null;
  const rest = list.filter((layer) => layer !== base);
  const from = rest.findIndex((layer) => layer.id === layerId);
  if (from < 0) return list;
  const [moved] = rest.splice(from, 1);
  const to = Math.max(0, Math.min(rest.length, Math.round(targetIndex)));
  rest.splice(to, 0, moved);
  return base ? [base, ...rest] : rest;
}

/** 内联改图：标注层 + 输入面板（仅选中层进入编辑态时渲染） */
function layerEditUiHtml(
  node: LayerGroupNodeLike,
  layer: CanvasLayer,
  en: boolean,
  visual: LayerRect
): string {
  const tool = node.editAnnotTool || 'mark';
  const resolution = node.editResolution || '1.5K';
  const busy = Boolean(node.editBusy);
  const annotations = Array.isArray(node.editAnnotations) ? node.editAnnotations : [];
  const canUndo = annotations.length > 0 && !busy;
  const canRedo = Array.isArray(node.editAnnotRedo) && node.editAnnotRedo.length > 0 && !busy;
  const tools: Array<{ id: string; label: string; hint: string }> = [
    { id: 'mark', label: '①', hint: text(en, '标记序号', 'Numbered mark') },
    { id: 'brush', label: '✎', hint: text(en, '涂抹高亮', 'Brush highlight') },
    { id: 'arrow', label: '↗', hint: text(en, '箭头', 'Arrow') },
    { id: 'text', label: 'T', hint: text(en, '文字标注', 'Text note') },
    { id: 'eraser', label: '⌫', hint: text(en, '橡皮擦', 'Eraser') },
  ];
  const toolButtons = tools
    .map(
      (item) =>
        `<button type="button" class="lg-annot-btn${tool === item.id ? ' is-on' : ''}" data-lg-annot-tool="${item.id}" title="${escapeHtml(
          item.hint
        )}" aria-pressed="${tool === item.id}">${item.label}</button>`
    )
    .join('');
  const resButtons = (["1K", "1.5K", "2K"] as const)
    .map(
      (value) =>
        `<button type="button" class="lg-edit-res-btn${resolution === value ? ' is-on' : ''}" data-lg-edit-res="${value}"${
          busy ? ' disabled' : ''
        }>${value}</button>`
    )
    .join('');
  return `<div class="lg-annot" data-lg-annot style="${layerBoxStyle(visual)}">
        <canvas class="lg-annot-canvas" data-lg-annot-canvas aria-label="${escapeHtml(
          text(en, '标注画布', 'Annotation canvas')
        )}"></canvas>
        ${
          busy
            ? `<div class="lg-layer-busy" role="status"><i data-lucide="loader-circle" class="lg-spin"></i><span>${escapeHtml(
                text(en, '改图中…', 'Editing…')
              )}</span></div>`
            : ''
        }
        <div class="lg-annot-tools" role="toolbar" aria-label="${escapeHtml(text(en, '标注工具', 'Annotation tools'))}">
            ${toolButtons}
            <span class="lg-tb-sep" aria-hidden="true"></span>
            <button type="button" class="lg-annot-btn" data-lg-annot-undo${canUndo ? '' : ' disabled'} title="${escapeHtml(
              text(en, '撤销', 'Undo')
            )}">↶</button>
            <button type="button" class="lg-annot-btn" data-lg-annot-redo${canRedo ? '' : ' disabled'} title="${escapeHtml(
              text(en, '重做', 'Redo')
            )}">↷</button>
        </div>
    </div>
    <div class="lg-edit-panel" data-lg-edit-panel>
        ${
          node.editError
            ? `<div class="lg-edit-error" data-lg-edit-error role="alert">${escapeHtml(
                String(node.editError)
              )}</div>`
            : ''
        }
        <textarea class="lg-edit-prompt" data-lg-edit-prompt rows="2" placeholder="${escapeHtml(
          text(en, '描述你想如何调整图片', 'Describe how you want to adjust this layer')
        )}"${busy ? ' disabled' : ''}>${escapeHtml(String(node.editPrompt || ''))}</textarea>
        <div class="lg-edit-bar">
            <span class="lg-edit-model">Seedream 5.5</span>
            <span class="lg-edit-res" role="group" aria-label="resolution">${resButtons}</span>
            <button type="button" class="lg-edit-send${busy ? ' is-busy' : ''}" data-lg-edit-send${
              busy ? ' disabled' : ''
            }>${busy ? `<i data-lucide="loader-circle" class="lg-spin"></i>` : ''}<span>${escapeHtml(
              busy ? text(en, '生成中…', 'Generating…') : text(en, '发送', 'Send')
            )}</span></button>
            <button type="button" class="lg-edit-close" data-lg-edit-close title="${escapeHtml(
              text(en, '退出改图', 'Exit edit')
            )}">✕</button>
        </div>
        <div class="lg-edit-hint">${escapeHtml(
          en
            ? 'Annotations are reference-only and will not appear in the result'
            : '标注仅用于指位置，不会出现在结果图里'
        )}</div>
    </div>`;
}

/** 改图结果作为「新图层」叠加在上方（原层保留，便于对比/回退） */
export function buildEditedLayerCopy(
  source: CanvasLayer,
  result: { imageUrl: string; imgW?: number; imgH?: number },
  frame: { w: number; h: number },
  opts: { id: string; zIndex: number; name?: string }
): CanvasLayer {
  const copy: CanvasLayer = {
    ...source,
    id: opts.id,
    zIndex: opts.zIndex,
    name: opts.name || `${String(source.name || '').trim() || '图层'} · 改图`,
    isBase: false,
    locked: false,
    visible: true,
    historyUrls: [snapshotLayerForHistory(source)],
  };
  applyLayerEditResult(copy, result, frame);
  return copy;
}

/** 把归一化标注画到任意尺寸的画布上（预览与烘焙共用） */
export function drawLayerAnnotations(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  annotations: LayerAnnotation[] | undefined
): void {
  const list = annotations || [];
  if (!ctx || !(width > 0) || !(height > 0)) return;
  const unit = Math.min(width, height);
  ctx.save();
  for (const item of list) {
    if (item.type === "mark") {
      const x = item.x * width;
      const y = item.y * height;
      const r = Math.max(9, unit * 0.028);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,184,102,.95)";
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, unit * 0.004);
      ctx.strokeStyle = "rgba(255,255,255,.95)";
      ctx.stroke();
      ctx.fillStyle = "#1a1208";
      ctx.font = `800 ${Math.round(r * 1.15)}px Manrope, Inter, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(item.index), x, y + r * 0.06);
      continue;
    }
    if (item.type === "brush") {
      if (item.points.length < 2) continue;
      ctx.beginPath();
      ctx.lineWidth = Math.max(3, unit * 0.012);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(255,120,60,.55)";
      item.points.forEach((point, index) => {
        const x = point.x * width;
        const y = point.y * height;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      continue;
    }
    if (item.type === "arrow") {
      const x1 = item.x1 * width;
      const y1 = item.y1 * height;
      const x2 = item.x2 * width;
      const y2 = item.y2 * height;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(10, unit * 0.035);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineWidth = Math.max(2.5, unit * 0.006);
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(255,90,40,.9)";
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 7), y2 - head * Math.sin(angle - Math.PI / 7));
      ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 7), y2 - head * Math.sin(angle + Math.PI / 7));
      ctx.closePath();
      ctx.fillStyle = "rgba(255,90,40,.9)";
      ctx.fill();
      continue;
    }
    if (item.type === "text") {
      const x = item.x * width;
      const y = item.y * height;
      const size = Math.max(13, unit * 0.04);
      ctx.font = `700 ${Math.round(size)}px Inter, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.lineWidth = Math.max(2, size * 0.16);
      ctx.strokeStyle = "rgba(0,0,0,.35)";
      ctx.fillStyle = "#ff3b30";
      ctx.strokeText(item.text, x, y);
      ctx.fillText(item.text, x, y);
    }
  }
  ctx.restore();
}

/** 烘焙改图参考图：干净正立透明层 + （有标注时）中性灰底标注指引图 */
async function bakeLayerForEdit(
  layer: CanvasLayer,
  annotations: LayerAnnotation[]
): Promise<{ clean: Blob; guide: Blob | null; width: number; height: number }> {
  const url = String(layer.imageUrl || "").trim();
  if (!url) throw new Error("该图层没有图片地址");
  const tickets = await requestLayerProxyTickets([url]);
  const img = await loadDrawableImage(url, tickets);
  const iw = Math.max(1, Number(img.naturalWidth || img.width || 0));
  const ih = Math.max(1, Number(img.naturalHeight || img.height || 0));
  const rotation = layerRotationDegrees(layer);
  const bounds = rotation ? rotatedContentBounds(iw, ih, rotation) : { width: iw, height: ih };
  const width = Math.max(1, Math.ceil(bounds.width));
  const height = Math.max(1, Math.ceil(bounds.height));
  const canvas = createOffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建离屏画布");
  drawLayerTransformed(
    ctx,
    img,
    { dx: width / 2 - iw / 2, dy: height / 2 - ih / 2, dw: iw, dh: ih },
    layer
  );
  const clean = await canvasToPngBlob(canvas);
  if (!annotations.length) return { clean, guide: null, width, height };
  const guideCanvas = createOffscreenCanvas(width, height);
  const gctx = guideCanvas.getContext("2d");
  if (!gctx) throw new Error("无法创建离屏画布");
  gctx.fillStyle = "#e6e6e6";
  gctx.fillRect(0, 0, width, height);
  gctx.drawImage(canvas, 0, 0, width, height);
  drawLayerAnnotations(gctx, width, height, annotations);
  return { clean, guide: await canvasToPngBlob(guideCanvas), width, height };
}

async function submitLayerEdit(payload: {
  prompt: string;
  imageUrls: string[];
  resolution: string;
  background: "transparent" | "opaque";
}): Promise<{ taskId?: string; error?: string; taskError?: string }> {
  const response = await fetch("/api/ai/layer-edit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(String(data.error || `提交失败 (${response.status})`));
  }
  return { taskId: String(data.taskId || "") };
}

async function waitForLayerEdit(
  taskId: string,
  onTick?: (status: string) => void
): Promise<{ imageUrl: string; imgW: number; imgH: number }> {
  const started = Date.now();
  const limit = 5 * 60 * 1000;
  while (Date.now() - started < limit) {
    await new Promise((resolve) => window.setTimeout(resolve, 2500));
    const response = await fetch(
      `/api/ai/layer-edit/status?taskId=${encodeURIComponent(taskId)}`,
      { credentials: "same-origin" }
    );
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.status === 404) throw new Error(String(data.error || "任务已过期"));
    if (!response.ok) throw new Error(String(data.error || `查询失败 (${response.status})`));
    const status = String(data.status || "").toUpperCase();
    if (status === "SUCCESS" && data.imageUrl) {
      return {
        imageUrl: String(data.imageUrl),
        imgW: Number(data.imgW || 0),
        imgH: Number(data.imgH || 0),
      };
    }
    if (status === "FAILED") throw new Error(String(data.error || "改图失败"));
    onTick?.(status || "RUNNING");
  }
  throw new Error("改图超时（5 分钟）");
}

/** 框选拆分：把局部切片里的归一化 rect 映射回原图整幅坐标系 */
export function mapCropRectToSource(rect: LayerRect, crop: LayerRect): LayerRect {
  return {
    x: crop.x + rect.x * crop.w,
    y: crop.y + rect.y * crop.h,
    w: rect.w * crop.w,
    h: rect.h * crop.h,
  };
}

export type DecomposeInlineMode = "smart" | "box" | "desc";

export type DecomposeInlineState = {
  mode: DecomposeInlineMode;
  engine: LayerDecomposeEngine;
  textRecognition: boolean;
  resolution: string;
  maxImages: number;
  prompt: string;
  /** NB3 思考档位（仅 nano-banana-3 生效，默认 medium） */
  thinkingLevel?: 'medium' | 'high';
  crop: LayerRect;
};

export const DECOMPOSE_INLINE_DEFAULTS: DecomposeInlineState = {
  mode: "smart",
  engine: "seedream",
  textRecognition: false,
  resolution: "auto",
  maxImages: 10,
  prompt: "",
  thinkingLevel: "medium",
  crop: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
};

/** 图片节点下方内联拆层胶囊条（3 模式 + 引擎切换 + 提取文字 + 分辨率/层数 + 确认） */
export function imageDecomposeBarHtml(state: DecomposeInlineState, en: boolean): string {
  const mode = state.mode || "smart";
  const engine: LayerDecomposeEngine = state.engine === "nano-banana-3" ? "nano-banana-3" : "seedream";
  const isNb3 = engine === "nano-banana-3";
  const resChoices = isNb3 ? ["2K", "4K"] : ["auto", "1K", "2K"];
  const activeRes = resChoices.includes(String(state.resolution || "")) ? String(state.resolution) : (isNb3 ? "2K" : "auto");
  const activeThink = state.thinkingLevel === "high" ? "high" : "medium";
  const tab = (id: DecomposeInlineMode, zh: string, enLabel: string) =>
    `<button type="button" class="lg-dec-tab${mode === id ? " is-on" : ""}" data-dec-mode="${id}" aria-pressed="${mode === id}">${escapeHtml(text(en, zh, enLabel))}</button>`;
  return `<div class="lg-dec-bar" data-lg-dec-bar>
        <div class="lg-dec-tabs" role="tablist">
            ${tab("smart", "智能拆分", "Smart")}
            ${tab("box", "框选拆分", "Box")}
            ${tab("desc", "按描述拆分", "Describe")}
        </div>
        <select class="lg-dec-res lg-dec-engine" data-dec-engine aria-label="engine">
            <option value="seedream"${!isNb3 ? " selected" : ""}>Seedream 5.5</option>
            <option value="nano-banana-3"${isNb3 ? " selected" : ""}>Nano Banana 3</option>
        </select>
        ${mode === "desc" ? `<input class="lg-dec-prompt" data-dec-prompt value="${escapeHtml(state.prompt || "")}" placeholder="${escapeHtml(text(en, "输入想单独拆出的元素，例如：金色立体标题文字", "Describe the element to extract"))}">` : ""}
        ${isNb3 ? "" : `<label class="lg-dec-toggle"><input type="checkbox" data-dec-text${state.textRecognition ? " checked" : ""}><span>${escapeHtml(text(en, "提取文字", "Text"))}</span></label>`}
        <select class="lg-dec-res" data-dec-res aria-label="resolution">${resChoices.map((value) => `<option value="${value}"${activeRes === value ? " selected" : ""}>${value === "auto" ? escapeHtml(text(en, "自动", "Auto")) : value}</option>`).join("")}</select>
        ${isNb3 ? `<select class="lg-dec-res" data-dec-thinking aria-label="thinking level">${(["medium", "high"] as const).map((value) => `<option value="${value}"${activeThink === value ? " selected" : ""}>${escapeHtml(value === "medium" ? text(en, "思考:中", "Think:Med") : text(en, "思考:高", "Think:High"))}</option>`).join("")}</select>` : ""}
        ${isNb3 ? "" : `<select class="lg-dec-count" data-dec-count aria-label="max layers">${[4, 6, 10].map((value) => `<option value="${value}"${state.maxImages === value ? " selected" : ""}>${value}${escapeHtml(text(en, " 层", " layers"))}</option>`).join("")}</select>`}
        <button type="button" class="lg-dec-confirm" data-dec-confirm>${escapeHtml(text(en, "确认拆分", "Split"))}</button>
    </div>`;
}
/** 选中层的悬浮工具栏（纯前端，不消耗积分） */
function layerToolbarHtml(
  node: LayerGroupNodeLike,
  layer: CanvasLayer,
  en: boolean,
  rect: LayerRect
): string {
  const layers = Array.isArray(node.layers) ? node.layers : [];
  const rotation = layerRotationDegrees(layer);
  const flipX = Boolean(layer.flipX);
  const flipY = Boolean(layer.flipY);
  const visible = layer.visible !== false;
  const canDelete = layers.length > 1;
  const editOpen = String(node.editLayerId || '') === layer.id;
  const canUndoEdit =
    Array.isArray(layer.historyUrls) && layer.historyUrls.length > 0 && !node.editBusy;
  // 图层顶部居中；太靠上时翻到图层内部，避免被节点边界裁掉
  const centerX = (rect.x + rect.w / 2) * 100;
  const topPct = rect.y * 100;
  const below = topPct < 14;
  const flipHIcon = `<svg class="lg-tb-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7 4.5 12 9 17V7Z"/><path d="M15 7l4.5 5-4.5 5V7Z" fill="currentColor" fill-opacity=".18"/></svg>`;
  const flipVIcon = `<svg class="lg-tb-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h18" stroke-dasharray="2 2"/><path d="M7 9 12 4.5 17 9H7Z"/><path d="M7 15l5 4.5L17 15H7Z" fill="currentColor" fill-opacity=".18"/></svg>`;
  return `<div class="lg-layer-toolbar${below ? ' is-below' : ''}" data-lg-toolbar="${escapeHtml(layer.id)}" role="toolbar" aria-label="${escapeHtml(
    text(en, '图层工具', 'Layer tools')
  )}" style="left:${centerX.toFixed(3)}%;top:${topPct.toFixed(3)}%">
        <button type="button" class="lg-tb-btn lg-tb-edit${editOpen ? ' is-on' : ''}" data-lg-tool="edit" title="${escapeHtml(
          editOpen ? text(en, '退出改图', 'Exit edit') : text(en, '改图（Seedream 5.5）', 'AI edit (Seedream 5.5)')
        )}" aria-pressed="${editOpen}" aria-label="edit"><i data-lucide="wand-2"></i></button>
        ${
          canUndoEdit
            ? `<button type="button" class="lg-tb-btn" data-lg-tool="undoEdit" title="${escapeHtml(
                text(en, '撤回上一版', 'Restore previous version')
              )}" aria-label="undo-edit"><i data-lucide="undo-2"></i></button>`
            : ''
        }
        <span class="lg-tb-sep" aria-hidden="true"></span>
        <button type="button" class="lg-tb-btn" data-lg-tool="rotate" title="${escapeHtml(
          text(en, '向右旋转 90°', 'Rotate 90° clockwise')
        )}" aria-label="rotate"><i data-lucide="rotate-cw"></i>${
          rotation ? `<b class="lg-tb-deg">${Math.round(rotation)}°</b>` : ''
        }</button>
        <button type="button" class="lg-tb-btn${flipX ? ' is-on' : ''}" data-lg-tool="flipx" title="${escapeHtml(
          text(en, '水平翻转', 'Flip horizontal')
        )}" aria-pressed="${flipX}" aria-label="flip-x">${flipHIcon}</button>
        <button type="button" class="lg-tb-btn${flipY ? ' is-on' : ''}" data-lg-tool="flipy" title="${escapeHtml(
          text(en, '垂直翻转', 'Flip vertical')
        )}" aria-pressed="${flipY}" aria-label="flip-y">${flipVIcon}</button>
        <span class="lg-tb-sep" aria-hidden="true"></span>
        <button type="button" class="lg-tb-btn" data-lg-tool="download" title="${escapeHtml(
          text(en, '单独下载（含变换）', 'Download layer (baked)')
        )}" aria-label="download"><i data-lucide="download"></i></button>
        <button type="button" class="lg-tb-btn" data-lg-tool="focus" title="${escapeHtml(
          text(en, '全屏编辑', 'Focus view')
        )}" aria-label="focus"><i data-lucide="maximize-2"></i></button>
        <button type="button" class="lg-tb-btn" data-lg-tool="hide" title="${escapeHtml(
          text(en, '隐藏 / 显示', 'Hide / show')
        )}" aria-pressed="${visible}" aria-label="hide"><i data-lucide="${visible ? 'eye' : 'eye-off'}"></i></button>
        <button type="button" class="lg-tb-btn is-danger" data-lg-tool="delete"${
          canDelete ? '' : ' disabled'
        } title="${escapeHtml(
          canDelete ? text(en, '删除图层', 'Delete layer') : text(en, '至少保留 1 个图层', 'Keep at least one layer')
        )}" aria-label="delete"><i data-lucide="trash-2"></i></button>
    </div>`;
}

/** 全屏编辑：节点内的放大居中预览（带当前变换） */
function layerFocusOverlayHtml(node: LayerGroupNodeLike, layer: CanvasLayer, en: boolean): string {
  const transform = layerTransformCss(layer);
  const rotation = Math.round(layerRotationDegrees(layer));
  const meta = [
    layer.imgW && layer.imgH ? `${layer.imgW}×${layer.imgH}` : '',
    rotation ? `${rotation}°` : '',
    layer.flipX ? text(en, '水平翻转', 'Flip H') : '',
    layer.flipY ? text(en, '垂直翻转', 'Flip V') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return `<div class="lg-focus" data-lg-focus="${escapeHtml(layer.id)}">
        <div class="lg-focus-stage">
            <img src="${escapeHtml(layerThumbSrc(layer))}" alt="" draggable="false"${
              transform ? ` style="transform:${transform}"` : ''
            }>
        </div>
        <div class="lg-focus-bar">
            <span class="lg-focus-name">${escapeHtml(layerDisplayName(layer, en))}</span>
            ${meta ? `<span class="lg-focus-meta">${escapeHtml(meta)}</span>` : ''}
            <button type="button" class="lg-tb-btn" data-lg-tool="focus" title="${escapeHtml(
              text(en, '退出全屏', 'Exit focus')
            )}" aria-label="close"><i data-lucide="x"></i></button>
        </div>
    </div>`;
}

function layerRowHtml(node: LayerGroupNodeLike, layer: CanvasLayer, en: boolean): string {
  const selected = layer.id === String(node.selectedLayerId || '');
  const isBase = Boolean(layer.isBase) || Number(layer.zIndex) === 0;
  const locked = isBase || Boolean(layer.locked);
  const visible = layer.visible !== false;
  const name = layerDisplayName(layer, en);
  const recognized = String(layer.recognizedText || '').trim();
  const hasText = Boolean(recognized);
  return `<div class="lg-row${selected ? ' is-selected' : ''}${isBase ? ' is-base' : ''}${visible ? '' : ' is-hidden'}" data-lg-row="${escapeHtml(layer.id)}" role="listitem">
        <span class="lg-row-thumb"><img src="${escapeHtml(layerThumbSrc(layer))}" alt="" draggable="false" loading="lazy" decoding="async"></span>
        <span class="lg-row-main">
            <span class="lg-row-name" title="${escapeHtml(layer.description || name)}">${escapeHtml(name)}</span>
            <span class="lg-row-meta">${escapeHtml(
              isBase
                ? text(en, '底图', 'Base')
                : layerHasBox(layer)
                  ? text(en, '已定位', 'Positioned')
                  : text(en, '自由适配', 'Free fit')
            )}</span>
        </span>
        ${
          hasText
            ? `<button type="button" class="lg-row-text" data-lg-text="${escapeHtml(
                layer.id
              )}" title="${escapeHtml(
                `${text(en, '识别文字（点击展开）', 'Recognized text (click to expand)')}\n${recognized.slice(0, 300)}`
              )}" aria-label="T"><b>T</b></button>`
            : ''
        }
        <span class="lg-row-actions">
            <button type="button" class="lg-icon-btn" data-lg-extract="${escapeHtml(
              layer.id
            )}" title="${escapeHtml(
              text(en, '拆出为节点', 'Extract as node')
            )}" aria-label="extract"><i data-lucide="external-link" class="w-3.5 h-3.5"></i></button>

            <button type="button" class="lg-icon-btn${visible ? ' is-on' : ''}" data-lg-eye="${escapeHtml(
              layer.id
            )}" title="${escapeHtml(text(en, '显示 / 隐藏', 'Show / hide'))}" aria-pressed="${visible}"><i data-lucide="${
              visible ? 'eye' : 'eye-off'
            }" class="w-3.5 h-3.5"></i></button>
            <button type="button" class="lg-icon-btn${locked ? ' is-on' : ''}" data-lg-lock="${escapeHtml(
              layer.id
            )}" title="${escapeHtml(text(en, '锁定 / 解锁', 'Lock / unlock'))}" aria-pressed="${locked}"${
              isBase ? ' disabled' : ''
            }><i data-lucide="${locked ? 'lock' : 'unlock'}" class="w-3.5 h-3.5"></i></button>
        </span>
    </div>
    ${
      hasText
        ? `<div class="lg-text-pop" data-lg-text-pop="${escapeHtml(layer.id)}" hidden>
             <pre>${escapeHtml(recognized)}</pre>
             <div class="lg-text-actions">
                 <button type="button" class="lg-text-copy" data-lg-copy="${escapeHtml(layer.id)}">${escapeHtml(
                   text(en, '复制文字', 'Copy text')
                 )}</button>
                 <button type="button" class="lg-text-copy lg-text-node" data-lg-to-text="${escapeHtml(
                   layer.id
                 )}"><i data-lucide="type" class="w-3 h-3"></i>${escapeHtml(
                   text(en, '提取为文本节点', 'Extract as text node')
                 )}</button>
             </div>
           </div>`
        : ''
    }`;
}

function layerPanelHtml(node: LayerGroupNodeLike, en: boolean): string {
  const layersTopDown = sortedLayers(node).reverse();
  const count = layersTopDown.length;
  const rows = layersTopDown.map((layer) => layerRowHtml(node, layer, en)).join('');
  const temporary = layersTopDown.some((layer) => layer.temporary);
  return `<aside class="lg-panel" aria-label="${escapeHtml(text(en, '图层管理', 'Layers'))}">
        <div class="lg-panel-head">
            <span class="lg-panel-title">${escapeHtml(text(en, '图层', 'Layers'))} ${count}</span>
            ${
              temporary
                ? `<span class="lg-temp-badge" title="${escapeHtml(
                    text(en, '部分图层仍是 24 小时临时链接', 'Some layers still use 24h temporary URLs')
                  )}">24h</span>`
                : ''
            }
        </div>
        <div class="lg-panel-list" role="list">${rows}</div>
    </aside>`;
}

function layerFooterHtml(node: LayerGroupNodeLike, en: boolean): string {
  const busy = Boolean(node.merging);
  const exporting = String(node.exporting || '').trim();
  const baseW = Number(node.baseWidth || 0);
  const baseH = Number(node.baseHeight || 0);
  const sizeLabel = baseW > 0 && baseH > 0 ? `${baseW}×${baseH}` : '';
  const errText = String(node.exportError || node.mergeError || '').trim();
  const anyBusy = busy || Boolean(exporting);
  const mode = layerExportSizeMode(node);
  const sourceSize = layerSourceSize(node);
  // 仅在「原图尺寸有效且与模型底图尺寸不同」时出现，尺寸一致时界面与旧版完全一致
  const showSizeToggle = layerSizeToggleAvailable(node);
  const sizeToggle = showSizeToggle
    ? `<span class="lg-size-toggle" role="group" aria-label="${escapeHtml(
        text(en, '导出分辨率', 'Export resolution')
      )}">
            <button type="button" class="lg-size-btn${mode === 'model' ? ' is-on' : ''}" data-lg-size-mode="model" aria-pressed="${
              mode === 'model'
            }">${escapeHtml(text(en, '模型', 'Model'))} ${Math.round(baseW)}×${Math.round(baseH)}</button>
            <button type="button" class="lg-size-btn${mode === 'source' ? ' is-on' : ''}" data-lg-size-mode="source" aria-pressed="${
              mode === 'source'
            }">${escapeHtml(text(en, '原始像素', 'Source px'))} ${sourceSize!.w}×${sourceSize!.h}</button>
        </span>`
    : '';
  const exportItems = (
    ['psd', 'png-aligned', 'original'] as LayerExportKind[]
  )
    .map(
      (kind) =>
        `<button type="button" role="menuitem" data-lg-export="${kind}"${
          anyBusy ? ' disabled' : ''
        }>${escapeHtml(text(en, LAYER_EXPORT_LABELS[kind].zh, LAYER_EXPORT_LABELS[kind].en))}</button>`
    )
    .join('') +
    (normalizePsAnchor(node.psAnchor)
      ? `<div class="lg-export-sep" role="separator"></div>` +
        (['ps-png', 'ps-psd'] as LayerExportKind[])
          .map(
            (kind) =>
              `<button type="button" role="menuitem" data-lg-export="${kind}"${
                anyBusy ? ' disabled' : ''
              }>${escapeHtml(text(en, LAYER_EXPORT_LABELS[kind].zh, LAYER_EXPORT_LABELS[kind].en))}</button>`
          )
          .join('')
      : '');
  return `<div class="lg-footer">
        <span class="lg-footer-copy">
            <span class="lg-footer-hint">${escapeHtml(
              text(en, '调整图层位置或尺寸，合并生成新图片（不消耗积分）', 'Adjust layers, then merge to a new image (no credits)')
            )}${!showSizeToggle && sizeLabel ? ` · ${escapeHtml(sizeLabel)}` : ''}</span>
            ${sizeToggle}
            ${
              errText
                ? `<span class="lg-footer-error" title="${escapeHtml(errText)}">${escapeHtml(
                    errText.slice(0, 120)
                  )}</span>`
                : ''
            }
        </span>
        <span class="lg-export-wrap">
            <button type="button" class="lg-export-btn${exporting ? ' is-busy' : ''}" data-lg-export-toggle="1" aria-haspopup="menu" aria-expanded="false"${anyBusy ? ' disabled' : ''}>
                <i data-lucide="${exporting ? 'loader-circle' : 'download'}" class="w-3.5 h-3.5${exporting ? ' lg-spin' : ''}"></i>
                <span>${escapeHtml(exporting ? text(en, '导出中…', 'Exporting…') : text(en, '导出 ▾', 'Export ▾'))}</span>
            </button>
            <div class="lg-export-menu" role="menu" hidden>${exportItems}</div>
        </span>
        <button type="button" class="lg-merge-btn${busy ? ' is-busy' : ''}" data-lg-merge="1"${anyBusy ? ' disabled' : ''}>
            <i data-lucide="${busy ? 'loader-circle' : 'layers-2'}" class="w-3.5 h-3.5${busy ? ' lg-spin' : ''}"></i>
            <span>${escapeHtml(
              busy ? text(en, '合并中…', 'Merging…') : text(en, '合并', 'Merge')
            )}</span>
        </button>
    </div>`;
}

function layerStatusPanelHtml(node: LayerGroupNodeLike, en: boolean): string {
  const status = String(node.runStatus || 'idle');
  const queued = status === 'queued';
  const label = queued
    ? text(en, '排队中…', 'Queued…')
    : text(en, '运行中…', 'Running…');
  const source = String(node.sourceUrl || '').trim();
  const options = node.decomposeOptions || {};
  const detail = [
    `${text(en, '最多', 'max')} ${Number(options.maxImages || LAYER_DECOMPOSE_DEFAULTS.maxImages)} ${text(en, '层', 'layers')}`,
    String(options.resolution || LAYER_DECOMPOSE_DEFAULTS.resolution),
    options.textRecognition ? text(en, '识别文字', 'text on') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return `<div class="lg-status" role="status" aria-live="polite">
        <div class="lg-status-main">
            <i data-lucide="loader-circle" class="lg-spin"></i>
            <div class="lg-status-copy">
                <div class="lg-status-title">${escapeHtml(label)}</div>
                <div class="lg-status-sub">${escapeHtml(text(en, 'Seedream 5.5 图层拆分', 'Seedream 5.5 layer decomposition'))} · ${escapeHtml(detail)}</div>
            </div>
        </div>
        ${source ? `<div class="lg-status-thumb"><img src="${escapeHtml(source)}" alt="" draggable="false" decoding="async"></div>` : ''}
        <div class="lg-status-bar"><span></span></div>
    </div>`;
}

function layerFailedPanelHtml(node: LayerGroupNodeLike, en: boolean): string {
  const message = String(node.error || '').trim() || text(en, '图层拆分失败', 'Layer decomposition failed');
  return `<div class="lg-status is-failed" role="alert">
        <div class="lg-status-main">
            <i data-lucide="triangle-alert"></i>
            <div class="lg-status-copy">
                <div class="lg-status-title">${escapeHtml(text(en, '拆层失败', 'Decompose failed'))}</div>
                <div class="lg-status-sub">${escapeHtml(message)}</div>
            </div>
        </div>
        <button type="button" class="lg-retry-btn" data-lg-retry="1"><i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i><span>${escapeHtml(
          text(en, '重试', 'Retry')
        )}</span></button>
    </div>`;
}

export function renderLayerGroupBodyHtml(node: LayerGroupNodeLike, opts: { en: boolean }): string {
  const en = Boolean(opts?.en);
  const status = String(node.runStatus || 'idle');
  if (status === 'queued' || status === 'running') return layerStatusPanelHtml(node, en);
  if (status === 'failed') return layerFailedPanelHtml(node, en);
  const layers = sortedLayers(node);
  if (!layers.length) {
    return `<div class="lg-status"><div class="lg-status-main"><i data-lucide="layers"></i><div class="lg-status-copy"><div class="lg-status-title">${escapeHtml(
      text(en, '暂无图层', 'No layers yet')
    )}</div><div class="lg-status-sub">${escapeHtml(
      text(en, '重新拆层以生成图层', 'Re-run decomposition to build layers')
    )}</div></div></div></div>`;
  }
  const focusLayer = findLayer(node, String(node.focusLayerId || ''));
  return `<div class="lg-main">
        ${layerCanvasHtml(node, en)}
        ${node.layersDrawerOpen === true ? layerPanelHtml(node, en) : ''}
        ${focusLayer ? layerFocusOverlayHtml(node, focusLayer, en) : ''}
    </div>
    ${layerFooterHtml(node, en)}`;
}

/* ------------------------------------------------------------------ */
/* 交互：画布内图层拖拽 / 缩放                                          */
/* ------------------------------------------------------------------ */

function findLayer(node: LayerGroupNodeLike, layerId: string): CanvasLayer | null {
  const list = Array.isArray(node.layers) ? node.layers : [];
  return list.find((layer) => layer.id === layerId) || null;
}

function paintLayerSelection(el: HTMLElement, node: LayerGroupNodeLike): void {
  const selectedId = String(node.selectedLayerId || '');
  el.querySelectorAll('.lg-layer').forEach((layerEl) => {
    layerEl.classList.toggle('is-selected', layerEl.getAttribute('data-lg-layer') === selectedId);
  });
  el.querySelectorAll('.lg-row').forEach((rowEl) => {
    rowEl.classList.toggle('is-selected', rowEl.getAttribute('data-lg-row') === selectedId);
  });
  el.querySelectorAll('.lg-text-pop').forEach((pop) => {
    const keepId = pop.getAttribute('data-lg-text-pop');
    if (keepId !== selectedId) pop.setAttribute('hidden', '');
  });
}

function rectResize(
  start: LayerRect,
  handle: string,
  dx: number,
  dy: number,
  lockAspect: boolean
): LayerRect {
  const west = handle.includes('w');
  const north = handle.includes('n');
  let w = start.w + (west ? -dx : dx);
  let h = start.h + (north ? -dy : dy);
  if (lockAspect) {
    // 等比：宽高按同一比例缩放（跟随更大的那个方向）
    const s = Math.max(w / Math.max(start.w, 1e-4), h / Math.max(start.h, 1e-4));
    w = start.w * s;
    h = start.h * s;
  }
  w = clamp(w, 0.02, 6);
  h = clamp(h, 0.02, 6);
  const x = west ? start.x + (start.w - w) : start.x;
  const y = north ? start.y + (start.h - h) : start.y;
  return { x: clamp(x, -1.5, 2.5), y: clamp(y, -1.5, 2.5), w, h };
}

function applyLayerRectDom(layerEl: HTMLElement, rect: LayerRect): void {
  layerEl.style.left = `${(rect.x * 100).toFixed(3)}%`;
  layerEl.style.top = `${(rect.y * 100).toFixed(3)}%`;
  layerEl.style.width = `${(rect.w * 100).toFixed(3)}%`;
  layerEl.style.height = `${(rect.h * 100).toFixed(3)}%`;
}

function bindLayerManipulation(
  el: HTMLElement,
  node: LayerGroupNodeLike,
  host: LayerGroupHost
): void {
  const canvasEl = el.querySelector<HTMLElement>('.lg-canvas');
  if (!canvasEl) return;
  const frame = layerFrameSize(node);
  const baseW = frame.w;
  const baseH = frame.h;
  canvasEl.querySelectorAll<HTMLElement>('.lg-layer').forEach((layerEl) => {
    const layerId = layerEl.getAttribute('data-lg-layer') || '';
    const layer = findLayer(node, layerId);
    if (!layer) return;
    let rect = resolveLayerRect(layer, baseW, baseH);

    const commit = () => {
      layer.rect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
      // 用户手动摆过就以 rect 为准：清掉 API 的 boundingBox 与「自动适配」标记
      delete layer.boundingBox;
      layer.rectAuto = false;
      host.patch(node.id, { layers: node.layers });
    };

    // 节点根用 mousedown 启动整块拖拽：图层上必须同时拦 mousedown，
    // 否则会出现「图层和节点一起被拖动」。
    layerEl.addEventListener('mousedown', (event) => {
      event.stopPropagation();
      if (event.cancelable) event.preventDefault();
    });

    layerEl.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0) return;
        // 阻止冒泡：否则会触发整张画布的节点拖拽 / 平移手势
        event.stopPropagation();
        event.preventDefault();
        const target = event.target as HTMLElement | null;
        const handleEl = target?.closest('[data-lg-handle]') as HTMLElement | null;
        const handle = handleEl?.getAttribute('data-lg-handle') || '';
        if (String(node.selectedLayerId || '') !== layer.id) {
          node.selectedLayerId = layer.id;
          paintLayerSelection(el, node);
          host.patch(node.id, { selectedLayerId: layer.id });
          // 悬浮工具栏挂在「选中层」上：等这次手势结束再重建 DOM，避免拖拽中途被拆掉
          window.addEventListener('pointerup', () => host.rerender(node.id), {
            capture: true,
            once: true,
          });
        }
        if (layer.locked || layer.visible === false) return;
        const canvasRect = canvasEl.getBoundingClientRect();
        if (!canvasRect.width || !canvasRect.height) return;
        const start: LayerRect = { ...rect };
        const sx = event.clientX;
        const sy = event.clientY;
        let moved = false;

        const onMove = (moveEvent: PointerEvent) => {
          moveEvent.preventDefault();
          if (!moved && Math.hypot(moveEvent.clientX - sx, moveEvent.clientY - sy) < 2) return;
          moved = true;
          const dx = (moveEvent.clientX - sx) / canvasRect.width;
          const dy = (moveEvent.clientY - sy) / canvasRect.height;
          // 默认等比；按住 Alt / Shift 改为自由缩放（拖拽位移不受影响）
          const lockAspect = !(moveEvent.altKey || moveEvent.shiftKey);
          const next: LayerRect = handle
            ? rectResize(start, handle, dx, dy, lockAspect)
            : {
                // 至少留 12% 在画布内，避免把图层拖丢
                x: clamp(start.x + dx, -start.w + 0.12, 1 - 0.12),
                y: clamp(start.y + dy, -start.h + 0.12, 1 - 0.12),
                w: start.w,
                h: start.h,
              };
          rect = next;
          applyLayerRectDom(layerEl, next);
        };
        const finish = () => {
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', finish, true);
          window.removeEventListener('pointercancel', finish, true);
          el.classList.remove('is-dragging-layer');
          if (moved) commit();
        };
        el.classList.add('is-dragging-layer');
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', finish, true);
        window.addEventListener('pointercancel', finish, true);
      },
      { capture: true }
    );
  });
}

/* ------------------------------------------------------------------ */
/* 交互：悬浮图层面板                                                   */
/* ------------------------------------------------------------------ */

function bindPanelActions(el: HTMLElement, node: LayerGroupNodeLike, host: LayerGroupHost): void {
  const panel = el.querySelector('.lg-panel');
  if (!panel) return;
  const rerender = () => host.rerender(node.id);

  panel.querySelectorAll<HTMLElement>('.lg-row').forEach((rowEl) => {
    const layerId = rowEl.getAttribute('data-lg-row') || '';
    rowEl.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
    rowEl.addEventListener('click', (event) => {
      event.stopPropagation();
      const target = event.target as HTMLElement | null;
      if (target?.closest('button')) return;
      const layer = findLayer(node, layerId);
      if (!layer) return;
      node.selectedLayerId = layer.id;
      paintLayerSelection(el, node);
      host.patch(node.id, { selectedLayerId: layer.id });
      // 工具栏跟随选中层（点击行没有拖拽手势，可直接重建）
      host.rerender(node.id);
    });
  });

  panel.querySelectorAll<HTMLElement>('[data-lg-eye]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const layer = findLayer(node, btn.getAttribute('data-lg-eye') || '');
      if (!layer) return;
      layer.visible = layer.visible === false;
      host.patch(node.id, { layers: node.layers });
      rerender();
    });
  });

  panel.querySelectorAll<HTMLElement>('[data-lg-lock]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const layer = findLayer(node, btn.getAttribute('data-lg-lock') || '');
      if (!layer) return;
      if (layer.isBase || Number(layer.zIndex) === 0) return;
      layer.locked = !layer.locked;
      host.patch(node.id, { layers: node.layers });
      rerender();
    });
  });

  panel.querySelectorAll<HTMLElement>('[data-lg-text]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const layerId = btn.getAttribute('data-lg-text') || '';
      const pop = panel.querySelector<HTMLElement>(`[data-lg-text-pop="${CSS.escape(layerId)}"]`);
      if (!pop) return;
      const willShow = pop.hasAttribute('hidden');
      panel.querySelectorAll('.lg-text-pop').forEach((item) => item.setAttribute('hidden', ''));
      if (willShow) pop.removeAttribute('hidden');
    });
  });

  panel.querySelectorAll<HTMLElement>('[data-lg-copy]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const layer = findLayer(node, btn.getAttribute('data-lg-copy') || '');
      const value = String(layer?.recognizedText || '').trim();
      if (!value) return;
      void host.copyText(value);
    });
  });

  // 单层拆出为独立图片节点（用已转存的高清原图，保留 Alpha）
  panel.querySelectorAll<HTMLElement>('[data-lg-extract]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const layerId = btn.getAttribute('data-lg-extract') || '';
      if (!findLayer(node, layerId)) return;
      host.extractLayer(node.id, layerId);
    });
  });

  // 识别文字 → 独立文本节点
  panel.querySelectorAll<HTMLElement>('[data-lg-to-text]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const layerId = btn.getAttribute('data-lg-to-text') || '';
      const layer = findLayer(node, layerId);
      if (!layer || !String(layer.recognizedText || '').trim()) return;
      host.createTextNode(node.id, layerId);
    });
  });
}

/* ------------------------------------------------------------------ */
/* 交互：本地零成本合并导出                                             */
/* ------------------------------------------------------------------ */

/** 同源图片代理的签名票（<img> 带不了 Header，用签名或登录 Cookie） */
export type LayerProxyTickets = { exp: number; tickets: Record<string, string> };

export function isCrossOriginUrl(url: string): boolean {
  const raw = String(url || '').trim();
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('/')) return false;
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    return new URL(raw, window.location.origin).origin !== window.location.origin;
  } catch {
    return true;
  }
}

function sameOriginPathOf(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/')) return raw;
  if (raw.startsWith('data:') || raw.startsWith('blob:')) return '';
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.origin === window.location.origin) return `${parsed.pathname}${parsed.search}`;
  } catch {
    /* ignore */
  }
  return '';
}

/** 为跨域图片换取同源代理签名（失败不致命：未登录时仍可依赖 Cookie） */
export async function requestLayerProxyTickets(
  urls: string[]
): Promise<LayerProxyTickets | null> {
  const list = [...new Set((urls || []).filter((url) => isCrossOriginUrl(url)))];
  if (!list.length) return null;
  try {
    const res = await fetch('/api/ai/layer-image-tickets', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: list.slice(0, 80) }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as LayerProxyTickets | null;
    if (!data || typeof data !== 'object' || !data.tickets) return null;
    return data;
  } catch {
    return null;
  }
}

export function proxyImageSrc(url: string, tickets?: LayerProxyTickets | null): string {
  const raw = String(url || '').trim();
  if (!raw) return raw;
  const base = `/api/ai/layer-image-proxy?url=${encodeURIComponent(raw)}`;
  const sig = tickets?.tickets?.[raw];
  if (!sig) return base;
  return `${base}&exp=${encodeURIComponent(String(tickets!.exp))}&sig=${encodeURIComponent(sig)}`;
}

function loadImageElement(src: string, timeoutMs = 45000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (!src) {
      reject(new Error('图片地址为空'));
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const timer = window.setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      img.src = '';
      reject(new Error('图片加载超时'));
    }, timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('图片加载失败'));
    };
    img.src = src;
  });
}

/**
 * 可绘制（不污染 canvas）的图片加载：
 * 1) 站内 /uploads 或同源绝对地址 → 同源直读；
 * 2) 跨域（OSS 直链 / 上游临时链接）→ 先直连（多数 OSS 带 CORS），失败自动降级走同源代理重试；
 * 3) data/blob → 直接读。
 */
async function loadDrawableImage(
  url: string,
  tickets?: LayerProxyTickets | null
): Promise<HTMLImageElement> {
  const raw = String(url || '').trim();
  if (!raw) throw new Error('图片地址为空');
  if (raw.startsWith('data:') || raw.startsWith('blob:')) return loadImageElement(raw);
  const sameOrigin = sameOriginPathOf(raw);
  if (sameOrigin) return loadImageElement(sameOrigin);
  try {
    return await loadImageElement(raw);
  } catch (directError) {
    try {
      return await loadImageElement(proxyImageSrc(raw, tickets));
    } catch (proxyError) {
      throw new Error(
        `${(directError as Error).message}（同源代理亦失败：${(proxyError as Error).message}）`
      );
    }
  }
}

/** 在目标框内等比居中绘制（绝不拉伸变形）；layer 带翻转/旋转时按中心点变换 */
function drawContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement | null,
  dest: LayerRect,
  canvasW: number,
  canvasH: number,
  layer?: Pick<CanvasLayer, 'rotation' | 'flipX' | 'flipY'> | null
): void {
  if (!img) return;
  const box = containedDrawBox(
    Number((img as HTMLImageElement).naturalWidth || img.width || 0),
    Number((img as HTMLImageElement).naturalHeight || img.height || 0),
    dest,
    canvasW,
    canvasH
  );
  if (!box) return;
  // 离屏重采样必须显式开高质量，缩小回原图尺寸时文字/毛发边缘才锐利
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (layer && layerHasTransform(layer)) {
    drawLayerTransformed(ctx, img, box, layer);
    return;
  }
  ctx.drawImage(img, box.dx, box.dy, box.dw, box.dh);
}

/**
 * 「合并 / PSD / PNG 包」共用的像素框：把图层等比（contain）居中放进它在底图上的目标框。
 * 返回的是像素坐标，UI 预览与导出全部走这一套，避免两套算法产生 1-2px 偏移。
 * 注意：底图（isBase）绝对不要走这里 —— 底图必须 full-bleed 铺满，见 drawFullBleedLayer。
 */
export function containedDrawBox(
  imgW: number,
  imgH: number,
  dest: LayerRect,
  canvasW: number,
  canvasH: number
): { dx: number; dy: number; dw: number; dh: number } | null {
  const iw = imgW > 0 ? imgW : 0;
  const ih = imgH > 0 ? imgH : 0;
  if (!iw || !ih) return null;
  const boxW = dest.w * canvasW;
  const boxH = dest.h * canvasH;
  if (!(boxW > 0) || !(boxH > 0)) return null;
  const scale = Math.min(boxW / iw, boxH / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  return {
    dx: dest.x * canvasW + (boxW - dw) / 2,
    dy: dest.y * canvasH + (boxH - dh) / 2,
    dw,
    dh,
  };
}

/* ------------------------------------------------------------------ */
/* 底图 full-bleed：防 1px 透明缝 / 边缘半透明羽化 / 模型自带透明外框    */
/* ------------------------------------------------------------------ */

export type SourceCrop = { sx: number; sy: number; sw: number; sh: number };

/** 模型底图自带透明外框最多裁这么多像素，超过视为正常构图，不动 */
export const BASE_TRANSPARENT_BORDER_MAX = 4;

/**
 * 从 alpha 采样函数判断四边是否有「极窄的连续纯透明外框」。
 * 纯函数，便于离线自检；返回 null 表示不需要裁。
 */
export function transparentBorderCrop(
  width: number,
  height: number,
  alphaAt: (x: number, y: number) => number,
  maxBorder = BASE_TRANSPARENT_BORDER_MAX
): SourceCrop | null {
  if (!(width > 0) || !(height > 0)) return null;
  const isTransparent = (value: number) => value <= 2;
  const rowClear = (y: number) => {
    for (let x = 0; x < width; x += 1) if (!isTransparent(alphaAt(x, y))) return false;
    return true;
  };
  const colClear = (x: number) => {
    for (let y = 0; y < height; y += 1) if (!isTransparent(alphaAt(x, y))) return false;
    return true;
  };
  let top = 0;
  while (top < height && rowClear(top)) top += 1;
  let bottom = 0;
  while (bottom < height && rowClear(height - 1 - bottom)) bottom += 1;
  let left = 0;
  while (left < width && colClear(left)) left += 1;
  let right = 0;
  while (right < width && colClear(width - 1 - right)) right += 1;
  const borders = [top, bottom, left, right];
  // 全透明图 / 透明外框过宽（正常透明背景构图）：不裁
  if (borders.some((value) => value > maxBorder)) return null;
  if (!top && !bottom && !left && !right) return null;
  const sw = width - left - right;
  const sh = height - top - bottom;
  if (sw <= 0 || sh <= 0) return null;
  return { sx: left, sy: top, sw, sh };
}

const baseCropCache = new Map<string, SourceCrop | null>();

/**
 * 检测底图自身四边是否有 <=4px 的纯透明外框（真实浏览器用 canvas 采样像素）。
 * 结果按 URL 缓存；检测失败一律按「不裁」处理。
 */
export function detectBaseCrop(
  img: HTMLImageElement | null,
  cacheKey: string
): SourceCrop | null {
  if (!img) return null;
  const key = String(cacheKey || '');
  if (key && baseCropCache.has(key)) return baseCropCache.get(key) ?? null;
  const w = Math.max(0, Number((img as HTMLImageElement).naturalWidth || img.width || 0));
  const h = Math.max(0, Number((img as HTMLImageElement).naturalHeight || img.height || 0));
  let crop: SourceCrop | null = null;
  if (w > 0 && h > 0) {
    try {
      const canvas = document.createElement('canvas');
      // 标记为「探测用画布」，离线自检据此把它排除在绘制断言之外
      canvas.setAttribute?.('data-lg-probe', '1');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        crop = transparentBorderCrop(w, h, (x, y) => data[(y * w + x) * 4 + 3]);
      }
    } catch {
      crop = null;
    }
  }
  if (key) baseCropCache.set(key, crop);
  return crop;
}

/**
 * 底图铺满目标画布（绝对绕过 containedDrawBox 居中）：
 * 1) 先在 (-2,-2,W+4,H+4) 外扩画一次垫底 —— 高质量插值在边缘产生的半透明羽化会被这层填实；
 * 2) 再在 (0,0,W,H) 精确覆盖，保证像素严格对齐、无 1px 透明缝。
 */
export function drawFullBleedLayer(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  crop: SourceCrop | null,
  targetW: number,
  targetH: number
): void {
  if (!ctx || !img) return;
  const iw = Math.max(0, Number((img as HTMLImageElement).naturalWidth || img.width || 0));
  const ih = Math.max(0, Number((img as HTMLImageElement).naturalHeight || img.height || 0));
  if (!iw || !ih) return;
  const source: SourceCrop = crop || { sx: 0, sy: 0, sw: iw, sh: ih };
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // 1) 外扩 2px 垫底（抹掉缩放产生的边缘半透明）
  ctx.drawImage(
    img,
    source.sx,
    source.sy,
    source.sw,
    source.sh,
    -2,
    -2,
    targetW + 4,
    targetH + 4
  );
  // 2) 精确覆盖目标区域
  ctx.drawImage(img, source.sx, source.sy, source.sw, source.sh, 0, 0, targetW, targetH);
}

/** 底图声明为 opaque（或未声明）时，把像素 alpha 补成 255，避免半透明边缘进入 PSD */
export function clampOpaqueAlpha(imageData: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): void {
  const data = imageData?.data;
  if (!data) return;
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
}

/** 底图是否应该按「不透明」处理：只有上游明确声明 transparent 才保留 alpha */
function baseShouldBeOpaque(layer: CanvasLayer): boolean {
  return layer.background !== 'transparent';
}

export type ComposeResult = { blob: Blob; width: number; height: number };

/**
 * 前端离屏 canvas 像素级合成：尺寸取底图原始分辨率（默认），
 * 或按节点 exportSizeMode='source' 取原图真实像素；按 zIndex 升序叠加可见图层。
 * 纯本地，不调用任何计费接口。
 */
export async function composeLayerGroupBlob(node: LayerGroupNodeLike): Promise<ComposeResult> {
  const base = baseLayerOf(node);
  const visible = sortedLayers(node).filter((layer) => layer.visible !== false);
  if (!visible.length) throw new Error('没有可合并的图层');
  // 跨域图层先换同源代理签名，避免 OSS 无 CORS 头时 canvas 被污染
  const tickets = await requestLayerProxyTickets(visible.map((layer) => layer.imageUrl));
  const baseImg = base ? await loadDrawableImage(base.imageUrl, tickets) : null;
  const frame = layerFrameSize(node);
  const baseNaturalW = baseImg
    ? Math.max(1, Number(baseImg.naturalWidth || baseImg.width || 0))
    : Math.max(1, frame.w);
  const baseNaturalH = baseImg
    ? Math.max(1, Number(baseImg.naturalHeight || baseImg.height || 0))
    : Math.max(1, frame.h);
  const sizeMode = layerExportFrameSrc(node);
  // 'source'：严格用原图真实像素；'model'：沿用底图分辨率（行为不变）
  const width = sizeMode.useSource ? sizeMode.sourceWidth : baseNaturalW;
  const height = sizeMode.useSource ? sizeMode.sourceHeight : baseNaturalH;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布');
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  for (const layer of visible) {
    if (base && layer === base && baseImg) {
      // 底图绝对 full-bleed：绕开 contain 居中，避免 1px 透明缝；
      // 若底图被施加了翻转/旋转，则绕到中心点变换绘制（旋转后角落可能出画，属预期）
      if (layerHasTransform(layer)) {
        drawLayerTransformed(ctx, baseImg, { dx: 0, dy: 0, dw: width, dh: height }, layer);
      } else {
        drawFullBleedLayer(ctx, baseImg, detectBaseCrop(baseImg, base.imageUrl), width, height);
      }
      continue;
    }
    // bbox 的 absolute 坐标属于「模型底图」像素空间，先换算成归一化 rect 再映射到目标画布
    let img: HTMLImageElement | null = baseImg;
    if (!baseImg || layer !== base) {
      try {
        img = await loadDrawableImage(layer.imageUrl, tickets);
      } catch (error) {
        throw new Error(`图层「${layerDisplayName(layer, false)}」加载失败：${(error as Error).message}`);
      }
    }
    fillLayerNaturalSize(layer, img);
    const rect = resolveLayerRect(layer, baseNaturalW, baseNaturalH);
    drawContained(ctx, img, rect, width, height, layer);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('canvas.toBlob 导出失败'));
    }, 'image/png');
  });
  return { blob, width, height };
}

/* ------------------------------------------------------------------ */
/* 导出：分层 PSD / 对齐画布 PNG 包 / 原始高清切片包（全前端、零计费）  */
/* ------------------------------------------------------------------ */

export type LayerExportKind = 'psd' | 'png-aligned' | 'original' | 'ps-png' | 'ps-psd';

export const LAYER_EXPORT_LABELS: Record<LayerExportKind, { zh: string; en: string }> = {
  psd: { zh: '分层 PSD（.psd）', en: 'Layered PSD (.psd)' },
  'png-aligned': { zh: '对齐画布 PNG 包（.zip）', en: 'Aligned PNG pack (.zip)' },
  original: { zh: '原始高清切片包（.zip）', en: 'Original slices (.zip)' },
  'ps-png': {
    zh: '回原 PS 位置 · 透明 PNG（.png）',
    en: 'Back to PS position · transparent PNG',
  },
  'ps-psd': {
    zh: '回原 PS 位置 · 分层 PSD（.psd）',
    en: 'Back to PS position · layered PSD',
  },
};

/** 「拆出为节点」的标题：${原图名}_${图层名} */
export function layerNodeTitle(
  originalName: string,
  layer: CanvasLayer,
  en: boolean
): string {
  const source = String(originalName || '')
    .replace(/\.[^.]+$/, '')
    .trim();
  const prefix = source || text(en, '图片', 'image');
  return `${prefix}_${layerDisplayName(layer, en)}`;
}

function safeFileBase(name: string, fallback: string): string {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

/** 对齐画布 PNG 包里的文件名：00_背景.png / 01_图层名.png */
export function alignedPngName(index: number, layer: CanvasLayer, en: boolean): string {
  const pad = String(Math.max(0, index)).padStart(2, '0');
  const isBase = Boolean(layer.isBase) || Number(layer.zIndex) === 0;
  const label = isBase ? '背景' : layerDisplayName(layer, en);
  return `${pad}_${safeFileBase(label, '图层')}.png`;
}

/** 原始切片包里的文件名：保留原扩展名 */
export function originalSliceName(index: number, layer: CanvasLayer, en: boolean): string {
  const pad = String(Math.max(0, index)).padStart(2, '0');
  const isBase = Boolean(layer.isBase) || Number(layer.zIndex) === 0;
  const label = isBase ? '背景' : layerDisplayName(layer, en);
  const extMatch = /\.(png|jpe?g|webp|bmp|avif)(?:\?|$)/i.exec(String(layer.imageUrl || ''));
  const ext = (extMatch?.[1] || 'png').toLowerCase();
  return `${pad}_${safeFileBase(label, 'layer')}.${ext}`;
}

export type PsdChildInput = {
  name: string;
  left: number;
  top: number;
  hidden: boolean;
  imageData: { width: number; height: number; data: Uint8ClampedArray };
};

export type LayerExportBox = { dx: number; dy: number; dw: number; dh: number };

/** PSD 图层元信息（纯函数）：顺序沿用传入顺序（导出侧按 zIndex 升序），left/top 由 buildPsdDocument 取整 */
export function psdChildSpecs(
  layers: Array<{ layer: CanvasLayer; box: LayerExportBox; isBase: boolean }>,
  en: boolean
): Array<{ name: string; left: number; top: number; hidden: boolean }> {
  return layers.map((item) => ({
    name: item.isBase ? '背景' : layerDisplayName(item.layer, en),
    left: item.box.dx,
    top: item.box.dy,
    hidden: item.layer.visible === false,
  }));
}

export type PsdDocumentInput = {
  width: number;
  height: number;
  children: PsdChildInput[];
};

/**
 * PSD 文档对象（纯函数，方便离线自检）：尺寸 = 底图原始分辨率，
 * children 按 zIndex 升序（底 → 顶），left/top 取整像素。
 */
export function buildPsdDocument(input: PsdDocumentInput): {
  width: number;
  height: number;
  children: Array<{
    name: string;
    left: number;
    top: number;
    hidden: boolean;
    imageData: { width: number; height: number; data: Uint8ClampedArray };
  }>;
} {
  return {
    width: Math.max(1, Math.round(input.width)),
    height: Math.max(1, Math.round(input.height)),
    children: input.children.map((child) => ({
      name: String(child.name || 'layer').slice(0, 120),
      left: Math.round(Number(child.left) || 0),
      top: Math.round(Number(child.top) || 0),
      hidden: Boolean(child.hidden),
      imageData: child.imageData,
    })),
  };
}

function createOffscreenCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/** 拿到真实像素后回填 imgW/imgH（rectAuto 的图层会据此重算适配框） */
function fillLayerNaturalSize(layer: CanvasLayer, img: HTMLImageElement | null): void {
  if (!layer || !img) return;
  const w = Number((img as HTMLImageElement).naturalWidth || img.width || 0);
  const h = Number((img as HTMLImageElement).naturalHeight || img.height || 0);
  if (w > 0 && !Number(layer.imgW)) layer.imgW = w;
  if (h > 0 && !Number(layer.imgH)) layer.imgH = h;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('canvas.toBlob 导出失败'));
    }, 'image/png');
  });
}

export function downloadBlobFile(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = String(filename || 'export');
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 4000);
}

type ResolvedLayer = {
  layer: CanvasLayer;
  img: HTMLImageElement;
  /** 相对底图画布（base natural）的像素框 */
  box: { dx: number; dy: number; dw: number; dh: number };
  isBase: boolean;
  /** 底图自身 <=4px 的透明外框裁剪；非底图恒为 null */
  crop: SourceCrop | null;
};

/**
 * 统一解析：CORS 安全加载每层图片 + 用 layerFrameSize/contain 算出精确像素框。
 * PSD、PNG 包、合并都复用这一份数据。
 * exportSizeMode='source' 时目标画布换成原图真实像素，底图整幅铺满（无 1px 缝）。
 */
async function resolveExportLayers(node: LayerGroupNodeLike): Promise<{
  width: number;
  height: number;
  layers: ResolvedLayer[];
}> {
  const base = baseLayerOf(node);
  const ordered = sortedLayers(node);
  if (!ordered.length) throw new Error('没有可导出的图层');
  const tickets = await requestLayerProxyTickets(ordered.map((layer) => layer.imageUrl));
  const baseImg = base ? await loadDrawableImage(base.imageUrl, tickets) : null;
  const frame = layerFrameSize(node);
  const baseNaturalW = baseImg
    ? Math.max(1, Number(baseImg.naturalWidth || baseImg.width || 0))
    : Math.max(1, frame.w);
  const baseNaturalH = baseImg
    ? Math.max(1, Number(baseImg.naturalHeight || baseImg.height || 0))
    : Math.max(1, frame.h);
  const sizeMode = layerExportFrameSrc(node);
  const width = sizeMode.useSource ? sizeMode.sourceWidth : baseNaturalW;
  const height = sizeMode.useSource ? sizeMode.sourceHeight : baseNaturalH;
  const layers: ResolvedLayer[] = [];
  for (const layer of ordered) {
    const isBase = Boolean(base) && layer === base;
    const img = isBase && baseImg ? baseImg : await loadDrawableImage(layer.imageUrl, tickets);
    // 真实像素先回填，rectAuto 的图层才能算出正确的 contain 框
    fillLayerNaturalSize(layer, img);
    // bbox 的 absolute 坐标属于模型底图像素空间；先归一化再映射到目标画布
    const rect = isBase ? { x: 0, y: 0, w: 1, h: 1 } : resolveLayerRect(layer, baseNaturalW, baseNaturalH);
    const box = isBase
      ? // 底图始终 full-bleed（source 模式下这正是消除边缘透明缝的关键）
        { dx: 0, dy: 0, dw: width, dh: height }
      : containedDrawBox(
          Number(img.naturalWidth || img.width || 0),
          Number(img.naturalHeight || img.height || 0),
          rect,
          width,
          height
        ) || { dx: 0, dy: 0, dw: width, dh: height };
    layers.push({
      layer,
      img,
      box,
      isBase,
      crop: isBase ? detectBaseCrop(baseImg, base.imageUrl) : null,
    });
  }
  return { width, height, layers };
}

export type PsdExportResult = { blob: Blob; width: number; height: number; layerCount: number };

/**
 * 分层 PSD：每层按 (dw, dh) 画到独立临时 canvas，写入 name / left=round(dx) / top=round(dy) / hidden=!visible。
 * 底图强制 full-bleed 且 opaque 时补实 alpha（防止顶部/底部 1px 透明缝），最后以 writePsd 导出。
 */
export async function exportLayerPsdBlob(node: LayerGroupNodeLike, en = false): Promise<PsdExportResult> {
  const { width, height, layers } = await resolveExportLayers(node);
  const specs = psdChildSpecs(layers, en);
  const children: PsdChildInput[] = [];
  layers.forEach((item, index) => {
    const spec = specs[index];
    const rotation = layerRotationDegrees(item.layer);
    // 旋转层：临时画布扩成旋转外接框，left/top 按旋转中心换算，保证边角不被裁
    const placement = layerPsdPlacement(item.box, item.layer);
    const canvas = createOffscreenCanvas(placement.canvasW, placement.canvasH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建离屏画布');
    // 高分图层缩到原图尺寸时保持边缘锐利
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (rotation) {
      // 内容保持原始像素尺寸，居中旋转进扩容画布
      drawLayerTransformed(
        ctx,
        item.img,
        {
          dx: placement.drawX,
          dy: placement.drawY,
          dw: placement.drawW,
          dh: placement.drawH,
        },
        item.layer
      );
    } else if (item.isBase && !layerHasTransform(item.layer)) {
      // 底图：强制 full-bleed（外扩垫底 + 精确覆盖），绝不走 contain 居中，
      // 否则 1019×1029 的底图缩进 745×753 会因 0.09% 宽高比差留出 0.34px 透明边。
      drawFullBleedLayer(ctx, item.img, item.crop, placement.canvasW, placement.canvasH);
    } else if (item.isBase) {
      // 底图仅翻转：同尺寸内翻转铺满
      drawLayerTransformed(
        ctx,
        item.img,
        { dx: 0, dy: 0, dw: placement.canvasW, dh: placement.canvasH },
        item.layer
      );
    } else {
      const inner = containedDrawBox(
        Number(item.img.naturalWidth || item.img.width || 0),
        Number(item.img.naturalHeight || item.img.height || 0),
        { x: 0, y: 0, w: 1, h: 1 },
        placement.canvasW,
        placement.canvasH
      );
      if (inner) drawLayerTransformed(ctx, item.img, inner, item.layer);
    }
    const imageData = ctx.getImageData(0, 0, placement.canvasW, placement.canvasH);
    if (item.isBase && !rotation && baseShouldBeOpaque(item.layer)) {
      // 背景层声明 opaque（或未声明）：把 alpha 补实，Photoshop 里不再有半透明边
      clampOpaqueAlpha(imageData);
    }
    children.push({
      name: spec.name,
      left: placement.left,
      top: placement.top,
      hidden: spec.hidden,
      imageData: {
        width: imageData.width,
        height: imageData.height,
        data: imageData.data,
      },
    });
  });
  const doc = buildPsdDocument({ width, height, children });
  // 浏览器端必须用 writePsd（返回 ArrayBuffer）；writePsdBuffer 依赖 Node 的 Buffer，
  // 在浏览器会直接抛 "Buffer not supported on this platform"。
  const { writePsd } = await import('ag-psd');
  const arrayBuffer = writePsd(doc as never);
  return {
    blob: new Blob([arrayBuffer], { type: 'application/octet-stream' }),
    width,
    height,
    layerCount: children.length,
  };
}

async function fetchLayerBlob(
  url: string,
  tickets?: LayerProxyTickets | null
): Promise<ArrayBuffer> {
  const raw = String(url || '').trim();
  if (!raw) throw new Error('图层地址为空');
  const sameOrigin = sameOriginPathOf(raw);
  const candidates = sameOrigin ? [sameOrigin] : [raw, proxyImageSrc(raw, tickets)];
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = await res.arrayBuffer();
      if (buffer.byteLength > 0) return buffer;
      throw new Error('空文件');
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error((lastError as Error)?.message || '图层下载失败');
}

function zipBlobOf(zip: { generateAsync: (options: { type: 'blob' }) => Promise<Blob> }): Promise<Blob> {
  return zip.generateAsync({ type: 'blob' });
}

/**
 * 对齐画布 PNG 包：每层一张 baseWidth×baseHeight 的透明画布，按 (dx,dy,dw,dh) 绘制。
 * 隐藏层跳过（不参与成品），序号沿用 zIndex。
 */
export async function buildAlignedPngZip(node: LayerGroupNodeLike, en = false): Promise<Blob> {
  const { width, height, layers } = await resolveExportLayers(node);
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  let appended = 0;
  for (const item of layers) {
    if (item.layer.visible === false) continue;
    const canvas = createOffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建离屏画布');
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (item.isBase) {
      // 底图 full-bleed（外扩垫底 + 精确覆盖），与 PSD/合并保持一致；有变换时按中心点变换
      if (layerHasTransform(item.layer)) {
        drawLayerTransformed(ctx, item.img, { dx: 0, dy: 0, dw: width, dh: height }, item.layer);
      } else {
        drawFullBleedLayer(ctx, item.img, item.crop, width, height);
      }
    } else {
      drawLayerTransformed(ctx, item.img, item.box, item.layer);
    }
    const blob = await canvasToPngBlob(canvas);
    zip.file(alignedPngName(item.layer.zIndex, item.layer, en), await blob.arrayBuffer());
    appended += 1;
  }
  if (!appended) throw new Error('没有可导出的可见图层');
  return zipBlobOf(zip);
}

/** 原始高清切片包：直接打包各层原始文件（保留尺寸与 Alpha） */
export async function buildOriginalSlicesZip(node: LayerGroupNodeLike, en = false): Promise<Blob> {
  const ordered = sortedLayers(node).filter((layer) => layer.visible !== false);
  if (!ordered.length) throw new Error('没有可导出的可见图层');
  const tickets = await requestLayerProxyTickets(ordered.map((layer) => layer.imageUrl));
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const layer of ordered) {
    const buffer = await fetchLayerBlob(layer.imageUrl, tickets);
    zip.file(originalSliceName(layer.zIndex, layer, en), buffer);
  }
  return zipBlobOf(zip);
}

export async function buildLayerExport(
  node: LayerGroupNodeLike,
  kind: LayerExportKind,
  en = false
): Promise<{ blob: Blob; filename: string }> {
  const baseName = safeFileBase(
    String(node.floatTitle || node.name || node.title || '').replace(/_?图层$/, '') || 'layers',
    'layers'
  );
  if (kind === 'psd') {
    const result = await exportLayerPsdBlob(node, en);
    return { blob: result.blob, filename: `${baseName}.psd` };
  }
  if (kind === 'png-aligned') {
    return { blob: await buildAlignedPngZip(node, en), filename: `${baseName}_aligned_png.zip` };
  }
  if (kind === 'ps-png') {
    return { blob: await exportGroupInPlacePngBlob(node), filename: `${baseName}_ps.png` };
  }
  if (kind === 'ps-psd') {
    return { blob: await exportGroupInPlacePsdBlob(node, en), filename: `${baseName}_ps.psd` };
  }
  return { blob: await buildOriginalSlicesZip(node, en), filename: `${baseName}_layers.zip` };
}

/* ------------------------------------------------------------------ */
/* 节点绑定                                                            */
/* ------------------------------------------------------------------ */

function bindCanvasFit(el: HTMLElement): void {
  const stage = el.querySelector<HTMLElement>('.lg-stage');
  const canvasEl = el.querySelector<HTMLElement>('.lg-canvas');
  if (!stage || !canvasEl) return;
  const fit = () => {
    const ratio = Number(getComputedStyle(canvasEl).getPropertyValue('--lg-aspect')) || 16 / 9;
    const availW = Math.max(40, stage.clientWidth - 2);
    const availH = Math.max(40, stage.clientHeight - 2);
    let w = availW;
    let h = w / ratio;
    if (h > availH) {
      h = availH;
      w = h * ratio;
    }
    canvasEl.style.width = `${Math.round(w)}px`;
    canvasEl.style.height = `${Math.round(h)}px`;
  };
  fit();
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => fit());
    observer.observe(stage);
    (el as HTMLElement & { _lgResizeObserver?: ResizeObserver })._lgResizeObserver = observer;
  }
}

function bindSizeModeToggle(
  el: HTMLElement,
  node: LayerGroupNodeLike,
  host: LayerGroupHost
): void {
  el.querySelectorAll<HTMLElement>('[data-lg-size-mode]').forEach((btn) => {
    for (const type of ['pointerdown', 'mousedown', 'click'] as const) {
      btn.addEventListener(type, (event) => event.stopPropagation());
    }
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const next = btn.getAttribute('data-lg-size-mode') === 'source' ? 'source' : 'model';
      if (layerExportSizeMode(node) === next) return;
      // 持久化档位；合并/PSD/对齐 PNG 都读它
      host.patch(node.id, { exportSizeMode: next });
      host.rerender(node.id);
    });
  });
}

/* ------------------------------------------------------------------ */
/* 选中层悬浮工具栏（旋转 / 翻转 / 下载 / 全屏 / 隐藏 / 删除）           */
/* ------------------------------------------------------------------ */

function safeLayerFileBase(layer: CanvasLayer, en: boolean): string {
  return (
    String(layer.name || '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 48) || layerDisplayName(layer, en)
  );
}

/** 单独下载：无变换时直接取原图字节；有翻转/旋转时离屏烘焙成透明 PNG */
async function downloadLayerBaked(
  node: LayerGroupNodeLike,
  layer: CanvasLayer,
  en: boolean
): Promise<void> {
  const url = String(layer.imageUrl || '').trim();
  if (!url) throw new Error(text(en, '该图层没有图片地址', 'Layer has no image URL'));
  const baseName = safeLayerFileBase(layer, en);
  if (!layerHasTransform(layer)) {
    try {
      const direct = sameOriginPathOf(url) || url;
      const response = await fetch(direct, { credentials: 'same-origin' });
      if (response.ok) {
        const blob = await response.blob();
        downloadBlobFile(blob, `${baseName}.png`);
        return;
      }
    } catch {
      // 跨域直链取不到字节：退回离屏重绘
    }
  }
  const tickets = await requestLayerProxyTickets([url]);
  const img = await loadDrawableImage(url, tickets);
  const iw = Math.max(1, Number(img.naturalWidth || img.width || 0));
  const ih = Math.max(1, Number(img.naturalHeight || img.height || 0));
  const rotation = layerRotationDegrees(layer);
  const bounds = rotation
    ? rotatedContentBounds(iw, ih, rotation)
    : { width: iw, height: ih };
  const canvas = createOffscreenCanvas(
    Math.max(1, Math.ceil(bounds.width)),
    Math.max(1, Math.ceil(bounds.height))
  );
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布');
  drawLayerTransformed(
    ctx,
    img,
    {
      dx: canvas.width / 2 - iw / 2,
      dy: canvas.height / 2 - ih / 2,
      dw: iw,
      dh: ih,
    },
    layer
  );
  const blob = await canvasToPngBlob(canvas);
  downloadBlobFile(blob, `${baseName}${layerHasTransform(layer) ? '_baked' : ''}.png`);
}

async function handleLayerTool(
  node: LayerGroupNodeLike,
  host: LayerGroupHost,
  layerId: string,
  tool: string
): Promise<void> {
  const layer = findLayer(node, layerId);
  if (!layer) return;
  const en = Boolean(host.en);
  const commit = () => {
    host.patch(node.id, { layers: node.layers, selectedLayerId: node.selectedLayerId });
    host.rerender(node.id);
  };
  if (tool === 'edit') {
    const open = String(node.editLayerId || '') === layer.id;
    node.editLayerId = open ? '' : layer.id;
    console.info('[LG-EDIT] toggle', { node: node.id, layer: layer.id, open: !open });
    if (open) {
      // 退出编辑：清空临时标注与草稿
      node.editAnnotations = [];
      node.editAnnotRedo = [];
      node.editPrompt = '';
    } else {
      // 改图与全屏预览互斥：先退出全屏，避免标注层被遮罩挡住
      node.focusLayerId = '';
    }
    host.rerender(node.id);
    return;
  }
  if (tool === 'undoEdit') {
    const history = Array.isArray(layer.historyUrls) ? [...layer.historyUrls] : [];
    const last = history.pop();
    if (!last) return;
    restoreLayerSnapshot(layer, last);
    layer.historyUrls = history;
    commit();
    host.status(text(en, '已撤回上一版', 'Restored previous version'));
    return;
  }
  if (tool === 'rotate') {
    layer.rotation = (layerRotationDegrees(layer) + 90) % 360;
    commit();
    return;
  }
  if (tool === 'flipx' || tool === 'flipy') {
    if (tool === 'flipx') layer.flipX = !layer.flipX;
    else layer.flipY = !layer.flipY;
    commit();
    return;
  }
  if (tool === 'hide') {
    layer.visible = layer.visible === false;
    commit();
    return;
  }
  if (tool === 'focus') {
    node.focusLayerId = node.focusLayerId === layer.id ? '' : layer.id;
    host.patch(node.id, { focusLayerId: node.focusLayerId });
    host.rerender(node.id);
    return;
  }
  if (tool === 'download') {
    try {
      host.status(text(en, '正在导出该图层…', 'Exporting layer…'));
      await downloadLayerBaked(node, layer, en);
      host.status('Ready');
    } catch (error) {
      host.status('Ready');
      host.alert(
        `${text(en, '图层下载失败：', 'Layer download failed: ')}${String(
          (error as Error)?.message || error
        ).slice(0, 200)}`
      );
    }
    return;
  }
  if (tool === 'delete') {
    const layers = Array.isArray(node.layers) ? node.layers : [];
    if (layers.length <= 1) {
      host.alert(text(en, '至少保留 1 个图层', 'Keep at least one layer'));
      return;
    }
    const index = layers.findIndex((item) => item.id === layer.id);
    if (index < 0) return;
    layers.splice(index, 1);
    node.layers = normalizeLayerOrder(layers);
    const next = node.layers[Math.min(index, node.layers.length - 1)];
    node.selectedLayerId = next?.id || '';
    if (node.focusLayerId === layer.id) node.focusLayerId = '';
    commit();
    host.status(text(en, '已删除图层', 'Layer deleted'));
  }
}

function bindLayerToolbar(el: HTMLElement, node: LayerGroupNodeLike, host: LayerGroupHost): void {
  const bar = el.querySelector<HTMLElement>('.lg-layer-toolbar');
  const focus = el.querySelector<HTMLElement>('.lg-focus');
  const layerId = bar?.getAttribute('data-lg-toolbar') || String(node.focusLayerId || '');
  for (const root of [bar, focus]) {
    if (!root) continue;
    root.querySelectorAll<HTMLElement>('[data-lg-tool]').forEach((btn) => {
      for (const type of ['pointerdown', 'mousedown', 'click'] as const) {
        btn.addEventListener(type, (event) => event.stopPropagation());
      }
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (btn.hasAttribute('disabled')) return;
        void handleLayerTool(node, host, layerId, btn.getAttribute('data-lg-tool') || '');
      });
    });
  }
}

/* ------------------------------------------------------------------ */
/* 内联改图：标注画布 + 输入面板                                        */
/* ------------------------------------------------------------------ */

let lgEditSendFallbackWired = false;
/** document 捕获期兜底：即使面板被上层元素/手势拦截，点中发送按钮也能触发 */
function ensureLayerEditSendFallback(): void {
  if (lgEditSendFallbackWired || typeof document === "undefined") return;
  lgEditSendFallbackWired = true;
  document.addEventListener(
    "click",
    (event) => {
      const btn = (event.target as HTMLElement | null)?.closest?.(
        "[data-lg-edit-send]"
      ) as (HTMLElement & { __lgRun?: () => void; __lgSending?: boolean }) | null;
      if (!btn?.__lgRun || btn.hasAttribute("disabled")) return;
      if (btn.__lgSending) return;
      btn.__lgSending = true;
      try {
        btn.__lgRun();
      } finally {
        window.setTimeout(() => {
          btn.__lgSending = false;
        }, 400);
      }
    },
    true
  );
}

function bindLayerEdit(el: HTMLElement, node: LayerGroupNodeLike, host: LayerGroupHost): void {
  const annot = el.querySelector<HTMLElement>('[data-lg-annot]');
  const panel = el.querySelector<HTMLElement>('[data-lg-edit-panel]');
  if (!annot || !panel) return;
  const layer = findLayer(node, String(node.editLayerId || ''));
  if (!layer) return;
  const en = Boolean(host.en);
  const canvas = annot.querySelector<HTMLCanvasElement>('[data-lg-annot-canvas]');
  const frame = layerFrameSize(node);
  const rerender = () => host.rerender(node.id);
  const patch = (fields: Record<string, unknown>) => host.patch(node.id, fields);

  const repaint = (extra?: LayerAnnotation | null) => {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawLayerAnnotations(ctx, canvas.width, canvas.height, node.editAnnotations || []);
    if (extra) drawLayerAnnotations(ctx, canvas.width, canvas.height, [extra]);
  };
  const sizeCanvas = () => {
    if (!canvas) return;
    const box = annot.getBoundingClientRect();
    const width = Math.max(2, Math.round(box.width));
    const height = Math.max(2, Math.round(box.height));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    repaint();
  };
  sizeCanvas();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(sizeCanvas);

  const pointOf = (event: PointerEvent) => {
    const box = canvas!.getBoundingClientRect();
    return {
      x: clamp((event.clientX - box.left) / Math.max(1, box.width), 0, 1),
      y: clamp((event.clientY - box.top) / Math.max(1, box.height), 0, 1),
    };
  };
  const nextMarkIndex = () => {
    const marks = (node.editAnnotations || []).filter((item) => item.type === "mark");
    return marks.length + 1;
  };
  const pushAnnotation = (annotation: LayerAnnotation) => {
    node.editAnnotations = [...(node.editAnnotations || []), annotation];
    node.editAnnotRedo = [];
    repaint();
    rerender();
  };
  const eraseAt = (point: { x: number; y: number }) => {
    const list = node.editAnnotations || [];
    const hitRadius = 0.045;
    const next = list.filter((item) => {
      if (item.type === "mark" || item.type === "text") {
        return Math.hypot(item.x - point.x, item.y - point.y) > hitRadius;
      }
      if (item.type === "arrow") {
        return !(
          Math.hypot(item.x1 - point.x, item.y1 - point.y) <= hitRadius ||
          Math.hypot(item.x2 - point.x, item.y2 - point.y) <= hitRadius
        );
      }
      return !item.points.some(
        (p) => Math.hypot(p.x - point.x, p.y - point.y) <= hitRadius
      );
    });
    if (next.length === list.length) return;
    node.editAnnotations = next;
    repaint();
    rerender();
  };

  let drawing: LayerAnnotation | null = null;
  if (canvas) {
    for (const type of ["pointerdown", "mousedown", "click", "pointermove", "pointerup"] as const) {
      canvas.addEventListener(type, (event) => event.stopPropagation());
    }
    canvas.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      if (node.editBusy) return;
      const tool = node.editAnnotTool || "mark";
      const point = pointOf(event);
      if (tool === "mark") {
        pushAnnotation({ type: "mark", index: nextMarkIndex(), x: point.x, y: point.y });
        return;
      }
      if (tool === "text") {
        const text = window.prompt(
          en ? "Text label inside the image:" : "画面内文字标注：",
          ""
        );
        if (text && text.trim()) {
          pushAnnotation({ type: "text", x: point.x, y: point.y, text: text.trim().slice(0, 60) });
        }
        return;
      }
      if (tool === "eraser") {
        eraseAt(point);
        return;
      }
      if (tool === "brush") drawing = { type: "brush", points: [point] };
      else if (tool === "arrow") drawing = { type: "arrow", x1: point.x, y1: point.y, x2: point.x, y2: point.y } as LayerAnnotation;
      canvas.setPointerCapture?.(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!drawing) return;
      const point = pointOf(event);
      if (drawing.type === "brush") {
        drawing.points.push(point);
        repaint(drawing);
      } else if (drawing.type === "arrow") {
        drawing.x2 = point.x;
        drawing.y2 = point.y;
        repaint(drawing);
      }
    });
    const finishStroke = () => {
      const current = drawing;
      drawing = null;
      if (!current) return;
      if (current.type === "brush") {
        if (current.points.length > 1) pushAnnotation(current);
        else repaint();
        return;
      }
      if (current.type === "arrow") {
        const length = Math.hypot(current.x2 - current.x1, current.y2 - current.y1);
        if (length > 0.02) pushAnnotation(current);
        else repaint();
      }
    };
    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);
    canvas.addEventListener("pointerleave", () => {
      if (drawing) finishStroke();
    });
  }

  annot.querySelectorAll<HTMLElement>("[data-lg-annot-tool]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      node.editAnnotTool = (btn.getAttribute("data-lg-annot-tool") as LayerGroupNodeLike["editAnnotTool"]) || "mark";
      rerender();
    });
  });
  const undoBtn = annot.querySelector<HTMLElement>("[data-lg-annot-undo]");
  if (undoBtn) {
    undoBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const list = [...(node.editAnnotations || [])];
      const last = list.pop();
      if (!last) return;
      node.editAnnotations = list;
      node.editAnnotRedo = [...(node.editAnnotRedo || []), last];
      rerender();
    });
  }
  const redoBtn = annot.querySelector<HTMLElement>("[data-lg-annot-redo]");
  if (redoBtn) {
    redoBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const redo = [...(node.editAnnotRedo || [])];
      const last = redo.pop();
      if (!last) return;
      node.editAnnotations = [...(node.editAnnotations || []), last];
      node.editAnnotRedo = redo;
      rerender();
    });
  }

  panel.querySelectorAll<HTMLElement>("[data-lg-edit-res]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const value = btn.getAttribute("data-lg-edit-res");
      if (value !== "1K" && value !== "1.5K" && value !== "2K") return;
      node.editResolution = value;
      rerender();
    });
  });

  // 面板整体拦住画布手势：避免点按钮时触发节点拖拽/平移，导致 click 丢失
  for (const type of ["pointerdown", "mousedown", "click"] as const) {
    panel.addEventListener(type, (event) => event.stopPropagation());
  }
  const promptEl = panel.querySelector<HTMLTextAreaElement>("[data-lg-edit-prompt]");  if (promptEl) {
    promptEl.addEventListener("pointerdown", (event) => event.stopPropagation());
    promptEl.addEventListener("mousedown", (event) => event.stopPropagation());
    promptEl.addEventListener("input", () => {
      node.editPrompt = promptEl.value;
      // 输入变化立刻消掉旧的内联错误，避免误导
      if (node.editError) {
        node.editError = "";
        panel.querySelector("[data-lg-edit-error]")?.remove();
      }
    });
  }

  const setEditError = (message: string) => {
    node.editError = String(message || "").slice(0, 300);
    rerender();
  };
  const sendBtn = panel.querySelector<HTMLElement>("[data-lg-edit-send]");
  if (!sendBtn) return;
  const runSend = () => {
    if (node.editBusy) return;
    void (async () => {
      const annotations = [...(node.editAnnotations || [])];
      const prompt = buildLayerEditPrompt(String(node.editPrompt || ""), annotations, en);
      console.info('[LG-EDIT] send', {
        node: node.id,
        layer: layer.id,
        promptLength: prompt.length,
        annotations: annotations.length,
        resolution: node.editResolution || '1.5K',
        background: layer.isBase ? 'opaque' : 'transparent',
      });
      if (prompt.trim().length < 2) {
        setEditError(
          text(
            en,
            "请至少输入 2 个字符（例如「改成红色」「加点高光」）",
            "Please enter at least 2 characters"
          )
        );
        return;
      }
      setEditError("");
      node.editBusy = true;
      rerender();
      try {
        host.status(text(en, "正在准备改图参考图…", "Preparing edit references…"));
        const baked = await bakeLayerForEdit(layer, annotations);
        const baseName =
          String(layer.name || "layer")
            .replace(/[\\/:*?"<>|]/g, "_")
            .slice(0, 32) || "layer";
        host.status(text(en, "正在上传参考图…", "Uploading references…"));
        const cleanUpload = await Promise.race([
          host.upload(baked.clean, `${baseName}_clean.png`),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 30000)),
        ]);
        if (!cleanUpload?.url) throw new Error(text(en, "干净参考图上传失败或超时", "Clean reference upload failed or timed out"));
        const imageUrls = [cleanUpload.url];
        if (baked.guide) {
          host.status(text(en, "正在上传标注指引图…", "Uploading annotation guide…"));
          const guideUpload = await Promise.race([
            host.upload(baked.guide, `${baseName}_annotated.png`),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 30000)),
          ]);
          if (guideUpload?.url) imageUrls.push(guideUpload.url);
        }
        host.status(text(en, "已提交改图任务…", "Submitting edit task…"));
        const submitted = await submitLayerEdit({
          prompt,
          imageUrls,
          resolution: node.editResolution || "1.5K",
          background: layer.isBase ? "opaque" : "transparent",
        });
        console.info('[LG-EDIT] submitted', submitted);
        if (!submitted.taskId) throw new Error(text(en, "提交未返回 taskId", "Submit returned no taskId"));
        const result = await waitForLayerEdit(submitted.taskId, (status) => {
          host.status(`${text(en, "改图中", "Editing")}… ${status}`);
        });
        console.info('[LG-EDIT] result', result);
        // 改图结果作为「新图层」叠加在上方：原层保留，方便对比/回退
        const layers = Array.isArray(node.layers) ? [...node.layers] : [];
        const maxZ = layers.reduce((max, item) => Math.max(max, Number(item.zIndex || 0)), 0);
        const edited = buildEditedLayerCopy(layer, result, frame, {
          id: `layer_edit_${Date.now().toString(36)}`,
          zIndex: maxZ + 1,
        });
        layers.push(edited);
        node.layers = normalizeLayerOrder(layers);
        node.selectedLayerId = edited.id;
        node.editAnnotations = [];
        node.editAnnotRedo = [];
        node.editLayerId = "";
        node.editBusy = false;
        node.editPrompt = "";
        patch({
          layers: node.layers,
          selectedLayerId: edited.id,
          editLayerId: "",
          editAnnotations: [],
          editAnnotRedo: [],
          editPrompt: "",
          editBusy: false,
        });
        host.rerender(node.id);
        host.status(text(en, "改图完成，已新增图层", "Edit completed — new layer added"));
      } catch (error) {
        node.editBusy = false;
        console.error('[LG-EDIT] error', error);
        setEditError(
          `${text(en, "改图失败：", "Edit failed: ")}${String((error as Error)?.message || error).slice(0, 200)}`
        );
      }
    })();
  };
  // 双重保障：本地监听 + document 捕获期兜底（即便上层有遮挡/拦截，点击命中的按钮也能触发）
  (sendBtn as HTMLElement & { __lgRun?: () => void }).__lgRun = runSend;
  sendBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    runSend();
  });
  ensureLayerEditSendFallback();

  const closeBtn = panel.querySelector<HTMLElement>("[data-lg-edit-close]");
  if (closeBtn) {
    closeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (node.editBusy) return;
      node.editLayerId = "";
      node.editAnnotations = [];
      node.editAnnotRedo = [];
      node.editPrompt = "";
      host.rerender(node.id);
    });
  }
}

/* ------------------------------------------------------------------ */
/* 收起态浮标 + 右侧面板拖拽排序                                        */
/* ------------------------------------------------------------------ */

function bindLayerGroupChrome(el: HTMLElement, node: LayerGroupNodeLike, host: LayerGroupHost): void {
  const stop = (btn: HTMLElement) => {
    for (const type of ["pointerdown", "mousedown", "click"] as const) {
      btn.addEventListener(type, (event) => event.stopPropagation());
    }
  };
  const focusBtn = el.querySelector<HTMLElement>("[data-lg-focus-toggle]");
  if (focusBtn) {
    stop(focusBtn);
    focusBtn.addEventListener("click", (event) => {
      event.preventDefault();
      node.focusLayerId = node.focusLayerId
        ? ""
        : String(node.selectedLayerId || (node.layers || [])[0]?.id || "");
      host.rerender(node.id);
    });
  }
  const drawerBtn = el.querySelector<HTMLElement>("[data-lg-drawer-toggle]");
  if (drawerBtn) {
    stop(drawerBtn);
    drawerBtn.addEventListener("click", (event) => {
      event.preventDefault();
      // 纯内存视图态：只重绘，不写库
      node.layersDrawerOpen = node.layersDrawerOpen !== true;
      host.rerender(node.id);
    });
  }
}

function bindPanelReorder(el: HTMLElement, node: LayerGroupNodeLike, host: LayerGroupHost): void {
  const panel = el.querySelector<HTMLElement>(".lg-panel");
  if (!panel) return;
  // 仅非底图行可拖拽；底图固定在列表最下方
  const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-lg-row]")).filter((row) => {
    const layer = findLayer(node, row.getAttribute("data-lg-row") || "");
    return layer && layer.isBase !== true;
  });
  if (rows.length < 2) return;
  rows.forEach((row, index) => {
    row.addEventListener("pointerdown", (event) => {
      // 第一行就阻止冒泡：否则会触发整张图层容器卡片在画布上的拖拽
      event.stopPropagation();
      if (event.button !== 0) return;
      if ((event.target as HTMLElement | null)?.closest("button")) return;
      event.preventDefault();
      const startY = event.clientY;
      const rowH = row.getBoundingClientRect().height || 40;
      let dragging = false;
      let targetIndex = index;
      const dyOf = (clientY: number) => clientY - startY;
      const shiftOthers = (from: number, to: number) => {
        rows.forEach((item, i) => {
          if (item === row) return;
          let shift = 0;
          if (from < to && i > from && i <= to) shift = -rowH;
          else if (to < from && i >= to && i < from) shift = rowH;
          item.style.transform = shift ? `translateY(${shift}px)` : "";
        });
      };
      const onMove = (moveEvent: PointerEvent) => {
        if (!dragging) {
          if (Math.abs(dyOf(moveEvent.clientY)) < 3) return;
          dragging = true;
          row.classList.add("is-reorder-dragging");
          panel.classList.add("is-reordering");
          try {
            row.setPointerCapture(moveEvent.pointerId);
          } catch {
            /* 某些环境不支持 pointer capture：window 监听兜底 */
          }
        }
        row.style.transform = `translateY(${dyOf(moveEvent.clientY)}px)`;
        let next = 0;
        rows.forEach((item, i) => {
          if (item === row) return;
          const rect = item.getBoundingClientRect();
          if (moveEvent.clientY > rect.top + rect.height / 2) next = i;
        });
        targetIndex = Math.max(0, Math.min(rows.length - 1, next));
        shiftOthers(index, targetIndex);
      };
      const finish = () => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", finish, true);
        window.removeEventListener("pointercancel", finish, true);
        try {
          if (row.hasPointerCapture(event.pointerId)) row.releasePointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
        row.classList.remove("is-reorder-dragging");
        panel.classList.remove("is-reordering");
        row.style.transform = "";
        rows.forEach((item) => {
          item.style.transform = "";
        });
        if (!dragging || targetIndex === index) return;
        const draggedId = row.getAttribute("data-lg-row") || "";
        node.layers = normalizeLayerOrder(reorderLayersByDrag(node.layers || [], draggedId, targetIndex));
        // 先刷新画面叠放顺序，再持久化
        host.rerender(node.id);
        host.patch(node.id, { layers: node.layers });
      };
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", finish, true);
      window.addEventListener("pointercancel", finish, true);
    });
  });
}
export function bindLayerGroupNode(
  el: HTMLElement,
  node: LayerGroupNodeLike,
  host: LayerGroupHost
): void {
  if (!el) return;
  bindCanvasFit(el);
  bindLayerManipulation(el, node, host);
  bindPanelActions(el, node, host);
  bindExportMenu(el, node, host);
  bindSizeModeToggle(el, node, host);
  bindLayerToolbar(el, node, host);
  bindLayerEdit(el, node, host);
  bindLayerGroupChrome(el, node, host);
  bindPanelReorder(el, node, host);

  const mergeBtn = el.querySelector<HTMLElement>('[data-lg-merge]');
  if (mergeBtn) {
    mergeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void runMerge(el, node, host);
    });
  }
  const retryBtn = el.querySelector<HTMLElement>('[data-lg-retry]');
  if (retryBtn) {
    retryBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      host.retryDecompose(node.id);
    });
  }
  host.icons(el);
}

/* ------------------------------------------------------------------ */
/* 导出菜单交互                                                         */
/* ------------------------------------------------------------------ */

let lgExportMenuEl: HTMLElement | null = null;
let lgExportDismissWired = false;

function closeLayerExportMenu(): void {
  const menu = lgExportMenuEl;
  lgExportMenuEl = null;
  if (!menu) return;
  menu.setAttribute('hidden', '');
  menu.classList.remove('is-open');
  const wrap = menu.closest?.('.lg-export-wrap') as HTMLElement | null;
  wrap?.classList.remove('is-open');
  wrap?.querySelector('[data-lg-export-toggle]')?.setAttribute('aria-expanded', 'false');
}

function ensureLayerExportDismiss(): void {
  if (lgExportDismissWired || typeof document === 'undefined') return;
  lgExportDismissWired = true;
  document.addEventListener(
    'mousedown',
    (event) => {
      if (!lgExportMenuEl) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('.lg-export-wrap')) return;
      closeLayerExportMenu();
    },
    true
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !lgExportMenuEl) return;
      closeLayerExportMenu();
    },
    true
  );
}

function bindExportMenu(el: HTMLElement, node: LayerGroupNodeLike, host: LayerGroupHost): void {
  const wrap = el.querySelector<HTMLElement>('.lg-export-wrap');
  const menu = el.querySelector<HTMLElement>('.lg-export-menu');
  const toggle = el.querySelector<HTMLElement>('[data-lg-export-toggle]');
  if (!wrap || !menu || !toggle) return;
  ensureLayerExportDismiss();
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    if (toggle.hasAttribute('disabled')) return;
    if (!menu.hasAttribute('hidden') && lgExportMenuEl === menu) {
      closeLayerExportMenu();
      return;
    }
    if (lgExportMenuEl && lgExportMenuEl !== menu) closeLayerExportMenu();
    lgExportMenuEl = menu;
    menu.removeAttribute('hidden');
    menu.classList.add('is-open');
    wrap.classList.add('is-open');
    toggle.setAttribute('aria-expanded', 'true');
    host.icons(menu);
  });
  menu.querySelectorAll<HTMLElement>('[data-lg-export]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const kind = (btn.getAttribute('data-lg-export') || '') as LayerExportKind;
      closeLayerExportMenu();
      if (!kind) return;
      void runExport(node, host, kind);
    });
  });
}

async function runExport(
  node: LayerGroupNodeLike,
  host: LayerGroupHost,
  kind: LayerExportKind
): Promise<void> {
  if (node.exporting || node.merging) return;
  const en = host.en;
  host.patch(node.id, { exporting: kind, exportError: '' });
  host.rerender(node.id);
  try {
    const { blob, filename } = await buildLayerExport(node, kind, en);
    downloadBlobFile(blob, filename);
    host.patch(node.id, { exporting: '', exportError: '' });
    host.status(
      text(en, `已导出 ${filename}`, `Exported ${filename}`)
    );
  } catch (error) {
    const message = (error as Error)?.message || String(error);
    host.patch(node.id, { exporting: '', exportError: message });
    host.alert(`${text(en, '导出失败：', 'Export failed: ')}${String(message).slice(0, 220)}`);
  } finally {
    host.rerender(node.id);
  }
}

async function runMerge(
  el: HTMLElement,
  node: LayerGroupNodeLike,
  host: LayerGroupHost
): Promise<void> {
  if (node.merging) return;
  const en = host.en;
  host.patch(node.id, { merging: true, mergeError: '' });
  host.rerender(node.id);
  try {
    const { blob, width, height } = await composeLayerGroupBlob(node);
    const baseName = String(node.floatTitle || node.name || node.title || 'layers').replace(
      /\.[^.]+$/,
      ''
    );
    const fileName = `${baseName}_merged_${width}x${height}.png`;
    const uploaded = await host.upload(blob, fileName);
    if (!uploaded?.url) throw new Error(text(en, '合并图上传失败', 'Failed to upload merged image'));
    host.createMergedImage({
      nodeId: node.id,
      url: uploaded.url,
      name: uploaded.name || fileName,
      width,
      height,
    });
    host.patch(node.id, { merging: false, mergeError: '' });
    host.status(text(en, '已合并生成新图片（未消耗积分）', 'Merged into a new image (no credits used)'));
  } catch (error) {
    const message = (error as Error)?.message || String(error);
    host.patch(node.id, { merging: false, mergeError: message });
    host.alert(
      `${text(en, '合并失败：', 'Merge failed: ')}${String(message).slice(0, 220)}`
    );
  } finally {
    host.rerender(node.id);
  }
}

/* ------------------------------------------------------------------ */
/* 拆层请求 / 结果映射                                                  */
/* ------------------------------------------------------------------ */

export function normalizeDecomposeOptions(
  options: LayerDecomposeOptions | null | undefined
): Required<LayerDecomposeOptions> {
  const raw = options || {};
  const maxImages = Math.round(Number(raw.maxImages));
  const engine: LayerDecomposeEngine =
    String(raw.engine || LAYER_DECOMPOSE_DEFAULTS.engine).trim().toLowerCase() === 'nano-banana-3'
      ? 'nano-banana-3'
      : 'seedream';
  const resolution = String(raw.resolution || (engine === 'nano-banana-3' ? '2K' : LAYER_DECOMPOSE_DEFAULTS.resolution)) as
    | 'auto'
    | '1K'
    | '1.5K'
    | '2K'
    | '4K';
  const allowedRes = engine === 'nano-banana-3' ? ['2K', '4K'] : ['auto', '1K', '1.5K', '2K'];
  const fallbackRes = engine === 'nano-banana-3' ? '2K' : 'auto';
  return {
    prompt: String(raw.prompt || '').slice(0, 2000),
    maxImages: Number.isFinite(maxImages)
      ? Math.max(2, Math.min(100, maxImages))
      : LAYER_DECOMPOSE_DEFAULTS.maxImages,
    resolution: (allowedRes.includes(resolution) ? resolution : fallbackRes) as Required<LayerDecomposeOptions>['resolution'],
    textRecognition: Boolean(raw.textRecognition),
    outputFormat: 'png',
    engine,
    preserveOriginalSize: raw.preserveOriginalSize !== false,
    thinkingLevel: String(raw.thinkingLevel || 'medium').trim().toLowerCase() === 'high' ? 'high' : 'medium',
  };
}

/** 提交拆层任务：立即返回 taskId（后端不再阻塞 5 分钟，避免线上 Nginx 504） */
export type LayerDecomposeSubmit = {
  taskId: string;
  status?: string;
  inputUploaded?: boolean;
  pollAfterMs?: number;
};

export type LayerDecomposeStatusResponse = LayerDecomposeResponse & {
  expired?: boolean;
  pollAfterMs?: number;
  elapsedMs?: number;
  upstreamStatus?: string;
};

/** 轮询间隔 / 前端最长等待，与后端 & 官方规范一致 */
export const LAYER_DECOMPOSE_POLL_MS = 2500;
export const LAYER_DECOMPOSE_CLIENT_TIMEOUT_MS = 5 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function submitLayerDecompose(
  imageUrl: string,
  options: LayerDecomposeOptions,
  signal?: AbortSignal
): Promise<LayerDecomposeSubmit> {
  const opts = normalizeDecomposeOptions(options);
  const payload = {
    imageUrl,
    prompt: opts.prompt || undefined,
    resolution: opts.resolution,
    maxImages: opts.maxImages,
    textRecognition: opts.textRecognition,
    outputFormat: opts.outputFormat,
    engine: opts.engine,
    preserveOriginalSize: opts.preserveOriginalSize,
    thinkingLevel: opts.thinkingLevel,
  };
  const res = await fetch('/api/ai/layer-decompose', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as LayerDecomposeSubmit & { error?: string };
  if (!res.ok) {
    throw new Error(String(data?.error || `图层拆分提交失败 (${res.status})`).slice(0, 400));
  }
  if (!data?.taskId) throw new Error('图层拆分未返回 taskId');
  return data;
}

export type LayerDecomposeStatusError = Error & {
  status?: number;
  expired?: boolean;
};

export async function fetchLayerDecomposeStatus(
  taskId: string,
  signal?: AbortSignal
): Promise<LayerDecomposeStatusResponse> {
  const res = await fetch(
    `/api/ai/layer-decompose/status?taskId=${encodeURIComponent(taskId)}`,
    { credentials: 'same-origin', signal }
  );
  const data = (await res.json().catch(() => ({}))) as LayerDecomposeStatusResponse;
  if (!res.ok) {
    const err = new Error(
      String(data?.error || `查询拆层状态失败 (${res.status})`).slice(0, 400)
    ) as LayerDecomposeStatusError;
    err.status = res.status;
    err.expired = Boolean(data?.expired);
    throw err;
  }
  return data;
}

export type LayerDecomposePollHooks = {
  /** 每次拿到真实上游状态（QUEUED / RUNNING / SUCCESS / FAILED）时回调 */
  onStatus?: (status: string, payload: LayerDecomposeStatusResponse) => void;
  /** 节点已被删除等：返回 true 立即停止轮询 */
  isCancelled?: () => boolean;
  signal?: AbortSignal;
  intervalMs?: number;
  timeoutMs?: number;
};

/**
 * 前端轮询：每 2.5s 打一次 /status，最长 5 分钟。
 * 运行中透传真实 QUEUED / RUNNING；首次 SUCCESS 时后端已完成转存，这里拿到最终图层数据。
 * 首次 SUCCESS 的转存可能较慢（Nginx 可能 504），这里对网络/5xx 做有限重试，最终拿缓存结果。
 */
export async function waitForLayerDecompose(
  taskId: string,
  hooks: LayerDecomposePollHooks = {}
): Promise<LayerDecomposeResponse> {
  const interval = Math.max(500, Number(hooks.intervalMs || LAYER_DECOMPOSE_POLL_MS));
  const timeout = Math.max(5000, Number(hooks.timeoutMs || LAYER_DECOMPOSE_CLIENT_TIMEOUT_MS));
  const deadline = Date.now() + timeout;
  let lastStatus = '';
  let transientFailures = 0;
  while (Date.now() < deadline) {
    await sleep(interval);
    if (hooks.signal?.aborted) throw new Error('已取消');
    if (hooks.isCancelled?.()) throw new Error('已取消');
    let data: LayerDecomposeStatusResponse;
    try {
      data = await fetchLayerDecomposeStatus(taskId, hooks.signal);
      transientFailures = 0;
    } catch (error) {
      const err = error as LayerDecomposeStatusError;
      if (hooks.signal?.aborted || hooks.isCancelled?.()) throw new Error('已取消');
      // 任务不存在/已过期是终态，重试无意义
      if (err?.expired) throw err;
      transientFailures += 1;
      if (transientFailures >= 6) throw err;
      continue;
    }
    const status = String(data.status || '').toUpperCase();
    if (status && status !== lastStatus) {
      lastStatus = status;
      hooks.onStatus?.(status, data);
    }
    if (status === 'SUCCESS') {
      if (!Array.isArray(data.layers) || !data.layers.length) throw new Error('拆层结果为空');
      return data;
    }
    if (status === 'FAILED') {
      const code = String(data.errorCode || '').trim();
      const message = String(data.errorMessage || data.error || '上游任务失败').trim();
      throw new Error(code ? `[${code}] ${message}` : message);
    }
  }
  throw new Error('拆层超时（5 分钟），请稍后在日志中核对上游任务');
}

/** 把后端返回的图层映射进节点（自动按 boundingBox / 自然比例算 rect） */
export function applyDecomposeResult(
  node: LayerGroupNodeLike,
  res: LayerDecomposeResponse,
  en: boolean
): CanvasLayer[] {
  const baseW = Number(res.baseWidth || 0) || 1;
  const baseH = Number(res.baseHeight || 0) || 1;
  const layers: CanvasLayer[] = (res.layers || []).map((item, index) => {
    const isBase = Boolean(item.isBase) || index === 0 || Number(item.zIndex) === 0;
    const layer: CanvasLayer = {
      id: String(item.id || `layer_${index}`),
      zIndex: isBase ? 0 : Number(item.zIndex || index),
      name: String(item.name || ''),
      description: String(item.description || ''),
      recognizedText: String(item.recognizedText || ''),
      imageUrl: String(item.imageUrl || ''),
      isBase,
      locked: isBase,
      visible: true,
      imgW: Number(item.width || 0) || 0,
      imgH: Number(item.height || 0) || 0,
    };
    if (item.boundingBox) layer.boundingBox = item.boundingBox;
    if (item.temporary) layer.temporary = true;
    if (item.background === 'opaque' || item.background === 'transparent') {
      layer.background = item.background;
    }
    if (isBase) {
      layer.rect = { x: 0, y: 0, w: 1, h: 1 };
      layer.rectAuto = false;
    } else if (item.boundingBox) {
      layer.rect = resolveLayerRect(layer, baseW, baseH);
      layer.rectAuto = false;
    } else {
      // 没有 bbox：按自身比例居中适配；尺寸未知时先记 1:1 占位并标记 auto，
      // 导出/合并拿到真实像素后会重算（不会把猜测固化下来）
      layer.rect = resolveLayerRect(layer, baseW, baseH);
      layer.rectAuto = true;
    }
    return layer;
  });
  node.layers = normalizeLayerOrder(layers);
  node.baseWidth = baseW;
  node.baseHeight = baseH;
  node.runStatus = 'done';
  node.error = '';
  const firstForeground = node.layers.find((layer) => !layer.isBase);
  node.selectedLayerId = firstForeground?.id || '';
  return node.layers;
}

/* ------------------------------------------------------------------ */
/* 轻量配置气泡（拆层参数）                                             */
/* ------------------------------------------------------------------ */

export function layerDecomposeMenuHtml(
  options: LayerDecomposeOptions | null | undefined,
  en: boolean
): string {
  const opts = normalizeDecomposeOptions(options);
  const resOptions = ['auto', '1K', '1.5K', '2K']
    .map(
      (value) =>
        `<option value="${value}"${value === opts.resolution ? ' selected' : ''}>${value === 'auto' ? text(en, '自动', 'Auto') : value}</option>`
    )
    .join('');
  return `<div class="layer-decompose-menu" role="dialog" aria-label="${escapeHtml(
    text(en, '图层拆分设置', 'Layer decomposition')
  )}" hidden>
        <div class="ldm-head">
            <span class="ldm-title">${escapeHtml(text(en, '图层拆分', 'Layer decomposition'))}</span>
            <span class="ldm-sub">Seedream 5.5</span>
        </div>
        <label class="ldm-field">
            <span class="ldm-label">${escapeHtml(text(en, '拆分元素说明', 'What to split'))}<em>${escapeHtml(
              text(en, '选填', 'optional')
            )}</em></span>
            <textarea data-ld-prompt rows="2" maxlength="2000" placeholder="${escapeHtml(
              text(en, '留空则自动拆分主要元素', 'Leave blank to auto-detect main elements')
            )}">${escapeHtml(opts.prompt)}</textarea>
        </label>
        <div class="ldm-field">
            <span class="ldm-label">${escapeHtml(text(en, '最大拆分层数', 'Max layers'))}<b data-ld-max-label>${opts.maxImages}</b></span>
            <input type="range" min="2" max="100" step="1" value="${opts.maxImages}" data-ld-max aria-label="${escapeHtml(
              text(en, '最大拆分层数', 'Max layers')
            )}">
        </div>
        <div class="ldm-row">
            <label class="ldm-select-wrap">
                <span class="ldm-label">${escapeHtml(text(en, '清晰度', 'Resolution'))}</span>
                <select data-ld-resolution>${resOptions}</select>
            </label>
            <button type="button" class="ldm-toggle${opts.textRecognition ? ' is-on' : ''}" data-ld-text aria-pressed="${
              opts.textRecognition ? 'true' : 'false'
            }"><i data-lucide="type" class="w-3.5 h-3.5"></i><span>${escapeHtml(
              text(en, '文字识别', 'Text recognition')
            )}</span></button>
        </div>
        <button type="button" class="ldm-run" data-ld-run>
            <i data-lucide="layers-2" class="w-4 h-4"></i>
            <span>${escapeHtml(text(en, '开始拆分', 'Split into layers'))}</span>
        </button>
        <div class="ldm-hint">${escapeHtml(
          text(en, '拆层按张计费；合并导出在本地完成，不消耗积分', 'Splitting is billed per image; merging is local and free')
        )}</div>
    </div>`;
}

export function readDecomposeConfigFromDom(
  root: ParentNode | null
): Required<LayerDecomposeOptions> {
  if (!root) return { ...LAYER_DECOMPOSE_DEFAULTS };
  const promptEl = root.querySelector<HTMLTextAreaElement>('[data-ld-prompt]');
  const maxEl = root.querySelector<HTMLInputElement>('[data-ld-max]');
  const resEl = root.querySelector<HTMLSelectElement>('[data-ld-resolution]');
  const textEl = root.querySelector<HTMLElement>('[data-ld-text]');
  return normalizeDecomposeOptions({
    prompt: promptEl?.value || '',
    maxImages: maxEl?.value ? Number(maxEl.value) : LAYER_DECOMPOSE_DEFAULTS.maxImages,
    resolution: (resEl?.value || 'auto') as LayerDecomposeOptions['resolution'],
    textRecognition: textEl?.getAttribute('aria-pressed') === 'true',
    outputFormat: 'png',
  });
}

export function bindLayerDecomposeMenu(
  root: HTMLElement | null,
  onRun: (options: Required<LayerDecomposeOptions>) => void
): void {
  if (!root) return;
  const maxEl = root.querySelector<HTMLInputElement>('[data-ld-max]');
  const maxLabel = root.querySelector<HTMLElement>('[data-ld-max-label]');
  if (maxEl && maxLabel) {
    const sync = () => {
      maxLabel.textContent = String(maxEl.value || LAYER_DECOMPOSE_DEFAULTS.maxImages);
    };
    maxEl.addEventListener('input', sync);
    sync();
  }
  const textBtn = root.querySelector<HTMLElement>('[data-ld-text]');
  if (textBtn) {
    textBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const next = textBtn.getAttribute('aria-pressed') !== 'true';
      textBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
      textBtn.classList.toggle('is-on', next);
    });
  }
  const runBtn = root.querySelector<HTMLElement>('[data-ld-run]');
  if (runBtn) {
    runBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (runBtn.hasAttribute('disabled')) return;
      onRun(readDecomposeConfigFromDom(root));
    });
  }
  for (const input of Array.from(
    root.querySelectorAll<HTMLElement>('textarea, select, input, button')
  )) {
    input.addEventListener('pointerdown', (event) => event.stopPropagation());
    input.addEventListener('mousedown', (event) => event.stopPropagation());
    input.addEventListener('click', (event) => event.stopPropagation());
  }
}

/* ------------------------------------------------------------------ */
/* PS 原位往返：psAnchor                                               */
/*                                                                    */
/* psAnchor 记录「本元素在 PS 母画布中的框」：                          */
/*   masterWidth/Height = 母画布总尺寸                                  */
/*   left/top/width/height = 本元素在母画布中的像素框                    */
/* 导入 PSD、裁边 PNG、AI 拆层/改图都会继承它，导出时按它回位。          */
/* ------------------------------------------------------------------ */

export type PsAnchor = {
  masterWidth: number;
  masterHeight: number;
  left: number;
  top: number;
  width: number;
  height: number;
  layerName?: string;
};

function finiteNumber(raw: unknown, fallback = 0): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** 校验并归一化锚点（尺寸必须为正；坐标保留原值，PS 里元素允许略微出界） */
export function normalizePsAnchor(raw: unknown): PsAnchor | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const masterWidth = Math.min(Math.round(finiteNumber(obj.masterWidth)), 20000);
  const masterHeight = Math.min(Math.round(finiteNumber(obj.masterHeight)), 20000);
  const width = Math.round(finiteNumber(obj.width));
  const height = Math.round(finiteNumber(obj.height));
  if (!(masterWidth > 0) || !(masterHeight > 0) || !(width > 0) || !(height > 0)) return null;
  return {
    masterWidth,
    masterHeight,
    left: Math.round(finiteNumber(obj.left)),
    top: Math.round(finiteNumber(obj.top)),
    width: Math.min(width, masterWidth),
    height: Math.min(height, masterHeight),
    layerName: String(obj.layerName || '').slice(0, 120) || undefined,
  };
}

/** 图层 rect（相对容器框）→ 该图层在母画布中的锚点 */
export function psAnchorForLayerRect(
  groupAnchor: PsAnchor | null | undefined,
  rect: LayerRect,
  layerName?: string
): PsAnchor | null {
  const a = normalizePsAnchor(groupAnchor);
  if (!a) return null;
  const width = Math.max(1, Math.round(rect.w * a.width));
  const height = Math.max(1, Math.round(rect.h * a.height));
  return {
    masterWidth: a.masterWidth,
    masterHeight: a.masterHeight,
    left: Math.round(a.left + rect.x * a.width),
    top: Math.round(a.top + rect.y * a.height),
    width,
    height,
    layerName: layerName ? String(layerName).slice(0, 120) : a.layerName,
  };
}

/* ---------------- PSD 导入：解析 / 展平 / 智能路由 ---------------- */

export type PsdImportLayer = {
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  hidden: boolean;
  imageData: { width: number; height: number; data: Uint8ClampedArray };
};

export type PsdImportSkipReason =
  | 'empty-group'
  | 'no-pixels'
  | 'zero-size'
  | 'no-data';

export type PsdImportSkip = { name: string; reason: PsdImportSkipReason };

export type PsdImportPlan = {
  masterWidth: number;
  masterHeight: number;
  /** 底 → 顶 */
  layers: PsdImportLayer[];
  /** 只有 1 个有效像素层（图片节点），否则生成 LayerGroup */
  single: boolean;
  /** 最底层是否铺满母画布且非全透明（只有这种情况才允许标记 isBase） */
  hasFullBase: boolean;
  /** 被跳过的图层及原因（诊断用） */
  skipped: PsdImportSkip[];
};

/** 采样 alpha 判断是否整张全透明（提前退出） */
export function isFullyTransparent(imageData: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): boolean {
  const data = imageData?.data;
  const total = Number(imageData?.width || 0) * Number(imageData?.height || 0);
  if (!data || total <= 0) return true;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 2) return false;
  }
  return true;
}

/** 递归展平 PSD：忽略空组 / 无像素数据 / 零宽高的辅助层；组内的叶子层被提上来 */
function flattenPsdChildren(
  children: unknown[],
  out: PsdImportLayer[],
  skipped: PsdImportSkip[],
  depth = 0
): void {
  if (depth > 8) return;
  for (const child of children) {
    if (!child || typeof child !== 'object') continue;
    const node = child as Record<string, unknown>;
    const label = String(node.name || '').trim().slice(0, 120) || '(未命名)';
    const kids = Array.isArray(node.children) ? node.children : null;
    if (kids && kids.length) {
      flattenPsdChildren(kids, out, skipped, depth + 1);
      continue;
    }
    if (kids && !kids.length) {
      skipped.push({ name: label, reason: 'empty-group' });
      continue;
    }
    const raw = node.imageData as
      | { width?: number; height?: number; data?: Uint8ClampedArray }
      | undefined;
    const data = raw?.data;
    if (!data || !data.length) {
      skipped.push({ name: label, reason: 'no-pixels' });
      continue;
    }
    // ag-psd 的真实 Layer 常常只有 left/top/right/bottom：宽高优先取 imageData
    const width = Math.round(
      finiteNumber(raw?.width, 0) ||
        finiteNumber(node.right, 0) - finiteNumber(node.left, 0)
    );
    const height = Math.round(
      finiteNumber(raw?.height, 0) ||
        finiteNumber(node.bottom, 0) - finiteNumber(node.top, 0)
    );
    if (!(width > 0) || !(height > 0)) {
      skipped.push({ name: label, reason: 'zero-size' });
      continue;
    }
    out.push({
      name: label,
      left: Math.round(finiteNumber(node.left, 0)),
      top: Math.round(finiteNumber(node.top, 0)),
      width,
      height,
      hidden: Boolean(node.hidden),
      imageData: { width, height, data },
    });
  }
}

/**
 * 把 readPsd 的结果变成可落库的导入计划：
 * - 文档尺寸 = psd.width × psd.height；
 * - **所有 .psd（含只有 1 个有效层）统一生成 LayerGroupNode**（single 恒为 false），
 *   以便单层也能使用旋转/翻转、视觉标注、Seedream 单层改图与「回原 PS 位置导出」；
 * - ≥2 层或单层悬浮元素 → LayerGroup，且**仅当最底层铺满母画布且非全透明**才 hasFullBase。
 */
export function psdImportPlan(psd: unknown): PsdImportPlan | null {
  if (!psd || typeof psd !== 'object') return null;
  const doc = psd as Record<string, unknown>;
  const masterWidth = Math.round(finiteNumber(doc.width, 0));
  const masterHeight = Math.round(finiteNumber(doc.height, 0));
  if (!(masterWidth > 0) || !(masterHeight > 0)) return null;
  const layers: PsdImportLayer[] = [];
  const skipped: PsdImportSkip[] = [];
  const children = Array.isArray(doc.children) ? doc.children : [];
  flattenPsdChildren(children, layers, skipped);
  if (!layers.length) return null;
  const bottom = layers[0];
  const hasFullBase =
    bottom.left === 0 &&
    bottom.top === 0 &&
    bottom.width === masterWidth &&
    bottom.height === masterHeight &&
    !isFullyTransparent(bottom.imageData);
  return {
    masterWidth,
    masterHeight,
    layers,
    // 统一走 LayerGroupNode：单层也有顶部工具栏/标注/改图/PS 原位导出
    single: false,
    hasFullBase,
    skipped,
  };
}

/** imageData → PNG Blob（浏览器离屏 canvas） */
export async function imageDataToPngBlob(imageData: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): Promise<Blob> {
  const width = Math.max(1, Math.round(Number(imageData?.width || 0)));
  const height = Math.max(1, Math.round(Number(imageData?.height || 0)));
  const source =
    imageData?.data && imageData.data.length
      ? imageData.data
      : new Uint8ClampedArray(width * height * 4);
  const canvas = createOffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布');
  // ag-psd 返回的可能是 { width, height, data } 普通对象；
  // 而 putImageData 只接受真正的 ImageData（Node/部分环境没有 ImageData 构造器）
  let bitmap: ImageData | null = null;
  try {
    if (typeof ImageData !== 'undefined' && source instanceof Uint8ClampedArray) {
      bitmap = new ImageData(new Uint8ClampedArray(source), width, height);
    }
  } catch {
    bitmap = null;
  }
  if (!bitmap && typeof ctx.createImageData === 'function') {
    bitmap = ctx.createImageData(width, height);
    const length = Math.min(bitmap.data.length, source.length);
    bitmap.data.set(source.subarray ? source.subarray(0, length) : source.slice(0, length));
  }
  if (!bitmap) throw new Error('无法构造 ImageData');
  ctx.putImageData(bitmap, 0, 0);
  return canvasToPngBlob(canvas);
}

/* ---------------- 透明 PNG 自动裁边 ---------------- */

export type PngCropPlan = { left: number; top: number; width: number; height: number };

/**
 * 全画幅透明 PNG 自动裁边：按 alpha 找非透明主体框。
 * 只有「任一边透明边距 ≥12px」且「裁紧后面积 < 90%」且非全透明时才返回裁剪框。
 */
export function computePngCropPlan(
  width: number,
  height: number,
  alphaAt: (x: number, y: number) => number
): PngCropPlan | null {
  const w = Math.round(width);
  const h = Math.round(height);
  if (!(w > 0) || !(h > 0)) return null;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (alphaAt(x, y) <= 2) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return null; // 全透明
  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const maxBorder = Math.max(minX, minY, w - 1 - maxX, h - 1 - maxY);
  if (maxBorder < 12) return null;
  if ((cropW * cropH) / (w * h) >= 0.9) return null;
  return { left: minX, top: minY, width: cropW, height: cropH };
}

/* ---------------- PSD 头部识别（先判格式，再决定是否解析） ---------------- */

export type PsdHeaderInfo = {
  ok: boolean;
  signature: string;
  /** 1=PSD，2=PSB（大文档，ag-psd 不支持） */
  version: number;
  channels: number;
  height: number;
  width: number;
  depth: number;
  colorMode: number;
  colorModeName: string;
  /** 不支持时的原因，用于给出可操作的提示 */
  reason?: 'signature' | 'psb' | 'colorMode' | 'depth';
};

const PSD_COLOR_MODES: Record<number, string> = {
  0: 'Bitmap',
  1: 'Grayscale',
  2: 'Indexed',
  3: 'RGB',
  4: 'CMYK',
  7: 'Multichannel',
  8: 'Duotone',
  9: 'Lab',
};

/**
 * 读 PSD/PSB 文件头（26 字节）：签名、版本、通道数、宽高、位深、颜色模式。
 * 只做「能不能解析」的前置判断，不做像素解码。
 */
export function inspectPsdHeader(buffer: ArrayBuffer | Uint8Array): PsdHeaderInfo {
  const bytes =
    buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || new ArrayBuffer(0));
  const signature =
    bytes.length >= 4
      ? String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
      : '';
  const view = bytes.length >= 26 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
  const version = view ? view.getUint16(4, false) : 0;
  const channels = view ? view.getUint16(12, false) : 0;
  const height = view ? view.getUint32(14, false) : 0;
  const width = view ? view.getUint32(18, false) : 0;
  const depth = view ? view.getUint16(22, false) : 0;
  const colorMode = view ? view.getUint16(24, false) : 0;
  const base = {
    signature,
    version,
    channels,
    height,
    width,
    depth,
    colorMode,
    colorModeName: PSD_COLOR_MODES[colorMode] || `mode ${colorMode}`,
  };
  if (signature !== '8BPS') return { ...base, ok: false, reason: 'signature' };
  if (version === 2) return { ...base, ok: false, reason: 'psb' };
  if (colorMode !== 3) return { ...base, ok: false, reason: 'colorMode' };
  if (depth !== 8) return { ...base, ok: false, reason: 'depth' };
  return { ...base, ok: true };
}

/* ---------------- 原位导出（PS 回位） ---------------- */

function requireAnchor(raw: unknown): PsAnchor {
  const anchor = normalizePsAnchor(raw);
  if (!anchor) throw new Error('缺少 PS 原位锚点');
  return anchor;
}

/** 单张图片 → 母画布尺寸的透明 PNG（按 contain 放进 left/top/width/height） */
export async function exportPsAnchorPngBlob(imageUrl: string, anchor: PsAnchor): Promise<Blob> {
  const a = requireAnchor(anchor);
  const tickets = await requestLayerProxyTickets([imageUrl]);
  const img = await loadDrawableImage(imageUrl, tickets);
  const canvas = createOffscreenCanvas(a.masterWidth, a.masterHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布');
  ctx.clearRect(0, 0, a.masterWidth, a.masterHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const box = containedDrawBox(
    Number(img.naturalWidth || img.width || 0),
    Number(img.naturalHeight || img.height || 0),
    { x: 0, y: 0, w: 1, h: 1 },
    a.width,
    a.height
  );
  if (box) ctx.drawImage(img, a.left + box.dx, a.top + box.dy, box.dw, box.dh);
  return canvasToPngBlob(canvas);
}

/** 单张图片 → 母画布尺寸的单层 PSD（图层尺寸 = 元素框，位置 = left/top） */
export async function exportPsAnchorPsdBlob(
  imageUrl: string,
  anchor: PsAnchor,
  layerName = 'layer'
): Promise<Blob> {
  const a = requireAnchor(anchor);
  const tickets = await requestLayerProxyTickets([imageUrl]);
  const img = await loadDrawableImage(imageUrl, tickets);
  const w = Math.max(1, Math.round(a.width));
  const h = Math.max(1, Math.round(a.height));
  const canvas = createOffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const inner = containedDrawBox(
    Number(img.naturalWidth || img.width || 0),
    Number(img.naturalHeight || img.height || 0),
    { x: 0, y: 0, w: 1, h: 1 },
    w,
    h
  );
  if (inner) ctx.drawImage(img, inner.dx, inner.dy, inner.dw, inner.dh);
  const imageData = ctx.getImageData(0, 0, w, h);
  const doc = buildPsdDocument({
    width: a.masterWidth,
    height: a.masterHeight,
    children: [
      {
        name: String(a.layerName || layerName || 'layer').slice(0, 120),
        left: a.left,
        top: a.top,
        hidden: false,
        imageData: { width: imageData.width, height: imageData.height, data: imageData.data },
      },
    ],
  });
  const { writePsd } = await import('ag-psd');
  const buffer = writePsd(doc as never);
  return new Blob([buffer], { type: 'application/octet-stream' });
}

type InPlaceLayer = {
  layer: CanvasLayer;
  img: HTMLImageElement;
  /** 母画布像素框 */
  masterLeft: number;
  masterTop: number;
  masterWidth: number;
  masterHeight: number;
};

/** 容器各层在 PS 母画布中的像素框（rect × psAnchor 框 + 偏移） */
async function resolveInPlaceLayers(
  node: LayerGroupNodeLike,
  includeHidden: boolean
): Promise<{ anchor: PsAnchor; layers: InPlaceLayer[] }> {
  const anchor = requireAnchor(node.psAnchor);
  const ordered = sortedLayers(node).filter(
    (layer) => includeHidden || layer.visible !== false
  );
  if (!ordered.length) throw new Error('没有可导出的图层');
  const tickets = await requestLayerProxyTickets(ordered.map((layer) => layer.imageUrl));
  const frame = layerFrameSize(node);
  const layers: InPlaceLayer[] = [];
  for (const layer of ordered) {
    const img = await loadDrawableImage(layer.imageUrl, tickets);
    fillLayerNaturalSize(layer, img);
    const rect = resolveLayerRect(layer, Math.max(1, frame.w), Math.max(1, frame.h));
    layers.push({
      layer,
      img,
      masterLeft: anchor.left + rect.x * anchor.width,
      masterTop: anchor.top + rect.y * anchor.height,
      masterWidth: Math.max(1, rect.w * anchor.width),
      masterHeight: Math.max(1, rect.h * anchor.height),
    });
  }
  return { anchor, layers };
}

/** 容器 → 母画布尺寸的透明 PNG：可见层合成后落回 (left/top/width/height) 区域 */
export async function exportGroupInPlacePngBlob(node: LayerGroupNodeLike): Promise<Blob> {
  const { anchor, layers } = await resolveInPlaceLayers(node, false);
  const canvas = createOffscreenCanvas(anchor.masterWidth, anchor.masterHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布');
  ctx.clearRect(0, 0, anchor.masterWidth, anchor.masterHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const item of layers) {
    const inner = containedDrawBox(
      Number(item.img.naturalWidth || item.img.width || 0),
      Number(item.img.naturalHeight || item.img.height || 0),
      { x: 0, y: 0, w: 1, h: 1 },
      item.masterWidth,
      item.masterHeight
    );
    if (!inner) continue;
    if (layerHasTransform(item.layer)) {
      // 位图导出：围绕母画布内的目标框中心旋转/翻转（超出母画布的部分自然裁掉）
      drawLayerTransformed(
        ctx,
        item.img,
        {
          dx: item.masterLeft + inner.dx,
          dy: item.masterTop + inner.dy,
          dw: inner.dw,
          dh: inner.dh,
        },
        item.layer
      );
    } else {
      ctx.drawImage(
        item.img,
        item.masterLeft + inner.dx,
        item.masterTop + inner.dy,
        inner.dw,
        inner.dh
      );
    }
  }
  return canvasToPngBlob(canvas);
}

/** 容器 → 母画布尺寸的分层 PSD：各层保留名称/层级/hidden，位置 = 锚点偏移后的整数坐标 */
export async function exportGroupInPlacePsdBlob(
  node: LayerGroupNodeLike,
  en = false
): Promise<Blob> {
  const { anchor, layers } = await resolveInPlaceLayers(node, true);
  const children: PsdChildInput[] = [];
  for (const item of layers) {
    const rotation = layerRotationDegrees(item.layer);
    const box = {
      dx: item.masterLeft,
      dy: item.masterTop,
      dw: item.masterWidth,
      dh: item.masterHeight,
    };
    // 有旋转时扩容临时画布并回推 left/top，保持旋转中心不变、四角不被裁
    const placement = layerPsdPlacement(box, item.layer);
    const canvas = createOffscreenCanvas(placement.canvasW, placement.canvasH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建离屏画布');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (rotation) {
      drawLayerTransformed(
        ctx,
        item.img,
        {
          dx: placement.drawX,
          dy: placement.drawY,
          dw: placement.drawW,
          dh: placement.drawH,
        },
        item.layer
      );
    } else {
      const inner = containedDrawBox(
        Number(item.img.naturalWidth || item.img.width || 0),
        Number(item.img.naturalHeight || item.img.height || 0),
        { x: 0, y: 0, w: 1, h: 1 },
        placement.canvasW,
        placement.canvasH
      );
      if (inner) drawLayerTransformed(ctx, item.img, inner, item.layer);
    }
    const imageData = ctx.getImageData(0, 0, placement.canvasW, placement.canvasH);
    children.push({
      name: item.layer.isBase
        ? '背景'
        : layerDisplayName(item.layer, en),
      left: placement.left,
      top: placement.top,
      hidden: item.layer.visible === false,
      imageData: { width: imageData.width, height: imageData.height, data: imageData.data },
    });
  }
  const doc = buildPsdDocument({
    width: anchor.masterWidth,
    height: anchor.masterHeight,
    children,
  });
  const { writePsd } = await import('ag-psd');
  const buffer = writePsd(doc as never);
  return new Blob([buffer], { type: 'application/octet-stream' });
}


