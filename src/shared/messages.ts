import type { DisplayMode } from './settings';
import type { BatchItem } from '@lm-translate/core';
import type { ConnectionStatus, TranslationProgress } from './types';

// ---------- popup/options → service worker (chrome.runtime.sendMessage) ----------

/** Проверить соединение по сохранённым настройкам. */
export interface GetStatusMessage {
  type: 'get-status';
}

/** Проверить адрес, введённый пользователем (ещё не сохранённый). */
export interface CheckServerMessage {
  type: 'check-server';
  serverUrl: string;
}

/** Перевести видимую часть вкладки (или вернуть перевод из памяти). */
export interface StartMessage {
  type: 'start';
  tabId: number;
}

export interface ShowOriginalMessage {
  type: 'show-original';
  tabId: number;
}

export interface GetProgressMessage {
  type: 'get-progress';
  tabId: number;
}

/** Прервать перевод вкладки: активный запрос к модели и очередь. */
export interface StopMessage {
  type: 'stop';
  tabId: number;
}

/** Горячая клавиша: перевести страницу или, если перевод показан, вернуть оригинал. */
export interface ToggleMessage {
  type: 'toggle';
  tabId: number;
}

/** «Перевести выделенное» (контекстное меню) — перевод во всплывающей карточке. */
export interface TranslateSelectionMessage {
  type: 'translate-selection';
  tabId: number;
  /** Текст выделения от Chrome — на случай, если страница его уже не отдаёт (выделение в поле ввода). */
  selectionText?: string;
}

export interface CacheInfoRequest {
  type: 'cache-info';
}

export interface CacheClearRequest {
  type: 'cache-clear';
}

/** Найти имена и термины на странице вкладки (ROADMAP шаг 3); результат — черновик глоссария сайта. */
export interface FindTermsMessage {
  type: 'find-terms';
  tabId: number;
}

/** Ход поиска имён во вкладке. */
export interface TermsStatusRequest {
  type: 'terms-status';
  tabId: number;
}

/** Прервать поиск имён во вкладке. */
export interface CancelTermsMessage {
  type: 'cancel-terms';
  tabId: number;
}

/** Перевести текст в поле ввода вкладки (то же, что горячая клавиша translate-input). */
export interface TranslateInputMessage {
  type: 'translate-input';
  tabId: number;
}

/** Настройки наведения или YouTube изменились: зарегистрировать или снять content script и перехват субтитров. */
export interface SyncHoverMessage {
  type: 'sync-hover';
}

/** Перевод субтитров YouTube во вкладке: включить или убрать. */
export interface SubtitlesMessage {
  type: 'subtitles';
  tabId: number;
  action: 'start' | 'stop';
}

export type RequestMessage =
  | GetStatusMessage
  | CheckServerMessage
  | StartMessage
  | ShowOriginalMessage
  | GetProgressMessage
  | StopMessage
  | ToggleMessage
  | TranslateSelectionMessage
  | CacheInfoRequest
  | CacheClearRequest
  | FindTermsMessage
  | TermsStatusRequest
  | CancelTermsMessage
  | TranslateInputMessage
  | SyncHoverMessage
  | SubtitlesMessage;

// ---------- service worker → popup/options (ответы) ----------

export interface StatusMessage {
  type: 'status';
  status: ConnectionStatus;
  /** Номер сборки service worker — для проверки, что расширение перезагружено после сборки. */
  buildId: string;
}

/** Ответ на start / show-original / get-progress. progress = null — content script ещё не внедрён. */
export interface ProgressMessage {
  type: 'progress';
  ok: boolean;
  error: string | null;
  progress: TranslationProgress | null;
}

/** Размер кэша; error — если IndexedDB недоступна. */
export interface CacheInfoMessage {
  type: 'cache-info';
  bytes: number;
  entries: number;
  error: string | null;
}

/** Ответ на sync-hover: что зарегистрировано и к чему есть доступ. */
export interface HoverStateMessage {
  type: 'hover-state';
  /** Content script для наведения зарегистрирован. */
  registered: boolean;
  allSites: boolean;
  /** Перехват субтитров YouTube зарегистрирован (автоперевод субтитров). */
  youtubeRegistered: boolean;
  /** Есть доступ к youtube.com. */
  youtubeAccess: boolean;
}

/**
 * Поиск имён во вкладке: idle — не запускался или отменён; done — черновик сохранён
 * (found — сколько найдено), error — текст ошибки.
 */
export interface TermsStatusMessage {
  type: 'terms-status';
  state: 'idle' | 'running' | 'done' | 'error';
  site: string | null;
  done: number;
  total: number;
  found: number;
  error: string | null;
}

export interface ResponseMap {
  'get-status': StatusMessage;
  'check-server': StatusMessage;
  start: ProgressMessage;
  'show-original': ProgressMessage;
  'get-progress': ProgressMessage;
  stop: ProgressMessage;
  toggle: ProgressMessage;
  'translate-selection': ProgressMessage;
  'cache-info': CacheInfoMessage;
  'cache-clear': CacheInfoMessage;
  'find-terms': TermsStatusMessage;
  'terms-status': TermsStatusMessage;
  'cancel-terms': TermsStatusMessage;
  'translate-input': ProgressMessage;
  'sync-hover': HoverStateMessage;
  subtitles: ProgressMessage;
}

/**
 * Сообщение пришло со страницы самого расширения (popup, настройки)?
 * По sender.tab их не отличить: страница настроек открывается во вкладке, и tab у неё есть.
 * Content script сюда не пишет — его адрес принадлежит сайту.
 */
export function isFromExtensionPage(senderUrl: string | undefined, extensionOrigin: string): boolean {
  return senderUrl !== undefined && senderUrl.startsWith(extensionOrigin);
}

