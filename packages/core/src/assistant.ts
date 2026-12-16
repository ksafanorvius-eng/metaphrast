/**
 * Помощник при чтении (ROADMAP шаг 6): пересказ, вопрос по тексту, объяснение фрагмента, «кто это?»,
 * «что тут произошло?». Без chrome.* и DOM: какой текст дать модели и что у неё спросить. Сами запросы
 * делает переданная функция complete — в расширении через очередь service worker.
 *
 * Промпты свои (шаблоны Hy-MT3 — только для перевода), инструкции на английском, ответ — на целевом языке.
 * Проверено на Hy-MT3-7B: так модель отвечает на вопрос, а не переводит текст (docs/steps/step-6.md).
 */
import { estimateTokens, languageName } from './lang';
import { splitLongText } from './batcher';
import type { ChatMessage } from './prompts';

export type AssistantTask = 'summary' | 'question' | 'explain' | 'who' | 'recap';
export type AnswerLength = 'short' | 'detailed';

export const ASSISTANT_TASKS: readonly AssistantTask[] = ['summary', 'question', 'explain', 'who', 'recap'];

export function isAssistantTask(value: unknown): value is AssistantTask {
  return typeof value === 'string' && (ASSISTANT_TASKS as readonly string[]).includes(value);
}

export interface AssistantInput {
  task: AssistantTask;
  /**
   * Абзацы, которые может видеть модель, по порядку. Для «кто это?» и «что тут произошло?» — только
   * до текущего места (без спойлеров): это обеспечивает тот, кто собирает текст.
   */
  paragraphs: readonly string[];
  /** Номера абзацев, видимых сейчас на экране: для вопроса они берутся всегда. */
  visible?: readonly number[];
  /** Номер абзаца с выделенным фрагментом (объяснение). */
  focus?: number;
  question?: string;
  fragment?: string;
  targetLang: string;
  /** Заголовок страницы — модели легче понять, о чём текст. */
  title?: string;
}

export interface AssistantLimits {
  /** Сколько токенов текста помещается в один запрос. */
  textTokens: number;
  /** Длина ответа: коротко или подробно. */
  length: AnswerLength;
  /** Добавить к сообщению пользователя (/no_think для Qwen3). */
  noThinkSuffix?: string;
  /** Сколько частей длинного текста пересказывать одновременно (параллельные запросы из настроек). */
  parallel?: number;
}

/** Запрос к модели; onText — накопленный текст ответа по мере генерации. */
export type Complete = (messages: ChatMessage[], maxTokens: number, onText?: (textSoFar: string) => void) => Promise<string>;

export interface AssistantCallbacks {
  /** Ответ по мере генерации (только итоговый запрос, без промежуточных пересказов частей). */
  onText?: (textSoFar: string) => void;
  /**
   * Что сейчас делается — для строки состояния: «Читаю часть 2 из 5». stage — русский текст ядра,
   * info — код этапа и счётчики, чтобы показать его на языке интерфейса (ROADMAP шаг 11).
   */
  onStage?: (stage: string, info: AssistantStage) => void;
  /**
   * Перевод вопроса на язык страницы. Нужен, когда текст не помещается и части выбираются по словам:
   * у русского вопроса к английскому тексту общих слов нет («Фенник» и «Fennick»).
   */
  translateQuery?: (question: string) => Promise<string>;
}

/**
 * max_tokens ответа. Ответ на русском занимает много токенов (≈0,55 на букву): при 400 пересказ
 * обрывался на полуслове (замер шага 6).
 */
export const ANSWER_TOKENS: Readonly<Record<AnswerLength, number>> = { short: 600, detailed: 1500 };
/** Пересказ одной части длинного текста. */
const PART_SUMMARY_TOKENS = 300;
/** Промпт без текста: инструкции, заголовок, вопрос. */
export const PROMPT_OVERHEAD_TOKENS = 300;
/** Часть текста для выбора по словам вопроса. */
const QUESTION_CHUNK_TOKENS = 600;
/** Объяснение: столько абзацев до и после абзаца с фрагментом. */
const EXPLAIN_NEIGHBOURS = 2;
/** «Кто это?»: последние абзацы перед местом чтения берутся всегда. */
const WHO_RECENT = 3;

