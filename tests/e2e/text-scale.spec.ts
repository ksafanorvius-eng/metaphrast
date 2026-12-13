/**
 * Размер текста (доработка ROADMAP шага 5): масштаб субтитров YouTube — настройка, клавиши «+»/«−», кнопки
 * в окне расширения; длинная реплика вписывается в плеер; масштаб карточки перевода выделенного.
 */
import type { Page } from '@playwright/test';
import { expect, test, waitFor, type Harness } from './extension.ts';

async function startSubtitles(harness: Harness): Promise<void> {
  await harness.send({ type: 'subtitles', tabId: harness.tabId, action: 'start' });
  await expect(harness.page.locator('lmt-subtitles .translation')).toContainText('[RU] Sentence 0 says');
}

/** Размер шрифта строк субтитров (px) и высота блока. */
async function subtitleBox(page: Page): Promise<{ font: number; height: number; player: number }> {
  return page.evaluate(() => {
    const host = document.querySelector('lmt-subtitles')!;
    const box = host.shadowRoot!.querySelector<HTMLElement>('.box')!;
    return {
      font: parseFloat(getComputedStyle(host.shadowRoot!.querySelector('.translation')!).fontSize),
      height: box.getBoundingClientRect().height,
      player: document.getElementById('movie_player')!.clientHeight,
    };
  });
}

async function storedScale(harness: Harness, key: 'subtitleScale' | 'cardScale'): Promise<unknown> {
  return (await harness.sw()).evaluate(async (k) => (await chrome.storage.sync.get(k))[k], key);
}

test.describe('субтитры: размер', () => {
  test.use({ fixture: 'youtube/watch.html?v=manual1' });

  test('«+» и «−» на странице видео меняют размер и сохраняют его; в поле ввода — просто символы', async ({ harness }) => {
    const { page } = harness;
    await startSubtitles(harness);
    const before = (await subtitleBox(page)).font;

    await page.keyboard.press('=');
    await expect.poll(async () => (await subtitleBox(page)).font).toBeGreaterThan(before);
    await expect(page.locator('lmt-subtitles .badge')).toHaveText('Размер субтитров: 110 %');
    await waitFor(async () => (await storedScale(harness, 'subtitleScale')) === 110, 5000, 'сохранён масштаб 110');

    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await expect.poll(async () => (await subtitleBox(page)).font).toBeLessThan(before);
    await waitFor(async () => (await storedScale(harness, 'subtitleScale')) === 90, 5000, 'сохранён масштаб 90');

    // В поле ввода «+» и «−» — символы, размер не меняется.
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'search';
      document.body.append(input);
    });
    await page.locator('#search').focus();
    await page.keyboard.type('+-');
    await expect(page.locator('#search')).toHaveValue('+-');
    expect(await storedScale(harness, 'subtitleScale')).toBe(90);
  });

  test('кнопки «A−»/«A+» в окне расширения — размер меняется сразу', async ({ harness }) => {
    const { context, page, sw } = harness;
    await startSubtitles(harness);
    const before = (await subtitleBox(page)).font;
    const extensionId = new URL((await sw()).url()).host;
    const popup = await context.newPage();
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#subs-scale-value')).toHaveText('100 %');
    await popup.locator('#subs-larger').click();
    await popup.locator('#subs-larger').click();
    await expect(popup.locator('#subs-scale-value')).toHaveText('120 %');
    await waitFor(async () => (await storedScale(harness, 'subtitleScale')) === 120, 5000, 'сохранён масштаб 120');
    await expect.poll(async () => (await subtitleBox(page)).font).toBeGreaterThan(before);
  });
});

test.describe('субтитры: 200 % в небольшом плеере', () => {
  test.use({ fixture: 'youtube/watch.html?v=manual1', extraSettings: { subtitleScale: 200 } });

  test('длинная реплика уменьшается и помещается в 40 % высоты плеера', async ({ harness }) => {
    const { page } = harness;
    await startSubtitles(harness);
    const box = await subtitleBox(page);
    // Без вписывания: 4,2 % от 360 px × 2 ≈ 30 px, а реплика заняла бы больше половины плеера.
    expect(box.font).toBeLessThan(30);
    expect(box.font).toBeGreaterThanOrEqual(12);
    expect(box.height).toBeLessThanOrEqual(box.player * 0.4 + 1);
  });
});

test.describe('карточка перевода выделенного: размер', () => {
  test.use({ extraSettings: { cardScale: 150 } });

  test('при 150 % текст карточки — 21 px', async ({ harness }) => {
    const { page, send, tabId } = harness;
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('title')!);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await send({ type: 'translate-selection', tabId });
    const text = page.locator('lmt-selection-card .text');
    await expect(text).toHaveText('[RU] Python (programming language)');
    expect(await text.evaluate((el) => getComputedStyle(el).fontSize)).toBe('21px');
  });
});
