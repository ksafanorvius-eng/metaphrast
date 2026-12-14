/**
 * Словари для режима изучения языка (ROADMAP шаг 7): формат файла, сборка строк и поиск.
 *
 * Файл — текст UTF-8 (в расширении лежит сжатым gzip):
 *   1-я строка — заголовок JSON (DictHeader);
 *   дальше по статье на строку: «ключ␟ключ…<TAB>данные JSON».
 * Ключи — написания, по которым статью ищут (иероглифы и кана, упрощённое и традиционное).
 *
 * Ищется по байтам, а не по одной большой строке: строка с японским текстом в V8 занимает по 2 байта
 * на символ, а байты UTF-8 английских значений — по одному. Данные статьи разбираются при обращении.
 *
 * Источники: JMdict © EDRDG, CC-CEDICT © MDBG — оба CC BY-SA 4.0 (docs/steps/step-7.md).
 */

export const DICT_FORMAT = 'lmt-dict';
export const DICT_VERSION = 1;

/** Разделитель ключей в строке: в словарных данных его нет. */
export const KEY_SEPARATOR = '\u001f';

export type DictLang = 'ja' | 'zh';

export interface DictHeader {
  format: typeof DICT_FORMAT;
  version: number;
  lang: DictLang;
  /** «JMdict», «CC-CEDICT». */
  source: string;
  /** Версия или дата исходного словаря. */
  sourceDate: string;
  /** Когда собран файл (YYYY-MM-DD). */
  built: string;
  entries: number;
  /** Строка об источнике и лицензии — показывается в интерфейсе. */
  attribution: string;
  /** Китайский: самое частое чтение иероглифа (пиньинь с цифрой тона), когда слова нет в словаре. */
  charReadings?: Record<string, string>;
}

// ---------- Японский (JMdict) ----------

export interface JaForm {
  text: string;
  /** Есть пометка частотности в JMdict (news1, ichi1, spec1…). */
  common: boolean;
  /** Пометки JMdict: rK (редкое написание), sK (только для поиска), ok (устаревшее чтение)… */
  tags: string[];
}

export interface JaKana extends JaForm {
  /** К каким написаниям иероглифами относится чтение; null — ко всем. */
  appliesTo: string[] | null;
}

export interface JaSense {
  /** Части речи JMdict: n, v5s, v1, adj-i, vs… */
  pos: string[];
  glosses: string[];
  /** Пометки: uk (обычно пишется каной), col, arch… */
  misc: string[];
  /** Только для этих написаний иероглифами / чтений; null — для всех. */
  kanjiOnly: string[] | null;
  kanaOnly: string[] | null;
  info: string;
}

export interface JaEntry {
  id: string;
  kanji: JaForm[];
  kana: JaKana[];
  senses: JaSense[];
}

/**
 * Данные статьи в файле: короткие массивы, пустые хвосты отброшены. Сами написания — только в ключах
 * строки (сначала иероглифами, потом чтения), здесь их пометки по порядку: так файл меньше на четверть.
 */
type JaKanaRow = [string, string[]?];
type JaSenseRow = [string, string[], string?, string[]?, string[]?, string?];
/** [id, пометки написаний иероглифами, чтения, значения] */
type JaRow = [string, string[], JaKanaRow[], JaSenseRow[]];

function flags(form: JaForm): string {
  return [form.common ? 'c' : '', ...form.tags].filter(Boolean).join(',');
}

function parseFlags(value: string): { common: boolean; tags: string[] } {
  const parts = value ? value.split(',') : [];
  return { common: parts.includes('c'), tags: parts.filter((p) => p !== 'c') };
}

function trimRow<T extends unknown[]>(row: T): T {
  while (row.length > 0) {
    const last = row[row.length - 1];
    if (last === undefined || last === '' || (Array.isArray(last) && last.length === 0)) row.pop();
    else break;
  }
  return row;
}

/** Строка файла для японской статьи. */
export function encodeJaEntry(entry: JaEntry): string {
  const row: JaRow = [
    entry.id,
    entry.kanji.map(flags),
    entry.kana.map((k) => trimRow<JaKanaRow>([flags(k), k.appliesTo ?? undefined])),
    entry.senses.map((s) =>
      trimRow<JaSenseRow>([s.pos.join(','), s.glosses, s.misc.join(','), s.kanjiOnly ?? undefined, s.kanaOnly ?? undefined, s.info]),
    ),
  ];
  const keys = [...entry.kanji.map((k) => k.text), ...entry.kana.map((k) => k.text)];
  return `${keys.join(KEY_SEPARATOR)}\t${JSON.stringify(row)}`;
}

function decodeJaEntry(keys: string[], json: string): JaEntry {
  const [id, kanji, kana, senses] = JSON.parse(json) as JaRow;
  const kanaTexts = keys.slice(kanji.length);
  return {
    id,
    kanji: kanji.map((f, i) => ({ text: keys[i]!, ...parseFlags(f) })),
    kana: kana.map(([f, applies], i) => ({ text: kanaTexts[i]!, ...parseFlags(f), appliesTo: applies ?? null })),
    senses: senses.map(([pos, glosses, misc, kanjiOnly, kanaOnly, info]) => ({
      pos: pos ? pos.split(',') : [],
      glosses,
      misc: misc ? misc.split(',') : [],
      kanjiOnly: kanjiOnly ?? null,
      kanaOnly: kanaOnly ?? null,
      info: info ?? '',
    })),
  };
}

// ---------- Китайский (CC-CEDICT) ----------

export interface ZhEntry {
  traditional: string;
  simplified: string;
  /** Пиньинь как в CEDICT: слоги через пробел, тон цифрой (hao3, lu:4, r5). */
  pinyin: string;
  glosses: string[];
}

