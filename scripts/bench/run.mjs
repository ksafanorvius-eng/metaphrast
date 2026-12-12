// Собирает scripts/bench/benchmark.ts для Node и запускает его с теми же аргументами.
// Запуск: npm run bench -- --model hy-mt3-7b [--batch 1000,2000] [--temp 0.2,0.7] ...
import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';

const outfile = 'node_modules/.cache/lmt-bench/benchmark.mjs';
await esbuild.build({
  entryPoints: ['scripts/bench/benchmark.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Ядро (@lm-translate/core — исходники TS по ссылке workspace) собирается внутрь, внешние — только пакеты npm.
  external: ['jsdom'],
  define: { __BUILD_ID__: '"bench"' },
  logLevel: 'warning',
});
const { status } = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(status ?? 1);
