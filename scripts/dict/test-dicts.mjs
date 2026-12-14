// Маленькие тестовые словари для E2E (npm run test:e2e): статьи из packages/core/tests/learn-fixtures.ts,
// сжатые gzip, — в node_modules/.cache/lmt-test-dict/; `node build.mjs --test` кладёт их в dist-test/dict/.
import * as esbuild from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const out = 'node_modules/.cache/lmt-test-dict';
const bundle = 'node_modules/.cache/lmt-test-dict-build/fixtures.mjs';
await esbuild.build({
  entryPoints: ['packages/core/tests/learn-fixtures.ts'],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
});
const { jaDictText, zhDictText } = await import(new URL(`../../${bundle}`, import.meta.url).href);
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/ja.dict.gz`, gzipSync(Buffer.from(jaDictText(), 'utf8')));
writeFileSync(`${out}/zh.dict.gz`, gzipSync(Buffer.from(zhDictText(), 'utf8')));
console.log(`Тестовые словари: ${out}/`);
