/**
 * ROADMAP шаг 3: контекст предыдущих абзацев, стиль для сайта, поиск имён и глоссарий сайта.
 * Мок-сервер записывает промпты — по ним видно, что дошло до модели.
 */
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test, waitFor, type Harness } from './extension.ts';

const MARKERS = /<\/?\d+>|<x\d+\/>/g;
const norm = (text: string) => text.replace(MARKERS, '').replace(/\s+/g, ' ').trim();

async function translateAll({ send, tabId, progress }: Harness): Promise<void> {
  await send({ type: 'start', tabId });
  await waitFor(
    async () => {
      const p = await progress();
      return p !== null && p.total > 0 && p.pending === 0 && p.done + p.failed === p.total;
    },
    30_000,
    'перевод всей страницы',
  );
  expect((await progress())?.failed).toBe(0);
}

/** Тексты блоков страницы по порядку (меню, заголовки, абзацы) — читается до перевода. */
function pageBlocks(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('nav, h1, h2, p'), (el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()),
  );
}

/** Фон из промпта Hy-MT3: между «[Background Information]» и инструкцией. */
function backgroundOf(prompt: string): string | null {
  const match = /^\[Background Information\]\n([\s\S]*?)\n\n(?:Please|Reference)/.exec(prompt);
  return match ? match[1]! : null;
}

async function openPopup(context: BrowserContext, page: Page, extensionId: string): Promise<Page> {
  const popup = await context.newPage();
  await page.bringToFront(); // popup находит активную вкладку — тестовую страницу
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#status-text')).toContainText('Подключено');
  return popup;
}

test.describe('контекст предыдущих абзацев', () => {
  // Маленькие пачки: много границ между пачками.
  test.use({ fixture: 'fiction-en.html', extraSettings: { maxBatchTokens: 200 } });

  test('каждая пачка, кроме первой, получает абзацы, стоящие перед ней', async ({ harness }) => {
    const { page, server } = harness;
    const blocks = await pageBlocks(page);
    await translateAll(harness);
    const requests = server.requests.filter((r) => !r.prompt.includes('[Translation Tasks]'));
    expect(requests.length).toBeGreaterThan(3);

    let checked = 0;
    for (const request of requests) {
      const first = norm(request.input.split('\n%%\n')[0]!);
      const index = blocks.indexOf(first);
      expect(index, `блок «${first.slice(0, 40)}» есть в фикстуре`).toBeGreaterThanOrEqual(0);
      const background = backgroundOf(request.prompt);
      // Ближайший абзац (не меню и не заголовок) перед пачкой — последний абзац контекста.
      const previous = blocks.slice(0, index).filter((text) => (text.match(/\p{L}/gu)?.length ?? 0) >= 40);
      if (previous.length === 0) {
        expect(background).toBeNull();
        continue;
      }
      expect(background, `контекст пачки «${first.slice(0, 40)}»`).not.toBeNull();
      expect(background!.split('\n\n').at(-1)).toBe(previous.at(-1));
      checked++;
    }
    expect(checked).toBeGreaterThan(2);
    await expect(page.locator('#p3')).toContainText('[RU] "You are tired," he said');
  });
});

test.describe('контекст выключен в настройках', () => {
  test.use({ fixture: 'fiction-en.html', extraSettings: { maxBatchTokens: 200, useContext: false } });

  test('запросы без контекста', async ({ harness }) => {
    await translateAll(harness);
    expect(harness.server.requests.length).toBeGreaterThan(3);
    expect(harness.server.requests.some((r) => r.prompt.includes('[Background Information]'))).toBe(false);
  });
});

test.describe('стиль перевода', () => {
  test.use({ fixture: 'fiction-en.html' });

  test('стиль выбирается в popup для сайта и доходит до промпта', async ({ harness }) => {
    const { context, page, server, sw } = harness;
    const extensionId = new URL((await sw()).url()).host;
    const popup = await openPopup(context, page, extensionId);
    await expect(popup.locator('#style-host')).toHaveText('localhost');
    await expect(popup.locator('#style')).toHaveValue('normal');
    await popup.locator('#style').selectOption('literary');
    await waitFor(
      async () =>
        (await (await sw()).evaluate(async () => (await chrome.storage.sync.get('siteStyles'))['siteStyles'])) !== undefined,
      5_000,
      'стиль сохранён',
    );
    const saved = await (await sw()).evaluate(async () => (await chrome.storage.sync.get('siteStyles'))['siteStyles']);
    expect(saved).toEqual({ localhost: 'literary' });

    await translateAll(harness);
    const prompts = server.requests.map((r) => r.prompt);
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) expect(prompt).toContain('the translation style must strictly conform to [literary translation');

    // Popup помнит выбор для сайта.
    const again = await openPopup(context, page, extensionId);
    await expect(again.locator('#style')).toHaveValue('literary');
  });
});

