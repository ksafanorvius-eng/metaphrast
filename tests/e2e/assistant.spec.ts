/**
 * ROADMAP шаг 6: боковая панель-помощник. Настоящую боковую панель Playwright не открывает, поэтому
 * страница панели открывается во вкладке: sidepanel.html?tabId=N — панель для вкладки N.
 * Мок-сервер на задачи помощника отвечает заданием и краями полученного текста.
 */
import type { Page } from '@playwright/test';
import type { PanelPending, WorkerToPanel } from '../../src/shared/messages.ts';
import { expect, test, waitFor, type Harness } from './extension.ts';

async function openPanel({ context, sw, tabId, page }: Harness): Promise<Page> {
  const extensionId = new URL((await sw()).url()).host;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
  await page.bringToFront();
  return panel;
}

const entries = (panel: Page) => panel.locator('#history .entry');

test.describe('fiction-en', () => {
  test.use({ fixture: 'fiction-en.html' });

  test('пересказ: ответ по мере генерации, разметка — элементами, модель видна', async ({ harness }) => {
    const { server } = harness;
    server.config.chunkDelayMs = 30;
    server.config.chunkSize = 8;
    const panel = await openPanel(harness);
    await panel.locator('#summary').click();
    const entry = entries(panel).last();
    await expect(entry.locator('.q')).toHaveText('Пересказ страницы');
    await expect(entry.locator('.stage')).toBeVisible();
    await expect(entry.locator('.a')).toContainText('Ответ помощника', { timeout: 10_000 });
    await expect(entry.locator('.stage')).toBeHidden({ timeout: 15_000 });
    await expect(entry.locator('.a strong').first()).toHaveText('Ответ помощника.');
    await expect(entry.locator('.a li').first()).toContainText('Начало текста: ');
    await expect(entry.locator('.a')).toContainText('Summarize the text in 3-6 sentences.');
    await expect(entry.locator('.meta')).toHaveText('hy-mt3-mock');
    await expect(panel.locator('#title')).toHaveText(await harness.page.title());
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.prompt).toContain('Write the answer in Russian.');
    expect(server.requests[0]!.input).toContain('Kestrel Bay');
  });

  test('вопрос из поля: Enter отправляет, вопрос — в задании модели', async ({ harness }) => {
    const panel = await openPanel(harness);
    await panel.locator('#question').fill('Кто такая Ilsa Varn?');
    await panel.locator('#question').press('Enter');
    const entry = entries(panel).last();
    await expect(entry.locator('.q')).toHaveText('Кто такая Ilsa Varn?');
    await expect(entry.locator('.a')).toContainText('Question: Кто такая Ilsa Varn?', { timeout: 10_000 });
    await expect(panel.locator('#question')).toHaveValue('');
  });

  test('«Стоп» прерывает генерацию', async ({ harness }) => {
    const { server } = harness;
    server.config.chunkDelayMs = 150;
    server.config.chunkSize = 4;
    const panel = await openPanel(harness);
    await panel.locator('#summary').click();
    await expect(panel.locator('#stop')).toBeVisible();
    await waitFor(() => server.requests.length === 1, 10_000, 'запрос к модели');
    await panel.locator('#stop').click();
    await expect(entries(panel).last().locator('.error')).toHaveText('Остановлено.', { timeout: 10_000 });
    await waitFor(() => server.requests[0]!.aborted, 10_000, 'запрос оборван');
    await expect(panel.locator('#stop')).toBeHidden();
  });

  test('«Кто это?»: модель получает только текст до выделения', async ({ harness }) => {
    const { page, sw, tabId, server } = harness;
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('p')].find((el) => el.textContent!.includes('It belonged to Harl Bessick'))!;
      const text = p.firstChild!;
      const start = text.textContent!.indexOf('Harl Bessick');
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + 'Harl Bessick'.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    // Как панель: задача через порт lmt-panel со страницы расширения.
    const worker = await sw();
    const extensionId = new URL(worker.url()).host;
    const control = await harness.context.newPage();
    await control.goto(`chrome-extension://${extensionId}/options.html`);
    const done = await control.evaluate(
      (tab) =>
        new Promise<WorkerToPanel>((resolve) => {
          const port = chrome.runtime.connect({ name: 'lmt-panel' });
          port.onMessage.addListener((m: WorkerToPanel) => {
            if (m.type === 'panel-done') resolve(m);
          });
          port.postMessage({ type: 'panel-ask', requestId: 'who-1', tabId: tab, task: 'who' });
        }),
      tabId,
    );
    expect(done).toMatchObject({ type: 'panel-done', error: null });
    const request = server.requests.at(-1)!;
    expect(request.prompt).toContain('Who or what is "Harl Bessick"?');
    expect(request.input.endsWith('It belonged to Harl Bessick')).toBe(true);
    expect(request.input).not.toContain('a ship of his own');
  });

  test('задача из контекстного меню ждёт панель и выполняется в ней', async ({ harness }) => {
    const panel = await openPanel(harness);
    const pending: PanelPending = {
      tabId: harness.tabId,
      task: 'explain',
      fragment: 'gone down off the Needles',
      context: {
        url: 'http://localhost/',
        title: 'Story',
        sourceLang: 'en',
        paragraphs: ['I was sure you had gone down off the Needles.'],
        visible: [0],
        selection: { text: 'gone down off the Needles', focus: 0, offset: 40 },
      },
      error: null,
      at: Date.now(),
    };
    await panel.evaluate((value) => chrome.storage.session.set({ 'panel-pending': value }), pending);
    const entry = entries(panel).last();
    await expect(entry.locator('.q')).toHaveText('Объяснить: «gone down off the Needles»');
    await expect(entry.locator('.a')).toContainText('Explain the fragment "gone down off the Needles"', { timeout: 10_000 });
    expect(await panel.evaluate(() => chrome.storage.session.get('panel-pending'))).toEqual({});
  });

  test('история вкладки: сохраняется в панели и очищается при перезагрузке страницы', async ({ harness }) => {
    const { page } = harness;
    let panel = await openPanel(harness);
    await panel.locator('#summary').click();
    await expect(entries(panel).last().locator('.meta')).toBeVisible({ timeout: 10_000 });
    await panel.close();
    panel = await openPanel(harness);
    await expect(entries(panel)).toHaveCount(1);
    await page.reload();
    await expect(entries(panel)).toHaveCount(0);
    await expect(panel.locator('#empty')).toBeVisible();
  });

  test('перевод страницы и помощник работают одновременно', async ({ harness }) => {
    const { page, send, tabId, progress } = harness;
    await send({ type: 'start', tabId });
    const panel = await openPanel(harness);
    await panel.locator('#summary').click();
    await expect(entries(panel).last().locator('.meta')).toBeVisible({ timeout: 15_000 });
    await waitFor(async () => {
      const p = await progress();
      return p !== null && p.total > 0 && p.pending === 0;
    }, 15_000, 'перевод страницы');
    await expect(page.locator('p').first()).toContainText('[RU]');
    // Помощник получил оригинал, а не перевод.
    expect(harness.server.requests.find((r) => r.prompt.includes('reading assistant'))!.input).not.toContain('[RU]');
  });
});

test.describe('длинная страница', () => {
  test.use({ fixture: 'long-en.html' });

  test('пересказ по частям: несколько запросов и общий пересказ', async ({ harness }) => {
    const { server } = harness;
    const panel = await openPanel(harness);
    await panel.locator('#summary').click();
    const entry = entries(panel).last();
    await expect(entry.locator('.a')).toContainText('These are summaries of consecutive parts of one text.', { timeout: 20_000 });
    const parts = server.requests.filter((r) => r.prompt.includes('This is part'));
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(server.requests).toHaveLength(parts.length + 1);
    expect(server.requests.at(-1)!.input).toContain('Part 1: Пересказ части');
  });

  test('вопрос к длинному тексту: в модель уходит часть с нужным местом', async ({ harness }) => {
    const { server } = harness;
    const panel = await openPanel(harness);
    await panel.locator('#question').fill('What was the address of Briony Lodge?');
    await panel.locator('#ask').click();
    await expect(entries(panel).last().locator('.meta')).toBeVisible({ timeout: 15_000 });
    const request = server.requests.at(-1)!;
    expect(request.input).toContain('Briony Lodge');
    expect(request.input.length).toBeLessThan(45_000);
  });
});
