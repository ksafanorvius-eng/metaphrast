// Сборка расширения в dist/. Запуск: node build.mjs [--watch]
import * as esbuild from 'esbuild';
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { watch as fsWatch } from 'node:fs';

const watch = process.argv.includes('--watch');
/**
 * --test: сборка для E2E-тестов в dist-test/ с маленькими тестовыми словарями (scripts/dict/test-dicts.mjs).
 * Так dist/ с настоящими словарями после тестов остаётся рабочей.
 */
const testBuild = process.argv.includes('--test');
const outdir = testBuild ? 'dist-test' : 'dist';

/** Статические файлы: откуда → куда (внутри dist/). */
const staticFiles = [
  ['manifest.json', 'manifest.json'],
  ['src/popup/popup.html', 'popup.html'],
  ['src/options/options.html', 'options.html'],
  ['src/sidepanel/sidepanel.html', 'sidepanel.html'],
  ['src/content/styles.css', 'content.css'],
  // Иконки расширения (ROADMAP шаг 10): PNG делает npm run icons из icons/*.svg.
  ...[16, 32, 48, 128].map((s) => [`icons/icon-${s}.png`, `icons/icon-${s}.png`]),
];

/**
 * Словари режима изучения (ROADMAP шаг 7): собирает `npm run dict` в data/dict/ (вне git).
 * Другая папка — переменная LMT_DICT_DIR (E2E-тесты подставляют маленькие тестовые словари).
 * Нет словарей — расширение собирается без них.
 */
const dictDir = process.env.LMT_DICT_DIR ?? (testBuild ? 'node_modules/.cache/lmt-test-dict' : 'data/dict');

async function copyDictionaries() {
  let files = [];
  try {
    files = (await readdir(dictDir)).filter((f) => f.endsWith('.dict.gz'));
  } catch {
    return;
  }
  await mkdir(`${outdir}/dict`, { recursive: true });
  await Promise.all(files.map((f) => copyFile(`${dictDir}/${f}`, `${outdir}/dict/${f}`)));
}

/**
 * dist/ui.css — общий стиль страниц расширения (ROADMAP шаг 10): токены из src/shared/ui-tokens.ts
 * (тот же источник, что у карточек на странице) и компоненты из src/shared/ui.css.
 * ui-tokens.ts Node читает сам (снятие типов), поэтому импорт — с номером сборки: в --watch берётся свежий.
 */
async function writeUiCss() {
  const { TOKENS_CSS } = await import(`./src/shared/ui-tokens.ts?${Date.now()}`);
  const components = await readFile('src/shared/ui.css', 'utf8');
  await writeFile(`${outdir}/ui.css`, `${TOKENS_CSS}\n${components}`);
}

async function copyStatic() {
  await mkdir(`${outdir}/icons`, { recursive: true });
  await Promise.all([
    ...staticFiles.map(([from, to]) => copyFile(from, `${outdir}/${to}`)),
    writeUiCss(),
    // Название, описание и горячие клавиши в манифесте — на языке браузера (ROADMAP шаг 11).
    cp('_locales', `${outdir}/_locales`, { recursive: true }),
  ]);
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
await copyDictionaries();

if (watch) {
  for (const options of [esmBuild, contentBuild]) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  }
  for (const from of [...staticFiles.map(([f]) => f), 'src/shared/ui.css', 'src/shared/ui-tokens.ts']) {
    fsWatch(from, () => copyStatic().then(() => console.log(`[static] ${from} скопирован`)));
  }
  console.log('Слежение за изменениями… (Ctrl+C для выхода)');
} else {
  await Promise.all([esbuild.build(esmBuild), esbuild.build(contentBuild)]);
}