type ZhRow = [string, string, string, string[]];

export function encodeZhEntry(entry: ZhEntry): string {
  const keys = [...new Set([entry.simplified, entry.traditional])];
  const row: ZhRow = [entry.traditional, entry.simplified, entry.pinyin, entry.glosses];
  return `${keys.join(KEY_SEPARATOR)}\t${JSON.stringify(row)}`;
}

function decodeZhEntry(_keys: string[], json: string): ZhEntry {
  const [traditional, simplified, pinyin, glosses] = JSON.parse(json) as ZhRow;
  return { traditional, simplified, pinyin, glosses };
}

/** Строка CC-CEDICT: «傳統 传统 [chuan2 tong3] /tradition/traditional/». null — комментарий или мусор. */
export function parseCedictLine(line: string): ZhEntry | null {
  const match = /^(\S+) (\S+) \[([^\]]*)\] \/(.*)\/\s*$/.exec(line);
  if (!match) return null;
  return { traditional: match[1]!, simplified: match[2]!, pinyin: match[3]!.trim(), glosses: match[4]!.split('/').filter(Boolean) };
}

// ---------- Файл: заголовок и поиск ----------

export class DictFormatError extends Error {}

const NEWLINE = 0x0a;
const TAB = 0x09;

/** Словарь в памяти: байты файла и указатель на данные каждой статьи по ключу. */
export class Dictionary<E> {
  readonly header: DictHeader;
  private readonly bytes: Uint8Array;
  /** Начало строки статьи по её номеру. */
  private readonly starts: Uint32Array;
  /** Ключ → номер статьи или номера. */
  private readonly index = new Map<string, number | number[]>();
  private readonly cache = new Map<number, E>();
  private readonly decoder = new TextDecoder();
  private readonly decode: (keys: string[], json: string) => E;

  constructor(bytes: Uint8Array, decode: (keys: string[], json: string) => E) {
    this.bytes = bytes;
    this.decode = decode;
    let end = bytes.indexOf(NEWLINE);
    if (end < 0) end = bytes.length;
    let header: DictHeader;
    try {
      header = JSON.parse(this.decoder.decode(bytes.subarray(0, end))) as DictHeader;
    } catch {
      throw new DictFormatError('Файл словаря повреждён: нет заголовка.');
    }
    if (header.format !== DICT_FORMAT) throw new DictFormatError('Это не файл словаря LM Translate.');
    if (header.version !== DICT_VERSION) throw new DictFormatError(`Версия словаря ${header.version}, нужна ${DICT_VERSION}: пересоберите (npm run dict).`);
    this.header = header;

    const starts: number[] = [];
    let pos = end + 1;
    while (pos < bytes.length) {
      let lineEnd = bytes.indexOf(NEWLINE, pos);
      if (lineEnd < 0) lineEnd = bytes.length;
      const tab = bytes.indexOf(TAB, pos);
      if (tab > pos && tab < lineEnd) {
        const n = starts.length;
        starts.push(pos);
        for (const key of this.decoder.decode(bytes.subarray(pos, tab)).split(KEY_SEPARATOR)) {
          const known = this.index.get(key);
          if (known === undefined) this.index.set(key, n);
          else if (typeof known === 'number') {
            if (known !== n) this.index.set(key, [known, n]);
          } else if (known[known.length - 1] !== n) known.push(n);
        }
      }
      pos = lineEnd + 1;
    }
    this.starts = Uint32Array.from(starts);
  }

  get size(): number {
    return this.starts.length;
  }

  /** Есть ли статья с таким написанием. */
  has(key: string): boolean {
    return this.index.has(key);
  }

  /** Статьи с этим написанием, в порядке файла. */
  lookup(key: string): E[] {
    const found = this.index.get(key);
    if (found === undefined) return [];
    return typeof found === 'number' ? [this.entry(found)] : found.map((n) => this.entry(n));
  }

  private entry(n: number): E {
    const cached = this.cache.get(n);
    if (cached) return cached;
    const start = this.starts[n]!;
    let end = this.bytes.indexOf(NEWLINE, start);
    if (end < 0) end = this.bytes.length;
    const tab = this.bytes.indexOf(TAB, start);
    const keys = this.decoder.decode(this.bytes.subarray(start, tab)).split(KEY_SEPARATOR);
    const entry = this.decode(keys, this.decoder.decode(this.bytes.subarray(tab + 1, end)));
    // Кэш разобранных статей: на длинной странице их тысячи, старые сбрасываются.
    if (this.cache.size >= 20000) this.cache.clear();
    this.cache.set(n, entry);
    return entry;
  }
}

export type JaDictionary = Dictionary<JaEntry>;
export type ZhDictionary = Dictionary<ZhEntry>;

/** Разбирает файл японского словаря (уже распакованный). */
export function parseJaDictionary(bytes: Uint8Array): JaDictionary {
  const dict = new Dictionary(bytes, decodeJaEntry);
  if (dict.header.lang !== 'ja') throw new DictFormatError('Это не японский словарь.');
  return dict;
}

/** Разбирает файл китайского словаря (уже распакованный). */
export function parseZhDictionary(bytes: Uint8Array): ZhDictionary {
  const dict = new Dictionary(bytes, decodeZhEntry);
  if (dict.header.lang !== 'zh') throw new DictFormatError('Это не китайский словарь.');
  return dict;
}

/** Текст файла: заголовок и строки статей. */
export function buildDictFile(header: DictHeader, lines: readonly string[]): string {
  return `${JSON.stringify(header)}\n${lines.join('\n')}\n`;
}
