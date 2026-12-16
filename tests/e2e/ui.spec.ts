/**
 * Интерфейс (ROADMAP шаг 10): попап с одним главным действием, инструменты на своих местах,
 * переключатели вместо списков, тёмная тема без светлых пятен.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './extension.ts';

async function openPopup(harness: Parameters<Parameters<typeof test>[2]>[0]['harness']): Promise<Page> {
  const { context, page, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#status-text')).toContainText('Подключено');
  return popup;
}

/** Видимые главные кнопки попапа — должна быть ровно одна. */
async function visibleMain(popup: Page): Promise<string[]> {
  const ids: string[] = [];
  for (const id of ['translate', 'stop', 'show-original']) {
    if (await popup.locator(`#${id}`).isVisible()) ids.push(id);
  }
  return ids;
}

/** Яркость цвета rgb(...) по WCAG, 0…1. */
function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Фоны заметных частей страницы: прозрачные пропускаем (их цвет — от родителя). */
async function backgrounds(page: Page, selectors: string[]): Promise<Record<string, string>> {
  return page.evaluate((list) => {
    const out: Record<string, string> = {};
    for (const sel of list) {
      for (const [i, el] of [...document.querySelectorAll(sel)].entries()) {
        if (!(el instanceof HTMLElement) || el.offsetParent === null) continue;
        const bg = getComputedStyle(el).backgroundColor;
        if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') out[`${sel}[${i}]`] = bg;
      }
    }
    return out;
  }, selectors);
}

test('главная кнопка: «Перевести страницу» → «Стоп» → «Показать оригинал» → «Показать перевод»', async ({ harness }) => {
  harness.server.config.chunkDelayMs = 40;
  const popup = await openPopup(harness);
  expect(await visibleMain(popup)).toEqual(['translate']);
  await expect(popup.locator('#translate')).toHaveText('Перевести страницу');

  await popup.locator('#translate').click();
  await expect(popup.locator('#stop')).toBeVisible();
  expect(await visibleMain(popup)).toEqual(['stop']);
  await expect(popup.locator('#progress-bar')).toBeVisible();

  harness.server.config.chunkDelayMs = 0;
  await expect(popup.locator('#show-original')).toBeVisible({ timeout: 30_000 });
  expect(await visibleMain(popup)).toEqual(['show-original']);
  await expect(popup.locator('#progress-bar')).toBeHidden();
  await expect(popup.locator('#progress')).toContainText(/^Готово за/);

  await popup.locator('#show-original').click();
  await expect(popup.locator('#translate')).toHaveText('Показать перевод');
  expect(await visibleMain(popup)).toEqual(['translate']);
});

test('инструменты внизу видны всегда; «Чтения» на английской странице неактивны', async ({ harness }) => {
  const popup = await openPopup(harness);
  for (const id of ['learn', 'ruby', 'assistant']) await expect(popup.locator(`#${id}`)).toBeVisible();
  await expect(popup.locator('#learn')).toBeEnabled();
  await expect(popup.locator('#ruby')).toBeDisabled();
  await expect(popup.locator('#subs-block')).toBeHidden();
  await expect(popup.locator('#page-lang')).toHaveText('Английский');
  // Модель — в строке состояния, отдельного выбора модели в теле попапа нет.
  await expect(popup.locator('#model')).toBeVisible();
  await expect(popup.locator('#refresh')).toHaveCount(0);
});

test('переключатель «Показ» сохраняет режим сразу', async ({ harness }) => {
  const popup = await openPopup(harness);
  const dual = popup.locator('#display-mode button[data-value="dual"]');
  await dual.click();
  await expect(dual).toHaveAttribute('aria-pressed', 'true');
  await expect(popup.locator('#display-mode button[data-value="replace"]')).toHaveAttribute('aria-pressed', 'false');
  const sw = await harness.sw();
  await expect.poll(() => sw.evaluate(async () => (await chrome.storage.sync.get('displayMode'))['displayMode'])).toBe('dual');
});

