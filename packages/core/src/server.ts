/**
 * Сервер модели (ROADMAP шаг 11, часть Б): какой это сервер — LM Studio, Ollama, llama.cpp — и сколько
 * контекста у модели на самом деле. Профиль знает типичный контекст, а сервер — настоящий: у Ollama по
 * умолчанию 4096, и помощник с контекстом из профиля (8192) получал бы ошибку на каждый запрос.
 */
import type { LlmError } from './llm-client';
import type { ModelProfile } from './profiles';
import type { ModelInfo } from './types';

export type ServerKind = 'lmstudio' | 'ollama' | 'llamacpp' | 'other';

export interface ServerContext {
  /** Токенов контекста. */
  tokens: number;
  /**
   * true — столько достаётся каждому запросу (Ollama: num_ctx на запрос; llama-server: контекст слота);
   * false — общий контекст, который сервер делит между параллельными запросами (LM Studio).
   */
  perRequest: boolean;
}

export interface ServerInfo {
  kind: ServerKind;
  /** null — сервер не сообщил. */
  context: ServerContext | null;
}

/** Контекст Ollama, если у модели нет num_ctx и она ещё не загружена (проверено на Ollama 0.40). */
export const OLLAMA_DEFAULT_CONTEXT = 4096;

const PROBE_TIMEOUT_MS = 3000;

/** Адрес без /v1: там у Ollama и LM Studio свои API (/api/…). */
export function serverRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/** Догадка по порту — когда сервер не отвечает и спросить его нельзя. */
export function guessServerKind(baseUrl: string): ServerKind {
  try {
    const port = new URL(baseUrl).port;
    if (port === '11434') return 'ollama';
    if (port === '1234') return 'lmstudio';
  } catch {
    // некорректный адрес
  }
  return 'other';
}

