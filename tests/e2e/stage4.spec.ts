/**
 * Этап 4: режим «оригинал + перевод», лента с подгрузкой (MutationObserver), глоссарий,
 * перевод выделенного, переключение горячей клавишей, автоперевод.
 */
import { expect, sleep, test, waitFor, type Harness } from './extension.ts';

/** Всё найденное переведено. */
function allDone({ progress }: Harness): () => Promise<boolean> {
  return async () => {
    const p = await progress();
    return p !== null && p.total > 0 && p.pending === 0 && p.done === p.total;
  };
}

test.describe('оригинал + перевод', () => {
  test.use({ extraSettings: { displayMode: 'dual' } });

  test('перевод рядом с оригиналом; режим меняется на лету', async ({ harness }) => {
    const { page, send, tabId, sw } = harness;
    const original = await page.locator('#intro').innerHTML();

    await send({ type: 'start', tabId });
    await waitFor(allDone(harness), 30_000, 'перевод');

    expect(await page.locator('#intro').innerHTML(), 'оригинал не тронут').toBe(original);
    const box = page.locator('#intro + p.lmt-translation');
    await expect(box).toContainText('[RU] Python is a');
    await expect(box.locator('a[href="#high-level"]')).toHaveText('high-level');
    await expect(page.locator('#intro-link')).toHaveCount(1); // id не продублирован

    // Переключатель в popup пишет displayMode в storage — страница перерисовывается сама.
    await (await sw()).evaluate(() => chrome.storage.sync.set({ displayMode: 'replace' }));
    await expect(page.locator('.lmt-translation')).toHaveCount(0);
    await expect(page.locator('#intro')).toContainText('[RU] Python is a');

    await send({ type: 'show-original', tabId });
    expect(await page.locator('#intro').innerHTML()).toBe(original);
  });
});

test.describe('лента', () => {
  test.use({ fixture: 'feed.html', cacheEnabled: true });

  test('новые посты при прокрутке переводятся сами', async ({ harness }) => {
    const { page, send, tabId, progress } = harness;
    await send({ type: 'start', tabId });
    await waitFor(allDone(harness), 30_000, 'перевод первых постов');
    const before = (await progress())!.total;
    await expect(page.locator('#post-6')).toHaveCount(0);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator('#post-6 .body')).toContainText('[RU] Post number 6', { timeout: 10_000 });
    await expect(page.locator('#post-6 .body a')).toHaveAttribute('href', '#topic-6');
    await waitFor(allDone(harness), 10_000, 'перевод подгруженных постов');
    expect((await progress())!.total).toBeGreaterThan(before);
  });

  test('перерисованный сайтом пост переводится снова из кэша', async ({ harness }) => {
    const { page, send, tabId, server } = harness;
    await send({ type: 'start', tabId });
    await waitFor(allDone(harness), 30_000, 'перевод');
    const requests = server.requests.length;

    await page.evaluate(() => (window as unknown as { rerenderPost(n: number): void }).rerenderPost(2));
    await expect(page.locator('#post-2 .body')).toContainText('[RU] Post number 2', { timeout: 5000 });
    await waitFor(allDone(harness), 5000, 'перевод перерисованного поста');
    expect(server.requests.length, 'к модели не обращались').toBe(requests);
  });

  test('после «Стоп» новые посты не переводятся', async ({ harness }) => {
    const { page, send, tabId, server } = harness;
    await send({ type: 'start', tabId });
    await waitFor(allDone(harness), 30_000, 'перевод');
    await send({ type: 'stop', tabId });
    const requests = server.requests.length;

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator('#post-6')).toHaveCount(1, { timeout: 5000 });
    await sleep(1000);
    await expect(page.locator('#post-6 .body')).not.toContainText('[RU]');
    expect(server.requests.length).toBe(requests);
  });
});

test.describe('глоссарий', () => {
  test.use({
    glossary: { Python: 'Пайтон', 'design philosophy': 'философия дизайна', Haskell: 'Хаскель' },
  });

  test('термин переводится как указано, в промпт — только нужные термины', async ({ harness }) => {
    const { page, send, tabId, server } = harness;
    await send({ type: 'start', tabId });
    await waitFor(allDone(harness), 30_000, 'перевод');

    await expect(page.locator('#intro')).toContainText('[RU] Пайтон is a');
    await expect(page.locator('#intro')).toContainText('философия дизайна');
    expect(server.requests.some((r) => r.prompt.includes('Reference the following translations:\nPython translates to Пайтон'))).toBe(true);
    // Термина нет на странице — его нет ни в одном запросе.
    expect(server.requests.some((r) => r.prompt.includes('Haskell'))).toBe(false);
    // Термин из одного абзаца — только в запросе с этим абзацем.
    for (const r of server.requests) {
      expect(r.prompt.includes('design philosophy translates to'), r.input.slice(0, 60)).toBe(r.input.includes('design philosophy'));
    }
  });
});

test('перевод выделенного — карточка рядом с выделением', async ({ harness }) => {
  const { page, send, tabId } = harness;
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('title')!);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });

  await send({ type: 'translate-selection', tabId });
  await expect(page.locator('lmt-selection-card .text')).toHaveText('[RU] Python (programming language)');
  await expect(page.locator('#title'), 'сама страница не переводится').toHaveText('Python (programming language)');

  await page.keyboard.press('Escape');
  await expect(page.locator('lmt-selection-card')).toHaveCount(0);
});

test('горячая клавиша: перевести → оригинал → снова перевод', async ({ harness }) => {
  const { page, send, tabId, progress, server } = harness;
  await send({ type: 'toggle', tabId });
  await waitFor(allDone(harness), 30_000, 'перевод');
  await expect(page.locator('#intro')).toContainText('[RU] Python is a');

  await send({ type: 'toggle', tabId });
  expect((await progress())?.showingOriginal).toBe(true);
  await expect(page.locator('#intro')).not.toContainText('[RU]');

  const requests = server.requests.length;
  await send({ type: 'toggle', tabId });
  expect((await progress())?.showingOriginal).toBe(false);
  await expect(page.locator('#intro')).toContainText('[RU] Python is a');
  expect(server.requests.length, 'перевод из памяти, без запросов').toBe(requests);
});

test.describe('автоперевод сайта', () => {
  test.use({ extraSettings: { autoSites: ['localhost'] } });

  test('страница сайта из списка переводится сама при загрузке', async ({ harness }) => {
    await waitFor(allDone(harness), 30_000, 'автоперевод');
    await expect(harness.page.locator('#intro')).toContainText('[RU] Python is a');
  });
});

test.describe('автоперевод по языку', () => {
  test.use({ extraSettings: { autoLangs: ['en'] } });

  test('английская страница переводится сама', async ({ harness }) => {
    await waitFor(allDone(harness), 30_000, 'автоперевод');
    await expect(harness.page.locator('#intro')).toContainText('[RU] Python is a');
  });
});

test.describe('«Не переводить»', () => {
  test.use({ extraSettings: { autoLangs: ['en'], autoSites: ['localhost'], neverSites: ['localhost'] } });

  test('сайт из списка не переводится автоматически, вручную — переводится', async ({ harness }) => {
    const { send, tabId, progress, server } = harness;
    await sleep(1500);
    expect(await progress(), 'content script не внедрялся').toBeNull();
    expect(server.requests).toEqual([]);

    await send({ type: 'start', tabId });
    await waitFor(allDone(harness), 30_000, 'ручной перевод');
  });
});
