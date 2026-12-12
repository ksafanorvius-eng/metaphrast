/**
 * Все тестовые страницы этапа 5: переводятся целиком без ошибок, ссылки остаются ссылками,
 * а «Показать оригинал» возвращает DOM в точности как был — кроме служебного data-lmt-id:
 * по нему расширение помнит перевод, чтобы снова показать его без запросов к модели.
 */
import type { Page } from '@playwright/test';
import { expect, test, waitFor, type Harness } from './extension.ts';

/** Разметка body без служебных атрибутов расширения (только чтение, ничего не вставляется). */
function bodyWithoutIds(page: Page): Promise<string> {
  return page.evaluate(() => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll('[data-lmt-id]')) el.removeAttribute('data-lmt-id');
    return copy.innerHTML;
  });
}

const PAGES = ['docs.html', 'comments.html', 'table.html', 'hard-cases.html', 'zh-news.html', 'ja-news.html', 'kk-news.html'];

for (const fixture of PAGES) {
  test.describe(fixture, () => {
    test.use({ fixture });

    test('переводится целиком и восстанавливается без следов', async ({ harness }) => {
      const { page, send, tabId, progress } = harness;
      const originalBody = await bodyWithoutIds(page);
      const linkCount = await page.locator('a[href]').count();

      await send({ type: 'start', tabId });
      await waitFor(
        async () => {
          const p = await progress();
          return p !== null && p.total > 0 && p.pending === 0 && p.done + p.failed === p.total;
        },
        30_000,
        'перевод всей страницы',
      );
      const p = await progress();
      expect(p?.failed).toBe(0);
      await expect(page.locator('.lmt-pending')).toHaveCount(0);
      expect(await page.locator('a[href]').count(), 'ссылки не теряются').toBe(linkCount);
      expect(await page.locator('body').innerText()).toContain('[RU]');

      await send({ type: 'show-original', tabId });
      expect(await bodyWithoutIds(page)).toBe(originalBody);
    });
  });
}

test.describe('hard-cases.html: особые случаи', () => {
  test.use({ fixture: 'hard-cases.html' });

  test('текст, похожий на метки, и абзац на русском', async ({ harness }) => {
    const { page, send, tabId, progress, server } = harness;
    await send({ type: 'start', tabId });
    await waitFor(async () => (await progress())?.pending === 0 && ((await progress())?.done ?? 0) > 0, 30_000, 'перевод');

    // Абзац уже на целевом языке не отправляется модели.
    await expect(page.locator('#already-ru')).toHaveText('Этот абзац уже на русском языке, его переводить не нужно.');
    expect(server.requests.some((r) => r.prompt.includes('уже на русском'))).toBe(false);
    // «<1>» и «%%» из текста страницы — это текст: абзац переведён целиком, без меток и без разрыва пачки.
    await expect(page.locator('#literal')).toContainText('[RU] In the template, write <1> for the first argument');
    // Длинный абзац уходит частями и собирается обратно одним блоком.
    await expect(page.locator('#long')).toContainText('[RU] The history of the lighthouse');
    await expect(page.locator('#long a[href="#log"]')).toHaveCount(1);
  });
});

/** Перевод всей страницы до конца (pending = 0, все блоки переведены или с ошибкой). */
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
}

test.describe('kk-news.html: казахский → русский (ROADMAP шаг 2)', () => {
  test.use({ fixture: 'kk-news.html' });

  test('казахские блоки не пропускаются как «уже русские», русский абзац — пропускается', async ({ harness }) => {
    const { page, progress, server } = harness;
    await translateAll(harness);
    expect((await progress())?.failed).toBe(0);
    for (const id of ['#title', '#p1', '#mixed', '#quote', '#footer']) {
      await expect(page.locator(id), id).toContainText('[RU]');
    }
    await expect(page.locator('#already-ru')).toHaveText('Этот абзац написан по-русски, переводить его на русский не нужно.');
    expect(server.requests.some((r) => r.prompt.includes('написан по-русски'))).toBe(false);
  });
});

test.describe('ru-news.html: русский → казахский (ROADMAP шаг 2)', () => {
  test.use({ fixture: 'ru-news.html', extraSettings: { targetLang: 'kk' } });

  test('русские блоки переводятся, казахский абзац пропускается, в промпте — Cyrillic Kazakh', async ({ harness }) => {
    const { page, progress, server } = harness;
    await translateAll(harness);
    expect((await progress())?.failed).toBe(0);
    for (const id of ['#title', '#p1', '#p4', '#quote']) {
      await expect(page.locator(id), id).toContainText('[RU]');
    }
    await expect(page.locator('#already-kk')).toHaveText('Бұл абзац қазақ тілінде жазылған, оны қазақ тіліне аударудың қажеті жоқ.');
    expect(server.requests.some((r) => r.prompt.includes('қазақ тілінде'))).toBe(false);
    // Профиль Hy-MT3 (модель hy-mt3-mock): название языка из README Hy-MT3.
    expect(server.requests.length).toBeGreaterThan(0);
    expect(server.requests.every((r) => r.prompt.includes('into Cyrillic Kazakh.'))).toBe(true);
  });
});
