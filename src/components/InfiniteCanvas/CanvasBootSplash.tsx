import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { BRAND_LOGO_SRC, BRAND_NAME } from '../StudioBrand';

export const BRAND_BOOT_SPLASH_SRC = '/brand-boot-splash.mp4';

const READY_DISMISS_DELAY_MS = 120;
const MAX_SPLASH_MS = 900;
const fadeOut = { duration: 0.24, ease: [0.22, 1, 0.36, 1] as const };

/**
 * 画布开屏：portal 到 body；仅做轻量静态 Logo 过渡，画布就绪或到达短兜底超时即揭开，
 * 不再下载或阻塞等待开屏视频播完。
 */
export function CanvasBootSplash({
  visible,
  ready = false,
  onCanDismiss,
}: {
  visible: boolean;
  ready?: boolean;
  onCanDismiss: () => void;
}) {
  const dismissedRef = useRef(false);
  const onCanDismissRef = useRef(onCanDismiss);
  onCanDismissRef.current = onCanDismiss;

  const dismiss = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onCanDismissRef.current();
  };

  useEffect(() => {
    if (!visible) {
      dismissedRef.current = false;
      return;
    }
    dismissedRef.current = false;
    const maxTimer = window.setTimeout(dismiss, MAX_SPLASH_MS);
    return () => {
      window.clearTimeout(maxTimer);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible || !ready) return;
    const readyTimer = window.setTimeout(dismiss, READY_DISMISS_DELAY_MS);
    return () => {
      window.clearTimeout(readyTimer);
    };
  }, [visible, ready]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence mode="sync">
      {visible ? (
        <motion.div
          key="canvas-boot-splash"
          className="canvas-boot-splash"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={fadeOut}
          role="status"
          aria-live="polite"
          aria-label={`${BRAND_NAME} 加载中`}
        >
          <motion.img
            src={BRAND_LOGO_SRC}
            alt=""
            width={96}
            height={96}
            draggable={false}
            className="canvas-boot-splash-logo"
            initial={{ opacity: 0.72, scale: 0.94 }}
            animate={{ opacity: [0.72, 1, 0.72], scale: [0.94, 1, 0.94] }}
            transition={{
              duration: 0.9,
              ease: [0.45, 0, 0.55, 1],
              repeat: Infinity,
            }}
          />
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
