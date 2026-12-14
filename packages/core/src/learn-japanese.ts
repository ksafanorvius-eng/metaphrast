/**
 * Японский текст: слово под курсором и фуригана (ROADMAP шаг 7).
 *
 * Слова ищутся по словарю JMdict: с позиции берётся самый длинный кусок, который после снятия
 * спряжений (learn-deinflect) есть в словаре. Сегментатор Chrome для этого не годится: он рвёт
 * глагольные формы (亡|く|な|って).
 *
 * Чтение ставится только над иероглифами. Окончания-кана, совпадающие с чтением, снимаются:
 * 暮らしている → 暮 = くら. Слово не нашлось — чтения нет: лучше без него, чем с неверным.
 */
import { deinflect, typeOfPos, ANY_TYPE, type FormId } from './learn-deinflect';
import type { JaDictionary, JaEntry, JaKana } from './learn-dict';

export interface RubySpan {
  /** Начало и конец (не включая) в тексте — индексы UTF-16. */
  start: number;
  end: number;
  reading: string;
}

export interface JaMatch {
  start: number;
  /** Кусок текста страницы. */
  surface: string;
  /** Словарная форма, по которой нашлась статья (暮らす). */
  base: string;
  /** Формы от внешней к внутренней (пусто — слово как есть). */
  forms: FormId[];
  /** Статьи, подходящие лучше всего — первыми. */
  entries: JaEntry[];
}

/** Самое длинное слово из словаря, включая окончания спряжения. */
const MAX_WORD = 20;

const KANJI = /[\p{Script=Han}々〆ヶ]/u;
const HIRAGANA = /\p{Script=Hiragana}/u;
const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〆ー]/u;

export function isKanji(char: string): boolean {
  return KANJI.test(char) && char !== 'ヶ';
}

function hasKanji(text: string): boolean {
  for (const char of text) if (isKanji(char)) return true;
  return false;
}

/** Катакана → хирагана (для сравнения чтений). */
export function toHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** Пометки написаний, которые хуже обычных: редкое, неправильное, устаревшее, только для поиска. */
const POOR_KANJI = new Set(['rK', 'sK', 'iK', 'oK', 'io']);
const POOR_KANA = new Set(['sk', 'ok', 'rk', 'ik']);

const AFFIX_POS = new Set(['suf', 'pref', 'n-suf', 'n-pref', 'ctr']);
const DATED_MISC = new Set(['arch', 'obs', 'dated', 'rare']);

/**
 * Сколько у статьи обычных значений — не приставка, суффикс или счётное слово и не устаревшее (до 3).
 * Так 人 читается ひと, а не じん (суффикс «-ец») или にん (счётное), 前 — まえ, а не ぜん.
 */
function plainSenses(entry: JaEntry): number {
  const plain = entry.senses.filter((s) => !s.pos.every((p) => AFFIX_POS.has(p)) && !s.misc.some((m) => DATED_MISC.has(m)));
  return Math.min(3, plain.length);
}

/** Насколько хорошо статья подходит к найденному написанию: больше — лучше. */
function entryScore(entry: JaEntry, key: string): number {
  const kanji = entry.kanji.find((k) => k.text === key);
  if (kanji) {
    // Основное написание статьи: 本 у ほん — первое, у もと — второе (после 元).
    const primary = entry.kanji[0] === kanji ? 3 : 0;
    // «Обычно пишется каной»: записанное иероглифами — скорее другое слово (側 — がわ, а не そば).
    const usuallyKana = entry.senses.every((s) => s.misc.includes('uk')) ? -3 : 0;
    return (kanji.common ? 4 : 0) + (kanji.tags.some((t) => POOR_KANJI.has(t)) ? 0 : 2) + primary + usuallyKana + plainSenses(entry);
  }
  const kana = entry.kana.find((k) => k.text === key);
  if (!kana) return 0;
  // Написание каной у слова, которое обычно пишется иероглифами, подходит хуже, чем у слова «обычно каной».
  const usuallyKana = entry.kanji.length === 0 || entry.senses.some((s) => s.misc.includes('uk'));
  return (kana.common ? 4 : 0) + (usuallyKana ? 2 : 0) + (kana.tags.some((t) => POOR_KANA.has(t)) ? 0 : 1) + plainSenses(entry);
}

