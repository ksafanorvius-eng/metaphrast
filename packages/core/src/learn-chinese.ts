/**
 * Китайский текст: пиньинь над иероглифами и слово под курсором (ROADMAP шаг 7).
 *
 * Слова — по Intl.Segmenter (словарь ICU, есть и в Chrome, и в Node): китайский он делит хорошо.
 * Чтение слова — из CC-CEDICT, чтобы многозначные иероглифы читались по слову (银行 — háng, 行走 — xíng).
 * Слова нет в словаре — сначала самые длинные словарные куски внутри него, потом чтение иероглифа:
 * для служебных — по таблице ниже, для остальных — самое частое в словах словаря (собрано при сборке).
 * Тоны не меняются по сандхи (一 — yī, 不 — bù), как в словарях.
 */
import type { RubySpan } from './learn-japanese';
import type { ZhDictionary, ZhEntry } from './learn-dict';

const HAN = /\p{Script=Han}/u;

/**
 * Чтения служебных и частых иероглифов вне слов. Частота в словах словаря для них врёт: 还 в словах
 * чаще huán (归还), а отдельно почти всегда hái; 得 после глагола — de.
 */
const CHAR_DEFAULTS: Record<string, string> = {
  了: 'le5', 的: 'de5', 着: 'zhe5', 得: 'de5', 地: 'di4', 还: 'hai2', 還: 'hai2', 都: 'dou1', 更: 'geng4', 应: 'ying1', 應: 'ying1',
  么: 'me5', 麼: 'me5', 们: 'men5', 們: 'men5', 吗: 'ma5', 嗎: 'ma5', 呢: 'ne5', 吧: 'ba5', 啊: 'a5', 过: 'guo4', 過: 'guo4',
  会: 'hui4', 會: 'hui4', 要: 'yao4', 没: 'mei2', 沒: 'mei2', 和: 'he2', 只: 'zhi3', 少: 'shao3', 长: 'chang2', 長: 'chang2',
  种: 'zhong3', 種: 'zhong3', 中: 'zhong1', 大: 'da4', 好: 'hao3', 看: 'kan4', 说: 'shuo1', 說: 'shuo1', 那: 'na4', 哪: 'na3',
  一: 'yi1', 不: 'bu4', 个: 'ge4', 個: 'ge4', 给: 'gei3', 給: 'gei3', 把: 'ba3', 被: 'bei4', 将: 'jiang1', 將: 'jiang1',
  干: 'gan4', 乐: 'le4', 樂: 'le4', 发: 'fa1', 發: 'fa1', 便: 'bian4', 重: 'zhong4', 行: 'xing2', 觉: 'jue2', 覺: 'jue2',
};

/** Слог CEDICT → пиньинь со знаком тона: hao3 → hǎo, lu:4 → lǜ, r5 → r. */
export function markTone(syllable: string): string {
  const match = /^([A-Za-zü:]+?)([1-5])?$/.exec(syllable.trim());
  if (!match) return syllable;
  let letters = match[1]!.replace(/u:|v/g, 'ü').replace(/U:|V/g, 'Ü');
  const tone = Number(match[2] ?? 5);
  if (tone === 5) return letters;
  const marks: Record<string, string> = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', ü: 'ǖǘǚǜ' };
  const lower = letters.toLowerCase();
  // Знак — над a или e; в ou — над o; иначе над последней гласной.
  let index = lower.search(/[ae]/);
  if (index < 0) index = lower.indexOf('ou');
  if (index < 0) {
    for (let i = lower.length - 1; i >= 0; i--) {
      if ('iouü'.includes(lower[i]!)) {
        index = i;
        break;
      }
    }
  }
  if (index < 0) return letters;
  const vowel = lower[index]!;
  let marked = marks[vowel]![tone - 1]!;
  if (letters[index] !== vowel) marked = marked.toUpperCase();
  letters = letters.slice(0, index) + marked + letters.slice(index + 1);
  return letters;
}

/** Пиньинь всего слова со знаками тонов: «kai1 tong1» → «kāitōng». */
export function markedPinyin(pinyin: string): string {
  return pinyin.split(' ').map(markTone).join(' ');
}

const NOT_PREFERRED = /^(old )?variant of|^surname |^(archaic|old) /;

/** Статьи слова: сначала обычные слова (строчный пиньинь), потом имена и варианты написания. */
export function rankZhEntries(entries: readonly ZhEntry[]): ZhEntry[] {
  const score = (e: ZhEntry) => (/^[A-Z]/.test(e.pinyin) ? 0 : 2) + (NOT_PREFERRED.test(e.glosses[0] ?? '') ? 0 : 1);
  return [...entries].sort((a, b) => score(b) - score(a));
}

/** Слоги, которые читаются над иероглифами: один на иероглиф. null — не совпало число. */
function syllablesFor(word: string, entry: ZhEntry): string[] | null {
  const chars = [...word];
  const syllables = entry.pinyin.split(' ').filter(Boolean);
  if (syllables.length !== chars.length) return null;
  // Глагол + 了: сегментатор склеивает их в слово, а словарь читает его как идиому (到了 dào liǎo —
  // «в конце концов»). В тексте это почти всегда частица le. Кроме 不了 и 得了 (bù liǎo — «не смочь»).
  if (chars.length === 2 && chars[1] === '了' && syllables[1] === 'liao3' && !'不得'.includes(chars[0]!)) return [syllables[0]!, 'le5'];
  return syllables;
}

