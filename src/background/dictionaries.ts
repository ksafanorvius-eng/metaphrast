/**
 * Словари режима изучения (ROADMAP шаг 7) в service worker: файлы dist/dict/*.dict.gz собирает
 * `npm run dict`, сборка кладёт их в расширение. Словарь читается при первом обращении и остаётся
 * в памяти, пока жив service worker (≈ 0,4 с и ≈ 60 МБ для японского — docs/steps/step-7.md).
 * Без файла словаря режим изучения работает без чтений: только через модель.
 */
import { parseJaDictionary, parseZhDictionary, type DictHeader, type DictLang, type JaDictionary, type ZhDictionary } from '@lm-translate/core';
import type { DictInfo } from '../shared/messages';

const LOG = '[LM Translate]';

const FILES: Record<DictLang, string> = { ja: 'dict/ja.dict.gz', zh: 'dict/zh.dict.gz' };

interface Loaded<D> {
  dict: D;
  loadMs: number;
}

const loading: { ja?: Promise<Loaded<JaDictionary> | null>; zh?: Promise<Loaded<ZhDictionary> | null> } = {};
const errors: Partial<Record<DictLang, string>> = {};

/** Поток распакованного файла словаря или null, если файла нет в расширении. */
async function openFile(lang: DictLang): Promise<ReadableStream<Uint8Array> | null> {
  try {
    const response = await fetch(chrome.runtime.getURL(FILES[lang]));
    if (!response.ok || !response.body) return null;
    return response.body.pipeThrough(new DecompressionStream('gzip'));
  } catch {
    // Файла нет: Chrome отвечает на fetch несуществующего файла расширения ошибкой сети.
    return null;
  }
}

async function readAll(lang: DictLang): Promise<Uint8Array | null> {
  const stream = await openFile(lang);
  return stream ? new Uint8Array(await new Response(stream).arrayBuffer()) : null;
}

async function load<D>(lang: DictLang, parse: (bytes: Uint8Array) => D): Promise<Loaded<D> | null> {
  const started = performance.now();
  try {
    const bytes = await readAll(lang);
    if (!bytes) return null;
    const dict = parse(bytes);
    const loadMs = Math.round(performance.now() - started);
    console.info(LOG, `словарь ${lang}: ${loadMs} мс`);
    delete errors[lang];
    return { dict, loadMs };
  } catch (err) {
    console.error(LOG, `словарь ${lang}`, err);
    errors[lang] = String(err instanceof Error ? err.message : err);
    return null;
  }
}

/** Японский словарь (загружается один раз). null — нет файла или он повреждён. */
export async function getJaDictionary(): Promise<JaDictionary | null> {
  loading.ja ??= load('ja', parseJaDictionary);
  const result = await loading.ja;
  if (!result) delete loading.ja;
  return result?.dict ?? null;
}

/** Китайский словарь (загружается один раз). */
export async function getZhDictionary(): Promise<ZhDictionary | null> {
  loading.zh ??= load('zh', parseZhDictionary);
  const result = await loading.zh;
  if (!result) delete loading.zh;
  return result?.dict ?? null;
}

/** Только заголовок: первая строка файла, без распаковки всего словаря. */
async function readHeader(lang: DictLang): Promise<DictHeader | null> {
  const stream = await openFile(lang);
  if (!stream) return null;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (!text.includes('\n')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  try {
    return JSON.parse(text.slice(0, text.indexOf('\n') >= 0 ? text.indexOf('\n') : undefined)) as DictHeader;
  } catch {
    return null;
  }
}

/** Что известно о словаре; load — загрузить его (и замерить время), если ещё не загружен. */
export async function dictionaryInfo(lang: DictLang, loadNow = false): Promise<DictInfo> {
  if (loadNow) await (lang === 'ja' ? getJaDictionary() : getZhDictionary());
  const loaded = await (loading[lang] ?? Promise.resolve(null));
  const header = loaded ? loaded.dict.header : await readHeader(lang);
  const short = header ? (({ charReadings: _skip, ...rest }) => rest)(header) : null;
  return {
    lang,
    installed: header !== null,
    header: short,
    loaded: loaded !== null,
    loadMs: loaded?.loadMs ?? null,
    error: errors[lang] ?? null,
  };
}