interface ProbeOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** JSON по адресу или null — любые ошибки (нет такого API, таймаут) означают «не знаем». */
async function getJson(url: string, init: RequestInit, options: ProbeOptions): Promise<unknown> {
  const { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = options;
  const timer = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
  try {
    const response = await fetchImpl(url, { ...init, signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

const positive = (value: unknown): number | null => (typeof value === 'number' && value > 0 ? Math.floor(value) : null);

/** Контекст модели Ollama: загруженной — из /api/ps, иначе num_ctx из параметров модели, иначе по умолчанию. */
async function ollamaContext(root: string, model: string, options: ProbeOptions): Promise<number> {
  const sameModel = (name: unknown): boolean =>
    typeof name === 'string' && (name === model || name === `${model}:latest` || `${name}:latest` === model);
  const ps = (await getJson(`${root}/api/ps`, { method: 'GET' }, options)) as { models?: unknown } | null;
  if (Array.isArray(ps?.models)) {
    for (const entry of ps.models as { name?: unknown; model?: unknown; context_length?: unknown }[]) {
      const tokens = positive(entry?.context_length);
      if (tokens && (sameModel(entry?.name) || sameModel(entry?.model))) return tokens;
    }
  }
  const show = (await getJson(
    `${root}/api/show`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) },
    options,
  )) as { parameters?: unknown } | null;
  const numCtx = typeof show?.parameters === 'string' ? /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(show.parameters)?.[1] : undefined;
  return numCtx ? Number(numCtx) : OLLAMA_DEFAULT_CONTEXT;
}

/**
 * Узнаёт сервер и контекст модели. Ошибок не бросает: чего не удалось узнать — того нет в ответе.
 * models — уже полученный список /v1/models (у llama-server там и контекст слота).
 */
export async function probeServer(
  baseUrl: string,
  model: string,
  models: readonly ModelInfo[],
  options: ProbeOptions = {},
): Promise<ServerInfo> {
  const info = models.find((m) => m.id === model);
  if (info?.ownedBy === 'llamacpp' || models.some((m) => m.ownedBy === 'llamacpp')) {
    return { kind: 'llamacpp', context: info?.contextLength ? { tokens: info.contextLength, perRequest: true } : null };
  }
  const root = serverRoot(baseUrl);
  const version = (await getJson(`${root}/api/version`, { method: 'GET' }, options)) as { version?: unknown } | null;
  if (typeof version?.version === 'string') {
    return { kind: 'ollama', context: { tokens: await ollamaContext(root, model, options), perRequest: true } };
  }
  const lmstudio = (await getJson(`${root}/api/v0/models`, { method: 'GET' }, options)) as { data?: unknown } | null;
  if (Array.isArray(lmstudio?.data)) {
    const entry = (lmstudio.data as { id?: unknown; loaded_context_length?: unknown }[]).find((m) => m?.id === model);
    const tokens = positive(entry?.loaded_context_length);
    return { kind: 'lmstudio', context: tokens ? { tokens, perRequest: false } : null };
  }
  return { kind: 'other', context: null };
}

/**
 * Контекст для расчёта пачек и текста помощника в терминах профиля (общий на все параллельные запросы):
 * не больше, чем в профиле, и не больше, чем на самом деле у сервера. Больше профиля не берётся —
 * размеры пачек подобраны замерами, а длинный контекст только замедлил бы помощника.
 */
export function contextLimitFor(profile: ModelProfile, server: ServerContext | null, concurrency = 1): number {
  if (!server) return profile.contextLimit;
  const total = server.perRequest ? server.tokens * Math.max(1, concurrency) : server.tokens;
  return Math.min(profile.contextLimit, total);
}

/** Профиль с контекстом сервера (см. contextLimitFor). */
export function withServerContext(profile: ModelProfile, server: ServerContext | null, concurrency = 1): ModelProfile {
  const contextLimit = contextLimitFor(profile, server, concurrency);
  return contextLimit === profile.contextLimit ? profile : { ...profile, contextLimit };
}

/**
 * Пускает ли сервер POST-запросы расширения. Пустой POST на /chat/completions модель не загружает:
 * сервер сразу отвечает 400 «нет messages». Ollama отвечает 403, если запрос с чужим Origin.
 */
export async function acceptsRequests(baseUrl: string, options: ProbeOptions = {}): Promise<boolean> {
  const { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = options;
  const timer = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    });
    await response.body?.cancel();
    return response.status !== 403;
  } catch {
    return true; // сеть и таймауты покажет обычная проверка
  }
}

const SERVER_NAMES: Record<ServerKind, string> = {
  lmstudio: 'LM Studio',
  ollama: 'Ollama',
  llamacpp: 'llama.cpp',
  other: 'Сервер',
};

export function serverName(kind: ServerKind): string {
  return SERVER_NAMES[kind];
}

/** Текст 403 у Ollama: что вписать, чтобы он пускал расширение. */
export function ollamaOriginsHint(extensionOrigin: string): string {
  return (
    'Ollama не принимает запросы расширения (ошибка 403). Задайте переменную окружения ' +
    `OLLAMA_ORIGINS=${extensionOrigin} и перезапустите Ollama.`
  );
}

/**
 * Текст ошибки для пользователя с подсказкой для его сервера. Сообщения ядра написаны под LM Studio
 * (сервер по умолчанию); для остальных серверов подсказка своя.
 */
export function serverErrorText(err: LlmError, kind: ServerKind, baseUrl: string, extensionOrigin = ''): string {
  if (kind === 'lmstudio') return err.message;
  const name = SERVER_NAMES[kind];
  switch (err.kind) {
    case 'network':
      if (kind === 'ollama') return `Ollama не отвечает (${baseUrl}): запустите Ollama и проверьте адрес в настройках.`;
      if (kind === 'llamacpp') return `llama.cpp не отвечает (${baseUrl}): запустите llama-server и проверьте адрес и порт в настройках.`;
      return `Сервер не отвечает (${baseUrl}): запустите его и проверьте адрес в настройках.`;
    case 'context': {
      const detail = /\(([^()]*)\)\s*$/.exec(err.message)?.[1];
      const hint =
        kind === 'ollama'
          ? 'Текст не помещается в контекст модели: у Ollama по умолчанию всего 4096 токенов. Создайте модель с ' +
            '«PARAMETER num_ctx 16384» в Modelfile (см. README) или задайте переменную OLLAMA_CONTEXT_LENGTH=16384 ' +
            'и перезапустите Ollama; либо уменьшите размер пачки или число параллельных запросов в настройках.'
          : kind === 'llamacpp'
            ? 'Текст не помещается в контекст модели: увеличьте -c при запуске llama-server (контекст делится между ' +
              'слотами -np), уменьшите размер пачки или число параллельных запросов в настройках.'
            : 'Текст не помещается в контекст модели: увеличьте контекст модели на сервере, уменьшите размер пачки ' +
              'или число параллельных запросов в настройках.';
      return detail ? `${hint} (${detail})` : hint;
    }
    case 'no-models':
      return kind === 'ollama'
        ? 'Ollama работает, но моделей нет: скачайте или создайте модель (ollama pull, ollama create — см. README).'
        : `${name} работает, но модели не загружены.`;
    case 'http':
      if (kind === 'ollama' && err.status === 403 && extensionOrigin) return ollamaOriginsHint(extensionOrigin);
      return err.message;
    default:
      return err.message;
  }
}
