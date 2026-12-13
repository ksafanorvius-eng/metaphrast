/**
 * ROADMAP шаг 4: перевод абзаца при наведении с зажатой клавишей и перевод текста в поле ввода.
 * Мок-сервер записывает запросы: по ним видно, что ушло в модель.
 */
import type { Page } from '@playwright/test';
import { expect, sleep, test, waitFor, type Harness } from './extension.ts';

/** Content script зарегистрирован для всех страниц (без доступа ко всем сайтам — для localhost). */
async function waitRegistered({ sw }: Harness, registered = true): Promise<void> {
  await waitFor(
    async () =>
      (await (await sw()).evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length > 0)) === registered,
    10_000,
    registered ? 'регистрация content script' : 'снятие регистрации',
  );
}

/** Страница перезагружена, и зарегистрированный content script уже на ней — без «Перевести». */
async function reloadWithScript(harness: Harness): Promise<void> {
  await harness.page.reload();
  await waitFor(async () => (await harness.progress()) !== null, 10_000, 'content script на странице');
}

/** Курсор над элементом. */
async function pointAt(page: Page, selector: string): Promise<void> {
  await page.locator(selector).scrollIntoViewIfNeeded();
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
}

test.describe('перевод при наведении', () => {
  test.use({ fixture: 'article.html', extraSettings: { hoverEnabled: true } });

  test('Alt + курсор над абзацем — переводится только он, перевод под абзацем; новое нажатие убирает', async ({ harness }) => {
    const { page, server } = harness;
    await waitRegistered(harness);
    await reloadWithScript(harness);
    expect(server.requests).toHaveLength(0);

    await pointAt(page, '#p5');
    await page.keyboard.down('Alt');
    await pointAt(page, '#p5');
    await waitFor(() => server.requests.length > 0 && server.active().length === 0, 10_000, 'перевод абзаца');
    await page.keyboard.up('Alt');

    const translation = page.locator('#p5 + .lmt-translation');
    await expect(translation).toContainText('[RU] Paragraph 5.');
    await expect(page.locator('#p5')).toContainText('Paragraph 5. Guido van Rossum');
    await expect(page.locator('.lmt-translation')).toHaveCount(1);
    expect(server.requests).toHaveLength(1);
    const request = server.requests[0]!;
    expect(request.input.startsWith('Paragraph 5.')).toBe(true);
    // Контекст — предыдущие абзацы в DOM.
    expect(request.prompt).toContain('[Background Information]');
    expect(request.prompt).toContain('Paragraph 4. Guido van Rossum');

    // Новое нажатие Alt над переведённым абзацем убирает перевод.
    await pointAt(page, '#p5');
    await page.keyboard.press('Alt');
    await expect(page.locator('.lmt-translation')).toHaveCount(0);
    await sleep(400);
    expect(server.requests).toHaveLength(1);
  });

  test('без клавиши — ничего; выключение снимает регистрацию', async ({ harness }) => {
    const { page, server, sw } = harness;
    await waitRegistered(harness);
    await reloadWithScript(harness);
    await pointAt(page, '#p3');
    await page.mouse.move(40, 300, { steps: 5 });
    await pointAt(page, '#p4');
    await sleep(500);
    expect(server.requests).toHaveLength(0);

    await (await sw()).evaluate(() => chrome.storage.sync.set({ hoverEnabled: false }));
    await waitRegistered(harness, false);
  });
});

test.describe('перевод при наведении: клавиша Ctrl', () => {
  test.use({ fixture: 'article.html', extraSettings: { hoverEnabled: true, hoverKey: 'Control' } });

  test('Alt не работает, Ctrl работает', async ({ harness }) => {
    const { page, server } = harness;
    await waitRegistered(harness);
    await reloadWithScript(harness);
    await pointAt(page, '#p2');
    await page.keyboard.down('Alt');
    await pointAt(page, '#p3');
    await sleep(500);
    await page.keyboard.up('Alt');
    expect(server.requests).toHaveLength(0);

    await page.keyboard.down('Control');
    await pointAt(page, '#p2');
    await waitFor(() => server.requests.length > 0, 10_000, 'перевод по Ctrl');
    await page.keyboard.up('Control');
    await expect(page.locator('#p2 + .lmt-translation')).toContainText('[RU] Paragraph 2.');
  });
});

test.describe('автоперевод, когда content script уже на странице', () => {
  test.use({ fixture: 'article.html', extraSettings: { hoverEnabled: true, autoSites: ['localhost'] } });

  test('страница переводится сама', async ({ harness }) => {
    await waitRegistered(harness);
    await harness.page.reload();
    await waitFor(
      async () => {
        const p = await harness.progress();
        return p !== null && p.total > 10 && p.pending === 0 && p.done === p.total;
      },
      30_000,
      'автоперевод',
    );
  });
});

