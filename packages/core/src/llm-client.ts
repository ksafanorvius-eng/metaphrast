import { pickBackground } from './context';
import { findTerms, type GlossaryEntry } from './glossary';
import { plainFallback, validateMarkers } from './markers';
import { HY_DELIMITER, type ModelProfile } from './profiles';
import {
  TRANSLATION_JSON_SCHEMA,
  buildGeneralMessages,
  buildHyPrompt,
  type ChatMessage,
  type JsonItem,
} from './prompts';
import { activeStyle, type StyleId } from './styles';
import type { BatchItem, ModelInfo } from './types';

export type LlmErrorKind = 'network' | 'timeout' | 'http' | 'context' | 'bad-response' | 'no-models' | 'aborted';

/**
 * Что именно случилось — для текста ошибки на языке интерфейса (ROADMAP шаг 11, часть В): message — русский
 * текст ядра, а расширение по коду и параметрам собирает свой.
 */
export type LlmErrorCode =
  | LlmErrorKind
  | 'bad-json'
  | 'bad-api'
  | 'bad-chat-response'
  | 'no-content'
  | 'empty-translation'
  | 'missing-blocks'
  /** Адрес сервера в настройках не похож на адрес (проверяет расширение). */
  | 'bad-url';

/** Ошибка обращения к серверу модели; message — готовый текст для пользователя (по-русски). */
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  /** HTTP-статус, если ошибку вернул сервер. */
  readonly status: number | undefined;
  readonly code: LlmErrorCode;
  /** Подробности для текста: адрес сервера, ответ сервера, число блоков. */
  readonly params: readonly (string | number)[];

  constructor(kind: LlmErrorKind, message: string, status?: number, code: LlmErrorCode = kind, params: readonly (string | number)[] = []) {
    super(message);
    this.name = 'LlmError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

export interface RequestOptions {
  timeoutMs?: number;
  /** Внешняя отмена (кнопка «Стоп», закрыли вкладку). */
  signal?: AbortSignal;
  /** Подмена fetch для тестов. */
  fetchImpl?: typeof fetch;
  /** Паузы перед повторами; по умолчанию две попытки — через 1 и 3 с. */
  retryDelays?: readonly number[];
}

const MODELS_TIMEOUT_MS = 5000;
const CHAT_TIMEOUT_MS = 120_000;
const RETRY_DELAYS_MS = [1000, 3000] as const;

/** Выполняет fn с таймаутом и внешней отменой; превращает прерывания в LlmError. */
async function withDeadline<T>(
  baseUrl: string,
  timeoutMs: number,
  external: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (external?.aborted) throw new LlmError('aborted', 'Перевод отменён.');
  const timer = new AbortController();
  const handle = setTimeout(() => timer.abort(), timeoutMs);
  const signal = external ? AbortSignal.any([external, timer.signal]) : timer.signal;
  try {
    return await fn(signal);
  } catch (err) {
    if (external?.aborted) throw new LlmError('aborted', 'Перевод отменён.');
    if (timer.signal.aborted) {
      const seconds = Math.round(timeoutMs / 1000);
      throw new LlmError('timeout', `Сервер ${baseUrl} не ответил за ${seconds} с.`, undefined, 'timeout', [baseUrl, seconds]);
    }
    throw err;
  } finally {
    clearTimeout(handle);
  }
}

/** Сервер сообщает, что запрос не помещается в контекст модели (LM Studio, llama.cpp, OpenAI). */
const CONTEXT_OVERFLOW = /context (size|length|window)[^.]*exceed|exceed[^.]*context|context_length_exceeded|too many tokens/i;

const CONTEXT_HINT =
  'Текст не помещается в контекст модели: увеличьте Context Length при загрузке модели в LM Studio, ' +
  'уменьшите размер пачки или число параллельных запросов в настройках.';

/** Ошибка сервера: переполнение контекста — отдельный вид, его не повторяют, а делят пачку. */
function serverError(message: string, status?: number, statusLine = '', detail = ''): LlmError {
  if (CONTEXT_OVERFLOW.test(message)) {
    return new LlmError('context', `${CONTEXT_HINT} (${message.slice(0, 200)})`, status, 'context', [(detail || message).slice(0, 200)]);
  }
  return new LlmError('http', message, status, 'http', [statusLine, detail]);
}

/** Временная ошибка, которую имеет смысл повторить: сеть, таймаут, 5xx, 429, обрыв генерации. */
export function isRetryable(err: unknown): boolean {
  if (!(err instanceof LlmError)) return false;
  if (err.kind === 'network' || err.kind === 'timeout') return true;
  if (err.kind !== 'http') return false;
  return err.status === undefined || err.status >= 500 || err.status === 429;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LlmError('aborted', 'Перевод отменён.'));
    const handle = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(handle);
      reject(new LlmError('aborted', 'Перевод отменён.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Повторяет fn при временных ошибках с паузами из delays. */
async function withRetry<T>(delays: readonly number[], signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const delay = delays[attempt];
      if (delay === undefined || !isRetryable(err)) throw err;
      console.warn(`[Metaphrast] ${(err as Error).message} Повтор через ${delay / 1000} с.`);
      await sleep(delay, signal);
    }
  }
}

/** fetch с понятными сообщениями о сетевых и HTTP-ошибках. */
async function send(
  fetchImpl: typeof fetch,
  baseUrl: string,
  path: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}${path}`, { ...init, signal });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new LlmError(
      'network',
      `LM Studio не отвечает (${baseUrl}): запустите сервер на вкладке Developer и проверьте адрес в настройках.`,
      undefined,
      'network',
      [baseUrl],
    );
  }
  if (!response.ok) {
    const statusText = response.statusText ? ` ${response.statusText}` : '';
    const detail = await errorDetail(response);
    throw serverError(
      `Сервер ответил ошибкой ${response.status}${statusText}${detail ? `: ${detail}` : ''}.`,
      response.status,
      `${response.status}${statusText}`,
      detail,
    );
  }
  return response;
}

/** Текст ошибки из тела ответа: `{error: "..."}` (LM Studio) или `{error: {message}}` (OpenAI). */
async function errorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return (extractErrorMessage(JSON.parse(text)) ?? '').slice(0, 300);
  } catch {
    return '';
  }
}

function extractErrorMessage(body: unknown): string | null {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === 'string') return error;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : null;
}

// ---------- /v1/models ----------

/** Модели для эмбеддингов не умеют переводить — в списке их не показываем. */
export function isChatModel(id: string): boolean {
  return !/embed/i.test(id);
}

/** GET {baseUrl}/models — список моделей и заодно проверка соединения. Без повторов: это быстрая проверка. */
export async function listModels(baseUrl: string, options: RequestOptions = {}): Promise<ModelInfo[]> {
  const { timeoutMs = MODELS_TIMEOUT_MS, fetchImpl = fetch, signal } = options;
  return withDeadline(baseUrl, timeoutMs, signal, async (sig) => {
    const response = await send(fetchImpl, baseUrl, '/models', { method: 'GET', headers: { Accept: 'application/json' } }, sig);
    let body: unknown;
    try {
      body = await response.json();
    } catch (err) {
      if (sig.aborted) throw err;
      throw new LlmError('bad-response', 'Сервер вернул неожиданный ответ: это не JSON. Проверьте, что адрес заканчивается на /v1.', undefined, 'bad-json');
    }
    const models = parseModels(body);
    if (models === null) {
      throw new LlmError('bad-response', 'Сервер вернул неожиданный ответ: это не OpenAI-совместимый API.', undefined, 'bad-api');
    }
    const chatModels = models.filter((m) => isChatModel(m.id));
    if (chatModels.length === 0) {
      throw new LlmError('no-models', 'Сервер работает, но модели не загружены. Загрузите модель в LM Studio.');
    }
    return chatModels;
  });
}

/** Разбирает `{ data: [{ id }] }`; null — если формат не тот. */
function parseModels(body: unknown): ModelInfo[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  const models: ModelInfo[] = [];
  for (const item of data) {
    const entry = item as { id?: unknown; owned_by?: unknown; meta?: { n_ctx?: unknown } } | null;
    const id = entry?.id;
    if (typeof id !== 'string' || !id) continue;
    const model: ModelInfo = { id };
    if (typeof entry?.owned_by === 'string') model.ownedBy = entry.owned_by;
    const nCtx = entry?.meta?.n_ctx;
    if (typeof nCtx === 'number' && nCtx > 0) model.contextLength = nCtx;
    models.push(model);
  }
  return models;
}

// ---------- /v1/chat/completions ----------

/** Вызывается по мере генерации с накопленным на этот момент текстом ответа. */
export type OnProgress = (textSoFar: string) => void;

/**
 * POST {baseUrl}/chat/completions, возвращает текст ответа целиком; временные ошибки повторяются.
 * Запрос всегда со `stream: true`: без стриминга сервер шлёт заголовки только в конце генерации,
 * а Chrome завершает service worker, если ответ на fetch не пришёл за 30 с.
 * При отмене соединение закрывается, и LM Studio прекращает генерацию.
 */
export async function chatCompletion(
  baseUrl: string,
  body: Record<string, unknown>,
  options: RequestOptions = {},
  onProgress?: OnProgress,
): Promise<string> {
  const { timeoutMs = CHAT_TIMEOUT_MS, fetchImpl = fetch, signal, retryDelays = RETRY_DELAYS_MS } = options;
  return withRetry(retryDelays, signal, () =>
    withDeadline(baseUrl, timeoutMs, signal, async (sig) => {
      const response = await send(
        fetchImpl,
        baseUrl,
        '/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
          body: JSON.stringify({ ...body, stream: true }),
        },
        sig,
      );
      const contentType = response.headers.get('Content-Type') ?? '';
      if (contentType.includes('text/event-stream') && response.body) return readSse(response.body, onProgress);
      // Сервер проигнорировал stream — обычный JSON-ответ.
      let json: unknown;
      try {
        json = await response.json();
      } catch (err) {
        if (sig.aborted) throw err;
        throw new LlmError('bad-response', 'Сервер вернул неожиданный ответ на запрос перевода.', undefined, 'bad-chat-response');
      }
      const content = (json as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
      if (typeof content !== 'string') throw new LlmError('bad-response', 'В ответе сервера нет текста перевода.', undefined, 'no-content');
      onProgress?.(content);
      return content;
    }),
  );
}

/** Собирает `choices[0].delta.content` из потока SSE. */
async function readSse(stream: ReadableStream<Uint8Array>, onProgress?: OnProgress): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let out = '';
  let finished = false;

  const handleLine = (rawLine: string): void => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') {
      finished = true;
      return;
    }
    let chunk: unknown;
    try {
      chunk = JSON.parse(data);
    } catch {
      return; // неполная или служебная строка
    }
    const error = extractErrorMessage(chunk);
    if (error) throw serverError(`Ошибка генерации: ${error.slice(0, 300)}`);
    const delta = (chunk as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta) {
      out += delta;
      onProgress?.(out);
    }
  };

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while (!finished && (newline = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
    }
    if (!finished) handleLine(buffer + decoder.decode());
  } finally {
    reader.releaseLock();
  }
  return out;
}

// ---------- Разбор ответа ----------

/** Убирает рассуждения `<think>…</think>` (и хвост до `</think>`, если открывающий тег был в промпте). */
export function stripThink(text: string): string {
  let result = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const close = result.toLowerCase().lastIndexOf('</think>');
  if (close >= 0) result = result.slice(close + '</think>'.length);
  return result.trim();
}

/** Текст ответа, который уже можно показывать во время стриминга: незакрытые рассуждения скрываются. */
export function visibleSoFar(text: string): string {
  const lower = text.toLowerCase();
  if (lower.lastIndexOf('<think>') > lower.lastIndexOf('</think>')) return '';
  return stripThink(text);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Разделитель в ответе. Обычно модель может поставить его где угодно, даже посреди строки.
 * strict — разделитель только на отдельной строке: так делим, если сам переводимый текст
 * содержит знак разделителя (например, «%%» в документации к шаблонам).
 */
function delimiterRegExp(delimiter: string, strict = false): RegExp {
  const token = escapeRegExp(delimiter.trim() || delimiter);
  return strict ? new RegExp(`(?:^|\\s*\\n)[ \\t]*${token}[ \\t]*(?=\\n|$)\\s*`) : new RegExp(`\\s*${token}\\s*`);
}

/** Встречается ли знак разделителя в самих текстах пачки — тогда делить ответ только по отдельным строкам. */
export function needsStrictDelimiter(texts: readonly string[], delimiter: string): boolean {
  const token = delimiter.trim() || delimiter;
  return texts.some((t) => t.includes(token));
}

/** Делит ответ по разделителю; пробелы и переводы строк вокруг разделителя не важны. */
export function splitByDelimiter(text: string, delimiter: string, strict = false): string[] {
  const parts = text.split(delimiterRegExp(delimiter, strict)).map((p) => p.trim());
  while (parts.length > 0 && parts[0] === '') parts.shift();
  while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/**
 * Готовые части во время стриминга: все, после которых уже пришёл разделитель.
 * Последняя часть может быть не дописана — её не отдаём.
 */
export function completedParts(textSoFar: string, delimiter: string, strict = false): string[] {
  const parts = textSoFar.split(delimiterRegExp(delimiter, strict)).map((p) => p.trim());
  if (parts.length > 1 && parts[0] === '') parts.shift(); // ответ начался с разделителя
  return parts.slice(0, -1);
}

/** `{"items":[{"id":1,"text":"…"}]}` → Map id → текст. Мусор вокруг JSON допускается. */
export function parseJsonItems(raw: string): Map<number, string> {
  const result = new Map<number, string>();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return result;
  let body: unknown;
  try {
    body = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return result;
  }
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return result;
  for (const item of items) {
    const { id, text } = (item ?? {}) as { id?: unknown; text?: unknown };
    const numId = typeof id === 'string' ? Number(id) : id;
    if (typeof numId === 'number' && Number.isInteger(numId) && typeof text === 'string' && text.trim()) {
      result.set(numId, text.trim());
    }
  }
  return result;
}

// ---------- Перевод пачки ----------

export interface TranslateContext extends RequestOptions {
  baseUrl: string;
  model: string;
  profile: ModelProfile;
  sourceLang: string;
  targetLang: string;
  /** Глоссарий целиком; в каждый запрос попадают только термины из его текстов. */
  glossary?: readonly GlossaryEntry[];
  /**
   * Предыдущие абзацы страницы (pickBackground). undefined — контекст выключен; строка (даже пустая) —
   * включён: тогда и повтор отдельного блока, и вторая половина поделённой пачки получают в контекст
   * блоки, стоящие перед ними в пачке.
   */
  background?: string;
  /** Стиль перевода (normal — как без стиля). */
  style?: StyleId;
}

/**
 * Контекст для блоков, стоящих в пачке после других: фон пачки и тексты перед ними.
 * Если контекст выключен — ctx без изменений.
 */
function withPrevious(ctx: TranslateContext, before: readonly BatchItem[]): TranslateContext {
  if (ctx.background === undefined || before.length === 0) return ctx;
  return { ...ctx, background: pickBackground([ctx.background, ...before.map((i) => i.text)]) };
}

/**
 * Готовый перевод блока. plain = true: метки сломаны и после повтора, text уже без меток.
 * Для одного блока onItem может вызываться повторно: во время стриминга часть показывается сразу,
 * а если потом выяснится, что модель сбила разделители, приходит исправленный перевод.
 */
export type OnItem = (id: string, text: string, plain: boolean) => void;

/** Итог пачки: окончательный перевод каждого блока (для кэша). */
export type BatchResult = Map<string, { text: string; plain: boolean }>;

/** Сырой ответ модели по блоку, до проверки меток. */
type Emit = (item: BatchItem, text: string) => void;

function isAbort(err: unknown): boolean {
  return err instanceof LlmError && err.kind === 'aborted';
}

/**
 * Переводит пачку; каждый готовый блок отдаёт в onItem.
 * Проверяет метки: если они не совпали, блок переводится ещё раз отдельно, а при повторной неудаче
 * отдаётся простым текстом. Бросает LlmError, если часть блоков не переведена (готовые уже отданы).
 */
export async function translateBatch(items: readonly BatchItem[], ctx: TranslateContext, onItem: OnItem): Promise<BatchResult> {
  const result: BatchResult = new Map();
  if (items.length === 0) return result;

  const deliver = (id: string, text: string, plain: boolean): void => {
    result.set(id, { text, plain });
    onItem(id, text, plain);
  };

  /** Блоки, у которых последний полученный вариант со сломанными метками. */
  const broken = new Map<string, { item: BatchItem; text: string }>();
  let failure: unknown = null;
  try {
    await translateRaw(items, ctx, (item, text) => {
      if (validateMarkers(item.text, text)) {
        broken.delete(item.id);
        deliver(item.id, text, false);
      } else {
        broken.set(item.id, { item, text });
      }
    });
  } catch (err) {
    if (isAbort(err)) throw err;
    failure = err;
  }

  for (const { item, text } of broken.values()) {
    const retry: { text?: string } = {};
    const index = items.indexOf(item);
    try {
      await translateRaw([item], withPrevious(ctx, items.slice(0, Math.max(0, index))), (_item, t) => (retry.text = t));
    } catch (err) {
      if (isAbort(err)) throw err;
    }
    if (retry.text !== undefined && validateMarkers(item.text, retry.text)) {
      deliver(item.id, retry.text, false);
    } else {
      console.info('[Metaphrast] Метки потеряны и после повтора, вставляю простой текст:', item.text);
      deliver(item.id, plainFallback(item.text, retry.text ?? text), true);
    }
  }

  if (failure) throw failure;
  return result;
}

function translateRaw(items: readonly BatchItem[], ctx: TranslateContext, emit: Emit): Promise<void> {
  return ctx.profile.mode === 'delimiter' ? translateDelimited(items, ctx, emit) : translateJson(items, ctx, emit, true);
}

function requestBody(ctx: TranslateContext, messages: ChatMessage[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model: ctx.model, messages, ...ctx.profile.params, ...activeStyle(ctx.style)?.params, ...extra };
}

async function translateDelimited(items: readonly BatchItem[], ctx: TranslateContext, emit: Emit): Promise<void> {
  const delimiter = ctx.profile.delimiter ?? HY_DELIMITER;
  const texts = items.map((i) => i.text);
  const strict = needsStrictDelimiter(texts, delimiter);
  const prompt = buildHyPrompt(texts, ctx.sourceLang, ctx.targetLang, delimiter, findTerms(texts, ctx.glossary ?? []), {
    background: ctx.background,
    style: ctx.style,
  });

  // Стриминг: часть отдаётся, как только после неё пришёл разделитель.
  const shown: string[] = [];
  const onProgress: OnProgress | undefined =
    items.length > 1
      ? (textSoFar) => {
          const parts = completedParts(visibleSoFar(textSoFar), delimiter, strict);
          if (parts.length < shown.length) shown.length = 0; // повтор запроса начал ответ заново
          for (let i = shown.length; i < parts.length && i < items.length; i++) {
            if (!parts[i]) break;
            shown.push(parts[i]!);
            emit(items[i]!, parts[i]!);
          }
        }
      : undefined;

  let answer: string;
  try {
    answer = stripThink(await chatCompletion(ctx.baseUrl, requestBody(ctx, [{ role: 'user', content: prompt }]), ctx, onProgress));
  } catch (err) {
    if (!isContextOverflow(err) || items.length === 1) throw err;
    // Пачка не поместилась в контекст (например, контекст делится между параллельными запросами) — делим пополам.
    console.warn('[Metaphrast] Пачка не помещается в контекст модели. Делю пачку пополам.');
    return translateHalves(items, ctx, emit, translateDelimited);
  }

  if (items.length === 1) {
    if (!answer) throw new LlmError('bad-response', 'Модель вернула пустой перевод.', undefined, 'empty-translation');
    emit(items[0]!, answer);
    return;
  }

  const parts = splitByDelimiter(answer, delimiter, strict);
  if (parts.length === items.length && parts.every((p) => p !== '')) {
    items.forEach((item, i) => {
      if (shown[i] !== parts[i]) emit(item, parts[i]!);
    });
    return;
  }
  // Модель сломала разделители — делим пачку пополам и переводим половины заново, вплоть до одиночных блоков.
  // Уже показанные части будут перезаписаны.
  console.warn(`[Metaphrast] Ожидалось частей: ${items.length}, получено: ${parts.length}. Делю пачку пополам.`);
  await translateHalves(items, ctx, emit, translateDelimited);
}

function isContextOverflow(err: unknown): boolean {
  return err instanceof LlmError && err.kind === 'context';
}

/** Переводит пачку двумя половинами по очереди. */
async function translateHalves(
  items: readonly BatchItem[],
  ctx: TranslateContext,
  emit: Emit,
  translate: (items: readonly BatchItem[], ctx: TranslateContext, emit: Emit) => Promise<void>,
): Promise<void> {
  const middle = Math.ceil(items.length / 2);
  await translate(items.slice(0, middle), ctx, emit);
  await translate(items.slice(middle), withPrevious(ctx, items.slice(0, middle)), emit);
}

async function translateJson(
  items: readonly BatchItem[],
  ctx: TranslateContext,
  emit: Emit,
  retryMissing: boolean,
): Promise<void> {
  const local: JsonItem[] = items.map((item, i) => ({ id: i + 1, text: item.text }));
  const { noThinkSuffix, noThinkMatch } = ctx.profile;
  const suffix = noThinkSuffix && noThinkMatch?.test(ctx.model) ? noThinkSuffix : undefined;
  const terms = findTerms(
    items.map((i) => i.text),
    ctx.glossary ?? [],
  );
  const messages = buildGeneralMessages(local, ctx.sourceLang, ctx.targetLang, suffix, terms, {
    background: ctx.background,
    style: ctx.style,
  });
  const body = requestBody(ctx, messages, {
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'translation', strict: true, schema: TRANSLATION_JSON_SCHEMA },
    },
  });
  let raw: string;
  try {
    raw = await chatCompletion(ctx.baseUrl, body, ctx);
  } catch (err) {
    if (!isContextOverflow(err) || items.length === 1) throw err;
    console.warn('[Metaphrast] Пачка не помещается в контекст модели. Делю пачку пополам.');
    return translateHalves(items, ctx, emit, (half, c, e) => translateJson(half, c, e, retryMissing));
  }
  const translated = parseJsonItems(stripThink(raw));

  const missing: BatchItem[] = [];
  items.forEach((item, i) => {
    const text = translated.get(i + 1);
    if (text) emit(item, text);
    else missing.push(item);
  });
  if (missing.length === 0) return;
  if (retryMissing) return translateJson(missing, ctx, emit, false);
  throw new LlmError('bad-response', `Модель не вернула перевод для ${missing.length} из ${items.length} блоков.`, undefined, 'missing-blocks', [
    missing.length,
    items.length,
  ]);
}
