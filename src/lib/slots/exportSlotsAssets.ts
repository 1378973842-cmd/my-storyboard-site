import type { Layer } from 'ag-psd';
import { SLOTS_CANVAS_SPEC } from '../../constants/slotsSpecs';
import type { SlotsAssetNode } from '../../types/slots';

const STANDARD_PSD_FOLDER_ORDER = [
  '背景',
  '普通转',
  'fs_面板',
  'icon',
  '转盘',
  '各类弹窗',
];

function sanitizeFileBase(raw: string, fallback = 'slots_project'): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_');
  return clean || fallback;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

async function fetchImageBlob(url: string): Promise<Blob> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    throw new Error(`拉取图片失败（HTTP ${res.status}）: ${url}`);
  }
  const blob = await res.blob();
  if (!blob.size) {
    throw new Error(`图片内容为空: ${url}`);
  }
  return blob;
}

async function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  const objUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

function renderAssetToImageData(
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  mode: 'cover' | 'contain',
): ImageData {
  const w = Math.max(1, Math.round(targetW));
  const h = Math.max(1, Math.round(targetH));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏 Canvas 上下文');

  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const nw = Math.max(1, img.naturalWidth || img.width || w);
  const nh = Math.max(1, img.naturalHeight || img.height || h);
  const scale = mode === 'cover' ? Math.max(w / nw, h / nh) : Math.min(w / nw, h / nh);
  const dw = nw * scale;
  const dh = nh * scale;
  const dx = (w - dw) / 2;
  const dy = (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
  return ctx.getImageData(0, 0, w, h);
}

type ExportLayerEntry = {
  asset: SlotsAssetNode;
  name: string;
  imageUrl: string;
  hidden: boolean;
  variantSuffix: string;
};

function collectExportEntries(assets: SlotsAssetNode[]): ExportLayerEntry[] {
  const entries: ExportLayerEntry[] = [];
  for (const asset of assets) {
    if (asset.variants.length > 0) {
      const firstId = asset.variants[0]?.id;
      const variantItems = asset.variants
        .map((v, idx) => ({
          variant: v,
          url: String(v.imageUrl || (idx === 0 ? asset.imageUrl : '') || '').trim(),
          isFirst: v.id === firstId,
        }))
        .filter((item) => Boolean(item.url));

      if (variantItems.length > 0) {
        variantItems.forEach((item, idx) => {
          entries.push({
            asset,
            name:
              variantItems.length === 1 && item.isFirst
                ? asset.name
                : `${asset.name} (${item.variant.label})`,
            imageUrl: item.url,
            hidden: idx === 0 ? !asset.visible : true,
            variantSuffix: item.isFirst ? '' : `_${sanitizeFileBase(item.variant.id, 'var')}`,
          });
        });
        continue;
      }
    }

    const url = String(asset.imageUrl || '').trim();
    if (url) {
      entries.push({
        asset,
        name: asset.name,
        imageUrl: url,
        hidden: !asset.visible,
        variantSuffix: '',
      });
    }
  }
  return entries;
}

function guessExt(blob: Blob, url: string): string {
  const mime = String(blob.type || '').toLowerCase();
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('png')) return 'png';
  const match = url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toLowerCase() : 'png';
}

/**
 * 浏览器端导出 1960×1200 标准商业分层 PSD：
 * - 按 ['背景', '普通转', 'fs_面板', 'icon', '转盘', '各类弹窗'] 从底到顶建组
 * - 严格按 targetBounds 绘制像素尺寸与整数 left / top 坐标
 * - 严格使用 ag-psd 的 writePsd（严禁 writePsdBuffer）
 */
