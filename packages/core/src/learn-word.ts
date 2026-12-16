/**
 * Разбор слова по клику (ROADMAP шаг 7): что известно из словаря сразу и что спросить у модели.
 *
 * Словарь даёт слово, чтение, словарную форму, грамматику (цепочку спряжений) и значения по-английски.
 * Модель (замер шага 7: в этом она точна) только переводит: значения — на язык пользователя, слово
 * в этом предложении, само предложение; и выбирает номер значения, подходящего к предложению.
 */
import { markedPinyin, markTone, rankZhEntries, zhWordAt } from './learn-chinese';
import { formInfo, type FormId, type LabelLang } from './learn-deinflect';
import type { JaDictionary, JaEntry, ZhDictionary } from './learn-dict';
import { deinflect } from './learn-deinflect';
import { alignReading, entriesFor, jaWordAt, matchSpans, readingFor, type JaMatch, type RubySpan } from './learn-japanese';
import { languageName } from './lang';
import type { ChatMessage } from './prompts';

export interface WordSense {
  /** Часть речи по-русски (японский) или чтение статьи (китайский, когда чтений несколько). */
  label: string;
  glosses: string[];
  /** Слово этого значения, если оно другое (омоним каной: かく — 書く или 掻く). */
  lemma?: string;
  reading?: string;
}

export interface WordInfo {
  lang: string;
  /** Где слово в абзаце (индексы UTF-16). */
  start: number;
  end: number;
  /** Слово, как оно написано на странице. */
  surface: string;
  /** Словарная форма; null — словаря нет или слово не нашлось. */
  lemma: string | null;
  /** Чтение словарной формы: кана или пиньинь со знаками тонов. */
  reading: string | null;
  /** Чтения над иероглифами слова со страницы (индексы — внутри surface). */
  ruby: RubySpan[];
  /** Чтения над иероглифами словарной формы (индексы — внутри lemma): для «Моих слов» и Anki. */
  lemmaRuby: RubySpan[];
  /** Грамматика: формы от словарной к той, что на странице. */
  grammar: { form: FormId; text: string }[];
  /** Части речи на языке подписей (по умолчанию по-русски). */
  pos: string[];
  /** Значения из словаря (по-английски) — модель выбирает номер подходящего. */
  senses: WordSense[];
  /** Номер статьи словаря — ключ для кэша и для «Моих слов». */
  entryId: string | null;
  /** Источник словаря (лицензия требует его показывать). */
  source: string | null;
}

/** Сколько значений показывать и предлагать модели на выбор. */
export const MAX_SENSES = 6;
/**
 * Слово каной с омонимами: статьи самого написания — 2 по 2 значения, статьи после снятия спряжения —
 * 2 по 3 значения (у 掻く «сгребать (снег)» — третье). Всего не больше 10 значений.
 */
const KANA_ENTRIES = 2;
const KANA_FORMS = 2;
const KANA_SENSES = 2;
const KANA_FORM_SENSES = 3;

/**
 * Омонимы слова каной: статьи самого написания (かき — 柿, 垣, 牡蠣) и статьи, найденные снятием
 * спряжения (かき — основа 書く, 掻く, 欠く). В «雪をかき» нужно второе — модель выбирает по предложению.
 */
function kanaHomonyms(dict: JaDictionary, match: JaMatch): { entry: JaEntry; base: string; senses: number }[] {
  const result = match.entries.slice(0, KANA_ENTRIES).map((entry) => ({ entry, base: match.base, senses: KANA_SENSES }));
  const seen = new Set(result.map((r) => r.entry.id));
  let added = 0;
  for (const candidate of deinflect(match.surface).slice(1)) {
    for (const entry of entriesFor(dict, candidate.text, candidate.type)) {
      if (seen.has(entry.id) || added >= KANA_FORMS) continue;
      seen.add(entry.id);
      result.push({ entry, base: candidate.text, senses: KANA_FORM_SENSES });
      added++;
    }
  }
  return result;
}
const MAX_GLOSSES = 4;

