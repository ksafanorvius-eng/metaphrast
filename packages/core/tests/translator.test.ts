import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { TranslationCache } from '../src/cache';
import type { GlossaryEntry } from '../src/glossary';
import type { TranslateContext } from '../src/llm-client';
import { PROFILES } from '../src/profiles';
import { lookupCached, translateAndStore } from '../src/translator';
import type { BatchItem } from '../src/types';
import { fakeChatAnswer } from './fake-server';

const profile = PROFILES.general;
const items: BatchItem[] = [
  { id: 'a', text: 'Read <1>the docs</1>.' },
  { id: 'b', text: 'Second block.' },
];

function makeCache(): TranslationCache {
  return new TranslationCache({ indexedDB: new IDBFactory() });
}

function makeFetch() {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    new Response(JSON.stringify(fakeChatAnswer(String(init?.body))), { headers: { 'Content-Type': 'application/json' } }),
  );
}

function context(fetchImpl: typeof fetch, glossary: GlossaryEntry[] = []): TranslateContext {
  return { baseUrl: 'http://localhost:1234/v1', model: 'gemma-3-12b', profile, sourceLang: 'en', targetLang: 'ru', glossary, fetchImpl };
}

const lookup = (cache: TranslationCache | null, list = items, glossary: GlossaryEntry[] = []) =>
  lookupCached(list, { profile, model: 'gemma-3-12b', targetLang: 'ru', glossary, cache });

/** Дождаться фоновой записи в кэш (translateAndStore её не ждёт). */
const settle = () => new Promise((r) => setTimeout(r, 50));

describe('lookupCached', () => {
  it('без кэша всё уходит в work, без ключей', async () => {
    const { hits, work } = await lookup(null);
    expect(hits.size).toBe(0);
    expect(work).toEqual(items.map((item) => ({ item, key: null })));
  });

  it('пустой кэш: всё в work, ключи посчитаны', async () => {
    const { hits, work } = await lookup(makeCache());
    expect(hits.size).toBe(0);
    expect(work.map((w) => w.item.id)).toEqual(['a', 'b']);
    expect(work.every((w) => /^[0-9a-f]{64}$/.test(w.key ?? ''))).toBe(true);
  });

  it('после перевода найденное отдаётся из кэша, в work — только новое', async () => {
    const cache = makeCache();
    const fetchImpl = makeFetch();
    await translateAndStore((await lookup(cache)).work, context(fetchImpl), () => {}, { cache });
    await settle();

    const extra = { id: 'c', text: 'New block.' };
    const { hits, work } = await lookup(cache, [...items, extra]);
    expect(hits).toEqual(new Map([['a', '[RU] Read <1>the docs</1>.'], ['b', '[RU] Second block.']]));
    expect(work.map((w) => w.item.id)).toEqual(['c']);
  });

  it('правка глоссария меняет ключ: блок с термином переводится заново', async () => {
    const cache = makeCache();
    const glossary = [{ source: 'docs', target: 'документация' }];
    await translateAndStore((await lookup(cache)).work, context(makeFetch()), () => {}, { cache });
    await settle();
    const { hits, work } = await lookup(cache, items, glossary);
    expect([...hits.keys()]).toEqual(['b']); // во втором блоке термина нет — ключ прежний
    expect(work.map((w) => w.item.id)).toEqual(['a']);
  });

  it('ошибка кэша: перевод продолжается без него', async () => {
    const broken = makeCache();
    vi.spyOn(broken, 'getMany').mockRejectedValue(new Error('IndexedDB недоступна'));
    const onCacheError = vi.fn();
    const { hits, work } = await lookupCached(items, { profile, model: 'm', targetLang: 'ru', cache: broken, onCacheError });
    expect(hits.size).toBe(0);
    expect(work).toEqual(items.map((item) => ({ item, key: null })));
    expect(onCacheError).toHaveBeenCalledOnce();
  });
});

describe('translateAndStore', () => {
  it('отдаёт блоки через onItem и возвращает итог', async () => {
    const onItem = vi.fn();
    const result = await translateAndStore((await lookup(null)).work, context(makeFetch()), onItem, { cache: null });
    expect(onItem).toHaveBeenCalledWith('a', '[RU] Read <1>the docs</1>.', false);
    expect(onItem).toHaveBeenCalledWith('b', '[RU] Second block.', false);
    expect(result.get('b')).toEqual({ text: '[RU] Second block.', plain: false });
  });

  it('в кэш пишутся только переводы с целыми метками', async () => {
    const cache = makeCache();
    const list = [
      { id: 'ok', text: 'Keep <1>this</1>.' },
      { id: 'lost', text: 'LOSE <1>markers</1> here.' },
    ];
    const result = await translateAndStore((await lookup(cache, list)).work, context(makeFetch()), () => {}, { cache });
    expect(result.get('lost')?.plain).toBe(true);
    await settle();
    const { hits, work } = await lookup(cache, list);
    expect([...hits.keys()]).toEqual(['ok']);
    expect(work.map((w) => w.item.id)).toEqual(['lost']);
  });

  it('ошибка записи в кэш не мешает переводу', async () => {
    const cache = makeCache();
    vi.spyOn(cache, 'putMany').mockRejectedValue(new Error('квота'));
    const onCacheError = vi.fn();
    const result = await translateAndStore((await lookup(cache)).work, context(makeFetch()), () => {}, { cache, onCacheError });
    expect(result.size).toBe(2);
    await settle();
    expect(onCacheError).toHaveBeenCalledOnce();
  });
});

describe('стиль в ключе кэша (ROADMAP шаг 3)', () => {
  it('перевод в художественном стиле не находится для обычного и наоборот', async () => {
    const cache = makeCache();
    const fetchImpl = makeFetch();
    const { work } = await lookupCached(items, { profile, model: 'gemma-3-12b', targetLang: 'ru', style: 'literary', cache });
    await translateAndStore(work, { ...context(fetchImpl), style: 'literary' }, () => {}, { cache });
    await settle();
    const literary = await lookupCached(items, { profile, model: 'gemma-3-12b', targetLang: 'ru', style: 'literary', cache });
    expect(literary.hits.size).toBe(2);
    expect((await lookup(cache)).hits.size).toBe(0);
    const normal = await lookupCached(items, { profile, model: 'gemma-3-12b', targetLang: 'ru', style: 'normal', cache });
    expect(normal.hits.size).toBe(0);
  });
});
