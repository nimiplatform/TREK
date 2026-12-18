import { readFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import { plyrSpriteAlias } from './client/plyrSpriteAlias.js';
import { ICON_CHUNK } from './client/iconChunk.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, 'client');
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));
const UI_VERSION = pkg.version;

/**
 * Strips heavy self-hosted help walkthrough media (~98 MiB) and Service Worker
 * files from the built bundle so Desktop managed-web stays cleanly below the
 * 64 MiB / 10,000-entry ceiling and ships zero Service Workers.
 */
function pruneBundleAssetsPlugin(outDirRef) {
  return {
    name: 'trek-prune-bundle-assets',
    apply: 'build',
    closeBundle() {
      const targetDir = outDirRef.current;
      if (!targetDir || !existsSync(targetDir)) return;
      for (const rel of ['help-media', 'registerSW.js', 'sw-push.js', 'shell-guard.js']) {
        const full = path.join(targetDir, rel);
        if (existsSync(full)) {
          rmSync(full, { recursive: true, force: true });
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWebCarrier = process.env.NIMI_APP_CARRIER === 'web' || mode === 'web-release';
  const outDir = path.resolve(__dirname, isWebCarrier ? 'dist-web' : 'dist/renderer');
  const outDirRef = { current: outDir };

  return {
    root: clientRoot,
    base: './',
    define: {
      __TREK_UI_VERSION__: JSON.stringify(UI_VERSION),
    },
    plugins: [
      nimiAppVitePlugin({ root: __dirname }),
      react(),
      pruneBundleAssetsPlugin(outDirRef),
    ],
    resolve: {
      alias: [plyrSpriteAlias],
    },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: false,
      modulePreload: { polyfill: true },
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                priority: 40,
                tags: ['$initial'],
                test: (id) =>
                  /[\\/]node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/.test(id) &&
                  !/react-dom[\\/](server|static)|react-dom-server/.test(id),
              },
              {
                name: 'vendor-core',
                priority: 30,
                tags: ['$initial'],
                test: /[\\/]node_modules[\\/](zustand|dexie|axios|zod|dompurify|isomorphic-dompurify)[\\/]/,
              },
              ICON_CHUNK,
            ],
          },
        },
      },
    },
    optimizeDeps: {
      exclude: ['@trek/shared'],
    },
    server: {
      host: '127.0.0.1',
      port: 4432,
      strictPort: true,
      watch: {
        ignored: ['!**/shared/dist/**'],
      },
    },
  };
});
