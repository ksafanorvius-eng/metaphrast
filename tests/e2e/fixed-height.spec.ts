/**
 * Перевод длиннее оригинала в блоке фиксированной высоты (news.cn: пункт списка ровно на две строки,
 * переполнение видно) — лишние строки ложились поверх соседнего пункта. Мок переводит «[RU] текст»:
 * на 5 знаков длиннее, этого хватает, чтобы строка перенеслась.
 */
import type { Page } from '@playwright/test';
import { expect, test, waitFor } from './extension.ts';

test.use({ fixture: 'fixed-height.html' });

/** Низ текста каждого пункта и верх следующего: текст не должен залезать на соседа. */
async function overlaps(page: Page): Promise<number> {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('#news li')];
    let bad = 0;
    for (let i = 0; i + 1 < items.length; i++) {
      const textBottom = Math.max(...[...items[i]!.getClientRects()].map((r) => r.bottom), items[i]!.querySelector('a')!.getBoundingClientRect().bottom);
      if (textBottom > items[i + 1]!.getBoundingClientRect().top + 1) bad++;
    }
    return bad;
  });
}

test('перевод не залезает на соседний пункт; «Показать оригинал» возвращает стиль; обрезку сайта не трогаем', async ({ harness }) => {
  const { page } = harness;
  const before = await page.evaluate(() => document.body.innerHTML);
  await harness.send({ type: 'start', tabId: harness.tabId });
  await waitFor(async () => ((await harness.progress())?.done ?? 0) >= 4, 15_000, 'перевод');
  await expect(page.locator('#news li').first()).toContainText('[RU]');
  await expect.poll(() => overlaps(page)).toBe(0);
  // Перенесённый пункт стал выше одной строки, а тот, что сайт обрезает сам, — нет.
  const heights = await page.locator('#news li').evaluateAll((items) => items.map((li) => li.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeGreaterThan(30);
  expect(await page.locator('#clip li').evaluate((li) => li.getBoundingClientRect().height)).toBe(26);
  expect(await page.locator('#clip li').getAttribute('style')).toBeNull();

  await harness.send({ type: 'show-original', tabId: harness.tabId });
  await expect(page.locator('#news li').first()).not.toContainText('[RU]');
  // Метки блоков (data-lmt-id) остаются по замыслу — «Показать перевод» без новых запросов; стили — как были.
  expect((await page.evaluate(() => document.body.innerHTML)).replace(/ data-lmt-id="\d+"/g, '')).toBe(before);
});
