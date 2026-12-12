/** Модель из ответа GET /v1/models. */
export interface ModelInfo {
  id: string;
}

/** Состояние соединения с сервером модели. */
export interface ConnectionStatus {
  serverUrl: string;
  connected: boolean;
  models: ModelInfo[];
  /** Модель, которая будет использоваться: сохранённая или первая из списка. */
  model: string | null;
  /** Текст ошибки для пользователя, если соединения нет. */
  error: string | null;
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
}

/** Блок текста в пачке. */
export interface BatchItem {
  id: string;
  text: string;
}
