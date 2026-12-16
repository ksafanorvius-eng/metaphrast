/**
 * Кэш переводов в IndexedDB (SPEC.md, «Алгоритм», шаг 5).
 * Ключ — SHA-256 от id профиля + модели + целевого языка + текста блока с метками (+ термины глоссария из блока).
 * LRU: при превышении лимита (50 МБ) удаляются давно не использованные записи.
 */

// Имя базы — с прежнего названия (LM Translate): смена имени потеряла бы накопленный кэш.
const DB_NAME = 'lm-translate';
const DB_VERSION = 1;
const STORE = 'translations';
const LAST_USED_INDEX = 'lastUsed';

export const CACHE_MAX_BYTES = 50 * 1024 * 1024;

interface CacheRecord {
  key: string;
  text: string;
  /** Примерный размер записи в байтах (строки в UTF-16). */
  size: number;
  lastUsed: number;
}

export interface CacheStats {
  bytes: number;
  entries: number;
}

export interface CacheOptions {
  maxBytes?: number;
  /** До какого размера чистить при переполнении; по умолчанию 90 % лимита. */
  targetBytes?: number;
  /** Подмена для тестов. */
  indexedDB?: IDBFactory;
  now?: () => number;
}

/**
 * @param terms — подпись терминов глоссария, найденных в блоке (glossary.termsSignature).
 *   Пустая строка не меняет ключ: записи, сделанные без глоссария, остаются в силе.
 * @param style — стиль перевода; '' и 'normal' ключ не меняют.
 */
export async function cacheKey(
  profileId: string,
  model: string,
  targetLang: string,
  text: string,
  terms = '',
  style = '',
): Promise<string> {
  const parts = [profileId, model, targetLang, text];
  if (terms) parts.push(terms);
  // С префиксом: подпись терминов не бывает такой, поэтому ключи «термины» и «стиль» не совпадут.
  if (style && style !== 'normal') parts.push(`\u0001style=${style}`);
  const data = new TextEncoder().encode(parts.join('\u0000'));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

function recordSize(key: string, text: string): number {
  return (key.length + text.length) * 2 + 64;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Транзакция IndexedDB прервана'));
  });
}

export class TranslationCache {
  private dbPromise: Promise<IDBDatabase> | null = null;
  /** Суммарный размер; считается при первом обращении и дальше ведётся на ходу. */
  private totalBytes: number | null = null;
  private readonly maxBytes: number;
  private readonly targetBytes: number;
  private readonly factory: IDBFactory | undefined;
  private readonly now: () => number;

  constructor(options: CacheOptions = {}) {
    this.maxBytes = options.maxBytes ?? CACHE_MAX_BYTES;
    this.targetBytes = options.targetBytes ?? Math.floor(this.maxBytes * 0.9);
    this.factory = options.indexedDB;
    this.now = options.now ?? Date.now;
  }

  private db(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise((resolve, reject) => {
      const request = (this.factory ?? indexedDB).open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { keyPath: 'key' });
        store.createIndex(LAST_USED_INDEX, 'lastUsed');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.dbPromise;
  }

  /** Находит переводы по ключам и отмечает их как использованные. */
  async getMany(keys: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    if (keys.length === 0) return found;
    const tx = (await this.db()).transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const now = this.now();
    for (const key of new Set(keys)) {
      const request = store.get(key);
      request.onsuccess = () => {
        const record = request.result as CacheRecord | undefined;
        if (!record) return;
        found.set(key, record.text);
        record.lastUsed = now;
        store.put(record);
      };
    }
    await done(tx);
    return found;
  }

  async putMany(entries: ReadonlyArray<{ key: string; text: string }>): Promise<void> {
    if (entries.length === 0) return;
    await this.ensureTotal();
    const tx = (await this.db()).transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const now = this.now();
    let delta = 0;
    for (const { key, text } of entries) {
      const size = recordSize(key, text);
      const old = store.get(key);
      old.onsuccess = () => {
        delta += size - ((old.result as CacheRecord | undefined)?.size ?? 0);
        store.put({ key, text, size, lastUsed: now } satisfies CacheRecord);
      };
    }
    await done(tx);
    this.totalBytes = (this.totalBytes ?? 0) + delta;
    if (this.totalBytes > this.maxBytes) await this.evict();
  }

  async stats(): Promise<CacheStats> {
    const tx = (await this.db()).transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    let bytes = 0;
    let entries = 0;
    await new Promise<void>((resolve, reject) => {
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return resolve();
        bytes += (c.value as CacheRecord).size;
        entries++;
        c.continue();
      };
      cursor.onerror = () => reject(cursor.error);
    });
    this.totalBytes = bytes;
    return { bytes, entries };
  }

  async clear(): Promise<void> {
    const tx = (await this.db()).transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await done(tx);
    this.totalBytes = 0;
  }

  private async ensureTotal(): Promise<void> {
    if (this.totalBytes === null) await this.stats();
  }

  /** Удаляет самые давно использованные записи, пока размер не станет меньше targetBytes. */
  private async evict(): Promise<void> {
    const tx = (await this.db()).transaction(STORE, 'readwrite');
    const index = tx.objectStore(STORE).index(LAST_USED_INDEX);
    let total = this.totalBytes ?? 0;
    await new Promise<void>((resolve, reject) => {
      const cursor = index.openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c || total <= this.targetBytes) return resolve();
        total -= (c.value as CacheRecord).size;
        c.delete();
        c.continue();
      };
      cursor.onerror = () => reject(cursor.error);
    });
    await done(tx);
    this.totalBytes = total;
  }
}
