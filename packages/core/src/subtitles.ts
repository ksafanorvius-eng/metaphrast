/**
 * Субтитры (ROADMAP шаг 5): разбор дорожки YouTube (json3), сборка предложений для перевода,
 * поиск предложения по времени. Без DOM: тот же код пригодится для .srt в CLI (шаг 9 ROADMAP).
 *
 * json3: `{ events: [{ tStartMs, dDurationMs, segs: [{ utf8, tOffsetMs }], aAppend }] }`.
 * У ручных субтитров событие — готовая строка; у автоматических (ASR) куски — отдельные слова
 * со своим смещением tOffsetMs, а события с aAppend — служебные переносы строки.
 */
import { isChinese } from './lang';

/** Реплика: время в миллисекундах от начала видео. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** Предложение для перевода и показа. */
export interface Sentence {
  start: number;
  end: number;
  text: string;
}

interface Json3Seg {
  utf8?: unknown;
  tOffsetMs?: unknown;
}

interface Json3Event {
  tStartMs?: unknown;
  dDurationMs?: unknown;
  segs?: unknown;
  aAppend?: unknown;
}

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Реплики дорожки json3. Автоматические субтитры (у кусков есть tOffsetMs) разбираются по словам:
 * так точнее границы предложений. Пустой или битый ответ — пустой список.
 */