const PARTICLE_END = /[はがをにでともへの]$/u;

/**
 * Выражение «слово + частица», записанное иероглифами, чаще всего — просто слово и частица:
 * 今日は в «今日は遅いね» — きょう + は, а не приветствие こんにちは (оно обычно пишется каной);
 * 誰が — だれ + が, а не поэтическое たが.
 */
function isParticleExpression(match: JaMatch): boolean {
  if (!hasKanji(match.surface) || !PARTICLE_END.test(match.surface)) return false;
  const best = match.entries[0];
  const rareForm = !best?.kanji.some((k) => k.text === match.base && k.common);
  const onlyPhrase = match.entries.every((e) => e.senses.every((s) => s.pos.every((p) => p === 'int' || p === 'exp')));
  return rareForm || onlyPhrase;
}

function matchesType(entry: JaEntry, type: number): boolean {
  if (type === ANY_TYPE) return true;
  return entry.senses.some((s) => (typeOfPos(s.pos) & type) !== 0);
}

/** Статьи по тому, насколько хорошо они подходят к написанию key: лучшие первыми. */
export function rankJaEntries(entries: readonly JaEntry[], key: string): JaEntry[] {
  return [...entries].sort((a, b) => entryScore(b, key) - entryScore(a, key));
}

/** Статьи словаря для кандидата снятия спряжения (часть речи подходит к форме). */
export function entriesFor(dict: JaDictionary, text: string, type: number): JaEntry[] {
  return rankJaEntries(dict.lookup(text).filter((e) => matchesType(e, type)), text);
}

/** Самое длинное слово, которое начинается в позиции start и не длиннее maxLength. */
function longestAt(dict: JaDictionary, text: string, start: number, maxLength: number): JaMatch | null {
  for (let length = maxLength; length > 0; length--) {
    const surface = text.slice(start, start + length);
    for (const candidate of deinflect(surface)) {
      const entries = dict.lookup(candidate.text).filter((e) => matchesType(e, candidate.type));
      if (entries.length === 0) continue;
      entries.sort((a, b) => entryScore(b, candidate.text) - entryScore(a, candidate.text));
      return { start, surface, base: candidate.text, forms: candidate.forms, entries };
    }
  }
  return null;
}

/** Слово, которое начинается в позиции start, или null. */
export function matchAt(dict: JaDictionary, text: string, start: number): JaMatch | null {
  let end = start;
  while (end < text.length && end - start < MAX_WORD && JAPANESE.test(text[end]!)) end++;
  const match = longestAt(dict, text, start, end - start);
  if (match && isParticleExpression(match)) return longestAt(dict, text, start, match.surface.length - 1) ?? match;
  return match;
}

/** Чтение статьи для написания иероглифами: подходящее, частое, не устаревшее. */
export function readingFor(entry: JaEntry, kanjiText: string): string | null {
  const fits = (k: JaKana) => !k.appliesTo || k.appliesTo.includes(kanjiText);
  const usable = entry.kana.filter((k) => fits(k) && !k.tags.includes('sk'));
  const best = usable.find((k) => k.common && !k.tags.some((t) => POOR_KANA.has(t))) ?? usable.find((k) => !k.tags.some((t) => POOR_KANA.has(t))) ?? usable[0];
  return best?.text ?? null;
}

