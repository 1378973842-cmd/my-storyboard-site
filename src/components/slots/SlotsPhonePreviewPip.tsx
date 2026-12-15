import React, { memo, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronDown, ChevronUp, Smartphone, X } from 'lucide-react';
import { SLOTS_CANVAS_SPEC, SLOTS_HUD_MASKS } from '../../constants/slotsSpecs';
import { resolveSlotsAssetImage, useSlotsStore } from '../../store/useSlotsStore';
import { cn } from '../../lib/utils';
import type { SlotsRect } from '../../types/slots';

function toPercentBox(rect: SlotsRect): React.CSSProperties {
  return {
    left: `${((rect.x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`,
    top: `${((rect.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`,
    width: `${((rect.width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`,
    height: `${((rect.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`,
  };
}

/**
 * 手机小屏实机缩略预览窗（宽 340px，按 iPhone 实机可见区间 y: 149~1050即 1960×901 等比缩放）
 */
export const SlotsPhonePreviewPip = memo(function SlotsPhonePreviewPip() {
  const viewMode = useSlotsStore((s) => s.viewMode);
  const grayscaleCheck = useSlotsStore((s) => s.grayscaleCheck);
  const hudAssets = useSlotsStore((s) => s.hudAssets);
  const assets = useSlotsStore((s) => s.assets);
  const selectedAssetId = useSlotsStore((s) => s.selectedAssetId);
  const selectedVariantId = useSlotsStore((s) => s.selectedVariantId);
  const togglePhonePreview = useSlotsStore((s) => s.togglePhonePreview);

  const [collapsed, setCollapsed] = useState(false);
  const [hudFailed, setHudFailed] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  useEffect(() => {
    setHudFailed((p) => ({ ...p, top: false }));
  }, [hudAssets.topBarUrl]);

  useEffect(() => {
    setHudFailed((p) => ({ ...p, bottom: false }));
  }, [hudAssets.bottomBarUrl]);

  const visibleLayers = useMemo(() => {
    return assets
      .filter((asset) => asset.visible && asset.viewModes.includes(viewMode))
      .map((asset) => {
        const url = resolveSlotsAssetImage(
          asset,
          asset.id === selectedAssetId ? selectedVariantId : undefined,
        );
        return { asset, url };
      })
      .filter((entry): entry is { asset: typeof entry.asset; url: string } => Boolean(entry.url))
      .sort((a, b) => (a.asset.zIndex ?? 0) - (b.asset.zIndex ?? 0));
  }, [assets, viewMode, selectedAssetId, selectedVariantId]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 16, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 16, scale: 0.96 }}
      className="absolute bottom-3 right-3 z-[85] w-[340px] overflow-hidden rounded-2xl border border-[var(--color-outline-variant)]/55 bg-[var(--color-surface-container-low)]/95 shadow-2xl backdrop-blur-md"
    >
      {/* 顶栏 */}
      <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/35 px-3 py-1.5 text-[11px]">
        <span className="flex items-center gap-1.5 font-semibold text-[var(--color-on-surface)]">
          <Smartphone className="h-3.5 w-3.5 text-[var(--color-primary)]" />
          iPhone 实机缩略 340px
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="rounded p-0.5 text-[var(--color-on-surface)]/65 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]"
            title={collapsed ? '展开小窗' : '收起小窗'}
          >
            {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={togglePhonePreview}
            className="rounded p-0.5 text-[var(--color-on-surface)]/65 hover:bg-red-500/15 hover:text-red-400"
            title="关闭手机实机缩略窗"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 1960×901 实机裁剪视口 */}
      {!collapsed ? (
        <div className="p-2">
          <div className="relative aspect-[1960/901] w-full overflow-hidden rounded-xl border border-white/15 bg-[#0b0d12]">
            {/* 映射 1960×1200 到 y:149..1050 裁剪框内 */}
            <div
              style={{
                top: `${((-149 / 901) * 100).toFixed(4)}%`,
                height: `${((1200 / 901) * 100).toFixed(4)}%`,
                width: '100%',
              }}
              className="absolute left-0"
            >
              <div
                className="absolute inset-0 isolate"
                style={grayscaleCheck ? { filter: 'grayscale(100%)' } : undefined}
              >
                {visibleLayers.map(({ asset, url }) => {
                  const isBg = asset.category === 'bg';
                  return (
                    <div
                      key={asset.id}
                      style={{
                        ...toPercentBox(asset.targetBounds),
                        zIndex: asset.zIndex,
                      }}
                      className="absolute overflow-hidden"
                    >
                      <img
                        src={url}
                        alt={asset.name}
                        draggable={false}
                        className={cn('h-full w-full', isBg ? 'object-cover' : 'object-contain')}
                      />
                    </div>
                  );
                })}
              </div>

              {/* 叠加 iPhone 上下平台 UI 栏 */}
              <div className="pointer-events-none absolute inset-0 z-[70]">
                {hudAssets.topBarUrl && !hudFailed.top ? (
                  <img
                    src={hudAssets.topBarUrl}
                    alt="iPhone 顶部栏"
                    onError={() => setHudFailed((p) => ({ ...p, top: true }))}
                    style={toPercentBox(SLOTS_HUD_MASKS.iphone.top)}
                    className="absolute object-fill"
                  />
                ) : (
                  <div
                    style={toPercentBox(SLOTS_HUD_MASKS.iphone.top)}
                    className="absolute flex items-center justify-center border-b border-white/15 bg-black/55 text-[8px] font-medium text-white/65"
                  >
                    iPhone 顶部 HUD (1960×98)
                  </div>
                )}

                {hudAssets.bottomBarUrl && !hudFailed.bottom ? (
                  <img
                    src={hudAssets.bottomBarUrl}
                    alt="iPhone 底部栏"
                    onError={() => setHudFailed((p) => ({ ...p, bottom: true }))}
                    style={toPercentBox(SLOTS_HUD_MASKS.iphone.bottom)}
                    className="absolute object-fill"
                  />
                ) : (
                  <div
                    style={toPercentBox(SLOTS_HUD_MASKS.iphone.bottom)}
                    className="absolute flex items-center justify-center border-t border-white/15 bg-black/55 text-[8px] font-medium text-white/65"
                  >
                    iPhone 底部 Spin HUD (1960×149)
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="mt-1 flex items-center justify-between px-0.5 text-[10px] text-[var(--color-on-surface)]/55">
            <span>可见视口 1960×901 (y:149~1050)</span>
            <span>{grayscaleCheck ? '黑白明度同步' : '原色实机'}</span>
          </div>
        </div>
      ) : null}
    </motion.div>
  );
});
