/**
 * 临时校验脚本：图层拆分解析适配器 / 请求体构造 / 前端几何换算。
 * 运行：npx tsx scripts/layer-decompose-check.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeCanvas, readPsd, writePsd } from "ag-psd";
import {
  buildLayerDecomposeBody,
  clampLayerMaxImages,
  normalizeLayerOutputFormat,
  normalizeLayerResolution,
  parseLayerDecompositionResults,
} from "../src/services/runningHubLayerDecompose.js";
import {
  containedRect,
  containedDrawBox,
  normalizeLayerOrder,
  rectFromBoundingBox,
  resolveLayerRect,
  layerBoxStyle,
  layerGroupNodeSize,
  layerFrameSize,
  layerExportSizeMode,
  layerSourceSize,
  layerSizeToggleAvailable,
  applyDecomposeResult,
  alignedPngName,
  baseLayerOf,
  buildLayerExport,
  buildPsdDocument,
  buildAlignedPngZip,
  clampOpaqueAlpha,
  composeLayerGroupBlob,
  computePngCropPlan,
  exportGroupInPlacePngBlob,
  exportGroupInPlacePsdBlob,
  exportLayerPsdBlob,
  exportPsAnchorPsdBlob,
  exportPsAnchorPngBlob,
  imageDataToPngBlob,
  inspectPsdHeader,
  applyLayerEditResult,
  annotationsConstraintText,
  buildLayerEditPrompt,
  layerPsdPlacement,
  layerRotationDegrees,
  layerHasTransform,
  layerTransformCss,
  restoreLayerSnapshot,
  snapshotLayerForHistory,
  isFullyTransparent,
  layerDecomposeMenuHtml,
  layerNodeTitle,
  normalizePsAnchor,
  originalSliceName,
  proxyImageSrc,
  psAnchorForLayerRect,
  psdChildSpecs,
  psdImportPlan,
  renderLayerGroupBodyHtml,
  reorderLayersByDrag,
  imageDecomposeBarHtml,
  mapCropRectToSource,
  DECOMPOSE_INLINE_DEFAULTS,
  sortedLayers,
  transparentBorderCrop,
  LAYER_EXPORT_LABELS,
  waitForLayerDecompose,
  type CanvasLayer,
  type LayerGroupNodeLike,
} from "../src/lib/infiniteCanvas/layerGroupNode.js";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${(e as Error).message}`);
  }
}

console.log("[1] 请求体：严格遵守文档字段类型");
check("空 prompt 省略 / watermark 与 textRecognition 是字符串 / 不传 width", () => {
  const body = buildLayerDecomposeBody({ imageUrl: "https://x/y.png", prompt: "  " }, "https://x/y.png");
  assert.equal("prompt" in body, false);
  assert.equal(body.watermark, "false");
  assert.equal(body.optimizePromptMode, "standard");
  assert.equal(body.textRecognition, "false");
  assert.equal(body.resolution, "auto");
  assert.equal(body.outputFormat, "png");
  assert.equal(body.maxImages, 10);
  assert.equal("safetyIdentifier" in body, false);
  assert.equal("width" in body || "height" in body, false);
  assert.equal(Array.isArray(body.imageUrl), false);
});
check("prompt 非空 + maxImages 夹到 2-100 + resolution/outputFormat 归一", () => {
  const body = buildLayerDecomposeBody(
    {
      imageUrl: "u",
      prompt: "拆出人物和天空",
      maxImages: 300,
      resolution: "1.5k",
      outputFormat: "JPG",
      textRecognition: true,
      safetyIdentifier: "sha256_abc",
    },
    "u"
  );
  assert.equal(body.prompt, "拆出人物和天空");
  assert.equal(body.maxImages, 100);
  assert.equal(body.resolution, "1.5K");
  assert.equal(body.outputFormat, "jpeg");
  assert.equal(body.textRecognition, "true");
  assert.equal(body.safetyIdentifier, "sha256_abc");
});
check("defaults 与夹值", () => {
  assert.equal(clampLayerMaxImages("abc"), 10);
  assert.equal(clampLayerMaxImages(1), 2);
  assert.equal(clampLayerMaxImages(30), 30);
  assert.equal(normalizeLayerResolution("2k"), "2K");
  assert.equal(normalizeLayerResolution("bogus"), "auto");
  assert.equal(normalizeLayerOutputFormat("png"), "png");
});

console.log("[2] 解析适配器：只给 url/nodeId/outputType 的通用响应");
check("数组顺序 = 底图 + 前景层", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/a.png", nodeId: "1", outputType: "png", text: null },
    { url: "https://rh/b.png", nodeId: "2", outputType: "png", text: null },
    { url: "https://rh/c.png", nodeId: "3", outputType: "png", text: null },
  ]);
  assert.equal(layers.length, 3);
  assert.equal(layers[0].isBase, true);
  assert.equal(layers[0].zIndex, 0);
  assert.equal(layers[0].name, "背景");
  assert.equal(layers[1].zIndex, 1);
  assert.equal(layers[1].name, "图层 1");
  assert.equal(layers[2].zIndex, 2);
  assert.equal(layers[2].id, "layer_2");
});

console.log("[3] 解析适配器：results[i] 上挂扩展字段（z_index / bounding_box）");
check("显式 z_index + absolute bbox 还原", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png", z_index: 0, name: "背景图" },
    {
      url: "https://rh/fg1.png",
      outputType: "png",
      z_index: 1,
      name: "人物",
      description: "前景人物",
      text: "HELLO",
      bounding_box: [1200, 200, 600, 900],
    },
  ]);
  assert.equal(layers[0].isBase, true);
  assert.equal(layers[0].name, "背景图");
  const fg = layers[1];
  assert.equal(fg.zIndex, 1);
  assert.equal(fg.name, "人物");
  assert.equal(fg.description, "前景人物");
  assert.equal(fg.recognizedText, "HELLO");
  // [1200,200,600,900] 不符合 ltrb 形状 → 按 xywh 解释
  assert.deepEqual(fg.boundingBox, {
    absolute: [1200, 200, 600, 900],
    absoluteFormat: "xywh",
  });
});
check("bounding_box 为官方 ltrb 像素框时带 absoluteFormat=ltrb", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png" },
    {
      url: "https://rh/fg.png",
      outputType: "png",
      z_index: 1,
      bounding_box: [1200, 100, 1600, 700],
    },
  ]);
  assert.deepEqual(layers[1].boundingBox, {
    absolute: [1200, 100, 1600, 700],
    absoluteFormat: "ltrb",
  });
});
check("显式 xywh 字段 / format 声明优先", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png" },
    { url: "https://rh/a.png", outputType: "png", bounding_box: { xywh: [10, 20, 300, 400] } },
  ]);
  assert.deepEqual(layers[1].boundingBox, { absolute: [10, 20, 300, 400], absoluteFormat: "xywh" });
  const second = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png" },
    {
      url: "https://rh/b.png",
      outputType: "png",
      bounding_box: { absolute: [1200, 100, 1600, 700], format: "xywh" },
    },
  ]);
  assert.deepEqual(second[1].boundingBox, {
    absolute: [1200, 100, 1600, 700],
    absoluteFormat: "xywh",
  });
});
check("z_index 乱序：底图永远归 0，其它按序重排", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/x1.png", outputType: "png", z_index: 2 },
    { url: "https://rh/x0.png", outputType: "png", z_index: 0 },
    { url: "https://rh/x1b.png", outputType: "png", z_index: 1 },
  ]);
  assert.equal(layers[0].zIndex, 0);
  assert.equal(layers[0].imageUrl, "https://rh/x0.png");
  assert.equal(layers[1].zIndex, 1);
  assert.equal(layers[1].imageUrl, "https://rh/x1b.png");
  assert.equal(layers[2].zIndex, 2);
  assert.equal(layers[2].imageUrl, "https://rh/x1.png");
});

console.log("[4] 解析适配器：json / txt 元数据文件 + text 里的 JSON");
check("json 元数据 item 不当作图层，元数据按 z_index 合并", () => {
  const meta = {
    layers: [
      { z_index: 0, name: "底图" },
      { z_index: 1, name: "猫", description: "橘猫", bounding_box: [0, 0, 500, 600], text: "喵" },
    ],
  };
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/meta.json", outputType: "json", text: JSON.stringify(meta) },
    { url: "https://rh/l0.png", outputType: "png" },
    { url: "https://rh/l1.png", outputType: "png" },
  ]);
  assert.equal(layers.length, 2, "json 结果不能被当成图层");
  assert.equal(layers[0].name, "底图");
  assert.equal(layers[1].name, "猫");
  assert.equal(layers[1].description, "橘猫");
  assert.equal(layers[1].recognizedText, "喵");
  assert.deepEqual(layers[1].boundingBox, { normalized: [0, 0, 500, 600] });
});
check("只有 txt 结果时返回空（不崩）", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/only.txt", outputType: "txt", text: "no json here" },
  ]);
  assert.equal(layers.length, 0);
});

console.log("[5] 几何：bbox → 归一化 rect");
check("normalized（0-1000）按 left/top/right/bottom 换算", () => {
  const rect = rectFromBoundingBox({ normalized: [100, 200, 600, 800] }, 1000, 1000);
  assert.ok(rect);
  assert.equal(rect!.x, 0.1);
  assert.equal(rect!.y, 0.2);
  assert.ok(Math.abs(rect!.w - 0.5) < 1e-9);
  assert.ok(Math.abs(rect!.h - 0.6) < 1e-9);
});
check("absolute 默认按官方 ltrb 解释", () => {
  // 底图 1000x500；[200,100,400,300] 作 ltrb → x=200,y=100,w=200,h=200
  const rect = rectFromBoundingBox({ absolute: [200, 100, 400, 300] }, 1000, 500);
  assert.ok(rect);
  assert.equal(rect!.x, 0.2);
  assert.equal(rect!.y, 0.2);
  assert.ok(Math.abs(rect!.w - 0.2) < 1e-9);
  assert.ok(Math.abs(rect!.h - 0.4) < 1e-9);
});
check("absolute 官方默认 ltrb：[left,top,right,bottom] 不按宽高误解", () => {
  // 底图 1920x1080；ltrb 解释 → x=200,y=100,w=1000,h=600
  const rect = rectFromBoundingBox({ absolute: [200, 100, 1200, 700] }, 1920, 1080);
  assert.ok(rect);
  assert.ok(Math.abs(rect!.w - 1000 / 1920) < 1e-9);
  assert.ok(Math.abs(rect!.h - 600 / 1080) < 1e-9);
});
check("absolute xywh：显式格式 + ltrb 不合法时自动回退", () => {
  const xywh = rectFromBoundingBox(
    { absolute: [200, 100, 400, 300], absoluteFormat: "xywh" },
    1000,
    500
  );
  assert.ok(xywh);
  assert.equal(xywh!.w, 0.4);
  assert.equal(xywh!.h, 0.6);
  // [60,60,300,40]：ltrb 高为负（不合法）→ 必须按 xywh 解释
  const fallback = rectFromBoundingBox({ absolute: [60, 60, 300, 40] }, 320, 240);
  assert.ok(fallback);
  assert.ok(Math.abs(fallback!.w - 300 / 320) < 1e-9);
  assert.ok(Math.abs(fallback!.h - 40 / 240) < 1e-9);
});
check("无 bbox：按自身宽高比居中适配（不拉伸）", () => {
  // 1:1 图层放进 16:9 底图 → 高度铺满、宽度按比例收窄
  const rect = containedRect(1000, 1000, 1920, 1080);
  assert.equal(rect.h, 1);
  assert.ok(Math.abs(rect.w - 1080 / 1920) < 1e-9);
  assert.ok(Math.abs(rect.x - (1 - 1080 / 1920) / 2) < 1e-9);
  assert.equal(rect.y, 0);
  // 竖长图层 → 高度铺满、宽度更窄
  const tall = containedRect(500, 2000, 1920, 1080);
  assert.equal(tall.h, 1);
  assert.ok(Math.abs(tall.w - (1080 / 1920) * (500 / 2000)) < 1e-9);
  // 超宽图层 → 宽度铺满、高度收窄
  const wide = containedRect(4000, 500, 1920, 1080);
  assert.equal(wide.w, 1);
  assert.ok(Math.abs(wide.h - (1920 / 1080) * (500 / 4000)) < 1e-9);
});
check("底图永远铺满，忽略 bbox", () => {
  const base: CanvasLayer = { id: "l0", zIndex: 0, imageUrl: "u", isBase: true, imgW: 100, imgH: 100 };
  assert.deepEqual(resolveLayerRect(base, 1920, 1080), { x: 0, y: 0, w: 1, h: 1 });
});
check("layerBoxStyle 百分比输出", () => {
  assert.equal(
    layerBoxStyle({ x: 0.1, y: 0.2, w: 0.5, h: 0.25 }),
    "left:10.000%;top:20.000%;width:50.000%;height:25.000%"
  );
});

console.log("[6] 图层顺序规范化");
check("底图固定 0，前景层连续编号", () => {
  const list: CanvasLayer[] = [
    { id: "a", zIndex: 5, imageUrl: "a" },
    { id: "base", zIndex: 9, imageUrl: "b", isBase: true },
    { id: "c", zIndex: 7, imageUrl: "c" },
  ];
  const out = normalizeLayerOrder(list);
  assert.deepEqual(
    out.map((l) => [l.id, l.zIndex, Boolean(l.isBase)]),
    [
      ["base", 0, true],
      ["a", 1, false],
      ["c", 2, false],
    ]
  );
  assert.equal(out[0].locked, true);
});
check("节点默认尺寸按底图比例", () => {
  const wide = layerGroupNodeSize(1920, 1080);
  const tall = layerGroupNodeSize(1080, 1920);
  assert.ok(wide.h < tall.h);
  assert.equal(wide.w, tall.w);
});

console.log("[7] 节点主体渲染（纯字符串，可离线校验）");

const fixture: LayerGroupNodeLike = {
  id: "lg1",
  type: "layerGroup",
  runStatus: "done",
  baseWidth: 1920,
  baseHeight: 1080,
  selectedLayerId: "layer_1",
  layers: [
    {
      id: "layer_0",
      zIndex: 0,
      name: "背景",
      imageUrl: "/uploads/layers/base.png",
      isBase: true,
      locked: true,
      visible: true,
      rect: { x: 0, y: 0, w: 1, h: 1 },
    },
    {
      id: "layer_1",
      zIndex: 1,
      name: "人物",
      imageUrl: "/uploads/layers/fg.png",
      rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 },
      locked: false,
      visible: true,
      recognizedText: "对白文字",
    },
    {
      id: "layer_2",
      zIndex: 2,
      name: "天空",
      imageUrl: "/uploads/layers/sky.png",
      rect: { x: 0, y: 0, w: 1, h: 0.4 },
      locked: false,
      visible: false,
    },
  ],
};

const html = renderLayerGroupBodyHtml({ ...fixture, layersDrawerOpen: true }, { en: false });
check("底图 + 透明层 + 手柄 + 面板 + 合并条齐全", () => {
  assert.ok(html.includes('class="lg-stage"'));
  assert.ok(html.includes("lg-base-img"));
  assert.ok(html.includes('data-lg-layer="layer_1"'));
  assert.ok(html.includes("left:10.000%;top:20.000%;width:50.000%;height:60.000%"));
  assert.ok(html.includes('data-lg-handle="se"'), "前景层应有缩放手柄");
  assert.ok(html.includes('data-lg-merge="1"'));
  assert.ok(html.includes("不消耗积分"), "底部提示文案");
});
check("隐藏层不画在画布上，但仍出现在面板里", () => {
  assert.equal(html.includes('data-lg-layer="layer_2"'), false);
  assert.ok(html.includes('data-lg-row="layer_2"'));
});
check("面板按渲染顺序从上到下：顶层在前、底图在最下", () => {
  const row2 = html.indexOf('data-lg-row="layer_2"');
  const row1 = html.indexOf('data-lg-row="layer_1"');
  const row0 = html.indexOf('data-lg-row="layer_0"');
  assert.ok(row2 > 0 && row1 > 0 && row0 > 0);
  assert.ok(row2 < row1, "顶层应在第一层之前");
  assert.ok(row1 < row0, "底图应在最后");
});
check("底图锁定不可解锁；识别文字可查看/复制", () => {
  assert.ok(/data-lg-lock="layer_0"[^>]*disabled/.test(html));
  assert.ok(html.includes('data-lg-text="layer_1"'));
  assert.ok(html.includes("<b>T</b>"), "T 文字标签");
  assert.ok(html.includes('data-lg-text-pop="layer_1"'));
  assert.ok(html.includes('data-lg-copy="layer_1"'));
  assert.ok(html.includes('data-lg-to-text="layer_1"'), "提取为文本节点");
  assert.ok(html.includes("对白文字"));
});
check("每行都有「拆出为节点」；底条有「导出 ▾」三种格式", () => {
  assert.ok(html.includes('data-lg-extract="layer_0"'), "底图也能拆出");
  assert.ok(html.includes('data-lg-extract="layer_1"'));
  assert.ok(html.includes('data-lg-extract="layer_2"'));
  assert.ok(html.includes('data-lg-export-toggle="1"'));
  for (const kind of ["psd", "png-aligned", "original"]) {
    assert.ok(html.includes(`data-lg-export="${kind}"`), kind);
  }
  // 没有 psAnchor 时不出现「回原 PS 位置」区
  assert.equal(html.includes('data-lg-export="ps-png"'), false);
  assert.equal(Object.keys(LAYER_EXPORT_LABELS).length, 5);
});
check("排队 / 运行 / 失败三态", () => {
  const queued = renderLayerGroupBodyHtml({ ...fixture, runStatus: "queued" }, { en: false });
  assert.ok(queued.includes("排队中"));
  const running = renderLayerGroupBodyHtml({ ...fixture, runStatus: "running" }, { en: true });
  assert.ok(running.includes("Running"));
  const failed = renderLayerGroupBodyHtml(
    { ...fixture, runStatus: "failed", error: "boom" },
    { en: false }
  );
  assert.ok(failed.includes("拆层失败"));
  assert.ok(failed.includes("boom"));
  assert.ok(failed.includes("data-lg-retry"));
});
check("空图层兜底", () => {
  const empty = renderLayerGroupBodyHtml({ id: "x", type: "layerGroup", layers: [] }, { en: true });
  assert.ok(empty.includes("No layers yet"));
});

console.log("[8] 拆层参数气泡");
check("默认值 / 选项齐全（2-100 滑块、4 档清晰度、文字识别开关）", () => {
  const menu = layerDecomposeMenuHtml(undefined, false);
  assert.ok(menu.includes('min="2"'));
  assert.ok(menu.includes('max="100"'));
  assert.ok(menu.includes('value="10"'));
  assert.ok(menu.includes("留空则自动拆分主要元素"));
  for (const value of ["auto", "1K", "1.5K", "2K"]) {
    assert.ok(menu.includes(`value="${value}"`), value);
  }
  assert.ok(menu.includes("data-ld-text"));
  assert.ok(menu.includes("data-ld-run"));
});
check("回填已用参数", () => {
  const menu = layerDecomposeMenuHtml({ prompt: "拆出人物", maxImages: 24, textRecognition: true }, true);
  assert.ok(menu.includes("拆出人物"));
  assert.ok(menu.includes('value="24"'));
  assert.ok(menu.includes('aria-pressed="true"'));
});

console.log("[9] 后端结果 → 节点图层映射");
check("bbox 定位 / 无 bbox 自然比例 / 底图铺满", () => {
  const node: LayerGroupNodeLike = { id: "n", type: "layerGroup", layers: [] };
  applyDecomposeResult(
    node,
    {
      baseWidth: 1000,
      baseHeight: 500,
      layers: [
        { id: "layer_0", zIndex: 0, imageUrl: "/b.png", isBase: true, width: 1000, height: 500 },
        {
          id: "layer_1",
          zIndex: 1,
          imageUrl: "/f.png",
          boundingBox: { normalized: [100, 100, 600, 500] },
          width: 300,
          height: 200,
        },
        { id: "layer_2", zIndex: 2, imageUrl: "/g.png", width: 250, height: 500 },
      ],
    },
    false
  );
  const layers = node.layers || [];
  assert.equal(layers.length, 3);
  assert.deepEqual(layers[0].rect, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(layers[0].locked, true);
  assert.deepEqual(layers[1].rect, { x: 0.1, y: 0.1, w: 0.5, h: 0.4 });
  // 250x500 竖图放进 1000x500：高度铺满、宽度 = (500/1000)*(250/500) = 0.25
  assert.ok(Math.abs((layers[2].rect?.w || 0) - 0.25) < 1e-9);
  assert.equal(layers[2].rect?.h, 1);
  assert.equal(node.baseWidth, 1000);
  assert.equal(node.baseHeight, 500);
  assert.equal(node.runStatus, "done");
  assert.equal(node.selectedLayerId, "layer_1");
});

console.log("[10] 同源图片代理签名 URL");
check("proxyImageSrc 编码并附加 exp/sig，无票时只带 url", () => {
  const url = "https://cdn.example.cn/a b.png";
  const plain = proxyImageSrc(url);
  assert.equal(plain, `/api/ai/layer-image-proxy?url=${encodeURIComponent(url)}`);
  const signed = proxyImageSrc(url, { exp: 1234, tickets: { [url]: "abc123" } });
  assert.ok(signed.startsWith(plain));
  assert.ok(signed.includes("exp=1234"));
  assert.ok(signed.includes("sig=abc123"));
  const other = proxyImageSrc(url, { exp: 1234, tickets: {} });
  assert.equal(other, plain, "无该 url 的签名时不能乱带");
});

console.log("[11] 前端轮询（打桩 fetch，2.5s 间隔上限内）");

async function acheck(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${(e as Error).stack || e}`);
  }
}

const realFetch = globalThis.fetch;

await acheck("真实状态序列 QUEUED → RUNNING → SUCCESS", async () => {
  const seen: string[] = [];
  let tick = 0;
  globalThis.fetch = (async () => {
    tick += 1;
    if (tick === 1) return new Response(JSON.stringify({ status: "QUEUED" }), { status: 200 });
    if (tick === 2) return new Response(JSON.stringify({ status: "RUNNING" }), { status: 200 });
    return new Response(
      JSON.stringify({
        status: "SUCCESS",
        layers: [{ id: "layer_0", zIndex: 0, imageUrl: "/uploads/layers/a.png", isBase: true }],
        baseWidth: 40,
        baseHeight: 24,
      }),
      { status: 200 }
    );
  }) as typeof fetch;
  try {
    const data = await waitForLayerDecompose("task_x", {
      intervalMs: 500,
      onStatus: (status) => seen.push(status),
    });
    assert.equal(data.status, "SUCCESS");
    assert.equal(data.layers?.length, 1);
    assert.deepEqual(seen, ["QUEUED", "RUNNING", "SUCCESS"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await acheck("首次 SUCCESS 转存 504 时自动重试拿到缓存结果", async () => {
  let tick = 0;
  globalThis.fetch = (async () => {
    tick += 1;
    if (tick === 1) {
      return new Response("<html>504 Gateway Time-out</html>", { status: 504 });
    }
    return new Response(
      JSON.stringify({
        status: "SUCCESS",
        layers: [{ id: "layer_0", zIndex: 0, imageUrl: "/uploads/layers/a.png", isBase: true }],
      }),
      { status: 200 }
    );
  }) as typeof fetch;
  try {
    const data = await waitForLayerDecompose("task_x", { intervalMs: 500 });
    assert.equal(data.status, "SUCCESS");
  } finally {
    globalThis.fetch = realFetch;
  }
});

await acheck("任务过期（404 expired）立即失败，不做无谓重试", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: "任务不存在或已过期", expired: true }), {
      status: 404,
    });
  }) as typeof fetch;
  try {
    await assert.rejects(() => waitForLayerDecompose("task_x", { intervalMs: 500 }), /已过期/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await acheck("FAILED 抛错带错误码", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ status: "FAILED", errorCode: "RH_5001", errorMessage: "显存不足" }),
      { status: 200 }
    )) as typeof fetch;
  try {
    await assert.rejects(
      () => waitForLayerDecompose("task_x", { intervalMs: 500 }),
      /RH_5001.*显存不足/
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

console.log("[12] 实测返回体回归（2026-11-11 真实 SUCCESS 日志）");
const REAL_RESULTS = [
  {
    url: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/a/output/base.png",
    outputType: "png",
    text: null,
    size: "1024x1024",
    background: "opaque",
    zindex: 0,
  },
  {
    url: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/a/output/panther.png",
    outputType: "png",
    text: null,
    name: "紫蓝渐变黑豹主体，亮黄色发光双眼，露尖牙张嘴，带白色长胡须，毛发边缘有紫橙渐变光晕",
    size: "1130x928",
    boundingBox: { absolute: [53, 0, 936, 726], normalized: [52, 0, 914, 709] },
    description: "紫蓝渐变黑豹主体，亮黄色发光双眼，露尖牙张嘴，带白色长胡须，毛发边缘有紫橙渐变光晕",
    background: "transparent",
    zindex: 1,
  },
  {
    url: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/a/output/leaves.png",
    outputType: "png",
    text: null,
    name: "标题后方的鲜绿色龟背竹叶装饰组",
    size: "1493x703",
    boundingBox: { absolute: [0, 425, 1024, 907], normalized: [0, 415, 1000, 886] },
    description: "标题后方的鲜绿色龟背竹叶装饰组",
    background: "transparent",
    zindex: 2,
  },
  {
    url: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/a/output/jungle.png",
    outputType: "png",
    text: null,
    name: "银白立体粗体字“JUNGLE”，带深色描边",
    size: "1548x678",
    boundingBox: { absolute: [197, 504, 813, 774], normalized: [192, 492, 794, 756] },
    description: "银白立体粗体字“JUNGLE”，带深色描边",
    background: "transparent",
    zindex: 3,
  },
  {
    url: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/a/output/panther-text.png",
    outputType: "png",
    text: null,
    name: "黄橙立体粗体字“PANTHER”，带深色描边与红色爪痕装饰",
    size: "1540x681",
    boundingBox: { absolute: [53, 573, 972, 980], normalized: [52, 560, 949, 957] },
    description: "黄橙立体粗体字“PANTHER”，带深色描边与红色爪痕装饰",
    background: "transparent",
    zindex: 4,
  },
];

check("实测字段：zindex / size / background / boundingBox 全解析", () => {
  const layers = parseLayerDecompositionResults(REAL_RESULTS);
  assert.equal(layers.length, 5);
  assert.equal(layers[0].isBase, true);
  assert.equal(layers[0].name, "背景");
  assert.equal(layers[0].background, "opaque");
  assert.equal(layers[0].width, 1024);
  assert.equal(layers[0].height, 1024);
  assert.equal(layers[0].boundingBox, undefined);

  const panther = layers[1];
  assert.equal(panther.zIndex, 1);
  assert.equal(panther.background, "transparent");
  assert.equal(panther.width, 1130);
  assert.equal(panther.height, 928);
  assert.ok(panther.name.startsWith("紫蓝渐变黑豹主体"));
  assert.deepEqual(panther.boundingBox, {
    absolute: [53, 0, 936, 726],
    absoluteFormat: "ltrb",
    normalized: [52, 0, 914, 709],
  });
  assert.equal(layers[2].zIndex, 2);
  assert.equal(layers[4].zIndex, 4);
});

check("zindex 决定层级（数组顺序被打乱也按 zindex 排）", () => {
  const shuffled = [REAL_RESULTS[0], { ...REAL_RESULTS[3] }, { ...REAL_RESULTS[1] }, { ...REAL_RESULTS[4] }, { ...REAL_RESULTS[2] }];
  const layers = parseLayerDecompositionResults(shuffled);
  const byName = (needle: string) => layers.find((layer) => layer.name.includes(needle));
  assert.equal(byName("黑豹")!.zIndex, 1);
  assert.equal(byName("龟背竹")!.zIndex, 2);
  assert.equal(byName("JUNGLE")!.zIndex, 3);
  assert.equal(byName("PANTHER")!.zIndex, 4);
});

check("实测 bbox 落到界面：ltrb 不被当成 xywh（1024×1024 底图）", () => {
  const layers = parseLayerDecompositionResults(REAL_RESULTS);
  const panther = layers[1];
  const rect = resolveLayerRect({ ...panther, id: "l1", imageUrl: panther.imageUrl }, 1024, 1024);
  assert.ok(Math.abs(rect.x - 53 / 1024) < 1e-9);
  assert.equal(rect.y, 0);
  assert.ok(Math.abs(rect.w - 883 / 1024) < 1e-9, `w=${rect.w}`);
  assert.ok(Math.abs(rect.h - 726 / 1024) < 1e-9);
  const leaves = layers[2];
  const leavesRect = resolveLayerRect({ ...leaves, id: "l2", imageUrl: leaves.imageUrl }, 1024, 1024);
  assert.equal(leavesRect.x, 0);
  assert.ok(Math.abs(leavesRect.y - 425 / 1024) < 1e-9);
  assert.equal(leavesRect.w, 1);
  assert.ok(Math.abs(leavesRect.h - 482 / 1024) < 1e-9);
});

console.log("[13] 合并导出像素对齐（打桩 canvas，1024×1024 实测底图）");

type FakeDraw = {
  src: string;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  cw: number;
  ch: number;
  probe: boolean;
};

const IMG_SIZES: Record<string, [number, number]> = {
  "/uploads/layers/0.png": [1024, 1024],
  "/uploads/layers/1.png": [1130, 928],
  "/uploads/layers/2.png": [1493, 703],
  "/uploads/layers/3.png": [1548, 678],
  "/uploads/layers/4.png": [1540, 681],
  // 第 [19] 组：模型底图 958×1094 / 原图 506×578
  "/uploads/layers/19-base.png": [958, 1094],
  "/uploads/layers/19-fg1.png": [900, 700],
  "/uploads/layers/19-fg2.png": [300, 800],
  // 第 [20] 组：实测 745×753 原图 / 模型底图 1019×1029
  "/uploads/layers/20-base.png": [1019, 1029],
  "/uploads/layers/20-fg.png": [1076, 975],
  // 第 [23] 组：单层几何变换
  "/uploads/layers/xf-base.png": [1000, 1000],
  "/uploads/layers/xf-fg.png": [400, 200],
  // 第 [21] 组：PS 原位往返
  "/uploads/layers/ps-crop.png": [506, 578],
  "/uploads/layers/ps-ai-base.png": [1019, 1029],
  "/uploads/layers/ps-ai-fg.png": [1076, 975],
  "/uploads/layers/ps-import-bottom.png": [506, 578],
  "/uploads/layers/ps-import-top.png": [300, 200],
  "/uploads/layers/ps-upscaled.png": [1024, 1168],
};

function installFakeDom(state: {
  draws: FakeDraw[];
  canvas: { w: number; h: number };
  blobs?: Array<{ w: number; h: number }>;
}) {
  const makeImage = () => {
    const img: any = {
      naturalWidth: 1024,
      naturalHeight: 1024,
      width: 1024,
      height: 1024,
      crossOrigin: '',
      decoding: '',
      onload: null,
      onerror: null,
      _src: '',
    };
    Object.defineProperty(img, 'src', {
      get: () => img._src,
      set: (value: string) => {
        img._src = value;
        const size = IMG_SIZES[value] || [1024, 1024];
        img.naturalWidth = size[0];
        img.naturalHeight = size[1];
        img.width = size[0];
        img.height = size[1];
        queueMicrotask(() => img.onload?.());
      },
    });
    return img;
  };
  const makeCanvas = () => {
    let probe = false;
    const canvas: any = {
      width: 0,
      height: 0,
      setAttribute: (name: string) => {
        if (name === "data-lg-probe") probe = true;
      },
      getAttribute: (name: string) => (name === "data-lg-probe" && probe ? "1" : null),
      getContext: () => ({
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low",
        clearRect: () => undefined,
        putImageData: () => undefined,
        // 变换 API：离线断言只关心「最终绘制框」，变换本身用纯函数校验
        save: () => undefined,
        restore: () => undefined,
        translate: () => undefined,
        rotate: () => undefined,
        scale: () => undefined,
        getImageData: (x: number, y: number, w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        drawImage: (...args: any[]) => {
          // 兼容 drawImage(img, dx, dy, dw, dh) 与九参数版本（img, sx, sy, sw, sh, dx, dy, dw, dh）
          const nine = args.length >= 9;
          const dx = Number(nine ? args[5] : args[1]);
          const dy = Number(nine ? args[6] : args[2]);
          const dw = Number(nine ? args[7] : args[3]);
          const dh = Number(nine ? args[8] : args[4]);
          // 每个 canvas 独立，记录自身尺寸 + 是否探测画布，断言时才不会被辅助绘制污染
          state.draws.push({
            src: args[0]?._src || "",
            dx,
            dy,
            dw,
            dh,
            cw: canvas.width,
            ch: canvas.height,
            probe,
          });
        },
      }),
      toBlob: (cb: (blob: Blob | null) => void) => {
        state.canvas.w = canvas.width;
        state.canvas.h = canvas.height;
        state.blobs?.push({ w: canvas.width, h: canvas.height });
        cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
      },
    };
    return canvas;
  };
  (globalThis as any).Image = function FakeImage() {
    return makeImage();
  };
  (globalThis as any).document = {
    createElement: (tag: string) => (tag === "canvas" ? makeCanvas() : {}),
  };
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3005' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
}

const composeState = { draws: [] as FakeDraw[], canvas: { w: 0, h: 0 } };
installFakeDom(composeState);

const parsedReal = parseLayerDecompositionResults(REAL_RESULTS);
const composeNode: LayerGroupNodeLike = { id: "c1", type: "layerGroup", layers: [] };
applyDecomposeResult(
  composeNode,
  {
    baseWidth: 1024,
    baseHeight: 1024,
    layers: parsedReal.map((layer, index) => ({
      id: layer.id,
      zIndex: layer.zIndex,
      name: layer.name,
      description: layer.description,
      recognizedText: layer.recognizedText,
      imageUrl: `/uploads/layers/${index}.png`,
      boundingBox: layer.boundingBox,
      isBase: layer.isBase,
      width: layer.width,
      height: layer.height,
    })),
  },
  false
);

const drawsOnCanvas = (draws: FakeDraw[], w: number, h: number) =>
  draws.filter((draw) => !draw.probe && draw.cw === w && draw.ch === h);

await acheck("合并画布尺寸 = 底图原始分辨率，底图 full-bleed 不拉伸", async () => {
  composeState.draws.length = 0;
  const { blob, width, height } = await composeLayerGroupBlob(composeNode);
  assert.ok(blob.size > 0);
  assert.equal(width, 1024);
  assert.equal(height, 1024);
  assert.equal(composeState.canvas.w, 1024);
  assert.equal(composeState.canvas.h, 1024);
  const onCanvas = drawsOnCanvas(composeState.draws, 1024, 1024);
  const bases = onCanvas.filter((draw) => draw.src === "/uploads/layers/0.png");
  assert.equal(bases.length, 2, "底图 = 外扩垫底 + 精确覆盖");
  assert.deepEqual([bases[0].dx, bases[0].dy, bases[0].dw, bases[0].dh], [-2, -2, 1028, 1028]);
  assert.deepEqual([bases[1].dx, bases[1].dy, bases[1].dw, bases[1].dh], [0, 0, 1024, 1024]);
});

await acheck("bbox 层像素定位：黑豹 x=53 / w=883，叶片 y=425 / h=482", async () => {
  const onCanvas = drawsOnCanvas(composeState.draws, 1024, 1024);
  const panther = onCanvas.find((draw) => draw.src === "/uploads/layers/1.png")!;
  assert.ok(Math.abs(panther.dx - 53) < 1e-9, `dx=${panther.dx}`);
  assert.ok(Math.abs(panther.dw - 883) < 1e-6, `dw=${panther.dw}`);
  // 726 高的框里放 1130×928 的图：contain 后等比，垂直居中留 0.42px
  const scale = 883 / 1130;
  assert.ok(Math.abs(panther.dh - 928 * scale) < 1e-6, `dh=${panther.dh}`);
  assert.ok(Math.abs(panther.dy - (726 - 928 * scale) / 2) < 1e-6, `dy=${panther.dy}`);
  assert.ok(Math.abs(panther.dw / panther.dh - 1130 / 928) < 1e-9, "不能变形");

  const leaves = onCanvas.find((draw) => draw.src === "/uploads/layers/2.png")!;
  // 框 1024×482 里放 1493×703：高度顶满、宽度居中留 ~0.17px
  assert.ok(Math.abs(leaves.dx - (1024 - 1493 * (482 / 703)) / 2) < 1e-9, `dx=${leaves.dx}`);
  assert.equal(leaves.dy, 425);
  assert.ok(Math.abs(leaves.dh - 482) < 1e-9, `dh=${leaves.dh}`);
  assert.ok(Math.abs(leaves.dw / leaves.dh - 1493 / 703) < 1e-9, "不能变形");
});

await acheck("拖拽/缩放后合并：分数坐标精确映射，无 1-2px 偏移", async () => {
  const target = (composeNode.layers || []).find((layer) => layer.id === "layer_1")!;
  target.rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
  delete target.boundingBox;
  composeState.draws.length = 0;
  await composeLayerGroupBlob(composeNode);
  const drawn = drawsOnCanvas(composeState.draws, 1024, 1024).find(
    (call) => call.src === "/uploads/layers/1.png"
  )!;
  // 0.1×1024=102.4，0.2×1024=204.8，0.3×1024=307.2，0.4×1024=409.6
  assert.ok(Math.abs(drawn.dx - 102.4) < 1e-9, `dx=${drawn.dx}`);
  assert.ok(Math.abs(drawn.dy - 283.4575) < 1e-3, `dy=${drawn.dy}`);
  assert.ok(Math.abs(drawn.dw - 307.2) < 1e-6, `dw=${drawn.dw}`);
  const scale = 307.2 / 1130;
  assert.ok(Math.abs(drawn.dh - 928 * scale) < 1e-6, `dh=${drawn.dh}`);
  assert.ok(Math.abs(drawn.dw / drawn.dh - 1130 / 928) < 1e-9, "缩放后仍不能变形");
});

await acheck("隐藏层不参与合成，层序仍按 zIndex", async () => {
  const leaves = (composeNode.layers || []).find((layer) => layer.id === "layer_2")!;
  leaves.visible = false;
  composeState.draws.length = 0;
  await composeLayerGroupBlob(composeNode);
  const onCanvas = drawsOnCanvas(composeState.draws, 1024, 1024);
  assert.equal(onCanvas.some((call) => call.src === "/uploads/layers/2.png"), false);
  assert.deepEqual(
    onCanvas.map((call) => call.src),
    [
      "/uploads/layers/0.png",
      "/uploads/layers/0.png",
      "/uploads/layers/1.png",
      "/uploads/layers/3.png",
      "/uploads/layers/4.png",
    ]
  );
  leaves.visible = true;
});

console.log("[14] 单层拆出为节点：标题 / 持久化 URL / 原图尺寸");
const extractBase = (composeNode.layers || [])[0];
const extractFg = (composeNode.layers || []).find((layer) => layer.id === "layer_1")!;

check("标题 = 原图名_图层名（底图为 _背景）", () => {
  assert.equal(layerNodeTitle("海报", extractBase, false), "海报_背景");
  assert.equal(layerNodeTitle("海报.png", extractFg, false), `海报_${extractFg.name}`);
  // 图层名是上游给的（不随语言切换翻译），英文环境只影响自动补名
  assert.equal(layerNodeTitle("", extractBase, true), "image_背景");
});
check("使用已持久化高清 URL，并带上原图尺寸（保 Alpha 的 PNG）", () => {
  assert.equal(extractFg.imageUrl, "/uploads/layers/1.png");
  assert.equal(extractFg.isBase, false);
  assert.equal(extractFg.imgW, 1130);
  assert.equal(extractFg.imgH, 928);
  // 底图也允许拆出（需求：含底图）
  assert.equal(extractBase.imageUrl, "/uploads/layers/0.png");
  assert.equal(extractBase.imgW, 1024);
  assert.equal(extractBase.imgH, 1024);
});

console.log("[15] 分层 PSD：文档尺寸 / 层序 / 坐标 / 隐藏标记");

// ag-psd 读取需要 canvas 桩（只读元数据，跳过像素）
function psdCanvasFactory(width = 1, height = 1) {
  const canvas: any = {
    width,
    height,
    getContext: () => ({
      canvas,
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (x: number, y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: () => undefined,
      drawImage: () => undefined,
    }),
  };
  return canvas;
}
initializeCanvas(
  psdCanvasFactory as any,
  ((w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(w * h * 4),
  })) as any
);

const psdFrame = { w: 1024, h: 1024 };
// 独立建一个节点：避免受第 [13] 组「拖拽后 rect」状态影响
const psdNode: LayerGroupNodeLike = { id: "psd1", type: "layerGroup", layers: [] };
applyDecomposeResult(
  psdNode,
  {
    baseWidth: 1024,
    baseHeight: 1024,
    layers: parsedReal.map((layer, index) => ({
      id: layer.id,
      zIndex: layer.zIndex,
      name: layer.name,
      description: layer.description,
      recognizedText: layer.recognizedText,
      imageUrl: `/uploads/layers/${index}.png`,
      boundingBox: layer.boundingBox,
      isBase: layer.isBase,
      width: layer.width,
      height: layer.height,
    })),
  },
  false
);
const psdBoxes = sortedLayers(psdNode).map((layer) => {
  const rect = layer.isBase ? { x: 0, y: 0, w: 1, h: 1 } : resolveLayerRect(layer, psdFrame.w, psdFrame.h);
  const [iw, ih] = IMG_SIZES[`/uploads/layers/${layer.zIndex}.png`] || [1024, 1024];
  return {
    layer,
    box: containedDrawBox(iw, ih, rect, psdFrame.w, psdFrame.h)!,
    isBase: Boolean(layer.isBase),
  };
});
const psdSpecs = psdChildSpecs(psdBoxes, false);

check("层序从底到顶（zIndex 升序），坐标按 contain 框 + 取整", () => {
  assert.deepEqual(
    psdSpecs.map((spec) => spec.name),
    ["背景", ...sortedLayers(psdNode).slice(1).map((layer) => layer.name!)]
  );
  // PSD 只认整数像素：left/top 取整后必须是这些值
  assert.deepEqual(
    psdSpecs.map((spec) => [Math.round(spec.left), Math.round(spec.top), spec.hidden]),
    [
      [0, 0, false],
      [53, 0, false],
      [0, 425, false],
      [197, 504, false],
      [53, 573, false],
    ]
  );
  // contain 居中带来的亚像素（非偏移），取整后归零
  assert.ok(Math.abs(psdSpecs[1].top - 0.423) < 1e-3, `top=${psdSpecs[1].top}`);
  assert.ok(Math.abs(psdSpecs[2].left - 0.175) < 1e-3, `left=${psdSpecs[2].left}`);
});

check("buildPsdDocument：文档尺寸=底图原始分辨率，left/top 取整、hidden 透传", () => {
  const doc = buildPsdDocument({
    width: 1024.4,
    height: 1023.6,
    children: [
      { ...psdSpecs[0], imageData: { width: 1, height: 1, data: new Uint8ClampedArray(4) } },
      {
        name: "拖拽后",
        left: 102.4,
        top: 283.4575,
        hidden: true,
        imageData: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      },
    ],
  });
  assert.equal(doc.width, 1024);
  assert.equal(doc.height, 1024);
  assert.equal(doc.children[1].left, 102);
  assert.equal(doc.children[1].top, 283);
  assert.equal(doc.children[1].hidden, true);
  assert.equal(doc.children[0].hidden, false);
});

check("writePsd → readPsd：层序 / 坐标 / hidden 往返一致（与浏览器同一路径）", () => {
  const mk = (w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(w * h * 4).fill(255),
  });
  const doc = buildPsdDocument({
    width: 120,
    height: 80,
    children: [
      { name: "背景", left: 0, top: 0, hidden: false, imageData: mk(120, 80) },
      { name: "人物", left: 12, top: 7, hidden: false, imageData: mk(30, 20) },
      { name: "文字", left: 30, top: 40, hidden: true, imageData: mk(40, 10) },
    ],
  });
  const arrayBuffer = writePsd(doc as never) as ArrayBuffer;
  assert.ok(arrayBuffer instanceof ArrayBuffer, "writePsd 必须返回 ArrayBuffer");
  assert.ok(arrayBuffer.byteLength > 100, `psd bytes=${arrayBuffer.byteLength}`);
  const psd = readPsd(arrayBuffer as any, { skipLayerImageData: true, skipThumbnail: true } as any);
  assert.equal(psd.width, 120);
  assert.equal(psd.height, 80);
  const children = psd.children || [];
  assert.deepEqual(children.map((child: any) => child.name), ["背景", "人物", "文字"]);
  assert.deepEqual(
    children.map((child: any) => [child.left, child.top, Boolean(child.hidden)]),
    [
      [0, 0, false],
      [12, 7, false],
      [30, 40, true],
    ]
  );
});

console.log("[16] OCR 文字：别名提取 + 纯文本结果项");
const ocrAliases: Array<[string, Record<string, unknown>]> = [
  ["text", { text: "别名-A" }],
  ["recognized_text", { recognized_text: "别名-B" }],
  ["recognizedText", { recognizedText: "别名-C" }],
  ["ocr_text", { ocr_text: "别名-D" }],
  ["ocrText", { ocrText: "别名-E" }],
];
for (const [alias, payload] of ocrAliases) {
  check(`metaFromObject 识别 ${alias}`, () => {
    const layers = parseLayerDecompositionResults([
      { url: "https://rh/base.png", outputType: "png", zindex: 0 },
      { url: "https://rh/fg.png", outputType: "png", zindex: 1, ...payload },
    ]);
    assert.equal(layers[1].recognizedText, String(Object.values(payload)[0]));
    assert.equal(layers[0].recognizedText, "");
  });
}

check("纯文本结果项按顺序回填到图层", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png", zindex: 0 },
    { url: "https://rh/fg1.png", outputType: "png", zindex: 1 },
    { url: "https://rh/fg2.png", outputType: "png", zindex: 2 },
    { url: "https://rh/t1.txt", outputType: "txt", text: "第一段文字" },
    { url: "https://rh/t2.txt", outputType: "txt", text: "第二段文字" },
  ]);
  assert.equal(layers.length, 3);
  assert.equal(layers[0].recognizedText, "第一段文字");
  assert.equal(layers[1].recognizedText, "第二段文字");
  assert.equal(layers[2].recognizedText, "");
});
check("文本项与图层数量一致时按位置一一对应", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png", zindex: 0 },
    { url: "https://rh/fg1.png", outputType: "png", zindex: 1 },
    { url: "https://rh/t1.txt", outputType: "txt", text: "底图字" },
    { url: "https://rh/t2.txt", outputType: "txt", text: "前景字" },
  ]);
  assert.equal(layers[0].recognizedText, "底图字");
  assert.equal(layers[1].recognizedText, "前景字");
});
check("JSON 文本项仍按元数据合并，不误当 OCR", () => {
  const layers = parseLayerDecompositionResults([
    { url: "https://rh/base.png", outputType: "png", zindex: 0 },
    { url: "https://rh/fg.png", outputType: "png", zindex: 1 },
    {
      url: "https://rh/meta.json",
      outputType: "json",
      text: JSON.stringify({ layers: [{ z_index: 1, name: "命名层", text: "OCR-元数据" }] }),
    },
  ]);
  assert.equal(layers[1].name, "命名层");
  assert.equal(layers[1].recognizedText, "OCR-元数据");
});

console.log("[17] 导出文件命名");
check("对齐画布 PNG 包：00_背景.png / 01_图层名.png，非法字符转义", () => {
  assert.equal(alignedPngName(0, extractBase, false), "00_背景.png");
  assert.equal(alignedPngName(1, extractFg, false), `01_${extractFg.name}.png`);
  assert.equal(alignedPngName(3, { ...extractFg, name: "a/b:c*?" }, false), "03_a_b_c__.png");
});
check("原始切片包保留扩展名", () => {
  assert.ok(originalSliceName(2, extractFg, false).endsWith(".png"));
  assert.equal(originalSliceName(0, extractBase, false), "00_背景.png");
  assert.equal(LAYER_EXPORT_LABELS.psd.zh.includes("PSD"), true);
  assert.equal(typeof buildLayerExport, "function");
});

console.log("[18] 浏览器平台兼容（无 Node Buffer 全局）");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(scriptDir, "..");
const modulePath = path.join(
  projectRoot,
  "src",
  "lib",
  "infiniteCanvas",
  "layerGroupNode.ts"
);
const jszipBundlePath = path.join(projectRoot, "node_modules", "jszip", "dist", "jszip.min.js");

check("源码只调 writePsd（不得再出现 writePsdBuffer 调用）", () => {
  const source = readFileSync(modulePath, "utf8");
  assert.equal(source.includes("writePsdBuffer("), false, "writePsdBuffer 依赖 Node Buffer，浏览器会抛错");
  assert.ok(source.includes("writePsd("), "应使用 writePsd → ArrayBuffer");
  assert.ok(source.includes("application/octet-stream"), "PSD 以 octet-stream 下载");
  assert.ok(source.includes("generateAsync({ type: 'blob' })"), "ZIP 走浏览器 Blob 输出");
});

await acheck("删掉 Buffer 全局后：中文图层名 + Alpha 的 PSD 写入/回读都不报错", async () => {
  const nodeBuffer = (globalThis as any).Buffer;
  delete (globalThis as any).Buffer;
  try {
    const mk = (w: number, h: number, alpha: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 200;
        data[i + 1] = 120;
        data[i + 2] = 60;
        data[i + 3] = alpha;
      }
      return { width: w, height: h, data };
    };
    const doc = buildPsdDocument({
      width: 64,
      height: 48,
      children: [
        { name: "背景", left: 0, top: 0, hidden: false, imageData: mk(64, 48, 255) },
        // 中文名 + 半透明（Alpha 通道必须原样写入）
        { name: "中文图层·光斑", left: 5, top: 6, hidden: false, imageData: mk(20, 10, 96) },
        { name: "隐藏层", left: 40, top: 30, hidden: true, imageData: mk(10, 10, 255) },
      ],
    });
    const arrayBuffer = writePsd(doc as never) as ArrayBuffer;
    assert.ok(arrayBuffer instanceof ArrayBuffer, "无 Buffer 时 writePsd 仍应返回 ArrayBuffer");
    assert.ok(arrayBuffer.byteLength > 200, `psd bytes=${arrayBuffer.byteLength}`);
    const head = new Uint8Array(arrayBuffer, 0, 4);
    assert.equal(String.fromCharCode(head[0], head[1], head[2], head[3]), "8BPS");

    const psd = readPsd(arrayBuffer as any, {
      skipLayerImageData: true,
      skipThumbnail: true,
    } as any);
    assert.deepEqual(
      (psd.children || []).map((child: any) => child.name),
      ["背景", "中文图层·光斑", "隐藏层"]
    );
    assert.deepEqual(
      (psd.children || []).map((child: any) => [child.left, child.top, Boolean(child.hidden)]),
      [
        [0, 0, false],
        [5, 6, false],
        [40, 30, true],
      ]
    );
  } finally {
    if (nodeBuffer) (globalThis as any).Buffer = nodeBuffer;
  }
});

await acheck("jszip 浏览器构建（无 Buffer 环境）generateAsync({type:'blob'}) 正常", async () => {
  // 用 vm 沙箱模拟真实浏览器：jszip 的 dist 构建在「没有 Buffer」的全局里加载，
  // 这样 support.nodebuffer=false，getTypeOf 不会走 nodejsUtils.isBuffer 分支。
  const vm = await import("node:vm");
  const jszipSource = readFileSync(jszipBundlePath, "utf8");
  const sandbox: any = {
    console,
    Blob,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int8Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    Promise,
    setTimeout,
    clearTimeout,
    module: { exports: {} },
    exports: {},
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(jszipSource, sandbox, { filename: "jszip.min.js" });
  const result: any = await vm.runInContext(
    `(async () => {
      const JSZip = module.exports;
      const zip = new JSZip();
      zip.file("00_背景.png", new Uint8Array([137,80,78,71,13,10,26,10]).buffer);
      zip.file("01_中文图层.png", new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13]).buffer);
      const blob = await zip.generateAsync({ type: "blob" });
      const back = await zip.file("00_背景.png").async("uint8array");
      return {
        hasBuffer: typeof Buffer !== "undefined",
        isBlob: blob instanceof Blob,
        blobSize: blob.size,
        firstByte: back[0],
      };
    })()`,
    sandbox
  );
  assert.equal(result.hasBuffer, false, "沙箱内不应有 Buffer（模拟浏览器）");
  assert.equal(result.isBlob, true, "generateAsync({type:'blob'}) 必须返回 Blob");
  assert.ok(result.blobSize > 40, `zip bytes=${result.blobSize}`);
  assert.equal(result.firstByte, 137);
});

console.log("[19] 原始像素档位：模型 958×1094 ⇄ 原图 506×578");

const sizeModeNode: LayerGroupNodeLike = {
  id: "size1",
  type: "layerGroup",
  layers: [],
  sourceWidth: 506,
  sourceHeight: 578,
  exportSizeMode: "model",
};
applyDecomposeResult(
  sizeModeNode,
  {
    baseWidth: 958,
    baseHeight: 1094,
    layers: [
      { id: "layer_0", zIndex: 0, imageUrl: "/uploads/layers/19-base.png", isBase: true },
      {
        id: "layer_1",
        zIndex: 1,
        name: "前景一",
        imageUrl: "/uploads/layers/19-fg1.png",
        boundingBox: { absolute: [53, 0, 936, 726] },
      },
      { id: "layer_2", zIndex: 2, name: "前景二", imageUrl: "/uploads/layers/19-fg2.png" },
    ],
  },
  false
);
const sizeDraws: FakeDraw[] = [];
const sizeBlobs: Array<{ w: number; h: number }> = [];
installFakeDom({ draws: sizeDraws, canvas: { w: 0, h: 0 }, blobs: sizeBlobs });

const readPsdMeta = async (blob: Blob) =>
  readPsd((await blob.arrayBuffer()) as any, {
    skipLayerImageData: true,
    skipThumbnail: true,
  } as any);

check("档位字段：默认 model，尺寸不同才显示切换胶囊", () => {
  assert.equal(layerExportSizeMode(sizeModeNode), "model");
  assert.deepEqual(layerSourceSize(sizeModeNode), { w: 506, h: 578 });
  assert.equal(layerSizeToggleAvailable(sizeModeNode), true);
  assert.deepEqual(layerFrameSize(sizeModeNode), { w: 958, h: 1094 });
  // 尺寸一致时必须隐藏（界面与旧版一致）
  assert.equal(
    layerSizeToggleAvailable({ ...sizeModeNode, sourceWidth: 958, sourceHeight: 1094 }),
    false
  );
  // 旧节点没有 sourceWidth 也不显示
  assert.equal(
    layerSizeToggleAvailable({ ...sizeModeNode, sourceWidth: undefined, sourceHeight: undefined }),
    false
  );
});

check("底栏胶囊：模型 / 原始像素两个按钮，默认选中模型", () => {
  const html = renderLayerGroupBodyHtml({ ...sizeModeNode, layersDrawerOpen: true }, { en: false });
  assert.ok(html.includes('data-lg-size-mode="model"'));
  assert.ok(html.includes('data-lg-size-mode="source"'));
  assert.ok(html.includes("模型 958×1094"));
  assert.ok(html.includes("原始像素 506×578"));
  assert.ok(html.includes('class="lg-size-btn is-on" data-lg-size-mode="model"'));
  // 一致时不出胶囊
  const hiddenHtml = renderLayerGroupBodyHtml(
    { ...sizeModeNode, sourceWidth: 958, sourceHeight: 1094 },
    { en: false }
  );
  assert.equal(hiddenHtml.includes("lg-size-toggle"), false);
  assert.ok(hiddenHtml.includes("· 958×1094"), "无胶囊时仍显示原来的一行尺寸");
});

await acheck("model 模式：合并 / PSD / 对齐 PNG 仍是 958×1094", async () => {
  sizeModeNode.exportSizeMode = "model";
  sizeDraws.length = 0;
  const merged = await composeLayerGroupBlob(sizeModeNode);
  assert.equal(merged.width, 958);
  assert.equal(merged.height, 1094);
  const modelCanvas = drawsOnCanvas(sizeDraws, 958, 1094);
  const modelBase = modelCanvas.filter((draw) => draw.src === "/uploads/layers/19-base.png");
  assert.equal(modelBase.length, 2);
  assert.deepEqual(
    [modelBase[1].dx, modelBase[1].dy, modelBase[1].dw, modelBase[1].dh],
    [0, 0, 958, 1094]
  );

  const psdResult = await exportLayerPsdBlob(sizeModeNode, false);
  const psd = await readPsdMeta(psdResult.blob);
  assert.equal(psd.width, 958);
  assert.equal(psd.height, 1094);
  const children = psd.children || [];
  assert.equal(children.length, 3);
  assert.deepEqual(
    children.map((child: any) => [child.name, child.left, child.top]),
    [
      ["背景", 0, 0],
      ["前景一", 53, 20],
      ["前景二", 274, 0],
    ]
  );

  sizeBlobs.length = 0;
  const zipBlob = await buildAlignedPngZip(sizeModeNode, false);
  assert.ok(zipBlob.size > 0);
  assert.deepEqual(sizeBlobs, [
    { w: 958, h: 1094 },
    { w: 958, h: 1094 },
    { w: 958, h: 1094 },
  ]);
});

await acheck("source 模式：合并 / PSD / 对齐 PNG 严格 506×578，底图铺满无缝隙", async () => {
  sizeModeNode.exportSizeMode = "source";
  sizeDraws.length = 0;
  const merged = await composeLayerGroupBlob(sizeModeNode);
  assert.equal(merged.width, 506);
  assert.equal(merged.height, 578);
  const sourceCanvas = drawsOnCanvas(sizeDraws, 506, 578);
  const sourceBase = sourceCanvas.filter((draw) => draw.src === "/uploads/layers/19-base.png");
  assert.equal(sourceBase.length, 2, "底图 = 外扩垫底 + 精确覆盖");
  assert.deepEqual(
    [sourceBase[1].dx, sourceBase[1].dy, sourceBase[1].dw, sourceBase[1].dh],
    [0, 0, 506, 578],
    "底图必须铺满目标画布，不能出现 1px 透明缝"
  );
  // 前景按归一化 rect 映射到 506×578，等比不拉伸
  const fg1 = sourceCanvas.find((draw) => draw.src === "/uploads/layers/19-fg1.png")!;
  assert.ok(Math.abs(fg1.dx - (53 / 958) * 506) < 1e-6, `dx=${fg1.dx}`);
  assert.ok(Math.abs(fg1.dw - (883 / 958) * 506) < 1e-6, `dw=${fg1.dw}`);
  assert.ok(Math.abs(fg1.dw / fg1.dh - 900 / 700) < 1e-9, "不能变形");

  const psdResult = await exportLayerPsdBlob(sizeModeNode, false);
  const psd = await readPsdMeta(psdResult.blob);
  assert.equal(psd.width, 506);
  assert.equal(psd.height, 578);
  const children = psd.children || [];
  assert.deepEqual(
    children.map((child: any) => [child.name, child.left, child.top]),
    [
      ["背景", 0, 0],
      ["前景一", 28, 10],
      ["前景二", 145, 0],
    ]
  );

  sizeBlobs.length = 0;
  const zipBlob = await buildAlignedPngZip(sizeModeNode, false);
  assert.ok(zipBlob.size > 0);
  assert.deepEqual(sizeBlobs, [
    { w: 506, h: 578 },
    { w: 506, h: 578 },
    { w: 506, h: 578 },
  ]);
});

console.log("[20] 真实 745×753 / 底图 1019×1029：PSD 顶部 1px 透明缝回归");

const seamNode: LayerGroupNodeLike = {
  id: "seam",
  type: "layerGroup",
  layers: [],
  sourceWidth: 745,
  sourceHeight: 753,
  exportSizeMode: "source",
};
applyDecomposeResult(
  seamNode,
  {
    baseWidth: 1019,
    baseHeight: 1029,
    layers: [
      {
        id: "layer_0",
        zIndex: 0,
        imageUrl: "/uploads/layers/20-base.png",
        isBase: true,
        width: 1019,
        height: 1029,
        background: "opaque",
      },
      {
        id: "layer_1",
        zIndex: 1,
        name: "前景",
        imageUrl: "/uploads/layers/20-fg.png",
        width: 1076,
        height: 975,
        boundingBox: { absolute: [176, 83, 907, 745] },
      },
    ],
  },
  false
);
const seamDraws: FakeDraw[] = [];
const seamBlobs: Array<{ w: number; h: number }> = [];
installFakeDom({ draws: seamDraws, canvas: { w: 0, h: 0 }, blobs: seamBlobs });

const baseDraws = (draws: FakeDraw[]) =>
  draws.filter(
    (draw) =>
      !draw.probe &&
      draw.src === "/uploads/layers/20-base.png" &&
      draw.cw === 745 &&
      draw.ch === 753
  );

await acheck("底图必须 full-bleed：外扩垫底 (-2,-2,W+4,H+4) + 精确覆盖 (0,0,W,H)，绝不能 contain 留白", async () => {
  seamDraws.length = 0;
  const merged = await composeLayerGroupBlob(seamNode);
  assert.equal(merged.width, 745);
  assert.equal(merged.height, 753);
  const draws = baseDraws(seamDraws);
  assert.equal(draws.length, 2, `底图应绘制 2 次（垫底+覆盖），实际 ${draws.length}`);
  assert.deepEqual([draws[0].dx, draws[0].dy, draws[0].dw, draws[0].dh], [-2, -2, 749, 757]);
  assert.deepEqual([draws[1].dx, draws[1].dy, draws[1].dw, draws[1].dh], [0, 0, 745, 753]);
  // 旧的 bug 形态：contain 后 dh=752.311、dy=0.3445 —— 必须不再出现
  assert.equal(draws.some((draw) => draw.dh < 753 && draw.dh > 750), false, "不允许出现半像素留白");
});

await acheck("PSD：底图层同样 full-bleed（不再被 contain 缩成 752.31 高）", async () => {
  seamDraws.length = 0;
  const result = await exportLayerPsdBlob(seamNode, false);
  const psd = await readPsdMeta(result.blob);
  assert.equal(psd.width, 745);
  assert.equal(psd.height, 753);
  const children = psd.children || [];
  assert.equal(children.length, 2);
  assert.deepEqual(
    children.map((child: any) => [child.name, child.left, child.top]),
    [
      ["背景", 0, 0],
      // 前景 bbox 是模型像素空间 [176,83,907,745] → 745×753 下 (129, 61)
      ["前景", Math.round((176 / 1019) * 745), Math.round((83 / 1029) * 753)],
    ]
  );
  const draws = baseDraws(seamDraws);
  assert.equal(draws.length, 2);
  assert.deepEqual([draws[1].dx, draws[1].dy, draws[1].dw, draws[1].dh], [0, 0, 745, 753]);
});

await acheck("对齐画布 PNG：底图 full-bleed，画布 745×753", async () => {
  seamDraws.length = 0;
  seamBlobs.length = 0;
  const blob = await buildAlignedPngZip(seamNode, false);
  assert.ok(blob.size > 0);
  assert.deepEqual(seamBlobs, [
    { w: 745, h: 753 },
    { w: 745, h: 753 },
  ]);
  const draws = baseDraws(seamDraws);
  assert.equal(draws.length, 2);
  assert.deepEqual([draws[1].dx, draws[1].dy, draws[1].dw, draws[1].dh], [0, 0, 745, 753]);
});

check("opaque 底图：PSD 写出前 alpha 补 255", () => {
  const imageData = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([10, 20, 30, 0, 10, 20, 30, 128, 10, 20, 30, 255, 10, 20, 30, 7]),
  };
  clampOpaqueAlpha(imageData);
  assert.deepEqual(
    Array.from(imageData.data).filter((_, index) => index % 4 === 3),
    [255, 255, 255, 255]
  );
  // RGB 不受影响
  assert.equal(imageData.data[0], 10);
});

check("模型自带透明外框：<=4px 才裁，超过/全透明不裁", () => {
  const w = 10;
  const h = 8;
  const makeAlpha = (transparent: (x: number, y: number) => boolean) => (x: number, y: number) =>
    transparent(x, y) ? 0 : 255;

  const none = transparentBorderCrop(w, h, makeAlpha(() => false));
  assert.equal(none, null);

  const oneTop = transparentBorderCrop(w, h, makeAlpha((_x, y) => y === 0));
  assert.deepEqual(oneTop, { sx: 0, sy: 1, sw: 10, sh: 7 });

  const border2 = transparentBorderCrop(
    w,
    h,
    makeAlpha((x, y) => x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2)
  );
  assert.deepEqual(border2, { sx: 2, sy: 2, sw: 6, sh: 4 });

  const tooWide = transparentBorderCrop(w, h, makeAlpha((_x, y) => y < 5));
  assert.equal(tooWide, null);

  const allTransparent = transparentBorderCrop(w, h, () => 0);
  assert.equal(allTransparent, null);
});

console.log("[21] PS 原位往返：psAnchor / PSD 导入 / 原位导出");

const mkImageData = (w: number, h: number, alpha = 255) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 120;
    data[i + 1] = 90;
    data[i + 2] = 60;
    data[i + 3] = alpha;
  }
  return { width: w, height: h, data };
};

const makePsdChild = (
  name: string,
  left: number,
  top: number,
  w: number,
  h: number,
  opts: { alpha?: number; hidden?: boolean; noPixels?: boolean } = {}
) => ({
  name,
  left,
  top,
  right: left + w,
  bottom: top + h,
  hidden: Boolean(opts.hidden),
  ...(opts.noPixels ? {} : { imageData: mkImageData(w, h, opts.alpha ?? 255) }),
});

check("PSD 解析：局部最底层不会被误标 isBase；满幅不透明底层才算 base", () => {
  const partial = {
    width: 1920,
    height: 1080,
    children: [
      makePsdChild("局部底", 420, 210, 506, 578),
      makePsdChild("顶部字", 300, 100, 300, 200, { hidden: true }),
    ],
  };
  const plan = psdImportPlan(partial)!;
  assert.equal(plan.layers.length, 2);
  assert.equal(plan.single, false);
  assert.equal(plan.hasFullBase, false, "底图不铺满母画布时不能标 isBase");
  assert.deepEqual(
    plan.layers.map((layer) => [layer.name, layer.left, layer.top, layer.width, layer.height]),
    [
      ["局部底", 420, 210, 506, 578],
      ["顶部字", 300, 100, 300, 200],
    ]
  );
  assert.equal(plan.layers[1].hidden, true);

  const full = {
    width: 1920,
    height: 1080,
    children: [
      makePsdChild("背景", 0, 0, 1920, 1080),
      makePsdChild("前景", 420, 210, 506, 578),
    ],
  };
  assert.equal(psdImportPlan(full)!.hasFullBase, true);

  // 满幅但全透明 → 不能当不透明底图
  const transparentFull = {
    width: 1920,
    height: 1080,
    children: [
      makePsdChild("空底", 0, 0, 1920, 1080, { alpha: 0 }),
      makePsdChild("前景", 420, 210, 506, 578),
    ],
  };
  assert.equal(psdImportPlan(transparentFull)!.hasFullBase, false);
});

check("PSD 解析：单层 → 图片；空组/无像素/零尺寸被跳过", () => {
  const single = psdImportPlan({
    width: 1000,
    height: 800,
    children: [makePsdChild("唯一层", 120, 60, 300, 240)],
  })!;
  // 统一路由：单层 PSD 也生成 LayerGroupNode（single 恒为 false），保留 psAnchor/工具栏/改图能力
  assert.equal(single.single, false);
  assert.equal(single.layers.length, 1);
  assert.equal(single.hasFullBase, false, "局部单层不能标 isBase，容器保持透明不拉伸");

  const messy = psdImportPlan({
    width: 800,
    height: 600,
    children: [
      { name: "空组", children: [] },
      { name: "无像素", left: 10, top: 10, right: 60, bottom: 60 },
      // 有像素缓冲但宽高为 0（ag-psd 的异常层）：应归到 zero-size
      { name: "零宽", left: 5, top: 5, right: 5, bottom: 5, imageData: { width: 0, height: 0, data: new Uint8ClampedArray(4) } },
      {
        name: "组内层",
        children: [makePsdChild("嵌套层", 40, 50, 120, 90)],
      },
    ],
  })!;
  assert.deepEqual(
    messy.layers.map((layer) => layer.name),
    ["嵌套层"]
  );
  // 被跳过的层必须带原因，供 [PSD] plan 诊断日志输出
  assert.deepEqual(
    messy.skipped.map((item) => [item.name, item.reason]),
    [
      ["空组", "empty-group"],
      ["无像素", "no-pixels"],
      ["零宽", "zero-size"],
    ]
  );
  assert.equal(psdImportPlan({ width: 0, height: 0, children: [] }), null);
});

check("真实 readPsd 产物：只有 left/top/right/bottom + imageData 也能还原几何", () => {
  // ag-psd 的 Layer 常常没有 width/height 属性，宽高只能从 imageData / 边界推算
  const layer = {
    name: "canvas-output-1",
    left: 120,
    top: 60,
    right: 620,
    bottom: 460,
    imageData: { width: 500, height: 400, data: new Uint8ClampedArray(500 * 400 * 4) },
  };
  const plan = psdImportPlan({ width: 1024, height: 1024, children: [layer] })!;
  assert.equal(plan.layers.length, 1);
  assert.deepEqual(
    [plan.layers[0].left, plan.layers[0].top, plan.layers[0].width, plan.layers[0].height],
    [120, 60, 500, 400]
  );

  // 没有 imageData.width/height 时，用 right-left / bottom-top 兜底
  const noSize = {
    name: "canvas-output-2",
    left: 0,
    top: 0,
    right: 1024,
    bottom: 1024,
    imageData: { data: new Uint8ClampedArray(1024 * 1024 * 4) },
  };
  const plan2 = psdImportPlan({ width: 1024, height: 1024, children: [noSize] })!;
  assert.deepEqual([plan2.layers[0].width, plan2.layers[0].height], [1024, 1024]);
});

check("透明 PNG 裁边：1920×1080 中 (420,210,506,578) 的主体", () => {
  const W = 1920;
  const H = 1080;
  const inRect = (x: number, y: number) =>
    x >= 420 && x < 420 + 506 && y >= 210 && y < 210 + 578;
  const plan = computePngCropPlan(W, H, (x, y) => (inRect(x, y) ? 255 : 0));
  assert.deepEqual(plan, { left: 420, top: 210, width: 506, height: 578 });

  // 边距太小 → 不裁
  const tight = computePngCropPlan(W, H, (x, y) =>
    x >= 8 && y >= 8 && x < W - 8 && y < H - 8 ? 255 : 0
  );
  assert.equal(tight, null);
  // 全透明 → 不裁
  assert.equal(computePngCropPlan(W, H, () => 0), null);
});

check("psAnchor：归一化与「图层 rect → 母画布位置」换算", () => {
  const anchor = normalizePsAnchor({
    masterWidth: 1920,
    masterHeight: 1080,
    left: 420,
    top: 210,
    width: 506,
    height: 578,
    layerName: "裁剪主体",
  })!;
  assert.deepEqual(
    [anchor.masterWidth, anchor.masterHeight, anchor.left, anchor.top, anchor.width, anchor.height],
    [1920, 1080, 420, 210, 506, 578]
  );
  assert.equal(normalizePsAnchor({ masterWidth: 0, masterHeight: 0, width: 10, height: 10 }), null);
  assert.equal(normalizePsAnchor(null), null);

  const child = psAnchorForLayerRect(anchor, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, "子层")!;
  assert.deepEqual(
    [child.masterWidth, child.masterHeight, child.left, child.top, child.width, child.height],
    [1920, 1080, 420 + Math.round(506 * 0.25), 210 + Math.round(578 * 0.5), Math.round(506 * 0.5), Math.round(578 * 0.25)]
  );
  assert.equal(child.layerName, "子层");

  // PSD 导入的整幅容器：rect 即母画布坐标
  const fullAnchor = {
    masterWidth: 1920,
    masterHeight: 1080,
    left: 0,
    top: 0,
    width: 1920,
    height: 1080,
  };
  const imported = psAnchorForLayerRect(fullAnchor, { x: 420 / 1920, y: 210 / 1080, w: 506 / 1920, h: 578 / 1080 })!;
  assert.deepEqual([imported.left, imported.top, imported.width, imported.height], [420, 210, 506, 578]);
});

const psDraws: FakeDraw[] = [];
installFakeDom({ draws: psDraws, canvas: { w: 0, h: 0 } });
const psCanvasDraws = (w: number, h: number) => drawsOnCanvas(psDraws, w, h);

await acheck("单图 psAnchor：原位 PNG 画布 1920×1080，元素精确落在 (420,210,506,578)", async () => {
  const anchor = {
    masterWidth: 1920,
    masterHeight: 1080,
    left: 420,
    top: 210,
    width: 506,
    height: 578,
    layerName: "裁剪主体",
  };
  psDraws.length = 0;
  const png = await exportPsAnchorPngBlob("/uploads/layers/ps-crop.png", anchor);
  assert.ok(png.size > 0);
  const draws = psCanvasDraws(1920, 1080);
  assert.equal(draws.length, 1);
  assert.deepEqual([draws[0].dx, draws[0].dy, draws[0].dw, draws[0].dh], [420, 210, 506, 578]);

  psDraws.length = 0;
  const psdBlob = await exportPsAnchorPsdBlob("/uploads/layers/ps-crop.png", anchor, "裁剪主体");
  const psd = await readPsdMeta(psdBlob);
  assert.equal(psd.width, 1920);
  assert.equal(psd.height, 1080);
  const children = psd.children || [];
  assert.equal(children.length, 1);
  assert.deepEqual(
    [children[0].name, children[0].left, children[0].top],
    ["裁剪主体", 420, 210]
  );
});

await acheck("AI 放大到 1024×1168 后继承锚点：原位 PNG/PSD 仍落回 (420,210,506,578)", async () => {
  const anchor = {
    masterWidth: 1920,
    masterHeight: 1080,
    left: 420,
    top: 210,
    width: 506,
    height: 578,
  };
  psDraws.length = 0;
  await exportPsAnchorPngBlob("/uploads/layers/ps-upscaled.png", anchor);
  const draw = psCanvasDraws(1920, 1080)[0];
  // 1024×1168 等比 contain 进 506×578：宽度贴合，纵向居中（内容不拉伸）
  const scale = 506 / 1024;
  const drawH = 1168 * scale;
  assert.equal(draw.dx, 420);
  assert.ok(Math.abs(draw.dw - 506) < 1e-6, `dw=${draw.dw}`);
  assert.ok(Math.abs(draw.dh - drawH) < 1e-6, `dh=${draw.dh}`);
  assert.ok(Math.abs(draw.dy - (210 + (578 - drawH) / 2)) < 1e-6, `dy=${draw.dy}`);
  assert.ok(Math.abs(draw.dw / draw.dh - 1024 / 1168) < 1e-9, "不能变形");

  const psdBlob = await exportPsAnchorPsdBlob("/uploads/layers/ps-upscaled.png", anchor);
  const psd = await readPsdMeta(psdBlob);
  assert.equal(psd.width, 1920);
  assert.equal(psd.height, 1080);
  assert.deepEqual(
    [(psd.children || [])[0].left, (psd.children || [])[0].top],
    [420, 210]
  );
});

const inPlaceGroup: LayerGroupNodeLike = {
  id: "ps-group",
  type: "layerGroup",
  baseWidth: 1920,
  baseHeight: 1080,
  exportSizeMode: "model",
  psAnchor: { masterWidth: 1920, masterHeight: 1080, left: 0, top: 0, width: 1920, height: 1080 },
  layers: [
    {
      id: "layer_0",
      zIndex: 0,
      name: "局部底",
      imageUrl: "/uploads/layers/ps-import-bottom.png",
      isBase: false,
      visible: true,
      rect: { x: 420 / 1920, y: 210 / 1080, w: 506 / 1920, h: 578 / 1080 },
      rectAuto: false,
      imgW: 506,
      imgH: 578,
    },
    {
      id: "layer_1",
      zIndex: 1,
      name: "顶部字",
      imageUrl: "/uploads/layers/ps-import-top.png",
      isBase: false,
      visible: false,
      rect: { x: 300 / 1920, y: 100 / 1080, w: 300 / 1920, h: 200 / 1080 },
      rectAuto: false,
      imgW: 300,
      imgH: 200,
    },
  ],
};

check("无 isBase 容器：底图判定为 null，不会被 full-bleed 拉伸", () => {
  assert.equal(baseLayerOf(inPlaceGroup), null);
  const html = renderLayerGroupBodyHtml({ ...inPlaceGroup, layersDrawerOpen: true }, { en: false });
  // 不再显示「底图缺失」，两层都按 rect 渲染
  assert.equal(html.includes("底图缺失"), false);
  assert.ok(html.includes('data-lg-layer="layer_0"'));
  assert.ok(html.includes("left:21.875%;top:19.444%"), "局部底按 rect 定位而不是铺满");
});

await acheck("无 isBase 容器合并：不拉伸，按 rect 精确放在 (420,210,506,578)", async () => {
  psDraws.length = 0;
  const merged = await composeLayerGroupBlob(inPlaceGroup);
  assert.equal(merged.width, 1920);
  assert.equal(merged.height, 1080);
  const draws = psCanvasDraws(1920, 1080);
  assert.equal(draws.length, 1, "隐藏层不参与");
  assert.deepEqual([draws[0].dx, draws[0].dy, draws[0].dw, draws[0].dh], [420, 210, 506, 578]);
  assert.equal(
    draws.some((draw) => draw.dw === 1920 && draw.dh === 1080),
    false,
    "局部层绝不能被拉伸成整幅"
  );
});

await acheck("原位导出（容器）：PNG 跳过隐藏层、PSD 保留 hidden 与层位", async () => {
  psDraws.length = 0;
  const png = await exportGroupInPlacePngBlob(inPlaceGroup);
  assert.ok(png.size > 0);
  const draws = psCanvasDraws(1920, 1080);
  assert.equal(draws.length, 1);
  assert.deepEqual([draws[0].dx, draws[0].dy, draws[0].dw, draws[0].dh], [420, 210, 506, 578]);

  const psdBlob = await exportGroupInPlacePsdBlob(inPlaceGroup, false);
  const psd = await readPsdMeta(psdBlob);
  assert.equal(psd.width, 1920);
  assert.equal(psd.height, 1080);
  const children = psd.children || [];
  assert.deepEqual(
    children.map((child: any) => [child.name, child.left, child.top, Boolean(child.hidden)]),
    [
      ["局部底", 420, 210, false],
      ["顶部字", 300, 100, true],
    ]
  );
});

await acheck("AI 拆层继承锚点后隐藏背景：回原 PS 导出仍精确落 (420,210)", async () => {
  const inherited: LayerGroupNodeLike = {
    id: "ps-inherited",
    type: "layerGroup",
    baseWidth: 1019,
    baseHeight: 1029,
    exportSizeMode: "model",
    psAnchor: { masterWidth: 1920, masterHeight: 1080, left: 420, top: 210, width: 506, height: 578 },
    layers: [
      {
        id: "layer_0",
        zIndex: 0,
        name: "AI 补全背景",
        imageUrl: "/uploads/layers/ps-ai-base.png",
        isBase: true,
        visible: false,
        rect: { x: 0, y: 0, w: 1, h: 1 },
        rectAuto: false,
        imgW: 1019,
        imgH: 1029,
      },
      {
        id: "layer_1",
        zIndex: 1,
        name: "主体",
        imageUrl: "/uploads/layers/ps-ai-fg.png",
        isBase: false,
        visible: true,
        rect: { x: 0, y: 0, w: 1, h: 1 },
        rectAuto: false,
        imgW: 1076,
        imgH: 975,
      },
    ],
  };
  psDraws.length = 0;
  const png = await exportGroupInPlacePngBlob(inherited);
  assert.ok(png.size > 0);
  const draws = psCanvasDraws(1920, 1080);
  assert.equal(draws.length, 1, "只导出可见层");
  assert.equal(draws[0].dx, 420);
  assert.ok(draws[0].dw <= 506 + 0.001 && draws[0].dh <= 578 + 0.001);
  assert.ok(Math.abs(draws[0].dy - (210 + (578 - draws[0].dh) / 2)) < 1e-6, `dy=${draws[0].dy}`);
  assert.ok(Math.abs(draws[0].dw / draws[0].dh - 1076 / 975) < 1e-9, "不能变形");

  const psdBlob = await exportGroupInPlacePsdBlob(inherited, false);
  const psd = await readPsdMeta(psdBlob);
  assert.equal(psd.width, 1920);
  assert.equal(psd.height, 1080);
  const children = psd.children || [];
  assert.deepEqual(
    children.map((child: any) => [child.left, child.top, Boolean(child.hidden)]),
    [
      [420, 210, true],
      [420, 210, false],
    ]
  );
});

console.log("[22] PSD 头部识别：格式不支持时给出可操作提示");

const psdHeaderBuffer = (opts: {
  signature?: string;
  version?: number;
  channels?: number;
  width?: number;
  height?: number;
  depth?: number;
  colorMode?: number;
} = {}) => {
  const buf = new ArrayBuffer(26);
  const view = new DataView(buf);
  const signature = opts.signature ?? "8BPS";
  for (let i = 0; i < 4; i += 1) view.setUint8(i, signature.charCodeAt(i));
  view.setUint16(4, opts.version ?? 1, false);
  view.setUint16(12, opts.channels ?? 4, false);
  view.setUint32(14, opts.height ?? 1080, false);
  view.setUint32(18, opts.width ?? 1920, false);
  view.setUint16(22, opts.depth ?? 8, false);
  view.setUint16(24, opts.colorMode ?? 3, false);
  return new Uint8Array(buf);
};

check("RGB 8 位 PSD：放行并读出母画布尺寸", () => {
  const header = inspectPsdHeader(psdHeaderBuffer());
  assert.equal(header.ok, true);
  assert.equal(header.signature, "8BPS");
  assert.equal(header.version, 1);
  assert.equal(header.width, 1920);
  assert.equal(header.height, 1080);
  assert.equal(header.depth, 8);
  assert.equal(header.colorModeName, "RGB");
  assert.equal(header.reason, undefined);
});

check("CMYK / 16 位 / PSB / 非 PSD：逐项识别并给原因", () => {
  const cmyk = inspectPsdHeader(psdHeaderBuffer({ colorMode: 4 }));
  assert.equal(cmyk.ok, false);
  assert.equal(cmyk.reason, "colorMode");
  assert.equal(cmyk.colorModeName, "CMYK");

  const deep = inspectPsdHeader(psdHeaderBuffer({ depth: 16 }));
  assert.equal(deep.ok, false);
  assert.equal(deep.reason, "depth");
  assert.equal(deep.depth, 16);

  const psb = inspectPsdHeader(psdHeaderBuffer({ version: 2 }));
  assert.equal(psb.ok, false);
  assert.equal(psb.reason, "psb");

  const broken = inspectPsdHeader(psdHeaderBuffer({ signature: "XXXX" }));
  assert.equal(broken.ok, false);
  assert.equal(broken.reason, "signature");

  const short = inspectPsdHeader(new Uint8Array(4));
  assert.equal(short.ok, false);
  assert.equal(short.reason, "signature");
});

await acheck("imageDataToPngBlob 不依赖 ImageData 构造器（{width,height,data} 也能编码）", async () => {
  const plain = {
    width: 4,
    height: 3,
    data: new Uint8ClampedArray(4 * 3 * 4).fill(200),
  };
  const blob = await imageDataToPngBlob(plain);
  assert.ok(blob.size > 0, `blob size=${blob.size}`);
  assert.equal(blob.type, "image/png");
});

console.log("[23] 单层几何变换：翻转/旋转下预览、合并与 PSD 落位");

const xfNode: LayerGroupNodeLike = {
  id: "xf",
  type: "layerGroup",
  baseWidth: 1000,
  baseHeight: 1000,
  exportSizeMode: "model",
  layers: [
    {
      id: "l0",
      zIndex: 0,
      isBase: true,
      imageUrl: "/uploads/layers/xf-base.png",
      imgW: 1000,
      imgH: 1000,
      rect: { x: 0, y: 0, w: 1, h: 1 },
      rectAuto: false,
    },
    {
      id: "l1",
      zIndex: 1,
      name: "前景",
      imageUrl: "/uploads/layers/xf-fg.png",
      imgW: 400,
      imgH: 200,
      rect: { x: 0.2, y: 0.2, w: 0.4, h: 0.2 },
      rectAuto: false,
      flipX: true,
    },
  ],
  selectedLayerId: "l1",
};
const xfLayer = () => (xfNode.layers || []).find((layer) => layer.id === "l1")!;
const xfDraws: FakeDraw[] = [];
installFakeDom({ draws: xfDraws, canvas: { w: 0, h: 0 } });

check("变换字段：角度归一化 + 预览 CSS transform", () => {
  assert.equal(layerRotationDegrees({ rotation: -90 }), 270);
  assert.equal(layerRotationDegrees({ rotation: 450 }), 90);
  assert.equal(layerRotationDegrees({ rotation: 0 }), 0);
  assert.equal(layerRotationDegrees(undefined), 0);
  assert.equal(layerHasTransform(xfLayer()), true);
  assert.equal(layerTransformCss({ flipX: true }), "scale(-1, 1)");
  assert.equal(layerTransformCss({ rotation: 90 }), "rotate(90deg)");
  assert.equal(
    layerTransformCss({ rotation: 270, flipX: true, flipY: true }),
    "rotate(270deg) scale(-1, -1)"
  );
  assert.equal(layerTransformCss({}), "");
});

await acheck("合并：翻转层以自身中心绘制（尺寸不变、坐标按中心换算）", async () => {
  xfDraws.length = 0;
  const merged = await composeLayerGroupBlob(xfNode);
  assert.equal(merged.width, 1000);
  assert.equal(merged.height, 1000);
  const fg = drawsOnCanvas(xfDraws, 1000, 1000).find(
    (draw) => draw.src === "/uploads/layers/xf-fg.png"
  )!;
  // 400×200 的框在 (200,200)；翻转后仍是 400×200，按中心绘制 → 本地坐标 -200,-100
  assert.deepEqual([fg.dx, fg.dy, fg.dw, fg.dh], [-200, -100, 400, 200]);
});

await acheck("PSD：90° 旋转扩成 200×400 外接框，中心点保持不变", async () => {
  xfLayer().rotation = 90;
  xfDraws.length = 0;
  const psdBlob = (await exportLayerPsdBlob(xfNode, false)).blob;
  const psd = await readPsdMeta(psdBlob);
  assert.equal(psd.width, 1000);
  assert.equal(psd.height, 1000);
  const child = (psd.children || [])[1] as any;
  const width = Number(child.right) - Number(child.left);
  const height = Number(child.bottom) - Number(child.top);
  assert.deepEqual([width, height], [200, 400], "旋转后外接框宽高互换");
  // 原框中心 (400,300)：left=300 top=100
  assert.deepEqual([child.left, child.top], [300, 100]);
  assert.ok(Math.abs(child.left + width / 2 - 400) <= 0.5, "中心 X 不漂移");
  assert.ok(Math.abs(child.top + height / 2 - 300) <= 0.5, "中心 Y 不漂移");
});

await acheck("PSD：45° 旋转外接框扩大且不裁角（425×425）", async () => {
  xfLayer().rotation = 45;
  const psdBlob = (await exportLayerPsdBlob(xfNode, false)).blob;
  const psd = await readPsdMeta(psdBlob);
  const child = (psd.children || [])[1] as any;
  const width = Number(child.right) - Number(child.left);
  const height = Number(child.bottom) - Number(child.top);
  assert.deepEqual([width, height], [425, 425]);
  // (400×cos45 + 200×sin45) = 424.264 → ceil 425；中心仍 (400,300)
  assert.deepEqual([child.left, child.top], [188, 88]);
  assert.ok(Math.abs(child.left + width / 2 - 400) <= 0.5);
  assert.ok(Math.abs(child.top + height / 2 - 300) <= 0.5);
});

check("layerPsdPlacement：无旋转时尺寸/坐标保持原值", () => {
  const placement = layerPsdPlacement(
    { dx: 200, dy: 200, dw: 400, dh: 200 },
    { rotation: 0 }
  );
  assert.deepEqual(
    [placement.canvasW, placement.canvasH, placement.left, placement.top, placement.drawW, placement.drawH],
    [400, 200, 200, 200, 400, 200]
  );
});

check("选中层工具栏：按钮齐全、翻转态高亮、焦点视图可切换", () => {
  const html = renderLayerGroupBodyHtml({ ...xfNode, layersDrawerOpen: true }, { en: false });
  assert.ok(html.includes('data-lg-toolbar="l1"'));
  for (const tool of ["rotate", "flipx", "flipy", "download", "focus", "hide", "delete"]) {
    assert.ok(html.includes(`data-lg-tool="${tool}"`), tool);
  }
  // flipX 已开启 → 按钮高亮 + aria-pressed
  assert.ok(html.includes('data-lg-tool="flipx" title="水平翻转" aria-pressed="true"'));
  // 旋转角度直接显示在按钮角标
  xfLayer().rotation = 90;
  xfLayer().flipX = false;
  const rotatedHtml = renderLayerGroupBodyHtml({ ...xfNode, layersDrawerOpen: true }, { en: false });
  assert.ok(rotatedHtml.includes('<b class="lg-tb-deg">90°</b>'));
  // 全屏编辑：设置 focusLayerId 后出现遮罩层
  assert.equal(html.includes('data-lg-focus="'), false);
  xfNode.focusLayerId = "l1";
  const focusHtml = renderLayerGroupBodyHtml({ ...xfNode, layersDrawerOpen: true }, { en: false });
  assert.ok(focusHtml.includes('data-lg-focus="l1"'));
  xfNode.focusLayerId = "";
  xfLayer().rotation = 0;
  xfLayer().flipX = true;
});

await acheck("对齐 PNG：翻转层同样按中心烘焙", async () => {
  xfLayer().rotation = 0;
  xfLayer().flipY = true;
  xfDraws.length = 0;
  const blob = await buildAlignedPngZip(xfNode, false);
  assert.ok(blob.size > 0);
  const fg = drawsOnCanvas(xfDraws, 1000, 1000).find(
    (draw) => draw.src === "/uploads/layers/xf-fg.png"
  )!;
  assert.deepEqual([fg.dx, fg.dy, fg.dw, fg.dh], [-200, -100, 400, 200]);
  xfLayer().flipY = false;
});

import {
  buildLayerEditBody,
  buildSeedreamGeneratorBody,
  LayerEditPayloadError,
} from "../src/services/runningHubLayerEdit.js";



console.log("[24] 单层 AI 改图：上游载荷 / 几何重置 / 历史回退");

check("image-to-image 载荷：imageUrls 字段名 + 关键固定值", () => {
  const body = buildLayerEditBody({
    prompt: "把主体改成蓝色霓虹质感",
    imageUrls: ["/uploads/layers/clean.png"],
    resolution: "1.5K",
    background: "transparent",
  });
  // 字段名必须是 imageUrls（文档示例笔误里的 images 不能出现）
  assert.ok(Array.isArray(body.imageUrls));
  assert.equal("images" in body, false);
  assert.deepEqual(body.imageUrls, ["/uploads/layers/clean.png"]);
  assert.equal(body.resolution, "1.5K");
  assert.equal(body.outputFormat, "png");
  assert.equal(body.background, "transparent");
  assert.equal(body.watermark, "false");
  assert.equal(body.optimizePromptMode, "standard");
  // 传 resolution 时绝不能同时带 width / height
  assert.equal("width" in body, false);
  assert.equal("height" in body, false);
  // 未配置时不传 safetyIdentifier（不能是 null）
  assert.equal("safetyIdentifier" in body, false);
});

check("底图 opaque；safetyIdentifier 有值才带；resolution 非法回落 1.5K", () => {
  const baseBody = buildLayerEditBody({
    prompt: "把背景改成暖色黄昏",
    imageUrls: ["/uploads/layers/base.png"],
    resolution: "9K",
    background: "opaque",
    safetyIdentifier: "user-123",
  });
  assert.equal(baseBody.background, "opaque");
  assert.equal(baseBody.resolution, "1.5K");
  assert.equal(baseBody.safetyIdentifier, "user-123");

  const blank = buildLayerEditBody({
    prompt: "把背景改成暖色黄昏",
    imageUrls: ["/uploads/layers/base.png"],
    background: "opaque",
    safetyIdentifier: "   ",
  });
  assert.equal("safetyIdentifier" in blank, false);
});

check("载荷校验：prompt < 5 被拦截、> 5000 被拦截、图片 0/11 张被拦截", () => {
  const short = (() => {
    try {
      buildLayerEditBody({ prompt: "红", imageUrls: ["/a.png"], background: "opaque" });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.ok(short instanceof LayerEditPayloadError);
  assert.equal(short.code, "prompt");

  const long = (() => {
    try {
      buildLayerEditBody({
        prompt: "长".repeat(5001),
        imageUrls: ["/a.png"],
        background: "opaque",
      });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.ok(long instanceof LayerEditPayloadError);
  assert.equal(long.code, "prompt");

  // 2–4 字短指令自动补全，而不是直接拒绝
  const padded = buildLayerEditBody({
    prompt: "变红",
    imageUrls: ["/a.png"],
    background: "transparent",
  });
  assert.ok(String(padded.prompt).length >= 5, `padded=${padded.prompt}`);
  assert.ok(String(padded.prompt).includes("变红"));
  assert.ok(String(padded.prompt).includes("保持主体结构与透明底不变"));

  const noImage = (() => {
    try {
      buildLayerEditBody({ prompt: "把主体改成蓝色", imageUrls: [], background: "opaque" });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.equal(noImage?.code, "imageUrls");

  const tooMany = (() => {
    try {
      buildLayerEditBody({
        prompt: "把主体改成蓝色",
        imageUrls: Array.from({ length: 11 }, (_, i) => `/a${i}.png`),
        background: "opaque",
      });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.equal(tooMany?.code, "imageUrls");
});

check("标注 prompt：无标注不追加；有标注时极短词也补足上下文并带约束说明", () => {
  assert.equal(buildLayerEditPrompt("把主体改成蓝色", [], false), "把主体改成蓝色");
  const annotated = buildLayerEditPrompt("变红", [{ type: "mark", index: 1, x: 0.5, y: 0.5 }], false);
  assert.ok(annotated.length > 5, "带标注时短词也要补足长度");
  assert.ok(annotated.includes("变红"));
  assert.ok(annotated.includes(annotationsConstraintText(false)));
  assert.ok(annotated.includes("不得保留任何序号圆点"));
  // 无标注的 2–4 字短词同样自动补上下文
  const plainShort = buildLayerEditPrompt("改成红色", [], false);
  assert.ok(plainShort.includes("保持主体结构与透明底不变"));
  assert.ok(plainShort.length >= 5);
});

check("改图结果：变换清零 + 旋转外接框更新 rect 且中心守恒", () => {
  const layer: CanvasLayer = {
    id: "e1",
    zIndex: 1,
    imageUrl: "/uploads/layers/old.png",
    imgW: 400,
    imgH: 200,
    rect: { x: 0.2, y: 0.2, w: 0.4, h: 0.2 },
    rotation: 90,
    flipX: true,
    flipY: true,
    isBase: false,
  };
  const snapshot = snapshotLayerForHistory(layer);
  const result = applyLayerEditResult(
    layer,
    { imageUrl: "/uploads/layers/new.png", imgW: 1024, imgH: 1024 },
    { w: 1000, h: 1000 }
  );
  assert.equal(result.rectChanged, true);
  assert.equal(layer.imageUrl, "/uploads/layers/new.png");
  assert.equal(layer.imgW, 1024);
  assert.equal(layer.imgH, 1024);
  // 变换必须清零，避免 AI 结果被二次旋转/压扁
  assert.equal(layer.flipX, undefined);
  assert.equal(layer.flipY, undefined);
  assert.equal(layer.rotation, undefined);
  // 原视觉中心 (400,300)；400×200 旋转 90° → 外接框 200×400
  const rect = layer.rect!;
  assert.ok(Math.abs(rect.x - 0.3) < 1e-9, `x=${rect.x}`);
  assert.ok(Math.abs(rect.y - 0.1) < 1e-9, `y=${rect.y}`);
  assert.ok(Math.abs(rect.w - 0.2) < 1e-9, `w=${rect.w}`);
  assert.ok(Math.abs(rect.h - 0.4) < 1e-9, `h=${rect.h}`);
  assert.ok(Math.abs(rect.x * 1000 + (rect.w * 1000) / 2 - 400) < 1e-6);
  assert.ok(Math.abs(rect.y * 1000 + (rect.h * 1000) / 2 - 300) < 1e-6);

  // 历史快照完整回退（图像 + 几何 + 变换）
  assert.ok(restoreLayerSnapshot(layer, snapshot));
  assert.equal(layer.imageUrl, "/uploads/layers/old.png");
  assert.equal(layer.imgW, 400);
  assert.deepEqual(layer.rect, { x: 0.2, y: 0.2, w: 0.4, h: 0.2 });
  assert.equal(layer.flipX, true);
  assert.equal(layer.flipY, true);
  assert.equal(layer.rotation, 90);
});

check("无旋转改图：rect 保持不变；工具栏不再禁用改图且未加「再抠图」", () => {
  const layer: CanvasLayer = {
    id: "e2",
    zIndex: 1,
    imageUrl: "/uploads/layers/old.png",
    imgW: 400,
    imgH: 200,
    rect: { x: 0.2, y: 0.2, w: 0.4, h: 0.2 },
    isBase: false,
  };
  const result = applyLayerEditResult(
    layer,
    { imageUrl: "/uploads/layers/new.png", imgW: 800, imgH: 800 },
    { w: 1000, h: 1000 }
  );
  assert.equal(result.rectChanged, false);
  assert.deepEqual(layer.rect, { x: 0.2, y: 0.2, w: 0.4, h: 0.2 });

  const html = renderLayerGroupBodyHtml({ ...xfNode }, { en: false });
  assert.ok(html.includes('data-lg-tool="edit"'));
  assert.equal(html.includes('data-lg-tool="edit" disabled'), false, "改图按钮必须已激活");
  assert.ok(html.includes("data-lg-tool=\"undoEdit\"") === false, "无历史时不显示撤回");
  assert.equal(html.includes('data-lg-tool="cutout"'), false, "本轮不添加再抠图按钮");

  // 编辑态：图层工具栏必须隐藏，只保留标注层 + 改图面板
  const editing = renderLayerGroupBodyHtml(
    { ...xfNode, editLayerId: "l1", editPrompt: "把主体改成蓝色", editResolution: "1.5K" },
    { en: false }
  );
  assert.equal(editing.includes("lg-layer-toolbar"), false, "编辑态下图层工具栏应隐藏");
  assert.ok(editing.includes("data-lg-annot-canvas"));
  assert.ok(editing.includes("data-lg-edit-panel"));
  assert.ok(editing.includes('data-lg-edit-close'));
  assert.ok(editing.includes('data-lg-edit-res="1K"'));
  assert.ok(editing.includes('data-lg-edit-res="1.5K"'));
  assert.ok(editing.includes('data-lg-edit-res="2K"'));
  assert.ok(editing.includes('data-lg-edit-send'));
  for (const tool of ["mark", "brush", "arrow", "text", "eraser"]) {
    assert.ok(editing.includes(`data-lg-annot-tool="${tool}"`), tool);
  }
  // 生成中：图层上出现转圈等待标识
  const busyHtml = renderLayerGroupBodyHtml(
    { ...xfNode, editLayerId: "l1", editBusy: true },
    { en: false }
  );
  assert.ok(busyHtml.includes("lg-layer-busy"));
  assert.ok(busyHtml.includes("改图中"));
});

console.log("[25] 通用生成器 Seedream 5.5：载荷与参数校验");

check("Seedream 通用载荷：background / resolution / 固定值 / 1-10 张参考图", () => {
  const auto = buildSeedreamGeneratorBody({
    prompt: "赛博朋克霓虹街景，雨后反光地面，电影级光影",
    imageUrls: ["/uploads/layers/a.png"],
    resolution: "2K",
    background: "auto",
  });
  assert.equal("background" in auto, false, "auto 不显式传 background");
  assert.equal(auto.resolution, "2K");
  assert.equal("width" in auto, false);
  assert.equal("height" in auto, false);
  assert.equal(auto.outputFormat, "png");
  assert.equal(auto.watermark, "false");
  assert.equal(auto.optimizePromptMode, "standard");
  assert.equal("safetyIdentifier" in auto, false);
  assert.deepEqual(auto.imageUrls, ["/uploads/layers/a.png"]);

  const transparent = buildSeedreamGeneratorBody({
    prompt: "把主体改成蓝色霓虹质感",
    imageUrls: ["/uploads/layers/a.png", "/uploads/layers/b.png"],
    background: "transparent",
    resolution: "1K",
  });
  assert.equal(transparent.background, "transparent");
  assert.equal(transparent.outputFormat, "png", "transparent 必须 png");

  const opaque = buildSeedreamGeneratorBody({
    prompt: "把主体改成蓝色霓虹质感",
    imageUrls: ["/uploads/layers/a.png"],
    background: "opaque",
  });
  assert.equal(opaque.background, "opaque");
});

check("Seedream 校验：无参考图拦截、11 张拦截、prompt <5 拦截、自定义宽高范围", () => {
  const none = (() => {
    try {
      buildSeedreamGeneratorBody({ prompt: "把主体改成蓝色", imageUrls: [] });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.equal(none?.code, "imageUrls");

  const many = (() => {
    try {
      buildSeedreamGeneratorBody({
        prompt: "把主体改成蓝色",
        imageUrls: Array.from({ length: 11 }, (_, i) => `/a${i}.png`),
      });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.equal(many?.code, "imageUrls");

  const short = (() => {
    try {
      buildSeedreamGeneratorBody({ prompt: "变红", imageUrls: ["/a.png"] });
      return null;
    } catch (err) {
      return err as LayerEditPayloadError;
    }
  })();
  assert.equal(short?.code, "prompt");

  // 自定义宽高：合法范围
  const custom = buildSeedreamGeneratorBody({
    prompt: "把主体改成蓝色霓虹质感",
    imageUrls: ["/a.png"],
    width: 1280,
    height: 720,
  });
  assert.deepEqual([custom.width, custom.height], [1280, 720]);
  assert.equal("resolution" in custom, false);

  // 边长越界 / 面积过小 / 比例越界
  for (const [w, h] of [
    [200, 4000],
    [300, 300],
    [20000, 400],
    [400, 8000],
  ]) {
    const bad = (() => {
      try {
        buildSeedreamGeneratorBody({
          prompt: "把主体改成蓝色霓虹质感",
          imageUrls: ["/a.png"],
          width: w,
          height: h,
        });
        return null;
      } catch (err) {
        return err as LayerEditPayloadError;
      }
    })();
    assert.equal(bad?.code, "resolution", `${w}×${h} 应被拦截`);
  }
});


console.log("[26] 图层容器：默认收起 / 层数胶囊 / 拖拽重排");
check("默认收起：不渲染右侧面板，右上角显示层数胶囊与全屏按钮", () => {
  const collapsed = renderLayerGroupBodyHtml({ ...xfNode, selectedLayerId: "l1" }, { en: false });
  assert.equal(collapsed.includes("lg-panel"), false, "默认不应渲染右侧面板");
  assert.ok(collapsed.includes("data-lg-drawer-toggle"));
  assert.ok(collapsed.includes('class="lg-count-num">2<'), "胶囊显示图层总数");
  assert.ok(collapsed.includes("data-lg-focus-toggle"));
  const opened = renderLayerGroupBodyHtml({ ...xfNode, selectedLayerId: "l1", layersDrawerOpen: true }, { en: false });
  assert.ok(opened.includes("lg-panel"), "展开后渲染右侧面板");
  // 面板行不再渲染上下箭头按钮（改为指针拖拽排序）
  assert.equal(opened.includes("data-lg-up"), false, "不应再有上移按钮");
  assert.equal(opened.includes("data-lg-down"), false, "不应再有下移按钮");
  assert.ok(opened.includes('aria-expanded="true"'));
});

check("拖拽重排：底图固定最底，其余按目标索引插队", () => {
  const layers: CanvasLayer[] = [
    { id: "base", zIndex: 0, isBase: true, imageUrl: "/b.png" },
    { id: "a", zIndex: 1, imageUrl: "/a.png" },
    { id: "b", zIndex: 2, imageUrl: "/b2.png" },
    { id: "c", zIndex: 3, imageUrl: "/c.png" },
  ];
  const moved = reorderLayersByDrag(layers, "a", 2);
  assert.deepEqual(moved.map((layer) => layer.id), ["base", "b", "c", "a"]);
  assert.deepEqual(reorderLayersByDrag(layers, "c", 0).map((layer) => layer.id), ["base", "c", "a", "b"]);
  // 底图永远在第 0 个
  assert.equal(reorderLayersByDrag(layers, "b", 0)[0].id, "base");
});

console.log("[27] 内联拆层胶囊条：模式 Tabs / 默认值 / 框选坐标映射");
check("胶囊条三模式 Tabs、提取文字、分辨率/层数与确认按钮", () => {
  const smart = imageDecomposeBarHtml({ ...DECOMPOSE_INLINE_DEFAULTS }, false);
  assert.ok(smart.includes('data-dec-mode="smart"'));
  assert.ok(smart.includes('data-dec-mode="box"'));
  assert.ok(smart.includes('data-dec-mode="desc"'));
  assert.ok(smart.includes("智能拆分") && smart.includes("框选拆分") && smart.includes("按描述拆分"));
  assert.ok(smart.includes('data-dec-confirm'));
  assert.ok(smart.includes('data-dec-text'));
  assert.ok(smart.includes('data-dec-res'));
  // 文档规范：清晰度默认 auto，选项 自动/1K/2K
  assert.ok(smart.includes('value="auto" selected'));
  assert.ok(smart.includes("自动"));
  assert.ok(smart.includes('data-dec-count'));
  // 默认不展开描述输入框，仅 desc 模式显示
  assert.equal(smart.includes("data-dec-prompt"), false);
  const desc = imageDecomposeBarHtml({ ...DECOMPOSE_INLINE_DEFAULTS, mode: "desc", prompt: "金色标题" }, false);
  assert.ok(desc.includes("data-dec-prompt"));
  assert.ok(desc.includes('value="金色标题"'));
  // 默认值：文字关闭、1K、10 层、框选居中 60%
  assert.equal(DECOMPOSE_INLINE_DEFAULTS.textRecognition, false);
  assert.equal(DECOMPOSE_INLINE_DEFAULTS.resolution, "auto");
  assert.equal(DECOMPOSE_INLINE_DEFAULTS.maxImages, 10);
  assert.deepEqual(DECOMPOSE_INLINE_DEFAULTS.crop, { x: 0.2, y: 0.2, w: 0.6, h: 0.6 });
});

check("框选拆分：局部 rect 映射回原图整幅坐标（中心与边界精度）", () => {
  const crop = { x: 0.2, y: 0.3, w: 0.5, h: 0.4 };
  const mapped = mapCropRectToSource({ x: 0.1, y: 0.25, w: 0.5, h: 0.5 }, crop);
  assert.ok(Math.abs(mapped.x - (0.2 + 0.1 * 0.5)) < 1e-9);
  assert.ok(Math.abs(mapped.y - (0.3 + 0.25 * 0.4)) < 1e-9);
  assert.ok(Math.abs(mapped.w - 0.25) < 1e-9);
  assert.ok(Math.abs(mapped.h - 0.2) < 1e-9);
  // 单选框 60% 居中：切片内满幅 → 映射回原图应正好等于选框
  const full = mapCropRectToSource({ x: 0, y: 0, w: 1, h: 1 }, { x: 0.2, y: 0.2, w: 0.6, h: 0.6 });
  assert.deepEqual([full.x, full.y, full.w, full.h].map((v) => Math.round(v * 1000) / 1000), [0.2, 0.2, 0.6, 0.6]);
});

check("拆层载荷：textRecognition 字符串化 / maxImages 2–100 / prompt ≤2000", () => {
  const body = buildLayerDecomposeBody(
    { imageUrl: "/a.png", prompt: "变红", resolution: "auto", maxImages: 200, textRecognition: true },
    "/uploads/layers/a.png"
  );
  assert.equal(body.textRecognition, "true");
  assert.equal(body.maxImages, 100);
  assert.equal(body.resolution, "auto");
  assert.equal(body.watermark, "false");
  assert.equal(body.optimizePromptMode, "standard");
  assert.equal("safetyIdentifier" in body, false);
  assert.equal(body.prompt, "变红");
  const off = buildLayerDecomposeBody({ imageUrl: "/a.png", textRecognition: false }, "/a.png");
  assert.equal(off.textRecognition, "false");
  assert.equal("prompt" in buildLayerDecomposeBody({ imageUrl: "/a.png", prompt: "" }, "/a.png"), false);
  let thrown = "";
  try { buildLayerDecomposeBody({ imageUrl: "/a.png", prompt: "长".repeat(2001) }, "/a.png"); } catch (err) { thrown = String((err as Error)?.message || err); }
  assert.ok(thrown.includes("2000"), thrown);
});
console.log(failures ? `\n❌ ${failures} 项失败` : "\n✅ 全部通过");
process.exit(failures ? 1 : 0);
