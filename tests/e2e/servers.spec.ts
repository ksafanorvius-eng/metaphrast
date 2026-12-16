/**
 * ROADMAP шаг 11, часть Б: другие серверы. Мок-сервер в режиме ollama ведёт себя как Ollama 0.40:
 * POST с Origin расширения — 403, /api/version, контекст модели в /api/ps.
 */
import type { Page } from '@playwright/test';
import type { StatusMessage } from '../../src/shared/messages.ts';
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

/** «Проверить» в настройках: заново узнаёт сервер (иначе service worker помнит его 15 с). */
async function check(harness: Harness): Promise<StatusMessage['status']> {
  const reply = (await harness.send({ type: 'check-server', serverUrl: `${harness.server.url}/v1` })) as StatusMessage;
  return reply.status;
}

test('Ollama: перевод проходит без OLLAMA_ORIGINS — расширение убирает Origin у своих запросов', async ({ harness }) => {
  harness.server.config.ollama = true;
  const status = await check(harness);
  expect(status.connected).toBe(true);
  expect(status.server).toBe('ollama');

  await translateAll(harness);
  await expect(harness.page.locator('#p1')).toContainText('[RU]');
  expect(harness.server.forbidden).toBe(0);
});

test('Ollama: без правила «Проверить» объясняет, что вписать в OLLAMA_ORIGINS', async ({ harness }) => {
  harness.server.config.ollama = true;
  const sw = await harness.sw();
  await check(harness); // правило поставлено
  const extensionId = new URL(sw.url()).host;
  await sw.evaluate(() => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1] }));

  const status = await check(harness);
  expect(harness.server.forbidden).toBeGreaterThan(0);
  expect(status.connected).toBe(false);
  expect(status.error).toContain(`OLLAMA_ORIGINS=chrome-extension://${extensionId}`);
});

test.describe('длинная страница', () => {
  test.use({ fixture: 'long-en.html' });

  test('Ollama с контекстом 2048: помощник отправляет столько текста, сколько помещается', async ({ harness }) => {
    const { context, server, sw, tabId, page } = harness;
    server.config.ollama = true;
    server.config.contextLength = 2048;
    expect((await check(harness)).server).toBe('ollama');

    const extensionId = new URL((await sw()).url()).host;
    const panel: Page = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`);
    await page.bringToFront();
    await panel.locator('#summary').click();
    await expect(panel.locator('#history .entry .a').last()).toContainText('Ответ помощника', { timeout: 30_000 });
    await expect(panel.locator('#history .entry .stage').last()).toBeHidden({ timeout: 30_000 });

    expect(server.requests.length).toBeGreaterThan(0);
    // ~4 символа английского текста на токен: при контексте профиля (8192) в запрос пересказа попадает ~10 000 символов.
    for (const r of server.requests) expect(r.prompt.length, `запрос ${r.id}`).toBeLessThan(2048 * 4);
    expect(server.forbidden).toBe(0);
  });
});
