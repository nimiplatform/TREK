import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const viteBin = path.resolve(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');

const result = spawnSync(
  process.execPath,
  [viteBin, 'build', '--config', path.resolve(repoRoot, 'vite.config.mjs')],
  {
    cwd: repoRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      NIMI_APP_CARRIER: 'web',
    },
  },
);

process.exit(result.status ?? 1);
