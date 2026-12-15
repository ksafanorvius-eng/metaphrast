/**
 * ROADMAP шаг 8: курсы и документация — встроенный глоссарий «ИИ и разработка», оригинал у названий кнопок,
 * выделение служебного слова без метки. Мок-сервер заменяет термины из промпта на их перевод.
 */
import { expect, test, waitFor, type Harness } from './extension.ts';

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
