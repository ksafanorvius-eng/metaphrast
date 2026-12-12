/** Профили моделей: формат пачки, параметры генерации, лимиты (SPEC.md, раздел «Профили моделей»). */

export type ProfileId = 'hy-mt3-7b' | 'hy-mt3-30b' | 'general';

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
  /** Добавляется к user-сообщению, если имя модели подходит под noThinkMatch. */
  noThinkSuffix?: string;
  noThinkMatch?: RegExp;
}

export const HY_DELIMITER = '\n%%\n';

/** Параметры Hy-MT3 — из README Hy-MT3 (раздел Inference and Deployment) и таблицы SPEC. */
export const PROFILES: Readonly<Record<ProfileId, ModelProfile>> = {
  'hy-mt3-7b': {
    id: 'hy-mt3-7b',
    title: 'Hy-MT3 7B',
    match: /hy-?mt/i,
    mode: 'delimiter',
    delimiter: HY_DELIMITER,
    params: { temperature: 0.7, top_p: 0.6, top_k: 20, repeat_penalty: 1.05, max_tokens: 4096 },
    maxBatchTokens: 2000,
    contextLimit: 8192,
  },
  'hy-mt3-30b': {
    id: 'hy-mt3-30b',
    title: 'Hy-MT3 30B-A3B',
    match: /hy-?mt.*(30b|a3b)/i,
    mode: 'delimiter',
    delimiter: HY_DELIMITER,
    params: { temperature: 0.7, top_p: 1.0, max_tokens: 4096 },
    maxBatchTokens: 2000,
    contextLimit: 8192,
  },
  general: {
    id: 'general',
    title: 'Универсальный (JSON)',
    match: /.*/,
    mode: 'json',
    params: { temperature: 0.2, top_p: 0.9, max_tokens: 8192 },
    maxBatchTokens: 3000,
    contextLimit: 16384,
    noThinkSuffix: '/no_think',
    noThinkMatch: /qwen3/i,
  },
};

export function isProfileId(value: string): value is ProfileId {
  return Object.hasOwn(PROFILES, value);
}

/** Профиль по имени модели; override — ручной выбор из настроек ('' = авто). */
export function resolveProfile(modelId: string, override = ''): ModelProfile {
  if (isProfileId(override)) return PROFILES[override];
  if (PROFILES['hy-mt3-30b'].match.test(modelId)) return PROFILES['hy-mt3-30b'];
  if (PROFILES['hy-mt3-7b'].match.test(modelId)) return PROFILES['hy-mt3-7b'];
  return PROFILES.general;
}