/** Части речи JMdict по-русски (самые частые; остальные — как в JMdict). */
const POS_RU: Record<string, string> = {
  n: 'существительное',
  pn: 'местоимение',
  'n-suf': 'суффикс',
  'n-pref': 'приставка',
  suf: 'суффикс',
  pref: 'приставка',
  ctr: 'счётное слово',
  num: 'числительное',
  v1: 'глагол (ичидан)',
  'v1-s': 'глагол (ичидан)',
  vk: 'глагол 来る',
  'vs-i': 'глагол する',
  'vs-s': 'глагол на する',
  vs: 'с する — глагол',
  vt: 'переходный',
  vi: 'непереходный',
  'adj-i': 'прилагательное на い',
  'adj-ix': 'прилагательное いい/よい',
  'adj-na': 'прилагательное на な',
  'adj-no': 'с の — определение',
  'adj-pn': 'определительное слово',
  'adj-t': 'прилагательное на たる',
  'adj-f': 'определение',
  adv: 'наречие',
  'adv-to': 'наречие с と',
  prt: 'частица',
  conj: 'союз',
  int: 'междометие',
  exp: 'выражение',
  'aux-v': 'вспомогательный глагол',
  aux: 'вспомогательное слово',
  'aux-adj': 'вспомогательное прилагательное',
  cop: 'связка',
};

/** Части речи JMdict по-английски (ROADMAP шаг 11). */
const POS_EN: Record<string, string> = {
  n: 'noun',
  pn: 'pronoun',
  'n-suf': 'suffix',
  'n-pref': 'prefix',
  suf: 'suffix',
  pref: 'prefix',
  ctr: 'counter',
  num: 'numeral',
  v1: 'verb (ichidan)',
  'v1-s': 'verb (ichidan)',
  vk: 'verb 来る',
  'vs-i': 'verb する',
  'vs-s': 'verb ending in する',
  vs: 'verb with する',
  vt: 'transitive',
  vi: 'intransitive',
  'adj-i': 'い-adjective',
  'adj-ix': 'adjective いい/よい',
  'adj-na': 'な-adjective',
  'adj-no': 'modifier with の',
  'adj-pn': 'pre-noun adjectival',
  'adj-t': 'たる-adjective',
  'adj-f': 'modifier',
  adv: 'adverb',
  'adv-to': 'adverb with と',
  prt: 'particle',
  conj: 'conjunction',
  int: 'interjection',
  exp: 'expression',
  'aux-v': 'auxiliary verb',
  aux: 'auxiliary',
  'aux-adj': 'auxiliary adjective',
  cop: 'copula',
};

export function posName(code: string, lang: LabelLang = 'ru'): string {
  const table = lang === 'en' ? POS_EN : POS_RU;
  if (table[code]) return table[code]!;
  if (code.startsWith('v5')) return lang === 'en' ? 'verb (godan)' : 'глагол (годан)';
  return code;
}

function posLabel(codes: readonly string[], lang: LabelLang): string {
  return [...new Set(codes.map((code) => posName(code, lang)))].join(', ');
}

/** Чтения над иероглифами слова: 掻く / かく → [掻: か]. */
export function rubyFor(word: string, reading: string): RubySpan[] {
  return piecesToSpans(alignReading(word, reading));
}

function piecesToSpans(pieces: readonly { text: string; reading?: string }[]): RubySpan[] {
  const spans: RubySpan[] = [];
  let pos = 0;
  for (const piece of pieces) {
    if (piece.reading) spans.push({ start: pos, end: pos + piece.text.length, reading: piece.reading });
    pos += piece.text.length;
  }
  return spans;
}

