/**
 * ROADMAP шаг 5: перевод субтитров YouTube на странице-имитации плеера (tests/fixtures/youtube/watch.html).
 * Мок-сервер отдаёт дорожку только с токеном pot — как YouTube; расширение берёт её, перехватывая запрос «плеера».
 */
import type { Page } from '@playwright/test';
import type { SubtitleStatus } from '../../src/shared/types.ts';
import { expect, sleep, test, waitFor, type Harness } from './extension.ts';

async function subtitlesStatus({ progress }: Harness): Promise<SubtitleStatus | null> {
  return (await progress())?.subtitles ?? null;
}

async function startSubtitles(harness: Harness): Promise<void> {
  await harness.send({ type: 'subtitles', tabId: harness.tabId, action: 'start' });
}

async function waitDone(harness: Harness): Promise<void> {
  await waitFor(async () => (await subtitlesStatus(harness))?.state === 'done', 30_000, 'перевод всей дорожки');
}

function lines(page: Page) {
  return {
    original: page.locator('lmt-subtitles .original'),
    translation: page.locator('lmt-subtitles .translation'),
  };
}

test.describe('ручные субтитры', () => {
  test.use({ fixture: 'youtube/watch.html?v=manual1', cacheEnabled: true });

  test('две строки синхронно с видео, субтитры плеера скрыты; повторный просмотр — из кэша', async ({ harness }) => {
    const { page, server } = harness;
    await startSubtitles(harness);
    const { original, translation } = lines(page);
    await expect(original).toHaveText('Sentence 0 says that the keeper climbs the tower before sunset.');
    await expect(translation).toHaveText('[RU] Sentence 0 says that the keeper climbs the tower before sunset.');
    await expect(page.locator('#native')).toBeHidden();
    // Запрос «плеера» был с токеном, а в модель ушли предложения, собранные из двух строк.
    expect(server.requests[0]!.input).toContain('Sentence 0 says that the keeper climbs the tower before sunset.');

    await page.evaluate(() => (window as unknown as { __seek: (s: number) => void }).__seek(452));
    await expect(original).toHaveText('Sentence 30 says that the bell rings when the fog is thick.');
    await waitDone(harness);
    await expect(translation).toHaveText('[RU] Sentence 30 says that the bell rings when the fog is thick.');
    // Пауза между предложениями длиннее 0,5 с — строк нет.
    await page.evaluate(() => (window as unknown as { __seek: (s: number) => void }).__seek(462));
    await expect(page.locator('lmt-subtitles .box')).toBeHidden();

    // Повторный просмотр: перевод всей дорожки — из кэша по видео, без запросов к модели.
    const before = server.requests.length;
    await page.reload();
    await startSubtitles(harness);
    await waitDone(harness);
    await expect(lines(page).translation).toHaveText('[RU] Sentence 0 says that the keeper climbs the tower before sunset.');
    expect(server.requests.length).toBe(before);
  });

  test('«Убрать перевод субтитров» возвращает субтитры плеера', async ({ harness }) => {
    const { page, send, tabId } = harness;
    await startSubtitles(harness);
    await expect(lines(page).translation).toContainText('[RU]');
    await send({ type: 'subtitles', tabId, action: 'stop' });
    await expect(page.locator('lmt-subtitles')).toHaveCount(0);
    await expect(page.locator('#native')).toBeVisible();
    expect((await subtitlesStatus(harness))?.state).toBe('idle');
  });

  test('переход к другому видео без перезагрузки — новая дорожка', async ({ harness }) => {
    const { page } = harness;
    await startSubtitles(harness);
    await expect(lines(page).translation).toContainText('[RU] Sentence 0 says');
    await page.evaluate(() => (window as unknown as { __navigate: (id: string) => void }).__navigate('manual2'));
    await expect(lines(page).original).toHaveText('Second video, line 0, about the harbor.');
    await expect(lines(page).translation).toHaveText('[RU] Second video, line 0, about the harbor.');
    await waitFor(async () => (await subtitlesStatus(harness))?.videoId === 'manual2', 10_000, 'новое видео');
  });

  test('popup: кнопка и ход перевода субтитров', async ({ harness }) => {
    const { context, page, sw } = harness;
    await startSubtitles(harness);
    await waitDone(harness);
    const extensionId = new URL((await sw()).url()).host;
    const popup = await context.newPage();
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#subs')).toHaveText('Убрать перевод субтитров');
    await expect(popup.locator('#subs-status')).toHaveText('Субтитры: переведено 40 из 40');
    await popup.locator('#subs').click();
    await expect(page.locator('lmt-subtitles')).toHaveCount(0);
    await expect(popup.locator('#subs')).toHaveText('Перевести субтитры');
  });
});

