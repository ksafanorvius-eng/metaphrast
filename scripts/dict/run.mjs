// Собирает scripts/dict/build-dict.ts для Node и запускает его с теми же аргументами.
// Запуск: npm run dict [-- --offline] [-- --only ja|zh]
import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';

const outfile = 'node_modules/.cache/lmt-dict/build-dict.mjs';
await esbuild.build({
  entryPoints: ['scripts/dict/build-dict.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
});
const { status } = spawnSync(process.execPath, ['--max-old-space-size=4096', outfile, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(status ?? 1);
