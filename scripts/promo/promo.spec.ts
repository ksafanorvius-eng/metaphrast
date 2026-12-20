/**
 * Ролики для Instagram Reels (docs/steps/promo-reels.md): вертикальный кадр 1080×1920, ~21 с, ru и kk.
 *
 * Как витрина (scripts/showcase), перевод делает настоящая модель: нужен сервер с Hy-MT3-7B (SHOWCASE_SERVER,
 * SHOWCASE_MODEL). Здесь только съёмка: кадры сцен и их длительности → bench-out/promo/<язык>/scenes.json.
 * Склейка с музыкой — scripts/promo/assemble.mjs (npm run promo делает оба шага).
 *
 * Сцены привязаны к музыке (bench-out/promo/music.wav, вариант 2 из Maestro): бит вступает на 11,1 с —
 * в этот момент начинаются субтитры; следующий сильный удар — 16,6 с, начало финала.
 */
import { chromium, test, type Browser } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startMockServer, type MockServer } from '../../tests/mock-server/server.ts';
import {
  checkServer,
  openSession,
  prepareExtension,
  record,
  settled,
  sleep,
  waitFor,
  waitTranslated,
  type Session,
  type TimedFrame,
} from '../showcase/shared.ts';

const DIST = fileURLToPath(new URL('../../dist', import.meta.url));
const EXTENSION = fileURLToPath(new URL('../../bench-out/promo/ext', import.meta.url));
const SERVER = process.env.SHOWCASE_SERVER ?? 'http://localhost:1234/v1';
const MODEL = process.env.SHOWCASE_MODEL ?? 'hy-mt3-7b';
const OUT = 'bench-out/promo';

/** Кадр Reels. Сверху (~220 px) и снизу (~320 px) интерфейс Instagram, справа внизу — кнопки. */
const FRAME = { width: 1080, height: 1920 };
const WINDOW = { left: 80, top: 600, width: 920, height: 1020, bar: 60 };
/** Страница внутри окна: CSS-пиксели при deviceScaleFactor 2. */
const SCALE = 2;
const VIEW = { width: WINDOW.width / SCALE, height: (WINDOW.height - WINDOW.bar) / SCALE };

/** Длительности сцен, мс: переходы — на ударах музыки (11,1 с и 16,6 с). */
const TIMING = { intro: 2600, article: 8500, subtitles: 5500, end: 4900 };

const SITES: Record<string, string> = {
  'https://fieldnotes.blog/quiet-return-of-the-desk-computer': 'article.html',
  'https://streamline.video/watch': 'watch.html',
};
const ARTICLE = 'https://fieldnotes.blog/quiet-return-of-the-desk-computer';
const VIDEO = 'https://streamline.video/watch?v=showcase1';

interface Texts {
  tagline: string;
  article: [string, string];
  subtitles: [string, string];
  end: { title: string; lines: string[]; cta: string };
}

/** Титры. Казахские стоит проверить носителю языка. */
const TEXTS: Record<'ru' | 'kk', Texts> = {
  ru: {
    tagline: 'Переводчик сайтов, который работает на вашем компьютере',
    article: ['Английская статья — сразу на русском', 'Переводит нейросеть на вашей видеокарте. Текст не уходит в интернет.'],
    subtitles: ['Субтитры к видео — второй строкой', 'Перевод готов заранее: смотрите без пауз.'],
    end: {
      title: 'Бесплатно и с открытым кодом',
      lines: ['Chrome и Edge', 'LM Studio · Ollama · llama.cpp'],
      cta: 'Ссылка в профиле',
    },
  },
  kk: {
    tagline: 'Сайттарды өз компьютеріңізде аударатын аудармашы',
    article: ['Ағылшынша мақала — бірден қазақша', 'Аударманы бейнекартаңыздағы нейрожелі жасайды. Мәтін интернетке жіберілмейді.'],
    subtitles: ['Бейнеге субтитр — екінші жолда', 'Аударма алдын ала дайын: кідіріссіз көріңіз.'],
    end: {
      title: 'Тегін, ашық бастапқы кодпен',
      lines: ['Chrome және Edge', 'LM Studio · Ollama · llama.cpp'],
      cta: 'Сілтеме профильде',
    },
  },
};

const REPO = 'github.com/ksafanorvius-eng/metaphrast';

let pages: MockServer;
let composer: Browser;

test.beforeAll(async () => {
  await prepareExtension(DIST, EXTENSION);
  await checkServer(SERVER, MODEL);
  pages = await startMockServer(0);
  composer = await chromium.launch({ channel: 'chromium' });
});

test.afterAll(async () => {
  await composer?.close();
  await pages?.close();
});