/** Разбор японского слова в позиции offset абзаца; labels — язык подписей (части речи, формы). */
export function analyzeJapanese(dict: JaDictionary, text: string, offset: number, labels: LabelLang = 'ru'): WordInfo | null {
  const match = jaWordAt(dict, text, offset);
  if (!match) return null;
  const entry = match.entries[0]!;
  // Нашлось по написанию иероглифами — чтение из словаря; по кане — словарная форма и есть чтение.
  const kanjiForm = entry.kanji.find((k) => k.text === match.base);
  const reading = kanjiForm ? readingFor(entry, kanjiForm.text) : null;
  const sense = (s: JaEntry['senses'][number]) => ({ label: posLabel(s.pos.filter((p) => p !== 'vt' && p !== 'vi'), labels), glosses: s.glosses.slice(0, MAX_GLOSSES) });
  // Каной записано слово с омонимами (かき — 柿, 垣, 書く, 掻く…): значения нескольких статей, у каждого — своё слово.
  const homonyms = kanjiForm ? [] : kanaHomonyms(dict, match);
  const senses: WordSense[] =
    homonyms.length > 1
      ? homonyms.flatMap(({ entry: e, base, senses: count }) => {
          const lemma = e.kanji.find((k) => !k.tags.some((t) => t === 'sK' || t === 'rK'))?.text ?? e.kanji[0]?.text;
          return e.senses.slice(0, count).map((s) => ({
            ...sense(s),
            ...(lemma ? { lemma, reading: base } : {}),
            label: lemma ? `${lemma} · ${sense(s).label}` : sense(s).label,
          }));
        })
      : entry.senses.slice(0, MAX_SENSES).map(sense);
  return {
    lang: 'ja',
    start: match.start,
    end: match.start + match.surface.length,
    surface: match.surface,
    lemma: match.base,
    reading,
    lemmaRuby: reading ? piecesToSpans(alignReading(match.base, reading)) : [],
    ruby: matchSpans(match).map((s) => ({ ...s, start: s.start - match.start, end: s.end - match.start })),
    // Формы хранятся от внешней к внутренней; показываем от словарной формы к той, что на странице.
    grammar: [...match.forms].reverse().map((form) => ({ form, text: formInfo(form, labels) })),
    // У омонимов каной часть речи — у каждого значения своя.
    pos: homonyms.length > 1 ? [] : [...new Set(entry.senses.flatMap((s) => s.pos).filter((p) => p !== 'vt' && p !== 'vi'))].map((code) => posName(code, labels)),
    senses,
    entryId: `ja:${entry.id}`,
    source: dict.header.attribution,
  };
}

/** Разбор китайского слова: статьи слова — его значения (у каждой своё чтение). */
export function analyzeChinese(dict: ZhDictionary, text: string, offset: number, locale = 'zh'): WordInfo | null {
  const match = zhWordAt(dict, text, offset, locale);
  if (!match) return null;
  const best = match.entries[0]!;
  const readings = new Set(match.entries.map((e) => e.pinyin.toLowerCase()));
  const chars = [...match.surface];
  const syllables = best.pinyin.split(' ');
  const ruby: RubySpan[] = [];
  if (syllables.length === chars.length) {
    let pos = 0;
    chars.forEach((char, i) => {
      ruby.push({ start: pos, end: pos + char.length, reading: markTone(syllables[i]!) });
      pos += char.length;
    });
  }
  const senses = rankZhEntries(match.entries)
    .flatMap((e) => (readings.size > 1 ? [{ label: markedPinyin(e.pinyin).replace(/ /g, ''), glosses: e.glosses }] : e.glosses.map((g) => ({ label: '', glosses: [g] }))))
    .slice(0, MAX_SENSES)
    .map((s) => ({ ...s, glosses: s.glosses.slice(0, MAX_GLOSSES) }));
  return {
    lang: 'zh',
    start: match.start,
    end: match.start + match.surface.length,
    surface: match.surface,
    lemma: match.surface === best.traditional ? best.traditional : best.simplified,
    reading: markedPinyin(best.pinyin).replace(/ /g, ''),
    ruby,
    lemmaRuby: ruby,
    grammar: [],
    pos: [],
    senses,
    entryId: `zh:${best.traditional}/${best.simplified}`,
    source: dict.header.attribution,
  };
}