export async function exportSlotsPsd(
  projectTitle: string,
  assets: SlotsAssetNode[],
): Promise<{ fileName: string; layerCount: number; folderCount: number }> {
  const entries = collectExportEntries(assets);
  if (entries.length === 0) {
    throw new Error('当前工作区还没有任何已生成或已上传的图片，无法导出 PSD');
  }

  const folderBuckets = new Map<string, Layer[]>();
  for (const name of STANDARD_PSD_FOLDER_ORDER) {
    folderBuckets.set(name, []);
  }

  for (const entry of entries) {
    const { asset } = entry;
    const blob = await fetchImageBlob(entry.imageUrl);
    const img = await loadImageFromBlob(blob);
    const targetW = Math.max(1, Math.round(asset.targetBounds.width));
    const targetH = Math.max(1, Math.round(asset.targetBounds.height));
    const imageData = renderAssetToImageData(
      img,
      targetW,
      targetH,
      asset.category === 'bg' ? 'cover' : 'contain',
    );

    const layer: Layer = {
      name: entry.name.slice(0, 120),
      left: Math.round(asset.targetBounds.x),
      top: Math.round(asset.targetBounds.y),
      hidden: entry.hidden,
      imageData: {
        width: imageData.width,
        height: imageData.height,
        data: imageData.data,
      },
    };

    const folderName = String(asset.psdFolder || '其他').trim() || '其他';
    if (!folderBuckets.has(folderName)) {
      folderBuckets.set(folderName, []);
    }
    folderBuckets.get(folderName)!.push(layer);
  }

  const folderLayers: Layer[] = [];
  for (const [folderName, children] of folderBuckets.entries()) {
    if (children.length === 0) continue;
    folderLayers.push({
      name: folderName,
      opened: true,
      children,
    });
  }

  const { writePsd } = await import('ag-psd');
  const arrayBuffer = writePsd({
    width: SLOTS_CANVAS_SPEC.width,
    height: SLOTS_CANVAS_SPEC.height,
    children: folderLayers,
  });

  const fileName = `${sanitizeFileBase(projectTitle)}.psd`;
  triggerBlobDownload(new Blob([arrayBuffer], { type: 'application/octet-stream' }), fileName);

  return {
    fileName,
    layerCount: entries.length,
    folderCount: folderLayers.length,
  };
}

/**
 * 浏览器端导出标准化切片 ZIP 素材包（含 slots_manifest.json 规范清单）
 */
export async function exportSlotsZip(
  projectTitle: string,
  assets: SlotsAssetNode[],
): Promise<{ fileName: string; fileCount: number }> {
  const entries = collectExportEntries(assets);
  if (entries.length === 0) {
    throw new Error('当前工作区还没有任何已生成或已上传的图片，无法导出素材包');
  }

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const manifestAssets: Array<Record<string, unknown>> = [];
  const usedPaths = new Set<string>();

  for (const entry of entries) {
    const { asset } = entry;
    const blob = await fetchImageBlob(entry.imageUrl);
    const ext = guessExt(blob, entry.imageUrl);
    const folder = sanitizeFileBase(asset.psdFolder || 'misc', 'misc');
    let zipPath = `${folder}/${sanitizeFileBase(asset.id)}${entry.variantSuffix}.${ext}`;
    if (usedPaths.has(zipPath)) {
      zipPath = `${folder}/${sanitizeFileBase(asset.id)}${entry.variantSuffix}_${usedPaths.size}.${ext}`;
    }
    usedPaths.add(zipPath);
    zip.file(zipPath, blob);

    manifestAssets.push({
      id: asset.id,
      name: entry.name,
      category: asset.category,
      psdFolder: asset.psdFolder,
      filePath: zipPath,
      bounds: asset.targetBounds,
      aspectRatio: asset.aspectRatio,
      transparentBackground: Boolean(asset.transparentBackground),
      visible: !entry.hidden,
      approved: asset.approved,
    });
  }

  zip.file(
    'slots_manifest.json',
    JSON.stringify(
      {
        projectTitle,
        exportedAt: new Date().toISOString(),
        canvas: SLOTS_CANVAS_SPEC,
        assets: manifestAssets,
      },
      null,
      2,
    ),
  );

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const fileName = `${sanitizeFileBase(projectTitle)}_assets.zip`;
  triggerBlobDownload(zipBlob, fileName);

  return {
    fileName,
    fileCount: entries.length,
  };
}