function open(address: string, settings: Record<string, unknown>): Promise<Session> {
  return openSession(address, {
    extension: EXTENSION,
    pages,
    sites: SITES,
    server: SERVER,
    model: MODEL,
    viewport: VIEW,
    deviceScaleFactor: SCALE,
    settings: { uiLanguage: 'ru', ...settings },
  });
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const BASE_CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; width: ${FRAME.width}px; height: ${FRAME.height}px; overflow: hidden; position: relative;
    background: linear-gradient(160deg, #e6eeff, #f6f8fc 50%, #fdf1e8); color: #152038;
    font-family: 'Segoe UI', system-ui, sans-serif; }`;

async function shoot(html: string, path: string): Promise<void> {
  const page = await composer.newPage({ viewport: FRAME });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>${html}</body></html>`, {
    waitUntil: 'load',
  });
  await page.screenshot({ path });
  await page.close();
}

/** Фон сцены: титр сверху и «окно браузера»; страница накладывается в окно при склейке (x, y из scenes.json). */
async function background(title: string, subtitle: string, url: string, path: string, dark = false): Promise<void> {
  const icon = dataUrl(await readFile('icons/icon-48.png'));
  const c = dark ? { bar: '#24262d', pill: '#33363f', pillText: '#c4c8d2' } : { bar: '#eef0f4', pill: '#ffffff', pillText: '#3c4454' };
  await shoot(
    `<style>
      .cap { position: absolute; left: 80px; right: 80px; top: 250px; }
      .t { font-size: 62px; font-weight: 750; line-height: 1.12; letter-spacing: -.015em; }
      .s { font-size: 34px; line-height: 1.3; color: #4a5670; margin-top: 18px; }
      .win { position: absolute; left: ${WINDOW.left}px; top: ${WINDOW.top}px; width: ${WINDOW.width}px; height: ${WINDOW.height}px;
        border-radius: 22px; overflow: hidden; background: ${dark ? '#0f0f12' : '#fff'};
        box-shadow: 0 36px 90px rgba(16, 32, 72, .30), 0 0 0 2px rgba(0,0,0,.06); }
      .bar { height: ${WINDOW.bar}px; background: ${c.bar}; display: flex; align-items: center; gap: 12px; padding: 0 20px; }
      .dot { width: 18px; height: 18px; border-radius: 50%; }
      .url { flex: 1; margin: 0 16px; height: 38px; border-radius: 19px; background: ${c.pill}; color: ${c.pillText};
        font-size: 21px; line-height: 38px; padding: 0 20px; white-space: nowrap; overflow: hidden; }
      .icon { width: 30px; height: 30px; }
    </style>
    <div class="cap"><div class="t">${escapeHtml(title)}</div><div class="s">${escapeHtml(subtitle)}</div></div>
    <div class="win"><div class="bar">
      <span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span>
      <span class="dot" style="background:#28c840"></span>
      <span class="url">${escapeHtml(url)}</span><img class="icon" src="${icon}">
    </div></div>`,
    path,
  );
}

/** Заставка и финал: значок, название, текст по центру. */
async function card(lines: string, path: string): Promise<void> {
  const icon = dataUrl(await readFile('icons/icon-128.png'));
  await shoot(
    `<style>
      .c { position: absolute; left: 90px; right: 90px; top: 0; bottom: 0; display: flex; flex-direction: column;
        align-items: center; justify-content: center; text-align: center; padding-bottom: 80px; }
      .logo { width: 200px; height: 200px; border-radius: 44px; box-shadow: 0 30px 70px rgba(16, 32, 72, .25); }
      .name { font-size: 96px; font-weight: 800; letter-spacing: -.03em; margin-top: 48px; }
      .tag { font-size: 46px; line-height: 1.25; color: #33405c; margin-top: 26px; }
      .line { font-size: 38px; color: #4a5670; margin-top: 14px; }
      .cta { margin-top: 56px; font-size: 44px; font-weight: 700; color: #fff; background: #2a64d8; padding: 22px 48px;
        border-radius: 999px; box-shadow: 0 16px 40px rgba(42, 100, 216, .35); }
      .repo { font-size: 30px; color: #4a5670; margin-top: 30px; }
    </style>
    <div class="c"><img class="logo" src="${icon}">${lines}</div>`,
    path,
  );
}

interface FramePart {
  file: string;
  ms: number;
}

/**
 * Длительности кадров, чтобы уложить запись в targetMs: одинаковые кадры подряд сливаются, пауза (модель
 * переводит то, чего не видно) — не дольше maxStillMs, затем всё равномерно сжимается или растягивается.
 */
function fit(frames: TimedFrame[], targetMs: number, maxStillMs: number): { png: Buffer; ms: number }[] {
  const kept = frames.filter((f, i) => i === 0 || !f.png.equals(frames[i - 1]!.png));
  const raw = kept.map((f, i) => {
    const next = kept[i + 1];
    return { png: f.png, ms: next ? Math.min(next.at - f.at, maxStillMs) : maxStillMs };
  });
  const total = raw.reduce((sum, f) => sum + f.ms, 0);
  return raw.map((f) => ({ png: f.png, ms: (f.ms * targetMs) / total }));
}

