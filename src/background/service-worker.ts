import { TranslationCache, cacheKey } from './cache';
import { BUILD_ID } from '../shared/build';
import { LlmError, listModels, translateBatch } from './llm-client';
import { TaskQueue } from './queue';
import {
  PORT_NAME,
  isFromExtensionPage,
  type CacheInfoMessage,
  type ContentCommand,
  type ContentToWorker,
  type ProgressMessage,
  type RequestMessage,
  type ResponseMap,
  type TranslateBatchMessage,
  type WorkerToContent,
} from '../shared/messages';
import { findTerms, getGlossary, termsSignature, type GlossaryEntry } from '../shared/glossary';
import { normalizeLangCode } from '../shared/lang';
import { effectiveBatchTokens, resolveProfile, type ModelProfile } from '../shared/profiles';
import {
  autoTranslateEnabled,
  clampConcurrency,
  getSettings,
  normalizeServerUrl,
  shouldAutoTranslate,
  type Settings,
} from '../shared/settings';
import type { BatchItem, ConnectionStatus, ModelInfo, TranslationProgress } from '../shared/types';

const LOG = '[lm-translate]';

function errorText(err: unknown): string {
  return err instanceof LlmError ? err.message : `Неизвестная ошибка: ${String(err)}`;
}

// ---------- Модели ----------

/** Короткий кэш списка моделей, чтобы не спрашивать сервер на каждую пачку. */
let modelsCache: { serverUrl: string; at: number; models: ModelInfo[] } | null = null;
const MODELS_CACHE_MS = 15_000;

async function getModels(serverUrl: string, fresh = false): Promise<ModelInfo[]> {
  if (!fresh && modelsCache && modelsCache.serverUrl === serverUrl && Date.now() - modelsCache.at < MODELS_CACHE_MS) {
    return modelsCache.models;
  }
  const models = await listModels(serverUrl);
  modelsCache = { serverUrl, at: Date.now(), models };
  return models;
}

function pickModel(models: ModelInfo[], saved: string): string | null {
  return models.some((m) => m.id === saved) ? saved : (models[0]?.id ?? null);
}

interface Backend {
  serverUrl: string;
  model: string;
}

/** Адрес и модель для перевода по текущим настройкам; бросает LlmError. */
async function resolveBackend(settings: Settings, fresh = false): Promise<Backend> {
  const serverUrl = normalizeServerUrl(settings.serverUrl);
  if (serverUrl === null) throw new LlmError('bad-response', 'Некорректный адрес сервера. Пример: http://localhost:1234/v1');
  const model = pickModel(await getModels(serverUrl, fresh), settings.model);
  if (model === null) throw new LlmError('no-models', 'Сервер работает, но модели не загружены.');
  return { serverUrl, model };
}

/** Проверяет сервер и собирает статус для popup/options. */
async function buildStatus(rawUrl: string, savedModel: string): Promise<ConnectionStatus> {
  const serverUrl = normalizeServerUrl(rawUrl);
  if (serverUrl === null) {
    return {
      serverUrl: rawUrl,
      connected: false,
      models: [],
      model: null,
      error: 'Некорректный адрес сервера. Пример: http://localhost:1234/v1',
    };
  }
  try {
    const models = await getModels(serverUrl, true);
    return { serverUrl, connected: true, models, model: pickModel(models, savedModel), error: null };
  } catch (err) {
    if (!(err instanceof LlmError)) console.error(LOG, err);
    return { serverUrl, connected: false, models: [], model: null, error: errorText(err) };
  }
}

// ---------- Content script ----------

async function sendToTab(tabId: number, command: ContentCommand): Promise<TranslationProgress> {
  return (await chrome.tabs.sendMessage(tabId, command)) as TranslationProgress;
}

/** Живой content script уже есть во вкладке? Скрипт от прежней версии расширения не ответит. */
async function isInjected(tabId: number): Promise<boolean> {
  try {
    await sendToTab(tabId, { type: 'lmt-get-progress' });
    return true;
  } catch {
    return false;
  }
}

function progressReply(progress: TranslationProgress | null, error: string | null = null): ProgressMessage {
  return { type: 'progress', ok: error === null, error, progress };
}

/** Внедряет content script, если его ещё нет. Возвращает текст ошибки или null. */
async function ensureInjected(tabId: number): Promise<string | null> {
  if (await isInjected(tabId)) return null;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return null;
  } catch (err) {
    console.warn(LOG, 'Не удалось внедрить content script:', err);
    return 'Эту страницу нельзя перевести (служебная страница Chrome, Web Store или PDF).';
  }
}