export interface FuriganaPiece {
  text: string;
  /** Чтение — только у кусков с иероглифами. */
  reading?: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Раскладка чтения по написанию: 暮らす / くらす → [暮: くら][らす]; 引き出し / ひきだし →
 * [引: ひ][き][出: だ][し]. Не разложилось — одно чтение на всё слово.
 */
export function alignReading(form: string, reading: string): FuriganaPiece[] {
  const pieces: { text: string; kanji: boolean }[] = [];
  for (const char of form) {
    const kanji = isKanji(char) || char === 'ヶ';
    const last = pieces[pieces.length - 1];
    if (last && last.kanji === kanji) last.text += char;
    else pieces.push({ text: char, kanji });
  }
  if (!pieces.some((p) => p.kanji)) return [{ text: form }];
  const pattern = pieces.map((p) => (p.kanji ? '(.+?)' : `(${escapeRegExp(toHiragana(p.text))})`)).join('');
  const match = new RegExp(`^${pattern}$`, 'u').exec(toHiragana(reading));
  if (!match) return [{ text: form, reading }];
  return pieces.map((p, i) => (p.kanji ? { text: p.text, reading: match[i + 1]! } : { text: p.text }));
}

/** 来る в формах: 来た — き, 来ない — こ, 来れば — く (по тому, что идёт за 来). */
function kuruReading(after: string): string {
  if (/^(ない|なかっ|なく|なけれ|よう|られ|れる|れれ|させ|さす|い$|ず)/.test(after)) return 'こ';
  if (/^(る|れば)/.test(after)) return 'く';
  return 'き';
}

/** Чтения над иероглифами одного найденного слова (индексы — в тексте). */
export function matchSpans(match: JaMatch): RubySpan[] {
  const entry = match.entries[0];
  if (!entry || !hasKanji(match.surface)) return [];
  // Редкое историческое слово вместо имени (上野 — こうずけ, старая провинция; обычно это うえの):
  // лучше без чтения.
  const frequent = entry.kanji.some((k) => k.common) || entry.kana.some((k) => k.common);
  if (!frequent && entry.senses.every((s) => s.misc.some((m) => m === 'hist' || DATED_MISC.has(m)))) return [];
  // Написание, по которому нашлась статья; если нашлась по чтению — иероглифов в нём нет.
  const form = entry.kanji.find((k) => k.text === match.base)?.text;
  if (!form) return [];
  const reading = readingFor(entry, form);
  if (!reading) return [];
  // Общее начало формы со страницы и словарной формы: основа, где иероглифы не меняются.
  let common = 0;
  while (common < form.length && common < match.surface.length && form[common] === match.surface[common]) common++;
  const spans: RubySpan[] = [];
  let offset = 0;
  for (const piece of alignReading(form, reading)) {
    const end = offset + piece.text.length;
    if (piece.reading && end <= common) {
      let text = piece.reading;
      if (form.endsWith('来る') && piece.text === '来' && offset === form.length - 2) text = kuruReading(match.surface.slice(end));
      spans.push({ start: match.start + offset, end: match.start + end, reading: text });
    }
    offset = end;
  }
  return spans;
}

// ---------- Числа и счётные слова ----------

const DIGITS: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const BIG: Record<string, number> = { 万: 10_000, 億: 100_000_000 };
const NUMERAL = /[〇零一二三四五六七八九十百千万億]/u;

/** Число из иероглифов: 十七 → 17, 三百五 → 305, 二〇二六 → 2026. null — не число. */
export function parseKanjiNumber(text: string): number | null {
  if (!text) return null;
  // Запись цифрами подряд: 二〇二六.
  if ([...text].every((c) => c in DIGITS) && text.length > 1) return Number([...text].map((c) => DIGITS[c]).join(''));
  let total = 0;
  let section = 0;
  let digit: number | null = null;
  for (const char of text) {
    if (char in DIGITS) {
      if (digit !== null) return null;
      digit = DIGITS[char]!;
    } else if (char in UNITS) {
      section += (digit ?? 1) * UNITS[char]!;
      digit = null;
    } else if (char in BIG) {
      total += (section + (digit ?? 0) || 1) * BIG[char]!;
      section = 0;
      digit = null;
    } else return null;
  }
  return total + section + (digit ?? 0);
}

const DIGIT_READING = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];

function readBelow10000(n: number): string {
  let out = '';
  const thousands = Math.floor(n / 1000);
  const hundreds = Math.floor((n % 1000) / 100);
  const tens = Math.floor((n % 100) / 10);
  const ones = n % 10;
  if (thousands) out += thousands === 1 ? 'せん' : thousands === 3 ? 'さんぜん' : thousands === 8 ? 'はっせん' : `${DIGIT_READING[thousands]}せん`;
  if (hundreds) {
    out += hundreds === 1 ? 'ひゃく' : hundreds === 3 ? 'さんびゃく' : hundreds === 6 ? 'ろっぴゃく' : hundreds === 8 ? 'はっぴゃく' : `${DIGIT_READING[hundreds]}ひゃく`;
  }
  if (tens) out += tens === 1 ? 'じゅう' : `${DIGIT_READING[tens]}じゅう`;
  if (ones) out += DIGIT_READING[ones];
  return out;
}