test.describe('перевод вводимого текста', () => {
  test.use({ fixture: 'input.html' });

  async function translateInput({ send, tabId, page }: Harness): Promise<void> {
    await page.bringToFront();
    await send({ type: 'translate-input', tabId });
  }

  test('textarea: строки по отдельности, пустая строка на месте, событие input, Ctrl+Z возвращает оригинал', async ({ harness }) => {
    const { page, server } = harness;
    const original = 'Здравствуйте!\n\nПишу по поводу заказа номер 42.\n  Спасибо.';
    await page.locator('#message').fill(original);
    const inputsBefore = Number(await page.locator('#input-count').textContent());
    await translateInput(harness);
    await expect(page.locator('#message')).toHaveValue(
      '[RU] Здравствуйте!\n\n[RU] Пишу по поводу заказа номер 42.\n  [RU] Спасибо.',
    );
    expect(server.requests.at(-1)!.prompt).toContain('into English.');
    expect(Number(await page.locator('#input-count').textContent())).toBeGreaterThan(inputsBefore);

    await page.locator('#message').focus();
    await page.keyboard.press('Control+z');
    await expect(page.locator('#message')).toHaveValue(original);
  });

  test('выделенная часть поля — заменяется только она', async ({ harness }) => {
    const { page } = harness;
    await page.locator('#subject').fill('Hello, Привет мир');
    await page.locator('#subject').evaluate((el: HTMLInputElement) => el.setSelectionRange(7, 17));
    await translateInput(harness);
    await expect(page.locator('#subject')).toHaveValue('Hello, [RU] Привет мир');
  });

  test('contenteditable и поле в shadowRoot', async ({ harness }) => {
    const { page } = harness;
    await page.locator('#editor').click();
    await page.keyboard.type('Первая строка');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Вторая строка');
    await translateInput(harness);
    await expect(page.locator('#editor')).toHaveText(/\[RU\] Первая строка\s*\[RU\] Вторая строка/);

    await page.locator('#shadow-input').fill('Добрый день');
    await translateInput(harness);
    await expect(page.locator('#shadow-input')).toHaveValue('[RU] Добрый день');
  });

  test('пароль не трогается — подсказка; язык ввода из настроек', async ({ harness }) => {
    const { page, server, sw } = harness;
    await page.locator('#password').fill('секрет');
    await translateInput(harness);
    await expect(page.locator('lmt-toast')).toContainText('Поставьте курсор в поле ввода');
    await expect(page.locator('#password')).toHaveValue('секрет');
    expect(server.requests).toHaveLength(0);

    await (await sw()).evaluate(() => chrome.storage.sync.set({ inputTargetLang: 'kk' }));
    await page.locator('#subject').fill('Добрый день');
    await translateInput(harness);
    await expect(page.locator('#subject')).toHaveValue('[RU] Добрый день');
    expect(server.requests.at(-1)!.prompt).toContain('into Cyrillic Kazakh.');
  });

  test('текст уже на целевом языке — подсказка без запроса к модели', async ({ harness }) => {
    const { page, server } = harness;
    await page.locator('#subject').fill('Good morning, dear colleagues. I am writing about the order.');
    await translateInput(harness);
    await expect(page.locator('lmt-toast .toast')).toContainText('Текст уже на этом языке: английский');
    expect(server.requests).toHaveLength(0);
  });

  test('язык ввода выбирается в popup', async ({ harness }) => {
    const { context, page, sw } = harness;
    const extensionId = new URL((await sw()).url()).host;
    const popup = await context.newPage();
    await page.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#input-lang')).toHaveValue('en');
    await expect(popup.locator('label[for=input-lang]')).toContainText('Alt+I');
    await popup.locator('#input-lang').selectOption('ja');
    await waitFor(
      async () => (await (await sw()).evaluate(async () => (await chrome.storage.sync.get('inputTargetLang'))['inputTargetLang'])) === 'ja',
      5_000,
      'язык ввода сохранён',
    );
  });

  test('текст изменили, пока шёл перевод, — не заменяется, перевод в карточке', async ({ harness }) => {
    const { page, server } = harness;
    server.config.chunkDelayMs = 300;
    await page.locator('#subject').fill('Добрый день, коллеги');
    await translateInput(harness);
    await waitFor(() => server.requests.length > 0, 10_000, 'запрос к модели');
    await page.locator('#subject').press('End');
    await page.keyboard.type('!');
    await expect(page.locator('lmt-selection-card')).toContainText('[RU] Добрый день, коллеги', { timeout: 15_000 });
    await expect(page.locator('#subject')).toHaveValue('Добрый день, коллеги!');
  });
});