/** Отправить запрос в service worker и дождаться ответа. */
export async function sendToBackground<M extends RequestMessage>(message: M): Promise<ResponseMap[M['type']]> {
  const response = (await chrome.runtime.sendMessage(message)) as ResponseMap[M['type']] | undefined;
  if (!response) throw new Error('Service worker не ответил');
  return response;
}

// ---------- service worker → content script (chrome.tabs.sendMessage) ----------

export interface ContentStartMessage {
  type: 'lmt-start';
  targetLang: string;
  maxBatchTokens: number;
  displayMode: DisplayMode;
  /** Передавать с пачкой предыдущие абзацы (контекст). */
  useContext: boolean;
}

/** Перевести выделенный текст и показать карточку рядом с выделением. */
export interface ContentSelectionMessage {
  type: 'lmt-translate-selection';
  targetLang: string;
  maxBatchTokens: number;
  selectionText?: string;
  /** Масштаб карточки, % (настройка cardScale). */
  cardScale?: number;
}

export interface ContentShowOriginalMessage {
  type: 'lmt-show-original';
}

export interface ContentGetProgressMessage {
  type: 'lmt-get-progress';
}

/** Стоп: забыть отправленные пачки; неготовые блоки снова ждут команды «Перевести». */
export interface ContentStopMessage {
  type: 'lmt-stop';
}

/** Перевести текст в поле ввода, где стоит курсор (ответ — progress). */
export interface ContentInputMessage {
  type: 'lmt-translate-input';
  targetLang: string;
  maxBatchTokens: number;
}

/** Включить или убрать перевод субтитров YouTube (ответ — progress). */
export interface ContentSubtitlesMessage {
  type: 'lmt-subtitles';
  action: 'start' | 'stop';
  targetLang: string;
  maxBatchTokens: number;
  useContext: boolean;
  showOriginal: boolean;
  /** Масштаб текста субтитров, % (настройка subtitleScale). */
  scale?: number;
}

/** Текст страницы для поиска имён: исходные тексты блоков по порядку (ответ — PageText). */
export interface ContentCollectTextMessage {
  type: 'lmt-collect-text';
  targetLang: string;
}

export interface PageText {
  /** Адрес страницы (для глоссария сайта). */
  url: string;
  sourceLang: string;
  /** Исходные тексты блоков в порядке документа (с метками <1>…</1>). */
  paragraphs: string[];
}

export type ContentCommand =
  | ContentStartMessage
  | ContentShowOriginalMessage
  | ContentGetProgressMessage
  | ContentStopMessage
  | ContentSelectionMessage
  | ContentCollectTextMessage
  | ContentInputMessage
  | ContentSubtitlesMessage;

// ---------- порт content ↔ service worker (chrome.runtime.connect) ----------

export const PORT_NAME = 'lmt';

export type Priority = 'high' | 'low';

export interface TranslateBatchMessage {
  type: 'translate-batch';
  batchId: string;
  priority: Priority;
  items: BatchItem[];
  sourceLang: string;
  targetLang: string;
  /** Предыдущие абзацы страницы (pickBackground); нет поля — контекст выключен. */
  background?: string;
}

/** Пачка вошла в зону видимости или ушла из неё, пока ждала в очереди. */
export interface ReprioritizeMessage {
  type: 'reprioritize';
  batchId: string;
  priority: Priority;
}

/** Отменить все пачки этой вкладки (кнопка «Стоп»). */
export interface CancelMessage {
  type: 'cancel';
}

/** Для перевода без команды service worker (наведение): целевой язык, размер пачки, контекст. */
export interface SetupRequestMessage {
  type: 'setup';
}

/** Перевод дорожки субтитров из кэша по видео (ответ — subs-cache). */
export interface SubsCacheGetMessage {
  type: 'subs-cache-get';
  requestId: number;
  signature: string;
  targetLang: string;
}

/** Сохранить перевод всей дорожки субтитров. */
export interface SubsCachePutMessage {
  type: 'subs-cache-put';
  signature: string;
  targetLang: string;
  translations: string[];
}

/** Внедрить скрипт перехвата субтитров в страницу (MAIN world); ответ — hook-injected. */
export interface InjectHookMessage {
  type: 'inject-hook';
  requestId: number;
}

export type ContentToWorker =
  | TranslateBatchMessage
  | ReprioritizeMessage
  | CancelMessage
  | SetupRequestMessage
  | SubsCacheGetMessage
  | SubsCachePutMessage
  | InjectHookMessage;

export interface BatchPartMessage {
  type: 'batch-part';
  batchId: string;
  id: string;
  text: string;
  /** Метки сломаны и после повтора — text уже без меток, вставлять как простой текст. */
  plain: boolean;
}

export interface BatchDoneMessage {
  type: 'batch-done';
  batchId: string;
}

export interface BatchErrorMessage {
  type: 'batch-error';
  batchId: string;
  error: string;
}

/** Ответ на setup; error — сервер недоступен (перевод при наведении не начнётся). */
export interface SetupMessage {
  type: 'setup';
  targetLang: string;
  maxBatchTokens: number;
  useContext: boolean;
  error: string | null;
}

export interface SubsCacheMessage {
  type: 'subs-cache';
  requestId: number;
  /** null — в кэше нет (или кэш выключен). */
  translations: string[] | null;
}

export interface HookInjectedMessage {
  type: 'hook-injected';
  requestId: number;
  error: string | null;
}

export type WorkerToContent =
  | BatchPartMessage
  | BatchDoneMessage
  | BatchErrorMessage
  | SetupMessage
  | SubsCacheMessage
  | HookInjectedMessage;
