/**
 * Английский интерфейс (ROADMAP шаг 11, часть В): язык — «как в браузере», Chromium в тестах английский.
 * На экране — ни одной русской надписи; язык можно сменить в настройках.
 */
import type { Page } from '@playwright/test';
import { expect, test, waitFor, type Harness } from './extension.ts';

test.use({ uiLang: 'auto' });

const CYRILLIC = /[А-Яа-яЁё]/;

/** Видимый текст страницы и подписи (title, placeholder, aria-label) видимых элементов — то, что видит человек. */
async function visibleText(page: Page, skip = ''): Promise<string[]> {
  return page.evaluate((skipSelector) => {
    const out: string[] = [];
    const visible = (el: Element): boolean => (el as HTMLElement).offsetParent !== null || el.tagName === 'BODY';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement!;
      if (!node.nodeValue?.trim() || el.closest('script, style, select') || (skipSelector && el.closest(skipSelector))) continue;
      if (visible(el)) out.push(node.nodeValue.trim());
    }
    for (const el of document.body.querySelectorAll('[title], [placeholder], [aria-label]')) {
      if (!visible(el) || (skipSelector && el.closest(skipSelector))) continue;
      for (const attr of ['title', 'placeholder', 'aria-label']) {
        const value = el.getAttribute(attr);
        if (value) out.push(`${attr}: ${value}`);
      }
    }
    // У выпадающих списков — выбранное значение.
    for (const select of document.querySelectorAll('select')) {
      if (visible(select) && !(skipSelector && select.closest(skipSelector))) out.push(select.selectedOptions[0]?.text ?? '');
    }
    return out;
  }, skip);
}

function russian(texts: string[]): string[] {
  return texts.filter((text) => CYRILLIC.test(text));
}

async function extensionPage(harness: Harness, path: string): Promise<Page> {
  const extensionId = new URL((await harness.sw()).url()).host;
  const page = await harness.context.newPage();
  await harness.page.bringToFront();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}

test('попап по-английски: надписи, язык страницы, ход перевода', async ({ harness }) => {
  const popup = await extensionPage(harness, 'popup.html');
  await expect(popup.locator('#status-text')).toContainText('Connected');
  await expect(popup.locator('#translate')).toHaveText('Translate page');
  await expect(popup.locator('#page-lang')).toHaveText('English');
  await expect(popup.locator('#target-lang option[value="kk"]')).toHaveText('Kazakh (Cyrillic)');
  expect(await popup.evaluate(() => document.documentElement.lang)).toBe('en');
  expect(russian(await visibleText(popup))).toEqual([]);

  await popup.locator('#translate').click();
  await expect(popup.locator('#progress')).toContainText(/^Done in 0:\d\d · \d+ blocks?\./, { timeout: 30_000 });
  await expect(popup.locator('#show-original')).toHaveText('Show original');
  expect(russian(await visibleText(popup))).toEqual([]);
});

test('настройки по-английски: все разделы; ошибка адреса — тоже', async ({ harness }) => {
  const options = await extensionPage(harness, 'options.html');
  await expect(options.locator('#check-result')).toContainText('Connected');
  for (const section of ['general', 'translation', 'sites', 'glossary', 'youtube', 'assistant', 'learn', 'keys', 'advanced']) {
    await options.evaluate((h) => (location.hash = h), `#${section}`);
    await expect(options.locator(`#section-${section}`)).toBeVisible();
    // Список встроенного глоссария «ИИ и разработка» — данные: русские переводы терминов.
    expect(russian(await visibleText(options, '#preset-list')), section).toEqual([]);
  }
  await expect(options.locator('nav a[aria-current="page"]')).toHaveText('Advanced');

  await options.evaluate(() => (location.hash = '#general'));
  await options.locator('#server-url').fill('not a url');
  await options.locator('#server-url').press('Enter');
  await expect(options.locator('#check-result')).toHaveText('Invalid server address. Example: http://localhost:1234/v1');
});

test('язык интерфейса меняется в настройках: страница перезагружается на новом языке', async ({ harness }) => {
  const options = await extensionPage(harness, 'options.html');
  await expect(options.locator('nav a[aria-current="page"]')).toHaveText('General');
  await options.locator('#ui-language').selectOption('ru');
  await expect(options.locator('nav a[aria-current="page"]')).toHaveText('Основное');
  await expect(options.locator('#ui-language')).toHaveValue('ru');
  await options.locator('#ui-language').selectOption('auto');
  await expect(options.locator('nav a[aria-current="page"]')).toHaveText('General');
});

test('боковая панель по-английски', async ({ harness }) => {
  const panel = await extensionPage(harness, `sidepanel.html?tabId=${harness.tabId}`);
  await expect(panel.locator('#summary')).toHaveText('Summarize page');
  expect(russian(await visibleText(panel))).toEqual([]);
  await panel.locator('#tab-words').click();
  await expect(panel.locator('#words-list')).toContainText('No words yet');
  expect(russian(await visibleText(panel))).toEqual([]);
  // Ответ модели — по-русски (язык перевода), а подпись задачи — по-английски.
  await panel.locator('#tab-assistant').click();
  await panel.locator('#summary').click();
  await expect(panel.locator('#history .entry .q').last()).toHaveText('Page summary');
});

test.describe('на странице', () => {
  test.use({ fixture: 'input.html' });

  test('подсказка в поле ввода — по-английски', async ({ harness }) => {
    const { page, send, tabId } = harness;
    await page.locator('#password').fill('secret');
    await page.bringToFront();
    await send({ type: 'translate-input', tabId });
    await expect(page.locator('lmt-toast')).toContainText('Put the cursor into an input field');
  });
});

test('ошибка сервера — по-английски', async ({ harness }) => {
  const { server, send, tabId, progress } = harness;
  server.config.fail500 = 100;
  await send({ type: 'start', tabId });
  await waitFor(async () => {
    const p = await progress();
    return p !== null && p.total > 0 && p.pending === 0;
  }, 30_000, 'перевод с ошибками');
  const popup = await extensionPage(harness, 'popup.html');
  await expect(popup.locator('#error')).toContainText('The server returned error 500');
});