/**
 * Сколько токенов текста помещается в запрос: доля контекста модели на один запрос (контекст LM Studio
 * делится между параллельными запросами, 10 % — запас) минус ответ и промпт.
 */
export function assistantTextTokens(contextLimit: number, concurrency: number, length: AnswerLength): number {
  const share = (contextLimit * 0.9) / Math.max(1, concurrency);
  return Math.max(500, Math.floor(share - ANSWER_TOKENS[length] - PROMPT_OVERHEAD_TOKENS));
}

// ---------- Промпты ----------

const SYSTEM =
  'You are a reading assistant in a web browser. Use only the text the user gives you. ' +
  'If the text does not contain the answer, say so briefly instead of guessing. Do not invent names, facts or events. ' +
  'Write the answer in {lang}.';

function lengthHint(length: AnswerLength, short: string, detailed: string): string {
  return length === 'short' ? short : detailed;
}

/** Задание модели (без текста). */
export function taskInstruction(input: AssistantInput, length: AnswerLength): string {
  const fragment = (input.fragment ?? '').trim();
  switch (input.task) {
    case 'summary':
      return lengthHint(
        length,
        'Summarize the text in 3-6 sentences. Mention only what the text says.',
        'Summarize the text in a few short paragraphs: the main points and important details. Mention only what the text says.',
      );
    case 'question':
      return `Answer the question about the text.\nQuestion: ${(input.question ?? '').trim()}`;
    case 'explain':
      return (
        `Explain the fragment "${fragment}" as used in this text: what it means here, and any idiom, slang, ` +
        `wordplay or reference in it. ${lengthHint(length, 'Be brief: 2-5 sentences.', 'Explain in detail.')}`
      );
    case 'who':
      return (
        `Who or what is "${fragment}"? Using only the text, say who or what it is, what is known about it so far ` +
        `and its role. The text ends at the reader's current position: do not guess what happens later. ` +
        lengthHint(length, '1-4 sentences.', 'Up to two short paragraphs.')
      );
    case 'recap':
      return (
        'The text is what the reader has read so far; it ends at the current position. ' +
        lengthHint(
          length,
          'Retell the main events of the text in the order they happen, in 3-6 sentences, with most attention to the end.',
          'Retell the events of the text in the order they happen, in a few short paragraphs, with most attention to the end.',
        ) +
        ' Use only events that the text describes explicitly; do not mix up who did what.'
      );
  }
}

/** Сообщения для модели: системное и пользователя с текстом и заданием. */
export function buildAssistantMessages(text: string, instruction: string, targetLang: string, title?: string, noThinkSuffix?: string): ChatMessage[] {
  const lang = languageName(targetLang);
  const head = title?.trim() ? `[Title]\n${title.trim()}\n\n` : '';
  const user = `${head}[Text]\n${text}\n\n[Task]\n${instruction}\nWrite the answer in ${lang}.${noThinkSuffix ? ` ${noThinkSuffix}` : ''}`;
  return [
    { role: 'system', content: SYSTEM.replace('{lang}', lang) },
    { role: 'user', content: user },
  ];
}

// ---------- Текст для модели ----------

function tokensOf(paragraphs: readonly string[]): number {
  return paragraphs.reduce((sum, p) => sum + estimateTokens(p) + 1, 0);
}

/**
 * Части текста не больше maxTokens, абзацы не разрываются; абзац длиннее части — по предложениям.
 */
