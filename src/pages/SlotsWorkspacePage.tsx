import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Contrast,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  Folder,
  Grid,
  LayoutGrid,
  Layers,
  Loader2,
  Monitor,
  MonitorSmartphone,
  Plus,
  RotateCcw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import {
  SLOTS_ASSET_CATEGORIES,
  SLOTS_HUD_MASK_LABELS,
  SLOTS_LAYOUT_PRESET_LABELS,
  SLOTS_VIEW_MODE_LABELS,
} from '../constants/slotsSpecs';
import { SlotsAssetInspector } from '../components/slots/SlotsAssetInspector';
import { SlotsHudConfigModal } from '../components/slots/SlotsHudConfigModal';
import { SlotsStageCanvas } from '../components/slots/SlotsStageCanvas';
import { exportSlotsPsd, exportSlotsZip } from '../lib/slots/exportSlotsAssets';
import {
  composeSlotsGeneratePayload,
  generateSlotsWithNb3,
  runSlotsNb3PostTool,
  type SlotsNb3Resolution,
  type SlotsNb3ThinkingLevel,
} from '../lib/slots/slotsNb3Client';
import { isSupportedSlotsImageFile, uploadSlotsImage } from '../lib/slots/uploadSlotsImage';
import { resolveSlotsAssetImage, useSlotsStore } from '../store/useSlotsStore';
import { cn } from '../lib/utils';
import type {
  SlotsAssetCategory,
  SlotsExportOptions,
  SlotsHudMaskKind,
  SlotsLayoutPreset,
  SlotsViewMode,
} from '../types/slots';

const VIEW_MODES: SlotsViewMode[] = ['base', 'free_spin', 'wheel', 'popup'];
const LAYOUT_PRESETS: SlotsLayoutPreset[] = [
  'left_5x3_with_side',
  'center_5x3',
  'fs_6x5_expanded',
  'fs_split_jp_stash',
  'wheel_standard',
];
const HUD_MASK_KINDS: SlotsHudMaskKind[] = ['ipad', 'iphone', 'activity_icons', 'popup_safe'];

const MINI_CHECKER_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%), linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%)',
  backgroundSize: '10px 10px',
  backgroundPosition: '0 0, 5px 5px',
};

type ToastState = {
  id: number;
  level: 'info' | 'success' | 'error';
  text: string;
};

function isInputLikeElement(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return Boolean(el.isContentEditable);
}