test('панель: длина ответа — переключатель рядом с полем, сохраняется', async ({ harness }) => {
  const { context, sw, tabId } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
  const detailed = panel.locator('#length button[data-value="detailed"]');
  await detailed.click();
  await expect(detailed).toHaveAttribute('aria-pressed', 'true');
  const worker = await sw();
  await expect
    .poll(() => worker.evaluate(async () => (await chrome.storage.sync.get('assistantLength'))['assistantLength']))
    .toBe('detailed');
  // Вкладки — переключатель «Помощник | Мои слова».
  await panel.locator('#tab-words').click();
  await expect(panel.locator('#tab-words')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('#words-view')).toBeVisible();
});

test('тёмная тема: попап и панель без светлых пятен', async ({ harness }) => {
  const { context, sw, tabId } = harness;
  const popup = await openPopup(harness);
  await popup.emulateMedia({ colorScheme: 'dark' });
  const popupBgs = await backgrounds(popup, ['body', 'header', 'main', 'section', 'nav', 'select', 'button']);
  expect(Object.keys(popupBgs).length).toBeGreaterThan(5);
  for (const [where, bg] of Object.entries(popupBgs)) {
    // Акцент (главная кнопка) — цветной, остальное — тёмное.
    if (where.startsWith('button') && luminance(bg) > 0.2) continue;
    expect(luminance(bg), `${where}: ${bg}`).toBeLessThan(0.05);
  }
  await expect(popup.locator('#translate')).toHaveCSS('background-color', 'rgb(106, 150, 255)');

  const extensionId = new URL((await sw()).url()).host;
  const panel = await context.newPage();
  await panel.emulateMedia({ colorScheme: 'dark' });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
  const panelBgs = await backgrounds(panel, ['body', 'header', 'main', '.composer', 'textarea', '.chip']);
  for (const [where, bg] of Object.entries(panelBgs)) expect(luminance(bg), `${where}: ${bg}`).toBeLessThan(0.05);
});

test('карточка выделенного на странице — в токенах Metaphrast, с тёмной темой', async ({ harness }) => {
  const { page, send, tabId } = harness;
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('title')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await send({ type: 'translate-selection', tabId });
  const card = page.locator('lmt-selection-card .card');
  await expect(card).toBeVisible();
  await expect(page.locator('lmt-selection-card .title')).toHaveText('Metaphrast');
  await expect(card).toHaveCSS('background-color', 'rgb(22, 24, 28)');
});

// ---------- Настройки (часть В) ----------