async function saveFrames(dir: string, name: string, frames: { png: Buffer; ms: number }[]): Promise<FramePart[]> {
  const parts: FramePart[] = [];
  for (const [i, frame] of frames.entries()) {
    const file = `${name}-${String(i).padStart(4, '0')}.png`;
    await writeFile(`${dir}/${file}`, frame.png);
    parts.push({ file, ms: frame.ms });
  }
  return parts;
}

/** Сцена 2: статья переводится на месте оригинала, затем страница прокручивается вниз. */
async function articleScene(lang: 'ru' | 'kk', dir: string): Promise<FramePart[]> {
  const s = await open(ARTICLE, { targetLang: lang });
  await sleep(1000);
  const before = await record(s.page, async () => true, 0);
  await s.send({ type: 'start', tabId: s.tabId });
  let finished = false;
  const translating = record(s.page, async () => finished, 0);
  await waitTranslated(s);
  finished = true;
  const during = await translating;
  // Прокрутка вниз: переведена вся страница, не только видимая часть.
  await s.page.mouse.move(VIEW.width / 2, VIEW.height / 2);
  let scrolled = false;
  const scrolling = (async () => {
    for (let i = 0; i < 10; i++) {
      await s.page.mouse.wheel(0, 70);
      await sleep(110);
    }
    await sleep(500);
    scrolled = true;
  })();
  const tail = await record(s.page, async () => scrolled, 0);
  await scrolling;
  await s.context.close();
  // 1,2 с оригинала, перевод — ~4,8 с, прокрутка и пауза — остальное.
  const scrollMs = TIMING.article - 1200 - 4800;
  return saveFrames(dir, 'article', [
    { png: before[before.length - 1]!.png, ms: 1200 },
    ...fit(during, 4800, 500),
    ...fit(tail, scrollMs, 400),
  ]);
}

/** Сцена 3: видео с переводом второй строкой; три реплики подряд. */
async function subtitlesScene(lang: 'ru' | 'kk', dir: string): Promise<FramePart[]> {
  const s = await open(VIDEO, { targetLang: lang, subtitleScale: 130 });
  // Плеер страницы рассчитан на широкий экран: в вертикальном кадре — по ширине окна и почти во всю высоту.
  await s.page.addStyleTag({
    content: `header { padding: 10px 14px; } header .search { display: none; } main { padding: 12px 14px; }
      #movie_player { width: ${VIEW.width - 28}px; height: ${VIEW.height - 170}px; }`,
  });
  await s.send({ type: 'subtitles', tabId: s.tabId, action: 'start' });
  await waitFor(async () => (await s.progress())?.subtitles?.state === 'done', 180_000, 'перевод дорожки');
  const shots: { png: Buffer; ms: number }[] = [];
  const cues = [3.5, 11.5, 19.5];
  for (const seconds of cues) {
    await s.page.evaluate((sec) => (window as unknown as { __seek: (sec: number) => Promise<void> }).__seek(sec), seconds);
    await settled(() => s.page.locator('lmt-subtitles .translation').innerText(), 'строка перевода', 800);
    await sleep(300);
    shots.push({ png: await s.page.screenshot(), ms: TIMING.subtitles / cues.length });
  }
  await s.context.close();
  return saveFrames(dir, 'subtitles', shots);
}

for (const lang of ['ru', 'kk'] as const) {
  test(`ролик ${lang}`, async () => {
    const t = TEXTS[lang];
    const dir = `${OUT}/${lang}`;
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });

    await card(`<div class="name">Metaphrast</div><div class="tag">${escapeHtml(t.tagline)}</div>`, `${dir}/intro.png`);
    await background(t.article[0], t.article[1], ARTICLE.replace(/^https:\/\//, ''), `${dir}/article-bg.png`);
    await background(t.subtitles[0], t.subtitles[1], VIDEO.replace(/^https:\/\//, ''), `${dir}/subtitles-bg.png`, true);
    await card(
      `<div class="name">Metaphrast</div><div class="tag">${escapeHtml(t.end.title)}</div>` +
        t.end.lines.map((line) => `<div class="line">${escapeHtml(line)}</div>`).join('') +
        `<div class="cta">${escapeHtml(t.end.cta)}</div><div class="repo">${REPO}</div>`,
      `${dir}/end.png`,
    );

    const article = await articleScene(lang, dir);
    const subtitles = await subtitlesScene(lang, dir);
    const window = { x: WINDOW.left, y: WINDOW.top + WINDOW.bar, width: WINDOW.width, height: WINDOW.height - WINDOW.bar };
    const scenes = [
      { kind: 'still', image: 'intro.png', ms: TIMING.intro },
      { kind: 'frames', background: 'article-bg.png', window, frames: article },
      { kind: 'frames', background: 'subtitles-bg.png', window, frames: subtitles },
      { kind: 'still', image: 'end.png', ms: TIMING.end },
    ];
    await writeFile(`${dir}/scenes.json`, JSON.stringify({ frame: FRAME, scenes }, null, 2));
  });
}