/** Чтение числа: 17 → じゅうなな, 300 → さんびゃく, 0 → ゼロ. */
export function readNumber(n: number): string {
  if (n === 0) return 'ぜろ';
  let out = '';
  const oku = Math.floor(n / 100_000_000);
  const man = Math.floor((n % 100_000_000) / 10_000);
  const rest = n % 10_000;
  if (oku) out += `${readBelow10000(oku)}おく`;
  if (man) out += `${readBelow10000(man)}まん`;
  return out + readBelow10000(rest);
}

/**
 * Счётные слова со сменой звука после числа. kind:
 *   h — ほん → いっぽん, さんぼん, ろっぽん, はっぽん, じゅっぽん;
 *   k, s, t — いっ-, はっ-, じゅっ- (у k ещё ろっ-);
 *   plain — без изменений.
 * g3 — после 3 озвончается (さんがい, さんげん, さんぞく).
 */
interface Counter {
  reading: string;
  kind: 'h' | 'k' | 's' | 't' | 'plain';
  g3?: string;
  /** Особые чтения для чисел (よじ, ついたち…). */
  special?: Record<number, string>;
}

const COUNTERS: Record<string, Counter> = {
  本: { reading: 'ほん', kind: 'h' },
  匹: { reading: 'ひき', kind: 'h' },
  杯: { reading: 'はい', kind: 'h' },
  泊: { reading: 'はく', kind: 'h' },
  発: { reading: 'はつ', kind: 'h' },
  歩: { reading: 'ほ', kind: 'h' },
  分: { reading: 'ふん', kind: 'h', special: { 3: 'さんぷん', 4: 'よんぷん' } },
  個: { reading: 'こ', kind: 'k' },
  回: { reading: 'かい', kind: 'k' },
  階: { reading: 'かい', kind: 'k', g3: 'さんがい' },
  軒: { reading: 'けん', kind: 'k', g3: 'さんげん' },
  件: { reading: 'けん', kind: 'k' },
  曲: { reading: 'きょく', kind: 'k' },
  課: { reading: 'か', kind: 'k' },
  巻: { reading: 'かん', kind: 'k' },
  冊: { reading: 'さつ', kind: 's' },
  歳: { reading: 'さい', kind: 's', special: { 20: 'はたち' } },
  才: { reading: 'さい', kind: 's' },
  足: { reading: 'そく', kind: 's', g3: 'さんぞく' },
  週: { reading: 'しゅう', kind: 's' },
  頭: { reading: 'とう', kind: 't' },
  通: { reading: 'つう', kind: 't' },
  点: { reading: 'てん', kind: 't' },
  着: { reading: 'ちゃく', kind: 't' },
  人: { reading: 'にん', kind: 'plain', special: { 1: 'ひとり', 2: 'ふたり', 4: 'よにん' } },
  枚: { reading: 'まい', kind: 'plain' },
  台: { reading: 'だい', kind: 'plain' },
  年: { reading: 'ねん', kind: 'plain', special: { 4: 'よねん' } },
  円: { reading: 'えん', kind: 'plain', special: { 4: 'よえん' } },
  番: { reading: 'ばん', kind: 'plain' },
  度: { reading: 'ど', kind: 'plain' },
  秒: { reading: 'びょう', kind: 'plain' },
  名: { reading: 'めい', kind: 'plain' },
  倍: { reading: 'ばい', kind: 'plain' },
  号: { reading: 'ごう', kind: 'plain' },
  時: { reading: 'じ', kind: 'plain', special: { 4: 'よじ', 7: 'しちじ', 9: 'くじ' } },
  月: { reading: 'がつ', kind: 'plain', special: { 4: 'しがつ', 7: 'しちがつ', 9: 'くがつ' } },
  日: {
    reading: 'にち',
    kind: 'plain',
    special: {
      1: 'ついたち', 2: 'ふつか', 3: 'みっか', 4: 'よっか', 5: 'いつか', 6: 'むいか', 7: 'なのか', 8: 'ようか', 9: 'ここのか',
      10: 'とおか', 14: 'じゅうよっか', 20: 'はつか', 24: 'にじゅうよっか',
    },
  },
  時間: { reading: 'じかん', kind: 'plain', special: { 4: 'よじかん', 9: 'くじかん' } },
  週間: { reading: 'しゅうかん', kind: 's' },
  年間: { reading: 'ねんかん', kind: 'plain', special: { 4: 'よねんかん' } },
  か月: { reading: 'かげつ', kind: 'k' },
  ヶ月: { reading: 'かげつ', kind: 'k' },
  カ月: { reading: 'かげつ', kind: 'k' },
  ヵ月: { reading: 'かげつ', kind: 'k' },
};

