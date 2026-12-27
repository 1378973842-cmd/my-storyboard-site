import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'child_process';
import { writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveBuildVersion() {
  try {
    const count = execSync('git rev-list --count HEAD', { encoding: 'utf8', cwd: __dirname }).trim();
    return count ? `v1.0.${count}` : `v1.0.${Date.now()}`;
  } catch {
    return `v1.0.${Date.now()}`;
  }
}

function resolveGitRevision() {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8', cwd: __dirname }).trim();
  } catch {
    return '';
  }
}

function emitVersionJsonPlugin() {
  return {
    name: 'emit-version-json',
    writeBundle(options) {
      const outDir = options.dir || path.join(__dirname, 'dist');
      const payload = {
        version: resolveBuildVersion(),
        revision: resolveGitRevision(),
        builtAt: new Date().toISOString(),
      };
      writeFileSync(path.join(outDir, 'version.json'), `${JSON.stringify(payload)}\n`, 'utf8');
    },
  };
}

export default defineConfig(({ mode }) => {
  loadEnv(mode, '.', '');
  /** 与 Express（server.ts）的 process.env.PORT 一致，便于 middleware 模式下 HMR/资源 URL 指向当前页端口 */
  const devHttpPort = Number(process.env.PORT) || 3005;
  return {
    plugins: [react(), tailwindcss(), emitVersionJsonPlugin()],
    define: {},
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    optimizeDeps: {
      exclude: ['@huggingface/transformers'],
    },
    build: {
      chunkSizeWarningLimit: 2500,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normId = id.replace(/\\/g, '/');
            // Keep the home model picker independent of the lazy canvas-engine chunk.
            if (normId.endsWith('/src/lib/selectMenu.ts')) return 'select-menu';
            if (normId.includes('vite/preload-helper') || normId.includes('commonjsHelpers')) {
              return 'vendor-react';
            }
            if (normId.includes('/node_modules/')) {
              // TimelineSpec uses UUID v5. Keep the home page's UUID v4 import out of canvas-engine.
              if (normId.includes('/node_modules/uuid/')) return 'vendor-uuid';
              if (/\/node_modules\/(react|react-dom|scheduler|zustand|use-sync-external-store)\//.test(normId)) {
                return 'vendor-react';
              }
              if (/\/node_modules\/(three|@react-three\/|three-stdlib|troika-|maath|camera-controls|meshline|suspend-react|its-fine|react-use-measure)\//.test(normId)) {
                return 'vendor-three';
              }
              if (/\/node_modules\/(motion|motion-dom|motion-utils|framer-motion)\//.test(normId)) {
                return 'vendor-motion';
              }
              if (/\/node_modules\/lucide-react\//.test(normId)) {
                return 'vendor-icons';
              }
              if (/\/node_modules\/(ag-psd|jszip)\//.test(normId)) {
                return 'vendor-media-io';
              }
              return undefined;
            }
            if (
              normId.includes('/src/lib/infiniteCanvas/canvasEngine.js')
              || normId.includes('/src/lib/infiniteCanvas/layerGroupNode.ts')
              || normId.includes('/src/lib/infiniteCanvas/boxRepaintBlendMatch.js')
              || normId.includes('/src/lib/infiniteCanvas/canvasGateCollections.js')
            ) {
              return 'canvas-engine';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      origin: `http://localhost:${devHttpPort}`,
      hmr:
        process.env.DISABLE_HMR === 'true'
          ? false
          : { host: 'localhost', port: 24679 },
      /** 画布 JSON 存于 data/，保存/删除时不触发整页 reload */
      watch: {
        ignored: [
          '**/data/**',
          '**/uploads/**',
          '**/public/uploads/**',
          '**/*.tmp*',
          '**/*.sqlite*',
        ],
      },
      /** 无限画布 API 仍走原版 FastAPI（默认 canvas_source 启动在 3000） */
      proxy: {
        '/api': {
          target: process.env.CANVAS_API_ORIGIN || 'http://127.0.0.1:3000',
          changeOrigin: true,
        },
        /**
         * 素材/图层拆分结果是站内真实文件（/uploads/layers/...，登录 Cookie + 同源签名控制）。
         * 独立跑 vite dev 时若不代理，会被 SPA 回退成 index.html → <img> 裂图 / canvas 拿不到像素。
         * 本项目平时用 `npm run dev`（Express 挂 vite middleware，同端口），此代理仅作兜底。
         */
        '/uploads': {
          target: `http://127.0.0.1:${devHttpPort}`,
          changeOrigin: false,
        },
      },
    },
  };
});
