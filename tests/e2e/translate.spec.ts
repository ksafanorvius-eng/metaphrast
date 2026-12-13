import { expect, sleep, test, waitFor } from './extension.ts';

test('перевод страницы: ссылки остаются ссылками, «Показать оригинал» возвращает страницу', async ({ harness }) => {
  const { page, send, tabId, progress } = harness;
  const originalIntro = await page.locator('#intro').innerHTML();
  const link = page.locator('#intro-link');

  await send({ type: 'start', tabId });
  await waitFor(async () => (await progress())?.pending === 0 && ((await progress())?.done ?? 0) > 0, 20_000, 'перевод');

  const p = await progress();
  expect(p?.failed).toBe(0);
  expect(p?.done).toBe(p?.total);
  await expect(page.locator('#intro')).toContainText('[RU] Python is a');
  await expect(link).toHaveAttribute('href', '#high-level'); // та же ссылка
  await expect(page.locator('#intro b')).toHaveText('general-purpose');
  await expect(page.locator('#mixed-cell')).toContainText('[RU] 64-bit'); // текст смешанной ячейки
  await expect(page.locator('.lmt-pending')).toHaveCount(0);

  await send({ type: 'show-original', tabId });
  expect(await page.locator('#intro').innerHTML()).toBe(originalIntro);
  await expect(page.locator('[data-lmt-run]')).toHaveCount(0); // обёртки прогонов сняты
});

test('«Стоп» обрывает генерацию и новых запросов к модели нет', async ({ harness }) => {
  const { server, send, tabId, progress } = harness;
  server.config.chunkDelayMs = 40; // одна пачка генерируется несколько секунд

  await send({ type: 'start', tabId });
  await waitFor(() => server.active().length > 0, 10_000, 'первый запрос к модели');
  await sleep(300);

  const stoppedAt = Date.now();
  await send({ type: 'stop', tabId });
  await sleep(2000);

  const after = server.requests.filter((r) => r.startedAt > stoppedAt);
  expect(after, 'после «Стоп» не должно быть новых запросов').toEqual([]);
  expect(server.active(), 'активный запрос должен быть оборван').toEqual([]);
  expect(server.requests.some((r) => r.aborted)).toBe(true);
  expect((await progress())?.pending).toBe(0);
  await expect(harness.page.locator('.lmt-pending')).toHaveCount(0);
});

test('после «Стоп» перевод продолжается с того же места', async ({ harness }) => {
  const { server, send, tabId, progress } = harness;
  server.config.chunkDelayMs = 20;
  await send({ type: 'start', tabId });
  await waitFor(async () => ((await progress())?.done ?? 0) > 0, 10_000, 'первые переводы');
  await send({ type: 'stop', tabId });
  const doneAtStop = (await progress())?.done ?? 0;

  server.config.chunkDelayMs = 0;
  await send({ type: 'start', tabId });
  await waitFor(async () => (await progress())?.pending === 0 && (await progress())?.done === (await progress())?.total, 30_000, 'весь перевод');
  expect((await progress())?.done).toBeGreaterThan(doneAtStop);
});