/** Настройки и лимит пачки для выбранной модели; бросает LlmError, если сервер недоступен. */
async function translationSetup(): Promise<{ settings: Settings; maxBatchTokens: number }> {
  const settings = await getSettings();
  const { model } = await resolveBackend(settings, true);
  const profile = resolveProfile(model, settings.profile);
  const concurrency = clampConcurrency(settings.concurrency);
  return { settings, maxBatchTokens: effectiveBatchTokens(profile, settings.maxBatchTokens, concurrency) };
}

async function startTranslation(tabId: number): Promise<ProgressMessage> {
  let setup: Awaited<ReturnType<typeof translationSetup>>;
  try {
    setup = await translationSetup();
  } catch (err) {
    return progressReply(null, errorText(err));
  }
  const injectError = await ensureInjected(tabId);
  if (injectError) return progressReply(null, injectError);

  stoppedTabs.delete(tabId);
  try {
    const progress = await sendToTab(tabId, {
      type: 'lmt-start',
      targetLang: setup.settings.targetLang,
      maxBatchTokens: setup.maxBatchTokens,
      displayMode: setup.settings.displayMode,
    });
    return progressReply(progress);
  } catch (err) {
    console.error(LOG, err);
    return progressReply(null, `Страница не ответила: ${String(err)}`);
  }
}

/** Горячая клавиша: перевод показан — вернуть оригинал, иначе перевести (или показать перевод из памяти). */
async function toggleTranslation(tabId: number): Promise<ProgressMessage> {
  const reply = await forwardToTab(tabId, { type: 'lmt-get-progress' });
  const p = reply.progress;
  if (p && p.total > 0 && !p.showingOriginal) return forwardToTab(tabId, { type: 'lmt-show-original' });
  return startTranslation(tabId);
}

/** «Перевести выделенное»: карточку с переводом показывает content script. */
async function translateSelection(tabId: number, selectionText?: string): Promise<ProgressMessage> {
  let setup: Awaited<ReturnType<typeof translationSetup>>;
  try {
    setup = await translationSetup();
  } catch (err) {
    return progressReply(null, errorText(err));
  }
  const injectError = await ensureInjected(tabId);
  if (injectError) return progressReply(null, injectError);
  stoppedTabs.delete(tabId);
  try {
    const progress = await sendToTab(tabId, {
      type: 'lmt-translate-selection',
      targetLang: setup.settings.targetLang,
      maxBatchTokens: setup.maxBatchTokens,
      ...(selectionText ? { selectionText } : {}),
    });
    return progressReply(progress);
  } catch (err) {
    console.error(LOG, err);
    return progressReply(null, `Страница не ответила: ${String(err)}`);
  }
}

async function forwardToTab(tabId: number, command: ContentCommand): Promise<ProgressMessage> {
  try {
    return progressReply(await sendToTab(tabId, command));
  } catch {
    // content script ещё не внедрён — страница не переводилась
    return progressReply(null);
  }
}

/** Стоп: прерываем запросы вкладки сразу, затем сообщаем странице (она пришлёт cancel для остального). */
/**
 * Вкладки, где нажали «Стоп»: пачки, которые страница успела отправить до того, как узнала о стопе,
 * не принимаются, пока не придёт новая команда перевода. Иначе при параллельных запросах такая пачка
 * сразу ушла бы в модель.
 */
const stoppedTabs = new Set<number>();

function isStopped(port: chrome.runtime.Port): boolean {
  const tabId = port.sender?.tab?.id;
  return tabId !== undefined && stoppedTabs.has(tabId);
}

async function stopTranslation(tabId: number): Promise<ProgressMessage> {
  stoppedTabs.add(tabId);
  let cancelled = 0;
  for (const port of ports) {
    if (port.sender?.tab?.id === tabId) cancelled += queue.cancelOwner(port);
  }
  console.info(LOG, `Стоп во вкладке ${tabId}: отменено пачек — ${cancelled}.`);
  return forwardToTab(tabId, { type: 'lmt-stop' });
}

// ---------- Кэш ----------

const cache = new TranslationCache();

async function cacheInfo(): Promise<CacheInfoMessage> {
  try {
    const { bytes, entries } = await cache.stats();
    return { type: 'cache-info', bytes, entries, error: null };
  } catch (err) {
    console.error(LOG, err);
    return { type: 'cache-info', bytes: 0, entries: 0, error: `Кэш недоступен: ${String(err)}` };
  }
}

// ---------- Сообщения popup/options ----------

