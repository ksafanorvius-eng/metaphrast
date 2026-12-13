/**
 * Поиск имён и терминов для глоссария (ROADMAP шаг 3): модель выписывает из текста имена, названия
 * и особые термины с переводом, пользователь правит список, дальше они переводятся одинаково.
 * Hy-MT3 — шаблон Personalization, ответ строками «термин translates to перевод»;
 * JSON-профили — свой системный промпт и схема {"terms":[…]}.
 */
import { splitLongText } from './batcher';
import { cleanGlossary, findTerms, type GlossaryEntry } from './glossary';
import { estimateTokens } from './lang';
import { chatCompletion, stripThink, type RequestOptions } from './llm-client';
import { stripMarkers } from './markers';
import type { ModelProfile } from './profiles';
import { TERMS_JSON_SCHEMA, buildGeneralTermsMessages, buildHyTermsPrompt } from './prompts';

/** Сколько текста страницы смотреть (токены по estimateTokens). */
export const TERMS_MAX_TEXT_TOKENS = 6000;
/** Текст делится на куски такого размера; куски отправляются по очереди. */
export const TERMS_CHUNK_TOKENS = 1500;
/** Длиннее — не имя и не термин, а фраза. */
export const TERM_MAX_WORDS = 6;
export const TERM_MAX_CHARS = 60;
/** Для китайского и японского — в знаках (слова не разделены пробелами). */
export const TERM_MAX_CJK = 10;
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/** Начало текста страницы: абзацы по порядку (без меток), пока не наберётся maxTokens. */
export function termsSourceText(paragraphs: readonly string[], maxTokens = TERMS_MAX_TEXT_TOKENS): string {
  const kept: string[] = [];
  let tokens = 0;
  for (const raw of paragraphs) {
    const text = stripMarkers(raw).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const cost = estimateTokens(text);
    if (tokens + cost > maxTokens) {
      if (kept.length === 0) kept.push(splitLongText(text, maxTokens)[0] ?? '');
      break;
    }
    kept.push(text);
    tokens += cost;
  }
  return kept.join('\n');
}

/**
 * Куски по абзацам (строкам) не больше maxTokens и примерно равные: без крошечного хвоста,
 * на котором модель выписывает обычные слова. Слишком длинный абзац делится по предложениям.
 */
export function termsChunks(text: string, maxTokens = TERMS_CHUNK_TOKENS): string[] {
  const lines = text.split('\n').flatMap((l) => (l.trim() ? splitLongText(l.trim(), maxTokens) : []));
  // Цель — поровну между оставшимися кусками; пересчитывается после каждого куска.
  let remaining = lines.reduce((acc, line) => acc + estimateTokens(line), 0);
  const targetFor = (rest: number): number => rest / Math.max(1, Math.ceil(rest / maxTokens));
  let target = targetFor(remaining);
  const chunks: string[] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const line of lines) {
    const cost = estimateTokens(line);
    if (current.length > 0 && (tokens + cost > maxTokens || tokens + cost / 2 > target)) {
      chunks.push(current.join('\n'));
      remaining -= tokens;
      target = targetFor(remaining);
      current = [];
      tokens = 0;
    }
    current.push(line);
    tokens += cost;
  }
  if (current.length > 0) chunks.push(current.join('\n'));
  return chunks;
}

const LINE_PREFIX = /^\s*(?:\d+\s*[.)、:：]|[-*•·])\s*/u;
// «X translates to Y» (бывает и «X, translates to, Y»), «X 翻译成 Y», «X → Y», «X - Y».
const LINE_SPLIT = /\s*[,:：]?\s+translates\s+to\s*[,:：]?\s+|\s*[,，]?\s*[“"]?翻译成[”"]?\s*[,，:：]?\s*|\s+(?:->|→|—{1,2}|–|-|=)\s+/iu;
const EDGE_QUOTES = /^["'«»“”„‘’`「」『』]+|["'«»“”„‘’`「」『』]+$/gu;
const TRAILING_PUNCT = /[.;,。；，、]+$/u;

function cleanPart(text: string): string {
  return text.trim().replace(TRAILING_PUNCT, '').replace(EDGE_QUOTES, '').trim();
}

/**
 * Разбор ответа модели: JSON {"terms":[{source,target}]} или строки «термин translates to перевод»
 * (также «翻译成», «→», «—»). Нумерация и маркеры списка отбрасываются, остальные строки пропускаются.
 */
export function parseTerms(answer: string): GlossaryEntry[] {
  const text = stripThink(answer).trim();
  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text) as { terms?: unknown };
      if (Array.isArray(data.terms)) {
        return data.terms.flatMap((t: unknown) => {
          const e = t as Partial<GlossaryEntry> | null;
          if (typeof e?.source !== 'string' || typeof e.target !== 'string') return [];
          // Hy-MT3 по привычке пишет в target всю строку «X translates to Y».
          const source = e.source.split(LINE_SPLIT).filter((p) => p.trim());
          const target = e.target.split(LINE_SPLIT).filter((p) => p.trim());
          return [{ source: cleanPart(source[0] ?? ''), target: cleanPart(target.at(-1) ?? '') }];
        });
      }
    } catch {
      // не JSON — разбираем как строки
    }
  }
  const found: GlossaryEntry[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(LINE_PREFIX, '');
    // Модель бывает многословна: «王女士 —— госпожа Ван, 翻译成 госпожа Ван». Термин — первая часть,
    // перевод — последняя.
    const parts = line.split(LINE_SPLIT).filter((part) => part.trim());
    if (parts.length < 2) continue;
    const source = cleanPart(parts[0]!);
    const target = cleanPart(parts.at(-1)!);
    if (source && target) found.push({ source, target });
  }
  return found;
}

