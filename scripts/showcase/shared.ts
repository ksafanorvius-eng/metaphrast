/**
 * Общее для съёмки расширения с настоящей моделью: витрина (npm run showcase) и ролики (npm run promo).
 * Копия сборки с доступом ко всем сайтам, проверка сервера модели, сессия браузера с расширением,
 * ожидание перевода и съёмка страницы подряд.
 */
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import type { MockServer } from '../../tests/mock-server/server.ts';
import type { ProgressMessage, RequestMessage } from '../../src/shared/messages.ts';
import type { TranslationProgress } from '../../src/shared/types.ts';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(check: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error(`Не дождались: ${what}`);
}

/** Ждёт, пока текст непустой и не меняется quietMs (модель дописала ответ). */
export async function settled(read: () => Promise<string>, what: string, quietMs = 2000, timeoutMs = 180_000): Promise<string> {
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

/**
 * Копия сборки dist → extension с <all_urls> в host_permissions — как после разрешения «все сайты» в настройках.
 * Нужна для вымышленных адресов страниц: иначе попап и панель видят «localhost».
 */
export async function prepareExtension(dist: string, extension: string): Promise<void> {
  if (!existsSync(`${dist}/manifest.json`)) throw new Error('Нет сборки dist/: запустите npm run build');
  await rm(extension, { recursive: true, force: true });
  await cp(dist, extension, { recursive: true });
  const manifest = JSON.parse(await readFile(`${extension}/manifest.json`, 'utf8')) as { host_permissions: string[] };
  manifest.host_permissions.push('<all_urls>');
  await writeFile(`${extension}/manifest.json`, JSON.stringify(manifest, null, 2));
}

/** Сервер модели отвечает и на нём есть model; иначе — ошибка с подсказкой. */
export async function checkServer(server: string, model: string): Promise<void> {
  const models = await fetch(`${server}/models`)
    .then((r) => r.json() as Promise<{ data?: { id: string }[] }>)
    .catch(() => null);
  if (!models) throw new Error(`Сервер модели не отвечает: ${server}. Запустите LM Studio (или задайте SHOWCASE_SERVER).`);
  const ids = (models.data ?? []).map((m) => m.id);
  if (!ids.includes(model)) throw new Error(`На сервере нет модели ${model}. Есть: ${ids.join(', ')}. Задайте SHOWCASE_MODEL.`);
}

export interface Session {
  context: BrowserContext;
  page: Page;
  extensionId: string;
  tabId: number;
  send: (message: RequestMessage) => Promise<unknown>;
  progress: () => Promise<TranslationProgress | null>;
}

export interface OpenOptions {
  /** Копия сборки из prepareExtension. */
  extension: string;
  /** Мок-сервер, который отдаёт tests/fixtures (страницы и дорожки субтитров). */
  pages: MockServer;
  /** Вымышленный адрес → файл в tests/fixtures/showcase. */
  sites: Record<string, string>;
  server: string;
  model: string;
  viewport: { width: number; height: number };
  deviceScaleFactor?: number;
  settings?: Record<string, unknown>;
}

/** Браузер с расширением, настройки, страница по вымышленному адресу и вкладка управления (для сообщений в SW). */
export async function openSession(address: string, o: OpenOptions): Promise<Session> {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: o.viewport,
    ...(o.deviceScaleFactor ? { deviceScaleFactor: o.deviceScaleFactor } : {}),
    args: [`--disable-extensions-except=${o.extension}`, `--load-extension=${o.extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  await worker.evaluate(
    async (values) => {
      await chrome.storage.sync.set(values);
    },
    {
      serverUrl: o.server,
      model: o.model,
      profile: '',
      cacheEnabled: false,
      targetLang: 'ru',
      uiLanguage: 'en',
      ...o.settings,
    },
  );
  // Вымышленные адреса: страница — из tests/fixtures/showcase, остальное (дорожка субтитров) — с мок-сервера.
  const hosts = [...new Set(Object.keys(o.sites).map((url) => new URL(url).host))];
  const pattern = new RegExp(`^https://(${hosts.map((h) => h.replace(/\./g, '\\.')).join('|')})/`);
  await context.route(pattern, async (route) => {
    const url = new URL(route.request().url());
    const file = o.sites[`${url.origin}${url.pathname}`];
    const response = await fetch(file ? `${o.pages.url}/fixtures/showcase/${file}` : `${o.pages.url}${url.pathname}${url.search}`);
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

/** Ждёт конца перевода страницы: всё готово, и число готовых блоков не меняется 1,5 с. */
export async function waitTranslated(s: Session): Promise<void> {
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

/** Снимок страницы и когда он сделан. */
export interface TimedFrame {
  png: Buffer;
  at: number;
}

/**
 * Снимает страницу подряд, пока until() не вернёт true, и ещё tailMs после этого.
 * Снимки, а не видео Playwright: видео в этом режиме пишется с полями и не во весь кадр.
 */
export async function record(page: Page, until: () => Promise<boolean>, tailMs: number): Promise<TimedFrame[]> {
  const frames: TimedFrame[] = [];
  let doneAt = 0;
  while (!doneAt || Date.now() - doneAt < tailMs) {
    frames.push({ png: await page.screenshot(), at: Date.now() });
    if (!doneAt && (await until())) doneAt = Date.now();
  }
  return frames;
}
