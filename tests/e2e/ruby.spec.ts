/**
 * ROADMAP шаг 7, часть В: фуригана и пиньинь на странице. Словари — тестовые (dist-test/dict).
 */
import type { Page } from '@playwright/test';
import type { ProgressMessage } from '../../src/shared/messages.ts';
import { expect, test, waitFor, type Harness } from './extension.ts';

async function ruby(harness: Harness, on?: boolean): Promise<ProgressMessage> {
  return (await harness.send({ type: 'ruby-mode', tabId: harness.tabId, ...(on !== undefined ? { on } : {}) })) as ProgressMessage;
}

/** Тексты над иероглифами: «石炭(せきたん)». */
const readings = (page: Page) =>
  page.locator('ruby.lmt-ruby').evaluateAll((els) => els.map((el) => `${el.firstChild?.textContent}(${el.querySelector('rt')?.textContent})`));

test.describe('fiction-ja', () => {
  test.use({ fixture: 'fiction-ja.html' });

  test('фуригана появляется, выключение возвращает страницу точно такой, как была', async ({ harness }) => {
    const { page } = harness;
    const before = await page.evaluate(() => document.body.innerHTML);
    expect((await ruby(harness)).progress?.ruby?.on).toBe(true);
    await expect(page.locator('ruby.lmt-ruby').first()).toBeAttached();
    const shown = await readings(page);
    expect(shown).toContain('石炭(せきたん)');
    expect(shown).toContain('暮(く)');
    // Чтения не выделяются вместе с текстом.
    expect(await page.locator('ruby.lmt-ruby rt').first().evaluate((rt) => getComputedStyle(rt).userSelect)).toBe('none');
    expect((await ruby(harness)).progress?.ruby?.on).toBe(false);
    await expect(page.locator('ruby.lmt-ruby')).toHaveCount(0);
    expect(await page.evaluate(() => document.body.innerHTML)).toBe(before);
  });

  test('перевод страницы с фуриганой: чтения в модель не уходят; «Показать оригинал» — снова с фуриганой', async ({ harness }) => {
    const { page, server } = harness;
    await ruby(harness, true);
    await expect(page.locator('ruby.lmt-ruby').first()).toBeAttached();
    await harness.send({ type: 'start', tabId: harness.tabId });
    await waitFor(async () => ((await harness.progress())?.done ?? 0) > 3, 15_000, 'перевод');
    const inputs = server.requests.map((r) => r.input).join('\n');
    expect(inputs).toContain('石炭');
    expect(inputs).not.toContain('せきたん');
    await harness.send({ type: 'show-original', tabId: harness.tabId });
    await expect(page.locator('ruby.lmt-ruby').first()).toBeAttached();
    expect(await readings(page)).toContain('石炭(せきたん)');
  });

  test('абзацы ниже экрана — по прокрутке; новые на странице — сами', async ({ harness }) => {
    const { page } = harness;
    await page.evaluate(() => {
      for (let i = 0; i < 80; i++) {
        const p = document.createElement('p');
        p.textContent = i === 79 ? '最後の駅で石炭を見た。' : 'ここは長い文章です。'.repeat(3);
        if (i === 79) p.id = 'far';
        document.body.append(p);
      }
    });
    await ruby(harness, true);
    await expect(page.locator('ruby.lmt-ruby').first()).toBeAttached();
    await page.waitForTimeout(300);
    await expect(page.locator('#far ruby')).toHaveCount(0);
    await page.locator('#far').scrollIntoViewIfNeeded();
    await expect(page.locator('#far ruby.lmt-ruby')).not.toHaveCount(0);

    await page.evaluate(() => {
      const p = document.createElement('p');
      p.id = 'added';
      p.textContent = '新しい駅の石炭。';
      document.getElementById('far')!.after(p);
    });
    await expect(page.locator('#added ruby.lmt-ruby')).not.toHaveCount(0);
  });
});

test.describe('zh-news', () => {
  test.use({ fixture: 'zh-news.html' });

  test('пиньинь над каждым иероглифом', async ({ harness }) => {
    const { page } = harness;
    await ruby(harness, true);
    await expect(page.locator('ruby.lmt-ruby').first()).toBeAttached();
    const shown = await readings(page);
    expect(shown).toContain('开(kāi)');
    expect(shown).toContain('通(tōng)');
    expect((await harness.progress())?.ruby).toMatchObject({ on: true, error: null });
  });
});