/**
 * Слияние результатов по кускам: один исходный термин — один перевод, самый частый
 * (при равенстве — встреченный первым). Порядок — по первому появлению.
 */
export function mergeTerms(lists: ReadonlyArray<readonly GlossaryEntry[]>): GlossaryEntry[] {
  const bySource = new Map<string, { source: string; votes: Map<string, number> }>();
  for (const entry of lists.flat()) {
    const key = entry.source.toLowerCase();
    let record = bySource.get(key);
    if (!record) bySource.set(key, (record = { source: entry.source, votes: new Map() }));
    record.votes.set(entry.target, (record.votes.get(entry.target) ?? 0) + 1);
  }
  return [...bySource.values()].map(({ source, votes }) => {
    let best = '';
    let bestVotes = 0;
    for (const [target, n] of votes) {
      if (n > bestVotes) {
        best = target;
        bestVotes = n;
      }
    }
    return { source, target: best };
  });
}

/**
 * Отбрасывает лишнее: термины, которых нет в тексте (модель их выдумала), фразы (больше
 * TERM_MAX_WORDS слов или TERM_MAX_CHARS знаков), «перевод» без изменений и уже известные
 * по глоссарию (без учёта регистра).
 */
export function filterTerms(found: readonly GlossaryEntry[], text: string, glossary: readonly GlossaryEntry[] = []): GlossaryEntry[] {
  const known = new Set(glossary.map((g) => g.source.trim().toLowerCase()));
  return cleanGlossary(found).filter(({ source, target }) => {
    if (source.length > TERM_MAX_CHARS || source.split(/\s+/).length > TERM_MAX_WORDS) return false;
    // Китайский и японский: один знак — обычное слово («私», «駅»), больше TERM_MAX_CJK — фраза.
    const cjk = source.match(CJK_CHAR)?.length ?? 0;
    if (cjk > 0 && (Array.from(source).length < 2 || cjk > TERM_MAX_CJK)) return false;
    if (source.toLowerCase() === target.toLowerCase()) return false;
    if (known.has(source.toLowerCase())) return false;
    return findTerms([text], [{ source, target }]).length > 0;
  });
}

export interface TermsContext extends RequestOptions {
  baseUrl: string;
  model: string;
  profile: ModelProfile;
  sourceLang: string;
  targetLang: string;
  /** Уже известные термины: их в результате не будет. */
  glossary?: readonly GlossaryEntry[];
}

/** Ход поиска: сколько кусков готово из скольких. */
export type OnTermsProgress = (done: number, total: number) => void;

/**
 * Находит имена и термины в тексте: куски по TERMS_CHUNK_TOKENS отправляются по очереди,
 * ответы сливаются (mergeTerms) и фильтруются (filterTerms). Бросает LlmError при сбое запроса.
 */
export async function extractTerms(
  text: string,
  ctx: TermsContext,
  onProgress?: OnTermsProgress,
  onAnswer?: (chunk: string, answer: string) => void,
): Promise<GlossaryEntry[]> {
  const chunks = termsChunks(text);
  const lists: GlossaryEntry[][] = [];
  onProgress?.(0, chunks.length);
  for (const [i, chunk] of chunks.entries()) {
    const answer = await chatCompletion(ctx.baseUrl, termsRequest(chunk, ctx), ctx);
    onAnswer?.(chunk, answer);
    lists.push(parseTerms(answer));
    onProgress?.(i + 1, chunks.length);
  }
  return filterTerms(mergeTerms(lists), text, ctx.glossary);
}

/**
 * Ответ — по JSON-схеме {"terms":[…]} и у Hy-MT3: без схемы она на части текстов вместо списка
 * переводит текст построчно (замеры шага 3). Список короткий, поэтому ответ ограничен
 * TERMS_MAX_ANSWER_TOKENS; temperature 0 — чтобы повторный поиск давал тот же список.
 */
export const TERMS_MAX_ANSWER_TOKENS = 1000;

function termsRequest(chunk: string, ctx: TermsContext): Record<string, unknown> {
  const { profile } = ctx;
  const format = { type: 'json_schema', json_schema: { name: 'terms', strict: true, schema: TERMS_JSON_SCHEMA } };
  const limits = { temperature: 0, max_tokens: Math.min(profile.params.max_tokens, TERMS_MAX_ANSWER_TOKENS) };
  if (profile.mode === 'delimiter') {
    return {
      model: ctx.model,
      messages: [{ role: 'user', content: buildHyTermsPrompt(chunk, ctx.sourceLang, ctx.targetLang) }],
      ...profile.params,
      ...limits,
      response_format: format,
    };
  }
  const suffix = profile.noThinkSuffix && profile.noThinkMatch?.test(ctx.model) ? profile.noThinkSuffix : undefined;
  return {
    model: ctx.model,
    messages: buildGeneralTermsMessages(chunk, ctx.sourceLang, ctx.targetLang, suffix),
    ...profile.params,
    ...limits,
    response_format: format,
  };
}