test.describe('глоссарий сайта', () => {
  test.use({ fixture: 'fiction-en.html' });

  test('«Найти имена и термины» → черновик в настройках → «Сохранить» → термины в промпте только на этом сайте', async ({
    harness,
  }) => {
    const { context, page, server, sw } = harness;
    const extensionId = new URL((await sw()).url()).host;
    // Глоссарий другого сайта не должен влиять на эту страницу.
    await (await sw()).evaluate(() =>
      chrome.storage.local.set({ 'glossary:site:example.com': [{ source: 'Tobin', target: 'ЧУЖОЙ' }] }),
    );

    const popup = await openPopup(context, page, extensionId);
    const optionsOpened = context.waitForEvent('page', { predicate: (p) => p.url().includes('options.html#glossary=') });
    await popup.locator('#find-terms').click();
    const options = await optionsOpened;
    expect(server.requests.some((r) => r.prompt.includes('[Translation Tasks]'))).toBe(true);

    await expect(options.locator('#glossary-select')).toHaveValue('localhost');
    const fresh = options.locator('.g-row.g-new');
    await expect(fresh.first()).toBeVisible();
    const sources = await fresh.locator('[data-role=source]').evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
    expect(sources).toContain('Mara Quill');
    expect(sources).toContain('Kestrel Bay');
    // Поправить перевод имени и сохранить.
    const mara = fresh.nth(sources.indexOf('Mara Quill'));
    await mara.locator('[data-role=target]').fill('Мара Квилл');
    await options.locator('#save').click();
    await expect(options.locator('#saved')).toBeVisible();

    const stored = await (await sw()).evaluate(async () => {
      const local = await chrome.storage.local.get(['glossary:site:localhost', 'glossary']);
      const draft = await chrome.storage.session.get('glossary-draft:localhost');
      return { site: local['glossary:site:localhost'], common: local['glossary'], draft: draft['glossary-draft:localhost'] };
    });
    expect(stored.site).toContainEqual({ source: 'Mara Quill', target: 'Мара Квилл' });
    expect(stored.common).toEqual([]);
    expect(stored.draft).toBeUndefined();

    // Перевод страницы: термины сайта в промпте и в переводе, глоссарий другого сайта — нет.
    const before = server.requests.length;
    await translateAll(harness);
    const prompts = server.requests.slice(before).map((r) => r.prompt);
    expect(prompts.some((p) => p.includes('Mara Quill translates to Мара Квилл'))).toBe(true);
    expect(prompts.some((p) => p.includes('ЧУЖОЙ'))).toBe(false);
    await expect(page.locator('#p1')).toContainText('Мара Квилл');

    // Повторное открытие настроек: черновика больше нет, глоссарий сайта в списке.
    await options.reload();
    await expect(options.locator('#glossary-select')).toHaveValue('localhost');
    await expect(options.locator('.g-row.g-new')).toHaveCount(0);
    await expect(options.locator('#glossary-select option[value="example.com"]')).toHaveCount(1);
  });

  test('popup показывает ход и итог поиска, «Отменить поиск» доступно', async ({ harness }) => {
    const { context, page, server, sw } = harness;
    server.config.chunkDelayMs = 200; // поиск идёт дольше, чтобы увидеть ход
    const extensionId = new URL((await sw()).url()).host;
    const popup = await openPopup(context, page, extensionId);
    await popup.locator('#find-terms').click();
    await expect(popup.locator('#find-terms')).toHaveText('Отменить поиск');
    await expect(popup.locator('#terms-status')).toContainText('Ищу имена');
    await popup.locator('#find-terms').click();
    await expect(popup.locator('#find-terms')).toHaveText('Найти имена и термины');
    await waitFor(() => server.active().length === 0, 5_000, 'запрос поиска оборван');
  });
});
