/**
 * Витрина проекта (ROADMAP шаг 11, часть Е): снимки 1280×800 для README и магазинов и демо-гифка.
 *
 * В отличие от ui-shots, перевод делает настоящая модель: нужен запущенный сервер с Hy-MT3-7B
 * (по умолчанию LM Studio, http://localhost:1234/v1; SHOWCASE_SERVER и SHOWCASE_MODEL — другой адрес и модель).
 * Расширение — обычная сборка из dist/ (npm run showcase собирает её сам) со словарями из data/dict.
 * Страницы — tests/fixtures/showcase/ (тексты вымышленные), их отдаёт мок-сервер; модель он не заменяет.
 * Браузер видит их по вымышленным адресам (fieldnotes.blog…): запросы перехватывает Playwright, а копия сборки
 * в bench-out/showcase/ext получает доступ ко всем сайтам — как после разрешения в настройках. Иначе в попапе
 * и на снимках был бы «localhost».
 *
 * Результат: docs/images/*.png и docs/images/demo.gif (нужен ffmpeg в PATH или в FFMPEG).
 * Черновые файлы (копия сборки, кадры гифки) — bench-out/showcase/.
 */
import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startMockServer, type MockServer } from '../../tests/mock-server/server.ts';
import type { ProgressMessage, RequestMessage } from '../../src/shared/messages.ts';
import type { TranslationProgress } from '../../src/shared/types.ts';

const DIST = fileURLToPath(new URL('../../dist', import.meta.url));
const EXTENSION = fileURLToPath(new URL('../../bench-out/showcase/ext', import.meta.url));
const SERVER = process.env.SHOWCASE_SERVER ?? 'http://localhost:1234/v1';
const MODEL = process.env.SHOWCASE_MODEL ?? 'hy-mt3-7b';
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const OUT = 'docs/images';
const DRAFT = 'bench-out/showcase';

/** Кадр 1280×800 (размер снимков Chrome Web Store), в нём «окно браузера» с панелью адреса. */
const FRAME = { width: 1280, height: 800 };
const WINDOW = { left: 80, top: 128, width: 1120, height: 644, bar: 36 };
/** Видимая часть страницы внутри окна. */
const VIEW = { width: WINDOW.width, height: WINDOW.height - WINDOW.bar };
const PANEL_WIDTH = 380;
const POPUP_WIDTH = 340;

/** Вымышленные адреса страниц витрины → файлы из tests/fixtures/showcase. */
const SITES: Record<string, string> = {
  'https://fieldnotes.blog/quiet-return-of-the-desk-computer': 'article.html',
  'https://streamline.video/watch': 'watch.html',
  'https://yasashii.example/minato-no-asa': 'japanese.html',
};
const ARTICLE = 'https://fieldnotes.blog/quiet-return-of-the-desk-computer';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error(`Не дождались: ${what}`);
}

/** Ждёт, пока текст непустой и не меняется quietMs (модель дописала ответ). */
async function settled(read: () => Promise<string>, what: string, quietMs = 2000, timeoutMs = 180_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  let since = Date.now();
  while (Date.now() < deadline) {
    const text = (await read()).trim();
    if (text !== last) {
      last = text;
      since = Date.now();
    } else if (text && Date.now() - since >= quietMs) {
      return text;
    }
    await sleep(200);
  }
  throw new Error(`Не дождались: ${what} (последнее: «${last.slice(0, 80)}»)`);
}

let pages: MockServer;
let composer: Browser;

test.beforeAll(async () => {
  if (!existsSync(`${DIST}/manifest.json`)) throw new Error('Нет сборки dist/: запустите npm run build');
  await rm(EXTENSION, { recursive: true, force: true });
  await cp(DIST, EXTENSION, { recursive: true });
  const manifest = JSON.parse(await readFile(`${EXTENSION}/manifest.json`, 'utf8')) as { host_permissions: string[] };
  manifest.host_permissions.push('<all_urls>');
  await writeFile(`${EXTENSION}/manifest.json`, JSON.stringify(manifest, null, 2));
  const models = await fetch(`${SERVER}/models`)
    .then((r) => r.json() as Promise<{ data?: { id: string }[] }>)
    .catch(() => null);
  if (!models) throw new Error(`Сервер модели не отвечает: ${SERVER}. Запустите LM Studio (или задайте SHOWCASE_SERVER).`);
  const ids = (models.data ?? []).map((m) => m.id);
  if (!ids.includes(MODEL)) throw new Error(`На сервере нет модели ${MODEL}. Есть: ${ids.join(', ')}. Задайте SHOWCASE_MODEL.`);
  pages = await startMockServer(0);
  composer = await chromium.launch({ channel: 'chromium' });
  await mkdir(OUT, { recursive: true });
  await mkdir(DRAFT, { recursive: true });
});

