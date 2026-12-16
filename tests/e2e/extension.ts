/**
 * Фикстуры Playwright: Chromium с распакованным расширением из dist/ и фейковый сервер модели.
 * Перед запуском нужна сборка в dist-test/: `npm run test:e2e` делает её сам.
 */
import { test as base, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { startMockServer, type MockServer } from '../mock-server/server.ts';
import type { ProgressMessage, RequestMessage } from '../../src/shared/messages.ts';
import type { TranslationProgress } from '../../src/shared/types.ts';

/** Сборка для тестов (npm run test:e2e): тестовые словари, dist/ не трогается. */
const EXTENSION = fileURLToPath(new URL('../../dist-test', import.meta.url));

export interface Harness {
  context: BrowserContext;
  server: MockServer;
  sw: () => Promise<Worker>;
  /** Тестовая страница, открытая с фейкового сервера (localhost есть в host_permissions). */
  page: Page;
  tabId: number;
  /** Команда в service worker от имени страницы расширения — как из popup. */
  send: (message: RequestMessage) => Promise<unknown>;
  progress: () => Promise<TranslationProgress | null>;
}

export interface HarnessOptions {
  cacheEnabled: boolean;
  /** Страница из tests/fixtures, которую открывает тест. */
  fixture: string;
  /** Дополнительные настройки в chrome.storage.sync до открытия страницы. */
  extraSettings: Record<string, unknown>;
  /**
   * Глоссарий в chrome.storage.local: термин → перевод.
   * Объект, а не массив: массив в test.use Playwright принял бы за пару «значение, опции».
   */
  glossary: Record<string, string>;
  /**
   * Язык интерфейса расширения (ROADMAP шаг 11): ru — старые тесты проверяют русские надписи;
   * auto — по языку браузера (Chromium в тестах — английский).
   */
  uiLang: string;
}

export const test = base.extend<{ harness: Harness } & HarnessOptions>({
  cacheEnabled: [false, { option: true }],
  fixture: ['article.html', { option: true }],
  extraSettings: [{}, { option: true }],
  glossary: [{}, { option: true }],
  uiLang: ['ru', { option: true }],
  harness: async ({ cacheEnabled, fixture, extraSettings, glossary, uiLang }, use) => {
    // Куски по 64 символа: в Windows таймер не короче ~15 мс, мелкие куски растягивают тест.
    const server = await startMockServer(0, { chunkDelayMs: 5, chunkSize: 64 });
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
    });
    const sw = async (): Promise<Worker> => context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const extensionId = new URL((await sw()).url()).host;
    await (await sw()).evaluate(
      async ({ serverUrl, cacheEnabled, extraSettings, glossary, uiLang }) => {
        await chrome.storage.sync.set({
          serverUrl,
          model: '',
          profile: '',
          cacheEnabled,
          targetLang: 'ru',
          uiLanguage: uiLang,
          ...extraSettings,
        });
        await chrome.storage.local.set({ glossary });
      },
      {
        serverUrl: `${server.url}/v1`,
        cacheEnabled,
        extraSettings,
        uiLang,
        glossary: Object.entries(glossary).map(([source, target]) => ({ source, target })),
      },
    );

    const page = await context.newPage();
    await page.goto(`${server.url}/fixtures/${fixture}`);

    // «Пульт»: страница расширения, из которой шлём команды так же, как popup.
    const control = await context.newPage();
    await control.goto(`chrome-extension://${extensionId}/options.html`);
    const tabId = await control.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id ?? -1, page.url());

    const send = (message: RequestMessage) => control.evaluate((m) => chrome.runtime.sendMessage(m), message);
    const progress = async () =>
      ((await send({ type: 'get-progress', tabId })) as ProgressMessage | undefined)?.progress ?? null;

    await use({ context, server, sw, page, tabId, send, progress });
    await context.close();
    await server.close();
  },
});

export { expect } from '@playwright/test';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Ждёт условие, опрашивая каждые 50 мс. */
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000, what = 'условие'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(50);
  }
  throw new Error(`Не дождались: ${what}`);
}
