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

/**
 * Предложения из реплик: склеиваются, пока текст не закончится знаком конца предложения,
 * пауза не превысит SENTENCE_MAX_GAP_MS или длина — SENTENCE_MAX_CHARS.
 */
export function buildSentences(cues: readonly Cue[], lang: string): Sentence[] {
  const joiner = noSpaces(lang) ? '' : ' ';
  const sentences: Sentence[] = [];
  let current: Sentence | null = null;
  for (const cue of cues) {
    if (current && cue.start - current.end > SENTENCE_MAX_GAP_MS) {
      sentences.push(current);
      current = null;
    }
    if (current) {
      current.text += joiner + cue.text;
      current.end = Math.max(current.end, cue.end);
    } else {
      current = { start: cue.start, end: cue.end, text: cue.text };
    }
    if (SENTENCE_END.test(current.text) || current.text.length >= SENTENCE_MAX_CHARS) {
      sentences.push(current);
      current = null;
    }
  }
  if (current) sentences.push(current);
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

/** Дорожка — машинный перевод YouTube (автоматическая не на языке речи)? */
export function isTranslatedTrack(track: CaptionTrack): boolean {
  return track.kind === 'asr' && track.variant !== '' && track.variant !== 'unified';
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
