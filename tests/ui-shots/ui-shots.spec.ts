/**
 * Снимки интерфейса в светлой и тёмной теме (ROADMAP шаг 10): попап до перевода, во время и после,
 * боковая панель. Запуск: npm run ui-shots, картинки — в bench-out/ui/ (в git не попадают).
 */
import type { Page } from '@playwright/test';
import { expect, sleep, test } from '../e2e/extension.ts';

const OUT = 'bench-out/ui';
const THEMES = ['light', 'dark'] as const;

async function shot(page: Page, name: string, fullPage = true): Promise<void> {
  for (const colorScheme of THEMES) {
    await page.emulateMedia({ colorScheme });
    await sleep(150);
    await page.screenshot({ path: `${OUT}/${name}-${colorScheme}.png`, fullPage });
  }
}

test('попап: до перевода, во время, после', async ({ harness }) => {
  const { context, page, server, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 340, height: 600 });
  await page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#status-text')).toContainText('Подключено');
  await shot(popup, 'popup-1-before');

  server.config.chunkDelayMs = 120;
  await popup.locator('#translate').click();
  await expect(popup.locator('#stop')).toBeVisible();
  await sleep(1500);
  await shot(popup, 'popup-2-running');

  server.config.chunkDelayMs = 0;
  await expect(popup.locator('#show-original')).toBeVisible({ timeout: 60_000 });
  await shot(popup, 'popup-3-done');
  await page.bringToFront();
  await shot(page, 'page-translated', false);
});

test('боковая панель: помощник и слова', async ({ harness }) => {
  const { context, sw, tabId } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 380, height: 700 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
  await shot(panel, 'panel-assistant');
  await panel.locator('#summary').click();
  await expect(panel.locator('#history .entry')).toHaveCount(1);
  await sleep(2500);
  await shot(panel, 'panel-answer');
  await panel.locator('#tab-words').click();
  await shot(panel, 'panel-words');
});

test('карточка перевода выделенного на странице', async ({ harness }) => {
  const { page, send, tabId } = harness;
  await page.setViewportSize({ width: 900, height: 500 });
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('p')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await send({ type: 'translate-selection', tabId });
  await expect(page.locator('lmt-selection-card .text')).toContainText('[RU]');
  await shot(page, 'page-selection-card', false);
});

test.describe('страница видео', () => {
  test.use({ fixture: 'youtube/watch.html?v=manual1' });

  test('попап: блок «Видео»', async ({ harness }) => {
    const { context, page, send, sw, tabId } = harness;
    await send({ type: 'subtitles', tabId, action: 'start' });
    const extensionId = new URL((await sw()).url()).host;
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 340, height: 700 });
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#subs-block')).toBeVisible();
    await sleep(1500);
    await shot(popup, 'popup-4-video');
  });
});

test('настройки: все разделы', async ({ harness }) => {
  const { context, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;
  // Черновик найденных имён — чтобы снять панель «Сохранить найденные».
  await (await sw()).evaluate(() =>
    chrome.storage.session.set({ 'glossary-draft:localhost': [{ source: 'Mara Quill', target: 'Мара Квилл' }] }),
  );
  const options = await context.newPage();
  await options.setViewportSize({ width: 1100, height: 720 });
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator('#check-result')).toContainText('Соединение есть');
  for (const section of ['general', 'translation', 'sites', 'youtube', 'assistant', 'learn', 'keys', 'advanced']) {
    await options.evaluate((h) => (location.hash = h), `#${section}`);
    await shot(options, `options-${section}`, false);
  }
  await options.goto(`chrome-extension://${extensionId}/options.html#glossary=localhost`);
  await expect(options.locator('#draft-bar')).toBeVisible();
  await shot(options, 'options-glossary', false);
});

test.describe('английский интерфейс', () => {
  test.use({ uiLang: 'en' });

  test('попап, настройки, панель — по-английски', async ({ harness }) => {
    const { context, page, sw, tabId } = harness;
    const extensionId = new URL((await sw()).url()).host;
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 340, height: 600 });
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#status-text')).toContainText('Connected');
    await shot(popup, 'en-popup');

    const options = await context.newPage();
    await options.setViewportSize({ width: 1100, height: 720 });
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(options.locator('#check-result')).toContainText('Connected');
    for (const section of ['general', 'translation', 'keys']) {
      await options.evaluate((h) => (location.hash = h), `#${section}`);
      await shot(options, `en-options-${section}`, false);
    }

    const panel = await context.newPage();
    await panel.setViewportSize({ width: 380, height: 700 });
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
    await shot(panel, 'en-panel-assistant');
  });
});