async function openOptions(harness: Parameters<Parameters<typeof test>[2]>[0]['harness'], hash = ''): Promise<Page> {
  const { context, sw } = harness;
  const extensionId = new URL((await sw()).url()).host;
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html${hash}`);
  await expect(options.locator('#check-result')).toContainText('Соединение есть');
  return options;
}

async function syncSettings(harness: Parameters<Parameters<typeof test>[2]>[0]['harness'], keys: string[]) {
  return (await harness.sw()).evaluate((k) => chrome.storage.sync.get(k), keys);
}

test('настройки: разделы слева, раздел в адресе, по одному на экране', async ({ harness }) => {
  const options = await openOptions(harness);
  await expect(options.locator('#section-general')).toBeVisible();
  await expect(options.locator('main section:visible')).toHaveCount(1);
  await expect(options.locator('nav a[aria-current="page"]')).toHaveText('Основное');

  await options.locator('nav a', { hasText: 'Для опытных' }).click();
  await expect(options.locator('#section-advanced')).toBeVisible();
  await expect(options.locator('#section-general')).toBeHidden();
  await expect(options.locator('nav a[aria-current="page"]')).toHaveText('Для опытных');
  expect(new URL(options.url()).hash).toBe('#advanced');

  await options.reload();
  await expect(options.locator('#section-advanced')).toBeVisible();
  await expect(options.locator('main section:visible')).toHaveCount(1);

  // «?» раскрывает подробности.
  const help = options.locator('#section-advanced button.help[aria-controls="more-concurrency"]');
  await expect(options.locator('#more-concurrency')).toBeHidden();
  await help.click();
  await expect(options.locator('#more-concurrency')).toBeVisible();
  await expect(help).toHaveAttribute('aria-expanded', 'true');
});

test('настройки сохраняются сразу, без кнопки «Сохранить»', async ({ harness }) => {
  const options = await openOptions(harness, '#translation');
  await expect(options.locator('#save')).toBeHidden();

  await options.locator('#label-hints').click();
  await expect(options.locator('#saved')).toBeVisible();
  await expect.poll(async () => (await syncSettings(harness, ['labelHints'])).labelHints).toBe(false);

  await options.locator('#display-mode button[data-value="dual"]').click();
  await expect(options.locator('#display-mode button[data-value="dual"]')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await syncSettings(harness, ['displayMode'])).displayMode).toBe('dual');

  await options.locator('#default-style button', { hasText: 'Точный' }).click();
  await expect.poll(async () => (await syncSettings(harness, ['style'])).style).toBe('precise');

  // Поле текста — сохраняется, пока печатают.
  await options.locator('nav a', { hasText: 'Изучение языка' }).click();
  await options.locator('#anki-deck').fill('Японский');
  await expect.poll(async () => (await syncSettings(harness, ['ankiDeck'])).ankiDeck).toBe('Японский');

  // Неверный адрес сервера не сохраняется.
  await options.locator('nav a', { hasText: 'Основное' }).click();
  const before = (await syncSettings(harness, ['serverUrl'])).serverUrl;
  await options.locator('#server-url').fill('не адрес');
  await options.locator('#server-url').press('Enter');
  await expect(options.locator('#check-result')).toContainText('Некорректный адрес');
  expect((await syncSettings(harness, ['serverUrl'])).serverUrl).toBe(before);

  // После перезагрузки — то же, что выбрали.
  await options.goto(options.url().replace(/#.*$/, '#translation'));
  await expect(options.locator('#label-hints')).not.toBeChecked();
  await expect(options.locator('#display-mode button[data-value="dual"]')).toHaveAttribute('aria-pressed', 'true');
});

test('настройки: языки автоперевода — поиск и фишки вместо флажков', async ({ harness }) => {
  const options = await openOptions(harness, '#sites');
  await expect(options.locator('#auto-langs .chip')).toHaveCount(0);

  await options.locator('#auto-lang-search').fill('япо');
  await expect(options.locator('#auto-lang-matches .chip')).toHaveText(['Японский']);
  await options.locator('#auto-lang-matches .chip').click();
  await expect(options.locator('#auto-langs .chip')).toHaveText(['Японский']);
  await expect(options.locator('#auto-lang-search')).toHaveValue('');

  await options.locator('#auto-lang-search').fill('нем');
  await options.locator('#auto-lang-search').press('Enter');
  await expect(options.locator('#auto-langs .chip')).toHaveText(['Японский', 'Немецкий']);
  await expect.poll(async () => (await syncSettings(harness, ['autoLangs'])).autoLangs).toEqual(['ja', 'de']);

  // Выбранный язык больше не предлагается; клик по фишке убирает язык.
  await options.locator('#auto-lang-search').fill('япо');
  await expect(options.locator('#auto-lang-matches .chip')).toHaveCount(0);
  await options.locator('#auto-langs .chip', { hasText: 'Японский' }).click();
  await expect.poll(async () => (await syncSettings(harness, ['autoLangs'])).autoLangs).toEqual(['de']);

  // Домены: сохраняются разобранными, поле приводится к списку.
  await options.locator('#never-sites').fill('https://GitHub.com/x\ngithub.com');
  await options.locator('#auto-lang-search').click();
  await expect.poll(async () => (await syncSettings(harness, ['neverSites'])).neverSites).toEqual(['github.com']);
  await expect(options.locator('#never-sites')).toHaveValue('github.com');
});

test('настройки: тёмная тема без светлых пятен', async ({ harness }) => {
  const options = await openOptions(harness);
  await options.emulateMedia({ colorScheme: 'dark' });
  await expect(options.locator('body')).toHaveCSS('background-color', 'rgb(30, 33, 38)');
  for (const hash of ['#general', '#translation', '#glossary', '#advanced']) {
    await options.evaluate((h) => (location.hash = h), hash);
    const bgs = await backgrounds(options, ['body', 'nav', 'main', 'section', '.group', 'select', 'input', 'textarea', '.seg']);
    expect(Object.keys(bgs).length).toBeGreaterThan(2);
    for (const [where, bg] of Object.entries(bgs)) {
      expect(luminance(bg), `${hash} ${where}: ${bg}`).toBeLessThan(0.05);
    }
  }
});
