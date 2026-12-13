import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { TranslationCache, cacheKey } from '../src/cache';

function makeCache(options: { maxBytes?: number; targetBytes?: number; now?: () => number } = {}) {
  return new TranslationCache({ indexedDB: new IDBFactory(), ...options });
}

describe('cacheKey', () => {
  it('термины глоссария меняют ключ, пустые — нет', async () => {
    const plain = await cacheKey('general', 'm', 'ru', 'API');
    expect(await cacheKey('general', 'm', 'ru', 'API', '')).toBe(plain);
    expect(await cacheKey('general', 'm', 'ru', 'API', 'API\u0002АПИ')).not.toBe(plain);
  });

  it('SHA-256 в hex, зависит от профиля, модели, языка и текста', async () => {
    const key = await cacheKey('hy-mt3-7b', 'hy-mt3-7b', 'ru', 'Read <1>the docs</1>.');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await cacheKey('hy-mt3-7b', 'hy-mt3-7b', 'ru', 'Read <1>the docs</1>.')).toBe(key);
    expect(await cacheKey('general', 'hy-mt3-7b', 'ru', 'Read <1>the docs</1>.')).not.toBe(key);
    expect(await cacheKey('hy-mt3-7b', 'other-model', 'ru', 'Read <1>the docs</1>.')).not.toBe(key);
    expect(await cacheKey('hy-mt3-7b', 'hy-mt3-7b', 'uk', 'Read <1>the docs</1>.')).not.toBe(key);
    expect(await cacheKey('hy-mt3-7b', 'hy-mt3-7b', 'ru', 'Read the docs.')).not.toBe(key);
  });

  it('разделитель полей не даёт склеить разные наборы в один ключ', async () => {
    expect(await cacheKey('a', 'bc', 'ru', 'x')).not.toBe(await cacheKey('ab', 'c', 'ru', 'x'));
  });
});

describe('TranslationCache', () => {
  it('сохраняет и находит переводы, промахи не возвращает', async () => {
    const cache = makeCache();
    await cache.putMany([
      { key: 'k1', text: 'Раз' },
      { key: 'k2', text: 'Два' },
    ]);
    const found = await cache.getMany(['k1', 'k2', 'k3']);
    expect([...found]).toEqual([
      ['k1', 'Раз'],
      ['k2', 'Два'],
    ]);
  });

  it('перезапись того же ключа', async () => {
    const cache = makeCache();
    await cache.putMany([{ key: 'k', text: 'старый' }]);
    await cache.putMany([{ key: 'k', text: 'новый' }]);
    expect((await cache.getMany(['k'])).get('k')).toBe('новый');
    expect((await cache.stats()).entries).toBe(1);
  });

  it('stats и clear', async () => {
    const cache = makeCache();
    await cache.putMany([{ key: 'k', text: 'текст' }]);
    const stats = await cache.stats();
    expect(stats.entries).toBe(1);
    expect(stats.bytes).toBeGreaterThan(0);
    await cache.clear();
    expect(await cache.stats()).toEqual({ bytes: 0, entries: 0 });
    expect((await cache.getMany(['k'])).size).toBe(0);
  });

  it('LRU: при переполнении удаляются давно не использованные записи', async () => {
    let time = 0;
    // запись с ключом из 2 символов и текстом из 100 ≈ 268 байт; лимит ~ 3 записи
    const cache = makeCache({ maxBytes: 900, targetBytes: 600, now: () => time });
    const text = 'т'.repeat(100);
    time = 1;
    await cache.putMany([{ key: 'k1', text }]);
    time = 2;
    await cache.putMany([{ key: 'k2', text }]);
    time = 3;
    await cache.putMany([{ key: 'k3', text }]);
    time = 4;
    await cache.getMany(['k1']); // k1 недавно использовали — его оставить
    time = 5;
    await cache.putMany([{ key: 'k4', text }]); // переполнение → чистка до 600 байт

    const left = await cache.getMany(['k1', 'k2', 'k3', 'k4']);
    expect([...left.keys()].sort()).toEqual(['k1', 'k4']);
    expect((await cache.stats()).bytes).toBeLessThanOrEqual(600);
  });
});

describe('cacheKey: стиль (ROADMAP шаг 3)', () => {
  it('normal и пустой стиль ключ не меняют, другие стили — меняют', async () => {
    const plain = await cacheKey('hy-mt3-7b', 'm', 'ru', 'Hello');
    expect(await cacheKey('hy-mt3-7b', 'm', 'ru', 'Hello', '', 'normal')).toBe(plain);
    const literary = await cacheKey('hy-mt3-7b', 'm', 'ru', 'Hello', '', 'literary');
    const precise = await cacheKey('hy-mt3-7b', 'm', 'ru', 'Hello', '', 'precise');
    expect(new Set([plain, literary, precise]).size).toBe(3);
  });

  it('стиль и термины не путаются между собой', async () => {
    expect(await cacheKey('g', 'm', 'ru', 'x', 'literary')).not.toBe(await cacheKey('g', 'm', 'ru', 'x', '', 'literary'));
  });
});