export function parseJson3(input: unknown): Cue[] {
  let data: unknown = input;
  if (typeof input === 'string') {
    if (!input.trim()) return [];
    try {
      data = JSON.parse(input);
    } catch {
      return [];
    }
  }
  const events = (data as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return [];

  const cues: Cue[] = [];
  for (const raw of events as Json3Event[]) {
    if (raw?.aAppend || !Array.isArray(raw?.segs)) continue;
    const start = num(raw.tStartMs);
    const end = start + num(raw.dDurationMs);
    const segs = (raw.segs as Json3Seg[]).filter((s) => typeof s?.utf8 === 'string');
    const words = segs.some((s) => typeof s.tOffsetMs === 'number');
    if (!words) {
      const text = clean(segs.map((s) => s.utf8 as string).join(''));
      if (text) cues.push({ start, end, text });
      continue;
    }
    segs.forEach((seg, i) => {
      const text = clean(seg.utf8 as string);
      if (!text) return;
      const wordStart = start + num(seg.tOffsetMs);
      const next = segs[i + 1];
      const wordEnd = next ? start + num(next.tOffsetMs) : end;
      cues.push({ start: wordStart, end: Math.max(wordStart, wordEnd), text });
    });
  }
  cues.sort((a, b) => a.start - b.start);
  // Автоматические субтитры показывают слова «бегущей строкой»: событие длится, пока не придут
  // следующие слова. Конец реплики — не позже начала следующей.
  for (let i = 0; i < cues.length - 1; i++) cues[i]!.end = Math.min(cues[i]!.end, Math.max(cues[i]!.start, cues[i + 1]!.start));
  return cues;
}

/** Конец предложения: знак (с закрывающими кавычками и скобками) в конце текста. */
const SENTENCE_END = /[.!?…。！？]["'”’»)\]」』]*$/u;
/** Пауза, после которой начинается новое предложение, даже без знака. */
export const SENTENCE_MAX_GAP_MS = 1200;
/**
 * Предложение длиннее — режется (автоматические субтитры часто без знаков препинания). 120 знаков —
 * две строки на экране; при 220 перевод автоматической дорожки шёл в 2,7 раза дольше и со сбоем
 * разделителей (замер шага 5, docs/benchmark.md).
 */
export const SENTENCE_MAX_CHARS = 120;

/** Языки без пробелов между словами. */
function noSpaces(lang: string): boolean {
  return lang === 'ja' || isChinese(lang) || lang === 'th';
}

/** Длинное предложение режется не раньше этой длины (по запятой или паузе). */
export const SENTENCE_MIN_CUT_CHARS = 60;
/**
 * Хвост короче не отрезается: предложение, которое закончится (знаком или паузой) не позже чем через
 * столько знаков после SENTENCE_MAX_CHARS, остаётся целым — иначе в пачке и на экране остался бы
 * обрывок вроде «fourteenth.» (замер доработки).
 */
export const SENTENCE_TAIL_CHARS = 30;

/** Сокращения: точка после них не заканчивает предложение. */
const ABBREVIATION = /^["'“‘(«]?(?:mr|mrs|ms|dr|prof|st|jr|sr|vs|e\.g|i\.e|approx)\.$/i;
/** Инициалы и сокращения из заглавных с точками: «J.», «U.S.». */
const INITIALS = /^["'“‘(«]?(?:\p{Lu}\.)+$/u;
/** Знаки внутри предложения, по которым удобно резать длинное. */
const CLAUSE_END = /(?:[,;:，、；：]|\s[—–-])["'”’»)\]」』]*$|^[—–-]$/u;
/** Кусок языка без пробелов: до знака препинания включительно (с закрывающими кавычками). */
const CJK_CHUNK = /[^、，。！？!?…；：]*[、，。！？!?…；：]+["'”’»)\]」』）]*|[^、，。！？!?…；：]+/gu;

/**
 * Слова реплики со своим временем: время реплики делится по доле текста. Реплика-слово (автоматические
 * субтитры с tOffsetMs) остаётся как есть; строка ручных субтитров и кусок фразы делятся, чтобы граница
 * предложения могла пройти и внутри реплики.
 */
function splitCue(cue: Cue, spaced: boolean): Cue[] {
  const parts = spaced ? cue.text.split(' ').filter(Boolean) : (cue.text.match(CJK_CHUNK) ?? [cue.text]);
  if (parts.length <= 1) return [cue];
  const total = parts.reduce((sum, p) => sum + p.length, 0) + (spaced ? parts.length - 1 : 0);
  const duration = cue.end - cue.start;
  const words: Cue[] = [];
  let offset = 0;
  parts.forEach((text, i) => {
    const start = cue.start + Math.round((duration * offset) / total);
    offset += text.length + (spaced ? 1 : 0);
    const end = i === parts.length - 1 ? cue.end : cue.start + Math.round((duration * Math.min(offset, total)) / total);
    words.push({ start, end: Math.max(start, end), text });
  });
  return words;
}

/** Слово заканчивает предложение: знак конца, и это не сокращение. */
function endsSentence(word: string, spaced: boolean): boolean {
  return SENTENCE_END.test(word) && !(spaced && (ABBREVIATION.test(word) || INITIALS.test(word)));
}

/**
 * Где резать длинное предложение (номер последнего слова первой части). Первая часть —
 * от SENTENCE_MIN_CUT_CHARS до SENTENCE_MAX_CHARS знаков: по последней запятой, точке с запятой, двоеточию
 * или тире; нет — по самой заметной паузе (время слова, отнесённое к его длине, заметно больше обычного);
 * нет и её — по пределу SENTENCE_MAX_CHARS.
 */
function cutPoint(words: readonly Cue[], joiner: string): number {
  const ends: number[] = [];
  let length = 0;
  for (const word of words) {
    length += (ends.length ? joiner.length : 0) + word.text.length;
    ends.push(length);
  }
  const candidates = words
    .map((_, i) => i)
    .filter((i) => i < words.length - 1 && ends[i]! >= SENTENCE_MIN_CUT_CHARS && ends[i]! <= SENTENCE_MAX_CHARS);
  for (let k = candidates.length - 1; k >= 0; k--) {
    const i = candidates[k]!;
    if (CLAUSE_END.test(words[i]!.text) || (i + 1 < words.length && /^[—–]$/u.test(words[i + 1]!.text))) return i;
  }
  // Пауза: от начала слова до начала следующего, на знак текста.
  const pace = (i: number) => (words[i + 1]!.start - words[i]!.start) / (words[i]!.text.length + 1);
  const all = words.slice(0, -1).map((_, i) => pace(i)).sort((a, b) => a - b);
  const typical = all[Math.floor(all.length / 2)] ?? 0;
  let best = -1;
  for (const i of candidates) if (pace(i) > typical * 1.8 && (best < 0 || pace(i) >= pace(best))) best = i;
  if (best >= 0) return best;
  const limit = ends.findIndex((end) => end > SENTENCE_MAX_CHARS);
  return Math.max(0, (limit < 0 ? words.length : limit) - 1);
}

/**
 * Предложения из реплик. Реплики делятся на слова (время — по доле текста), и предложение заканчивается
 * на слове со знаком конца — в том числе внутри реплики — или после паузы длиннее SENTENCE_MAX_GAP_MS.
 * Дошедшее до SENTENCE_MAX_CHARS режется (cutPoint: первая часть не длиннее предела, хвост переходит
 * в следующее предложение) — если только оно не закончится в ближайшие SENTENCE_TAIL_CHARS знаков.
 */
export function buildSentences(cues: readonly Cue[], lang: string): Sentence[] {
  const spaced = !noSpaces(lang);
  const joiner = spaced ? ' ' : '';
  const all = cues.flatMap((cue) => splitCue(cue, spaced));
  /** Предложение, дошедшее до слова i, закончится в ближайшие SENTENCE_TAIL_CHARS знаков? */
  const endsSoon = (i: number): boolean => {
    let extra = 0;
    for (let j = i; j < all.length; j++) {
      if (j > i) extra += joiner.length + all[j]!.text.length;
      if (extra > SENTENCE_TAIL_CHARS) return false;
      if (endsSentence(all[j]!.text, spaced)) return true;
      const next = all[j + 1];
      if (next && next.start - all[j]!.end > SENTENCE_MAX_GAP_MS) return true;
    }
    return false;
  };
  const sentences: Sentence[] = [];
  let current: Cue[] = [];
  let length = 0;
  const flush = (count: number): void => {
    if (count <= 0) return;
    const words = current.slice(0, count);
    sentences.push({ start: words[0]!.start, end: Math.max(...words.map((w) => w.end)), text: words.map((w) => w.text).join(joiner) });
    current = current.slice(count);
    length = current.reduce((sum, w, i) => sum + (i ? joiner.length : 0) + w.text.length, 0);
  };
  all.forEach((word, i) => {
    if (current.length > 0 && word.start - Math.max(...current.map((w) => w.end)) > SENTENCE_MAX_GAP_MS) flush(current.length);
    length += (current.length ? joiner.length : 0) + word.text.length;
    current.push(word);
    if (endsSentence(word.text, spaced)) flush(current.length);
    else if (length >= SENTENCE_MAX_CHARS && !endsSoon(i)) flush(cutPoint(current, joiner) + 1);
  });
  flush(current.length);
  return sentences;
}

/** Короткая пауза между предложениями: предыдущее остаётся на экране. */
export const SENTENCE_HOLD_MS = 500;

/** Номер предложения на момент timeMs; -1 — сейчас ничего не говорят. */
export function sentenceAt(sentences: readonly Sentence[], timeMs: number): number {
  let lo = 0;
  let hi = sentences.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid]!.start <= timeMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found < 0) return -1;
  return timeMs <= sentences[found]!.end + SENTENCE_HOLD_MS ? found : -1;
}

/** Параметры дорожки из адреса /api/timedtext. */
export interface TimedtextInfo {
  videoId: string;
  lang: string;
  /** 'asr' — автоматические субтитры. */
  kind: string;
  /** Автоперевод YouTube: на какой язык; '' — оригинал. */
  tlang: string;
}

export function parseTimedtextUrl(url: string): TimedtextInfo | null {
  let parsed: URL;
  try {
    parsed = new URL(url, 'https://www.youtube.com');
  } catch {
    return null;
  }
  if (!parsed.pathname.endsWith('/api/timedtext')) return null;
  const videoId = parsed.searchParams.get('v') ?? '';
  if (!videoId) return null;
  return {
    videoId,
    lang: parsed.searchParams.get('lang') ?? '',
    kind: parsed.searchParams.get('kind') ?? '',
    tlang: parsed.searchParams.get('tlang') ?? '',
  };
}

/** Адрес той же дорожки без автоперевода YouTube (переводить надо оригинал). */
export function withoutTlang(url: string): string {
  const parsed = new URL(url, 'https://www.youtube.com');
  parsed.searchParams.delete('tlang');
  return parsed.toString();
}

/**
 * Дорожка субтитров из списка плеера. variant — параметр адреса YouTube: 'unified' (или пусто) у дорожки
 * на языке речи, 'timing-optimized' — у автоматических дорожек на других языках (машинный перевод YouTube).
 */
export interface CaptionTrack {
  lang: string;
  kind: string;
  variant: string;
}

const sameLang = (a: string, b: string): boolean => a.toLowerCase().split('-')[0] === b.toLowerCase().split('-')[0];

/**
 * Дорожка — машинный перевод YouTube (автоматическая не на языке речи)? Такие помечены
 * variant=timing-optimized. У оригинала variant пустой, unified или (встроенный плеер, декабрь 2026) gemini —
 * поэтому признак перевода — именно timing-optimized, а не «любой непустой variant».
 */
export function isTranslatedTrack(track: CaptionTrack): boolean {
  return track.kind === 'asr' && track.variant === 'timing-optimized';
}

/** Язык речи видео: язык автоматической дорожки-оригинала; '' — не известен. */
export function spokenLanguage(tracks: readonly CaptionTrack[]): string {
  return tracks.find((t) => t.kind === 'asr' && !isTranslatedTrack(t))?.lang ?? '';
}

/**
 * Какую дорожку переводить. Плеер может выбрать автоперевод YouTube (tlang) или автоматическую дорожку
 * на языке интерфейса (variant=timing-optimized) — тогда берём оригинал: ручные субтитры на языке речи,
 * иначе автоматические на языке речи, иначе любые ручные не на целевом языке.
 * Возвращает пойманную дорожку (без tlang), если она и есть оригинал или выбрать не из чего.
 */
export function chooseSourceTrack(captured: CaptionTrack, tracks: readonly CaptionTrack[], targetLang: string): CaptionTrack {
  if (!isTranslatedTrack(captured) && !sameLang(captured.lang, targetLang)) return captured;
  const spoken = spokenLanguage(tracks);
  const manual = tracks.filter((t) => t.kind === '');
  const pick =
    (spoken && manual.find((t) => sameLang(t.lang, spoken))) ||
    tracks.find((t) => t.kind === 'asr' && !isTranslatedTrack(t)) ||
    manual.find((t) => !sameLang(t.lang, targetLang));
  return pick ?? captured;
}

/** Адрес другой дорожки того же видео: меняются язык, вид и variant, автоперевод убирается; токен и остальное — те же. */
export function trackUrl(url: string, track: CaptionTrack): string {
  const parsed = new URL(url, 'https://www.youtube.com');
  parsed.searchParams.delete('tlang');
  parsed.searchParams.set('lang', track.lang);
  if (track.kind) parsed.searchParams.set('kind', track.kind);
  else parsed.searchParams.delete('kind');
  if (track.variant) parsed.searchParams.set('variant', track.variant);
  else parsed.searchParams.delete('variant');
  parsed.searchParams.delete('name');
  return parsed.toString();
}

/** Дорожка из адреса запроса плеера. */
export function trackOfUrl(url: string): CaptionTrack {
  const parsed = new URL(url, 'https://www.youtube.com');
  return {
    lang: parsed.searchParams.get('lang') ?? '',
    kind: parsed.searchParams.get('kind') ?? '',
    variant: parsed.searchParams.get('variant') ?? '',
  };
}

/** FNV-1a: короткая подпись текста (не для защиты — чтобы заметить, что дорожка изменилась). */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Подпись дорожки для кэша перевода по видео: другое видео, язык, вид или текст — другая подпись. */
export function trackSignature(info: Pick<TimedtextInfo, 'videoId' | 'lang' | 'kind'>, sentences: readonly Sentence[]): string {
  const text = sentences.map((s) => s.text).join('\n');
  return `youtube:${info.videoId}|${info.lang}|${info.kind}|${sentences.length}|${fnv1a(text)}`;
}
