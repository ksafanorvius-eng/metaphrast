import type { ModelInfo, ServerKind } from '@metaphrast/core';

/** Состояние соединения с сервером модели. */
export interface ConnectionStatus {
  serverUrl: string;
  connected: boolean;
  models: ModelInfo[];
  /** Модель, которая будет использоваться: сохранённая или первая из списка. */
  model: string | null;
  /** Текст ошибки для пользователя, если соединения нет. */
  error: string | null;
  /** Какой это сервер, если удалось узнать (ROADMAP шаг 11). */
  server?: ServerKind;
}

/** Прогресс перевода вкладки (считает content script). */
export interface TranslationProgress {
  /** Блоков взято в перевод. */
  total: number;
  /** Переведено. */
  done: number;
  /** Отправлено в перевод и ещё не готово. */
  pending: number;
  /** Не удалось перевести. */
  failed: number;
  /** Сейчас показан оригинал. */
  showingOriginal: boolean;
  /** Последняя ошибка перевода. */
  lastError: string | null;
  /** Время перевода страницы, мс (без пауз, когда переводить нечего); null — ещё не переводили. */
  elapsedMs: number | null;
  /** Последний перевод прерван кнопкой «Стоп». */
  stopped: boolean;
  /** Перевод субтитров YouTube (ROADMAP шаг 5). */
  subtitles?: SubtitleStatus;
  /** Встроенных плееров YouTube на странице (iframe; ROADMAP шаг 8). Считает только основная страница. */
  videoFrames?: number;
  /** Режим изучения включён: клик по слову — разбор (ROADMAP шаг 7). */
  learning?: boolean;
  /** Фуригана / пиньинь на странице (ROADMAP шаг 7). */
  ruby?: RubyStatus;
}

export interface RubyStatus {
  on: boolean;
  /** Абзацев с чтениями / взято всего. */
  done: number;
  total: number;
  error: string | null;
}

export type SubtitleState = 'idle' | 'waiting' | 'translating' | 'done' | 'error';

export interface SubtitleStatus {
  /** На странице есть плеер YouTube. */
  available: boolean;
  state: SubtitleState;
  videoId: string | null;
  /** Предложений в дорожке и сколько из них переведено. */
  total: number;
  done: number;
  error: string | null;
}
