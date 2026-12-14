/**
 * Словари режима изучения в настоящем service worker (ROADMAP шаг 7, часть А).
 * Словари в dist/ есть, только если перед сборкой запускали `npm run dict`: тест проверяет оба случая.
 */
import { expect } from '@playwright/test';
import { test } from './extension.ts';
import type { DictInfoMessage } from '../../src/shared/messages.ts';

test('сведения о словарях и загрузка в service worker', async ({ harness }) => {
  const info = (await harness.send({ type: 'dict-info' })) as DictInfoMessage;
  expect(info.dictionaries.map((d) => d.lang)).toEqual(['ja', 'zh']);
  for (const dict of info.dictionaries) {
    expect(dict.loaded).toBe(false);
    expect(dict.error).toBeNull();
    if (dict.installed) {
      expect(dict.header?.format).toBe('lmt-dict');
      expect(dict.header?.attribution).toContain('CC BY-SA 4.0');
    } else expect(dict.header).toBeNull();
  }

  const loaded = (await harness.send({ type: 'dict-info', load: true })) as DictInfoMessage;
  for (const dict of loaded.dictionaries) {
    expect(dict.error).toBeNull();
    expect(dict.loaded).toBe(dict.installed);
    // Цель шага 7: загрузка словаря после пробуждения service worker ≤ 1 с (с запасом на медленную машину).
    if (dict.installed) expect(dict.loadMs).toBeLessThan(3000);
  }
});
