/**
 * ROADMAP шаг 7, часть Б: режим изучения — клик по слову, карточка разбора, «Мои слова», экспорт в Anki.
 * Словари — тестовые (npm run test:e2e кладёт их в dist-test/dict/). Мок-сервер отвечает на выбор
 * значения номером последнего значения, на «слово в предложении» — «слово X», переводит «[RU] …».
 */
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { ProgressMessage } from '../../src/shared/messages.ts';
import { expect, test, type Harness } from './extension.ts';

test.use({ fixture: 'learn.html' });

/** Клик по символу at текста элемента (как человек — мышью в это место). */
async function clickChar(page: Page, selector: string, at: number, modifiers: ('Alt' | 'Shift')[] = []): Promise<void> {
  const box = await page.evaluate(
    ({ selector, at }) => {
      const el = document.querySelector(selector)!;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let left = at;
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (left < node.data.length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        left -= node.data.length;
      }
      throw new Error('нет такого символа');
    },
    { selector, at },
  );
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(box.x, box.y);
  for (const key of modifiers) await page.keyboard.up(key);
}

async function learning(harness: Harness, on?: boolean): Promise<boolean> {
  const reply = (await harness.send({ type: 'learn-mode', tabId: harness.tabId, ...(on !== undefined ? { on } : {}) })) as ProgressMessage;
  return reply.progress?.learning === true;
}

const card = (page: Page) => page.locator('lmt-word-card');

test('японское слово: словарь сразу, ответы модели по мере готовности, сохранение и экспорт', async ({ harness }) => {
  const { page, server, context, sw, tabId } = harness;
  expect(await learning(harness)).toBe(true);
  await expect(page.locator('lmt-learn-badge')).toContainText('Изучение');

  await clickChar(page, '#ja', 8); // «し» в 暮らしている
  await expect(card(page).locator('.word')).toHaveText('暮くらしている');
  await expect(card(page).locator('.word rt')).toHaveText('く');
  await expect(card(page).locator('.lemma')).toHaveText('→ 暮らす 【くらす】');
  await expect(card(page).locator('ul li')).toHaveText([/^て-форма/, /^-ている/]);
  await expect(card(page).locator('.context')).toHaveText('слово 暮らしている', { timeout: 10_000 });
  await expect(card(page).locator('.sentence')).toHaveText('[RU] 祖父と二人で暮らしている。');
  await expect(card(page).locator('ol li .gloss')).toHaveText('[RU] to live; to lead a life');
  await expect(card(page).locator('.source')).toHaveText('JMdict © EDRDG, CC BY-SA 4.0');
  // Запросы: слово в предложении, предложение и значение (одно значение — выбирать нечего).
  const prompts = server.requests.map((r) => r.prompt);
  expect(prompts.some((p) => p.includes('Translate only the word "暮らしている"'))).toBe(true);
  expect(prompts.some((p) => p.includes('Which sense'))).toBe(false);

  await card(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(card(page).getByRole('button', { name: 'Сохранено ✓' })).toBeDisabled();
  const stored = await (await sw()).evaluate(async () => (await chrome.storage.local.get('vocab'))['vocab']);
  expect(Object.keys(stored as object)).toEqual(['ja:暮らす']);

  // Панель «Слова»: слово с чтением, пример, экспорт.
  const extensionId = new URL((await sw()).url()).host;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}#words`);
  await expect(panel.locator('#words-view')).toBeVisible();
  await expect(panel.locator('.word-entry .word')).toHaveText('暮くらす');
  await expect(panel.locator('.word-entry .meaning')).toHaveText('[RU] to live; to lead a life');
  await expect(panel.locator('.word-entry .example b')).toHaveText('暮らしている');
  await expect(panel.locator('#learn-toggle')).toHaveText('Режим изучения: вкл.');
  const [download] = await Promise.all([panel.waitForEvent('download'), panel.locator('#export-all').click()]);
  const text = await readFile((await download.path())!, 'utf8');
  const lines = text.split('\n');
  expect(lines.slice(0, 5)).toEqual(['#separator:tab', '#html:true', '#notetype:Basic', '#deck:LM Translate', '#tags column:3']);
  expect(lines[5]).toMatch(/^<ruby>暮<rt>く<\/rt><\/ruby>らす\t<b>\[RU\] to live; to lead a life<\/b><hr>祖父と二人で<b>暮らしている<\/b>。/);
  await expect(panel.locator('#export-new')).toBeDisabled();
});