const VOICED: Record<string, string> = { は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
const HALF: Record<string, string> = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };

/** Чтение «число + счётное слово»: 6 本 → ろっぽん, 3 階 → さんがい, 20 歳 → はたち. */
export function readCounted(n: number, counter: Counter): string {
  const special = counter.special?.[n];
  if (special) return special;
  const number = readNumber(n);
  const ones = n % 10;
  const lastUnit = n % 10 === 0 ? (n % 100 === 0 ? (n % 1000 === 0 ? 1000 : 100) : 10) : 1;
  const first = counter.reading[0]!;
  const tail = counter.reading.slice(1);
  if (n === 3 && counter.g3) return counter.g3;
  const geminate = (num: string) => `${num.slice(0, -1)}っ`;
  if (counter.kind === 'plain') return number + counter.reading;
  // Последняя часть числа: 1, 6, 8 — одна цифра; 10, 100 — круглые.
  const small = lastUnit === 1 && [1, 6, 8].includes(ones);
  const round = lastUnit === 10 || lastUnit === 100;
  if (counter.kind === 'h') {
    if (small || round) {
      const num = lastUnit === 10 ? `${number.slice(0, -'じゅう'.length)}じゅっ` : geminate(number);
      return num + HALF[first] + tail;
    }
    if ((lastUnit === 1 && ones === 3) || lastUnit === 1000) return number + VOICED[first] + tail;
    return number + counter.reading;
  }
  // k, s, t: 1, 8, 10 (и 6 у k) — с удвоением; 100 — тоже.
  const doubles = (lastUnit === 1 && (ones === 1 || ones === 8 || (counter.kind === 'k' && ones === 6))) || round;
  if (doubles) {
    const num = lastUnit === 10 ? `${number.slice(0, -'じゅう'.length)}じゅっ` : geminate(number);
    return num + counter.reading;
  }
  return number + counter.reading;
}

/** Длинное счётное слово сначала: 時間 раньше 時. */
const COUNTER_KEYS = Object.keys(COUNTERS).sort((a, b) => b.length - a.length);

function counterAt(text: string, pos: number): string | null {
  return COUNTER_KEYS.find((key) => text.startsWith(key, pos)) ?? null;
}

interface NumberToken {
  start: number;
  end: number;
  reading: string;
}

/** Число иероглифами (и счётное слово за ним) или цифрами со счётным словом. */
function numberAt(text: string, pos: number): NumberToken | null {
  let end = pos;
  while (end < text.length && NUMERAL.test(text[end]!)) end++;
  const kanjiDigits = end > pos;
  if (!kanjiDigits) {
    // Цифры: 6本 — чтение только над счётным словом.
    while (end < text.length && /[0-9０-９]/.test(text[end]!)) end++;
    if (end === pos) return null;
    const value = Number(text.slice(pos, end).replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10)));
    const key = counterAt(text, end);
    if (!key || !Number.isFinite(value)) return null;
    const whole = readCounted(value, COUNTERS[key]!);
    // Особое чтение (4日 — よっか, 2人 — ふたり) не делится на число и счётное слово: целиком над ним.
    if (COUNTERS[key]!.special?.[value]) return { start: end, end: end + key.length, reading: whole };
    const number = readNumber(value);
    // Над цифрами чтения нет: над счётным словом — то, что остаётся после числа (ろっ|ぽん → ぽん).
    let common = 0;
    while (common < whole.length && whole[common] === number[common]) common++;
    const counterReading = whole.slice(common).replace(/^っ/, '');
    return { start: end, end: end + key.length, reading: counterReading || whole };
  }
  const value = parseKanjiNumber(text.slice(pos, end));
  if (value === null) return null;
  const key = counterAt(text, end);
  if (key) return { start: pos, end: end + key.length, reading: readCounted(value, COUNTERS[key]!) };
  return { start: pos, end, reading: readNumber(value) };
}