export function chunkParagraphs(paragraphs: readonly string[], maxTokens: number): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const paragraph of paragraphs) {
    for (const piece of splitLongText(paragraph, maxTokens)) {
      const cost = estimateTokens(piece) + 1;
      if (current.length > 0 && tokens + cost > maxTokens) {
        chunks.push(current);
        current = [];
        tokens = 0;
      }
      current.push(piece);
      tokens += cost;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

const STOP_WORDS = new Set(
  'the and for are was were what who whom whose which when where why how does did this that with from into about have has had not but you your they them their his her its our out can will would should could there here then than also just only been being very more most some any all each other such like over after before под над при для что кто как где когда почему зачем это эта этот эти она они его её ему ней них был была были быть или если уже ещё тоже там тут так'.split(
    ' ',
  ),
);

/** Основы слов: строчные, без коротких и служебных, первые 5 букв — грубо, но склонения совпадают. */
export function keywordStems(text: string): Set<string> {
  const stems = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (word.length < 3 || STOP_WORDS.has(word)) continue;
    stems.add(word.slice(0, 5));
  }
  return stems;
}


/**
 * Для вопроса: части текста, где больше всего слов из вопроса, плюс части с видимыми на экране абзацами;
 * в пределах maxTokens и по порядку текста.
 */
export function selectForQuestion(paragraphs: readonly string[], question: string, visible: readonly number[], maxTokens: number): string[] {
  if (tokensOf(paragraphs) <= maxTokens) return [...paragraphs];
  // Части из абзацев с номерами: так видно, какие части на экране.
  const chunks: { first: number; texts: string[]; tokens: number }[] = [];
  let current: { first: number; texts: string[]; tokens: number } | null = null;
  paragraphs.forEach((paragraph, index) => {
    for (const piece of splitLongText(paragraph, QUESTION_CHUNK_TOKENS)) {
      const cost = estimateTokens(piece) + 1;
      if (!current || current.tokens + cost > QUESTION_CHUNK_TOKENS) {
        current = { first: index, texts: [], tokens: 0 };
        chunks.push(current);
      }
      current.texts.push(piece);
      current.tokens += cost;
    }
  });
  const last = (i: number) => (i + 1 < chunks.length ? chunks[i + 1]!.first - 1 : paragraphs.length - 1);
  const onScreen = new Set(visible);
  const stems = keywordStems(question);
  // Вес слова — по редкости (IDF): имена героев есть почти в каждой части и мало что решают,
  // а редкое слово вопроса указывает на нужное место (замер шага 6: «вернуть» и «photograph»).
  const chunkStems = chunks.map((chunk) => keywordStems(chunk.texts.join(' ')));
  const weight = new Map<string, number>();
  for (const stem of stems) {
    const df = chunkStems.filter((set) => set.has(stem)).length;
    if (df > 0) weight.set(stem, Math.log((chunks.length + 1) / df));
  }
  const scored = chunks.map((chunk, i) => {
    let shown = false;
    for (let p = chunk.first; p <= last(i); p++) if (onScreen.has(p)) shown = true;
    let score = 0;
    for (const [stem, w] of weight) if (chunkStems[i]!.has(stem)) score += w;
    return { i, shown, score };
  });
  // Сначала видимое, потом по совпадению слов, при равенстве — раньше в тексте.
  scored.sort((a, b) => Number(b.shown) - Number(a.shown) || b.score - a.score || a.i - b.i);
  const picked = new Set<number>();
  let tokens = 0;
  for (const { i, shown, score } of scored) {
    if (!shown && score === 0 && picked.size > 0) break;
    const cost = chunks[i]!.tokens;
    if (tokens + cost > maxTokens) continue;
    picked.add(i);
    tokens += cost;
  }
  // Пропуск между взятыми частями отмечается «…»: модель видит, что текст не сплошной.
  return chunks.flatMap((chunk, i) => (!picked.has(i) ? [] : i > 0 && !picked.has(i - 1) ? ['…', ...chunk.texts] : chunk.texts));
}

/** Для объяснения: абзац с фрагментом и соседние, сколько помещается (ближние — раньше дальних). */
export function selectForExplain(paragraphs: readonly string[], focus: number | undefined, maxTokens: number): string[] {
  if (focus === undefined || focus < 0 || focus >= paragraphs.length) return tailWithin(paragraphs, maxTokens);
  const picked = new Set<number>([focus]);
  let tokens = estimateTokens(paragraphs[focus]!) + 1;
  for (let d = 1; d <= EXPLAIN_NEIGHBOURS; d++) {
    for (const i of [focus - d, focus + d]) {
      const text = paragraphs[i];
      if (text === undefined) continue;
      const cost = estimateTokens(text) + 1;
      if (tokens + cost > maxTokens) continue;
      picked.add(i);
      tokens += cost;
    }
  }
  return paragraphs.filter((_, i) => picked.has(i));
}

/** Основы слов фрагмента для поиска упоминаний: «Bessick's» и «Bessick» совпадают. */
function mentionStems(fragment: string): string[] {
  return (fragment.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => w.length >= 3 || /\p{Script=Han}/u.test(w))
    .map((w) => w.slice(0, Math.max(3, Math.min(w.length, 6))));
}

/**
 * Для «кто это?»: последние абзацы перед местом чтения и абзацы, где фрагмент упоминается — от поздних
 * к ранним, пока помещаются. Абзацы — уже только до места чтения.
 */
export function selectForWho(paragraphs: readonly string[], fragment: string, maxTokens: number): string[] {
  if (tokensOf(paragraphs) <= maxTokens) return [...paragraphs];
  const stems = mentionStems(fragment);
  const mentions = (text: string) => {
    const lower = text.toLowerCase();
    return stems.length > 0 && stems.some((s) => lower.includes(s));
  };
  const picked = new Set<number>();
  let tokens = 0;
  const take = (i: number): void => {
    if (picked.has(i)) return;
    const cost = estimateTokens(paragraphs[i]!) + 1;
    if (tokens + cost > maxTokens) return;
    picked.add(i);
    tokens += cost;
  };
  for (let i = paragraphs.length - 1; i >= Math.max(0, paragraphs.length - WHO_RECENT); i--) take(i);
  // Первое упоминание — обычно знакомство с персонажем: его берём раньше остальных.
  const first = paragraphs.findIndex(mentions);
  if (first >= 0) take(first);
  for (let i = paragraphs.length - 1; i >= 0; i--) if (mentions(paragraphs[i]!)) take(i);
  return paragraphs.flatMap((p, i) => (!picked.has(i) ? [] : i > 0 && !picked.has(i - 1) ? ['…', p] : [p]));
}

/** Конец текста, который помещается в maxTokens (абзацы целиком; последний абзац — его конец). */
export function tailWithin(paragraphs: readonly string[], maxTokens: number): string[] {
  const kept: string[] = [];
  let tokens = 0;
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const cost = estimateTokens(paragraphs[i]!) + 1;
    if (tokens + cost <= maxTokens) {
      kept.unshift(paragraphs[i]!);
      tokens += cost;
      continue;
    }
    if (kept.length === 0) {
      const pieces = splitLongText(paragraphs[i]!, maxTokens);
      kept.unshift(pieces[pieces.length - 1]!);
    }
    break;
  }
  return kept;
}