async function handleMessage(message: RequestMessage): Promise<ResponseMap[RequestMessage['type']]> {
  switch (message.type) {
    case 'get-status': {
      const settings = await getSettings();
      return { type: 'status', status: await buildStatus(settings.serverUrl, settings.model), buildId: BUILD_ID };
    }
    case 'check-server': {
      const settings = await getSettings();
      return { type: 'status', status: await buildStatus(message.serverUrl, settings.model), buildId: BUILD_ID };
    }
    case 'start':
      return startTranslation(message.tabId);
    case 'show-original':
      return forwardToTab(message.tabId, { type: 'lmt-show-original' });
    case 'get-progress':
      return forwardToTab(message.tabId, { type: 'lmt-get-progress' });
    case 'stop':
      return stopTranslation(message.tabId);
    case 'toggle':
      return toggleTranslation(message.tabId);
    case 'translate-selection':
      return translateSelection(message.tabId, message.selectionText);
    case 'cache-info':
      return cacheInfo();
    case 'cache-clear':
      try {
        await cache.clear();
      } catch (err) {
        console.error(LOG, err);
      }
      return cacheInfo();
  }
}

chrome.runtime.onMessage.addListener((message: RequestMessage, sender, sendResponse) => {
  // Команды принимаем только от страниц расширения; content script общается через порт.
  if (!isFromExtensionPage(sender.url, chrome.runtime.getURL(''))) return false;
  handleMessage(message).then(sendResponse, (err: unknown) => {
    console.error(LOG, err);
    sendResponse(undefined);
  });
  return true; // ответ придёт асинхронно
});

// ---------- Порт content ↔ service worker и очередь ----------

/** Пока идёт перевод, раз в 20 с дёргаем API расширения, чтобы Chrome не усыпил service worker. */
let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
function setKeepAlive(busy: boolean): void {
  if (busy && keepAliveTimer === null) {
    keepAliveTimer = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
  } else if (!busy && keepAliveTimer !== null) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

const queue = new TaskQueue<chrome.runtime.Port>(1, setKeepAlive);

function post(port: chrome.runtime.Port, message: WorkerToContent): void {
  try {
    port.postMessage(message);
  } catch {
    // порт уже закрыт — вкладку закрыли или перешли на другую страницу
  }
}

/** Блок, который нужно перевести моделью; key — ключ кэша (null, если кэш выключен или недоступен). */
interface WorkItem {
  item: BatchItem;
  key: string | null;
}

interface BatchContext {
  backend: Backend;
  profile: ModelProfile;
  cacheEnabled: boolean;
  glossary: GlossaryEntry[];
}

/**
 * Приём пачки: найденное в кэше отдаётся сразу, в очередь к модели уходят только остальные блоки.
 * Делается до очереди, чтобы закэшированные блоки не ждали чужих запросов к модели.
 */
async function acceptBatch(port: chrome.runtime.Port, batch: TranslateBatchMessage): Promise<void> {
  if (isStopped(port)) return; // страница сама вернёт блоки в очередь, когда узнает о стопе
  let context: BatchContext;
  try {
    const [settings, glossary] = await Promise.all([getSettings(), getGlossary()]);
    const backend = await resolveBackend(settings);
    queue.setConcurrency(clampConcurrency(settings.concurrency));
    context = {
      backend,
      profile: resolveProfile(backend.model, settings.profile),
      cacheEnabled: settings.cacheEnabled,
      glossary,
    };
  } catch (err) {
    post(port, { type: 'batch-error', batchId: batch.batchId, error: errorText(err) });
    return;
  }

  let work: WorkItem[] = batch.items.map((item) => ({ item, key: null }));
  if (context.cacheEnabled) {
    try {
      // Термины глоссария входят в ключ: после правки глоссария блок переводится заново.
      const keys = await Promise.all(
        batch.items.map((i) =>
          cacheKey(
            context.profile.id,
            context.backend.model,
            batch.targetLang,
            i.text,
            termsSignature(findTerms([i.text], context.glossary)),
          ),
        ),
      );
      const hits = await cache.getMany(keys);
      work = [];
      batch.items.forEach((item, i) => {
        const key = keys[i]!;
        const hit = hits.get(key);
        if (hit !== undefined) post(port, { type: 'batch-part', batchId: batch.batchId, id: item.id, text: hit, plain: false });
        else work.push({ item, key });
      });
    } catch (err) {
      console.warn(LOG, 'Кэш недоступен, перевожу без него:', err);
    }
  }

  if (work.length === 0) {
    post(port, { type: 'batch-done', batchId: batch.batchId });
    return;
  }
  if (!ports.has(port) || isStopped(port)) return; // вкладку закрыли или нажали «Стоп», пока искали в кэше
  queue.push(port, batch.batchId, batch.priority, (signal) => runBatch(port, batch, work, context, signal));
}

async function runBatch(
  port: chrome.runtime.Port,
  batch: TranslateBatchMessage,
  work: WorkItem[],
  { backend, profile, cacheEnabled, glossary }: BatchContext,
  signal: AbortSignal,
): Promise<void> {
  try {
    const result = await translateBatch(
      work.map((w) => w.item),
      {
        baseUrl: backend.serverUrl,
        model: backend.model,
        profile,
        sourceLang: batch.sourceLang,
        targetLang: batch.targetLang,
        glossary,
        signal,
      },
      (id, text, plain) => post(port, { type: 'batch-part', batchId: batch.batchId, id, text, plain }),
    );
    post(port, { type: 'batch-done', batchId: batch.batchId });

    if (cacheEnabled) {
      // В кэш — только окончательные переводы с целыми метками.
      const entries = work.flatMap(({ item, key }) => {
        const r = result.get(item.id);
        return key && r && !r.plain ? [{ key, text: r.text }] : [];
      });
      cache.putMany(entries).catch((err: unknown) => console.warn(LOG, 'Не удалось записать в кэш:', err));
    }
  } catch (err) {
    if (signal.aborted) return;
    if (!(err instanceof LlmError)) console.error(LOG, err);
    post(port, { type: 'batch-error', batchId: batch.batchId, error: errorText(err) });
  }
}

/** Открытые порты вкладок. */
const ports = new Set<chrome.runtime.Port>();

/**
 * Сообщения порта обрабатываются строго по порядку: иначе пачка с долгим поиском в кэше
 * могла бы встать в очередь после cancel, пришедшего позже неё.
 */
let intake: Promise<void> = Promise.resolve();

async function handlePortMessage(port: chrome.runtime.Port, message: ContentToWorker): Promise<void> {
  switch (message.type) {
    case 'translate-batch':
      await acceptBatch(port, message);
      break;
    case 'reprioritize':
      queue.setPriority(port, message.batchId, message.priority);
      break;
    case 'cancel':
      queue.cancelOwner(port);
      break;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  ports.add(port);
  port.onMessage.addListener((message: ContentToWorker) => {
    intake = intake.then(() => handlePortMessage(port, message)).catch((err: unknown) => console.error(LOG, err));
  });
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    queue.cancelOwner(port);
  });
});