function charReading(dict: ZhDictionary, char: string): string | null {
  const fixed = CHAR_DEFAULTS[char];
  if (fixed) return fixed;
  const frequent = dict.header.charReadings?.[char];
  if (frequent) return frequent;
  const entry = rankZhEntries(dict.lookup(char))[0];
  return entry && syllablesFor(char, entry) ? entry.pinyin.toLowerCase() : null;
}

/** Чтения одного куска текста: словом из словаря, его частями или по иероглифам. */
function readWord(dict: ZhDictionary, word: string, start: number, out: RubySpan[]): void {
  const chars = [...word];
  let offset = start;
  let i = 0;
  while (i < chars.length) {
    // Самый длинный словарный кусок с этого иероглифа (одиночный — только если он не служебный).
    let taken = 0;
    for (let length = chars.length - i; length > 1; length--) {
      const piece = chars.slice(i, i + length).join('');
      const entry = rankZhEntries(dict.lookup(piece))[0];
      const syllables = entry ? syllablesFor(piece, entry) : null;
      if (!syllables) continue;
      for (let k = 0; k < length; k++) {
        const char = chars[i + k]!;
        if (HAN.test(char)) out.push({ start: offset, end: offset + char.length, reading: markTone(syllables[k]!) });
        offset += char.length;
      }
      taken = length;
      break;
    }
    if (taken) {
      i += taken;
      continue;
    }
    const char = chars[i]!;
    const reading = HAN.test(char) ? charReading(dict, char) : null;
    if (reading) out.push({ start: offset, end: offset + char.length, reading: markTone(reading) });
    offset += char.length;
    i++;
  }
}

/** Пиньинь абзаца: над каждым иероглифом — свой слог. */
export function pinyin(dict: ZhDictionary, text: string, locale = 'zh'): RubySpan[] {
  const spans: RubySpan[] = [];
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
  for (const { segment, index } of segmenter.segment(text)) {
    if (HAN.test(segment)) readWord(dict, segment, index, spans);
  }
  return spans;
}

/**
 * Самое частое чтение каждого иероглифа (собирается при сборке словаря): сколько раз оно встречается
 * в словах из нескольких иероглифов, имена собственные (с заглавной буквы) не считаются. Иероглиф,
 * которого нет в словах, — по первой статье словаря на него (не «вариант написания» и не фамилия).
 */
export function buildCharReadings(entries: readonly ZhEntry[]): Record<string, string> {
  const counts = new Map<string, Map<string, number>>();
  const firstSingle = new Map<string, string>();
  for (const entry of entries) {
    const syllables = entry.pinyin.split(' ');
    for (const form of new Set([entry.simplified, entry.traditional])) {
      const chars = [...form];
      if (chars.length !== syllables.length) continue;
      if (chars.length === 1) {
        if (!firstSingle.has(chars[0]!) && !/^[A-Z]/.test(syllables[0]!) && !NOT_PREFERRED.test(entry.glosses[0] ?? '')) {
          firstSingle.set(chars[0]!, syllables[0]!.toLowerCase());
        }
        continue;
      }
      if (/^[A-Z]/.test(entry.pinyin)) continue;
      chars.forEach((char, i) => {
        const reading = syllables[i]!.toLowerCase();
        let byReading = counts.get(char);
        if (!byReading) counts.set(char, (byReading = new Map()));
        byReading.set(reading, (byReading.get(reading) ?? 0) + 1);
      });
    }
  }
  const result: Record<string, string> = {};
  for (const [char, reading] of firstSingle) result[char] = reading;
  for (const [char, byReading] of counts) {
    let best = '';
    let bestCount = 0;
    for (const [reading, n] of byReading) if (n > bestCount) [best, bestCount] = [reading, n];
    // Одно слово с редким чтением не перебивает статью на сам иероглиф.
    if (bestCount >= 2 || !result[char]) result[char] = best;
  }
  return result;
}

export interface ZhMatch {
  start: number;
  /** Слово на странице. */
  surface: string;
  /** Статьи — лучшие первыми. */
  entries: ZhEntry[];
}

/**
 * Слово под курсором: слово сегментатора, в котором стоит позиция; если его нет в словаре —
 * самый длинный словарный кусок внутри него, который покрывает позицию.
 */
export function zhWordAt(dict: ZhDictionary, text: string, offset: number, locale = 'zh'): ZhMatch | null {
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
  const segment = segmenter.segment(text).containing(offset);
  if (!segment || !HAN.test(segment.segment)) return null;
  const whole = dict.lookup(segment.segment);
  if (whole.length > 0) return { start: segment.index, surface: segment.segment, entries: rankZhEntries(whole) };
  const word = segment.segment;
  const at = offset - segment.index;
  for (let length = word.length; length > 0; length--) {
    for (let begin = Math.max(0, at - length + 1); begin <= at && begin + length <= word.length; begin++) {
      const piece = word.slice(begin, begin + length);
      const entries = dict.lookup(piece);
      if (entries.length > 0) return { start: segment.index + begin, surface: piece, entries: rankZhEntries(entries) };
    }
  }
  return null;
}