test('несколько значений: подходящее выделено; китайское слово — пиньинь', async ({ harness }) => {
  const { page } = harness;
  await learning(harness, true);
  await clickChar(page, '#zh', 2); // 开通
  await expect(card(page).locator('.word')).toHaveText('开kāi通tōng');
  await expect(card(page).locator('ol li')).toHaveCount(2);
  // Мок отвечает номером последнего значения.
  await expect(card(page).locator('ol li').nth(1)).toHaveClass('chosen', { timeout: 10_000 });
  await expect(card(page).locator('ol li').nth(1).locator('.gloss')).toHaveText('[RU] open-minded');
});

test('слово без словаря (английский): перевод слова и предложения', async ({ harness }) => {
  const { page } = harness;
  await learning(harness, true);
  await clickChar(page, '#en', 9); // slipped
  await expect(card(page).locator('.word')).toHaveText('slipped');
  await expect(card(page).locator('.context')).toHaveText('слово slipped', { timeout: 10_000 });
  await expect(card(page).locator('.sentence')).toHaveText('[RU] He had slipped the letter under the door before anyone woke.');
  await expect(card(page).locator('ol')).toHaveCount(0);
});

test('ссылка: клик переходит, Alt+клик разбирает слово; вне режима клик ничего не открывает', async ({ harness }) => {
  const { page } = harness;
  await learning(harness, true);
  await clickChar(page, '#link', 0);
  await expect(page).toHaveURL(/#moved$/);
  await expect(card(page)).toHaveCount(0);

  await page.evaluate(() => history.replaceState(null, '', location.pathname));
  await clickChar(page, '#link', 0, ['Alt']);
  await expect(card(page).locator('.lemma')).toContainText('石炭');
  expect(page.url()).not.toContain('#moved');

  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  expect(await learning(harness, false)).toBe(false);
  await expect(page.locator('lmt-learn-badge')).toHaveCount(0);
  await clickChar(page, '#ja', 8);
  await page.waitForTimeout(300);
  await expect(card(page)).toHaveCount(0);
});

test('новое слово прерывает запросы прежнего', async ({ harness }) => {
  const { page, server } = harness;
  server.config.chunkDelayMs = 400;
  server.config.chunkSize = 2;
  await learning(harness, true);
  await clickChar(page, '#en', 9);
  await expect(card(page).locator('.word')).toHaveText('slipped');
  await clickChar(page, '#en', 20); // letter
  await expect(card(page).locator('.word')).toHaveText('letter');
  // Запросы прежнего слова (перевод «slipped» в предложении) сняты, а не дожидаются очереди.
  await expect.poll(() => server.active().filter((r) => r.prompt.includes('"slipped"')).length, { timeout: 5000 }).toBe(0);
  expect(server.requests.filter((r) => r.prompt.includes('"slipped"') && r.endedAt !== null && !r.aborted && r.status === 200).length).toBeLessThanOrEqual(1);
  await expect(card(page).locator('.context')).toHaveText('слово letter', { timeout: 15_000 });
});

test('Alt+клик по ссылке мимо букв — слово ссылки; действие Chrome («скачать ссылку») отменено всегда', async ({ harness }) => {
  const { page } = harness;
  await learning(harness, true);
  // Отменено ли действие клика: смотрим после того, как все обработчики отработали.
  await page.evaluate(() => {
    (window as unknown as { prevented: boolean[] }).prevented = [];
    window.addEventListener('click', (e) => setTimeout(() => (window as unknown as { prevented: boolean[] }).prevented.push(e.defaultPrevented)), true);
  });
  const altClick = async (x: number, y: number) => {
    await page.keyboard.down('Alt');
    await page.mouse.click(x, y);
    await page.keyboard.up('Alt');
  };
  // В отступ ссылки, левее букв.
  const pad = (await page.locator('#pad-link').boundingBox())!;
  await altClick(pad.x + 4, pad.y + 4);
  await expect(card(page).locator('.word')).toHaveText(/^新/);
  await page.keyboard.press('Escape');
  // Ссылка без текста: слова нет, но и скачивания нет.
  const empty = (await page.locator('#empty-link').boundingBox())!;
  await altClick(empty.x + 10, empty.y + 10);
  await expect.poll(() => page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented)).toEqual([true, true]);
  await expect(card(page)).toHaveCount(0);
  expect(page.url()).toContain('learn.html');
});