// ---------- Фуригана абзаца ----------

interface Token {
  start: number;
  end: number;
  /** Слово из словаря. */
  match: JaMatch | null;
  /** Число или счётное слово: готовое чтение. */
  numberSpan: RubySpan | null;
  /** Найдено в словаре (или число); false — неизвестный иероглиф. */
  known: boolean;
  /** Иероглифов в куске: одиночные куски подозрительны внутри цепочки иероглифов. */
  kanji: number;
}

/** Иероглифов в куске (ヶ считается: 霧|ヶ|浜 — цепочка одиночных). */
function kanjiCount(text: string): number {
  let n = 0;
  for (const char of text) if (KANJI.test(char)) n++;
  return n;
}

function wordToken(match: JaMatch): Token {
  return { start: match.start, end: match.start + match.surface.length, match, numberSpan: null, known: true, kanji: kanjiCount(match.surface) };
}

/** Кусок с позиции pos: число, самое длинное слово или неизвестный символ. */
function tokenAt(dict: JaDictionary, text: string, pos: number): Token {
  const char = text[pos]!;
  let match = JAPANESE.test(char) ? matchAt(dict, text, pos) : null;
  // Слово с хираганы, которое разрезает цепочку иероглифов: «と金» (термин сёги) в 火曜日と金曜日 —
  // это частица と и 金曜日. Берётся только часть до иероглифов.
  if (match && HIRAGANA.test(char) && KANJI.test(text[pos + match.surface.length] ?? '') && KANJI.test(match.surface[match.surface.length - 1]!)) {
    const firstKanji = [...match.surface].findIndex((c) => KANJI.test(c));
    match = firstKanji > 0 ? longestAt(dict, text, pos, firstKanji) : null;
  }
  const number = numberAt(text, pos);
  // Число побеждает, если словарное слово короче его: 十七歳, 六本. Слово той же длины или длиннее —
  // словарное: 一日 (いちにち), 二人, 十分.
  if (number && (!match || pos + match.surface.length < number.end)) {
    return { start: pos, end: number.end, match: null, numberSpan: number, known: true, kanji: kanjiCount(text.slice(pos, number.end)) };
  }
  if (match) return wordToken(match);
  return { start: pos, end: pos + 1, match: null, numberSpan: null, known: !KANJI.test(char), kanji: KANJI.test(char) ? 1 : 0 };
}

/**
 * Цепочка иероглифов делится на наименьшее число слов, а при равенстве первое слово — короче:
 * 奥沢地区 → 奥|沢|地区 (а не 奥|沢地|区, как дал бы жадный поиск слева), 東京都庁 → 東京|都庁.
 * Последнее слово может выходить за цепочку окончанием: 勉強した, 運転できる.
 */
function segmentRun(dict: JaDictionary, text: string, start: number, end: number): Token[] {
  const n = end - start;
  const options: Token[][] = [];
  for (let i = 0; i < n; i++) {
    const pos = start + i;
    const list: Token[] = [tokenAt(dict, text, pos)];
    for (let j = end; j > pos; j--) {
      if (list.some((t) => t.end === j)) continue;
      const key = text.slice(pos, j);
      const entries = dict.lookup(key);
      if (entries.length === 0) continue;
      entries.sort((a, b) => entryScore(b, key) - entryScore(a, key));
      list.push(wordToken({ start: pos, surface: key, base: key, forms: [], entries }));
    }
    options.push(list);
  }
  // При равенстве: слово с окончанием за цепочкой (仕組み, 出向く) лучше слова только из иероглифов
  // (仕組, 出向 — しゅっこう); иначе короче.
  const better = (a: Token, b: Token) => (a.end > end) !== (b.end > end) ? a.end > end : a.end < b.end;
  // best[i] — наименьшее число кусков от i до конца цепочки и первый кусок.
  const best: { count: number; token: Token | null }[] = new Array(n + 1);
  best[n] = { count: 0, token: null };
  for (let i = n - 1; i >= 0; i--) {
    let choice: { count: number; token: Token | null } = { count: Infinity, token: null };
    for (const token of options[i]!) {
      const next = Math.min(n, token.end - start);
      const count = 1 + best[next]!.count;
      if (count < choice.count || (count === choice.count && choice.token && better(token, choice.token))) choice = { count, token };
    }
    best[i] = choice;
  }
  const tokens: Token[] = [];
  for (let i = 0; i < n; ) {
    const token = best[i]!.token!;
    tokens.push(token);
    i = token.end - start;
  }
  return tokens;
}

