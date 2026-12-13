/**
 * Перевод блоков с кэшем: «найти в кэше → перевести остальное моделью → записать в кэш».
 * Два шага раздельно: потребитель может отдать найденное сразу, а остальное поставить в свою очередь
 * (так делает service worker расширения: закэшированные блоки не ждут чужих запросов к модели).
 */
import { cacheKey, type TranslationCache } from './cache';
import { findTerms, termsSignature, type GlossaryEntry } from './glossary';
import { translateBatch, type BatchResult, type OnItem, type TranslateContext } from './llm-client';
import type { ModelProfile } from './profiles';
import type { StyleId } from './styles';
import type { BatchItem } from './types';

/** Блок, который нужно перевести моделью; key — ключ кэша (null, если кэш выключен или недоступен). */
export interface WorkItem {
  item: BatchItem;
  key: string | null;
}

export interface CacheLookupOptions {
  profile: ModelProfile;
  model: string;
  targetLang: string;
  glossary?: readonly GlossaryEntry[];
  /** Стиль перевода: входит в ключ, если он не normal. */
  style?: StyleId;
  /** null — кэш выключен: всё уходит в work. */
  cache: TranslationCache | null;
  /** Куда сообщить, что кэш недоступен (перевод при этом продолжается без него). */
  onCacheError?: (err: unknown) => void;
}

export interface CacheLookup {
  /** id блока → перевод из кэша. */
  hits: Map<string, string>;
  /** Остальные блоки, в исходном порядке. */
  work: WorkItem[];
}

/** Ищет блоки в кэше. Термины глоссария входят в ключ: после правки глоссария блок переводится заново. */
export async function lookupCached(items: readonly BatchItem[], options: CacheLookupOptions): Promise<CacheLookup> {
  const { profile, model, targetLang, glossary = [], style = 'normal', cache } = options;
  const uncached: CacheLookup = { hits: new Map(), work: items.map((item) => ({ item, key: null })) };
  if (!cache || items.length === 0) return uncached;
  try {
    const keys = await Promise.all(
      items.map((i) => cacheKey(profile.id, model, targetLang, i.text, termsSignature(findTerms([i.text], glossary)), style)),
    );
    const found = await cache.getMany(keys);
    const result: CacheLookup = { hits: new Map(), work: [] };
    items.forEach((item, i) => {
      const key = keys[i]!;
      const hit = found.get(key);
      if (hit !== undefined) result.hits.set(item.id, hit);
      else result.work.push({ item, key });
    });
    return result;
  } catch (err) {
    options.onCacheError?.(err);
    return uncached;
  }
}

export interface TranslateAndStoreOptions {
  cache: TranslationCache | null;
  /** Куда сообщить, что запись в кэш не удалась (на перевод не влияет). */
  onCacheError?: (err: unknown) => void;
}

/**
 * Переводит блоки моделью (translateBatch), отдаёт их через onItem по мере готовности и пишет в кэш
 * только окончательные переводы с целыми метками. Запись в кэш не задерживает результат.
 */
export async function translateAndStore(
  work: readonly WorkItem[],
  ctx: TranslateContext,
  onItem: OnItem,
  options: TranslateAndStoreOptions,
): Promise<BatchResult> {
  const result = await translateBatch(
    work.map((w) => w.item),
    ctx,
    onItem,
  );
  const { cache, onCacheError } = options;
  if (cache) {
    const entries = work.flatMap(({ item, key }) => {
      const r = result.get(item.id);
      return key && r && !r.plain ? [{ key, text: r.text }] : [];
    });
    if (entries.length > 0) cache.putMany(entries).catch((err: unknown) => onCacheError?.(err));
  }
  return result;
}