/**
 * Текст до места чтения (без спойлеров): абзацы до абзаца с выделением и сам он — до конца выделения.
 * offset — сколько знаков абзаца до конца выделения; вне пределов — абзац целиком.
 */
export function textBeforeSelection(paragraphs: readonly string[], focus: number, offset: number): string[] {
  if (focus < 0 || focus >= paragraphs.length) return [...paragraphs];
  const current = paragraphs[focus]!;
  const cut = offset > 0 && offset < current.length ? current.slice(0, offset) : current;
  return [...paragraphs.slice(0, focus), cut];
}

// ---------- Выполнение ----------

/** Нет текста — задавать модели нечего. */
/** Этап работы помощника: ищет места в тексте, читает части, сводит пересказы частей, пишет ответ. */
export type AssistantStage =
  | { code: 'search' }
  | { code: 'read-parts'; done: number; total: number }
  | { code: 'merge-parts'; done: number; total: number }
  | { code: 'write' };

export type AssistantInputErrorCode = 'no-selection' | 'no-question' | 'no-text';

/** Задание нельзя выполнить: нет выделения, вопроса или текста; message — русский текст ядра. */
export class AssistantInputError extends Error {
  readonly code: AssistantInputErrorCode;

  constructor(code: AssistantInputErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function joinText(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n');
}

/**
 * Выполняет задачу помощника. Пересказ длинного текста — по частям: пересказ каждой части, затем общий
 * пересказ из них (если и они не помещаются — ещё один уровень).
 */
export async function runAssistant(input: AssistantInput, limits: AssistantLimits, complete: Complete, callbacks: AssistantCallbacks = {}): Promise<string> {
  const paragraphs = input.paragraphs.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const fragment = input.fragment?.trim() ?? '';
  if ((input.task === 'explain' || input.task === 'who') && !fragment) throw new AssistantInputError('no-selection', 'Выделите текст на странице.');
  if (input.task === 'question' && !input.question?.trim()) throw new AssistantInputError('no-question', 'Напишите вопрос.');
  if (paragraphs.length === 0 && !fragment) throw new AssistantInputError('no-text', 'На странице нет текста.');

  const answerTokens = ANSWER_TOKENS[limits.length];
  const budget = Math.max(200, limits.textTokens);
  const ask = (text: string, instruction: string, maxTokens: number, onText?: (t: string) => void) =>
    complete(buildAssistantMessages(text, instruction, input.targetLang, input.title, limits.noThinkSuffix), maxTokens, onText);
  const final = (text: string) => ask(text, taskInstruction(input, limits.length), answerTokens, callbacks.onText);

  switch (input.task) {
    case 'summary':
      return summarize(paragraphs, budget, input, limits, ask, callbacks);
    case 'question': {
      let query = input.question ?? '';
      if (tokensOf(paragraphs) > budget && callbacks.translateQuery) {
        callbacks.onStage?.('Ищу нужные места в тексте', { code: 'search' });
        try {
          query = `${query}\n${await callbacks.translateQuery(query)}`;
        } catch {
          // без перевода — по словам самого вопроса (имена латиницей совпадут)
        }
      }
      return final(joinText(selectForQuestion(paragraphs, query, input.visible ?? [], budget)));
    }
    case 'explain': {
      const around = selectForExplain(paragraphs, input.focus, Math.max(0, budget - estimateTokens(fragment)));
      return final(around.length > 0 ? joinText(around) : fragment);
    }
    case 'who':
      return final(joinText(selectForWho(paragraphs, fragment, budget)) || fragment);
    case 'recap':
      return final(joinText(tailWithin(paragraphs, budget)));
  }
}

async function summarize(
  paragraphs: readonly string[],
  budget: number,
  input: AssistantInput,
  limits: AssistantLimits,
  ask: (text: string, instruction: string, maxTokens: number, onText?: (t: string) => void) => Promise<string>,
  callbacks: AssistantCallbacks,
): Promise<string> {
  let texts = [...paragraphs];
  let byParts = false;
  for (let level = 0; tokensOf(texts) > budget && level < 3; level++) {
    byParts = true;
    const chunks = chunkParagraphs(texts, budget);
    const summaries: string[] = new Array<string>(chunks.length).fill('');
    let done = 0;
    const stage = () =>
      callbacks.onStage?.(
        level === 0 ? `Читаю текст по частям: ${done} из ${chunks.length}` : `Свожу пересказы частей: ${done} из ${chunks.length}`,
        { code: level === 0 ? 'read-parts' : 'merge-parts', done, total: chunks.length },
      );
    stage();
    const summarizePart = async (i: number): Promise<void> => {
      const instruction =
        level === 0
          ? `This is part ${i + 1} of ${chunks.length} of a longer text. Summarize this part in 2-4 sentences. Mention only what it says.`
          : 'These are summaries of consecutive parts of one text. Combine them into a shorter summary, 2-4 sentences.';
      summaries[i] = (await ask(joinText(chunks[i]!), instruction, PART_SUMMARY_TOKENS)).trim();
      done++;
      stage();
    };
    // Части читаются одновременно, сколько разрешено параллельных запросов; порядок итога — по тексту.
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < chunks.length) await summarizePart(next++);
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limits.parallel ?? 1, chunks.length)) }, worker));
    texts = summaries.map((s, i) => `Part ${i + 1}: ${s}`);
  }
  callbacks.onStage?.('Пишу пересказ', { code: 'write' });
  const instruction = byParts
    ? `These are summaries of consecutive parts of one text. Write one summary of the whole text; do not mention the parts. ${taskInstruction(input, limits.length)}`
    : taskInstruction(input, limits.length);
  // Если и после трёх уровней не помещается — конец (так не бывает на реальных страницах).
  return ask(joinText(tokensOf(texts) > budget ? tailWithin(texts, budget) : texts), instruction, ANSWER_TOKENS[limits.length], callbacks.onText);
}
