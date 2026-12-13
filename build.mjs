// Сборка расширения в dist/. Запуск: node build.mjs [--watch]
import * as esbuild from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { watch as fsWatch } from 'node:fs';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

/** Статические файлы: откуда → куда (внутри dist/). */
const staticFiles = [
  ['manifest.json', 'manifest.json'],
  ['src/popup/popup.html', 'popup.html'],
  ['src/options/options.html', 'options.html'],
  ['src/sidepanel/sidepanel.html', 'sidepanel.html'],
  ['src/content/styles.css', 'content.css'],
];

async function copyStatic() {
  await mkdir(outdir, { recursive: true });
  await Promise.all(staticFiles.map(([from, to]) => copyFile(from, `${outdir}/${to}`)));
}

/**
 * Номер сборки — одинаковый во всех файлах. Popup сверяет его с service worker: если после
 * `npm run build` расширение не перезагрузили (⟳ в chrome://extensions), service worker остаётся старым,
 * а popup и content script Chrome читает с диска уже новые.
 */
const buildId = Date.now().toString(36);

/** @type {esbuild.BuildOptions} */
const common = {
  outdir,
  bundle: true,
  target: 'chrome120',
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
  define: { __BUILD_ID__: JSON.stringify(buildId) },
};

/** Модули расширения (service worker с type: module, popup, options). */
const esmBuild = {
  ...common,
  entryPoints: {
    background: 'src/background/service-worker.ts',
    popup: 'src/popup/popup.ts',
    options: 'src/options/options.ts',
    sidepanel: 'src/sidepanel/sidepanel.ts',
  },
  format: 'esm',
};

/**
 * Content script внедряется через executeScript, ESM там нельзя — собираем в IIFE.
 * youtube-hook — перехват субтитров YouTube в контексте страницы (MAIN world), тоже IIFE.
 */
const contentBuild = {
  ...common,
  entryPoints: { content: 'src/content/content.ts', 'youtube-hook': 'src/youtube/page-hook.ts' },
  format: 'iife',
};

if (!watch) await rm(outdir, { recursive: true, force: true });
await copyStatic();

if (watch) {
  for (const options of [esmBuild, contentBuild]) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  }
  for (const [from] of staticFiles) {
    fsWatch(from, () => copyStatic().then(() => console.log(`[static] ${from} скопирован`)));
  }
  console.log('Слежение за изменениями… (Ctrl+C для выхода)');
} else {
  await Promise.all([esbuild.build(esmBuild), esbuild.build(contentBuild)]);
}