test('остановка service worker не теряет перевод', async ({ harness }) => {
  const { server, send, tabId, progress, context } = harness;
  server.config.chunkDelayMs = 15;
  await send({ type: 'start', tabId });
  await waitFor(() => server.active().length > 0, 10_000, 'первый запрос к модели');

  // Аналог кнопки Stop в chrome://serviceworker-internals.
  const cdp = await context.newCDPSession(harness.page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');

  await waitFor(async () => {
    const p = await progress();
    return p !== null && p.pending === 0 && p.done === p.total;
  }, 60_000, 'перевод после перезапуска service worker');
  expect((await progress())?.failed).toBe(0);
  expect(server.requests.some((r) => r.aborted), 'запрос оборвался при остановке').toBe(true);
});

test.describe('с кэшем', () => {
  test.use({ cacheEnabled: true });

  test('«Стоп» с включённым кэшем', async ({ harness }) => {
    const { server, send, tabId, progress } = harness;
    server.config.chunkDelayMs = 40;
    await send({ type: 'start', tabId });
    await waitFor(() => server.active().length > 0, 10_000, 'первый запрос к модели');
    await sleep(300);
    const stoppedAt = Date.now();
    await send({ type: 'stop', tabId });
    await sleep(2000);
    expect(server.requests.filter((r) => r.startedAt > stoppedAt)).toEqual([]);
    expect(server.active()).toEqual([]);
    expect((await progress())?.pending).toBe(0);
  });

  test('повторное открытие страницы переводится из кэша без запросов к модели', async ({ harness }) => {
    const { server, send, tabId, progress, page } = harness;
    await send({ type: 'start', tabId });
    await waitFor(async () => (await progress())?.pending === 0 && ((await progress())?.done ?? 0) > 0, 60_000, 'перевод');
    const requestsBefore = server.requests.length;

    await page.reload();
    const t0 = Date.now();
    await send({ type: 'start', tabId });
    await waitFor(async () => {
      const p = await progress();
      return p !== null && p.total > 0 && p.done === p.total;
    }, 10_000, 'перевод из кэша');
    expect(server.requests.length, 'к модели не обращались').toBe(requestsBefore);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

test('«Стоп» после перезапуска service worker', async ({ harness }) => {
  const { server, send, tabId, progress, context } = harness;
  server.config.chunkDelayMs = 40;
  await send({ type: 'start', tabId });
  await waitFor(() => server.active().length > 0, 10_000, 'первый запрос к модели');
  const cdp = await context.newCDPSession(harness.page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await waitFor(() => server.requests.length >= 2 && server.active().length > 0, 10_000, 'запрос после перезапуска');

  const stopSent = Date.now();
  await send({ type: 'stop', tabId });
  const stopDone = Date.now();
  await sleep(2000);
  // Как в тесте «на быстрой генерации»: пачку, которую service worker отправил до того, как получил «Стоп»,
  // сервер может записать чуть позже stopSent (startedAt ставится после чтения тела) — она должна быть
  // оборвана. После ответа на «Стоп» новых запросов быть не должно вовсе.
  expect(server.requests.filter((r) => r.startedAt > stopSent && !r.aborted), 'не оборван после «Стоп»').toEqual([]);
  expect(server.requests.filter((r) => r.startedAt > stopDone), 'новый запрос после «Стоп»').toEqual([]);
  expect(server.active()).toEqual([]);
  expect((await progress())?.pending).toBe(0);
});

test('«Стоп» на быстрой генерации (короткие запросы подряд)', async ({ harness }) => {
  const { server, send, tabId, progress } = harness;
  server.config.chunkDelayMs = 1;
  await send({ type: 'start', tabId });
  await waitFor(() => server.requests.length >= 3, 10_000, 'несколько запросов');
  const stopSent = Date.now();
  await send({ type: 'stop', tabId });
  const stopDone = Date.now();
  await sleep(2000);
  // Запрос, отправленный service worker до «Стоп», сервер может записать чуть позже stopSent
  // (startedAt ставится после чтения тела) — такой должен быть оборван. После ответа на «Стоп»
  // новых запросов быть не должно вовсе.
  expect(server.requests.filter((r) => r.startedAt > stopSent && !r.aborted), 'не оборван после «Стоп»').toEqual([]);
  expect(server.requests.filter((r) => r.startedAt > stopDone), 'новый запрос после «Стоп»').toEqual([]);
  expect((await progress())?.pending).toBe(0);
});

test('временная ошибка 500 повторяется', async ({ harness }) => {
  const { server, send, tabId, progress } = harness;
  server.config.fail500 = 1;
  await send({ type: 'start', tabId });
  await waitFor(async () => (await progress())?.pending === 0 && ((await progress())?.done ?? 0) > 0, 30_000, 'перевод');
  expect((await progress())?.failed).toBe(0);
  expect(server.requests[0]?.status).toBe(500);
});
