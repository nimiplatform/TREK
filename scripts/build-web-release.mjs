import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { packHostedWeb } from '@nimiplatform/app-tools/web/release';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(repoRoot, 'dist-web');

const archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || '';
const archivePath = archiveEnv ? path.resolve(repoRoot, archiveEnv) : '';

const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));

function resolvePackageBin(pkgName, binName) {
  const pkgJsonPath = requireFromRoot.resolve(`${pkgName}/package.json`);
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  const rel = typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.[binName];
  if (!rel) {
    throw new Error(`Unable to resolve "${binName}" CLI entry from ${pkgName}/package.json.`);
  }
  return path.resolve(path.dirname(pkgJsonPath), rel);
}

const viteEntry = resolvePackageBin('vite', 'vite');

// Defer archive packing until after Vite's post-build pruning and SPA hygiene checks.
const buildEnv = {
  ...process.env,
  NODE_ENV: 'production',
  NIMI_APP_CARRIER: 'web',
};
delete buildEnv.NIMI_WEB_ARCHIVE;

const buildResult = spawnSync(
  process.execPath,
  [viteEntry, 'build', '--config', path.join(repoRoot, 'vite.config.mjs'), '--mode', 'web-release'],
  {
    cwd: repoRoot,
    env: buildEnv,
    stdio: 'inherit',
  },
);

if (buildResult.error) {
  throw buildResult.error;
}
if (buildResult.status !== 0) {
  process.exit(buildResult.status ?? 1);
}

// Defense-in-depth cleanup for files incompatible with Hosted Web SPA hosting.
for (const excludedPath of [
  '404.html',
  'service-worker.js',
  'sw.js',
  'sw-push.js',
  'registerSW.js',
  'shell-guard.js',
  'native-handoff.js',
  'help-media',
  '__nimi',
]) {
  const fullPath = path.join(outDir, excludedPath);
  if (existsSync(fullPath)) {
    rmSync(fullPath, { recursive: true, force: true });
  }
}

const indexHtmlPath = path.join(outDir, 'index.html');
const manifestPath = path.join(outDir, 'nimi-web-bundle.json');
if (!existsSync(indexHtmlPath)) {
  throw new Error(`Hosted Web release build missing index.html in ${outDir}`);
}
if (!existsSync(manifestPath)) {
  throw new Error(`Hosted Web release build missing nimi-web-bundle.json in ${outDir}`);
}

const bundleManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const bundleVersion = bundleManifest.version;
if (typeof bundleVersion !== 'string' || !bundleVersion.trim()) {
  throw new Error('nimi-web-bundle.json is missing a valid version.');
}

const themeBoot = `_releases/${bundleVersion}/theme-boot.js`;
renameSync(path.join(outDir, 'theme-boot.js'), path.join(outDir, themeBoot));
const html = readFileSync(indexHtmlPath, 'utf8').replace('src="/theme-boot.js"', `src="/${themeBoot}"`);
writeFileSync(indexHtmlPath, html);

const requiredPaths = [
  `_releases/${bundleVersion}/assets`,
  `_releases/${bundleVersion}/app-icon.png`,
  themeBoot,
];

for (const rel of requiredPaths) {
  if (!existsSync(path.join(outDir, rel))) {
    throw new Error(`Hosted Web release build missing required runtime asset "${rel}" in ${outDir}`);
  }
}

function assertCleanHostedWebTree(rootDir, currentDir = rootDir) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    if (relPath === '404.html' || relPath === '__nimi' || relPath.startsWith('__nimi/')) {
      throw new Error(`Hosted Web release build contains forbidden path "${relPath}".`);
    }
    if (/(?:^|\/)(?:service-worker|sw|sw-push|registerSW|workbox-[^/]+)\.js$/i.test(relPath)) {
      throw new Error(`Hosted Web release build contains forbidden Service Worker file "${relPath}".`);
    }
    if (entry.isDirectory()) {
      assertCleanHostedWebTree(rootDir, fullPath);
    }
  }
}

assertCleanHostedWebTree(outDir);

if (archivePath) {
  mkdirSync(path.dirname(archivePath), { recursive: true });
  await packHostedWeb(outDir, archivePath, { root: repoRoot });
}