test.afterAll(async () => {
  await composer?.close();
  await pages?.close();
});

interface Session {
  context: BrowserContext;
  page: Page;
  extensionId: string;
  tabId: number;
  send: (message: RequestMessage) => Promise<unknown>;
  progress: () => Promise<TranslationProgress | null>;
}

async function open(
  address: string,
  { settings = {}, viewport = VIEW }: { settings?: Record<string, unknown>; viewport?: typeof VIEW } = {},
): Promise<Session> {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  await worker.evaluate(
    async (values) => {
      await chrome.storage.sync.set(values);
    },
    {
      serverUrl: SERVER,
      model: MODEL,
      profile: '',
      cacheEnabled: false,
      targetLang: 'ru',
      uiLanguage: 'en',
      ...settings,
    },
  );
  // Вымышленные адреса: страница — из tests/fixtures/showcase, остальное (дорожка субтитров) — с мок-сервера.
  await context.route(/^https:\/\/(fieldnotes\.blog|streamline\.video|yasashii\.example)\//, async (route) => {
    const url = new URL(route.request().url());
    const file = SITES[`${url.origin}${url.pathname}`];
    const response = await fetch(file ? `${pages.url}/fixtures/showcase/${file}` : `${pages.url}${url.pathname}${url.search}`);
    await route.fulfill({
      status: response.status,
      contentType: response.headers.get('content-type') ?? 'text/html; charset=utf-8',
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  const page = await context.newPage();
  await page.goto(address);
  const control = await context.newPage();
  await control.goto(`chrome-extension://${extensionId}/options.html`);
  const tabId = await control.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id ?? -1, page.url());
  const send = (message: RequestMessage) => control.evaluate((m) => chrome.runtime.sendMessage(m), message);
  const progress = async () => ((await send({ type: 'get-progress', tabId })) as ProgressMessage | undefined)?.progress ?? null;
  await page.bringToFront();
  return { context, page, extensionId, tabId, send, progress };
}

async function waitTranslated(s: Session): Promise<void> {
  let stableSince = 0;
  let lastDone = -1;
  await waitFor(
    async () => {
      const p = await s.progress();
      if (p?.lastError) throw new Error(`Ошибка перевода: ${p.lastError}`);
      const finished = !!p && p.total > 0 && p.pending === 0 && p.done + p.failed >= p.total;
      if (!finished || p.done !== lastDone) {
        lastDone = p?.done ?? -1;
        stableSince = 0;
        return false;
      }
      stableSince ||= Date.now();
      return Date.now() - stableSince > 1500;
    },
    240_000,
    'перевод страницы',
  );
}

/** Попап расширения для вкладки s.page, как он выглядит после щелчка по значку. */
async function openPopup(s: Session, dark = false): Promise<Page> {
  const popup = await s.context.newPage();
  await popup.setViewportSize({ width: POPUP_WIDTH, height: 120 });
  await popup.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await s.page.bringToFront();
  await popup.goto(`chrome-extension://${s.extensionId}/popup.html`);
  await expect(popup.locator('#status-text')).toContainText('Connected', { timeout: 30_000 });
  return popup;
}

async function selectText(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    el.scrollIntoView({ block: 'center' });
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, selector);
}

/** Щелчок мышью по первому вхождению text в элементе (не внутри <rt> — фуриганы). */
async function clickText(page: Page, selector: string, text: string): Promise<void> {
  const box = await page.evaluate(
    ({ selector, text }) => {
      const walker = document.createTreeWalker(document.querySelector(selector)!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (node.parentElement?.closest('rt')) continue;
        const at = node.data.indexOf(text);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      throw new Error(`нет текста ${text}`);
    },
    { selector, text },
  );
  await page.mouse.click(box.x, box.y);
}

const shownUrl = (s: Session) => s.page.url().replace(/^https:\/\//, '');
const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

interface Frame {
  name: string;
  title: string;
  subtitle: string;
  url: string;
  page: Buffer;
  /** Боковая панель справа в окне (страница тогда уже на её ширину). */
  panel?: Buffer;
  /** Попап под значком расширения. */
  popup?: Buffer;
  dark?: boolean;
}

/** Собирает кадр: подпись сверху, окно браузера со страницей, попап или панель. Пишет docs/images/<name>.png. */
async function compose(frame: Frame): Promise<void> {
  const icon = dataUrl(await readFile('icons/icon-32.png'));
  const dark = frame.dark === true;
  const c = dark
    ? { bg: 'linear-gradient(135deg, #10172a, #1a2238 55%, #241c2c)', title: '#f1f4fb', sub: '#a9b3c9', bar: '#24262d', pill: '#33363f', pillText: '#c4c8d2', win: '#0f0f12' }
    : { bg: 'linear-gradient(135deg, #e6eeff, #f6f8fc 55%, #fdf1e8)', title: '#152038', sub: '#4a5670', bar: '#eef0f4', pill: '#ffffff', pillText: '#3c4454', win: '#ffffff' };
  const html = `<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    body { margin: 0; width: ${FRAME.width}px; height: ${FRAME.height}px; background: ${c.bg};
      font-family: 'Segoe UI', system-ui, sans-serif; position: relative; overflow: hidden; }
    .cap { position: absolute; left: ${WINDOW.left}px; top: 34px; right: ${WINDOW.left}px; }
    .t { font-size: 31px; font-weight: 700; color: ${c.title}; letter-spacing: -.01em; }
    .s { font-size: 17px; color: ${c.sub}; margin-top: 8px; }
    .win { position: absolute; left: ${WINDOW.left}px; top: ${WINDOW.top}px; width: ${WINDOW.width}px; height: ${WINDOW.height}px;
      border-radius: 12px; overflow: hidden; background: ${c.win}; box-shadow: 0 24px 64px rgba(16, 32, 72, .28), 0 0 0 1px rgba(0,0,0,.06); }
    .bar { height: ${WINDOW.bar}px; background: ${c.bar}; display: flex; align-items: center; gap: 8px; padding: 0 12px; }
    .dot { width: 12px; height: 12px; border-radius: 50%; }
    .url { flex: 1; margin: 0 14px; height: 24px; border-radius: 12px; background: ${c.pill}; color: ${c.pillText};
      font-size: 13px; line-height: 24px; padding: 0 14px; }
    .icon { width: 18px; height: 18px; ${frame.popup ? `outline: 2px solid rgba(42,100,216,.55); outline-offset: 3px; border-radius: 3px;` : ''} }
    .body { display: flex; height: ${VIEW.height}px; }
    .body img { display: block; }
    .panel { border-left: 1px solid rgba(0,0,0,.12); }
    .popup { position: absolute; right: ${FRAME.width - WINDOW.left - WINDOW.width + 8}px; top: ${WINDOW.top + WINDOW.bar + 2}px;
      width: ${POPUP_WIDTH}px; max-height: ${FRAME.height - WINDOW.top - WINDOW.bar - 18}px; overflow: hidden;
      border-radius: 10px; box-shadow: 0 16px 40px rgba(16, 32, 72, .35), 0 0 0 1px rgba(0,0,0,.08); }
    .popup img { display: block; width: ${POPUP_WIDTH}px; }
  </style></head><body>
    <div class="cap"><div class="t">${escapeHtml(frame.title)}</div><div class="s">${escapeHtml(frame.subtitle)}</div></div>
    <div class="win">
      <div class="bar">
        <span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span>
        <span class="dot" style="background:#28c840"></span>
        <span class="url">${escapeHtml(frame.url)}</span>
        <img class="icon" src="${icon}">
      </div>
      <div class="body">
        <img src="${dataUrl(frame.page)}">
        ${frame.panel ? `<img class="panel" src="${dataUrl(frame.panel)}">` : ''}
      </div>
    </div>
    ${frame.popup ? `<div class="popup"><img src="${dataUrl(frame.popup)}"></div>` : ''}
  </body></html>`;
  const page = await composer.newPage({ viewport: FRAME });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: `${OUT}/${frame.name}.png` });
  await page.close();
}

/** Кадр гифки: снимок страницы и когда он сделан. */
interface GifFrame {
  png: Buffer;
  at: number;
}

/**
 * Снимает страницу подряд, пока until() не вернёт true, и ещё tailMs после этого.
 * Снимки, а не видео Playwright: видео в этом режиме пишется с полями и не во весь кадр.
 */
async function record(page: Page, until: () => Promise<boolean>, tailMs: number): Promise<GifFrame[]> {
  const frames: GifFrame[] = [];
  let doneAt = 0;
  while (!doneAt || Date.now() - doneAt < tailMs) {
    frames.push({ png: await page.screenshot(), at: Date.now() });
    if (!doneAt && (await until())) doneAt = Date.now();
  }
  return frames;
}

/**
 * Кадры → гифка шириной 840, ускоренная в speed раз: ожидание модели в реальном времени слишком длинное
 * для гифки, README говорит об ускорении. Длительность кадра — до следующего снимка; одинаковые кадры подряд
 * сливаются, и такая пауза (пока модель переводит то, чего не видно) длится не больше maxStillMs. Последний
 * кадр держится holdMs.
 */
async function makeGif(frames: GifFrame[], speed: number, out: string, maxStillMs = 1200, holdMs = 2500): Promise<void> {
  const dir = `${DRAFT}/gif`;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const kept = frames.filter((frame, i) => i === 0 || !frame.png.equals(frames[i - 1]!.png));
  const list: string[] = [];
  for (const [i, frame] of kept.entries()) {
    const file = `f${String(i).padStart(4, '0')}.png`;
    await writeFile(`${dir}/${file}`, frame.png);
    const next = kept[i + 1];
    const ms = next ? Math.min((next.at - frame.at) / speed, maxStillMs) : holdMs;
    list.push(`file '${file}'`, `duration ${(ms / 1000).toFixed(3)}`);
  }
  list.push(list[list.length - 2]!); // concat берёт длительность последнего кадра, только если он повторён
  await writeFile(`${dir}/frames.txt`, list.join('\n'));
  const filter =
    'fps=12,scale=840:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];' +
    '[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle';
  execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', `${dir}/frames.txt`, '-vf', filter, '-loop', '0', out]);
}

test('1. перевод страницы (и демо-гифка)', async () => {
  const s = await open(ARTICLE);
  await sleep(1000);
  const popup = await openPopup(s);
  const before = await record(s.page, async () => true, 1200);
  const clickedAt = Date.now();
  await popup.locator('#translate').click();
  let finished = false;
  const translating = record(s.page, async () => finished, 300);
  await waitTranslated(s);
  finished = true;
  const frames = [...before, ...(await translating)];
  console.log(`перевод занял ${((Date.now() - clickedAt) / 1000).toFixed(1)} с, кадров ${frames.length}`);
  // Пролистать вниз: переведена вся страница, не только видимая часть.
  await s.page.mouse.move(VIEW.width / 2, VIEW.height / 2);
  let scrolled = false;
  const scrolling = (async () => {
    for (let i = 0; i < 8; i++) {
      await s.page.mouse.wheel(0, 110);
      await sleep(90);
    }
    await sleep(700);
    scrolled = true;
  })();
  frames.push(...(await record(s.page, async () => scrolled, 0)));
  await scrolling;
  await makeGif(frames, 2, `${OUT}/demo.gif`);

  await s.page.evaluate(() => scrollTo(0, 0));
  await sleep(500);
  const popupPng = await popup.screenshot({ fullPage: true });
  const pagePng = await s.page.screenshot();
  await compose({
    name: 'translate-page',
    title: 'Translate any page with a model on your own computer',
    subtitle: 'LM Studio, Ollama or llama.cpp: the text never leaves your machine. Links and formatting stay in place.',
    url: shownUrl(s),
    page: pagePng,
    popup: popupPng,
  });
  await s.context.close();
});

test('2. перевод выделенного текста', async () => {
  const s = await open(ARTICLE);
  await selectText(s.page, 'blockquote');
  await s.send({ type: 'translate-selection', tabId: s.tabId });
  await settled(() => s.page.locator('lmt-selection-card .text').innerText(), 'перевод в карточке');
  await sleep(500);
  await compose({
    name: 'selection',
    title: 'Translate just what you selected',
    subtitle: 'Right-click or press Alt+T: the translation appears in a card next to the text.',
    url: shownUrl(s),
    page: await s.page.screenshot(),
  });
  await s.context.close();
});

test('3. помощник в боковой панели', async () => {
  const s = await open(ARTICLE, { viewport: { width: VIEW.width - PANEL_WIDTH, height: VIEW.height } });
  const panel = await s.context.newPage();
  await panel.setViewportSize({ width: PANEL_WIDTH, height: VIEW.height });
  await panel.goto(`chrome-extension://${s.extensionId}/sidepanel.html?tabId=${s.tabId}`);
  await panel.locator('#summary').click();
  const answer = panel.locator('#history .entry').last();
  await settled(() => answer.innerText(), 'пересказ страницы', 3000);
  await answer.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await sleep(300);
  await compose({
    name: 'assistant',
    title: 'Ask the page',
    subtitle: 'Summaries, questions about the text, "explain" and "who is this?" in the side panel, all by the local model.',
    url: shownUrl(s),
    page: await s.page.screenshot(),
    panel: await panel.screenshot(),
  });
  await s.context.close();
});

test('4. субтитры видео', async () => {
  const s = await open('https://streamline.video/watch?v=showcase1');
  await s.send({ type: 'subtitles', tabId: s.tabId, action: 'start' });
  await waitFor(async () => (await s.progress())?.subtitles?.state === 'done', 180_000, 'перевод дорожки');
  await s.page.evaluate(() => (window as unknown as { __seek: (sec: number) => Promise<void> }).__seek(11.5));
  await settled(() => s.page.locator('lmt-subtitles .translation').innerText(), 'строка перевода', 800);
  await sleep(500);
  await compose({
    name: 'subtitles',
    title: 'Video subtitles in two languages',
    subtitle: 'A second line in your language under the original, translated ahead and cached for the next time.',
    url: shownUrl(s),
    page: await s.page.screenshot(),
    dark: true,
  });
  await s.context.close();
});

test('5. режим изучения японского', async () => {
  const s = await open('https://yasashii.example/minato-no-asa', { settings: { targetLang: 'en' } });
  await s.send({ type: 'ruby-mode', tabId: s.tabId, on: true });
  await expect(s.page.locator('#p1 rt').first()).toBeAttached({ timeout: 30_000 });
  await s.send({ type: 'learn-mode', tabId: s.tabId, on: true });
  await sleep(500);
  await clickText(s.page, '#p1', '歩');
  const card = s.page.locator('lmt-word-card');
  await expect(card.locator('.word')).toBeVisible({ timeout: 30_000 });
  // Карточка — в shadow DOM: innerText хоста пустой.
  await settled(() => card.evaluate((el) => (el.shadowRoot ?? el).textContent ?? ''), 'разбор слова', 3000);
  await compose({
    name: 'learn',
    title: 'Learn the language while you read',
    subtitle: 'Furigana for Japanese and pinyin for Chinese. Click a word for its reading, grammar and meaning, then save it to Anki.',
    url: shownUrl(s),
    page: await s.page.screenshot(),
  });
  await s.context.close();
});

test('6. казахский: оригинал и перевод вместе', async () => {
  const s = await open(ARTICLE, { settings: { targetLang: 'kk', displayMode: 'dual' } });
  await s.send({ type: 'start', tabId: s.tabId });
  await waitTranslated(s);
  await s.page.evaluate(() => scrollTo(0, (document.querySelector('.kicker') as HTMLElement).offsetTop - 28));
  await sleep(800);
  await compose({
    name: 'kazakh',
    title: '34 languages, including Kazakh',
    subtitle: 'Show the translation in place of the original, or under it, paragraph by paragraph.',
    url: shownUrl(s),
    page: await s.page.screenshot(),
  });
  await s.context.close();
});
