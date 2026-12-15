/**
 * ROADMAP шаг 8: курсы и документация — встроенный глоссарий «ИИ и разработка», оригинал у названий кнопок,
 * выделение служебного слова без метки. Мок-сервер заменяет термины из промпта на их перевод.
 */
import { expect, sleep, test, waitFor, type Harness } from './extension.ts';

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

test.describe('курсы и документация', () => {
  test.use({ fixture: 'course.html' });

  test('термины встроенного глоссария уходят модели, Claude не переводится', async ({ harness }) => {
    const { page, server } = harness;
    await translateAll(harness);
    const prompts = server.requests.map((r) => r.prompt).join('\n');
    expect(prompts).toContain('thinking partner translates to партнёр по размышлениям');
    expect(prompts).toContain('Claude translates to Claude');
    expect(prompts).toContain('prompts translates to промпты');
    // Термина нет в тексте — нет и в промпте.
    expect(prompts).not.toContain('pull request translates to');
    await expect(page.locator('#p1')).toContainText('партнёр по размышлениям');
  });

  test('оригинал у названия кнопки; служебное слово без метки; «Показать оригинал» — исходная разметка', async ({ harness }) => {
    const { page, server, send, tabId } = harness;
    const before = await page.evaluate(() => ['#p2', '#p3', '#p4', '#p5'].map((s) => document.querySelector(s)!.innerHTML));
    await translateAll(harness);

    await expect(page.locator('#p2 b')).toHaveText('корпоративный поиск');
    await expect(page.locator('#p2 .lmt-hint')).toHaveText(' (Enterprise Search)');
    await expect(page.locator('#p2')).toContainText('корпоративный поиск (Enterprise Search) in the sidebar');
    // «Claude Code» не переводится — подсказка не нужна; «Dictation.» в начале абзаца — не кнопка.
    await expect(page.locator('#p5 .lmt-hint')).toHaveCount(0);
    await expect(page.locator('#p4 .lmt-hint')).toHaveCount(0);

    // «and» в em ушло модели без метки, выделение в переводе растворилось.
    expect(server.requests.some((r) => r.input.includes('Agents can both plan and act'))).toBe(true);
    await expect(page.locator('#p3 em')).toHaveCount(0);

    await send({ type: 'show-original', tabId });
    await waitFor(
      async () => (await page.evaluate(() => document.querySelectorAll('.lmt-hint').length)) === 0,
      5_000,
      'подсказки убраны',
    );
    const after = await page.evaluate(() => ['#p2', '#p3', '#p4', '#p5'].map((s) => document.querySelector(s)!.innerHTML));
    expect(after).toEqual(before);
  });

  test('настройка «Оригинал рядом с названиями кнопок» выключается без повторного перевода', async ({ harness }) => {
    const { page, server, sw } = harness;
    await translateAll(harness);
    await expect(page.locator('#p2 .lmt-hint')).toHaveCount(1);
    const requests = server.requests.length;
    await (await sw()).evaluate(() => chrome.storage.sync.set({ labelHints: false }));
    await expect(page.locator('#p2 .lmt-hint')).toHaveCount(0);
    await expect(page.locator('#p2 b')).toHaveText('корпоративный поиск');
    await (await sw()).evaluate(() => chrome.storage.sync.set({ labelHints: true }));
    await expect(page.locator('#p2 .lmt-hint')).toHaveCount(1);
    expect(server.requests.length).toBe(requests);
  });
});

test.describe('встроенный глоссарий выключен', () => {
  test.use({ fixture: 'course.html', extraSettings: { presetGlossary: false } });

  test('термины не уходят модели', async ({ harness }) => {
    await translateAll(harness);
    const prompts = harness.server.requests.map((r) => r.prompt).join('\n');
    expect(prompts).not.toContain('translates to');
  });
});

