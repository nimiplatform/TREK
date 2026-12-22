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

const PRUNED_BUNDLE_PATHS = [
  'help-media',
  'registerSW.js',
  'sw-push.js',
  'sw.js',
  'service-worker.js',
  'shell-guard.js',
  '404.html',
  '__nimi',
];

/**
 * Strips heavy self-hosted help walkthrough media (~98 MiB), Service Worker
 * files, 404.html, and reserved `__nimi` paths from the built bundle so both
 * Desktop managed-web and Hosted Web stay compact and ship zero Service Workers.
 */
function pruneBundleAssetsPlugin(outDirRef) {
  const prune = (targetDir) => {
    if (!targetDir || !existsSync(targetDir)) return;
    for (const rel of PRUNED_BUNDLE_PATHS) {
      const full = path.join(targetDir, rel);
      if (existsSync(full)) {
        rmSync(full, { recursive: true, force: true });
      }
    }
  };

  return {
    name: 'trek-prune-bundle-assets',
    apply: 'build',
    enforce: 'post',
    writeBundle(options) {
      prune(options?.dir || outDirRef.current);
    },
    closeBundle() {
      prune(outDirRef.current);
    },
  };
}

/**
 * Ensures Hosted Web SPA `index.html` references public root assets via `/`
 * rather than `./` so direct navigation/reloads on deep routes (`/trips/1`)
 * never attempt to fetch `/trips/theme-boot.js` or `/trips/icons/...`.
 */
function webReleaseIndexPathsPlugin(enabled) {
  return {
    name: 'trek-web-release-index-paths',
    apply: 'build',
    transformIndexHtml(html) {
      if (!enabled) return html;
      return html
        .replace(/src=(["'])\.\/theme-boot\.js\1/g, 'src=$1/theme-boot.js$1')
        .replace(/href=(["'])\.\/icons\//g, 'href=$1/icons/');
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === 'web-release';
  const isWebCarrier = mode === 'web' || isWebRelease || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(__dirname, isWebCarrier ? 'dist-web' : 'dist/renderer');
  const outDirRef = { current: outDir };
  const pluginEnv = {};
  if (isWebCarrier) {
    pluginEnv.NIMI_APP_CARRIER = 'web';
  }

  return {
    root: clientRoot,
    base: isWebRelease ? '/' : './',
    define: {
      __TREK_UI_VERSION__: JSON.stringify(UI_VERSION),
    },
    plugins: [
      nimiAppVitePlugin({
        root: __dirname,
        ...(isWebRelease ? { release: true } : {}),
        ...(Object.keys(pluginEnv).length > 0 ? { env: pluginEnv } : {}),
      }),
      react(),
      webReleaseIndexPathsPlugin(isWebRelease),
      pruneBundleAssetsPlugin(outDirRef),
    ],
    resolve: {
      alias: [plyrSpriteAlias],
    },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      minify: true,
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
