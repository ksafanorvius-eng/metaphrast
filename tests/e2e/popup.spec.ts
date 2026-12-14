import { execFileSync } from 'node:child_process';
import { expect, sleep, test, waitFor } from './extension.ts';

test('сборка без перезагрузки расширения: popup предупреждает о старом service worker', async ({ harness }) => {
  const { context, page, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const open = async () => {
    const popup = await context.newPage();
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#status-text')).toContainText('Подключено');
    return popup;
  };

  const fresh = await open();
  await expect(fresh.locator('#error')).toBeHidden();

  // npm run build без ⟳ в chrome://extensions: файлы на диске новые, service worker — прежний.
  execFileSync('node', ['build.mjs', '--test'], { stdio: 'ignore' });
  const stale = await open();
  await expect(stale.locator('#error')).toContainText('не перезагружено');
});

/**
 * Настоящий popup.html: открываем его фоновой вкладкой, пока активна тестовая страница, —
 * тогда chrome.tabs.query({ active: true, currentWindow: true }) в popup находит её, как при клике по значку.
 */
test('кнопки popup: «Перевести», затем «Стоп»', async ({ harness }) => {
  const { context, page, server, sw } = harness;
  server.config.chunkDelayMs = 40;
  const extensionId = new URL((await sw()).url()).host;

  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);

  await expect(popup.locator('#status-text')).toContainText('Подключено');
  await popup.locator('#translate').click();
  await waitFor(() => server.active().length > 0, 10_000, 'первый запрос к модели');
  await expect(popup.locator('#stop')).toBeEnabled();
  await expect(popup.locator('#progress')).toContainText(/Переведено \d+ из \d+ блоков · 0:\d\d/);

  const stoppedAt = Date.now();
  await popup.locator('#stop').click();
  await sleep(2000);
  expect(server.requests.filter((r) => r.startedAt > stoppedAt), 'новых запросов после «Стоп»').toEqual([]);
  expect(server.active(), 'активный запрос оборван').toEqual([]);
  await expect(popup.locator('#stop')).toBeDisabled();
  await expect(page.locator('.lmt-pending')).toHaveCount(0);
  await expect(popup.locator('#progress')).toContainText(/^Остановлено на 0:\d\d · переведено \d+ из \d+/);
});

test('popup: после перевода — «Готово за» и время не идёт', async ({ harness }) => {
  const { context, page, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;

  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#status-text')).toContainText('Подключено');
  await popup.locator('#translate').click();
  await expect(popup.locator('#progress')).toContainText(/^Готово за 0:\d\d · \d+ блок/, { timeout: 30_000 });

  const result = await popup.locator('#progress').textContent();
  await sleep(1500);
  expect(await popup.locator('#progress').textContent(), 'итог не меняется').toBe(result);
});

test('popup: казахский есть в списке целевых языков', async ({ harness }) => {
  const { context, page, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#target-lang option[value="kk"]')).toHaveText('Казахский (кириллица)');
});