test.describe('урок со встроенным видео YouTube', () => {
  test.use({ fixture: 'course-embed.html' });

  test('кнопка субтитров видна, перевод идёт во встроенном плеере, «Убрать» возвращает субтитры плеера', async ({ harness }) => {
    const { page, send, tabId, progress } = harness;
    const video = page.frameLocator('#video');
    await send({ type: 'start', tabId }); // страница переведена — content script основной страницы есть
    await waitFor(async () => (await progress())?.subtitles?.available === true, 10_000, 'плеер найден во фрейме');
    expect((await progress())?.videoFrames).toBe(1);

    await send({ type: 'subtitles', tabId, action: 'start' });
    await expect(video.locator('lmt-subtitles .original')).toHaveText('Sentence 0 says that the keeper climbs the tower before sunset.');
    await expect(video.locator('lmt-subtitles .translation')).toHaveText('[RU] Sentence 0 says that the keeper climbs the tower before sunset.');
    await expect(video.locator('#native')).toBeHidden();
    await waitFor(async () => (await progress())?.subtitles?.state === 'done', 30_000, 'дорожка переведена');

    await send({ type: 'subtitles', tabId, action: 'stop' });
    await expect(video.locator('lmt-subtitles')).toHaveCount(0);
    await expect(video.locator('#native')).toBeVisible();
    expect((await progress())?.subtitles?.state).toBe('idle');
  });

  test('субтитры без перевода страницы: content script внедряется и в страницу, и в плеер', async ({ harness }) => {
    const { page, send, tabId } = harness;
    await send({ type: 'subtitles', tabId, action: 'start' });
    await expect(page.frameLocator('#video').locator('lmt-subtitles .translation')).toContainText('[RU] Sentence 0');
    // Сама страница не переводилась.
    await expect(page.locator('#transcript')).toHaveText('Here is a trap that catches almost everyone: the file keeps growing.');
  });

  test('перевод страницы не трогает плеер; следующий урок без перезагрузки переводится сам', async ({ harness }) => {
    const { page, send, tabId, progress } = harness;
    await send({ type: 'start', tabId });
    await expect(page.locator('#transcript')).toContainText('[RU] Here is a trap');
    // Плеер во фрейме — не страница: его кнопки и подписи не переводятся.
    await expect(page.frameLocator('#video').locator('#native')).toHaveText('native captions');

    await page.locator('#next').click();
    await expect(page.locator('#lesson2')).toHaveText('[RU] Every line competes with every other line for attention.');
    await expect(page.locator('#lesson h1')).toHaveText('[RU] Keeping the file short');
    expect((await progress())?.failed).toBe(0);
  });
});

test.describe('встроенный плеер до первого запуска, интерфейс YouTube на русском', () => {
  test.use({ fixture: 'course-embed.html?v=autoru1&cued=1' });

  test('субтитры включены до «Play» — ждут запуска; плеер выбрал перевод YouTube — переводится английский оригинал', async ({ harness }) => {
    const { page, send, tabId, progress, server } = harness;
    const video = page.frameLocator('#video');
    // Страница ещё не переводилась — встроенное видео всё равно видно (кнопка субтитров в popup).
    await waitFor(async () => (await progress())?.subtitles?.available === true, 10_000, 'встроенное видео найдено');

    await send({ type: 'subtitles', tabId, action: 'start' });
    await waitFor(async () => (await progress())?.subtitles?.state === 'waiting', 10_000, 'ожидание запуска');
    await sleep(500);
    expect((await progress())?.subtitles?.state).toBe('waiting'); // не «нет субтитров»

    await video.locator('.ytmCuedOverlayPlayButton').click();
    await waitFor(async () => (await progress())?.subtitles?.state === 'done', 30_000, 'дорожка переведена');
    // В модель ушёл английский оригинал (variant=gemini), а не русская дорожка YouTube.
    const inputs = server.requests.map((r) => r.input).join('\n');
    expect(inputs).not.toMatch(/[а-я]/i);
    expect(inputs.length).toBeGreaterThan(0);
  });
});