export const SlotsWorkspacePage = memo(function SlotsWorkspacePage({
  shellActive,
}: {
  shellActive: boolean;
}) {
  const projectTitle = useSlotsStore((s) => s.projectTitle);
  const sceneStyleAnchorUrl = useSlotsStore((s) => s.sceneStyleAnchorUrl);
  const sceneStyleAnchorLocked = useSlotsStore((s) => s.sceneStyleAnchorLocked);
  const iconStyleAnchorUrl = useSlotsStore((s) => s.iconStyleAnchorUrl);
  const iconStyleAnchorLocked = useSlotsStore((s) => s.iconStyleAnchorLocked);
  const hudAssets = useSlotsStore((s) => s.hudAssets);
  const viewMode = useSlotsStore((s) => s.viewMode);
  const stageDisplayMode = useSlotsStore((s) => s.stageDisplayMode);
  const layoutPreset = useSlotsStore((s) => s.layoutPreset);
  const activeHudMasks = useSlotsStore((s) => s.activeHudMasks);
  const showLayoutGuides = useSlotsStore((s) => s.showLayoutGuides);
  const grayscaleCheck = useSlotsStore((s) => s.grayscaleCheck);
  const assets = useSlotsStore((s) => s.assets);
  const selectedAssetId = useSlotsStore((s) => s.selectedAssetId);
  const selectedVariantId = useSlotsStore((s) => s.selectedVariantId);

  const setProjectMeta = useSlotsStore((s) => s.setProjectMeta);
  const setSceneStyleAnchor = useSlotsStore((s) => s.setSceneStyleAnchor);
  const setIconStyleAnchor = useSlotsStore((s) => s.setIconStyleAnchor);
  const setViewMode = useSlotsStore((s) => s.setViewMode);
  const setStageDisplayMode = useSlotsStore((s) => s.setStageDisplayMode);
  const setLayoutPreset = useSlotsStore((s) => s.setLayoutPreset);
  const toggleHudMask = useSlotsStore((s) => s.toggleHudMask);
  const setShowLayoutGuides = useSlotsStore((s) => s.setShowLayoutGuides);
  const toggleGrayscaleCheck = useSlotsStore((s) => s.toggleGrayscaleCheck);
  const selectAsset = useSlotsStore((s) => s.selectAsset);
  const updateAssetImage = useSlotsStore((s) => s.updateAssetImage);
  const upsertAssetVariant = useSlotsStore((s) => s.upsertAssetVariant);
  const setAssetReferenceImage = useSlotsStore((s) => s.setAssetReferenceImage);
  const setAssetStatus = useSlotsStore((s) => s.setAssetStatus);
  const toggleAssetVisible = useSlotsStore((s) => s.toggleAssetVisible);
  const addCustomAsset = useSlotsStore((s) => s.addCustomAsset);
  const reflowSymbolsToLayout = useSlotsStore((s) => s.reflowSymbolsToLayout);
  const exportProjectJson = useSlotsStore((s) => s.exportProjectJson);
  const importProjectJson = useSlotsStore((s) => s.importProjectJson);
  const resetWorkspace = useSlotsStore((s) => s.resetWorkspace);

  const [uploadingTarget, setUploadingTarget] = useState<
    'asset' | 'scene_style' | 'icon_style' | 'ref' | null
  >(null);
  const [nb3Resolution, setNb3Resolution] = useState<SlotsNb3Resolution>('2K');
  const [nb3ThinkingLevel, setNb3ThinkingLevel] = useState<SlotsNb3ThinkingLevel>('medium');
  const [exportingKind, setExportingKind] = useState<'psd' | 'zip' | null>(null);
  const [exportOptions, setExportOptions] = useState<SlotsExportOptions>({
    includeBgBleed: true,
    includeHudGroups: true,
  });
  const [psdMenuOpen, setPsdMenuOpen] = useState(false);
  const [backupMenuOpen, setBackupMenuOpen] = useState(false);
  const [hudModalOpen, setHudModalOpen] = useState(false);

  const [addFormOpen, setAddFormOpen] = useState(false);
  const [newSlotName, setNewSlotName] = useState('');
  const [newSlotCategory, setNewSlotCategory] = useState<SlotsAssetCategory>('symbol');
  const [newSlotFolder, setNewSlotFolder] = useState('icon');
  const [newSlotViewModes, setNewSlotViewModes] = useState<SlotsViewMode[]>(['base', 'free_spin']);

  const abortMapRef = useRef<Record<string, AbortController>>({});
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const psdMenuRef = useRef<HTMLDivElement | null>(null);
  const backupMenuRef = useRef<HTMLDivElement | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number>(0);

  const notify = useCallback((text: string, level: ToastState['level'] = 'info') => {
    window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, level });
    if (level !== 'info') {
      toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
    }
  }, []);

  useEffect(() => () => {
    window.clearTimeout(toastTimerRef.current);
    Object.values(abortMapRef.current).forEach((ctrl) => ctrl.abort());
  }, []);

  useEffect(() => {
    if (!psdMenuOpen && !backupMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (psdMenuOpen && psdMenuRef.current && !psdMenuRef.current.contains(target)) {
        setPsdMenuOpen(false);
      }
      if (backupMenuOpen && backupMenuRef.current && !backupMenuRef.current.contains(target)) {
        setBackupMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [psdMenuOpen, backupMenuOpen]);

  const groupedAssets = useMemo(() => {
    const map = new Map<SlotsAssetCategory, typeof assets>();
    for (const cat of SLOTS_ASSET_CATEGORIES) map.set(cat.id, []);
    for (const item of assets) {
      map.get(item.category)?.push(item);
    }
    return SLOTS_ASSET_CATEGORIES.map((cat) => ({
      ...cat,
      items: (map.get(cat.id) || []).sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)),
    }));
  }, [assets]);

  const filledCount = useMemo(
    () => assets.filter((item) => Boolean(resolveSlotsAssetImage(item))).length,
    [assets],
  );

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) || assets[0] || null,
    [assets, selectedAssetId],
  );

  const baseBgAsset = useMemo(
    () => assets.find((a) => a.id === 'bg_base') || null,
    [assets],
  );
  const baseBgHasImage = Boolean(baseBgAsset && resolveSlotsAssetImage(baseBgAsset));

  const runNb3JobForTarget = useCallback(
    async (opts: {
      asset: typeof assets[number];
      variantId: string | null;
      prompt: string;
      imageInputs: string[];
      actionLabel: string;
    }) => {
      const { asset, variantId, prompt, imageInputs, actionLabel } = opts;
      abortMapRef.current[asset.id]?.abort();
      const ctrl = new AbortController();
      abortMapRef.current[asset.id] = ctrl;

      setAssetStatus(asset.id, 'generating');
      notify(`正在${actionLabel}「${asset.name}」…`, 'info');
      try {
        const res = await generateSlotsWithNb3(
          {
            prompt,
            imageInputs,
            aspectRatio: asset.aspectRatio,
            resolution: nb3Resolution,
            transparent: Boolean(asset.transparentBackground),
            thinkingLevel: nb3ThinkingLevel,
          },
          { signal: ctrl.signal },
        );
        updateAssetImage(asset.id, res.url, { variantId });
        setAssetStatus(asset.id, 'idle');
        notify(`「${asset.name}」${actionLabel}完成`, 'success');
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          setAssetStatus(asset.id, 'idle');
          notify(`已取消「${asset.name}」生成`, 'info');
        } else {
          const msg = err instanceof Error ? err.message : `${actionLabel}失败`;
          setAssetStatus(asset.id, 'error', msg);
          notify(msg, 'error');
        }
      } finally {
        if (abortMapRef.current[asset.id] === ctrl) {
          delete abortMapRef.current[asset.id];
        }
      }
    },
    [nb3Resolution, nb3ThinkingLevel, setAssetStatus, updateAssetImage, notify],
  );

  const handleGenerateSelected = useCallback(() => {
    if (!selectedAsset) return;
    const variant =
      selectedAsset.variants.length > 0
        ? selectedAsset.variants.find(
            (v) => v.id === (selectedVariantId || selectedAsset.variants[0]?.id),
          ) || selectedAsset.variants[0]
        : null;
    const payload = composeSlotsGeneratePayload({
      asset: selectedAsset,
      variant,
      sceneStyleAnchorUrl,
      sceneStyleAnchorLocked,
      iconStyleAnchorUrl,
      iconStyleAnchorLocked,
    });
    void runNb3JobForTarget({
      asset: selectedAsset,
      variantId: variant ? variant.id : null,
      prompt: payload.prompt,
      imageInputs: payload.imageInputs,
      actionLabel: 'NB3 生成',
    });
  }, [
    selectedAsset,
    selectedVariantId,
    sceneStyleAnchorUrl,
    sceneStyleAnchorLocked,
    iconStyleAnchorUrl,
    iconStyleAnchorLocked,
    runNb3JobForTarget,
  ]);

  const handleCancelSelected = useCallback(() => {
    if (!selectedAsset) return;
    abortMapRef.current[selectedAsset.id]?.abort();
  }, [selectedAsset]);

  const handleDeriveGold = useCallback(() => {
    if (!selectedAsset || selectedAsset.category !== 'symbol') return;
    const mainImg = selectedAsset.variants[0]?.imageUrl || selectedAsset.imageUrl;
    if (!mainImg) {
      notify('请先生成或上传标准态主符号，再派生金卡变体', 'error');
      return;
    }
    if (selectedAsset.variants.length === 0) {
      upsertAssetVariant(selectedAsset.id, {
        id: 'default',
        label: '标准态',
        imageUrl: mainImg,
        prompt: selectedAsset.prompt,
      });
    }
    let goldVariant = selectedAsset.variants.find((v) => v.id === 'gold');
    if (!goldVariant) {
      goldVariant = {
        id: 'gold',
        label: '_gold 黄金进化态',
        prompt: `在「${selectedAsset.name}」原造型基础上全面镀金进化（Gold Variant），通体流金浮雕与耀金高光边缘，保持原轮廓与主体五官造型一致，纯透明背景。`,
      };
      upsertAssetVariant(selectedAsset.id, goldVariant);
    }
    selectAsset(selectedAsset.id, 'gold');
    const payload = composeSlotsGeneratePayload({
      asset: selectedAsset,
      variant: goldVariant,
      sceneStyleAnchorUrl,
      sceneStyleAnchorLocked,
      iconStyleAnchorUrl,
      iconStyleAnchorLocked,
      extraReferenceUrl: mainImg,
    });
    void runNb3JobForTarget({
      asset: selectedAsset,
      variantId: 'gold',
      prompt: payload.prompt,
      imageInputs: payload.imageInputs,
      actionLabel: '派生 _gold 金卡',
    });
  }, [
    selectedAsset,
    sceneStyleAnchorUrl,
    sceneStyleAnchorLocked,
    iconStyleAnchorUrl,
    iconStyleAnchorLocked,
    upsertAssetVariant,
    selectAsset,
    runNb3JobForTarget,
    notify,
  ]);

  const handleConvertFsMood = useCallback(() => {
    if (!selectedAsset) return;
    const baseImg = baseBgAsset ? resolveSlotsAssetImage(baseBgAsset) : '';
    const currentVariant =
      selectedAsset.variants.length > 0
        ? selectedAsset.variants.find(
            (v) => v.id === (selectedVariantId || selectedAsset.variants[0]?.id),
          ) || selectedAsset.variants[0]
        : null;
    const curImg =
      currentVariant?.imageUrl ||
      (currentVariant?.id === selectedAsset.variants[0]?.id ? selectedAsset.imageUrl : '') ||
      selectedAsset.imageUrl ||
      '';
    const refUrl = selectedAsset.id === 'bg_fs' ? baseImg || curImg : curImg || baseImg;
    if (!refUrl) {
      notify('缺少基础参考图，请先上传或生成 Base 主背景 / 当前图片', 'error');
      return;
    }
    const payload = composeSlotsGeneratePayload({
      asset: selectedAsset,
      variant: currentVariant,
      sceneStyleAnchorUrl,
      sceneStyleAnchorLocked,
      iconStyleAnchorUrl,
      iconStyleAnchorLocked,
      extraReferenceUrl: refUrl,
      extraInstruction:
        '转为 Free Spin 狂暴高潮氛围：保持原有空间构图与地形地标不变，将色调切换为炽热熔金/极光深紫高对比狂欢氛围，增强能量粒子与戏剧化高潮灯光。',
    });
    void runNb3JobForTarget({
      asset: selectedAsset,
      variantId: currentVariant ? currentVariant.id : null,
      prompt: payload.prompt,
      imageInputs: payload.imageInputs,
      actionLabel: '转换 FS 狂暴氛围',
    });
  }, [
    selectedAsset,
    selectedVariantId,
    baseBgAsset,
    sceneStyleAnchorUrl,
    sceneStyleAnchorLocked,
    iconStyleAnchorUrl,
    iconStyleAnchorLocked,
    runNb3JobForTarget,
    notify,
  ]);

  const handlePostTool = useCallback(
    async (tool: 'cutout' | 'upscale') => {
      if (!selectedAsset) return;
      const variant =
        selectedAsset.variants.length > 0
          ? selectedAsset.variants.find(
              (v) => v.id === (selectedVariantId || selectedAsset.variants[0]?.id),
            ) || selectedAsset.variants[0]
          : null;
      const targetImg = variant
        ? variant.imageUrl ||
          (variant.id === selectedAsset.variants[0]?.id ? selectedAsset.imageUrl : undefined)
        : resolveSlotsAssetImage(selectedAsset, null);
      if (!targetImg) {
        notify('当前槽位还没有可处理的图片', 'error');
        return;
      }

      abortMapRef.current[selectedAsset.id]?.abort();
      const ctrl = new AbortController();
      abortMapRef.current[selectedAsset.id] = ctrl;
      const actionLabel = tool === 'cutout' ? '一键去底抠图' : '2K 超分精修';
      setAssetStatus(selectedAsset.id, 'generating');
      notify(`正在对「${selectedAsset.name}」执行${actionLabel}…`, 'info');
      try {
        const res = await runSlotsNb3PostTool(tool, targetImg, '2K', { signal: ctrl.signal });
        updateAssetImage(selectedAsset.id, res.url, {
          variantId: variant ? variant.id : null,
        });
        setAssetStatus(selectedAsset.id, 'idle');
        notify(`「${selectedAsset.name}」${actionLabel}完成`, 'success');
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          setAssetStatus(selectedAsset.id, 'idle');
          notify(`已取消${actionLabel}`, 'info');
        } else {
          const msg = err instanceof Error ? err.message : `${actionLabel}失败`;
          setAssetStatus(selectedAsset.id, 'error', msg);
          notify(msg, 'error');
        }
      } finally {
        if (abortMapRef.current[selectedAsset.id] === ctrl) {
          delete abortMapRef.current[selectedAsset.id];
        }
      }
    },
    [selectedAsset, selectedVariantId, setAssetStatus, updateAssetImage, notify],
  );

  const handleExport = useCallback(
    async (kind: 'psd' | 'zip') => {
      if (exportingKind) return;
      setExportingKind(kind);
      setPsdMenuOpen(false);
      notify(kind === 'psd' ? '正在合成 1960×1200 分层 PSD…' : '正在打包切片 ZIP 素材包…', 'info');
      try {
        if (kind === 'psd') {
          const res = await exportSlotsPsd(projectTitle, assets, {
            includeBgBleed: exportOptions.includeBgBleed,
            includeHudGroups: exportOptions.includeHudGroups,
            hudTopUrl: hudAssets.topBarUrl,
            hudBottomUrl: hudAssets.bottomBarUrl,
          });
          notify(`已导出 ${res.fileName}（${res.folderCount} 组 / ${res.layerCount} 图层）`, 'success');
        } else {
          const res = await exportSlotsZip(projectTitle, assets);
          notify(`已导出 ${res.fileName}（共 ${res.fileCount} 张素材 + manifest）`, 'success');
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : '导出失败', 'error');
      } finally {
        setExportingKind(null);
      }
    },
    [exportingKind, projectTitle, assets, exportOptions, hudAssets, notify],
  );

  const handleExportJsonBackup = useCallback(() => {
    setBackupMenuOpen(false);
    try {
      const jsonText = exportProjectJson();
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const safeTitle = (projectTitle || 'slots_project')
        .trim()
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\s+/g, '_');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeTitle || 'slots_project'}_backup.json`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      window.setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 1000);
      notify('已导出工程 JSON 备份文件', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出工程备份失败', 'error');
    }
  }, [exportProjectJson, projectTitle, notify]);

  const handleImportJsonFile = useCallback(
    async (file: File) => {
      setBackupMenuOpen(false);
      try {
        const text = await file.text();
        importProjectJson(text);
        notify(`已恢复工程「${file.name}」`, 'success');
      } catch (err) {
        notify(err instanceof Error ? err.message : '导入工程备份失败', 'error');
      }
    },
    [importProjectJson, notify],
  );

  const handleUploadAssetImage = useCallback(
    async (file: File) => {
      const target = assets.find((a) => a.id === selectedAssetId) || assets[0];
      if (!target) return;
      const targetVariantId =
        target.variants.length > 0 ? selectedVariantId || target.variants[0]?.id || null : null;
      setUploadingTarget('asset');
      notify(`正在上传「${target.name}」图片…`, 'info');
      try {
        const res = await uploadSlotsImage(file);
        updateAssetImage(target.id, res.url, { variantId: targetVariantId });
        notify(`已更新「${target.name}」`, 'success');
      } catch (err) {
        notify(err instanceof Error ? err.message : '图片上传失败', 'error');
      } finally {
        setUploadingTarget(null);
      }
    },
    [assets, selectedAssetId, selectedVariantId, updateAssetImage, notify],
  );

  const handleUploadSceneAnchor = useCallback(
    async (file: File) => {
      setUploadingTarget('scene_style');
      notify('正在上传场景氛围锚点图…', 'info');
      try {
        const res = await uploadSlotsImage(file);
        setSceneStyleAnchor(res.url);
        notify('已设置场景氛围锚点', 'success');
      } catch (err) {
        notify(err instanceof Error ? err.message : '场景锚点上传失败', 'error');
      } finally {
        setUploadingTarget(null);
      }
    },
    [setSceneStyleAnchor, notify],
  );

  const handleUploadIconAnchor = useCallback(
    async (file: File) => {
      setUploadingTarget('icon_style');
      notify('正在上传图标/UI 笔触锚点图…', 'info');
      try {
        const res = await uploadSlotsImage(file);
        setIconStyleAnchor(res.url);
        notify('已设置图标/UI 笔触锚点', 'success');
      } catch (err) {
        notify(err instanceof Error ? err.message : '图标锚点上传失败', 'error');
      } finally {
        setUploadingTarget(null);
      }
    },
    [setIconStyleAnchor, notify],
  );

  const handleUploadReferenceImage = useCallback(
    async (file: File) => {
      const target = assets.find((a) => a.id === selectedAssetId) || assets[0];
      if (!target) return;
      setUploadingTarget('ref');
      notify(`正在上传「${target.name}」构图参考图…`, 'info');
      try {
        const res = await uploadSlotsImage(file);
        setAssetReferenceImage(target.id, res.url);
        notify('构图参考图已更新', 'success');
      } catch (err) {
        notify(err instanceof Error ? err.message : '参考图上传失败', 'error');
      } finally {
        setUploadingTarget(null);
      }
    },
    [assets, selectedAssetId, setAssetReferenceImage, notify],
  );

  const handleCreateCustomSlot = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newSlotName.trim();
    if (!cleanName) {
      notify('请输入自定义槽位名称', 'error');
      return;
    }
    addCustomAsset({
      name: cleanName,
      category: newSlotCategory,
      psdFolder: newSlotFolder.trim() || '普通转',
      viewModes: newSlotViewModes.length > 0 ? newSlotViewModes : [viewMode],
    });
    setNewSlotName('');
    setAddFormOpen(false);
    notify(`已新增自定义槽位「${cleanName}」`, 'success');
  };

  // 页面级 Ctrl+V 粘贴上传
  useEffect(() => {
    if (!shellActive) return;
    const onPaste = (e: ClipboardEvent) => {
      if (isInputLikeElement(e.target) || isInputLikeElement(document.activeElement)) return;
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'));
      const rawFile = imgItem?.getAsFile();
      if (!rawFile) return;
      const ext = (rawFile.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('+xml', '');
      const namedFile = rawFile.name
        ? rawFile
        : new File([rawFile], `clipboard-${Date.now()}.${ext}`, { type: rawFile.type || 'image/png' });
      if (!isSupportedSlotsImageFile(namedFile)) return;
      e.preventDefault();
      void handleUploadAssetImage(namedFile);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [shellActive, handleUploadAssetImage]);

  return (
    <div
      aria-hidden={!shellActive}
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[var(--color-surface)] text-[var(--color-on-surface)] pt-16 md:pt-[4.25rem]"
    >
      {/* 右上角轻量状态 Toast */}
      <AnimatePresence>
        {toast ? (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className={cn(
              'pointer-events-none fixed right-6 top-20 z-[130] rounded-xl border px-3.5 py-2 text-xs font-medium shadow-lg backdrop-blur-md',
              toast.level === 'error'
                ? 'border-red-500/50 bg-red-950/90 text-red-100'
                : toast.level === 'success'
                  ? 'border-[var(--color-primary)]/50 bg-[var(--color-surface-container-high)]/95 text-[var(--color-primary)]'
                  : 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-high)]/95 text-[var(--color-on-surface)]',
            )}
          >
            {toast.text}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* 平台 UI 贴图配置弹窗 */}
      <SlotsHudConfigModal
        open={hudModalOpen}
        onClose={() => setHudModalOpen(false)}
        onNotify={notify}
      />

      {/* 顶部模式与安全区工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-low)] px-4 py-2 md:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center rounded-md bg-[var(--color-primary)]/15 px-2 py-0.5 text-[11px] font-semibold text-[var(--color-primary)]">
              Slots 1960×1200
            </span>
            <input
              type="text"
              aria-label="Slots 工程名称"
              value={projectTitle}
              onChange={(e) => setProjectMeta({ projectTitle: e.target.value })}
              className="w-40 rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold tracking-tight text-[var(--color-on-surface)] outline-none hover:border-[var(--color-outline-variant)]/40 focus:border-[var(--color-primary)] focus:bg-[var(--color-surface-container-lowest)]"
            />
          </div>

          <div
            className="flex items-center gap-0.5 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-0.5"
            role="group"
            aria-label="舞台显示模式"
          >
            <button
              type="button"
              onClick={() => setStageDisplayMode('board')}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors',
                stageDisplayMode === 'board'
                  ? 'bg-[var(--color-surface-container-high)] text-[var(--color-primary)]'
                  : 'text-[var(--color-on-surface)]/65 hover:text-[var(--color-on-surface)]',
              )}
            >
              <Monitor className="h-3 w-3" />
              机台视口
            </button>
            <button
              type="button"
              onClick={() => setStageDisplayMode('symbol_matrix')}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors',
                stageDisplayMode === 'symbol_matrix'
                  ? 'bg-[var(--color-surface-container-high)] text-[var(--color-primary)]'
                  : 'text-[var(--color-on-surface)]/65 hover:text-[var(--color-on-surface)]',
              )}
            >
              <LayoutGrid className="h-3 w-3" />
              5×3 符号对照
            </button>
          </div>

          <div
            className="flex items-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-0.5"
            role="tablist"
            aria-label="Slots 视图模式"
          >
            {VIEW_MODES.map((mode) => {
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setViewMode(mode);
                    if (stageDisplayMode !== 'board') setStageDisplayMode('board');
                  }}
                  className={cn(
                    'rounded-lg px-2 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary-fixed)]'
                      : 'text-[var(--color-on-surface)]/70 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]',
                  )}
                >
                  {SLOTS_VIEW_MODE_LABELS[mode]}
                </button>
              );
            })}
          </div>

          <select
            aria-label="布局预设"
            value={layoutPreset}
            onChange={(e) => setLayoutPreset(e.target.value as SlotsLayoutPreset)}
            className="rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-xs text-[var(--color-on-surface)] outline-none focus:border-[var(--color-primary)]"
          >
            {LAYOUT_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {SLOTS_LAYOUT_PRESET_LABELS[preset]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {HUD_MASK_KINDS.map((kind) => {
            const active = activeHudMasks.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => toggleHudMask(kind)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'border-[var(--color-primary)]/60 bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                    : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70 hover:text-[var(--color-on-surface)]',
                )}
              >
                <ShieldAlert className="h-3 w-3" />
                {SLOTS_HUD_MASK_LABELS[kind]}
              </button>
            );
          })}

          <button
            type="button"
            aria-pressed={showLayoutGuides}
            onClick={() => setShowLayoutGuides(!showLayoutGuides)}
            className={cn(
              'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              showLayoutGuides
                ? 'border-[var(--color-secondary)]/50 bg-[var(--color-secondary)]/12 text-[var(--color-secondary)]'
                : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70',
            )}
          >
            <Grid className="h-3 w-3" />
            辅助线
          </button>

          {/* 黑白明度检查 */}
          <button
            type="button"
            aria-pressed={grayscaleCheck}
            onClick={toggleGrayscaleCheck}
            className={cn(
              'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              grayscaleCheck
                ? 'border-white/50 bg-zinc-700 text-white'
                : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70 hover:text-[var(--color-on-surface)]',
            )}
            title="一键切换舞台黑白明度检查，对比主次层级与背景退让关系"
          >
            <Contrast className="h-3 w-3" />
            黑白检查
          </button>

          {/* 平台 UI 配置弹窗按钮 */}
          <button
            type="button"
            onClick={() => setHudModalOpen(true)}
            className={cn(
              'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              hudAssets.showRealHud
                ? 'border-[var(--color-tertiary)]/50 bg-[var(--color-tertiary)]/12 text-[var(--color-tertiary)]'
                : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70',
            )}
            title="配置真实 iPad / iPhone 上下平台 UI 贴图"
          >
            <MonitorSmartphone className="h-3 w-3" />
            平台 UI ({hudAssets.showRealHud ? '真实UI' : '斜线框'})
          </button>

          {/* 导出 PSD（带下拉参数选项） */}
          <div ref={psdMenuRef} className="relative flex items-center">
            <button
              type="button"
              disabled={exportingKind !== null}
              onClick={() => void handleExport('psd')}
              className="inline-flex items-center gap-1 rounded-l-lg bg-[var(--color-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--color-on-primary-fixed)] transition-opacity hover:opacity-95 disabled:opacity-55"
              title="导出标准商业分层 PSD"
            >
              {exportingKind === 'psd' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Layers className="h-3 w-3" />
              )}
              导出 PSD
            </button>
            <button
              type="button"
              aria-label="PSD 导出选项"
              onClick={() => setPsdMenuOpen((v) => !v)}
              className="inline-flex items-center rounded-r-lg border-l border-black/20 bg-[var(--color-primary)] px-1.5 py-1 text-[var(--color-on-primary-fixed)] hover:opacity-95"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>

            {psdMenuOpen ? (
              <div className="absolute right-0 top-full z-[110] mt-1.5 w-60 rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] p-2.5 text-xs shadow-xl">
                <div className="mb-2 text-[11px] font-semibold text-[var(--color-on-surface)]/80">
                  商业 PSD 导出设置
                </div>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--color-surface-container-high)]/60">
                  <span>背景出血 2300×1360</span>
                  <input
                    type="checkbox"
                    checked={exportOptions.includeBgBleed}
                    onChange={(e) =>
                      setExportOptions((prev) => ({ ...prev, includeBgBleed: e.target.checked }))
                    }
                    className="accent-[var(--color-primary)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--color-surface-container-high)]/60">
                  <span>附带 ipad / iphone UI 组</span>
                  <input
                    type="checkbox"
                    checked={exportOptions.includeHudGroups}
                    onChange={(e) =>
                      setExportOptions((prev) => ({
                        ...prev,
                        includeHudGroups: e.target.checked,
                      }))
                    }
                    className="accent-[var(--color-primary)]"
                  />
                </label>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            disabled={exportingKind !== null}
            onClick={() => void handleExport('zip')}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2.5 py-1 text-[11px] font-medium text-[var(--color-on-surface)] transition-colors hover:border-[var(--color-primary)] disabled:opacity-55"
            title="导出全量切图 ZIP 与 manifest"
          >
            {exportingKind === 'zip' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <FileArchive className="h-3 w-3" />
            )}
            导出 ZIP
          </button>

          {/* 工程 JSON 备份导出/导入 */}
          <div ref={backupMenuRef} className="relative">
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportJsonFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => setBackupMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[11px] font-medium text-[var(--color-on-surface)]/85 hover:border-[var(--color-primary)]"
              title="保存工程快照 JSON 或从本地 JSON 恢复"
            >
              <Download className="h-3 w-3" />
              工程备份
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>

            {backupMenuOpen ? (
              <div className="absolute right-0 top-full z-[110] mt-1.5 w-44 rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] p-1.5 text-xs shadow-xl">
                <button
                  type="button"
                  onClick={handleExportJsonBackup}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--color-surface-container-high)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                  导出 JSON 工程
                </button>
                <button
                  type="button"
                  onClick={() => jsonInputRef.current?.click()}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--color-surface-container-high)]"
                >
                  <Upload className="h-3.5 w-3.5 text-[var(--color-secondary)]" />
                  导入 JSON 恢复
                </button>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => {
              resetWorkspace();
              notify('已重置为默认 Slots 机台清单', 'info');
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[11px] text-[var(--color-on-surface)]/70 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]"
            title="重置工程默认清单"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
        </div>
      </div>

      {/* 三栏主工作区 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左栏：6 大类资产清单树 */}
        <aside className="flex w-[286px] shrink-0 flex-col border-r border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-low)]">
          <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/30 px-3.5 py-2.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-on-surface)]">
              <Layers className="h-3.5 w-3.5 text-[var(--color-primary)]" />
              机台资产清单
            </span>
            <span className="rounded-full bg-[var(--color-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-on-surface)]/80">
              {filledCount} / {assets.length} 已填充
            </span>
          </div>

          {/* 快捷新增槽位与按转轮重排符号 */}
          <div className="flex items-center gap-1.5 border-b border-[var(--color-outline-variant)]/25 px-3 py-2">
            <button
              type="button"
              onClick={() => setAddFormOpen((v) => !v)}
              className={cn(
                'inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                addFormOpen
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                  : 'border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/85 hover:border-[var(--color-primary)]',
              )}
            >
              <Plus className="h-3 w-3" />
              新增槽位
            </button>
            <button
              type="button"
              onClick={() => {
                reflowSymbolsToLayout();
                notify(`已按「${SLOTS_LAYOUT_PRESET_LABELS[layoutPreset]}」重排 1×1 符号位置`, 'success');
              }}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[11px] font-medium text-[var(--color-on-surface)]/85 hover:border-[var(--color-secondary)]"
              title="按当前所选转轮布局自动排列所有 1×1 符号坐标"
            >
              <LayoutGrid className="h-3 w-3" />
              按转轮重排符号
            </button>
          </div>

          {/* 行内新增自定义槽位表单 */}
          {addFormOpen ? (
            <form
              onSubmit={handleCreateCustomSlot}
              className="space-y-2 border-b border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container-lowest)] p-3 text-xs"
            >
              <input
                type="text"
                placeholder="输入新槽位名称（如：收集宝箱 / Wild 2）"
                value={newSlotName}
                onChange={(e) => setNewSlotName(e.target.value)}
                className="w-full rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-primary)]"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={newSlotCategory}
                  onChange={(e) => {
                    const cat = e.target.value as SlotsAssetCategory;
                    setNewSlotCategory(cat);
                    const hint =
                      SLOTS_ASSET_CATEGORIES.find((c) => c.id === cat)?.psdFolderHint.split('/')[0].trim() ||
                      '普通转';
                    setNewSlotFolder(hint);
                  }}
                  className="rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2 py-1 text-[11px] outline-none"
                >
                  {SLOTS_ASSET_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="PSD 文件夹"
                  value={newSlotFolder}
                  onChange={(e) => setNewSlotFolder(e.target.value)}
                  className="rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2 py-1 text-[11px] outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {VIEW_MODES.map((vm) => {
                  const checked = newSlotViewModes.includes(vm);
                  return (
                    <label
                      key={vm}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--color-outline-variant)]/40 px-1.5 py-0.5 text-[10px]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setNewSlotViewModes((prev) =>
                            e.target.checked
                              ? [...prev, vm]
                              : prev.filter((item) => item !== vm),
                          )
                        }
                        className="accent-[var(--color-primary)]"
                      />
                      {SLOTS_VIEW_MODE_LABELS[vm]}
                    </label>
                  );
                })}
              </div>
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => setAddFormOpen(false)}
                  className="rounded-lg px-2 py-1 text-[11px] text-[var(--color-on-surface)]/70 hover:bg-[var(--color-surface-container-high)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[var(--color-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--color-on-primary-fixed)]"
                >
                  创建槽位
                </button>
              </div>
            </form>
          ) : null}

          <div className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
            {groupedAssets.map((group) => (
              <div key={group.id} className="space-y-1">
                <div className="flex items-center justify-between px-1.5 py-1 text-[11px] font-semibold text-[var(--color-on-surface)]/60">
                  <span>{group.label}</span>
                  <span className="inline-flex items-center gap-1 text-[10px] opacity-80">
                    <Folder className="h-2.5 w-2.5" />
                    {group.psdFolderHint}
                  </span>
                </div>

                <div className="space-y-1">
                  {group.items.map((item) => {
                    const isSelected = selectedAsset?.id === item.id;
                    const inCurrentView = item.viewModes.includes(viewMode);
                    const thumbUrl = resolveSlotsAssetImage(
                      item,
                      isSelected ? selectedVariantId : undefined,
                    );

                    return (
                      <div
                        key={item.id}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-xl border px-2 py-1.5 transition-all',
                          isSelected
                            ? 'border-[var(--color-primary)]/65 bg-[var(--color-primary)]/12 text-[var(--color-on-surface)]'
                            : 'border-transparent bg-[var(--color-surface-container-lowest)]/60 text-[var(--color-on-surface)]/85 hover:border-[var(--color-outline-variant)]/40 hover:bg-[var(--color-surface-container-high)]/60',
                          !inCurrentView && 'opacity-55',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => selectAsset(item.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <div
                            style={MINI_CHECKER_STYLE}
                            className="h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--color-outline-variant)]/40"
                          >
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt={item.name}
                                className="h-full w-full object-contain"
                              />
                            ) : null}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              <span className="truncate text-xs font-medium">{item.name}</span>
                              {item.isCustom ? (
                                <span className="shrink-0 rounded bg-[var(--color-secondary)]/18 px-1 py-0.2 text-[9px] text-[var(--color-secondary)]">
                                  自定义
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[var(--color-on-surface)]/55">
                              <span>{item.aspectRatio}</span>
                              <span>·</span>
                              <span>{item.psdFolder}</span>
                              {item.variants.length > 0 ? (
                                <>
                                  <span>·</span>
                                  <span>{item.variants.length} 变体</span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {item.status === 'generating' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--color-primary)]" />
                          ) : item.status === 'error' ? (
                            <AlertCircle className="h-3.5 w-3.5 text-red-400" />
                          ) : item.approved ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                          ) : null}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleAssetVisible(item.id);
                            }}
                            className="rounded-md p-1 text-[var(--color-on-surface)]/55 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]"
                            title={item.visible ? '点击隐藏该图层' : '点击显示该图层'}
                          >
                            {item.visible ? (
                              <Eye className="h-3.5 w-3.5" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5 opacity-60" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* 中栏：1960×1200 高精舞台 / 5×3 符号实机对照 */}
        <SlotsStageCanvas
          onUploadFile={handleUploadAssetImage}
          uploading={uploadingTarget === 'asset'}
        />

        {/* 右栏：精修控制台 */}
        <SlotsAssetInspector
          onUploadAssetImage={handleUploadAssetImage}
          onUploadSceneAnchor={handleUploadSceneAnchor}
          onUploadIconAnchor={handleUploadIconAnchor}
          onUploadReferenceImage={handleUploadReferenceImage}
          uploadingTarget={uploadingTarget}
          resolution={nb3Resolution}
          onChangeResolution={setNb3Resolution}
          thinkingLevel={nb3ThinkingLevel}
          onChangeThinkingLevel={setNb3ThinkingLevel}
          onGenerate={handleGenerateSelected}
          onCancelGenerate={handleCancelSelected}
          onDeriveGold={handleDeriveGold}
          onConvertFsMood={handleConvertFsMood}
          onCutout={() => void handlePostTool('cutout')}
          onUpscale={() => void handlePostTool('upscale')}
          baseBgHasImage={baseBgHasImage}
        />
      </div>
    </div>
  );
});