/** Слова абзаца по порядку: словарные, числа и неизвестные символы. */
function tokenize(dict: JaDictionary, text: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < text.length) {
    const char = text[pos]!;
    if (!JAPANESE.test(char) && !/[0-9０-９]/.test(char)) {
      pos++;
      continue;
    }
    let runEnd = pos;
    while (runEnd < text.length && KANJI.test(text[runEnd]!)) runEnd++;
    if (runEnd - pos >= 2) {
      const run = segmentRun(dict, text, pos, runEnd);
      tokens.push(...run);
      pos = run[run.length - 1]!.end;
      continue;
    }
    const token = tokenAt(dict, text, pos);
    tokens.push(token);
    pos = token.end;
  }
  return tokens;
}

const AFFIX_ENTRY = (e: JaEntry) => e.senses.some((s) => s.pos.some((p) => AFFIX_POS.has(p)));

/**
 * Фуригана абзаца: где и какое чтение.
 * - Одиночный иероглиф рядом с другим одиночным или неизвестным — скорее всего часть имени
 *   (佐倉美咲, 山田先生, 源三): чтения одиночных иероглифов там почти наверняка неверны и не ставятся.
 * - Одиночный иероглиф после составного слова — суффикс: 図書館車 — しゃ, а не くるま.
 */
export function furigana(dict: JaDictionary, text: string): RubySpan[] {
  const tokens = tokenize(dict, text);
  const spans: RubySpan[] = [];
  const joins = (char: string | undefined) => char !== undefined && KANJI.test(char);
  const lone = (t: Token | undefined) => t !== undefined && (!t.known || (t.kanji === 1 && !(t.numberSpan && t.end - t.start > 1)));
  let i = 0;
  while (i < tokens.length) {
    // Куски, идущие подряд и стыкующиеся иероглифами: …漢|字… — одна цепочка (ヶ тоже связывает: 霧ヶ浜).
    let j = i + 1;
    while (j < tokens.length && tokens[j]!.start === tokens[j - 1]!.end && joins(text[tokens[j]!.start]) && joins(text[tokens[j - 1]!.end - 1])) j++;
    const chain = tokens.slice(i, j);
    chain.forEach((token, k) => {
      if (lone(token) && (lone(chain[k - 1]) || lone(chain[k + 1]))) return;
      if (token.numberSpan) {
        spans.push(token.numberSpan);
        return;
      }
      let match = token.match;
      if (!match) return;
      const previous = chain[k - 1];
      if (token.kanji === 1 && previous && previous.kanji >= 2 && match.entries.some(AFFIX_ENTRY)) {
        match = { ...match, entries: [...match.entries.filter(AFFIX_ENTRY), ...match.entries.filter((e) => !AFFIX_ENTRY(e))] };
      }
      spans.push(...matchSpans(match));
    });
    i = j;
  }
  return spans;
}

/**
 * Слово под курсором: кусок абзаца (так же, как для фуриганы), в котором стоит позиция. Попали в имя
 * или неизвестный иероглиф — самое длинное словарное слово с этой позиции.
 */
export function jaWordAt(dict: JaDictionary, text: string, offset: number): JaMatch | null {
  if (offset < 0 || offset >= text.length || !JAPANESE.test(text[offset]!)) return null;
  const token = tokenize(dict, text).find((t) => t.start <= offset && offset < t.end);
  if (token?.match) return token.match;
  return matchAt(dict, text, offset);
}