/** Слово без словаря: граница слова по Intl.Segmenter. */
export function analyzePlain(text: string, offset: number, lang: string): WordInfo | null {
  let segment: Intl.SegmentData | undefined;
  try {
    segment = new Intl.Segmenter(lang === 'und' ? undefined : lang, { granularity: 'word' }).segment(text).containing(offset);
  } catch {
    segment = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text).containing(offset);
  }
  if (!segment || !segment.isWordLike) return null;
  return {
    lang,
    start: segment.index,
    end: segment.index + segment.segment.length,
    surface: segment.segment,
    lemma: null,
    reading: null,
    ruby: [],
    lemmaRuby: [],
    grammar: [],
    pos: [],
    senses: [],
    entryId: null,
    source: null,
  };
}

/** Самое длинное предложение, которое берём для контекста (знаков). */
const MAX_SENTENCE = 400;

/** Предложение абзаца, в котором стоит слово; слишком длинное — кусок вокруг слова. */
export function sentenceAround(text: string, start: number, end: number, lang: string): string {
  let sentence = text;
  let from = 0;
  try {
    const segments = new Intl.Segmenter(lang === 'und' ? undefined : lang, { granularity: 'sentence' }).segment(text);
    const found = segments.containing(start);
    if (found) {
      sentence = found.segment;
      from = found.index;
    }
  } catch {
    // язык не знаком Intl — весь абзац
  }
  if (sentence.length > MAX_SENTENCE) {
    const at = Math.max(0, start - from - MAX_SENTENCE / 2);
    sentence = sentence.slice(at, at + MAX_SENTENCE);
    if (end - from > at + MAX_SENTENCE) sentence = text.slice(start, Math.min(text.length, start + MAX_SENTENCE));
  }
  return sentence.replace(/\s+/g, ' ').trim();
}

// ---------- Запросы к модели ----------

/**
 * Выбор значения: «ответь номером». Проверено на Hy-MT3-7B: 3 из 3 верно, 0,1 с (docs/steps/step-7.md).
 */
export function senseMessages(sentence: string, word: string, senses: readonly WordSense[]): ChatMessage[] {
  const list = senses.map((s, i) => `${i + 1}. ${s.glosses.join('; ')}`).join('\n');
  return [
    {
      role: 'user',
      content: `Sentence: ${sentence}\nWord: ${word}\nDictionary senses:\n${list}\n\nWhich sense is used in the sentence? Answer with the number only.`,
    },
  ];
}

/** Номер значения из ответа («2», «2.», «Sense 2») — с нуля; не понять — null. */
export function parseSenseAnswer(answer: string, count: number): number | null {
  const match = /\d+/.exec(answer);
  if (!match) return null;
  const n = Number(match[0]);
  return n >= 1 && n <= count ? n - 1 : null;
}

/** Перевод слова в этом предложении: 1–3 слова. */
export function wordInContextMessages(sentence: string, word: string, targetLang: string): ChatMessage[] {
  return [
    {
      role: 'user',
      content: `Sentence: ${sentence}\n\nTranslate only the word "${word}" as it is used in this sentence into ${languageName(targetLang)}, in 1-3 words. Output only the translation.`,
    },
  ];
}

/** Короткий ответ: первая строка без кавычек, точки в конце и пояснений в скобках после неё. */
export function cleanShortAnswer(answer: string): string {
  const line = answer.trim().split('\n')[0] ?? '';
  return line
    .trim()
    .replace(/[.。]+$/, '')
    .replace(/^["«“'„]+|["»”']+$/g, '')
    .replace(/[.。]+$/, '')
    .trim()
    .slice(0, 120);
}
