import type { AnswerLength, AssistantTask, BatchItem, DictHeader, DictLang, RubySpan, WordInfo } from '@lm-translate/core';
import type { DisplayMode } from './settings';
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

/** Режим изучения во вкладке (ROADMAP шаг 7): включить, выключить или переключить (on не задан). */
export interface LearnModeMessage {
  type: 'learn-mode';
  tabId: number;
  on?: boolean;
}

/** Фуригана / пиньинь во вкладке (ROADMAP шаг 7): включить, выключить или переключить (on не задан). */
export interface RubyModeMessage {
  type: 'ruby-mode';
  tabId: number;
  on?: boolean;
}

/** Словари режима изучения (ROADMAP шаг 7): установлены ли; load — загрузить и замерить. */
export interface DictInfoRequest {
  type: 'dict-info';
  load?: boolean;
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
  | SubtitlesMessage
  | LearnModeMessage
  | RubyModeMessage
  | DictInfoRequest;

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

export interface DictInfo {
  lang: DictLang;
  installed: boolean;
  /** Заголовок файла: источник, даты, лицензия (без таблицы чтений). */
  header: Omit<DictHeader, 'charReadings'> | null;
  loaded: boolean;
  /** Сколько заняла загрузка: распаковка и разбор. */
  loadMs: number | null;
  error: string | null;
}

export interface DictInfoMessage {
  type: 'dict-info';
  dictionaries: DictInfo[];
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
  'learn-mode': ProgressMessage;
  'ruby-mode': ProgressMessage;
  'dict-info': DictInfoMessage;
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

/**
 * Текст страницы для помощника (ROADMAP шаг 6): page — вся страница; before-viewport — до нижнего края
 * экрана («что тут произошло?»); selection — вся страница и место выделения. Ответ — PageContext.
 */
export interface ContentCollectContextMessage {
  type: 'lmt-collect-context';
  mode: 'page' | 'before-viewport' | 'selection';
}

export interface PageContext {
  url: string;
  title: string;
  sourceLang: string;
  /** Исходные тексты абзацев по порядку документа (без меток). */
  paragraphs: string[];
  /** Номера абзацев, видимых на экране. */
  visible: number[];
  /** Выделение: текст, номер абзаца и сколько знаков этого абзаца до конца выделения. */
  selection?: { text: string; focus: number; offset: number };
}

/** Режим изучения: клик по слову — разбор (ответ — progress). on не задан — переключить. */
export interface ContentLearnMessage {
  type: 'lmt-learn';
  on?: boolean;
  /** Масштаб карточки, % (настройка cardScale). */
  cardScale?: number;
}

/** Чтения над иероглифами (фуригана, пиньинь); on не задан — переключить. scale — размер подписи, %. */
export interface ContentRubyMessage {
  type: 'lmt-ruby';
  on?: boolean;
  scale?: number;
}

export type ContentCommand =
  | ContentCollectContextMessage
  | ContentStartMessage
  | ContentShowOriginalMessage
  | ContentGetProgressMessage
  | ContentStopMessage
  | ContentSelectionMessage
  | ContentCollectTextMessage
  | ContentInputMessage
  | ContentSubtitlesMessage
  | ContentLearnMessage
  | ContentRubyMessage;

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

/** Разобрать слово под курсором: абзац, позиция клика в нём и язык (ROADMAP шаг 7). */
export interface LearnLookupMessage {
  type: 'learn-lookup';
  requestId: number;
  text: string;
  offset: number;
  lang: string;
}

/** Карточку закрыли или кликнули другое слово: запросы к модели по этому слову не нужны. */
export interface LearnCancelMessage {
  type: 'learn-cancel';
  requestId: number;
}

/** «Подробнее»: объяснение слова в боковой панели (слово уже выделено на странице). */
export interface LearnMoreMessage {
  type: 'learn-more';
  requestId: number;
  word: string;
}

/** Чтения для абзацев: словарь языка (ja, zh) и локаль сегментатора (zh, zh-Hant). */
export interface RubyRequestMessage {
  type: 'ruby-request';
  requestId: number;
  lang: 'ja' | 'zh';
  locale: string;
  texts: string[];
}

export type ContentToWorker =
  | TranslateBatchMessage
  | ReprioritizeMessage
  | CancelMessage
  | SetupRequestMessage
  | SubsCacheGetMessage
  | SubsCachePutMessage
  | InjectHookMessage
  | LearnLookupMessage
  | LearnCancelMessage
  | LearnMoreMessage
  | RubyRequestMessage;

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

// ---------- порт боковой панели ↔ service worker (ROADMAP шаг 6) ----------

export const PANEL_PORT_NAME = 'lmt-panel';

/**
 * Задача помощнику. context — текст, собранный заранее (пункт контекстного меню: выделение снимается
 * сразу, пока оно есть); без него service worker собирает текст вкладки сам.
 */
export interface PanelAskMessage {
  type: 'panel-ask';
  requestId: string;
  tabId: number;
  task: AssistantTask;
  question?: string;
  fragment?: string;
  length?: AnswerLength;
  context?: PageContext;
}

/** Прервать задачу (или все задачи панели, если requestId нет). */
export interface PanelStopMessage {
  type: 'panel-stop';
  requestId?: string;
}

export type PanelToWorker = PanelAskMessage | PanelStopMessage;

/** Что сейчас делается: «Читаю текст по частям: 2 из 5». */
export interface PanelStageMessage {
  type: 'panel-stage';
  requestId: string;
  stage: string;
}

/** Ответ по мере генерации (весь текст на этот момент). */
export interface PanelTextMessage {
  type: 'panel-text';
  requestId: string;
  text: string;
}

/** Задача закончена: ответ или ошибка; noAccess — нет доступа к странице (нужен Alt+Q или значок). */
export interface PanelDoneMessage {
  type: 'panel-done';
  requestId: string;
  text: string;
  error: string | null;
  noAccess?: boolean;
  model: string | null;
  /** Заголовок страницы, по которой отвечали. */
  title?: string;
}

export type WorkerToPanel = PanelStageMessage | PanelTextMessage | PanelDoneMessage;

/** Задача из контекстного меню ждёт открытия панели (chrome.storage.session, ключ PANEL_PENDING_KEY). */
export interface PanelPending {
  tabId: number;
  task: AssistantTask;
  fragment: string;
  context: PageContext | null;
  error: string | null;
  at: number;
}

export const PANEL_PENDING_KEY = 'panel-pending';

/** История вопросов и ответов вкладки в chrome.storage.session: ключ — префикс и номер вкладки. */
export const PANEL_HISTORY_PREFIX = 'assistant:';

export function panelHistoryKey(tabId: number): string {
  return `${PANEL_HISTORY_PREFIX}${tabId}`;
}

/** Разбор слова из словаря — сразу; word = null — под курсором нет слова. */
export interface LearnWordMessage {
  type: 'learn-word';
  requestId: number;
  word: WordInfo | null;
  /** Предложение со словом — для примера в «Моих словах». */
  sentence: string;
  error: string | null;
}

/**
 * Ответы модели по слову, по мере готовности:
 *   context — перевод слова в этом предложении; sense — номер подходящего значения;
 *   senses — значения на языке пользователя; sentence — перевод предложения; done — всё.
 */
export interface LearnUpdateMessage {
  type: 'learn-update';
  requestId: number;
  part: 'context' | 'sense' | 'senses' | 'sentence' | 'done';
  text?: string;
  index?: number | null;
  list?: string[];
  error?: string;
}

/** Ответ на «Подробнее»: error — панель не открылась (подсказка, как открыть). */
export interface LearnMoreResultMessage {
  type: 'learn-more';
  requestId: number;
  error: string | null;
}

/** Чтения по абзацам (в том же порядке); spans = null — ошибка (нет словаря). */
export interface RubyResultMessage {
  type: 'ruby-result';
  requestId: number;
  spans: RubySpan[][] | null;
  error: string | null;
}

export type WorkerToContent =
  | BatchPartMessage
  | BatchDoneMessage
  | BatchErrorMessage
  | SetupMessage
  | SubsCacheMessage
  | HookInjectedMessage
  | LearnWordMessage
  | LearnUpdateMessage
  | LearnMoreResultMessage
  | RubyResultMessage;