// ---------- Контекстное меню и горячая клавиша ----------

const MENU_PAGE = 'lmt-translate-page';
const MENU_SELECTION = 'lmt-translate-selection';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_PAGE, title: 'Перевести страницу', contexts: ['page'] });
    chrome.contextMenus.create({ id: MENU_SELECTION, title: 'Перевести выделенное', contexts: ['selection'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab?.id;
  if (tabId === undefined || tabId < 0) return;
  const done = (reply: ProgressMessage): void => {
    if (reply.error) console.warn(LOG, reply.error);
  };
  if (info.menuItemId === MENU_PAGE) void startTranslation(tabId).then(done);
  else if (info.menuItemId === MENU_SELECTION) void translateSelection(tabId, info.selectionText).then(done);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'translate-page' || tab?.id === undefined || tab.id < 0) return;
  void toggleTranslation(tab.id).then((reply) => {
    if (reply.error) console.warn(LOG, reply.error);
  });
});

// ---------- Автоперевод ----------

/**
 * Автоперевод загруженной страницы. Нужен доступ к сайту: <all_urls> запрашивается в настройках
 * при включении автоперевода (localhost доступен всегда).
 */
async function maybeAutoTranslate(tabId: number, url: string): Promise<void> {
  const settings = await getSettings();
  if (!autoTranslateEnabled(settings) || !/^https?:/i.test(url)) return;
  const origin = new URL(url).origin;
  if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) {
    console.info(LOG, `Автоперевод ${origin}: нет доступа к сайту, разрешите его в настройках расширения.`);
    return;
  }
  const pageLang = async () => normalizeLangCode(await chrome.tabs.detectLanguage(tabId));
  if (!(await shouldAutoTranslate(url, settings, pageLang))) return;
  if (await isInjected(tabId)) return; // страница уже переводится (например, переход внутри SPA)
  const reply = await startTranslation(tabId);
  if (reply.error) console.warn(LOG, `Автоперевод не запустился: ${reply.error}`);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url) return;
  maybeAutoTranslate(tabId, tab.url).catch((err: unknown) => console.warn(LOG, 'Автоперевод:', err));
});
