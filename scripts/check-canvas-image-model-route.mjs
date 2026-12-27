/**
 * 画布生图路由自检：gpt-image-2 不得静默掉进 nano T2I；nano-banana-2 走 g31-flash。
 * 纯函数抽检（与 canvasSiteImageBridge / runningHubStoryboardImage 判定一致）。
 */
function isGptImage2(model) {
  return /^gpt-image-2(-稳定)?$/i.test(String(model || "").trim());
}
function isGptImage25(model) {
  const m = String(model || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  return m === "gpt-image-2.5" || m === "gpt-image-2-5";
}
function isNanoBanana2Model(model) {
  return /^nano-banana-2$/i.test(String(model || "").trim());
}
function isNanoBanana21Model(model) {
  return /^nano-banana-2\.1$/i.test(String(model || "").trim());
}

const NANO2_I2I = "/openapi/v2/rhart-image-n-g31-flash/image-to-image";
const NANO2_T2I = "/openapi/v2/rhart-image-n-g31-flash/text-to-image";
const NANO21_I2I = "/openapi/v2/rhart-image-n-nb21/image-to-image";
const NANO21_T2I = "/openapi/v2/rhart-image-n-nb21/text-to-image";
const NANO_PRO_I2I = "/openapi/v2/rhart-image-n-pro/edit";
const NANO_PRO_T2I = "/openapi/v2/rhart-image-n-pro-official/text-to-image";

function routeKind(model, refCount) {
  if (isGptImage25(model)) return refCount > 0 ? "g25-i2i" : "g25-t2i";
  if (isGptImage2(model)) return refCount > 0 ? "g2-i2i" : "g2-t2i";
  if (isNanoBanana21Model(model)) return refCount > 0 ? "nano21-i2i" : "nano21-t2i";
  if (isNanoBanana2Model(model)) return refCount > 0 ? "nano2-i2i" : "nano2-t2i";
  return refCount > 0 ? "nano-i2i" : "nano-t2i";
}

function resolvePath(model, refCount) {
  const kind = routeKind(model, refCount);
  if (kind === "g25-i2i") return G25_I2I_PATH;
  if (kind === "g25-t2i") return G25_T2I_PATH;
  if (kind === "nano21-i2i") return NANO21_I2I;
  if (kind === "nano21-t2i") return NANO21_T2I;
  if (kind === "nano2-i2i") return NANO2_I2I;
  if (kind === "nano2-t2i") return NANO2_T2I;
  if (kind === "nano-i2i") return NANO_PRO_I2I;
  if (kind === "nano-t2i") return NANO_PRO_T2I;
  return kind;
}

const G25_I2I_PATH = "/openapi/v2/rhart-image-g-2.5/sunburst/image-to-image";
const G25_T2I_PATH = "/openapi/v2/rhart-image-g-2.5/sunburst/text-to-image";

const cases = [
  ["gpt-image-2", 2, "g2-i2i"],
  ["gpt-image-2", 0, "g2-t2i"],
  ["gpt-image-2-稳定", 1, "g2-i2i"],
  ["gpt-image-2.5", 0, "g25-t2i", G25_T2I_PATH],
  ["gpt-image-2.5", 2, "g25-i2i", G25_I2I_PATH],
  ["nano-banana-pro-稳定", 1, "nano-i2i"],
  ["nano-banana-pro-稳定", 0, "nano-t2i"],
  ["nano-banana-2", 1, "nano2-i2i", NANO2_I2I],
  ["nano-banana-2", 0, "nano2-t2i", NANO2_T2I],
  ["nano-banana-2.1", 1, "nano21-i2i", NANO21_I2I],
  ["nano-banana-2.1", 0, "nano21-t2i", NANO21_T2I],
  ["nano-banana-pro", 1, "nano-i2i", NANO_PRO_I2I],
];

let failed = 0;
for (const [model, refs, expect, expectPath] of cases) {
  const got = routeKind(model, refs);
  if (got !== expect) {
    console.error("FAIL kind", { model, refs, expect, got });
    failed += 1;
    continue;
  }
  if (expectPath) {
    const path = resolvePath(model, refs);
    if (path !== expectPath) {
      console.error("FAIL path", { model, refs, expectPath, path });
      failed += 1;
      continue;
    }
  }
  console.log("ok", { model, refs, got, path: expectPath || resolvePath(model, refs) });
}
import assert from "node:assert/strict";
import { transformSync } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const svc = fs.readFileSync(path.join(root, "src/services/runningHubStoryboardImage.ts"), "utf8");
const bridge = fs.readFileSync(path.join(root, "src/services/canvasSiteImageBridge.ts"), "utf8");
const routes = fs.readFileSync(path.join(root, "src/services/infiniteCanvasRoutes.ts"), "utf8");
const eng = fs.readFileSync(path.join(root, "src/lib/infiniteCanvas/canvasEngine.js"), "utf8");
const fileChecks = [
  [svc.includes(NANO21_I2I) && svc.includes(NANO21_T2I), "service nb21 paths"],
  [svc.includes("export function isNanoBanana21Model"), "service detector"],
  [bridge.includes("getNanoBanana21I2IPath()") && bridge.includes("getNanoBanana21T2IPath()"), "bridge dispatches nb21"],
  [routes.includes('"nano-banana-2.1"'), "config lists nano-banana-2.1"],
  [eng.includes("'nano-banana-2.1'"), "engine default models include nano-banana-2.1"],
];
for (const [ok, label] of fileChecks) {
  if (!ok) {
    console.error("FAIL:", label);
    failed += 1;
  } else console.log("ok", label);
}
if (failed) process.exit(1);
// U7.4.2：复用实际审批、任务和 RunningHub 参数函数，不加载服务、凭据或网络。
function section(src, start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return src.slice(a, b).replace(/^export /gm, "");
}
const { preview, payload, normalize } = new Function([
  section(eng, "const SIZE_MAP =", "const CUSTOM_IMAGE_MODELS_KEY"),
  section(eng, "function parseRatioValue(", "function parseSizePair("),
  section(eng, "const GENERATOR_ALL_RATIO_KEYS", "function generatorNanoBananaProModel("),
  section(eng, "function resolveRatioForCaps(", "function displayedImageDimensions("),
  section(eng, "async function generatorSizeForRun(", "function normalizeApiNodeLayout("),
  section(eng, "async function buildGeneratorTaskPayload(", "function updateUnboundSlots("),
  section(eng, "function approvalParameterOptions(", "function isPlainApprovalPrompt("),
  "const canvas = {}, resolveImageModel = String, resolveImageProviderId = String, normalizedImageQuality = String;",
  "const genRatioShortLabel = String, providerImageModels = () => ['gpt-image-2'];",
  "const displayedImageDimensions = () => ({width:1600,height:900});",
  "return {preview:approvalParameterOptions,payload:buildGeneratorTaskPayload,normalize:normalizeApiNodeSizeChoice};",
].join("\n"))();
const serverCode = [
  section(bridge, "const CANVAS_RATIO_TO_ASPECT", "function listenPortFromReq("),
  section(bridge, "function canvasResolutionToImageSize(", "export function mapCanvasToEditorRequest("),
  section(svc, "export const RUNNINGHUB_G2_RATIOS", "export type RunningHubG2AspectRatio"),
  section(svc, "export function mapRunningHubResolution(", "function rhUrl("),
  "function getStoryboardImageEnv(){return null}",
  "return p => mapRunningHubG2OutputParams(gpt2ImageSizeFromPayload(p), gpt2AspectRatioFromPayload(p));",
].join("\n");
const upstream = new Function(transformSync(serverCode, { loader: "ts" }).code)();
const wide = { type: "generator", model: "gpt-image-2", ratio: "16:9" };
for (const [resolution, size] of [["1K","1280x720"], ["1k","1280x720"], ["2K","2048x1152"], ["4K","3840x2160"]]) {
  const node = { ...wide, resolution };
  const control = preview(node).find(c => c.key === "resolution");
  const body = await payload(node, "test", [{ url: "/uploads/test.png" }]);
  assert.equal(control.value, resolution.toLowerCase());
  assert.ok(control.label.includes(size.replace("x","×")));
  assert.equal(body.size, size);
  assert.equal(body.canvas_resolution, control.value);
  assert.equal(body.canvas_ratio, "16:9");
  assert.equal(upstream(body).aspectRatio, "16:9");
  assert.equal(upstream(body).resolution, control.value);
  assert.equal(node.resolution, resolution);
  normalize(node);
  assert.equal(node.resolution, control.value);
}
for (const node of [{...wide, ratio:"wide"}, {...wide, ratio:undefined, aspectRatio:"16:9"}, {...wide, ratio:"source"}]) {
  assert.equal(upstream(await payload(node, "test", [{url:"/uploads/test.png"}])).aspectRatio, "16:9");
}
for (const {value:ratio} of preview(wide).find(c => c.key === "ratio").options) {
  for (const resolution of ["1K","2K","4K"]) {
    const actual = upstream(await payload({...wide, ratio, resolution}, "test", []));
    assert.equal(actual.aspectRatio, ratio);
    assert.equal(actual.resolution, resolution.toLowerCase());
  }
}
assert.equal((await payload({...wide, model:"nano-banana-3", ratio:"auto", resolution:"8K"}, "test", [])).canvas_resolution, "8k");
assert.equal(upstream(await payload({...wide, ratio:"", resolution:"custom", customSize:"900x1600"}, "test", [])).aspectRatio, "9:16");
await assert.rejects(payload({...wide, resolution:"custom", customSize:"900x1600"}, "test", []), /画幅与尺寸/);
assert.throws(() => upstream({size:"1024x1024", canvas_ratio:"source", canvas_custom_ratio:"16:9"}), {status:400});
assert.throws(() => upstream({canvas_ratio:"custom", canvas_resolution:"custom"}), {status:400});
assert.equal(upstream({size:"1360x2048", canvas_ratio:"portrait"}).aspectRatio, "2:3");
assert.throws(() => upstream({size:"1024x1024", canvas_ratio:"16:9"}), {status:400});
await assert.rejects(payload({...wide, resolution:"wrong"}, "test", []), /画幅与尺寸/);
console.log("ok U7.4.2 approval / image payload / RunningHub aspect ratio and conflict guard");
console.log("check-canvas-image-model-route: pass");