test.describe('перевод страницы видео', () => {
  test.use({ fixture: 'youtube/watch.html?v=manual1' });

  test('заголовок и описание переводятся, плеер — нет', async ({ harness }) => {
    const { page, send, tabId, progress } = harness;
    await send({ type: 'start', tabId });
    await waitFor(async () => {
      const p = await progress();
      return p !== null && p.total > 0 && p.pending === 0;
    }, 10_000, 'перевод страницы');
    await expect(page.locator('#description')).toContainText('[RU]');
    await expect(page.locator('#native')).toHaveText('native captions');
    await expect(page.locator('.ytp-subtitles-button')).toHaveText('CC');
  });
});

test.describe('приоритет: сначала то, что звучит сейчас', () => {
  test.use({ fixture: 'youtube/watch.html?v=manual1', extraSettings: { maxBatchTokens: 200, concurrency: 1 } });

  test('после перемотки следующей переводится пачка у нового места', async ({ harness }) => {
    const { page, server } = harness;
    server.config.chunkDelayMs = 80;
    await startSubtitles(harness);
    await waitFor(() => server.requests.length >= 1, 10_000, 'первая пачка');
    expect(server.requests[0]!.input).toContain('Sentence 0 says');
    await page.evaluate(() => (window as unknown as { __seek: (s: number) => void }).__seek(500));
    await waitFor(() => server.requests.length >= 2, 30_000, 'вторая пачка');
    expect(server.requests[1]!.input).toContain('Sentence 33 says');
    await expect(lines(page).translation).toHaveText('[RU] Sentence 33 says that the lamp needs fresh oil every evening.', { timeout: 30_000 });
  });
});

test.describe('автоматические субтитры (слова)', () => {
  test.use({ fixture: 'youtube/watch.html?v=asr1' });

  test('слова собираются в предложения по паузам; дорожка пришла через XMLHttpRequest', async ({ harness }) => {
    const { page, server } = harness;
    await startSubtitles(harness);
    await expect(lines(page).original).toHaveText('the ship came back late that night');
    await waitDone(harness);
    expect(server.requests.at(-1)!.input.split('\n%%\n')).toEqual([
      'the ship came back late that night',
      'nobody was waiting at the pier',
      'only the keeper saw her lights',
    ]);
    await page.evaluate(() => (window as unknown as { __seek: (s: number) => void }).__seek(6));
    await expect(lines(page).translation).toHaveText('[RU] nobody was waiting at the pier');
  });
});

test.describe('видео без субтитров', () => {
  test.use({ fixture: 'youtube/watch.html?v=nosubs1' });

  test('подсказка, запросов к модели нет', async ({ harness }) => {
    await startSubtitles(harness);
    await waitFor(async () => (await subtitlesStatus(harness))?.state === 'error', 10_000, 'ошибка');
    expect((await subtitlesStatus(harness))?.error).toBe('У этого видео нет субтитров.');
    await sleep(300);
    expect(harness.server.requests).toHaveLength(0);
  });
});

test.describe('автоматический режим', () => {
  // Content script на localhost — через регистрацию наведения; перехват внедряется по просьбе страницы.
  test.use({ fixture: 'youtube/watch.html?v=manual2', extraSettings: { hoverEnabled: true, youtubeAuto: true } });

  test('перевод субтитров включается сам при открытии видео', async ({ harness }) => {
    const { page, sw } = harness;
    await waitFor(
      async () => (await (await sw()).evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length)) > 0,
      10_000,
      'регистрация content script',
    );
    await page.reload();
    await expect(lines(page).translation).toHaveText('[RU] Second video, line 0, about the harbor.', { timeout: 15_000 });
  });
});

test.describe('интерфейс YouTube на русском', () => {
  test.use({ fixture: 'youtube/watch.html?v=autoru1' });

  test('плеер выбрал русскую автоматическую дорожку (перевод YouTube) — переводится английский оригинал', async ({ harness }) => {
    const { page, server } = harness;
    await startSubtitles(harness);
    await expect(lines(page).original).toHaveText('Original English line 0, about the bridge.');
    await expect(lines(page).translation).toHaveText('[RU] Original English line 0, about the bridge.');
    expect(server.requests[0]!.input).not.toContain('Машинный перевод');
    await waitFor(async () => (await subtitlesStatus(harness))?.state === 'done', 15_000, 'перевод дорожки');
  });
});

test.describe('автоматические субтитры кусками фраз (как дорожка-оригинал YouTube)', () => {
  test.use({ fixture: 'youtube/watch.html?v=asrphrase1' });

  test('строки начинаются с начала предложения, а не с хвоста прошлого', async ({ harness }) => {
    const { page } = harness;
    await startSubtitles(harness);
    await waitDone(harness);
    const seek = (s: number) => page.evaluate((t) => (window as unknown as { __seek: (s: number) => Promise<void> }).__seek(t), s);
    await seek(1);
    await expect(lines(page).original).toHaveText('Welcome back to the lighthouse.');
    await expect(lines(page).translation).toHaveText('[RU] Welcome back to the lighthouse.');
    await seek(4);
    await expect(lines(page).original).toHaveText('Today we climb the tower and check the lamp.');
    await seek(7);
    await expect(lines(page).original).toHaveText('After that we write in the ledger.');
    expect((await subtitlesStatus(harness))?.total).toBe(3);
  });
});

