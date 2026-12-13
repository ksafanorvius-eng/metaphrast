/** Профили моделей: формат пачки, параметры генерации, лимиты (SPEC.md, раздел «Профили моделей»). */

export type ProfileId = 'hy-mt3-7b' | 'hy-mt3-30b' | 'sherkala' | 'kazllm' | 'general';

export interface GenerationParams {
  temperature: number;
  top_p: number;
  top_k?: number;
  repeat_penalty?: number;
  max_tokens: number;
}

export interface ModelProfile {
  id: ProfileId;
  /** Название для интерфейса. */
  title: string;
  /** По имени модели. */
  match: RegExp;
  mode: 'delimiter' | 'json';
  /** Разделитель блоков в режиме delimiter. README Hy-MT3 конкретный символ не задаёт. */
  delimiter?: string;
  params: GenerationParams;
  maxBatchTokens: number;
  contextLimit: number;
  /** Во сколько раз перевод длиннее исходного текста в токенах; по умолчанию OUTPUT_PER_INPUT_TOKEN. */
  outputPerInputToken?: number;
  /** Добавляется к user-сообщению, если имя модели подходит под noThinkMatch. */
  noThinkSuffix?: string;
  noThinkMatch?: RegExp;
}

export const HY_DELIMITER = '\n%%\n';

/**
 * Параметры Hy-MT3 — из README Hy-MT3 (раздел Inference and Deployment) и таблицы SPEC.
 * Размер пачки и temperature 7B подобраны замерами этапа 5 (docs/benchmark.md).
 * Профиль 7B подходит и для Hy-MT3-1.8B: README рекомендует для них одинаковые параметры.
 */
export const PROFILES: Readonly<Record<ProfileId, ModelProfile>> = {
  'hy-mt3-7b': {
    id: 'hy-mt3-7b',
    title: 'Hy-MT3 7B',
    match: /hy-?mt/i,
    mode: 'delimiter',
    delimiter: HY_DELIMITER,
    // top_p, top_k, repeat_penalty — из README; temperature 0.2 вместо 0.7 по замерам (docs/benchmark.md):
    // при top_p 0.6 разница небольшая, но при 0.2 меньше грамматических ошибок и перевод стабильнее.
    params: { temperature: 0.2, top_p: 0.6, top_k: 20, repeat_penalty: 1.05, max_tokens: 4096 },
    maxBatchTokens: 1200,
    contextLimit: 8192,
  },
  'hy-mt3-30b': {
    id: 'hy-mt3-30b',
    title: 'Hy-MT3 30B-A3B',
    match: /hy-?mt.*(30b|a3b)/i,
    mode: 'delimiter',
    delimiter: HY_DELIMITER,
    params: { temperature: 0.7, top_p: 1.0, max_tokens: 4096 },
    maxBatchTokens: 1200,
    contextLimit: 8192,
  },
  // Казахские модели на основе Llama 3.1 8B (docs/ROADMAP.md, шаг 2): инструкционные, режим json
  // с тем же системным промптом, что у general. Контекст — как обычно загружают в LM Studio.
  sherkala: {
    id: 'sherkala',
    title: 'Sherkala 8B (казахский)',
    match: /sherkala/i,
    mode: 'json',
    params: { temperature: 0.2, top_p: 0.9, max_tokens: 4096 },
    maxBatchTokens: 1200,
    contextLimit: 8192,
  },
  kazllm: {
    id: 'kazllm',
    title: 'ISSAI KazLLM 8B (казахский)',
    match: /kaz-?llm/i,
    mode: 'json',
    params: { temperature: 0.2, top_p: 0.9, max_tokens: 4096 },
    maxBatchTokens: 1200,
    contextLimit: 8192,
  },
  general: {
    id: 'general',
    title: 'Универсальный (JSON)',
    match: /.*/,
    mode: 'json',
    params: { temperature: 0.2, top_p: 0.9, max_tokens: 8192 },
    maxBatchTokens: 2500,
    contextLimit: 16384,
    noThinkSuffix: '/no_think',
    noThinkMatch: /qwen3/i,
  },
};

export function isProfileId(value: string): value is ProfileId {
  return Object.hasOwn(PROFILES, value);
}

const AUTO_ORDER: readonly ProfileId[] = ['hy-mt3-30b', 'hy-mt3-7b', 'sherkala', 'kazllm'];

/** Профиль по имени модели; override — ручной выбор из настроек ('' = авто). */
export function resolveProfile(modelId: string, override = ''): ModelProfile {
  if (isProfileId(override)) return PROFILES[override];
  // Конкретные профили — раньше общих: 30B раньше 7B (оба подходят под hy-mt), general — последним.
  for (const id of AUTO_ORDER) if (PROFILES[id].match.test(modelId)) return PROFILES[id];
  return PROFILES.general;
}

/** Пачка меньше этого почти не выигрывает у перевода по одному блоку. */
export const MIN_BATCH_TOKENS = 200;

/**
 * Во сколько раз перевод длиннее исходного текста в токенах (по оценке estimateTokens).
 * Замеры на Hy-MT3 (docs/benchmark.md): английский → русский 2,1–2,6, китайский → 2,3, японский → 1,7.
 */
export const OUTPUT_PER_INPUT_TOKEN = 2.6;

/**
 * Наибольший размер пачки для профиля.
 * - Перевод пачки должен уместиться в max_tokens (с запасом 20 %): обрезанный ответ не делится на части,
 *   и пачку приходится переводить заново по половинам.
 * - Исходный текст вместе с переводом — в контекст модели. LM Studio делит контекст между параллельными
 *   запросами (замеры: 4 запроса по ~1000 токенов при контексте 8192 — «Context size has been exceeded»),
 *   поэтому каждому запросу достаётся 1/concurrency контекста (с запасом 10 % на промпт).
 * - reserveTokens — место под предыдущие абзацы (контекст, ROADMAP шаг 3): они входят в запрос,
 *   но не переводятся, поэтому вычитаются из доли контекста до деления на «вход + перевод».
 */
export function batchTokensLimit(profile: ModelProfile, concurrency = 1, reserveTokens = 0): number {
  const ratio = profile.outputPerInputToken ?? OUTPUT_PER_INPUT_TOKEN;
  const byOutput = (profile.params.max_tokens * 0.8) / ratio;
  const byContext = ((profile.contextLimit * 0.9) / Math.max(1, concurrency) - reserveTokens) / (1 + ratio);
  return Math.max(MIN_BATCH_TOKENS, Math.floor(Math.min(byOutput, byContext) / 100) * 100);
}

/** Размер пачки: из настроек (0 — из профиля), в пределах MIN_BATCH_TOKENS…batchTokensLimit. */
export function effectiveBatchTokens(profile: ModelProfile, override: number, concurrency = 1, reserveTokens = 0): number {
  const value = Number.isFinite(override) && override > 0 ? Math.round(override) : profile.maxBatchTokens;
  return Math.min(batchTokensLimit(profile, concurrency, reserveTokens), Math.max(MIN_BATCH_TOKENS, value));
}
