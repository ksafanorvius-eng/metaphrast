import {
  BACKGROUND_MAX_TOKENS,
  LlmError,
  TaskQueue,
  TranslationCache,
  acceptsRequests,
  cacheKey,
  cleanGlossary,
  effectiveBatchTokens,
  extractTerms,
  listModels,
  lookupCached,
  normalizeLangCode,
  resolveProfile,
  termsSignature,
  termsSourceText,
  translateAndStore,
  withServerContext,
  type GlossaryEntry,
  type ModelInfo,
  type ModelProfile,
  type ServerContext,
  type StyleId,
  type WorkItem,
} from '@metaphrast/core';
import { BUILD_ID } from '../shared/build';
import { attachPanelPort, preparePending, type AssistantDeps } from './assistant';
import { dictionaryInfo } from './dictionaries';
import { ensureOriginRule, extensionOrigin, knownServerKind, serverInfo } from './server-access';
import { llmErrorText, serverLabel } from '../shared/error-text';
import { initI18n, t } from '../shared/i18n';
import { learnCancel, learnDisconnect, learnLookup, rubyRequest, type LearnDeps } from './learn';
import { getGlossaryDraft, glossaryForSite, saveGlossaryDraft } from '../shared/glossary-storage';
import {
  CONTENT_SCRIPT_ID,
  EMBED_CONTENT_ID,
  EMBED_HOOK_ID,
  EMBED_ORIGINS,
  YOUTUBE_HOOK_ID,
  YOUTUBE_MATCHES,
  plannedScripts,
} from '../shared/registrations';
import {
  PORT_NAME,
  isFromExtensionPage,
  panelHistoryKey,
  type CacheInfoMessage,
  type ContentCommand,
  type HoverStateMessage,
  type ContentToWorker,
  type PageText,
  type ProgressMessage,
  type RequestMessage,
  type ResponseMap,
  type TermsStatusMessage,
  type TranslateBatchMessage,
  type WorkerToContent,
} from '../shared/messages';
import {
  autoTranslateEnabled,
  clampConcurrency,
  getSettings,
  normalizeServerUrl,
  presetLang,
  shouldAutoTranslate,
  siteOf,
  styleFor,
  type Settings,
} from '../shared/settings';
import type { ConnectionStatus, SubtitleStatus, TranslationProgress } from '../shared/types';

const LOG = '[Metaphrast]';

/** Язык интерфейса из настроек: тексты ошибок и меню (service worker не поддерживает await на верхнем уровне). */
let i18nReady = initI18n();

/** Сервер последнего обращения — для подсказок в тексте ошибок (у Ollama и llama.cpp они свои). */
let lastServerUrl = '';

function errorText(err: unknown): string {
  if (!(err instanceof LlmError)) return t('common_unknown_error', String(err));
  const kind = lastServerUrl ? knownServerKind(lastServerUrl) : 'lmstudio';
  return llmErrorText(err, kind, lastServerUrl, extensionOrigin());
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

/** Настоящий контекст модели у сервера; null — сервер не сообщил. */
async function serverContext(serverUrl: string, model: string): Promise<ServerContext | null> {
  try {
    return (await serverInfo(serverUrl, model, await getModels(serverUrl))).context;
  } catch {
    return null;
  }
}

interface Backend {
  serverUrl: string;
  model: string;
}

/** Адрес и модель для перевода по текущим настройкам; бросает LlmError. */
async function resolveBackend(settings: Settings, fresh = false): Promise<Backend> {
  const serverUrl = normalizeServerUrl(settings.serverUrl);
  if (serverUrl === null) throw new LlmError('bad-response', t('o_bad_url'), undefined, 'bad-url');
  lastServerUrl = serverUrl;
  await ensureOriginRule(serverUrl);
  const model = pickModel(await getModels(serverUrl, fresh), settings.model);
  if (model === null) throw new LlmError('no-models', t('e_no_models', serverLabel(knownServerKind(serverUrl))));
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
      error: t('o_bad_url'),
    };
  }
  lastServerUrl = serverUrl;
  await ensureOriginRule(serverUrl);
  try {
    const models = await getModels(serverUrl, true);
    const model = pickModel(models, savedModel);
    const { kind } = await serverInfo(serverUrl, model ?? '', models, true);
    // Список моделей — GET, его Ollama отдаёт и расширению; перевод — POST, его Ollama может не пустить.
    if (!(await acceptsRequests(serverUrl))) {
      const error =
        kind === 'ollama' ? t('e_ollama_origins', extensionOrigin()) : t('e_rejected', serverLabel(kind));
      return { serverUrl, connected: false, models: [], model: null, error, server: kind };
    }
    return { serverUrl, connected: true, models, model, error: null, server: kind };
  } catch (err) {
    if (!(err instanceof LlmError)) console.error(LOG, err);
    return { serverUrl, connected: false, models: [], model: null, error: errorText(err) };
  }
}

// ---------- Content script ----------

/**
 * Команда content script вкладки. По умолчанию — основной странице (фрейм 0): во встроенных плеерах
 * YouTube тоже бывает content script (ROADMAP шаг 8), и без frameId ответить мог бы он.
 */
async function sendToTab(tabId: number, command: ContentCommand, frameId = 0): Promise<TranslationProgress> {
  return (await chrome.tabs.sendMessage(tabId, command, { frameId })) as TranslationProgress;
}

/**
 * На странице уже что-то переведено (например, переход внутри SPA)? Сам content script для этого
 * не признак: при переводе наведением он загружается на всех страницах заранее.
 */
async function hasTranslation(tabId: number): Promise<boolean> {
  try {
    return (await sendToTab(tabId, { type: 'lmt-get-progress' })).total > 0;
  } catch {
    return false;
  }
}

function progressReply(progress: TranslationProgress | null, error: string | null = null): ProgressMessage {
  return { type: 'progress', ok: error === null, error, progress };
}

/** Внедряет content script, если его ещё нет. Возвращает текст ошибки или null. */
async function ensureInjected(tabId: number, frameId = 0): Promise<string | null> {
  try {
    await sendToTab(tabId, { type: 'lmt-get-progress' }, frameId);
    return null;
  } catch {
    // скрипта нет — внедряем
  }
  try {
    const target = { tabId, frameIds: [frameId] };
    await chrome.scripting.insertCSS({ target, files: ['content.css'] });
    await chrome.scripting.executeScript({ target, files: ['content.js'] });
    return null;
  } catch (err) {
    console.warn(LOG, 'Не удалось внедрить content script:', err);
    return t('w_cannot_translate');
  }
}

/** Настройки и лимит пачки для выбранной модели; бросает LlmError, если сервер недоступен. */
async function translationSetup(): Promise<{ settings: Settings; maxBatchTokens: number }> {
  const settings = await getSettings();
  const { serverUrl, model } = await resolveBackend(settings, true);
  const concurrency = clampConcurrency(settings.concurrency);
  // Контекст — меньший из профиля и настоящего у сервера (у Ollama по умолчанию 4096).
  const profile = withServerContext(resolveProfile(model, settings.profile), await serverContext(serverUrl, model), concurrency);
  // Контекст входит в запрос, но не переводится: под него оставляется место в доле контекста модели.
  const reserve = settings.useContext ? BACKGROUND_MAX_TOKENS : 0;
  return { settings, maxBatchTokens: effectiveBatchTokens(profile, settings.maxBatchTokens, concurrency, reserve) };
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
      useContext: setup.settings.useContext,
    });
    return progressReply(progress);
  } catch (err) {
    console.error(LOG, err);
    return progressReply(null, t('w_page_no_reply', String(err)));
  }
}

/** Горячая клавиша translate-input: перевести текст в поле ввода, где стоит курсор. */
async function translateInput(tabId: number): Promise<ProgressMessage> {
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
      type: 'lmt-translate-input',
      targetLang: setup.settings.inputTargetLang,
      maxBatchTokens: setup.maxBatchTokens,
    });
    return progressReply(progress);
  } catch (err) {
    console.error(LOG, err);
    return progressReply(null, t('w_page_no_reply', String(err)));
  }
}

// ---------- Скрипты на страницах заранее: наведение (шаг 4) и субтитры YouTube (шаг 5) ----------

/** Регистрации идут по очереди: иначе две подряд попытались бы зарегистрировать один id. */
let registrationSync: Promise<HoverStateMessage> = Promise.resolve({
  type: 'hover-state',
  registered: false,
  allSites: false,
  youtubeRegistered: false,
  youtubeAccess: false,
});

/**
 * Приводит зарегистрированные скрипты к плану (shared/registrations.ts) по настройкам
 * «Перевод при наведении» и «Субтитры YouTube на всех видео» и по выданному доступу.
 */
function syncRegistrations(): Promise<HoverStateMessage> {
  registrationSync = registrationSync.catch(() => undefined).then(async () => {
    const settings = await getSettings();
    const [allSites, youtube, embeds] = await Promise.all([
      chrome.permissions.contains({ origins: ['<all_urls>'] }),
      chrome.permissions.contains({ origins: YOUTUBE_MATCHES }),
      chrome.permissions.contains({ origins: EMBED_ORIGINS }),
    ]);
    const planned = plannedScripts(settings, { allSites, youtube, embeds });
    const ours = [CONTENT_SCRIPT_ID, YOUTUBE_HOOK_ID, EMBED_CONTENT_ID, EMBED_HOOK_ID];
    const existing = new Set((await chrome.scripting.getRegisteredContentScripts({ ids: ours })).map((s) => s.id));
    const stale = ours.filter((id) => existing.has(id) && !planned.some((p) => p.id === id));
    if (stale.length > 0) await chrome.scripting.unregisterContentScripts({ ids: stale });
    const update = planned.filter((p) => existing.has(p.id));
    const register = planned.filter((p) => !existing.has(p.id));
    if (update.length > 0) await chrome.scripting.updateContentScripts(update);
    if (register.length > 0) await chrome.scripting.registerContentScripts(register);
    return {
      type: 'hover-state',
      registered: settings.hoverEnabled && planned.some((p) => p.id === CONTENT_SCRIPT_ID),
      allSites,
      youtubeRegistered: planned.some((p) => p.id === YOUTUBE_HOOK_ID),
      youtubeAccess: youtube || allSites,
    } as const;
  });
  return registrationSync;
}

const logRegistrationError = (err: unknown): void => console.warn(LOG, 'Регистрация скриптов:', err);
chrome.runtime.onStartup.addListener(() => void syncRegistrations().catch(logRegistrationError));
chrome.permissions.onAdded.addListener(() => void syncRegistrations().catch(logRegistrationError));
chrome.permissions.onRemoved.addListener(() => void syncRegistrations().catch(logRegistrationError));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && ('hoverEnabled' in changes || 'youtubeAuto' in changes)) {
    void syncRegistrations().catch(logRegistrationError);
  }
  if (area === 'sync' && 'uiLanguage' in changes) {
    i18nReady = initI18n();
    void createMenus();
  }
});

// ---------- Субтитры YouTube (ROADMAP шаг 5) ----------

/**
 * Фреймы вкладки со встроенным плеером YouTube (ROADMAP шаг 8: видео курсов — iframe youtube-nocookie.com).
 * Видны только фреймы, к которым у расширения есть доступ; остальные executeScript пропускает.
 */
async function playerFrames(tabId: number): Promise<number[]> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => window !== window.top && document.getElementById('movie_player') !== null,
    });
    return results.filter((r) => r.result === true).map((r) => r.frameId);
  } catch {
    return [];
  }
}

/** Состояние субтитров встроенного плеера: скрипт ещё не внедрён — плеер есть, перевод не начат. */
async function frameSubtitles(tabId: number, frameId: number): Promise<SubtitleStatus> {
  try {
    const status = (await sendToTab(tabId, { type: 'lmt-get-progress' }, frameId)).subtitles;
    if (status) return status;
  } catch {
    // скрипта во фрейме нет
  }
  return { available: true, state: 'idle', videoId: null, total: 0, done: 0, error: null };
}

/**
 * Ход перевода вкладки для popup. Если плеера на самой странице нет, а встроенные есть — состояние
 * субтитров берётся из первого встроенного плеера. Встроенный плеер без доступа к нему тоже даёт кнопку:
 * доступ popup запросит по нажатию.
 */
async function tabProgress(tabId: number): Promise<ProgressMessage> {
  const reply = await forwardToTab(tabId, { type: 'lmt-get-progress' });
  if (!reply.progress) return embedsBeforeInjection(tabId, reply);
  const p = reply.progress;
  if (!p || p.subtitles?.available || !p.videoFrames) return reply;
  const [frameId] = await playerFrames(tabId);
  const subtitles: SubtitleStatus =
    frameId === undefined
      ? { available: true, state: 'idle', videoId: null, total: 0, done: 0, error: null }
      : await frameSubtitles(tabId, frameId);
  return { ...reply, progress: { ...p, subtitles } };
}

/**
 * Страницу ещё не переводили — content script на ней нет, но встроенное видео уже может быть: popup
 * должен показать кнопку субтитров. Встроенные плееры считаются по адресам фреймов (доступ к странице
 * даёт activeTab, когда открыт popup). Счёт — как countYoutubeEmbeds в youtube/player.ts.
 */
async function embedsBeforeInjection(tabId: number, reply: ProgressMessage): Promise<ProgressMessage> {
  let videoFrames = 0;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () =>
        Array.from(document.querySelectorAll('iframe'), (f) => {
          try {
            const { hostname, pathname } = new URL(f.src, location.href);
            return /youtube/i.test(hostname + pathname) && pathname.includes('/embed/');
          } catch {
            return false;
          }
        }).filter(Boolean).length,
    });
    videoFrames = typeof result?.result === 'number' ? result.result : 0;
  } catch {
    return reply; // служебная страница или нет доступа
  }
  if (videoFrames === 0) return reply;
  const progress: TranslationProgress = {
    total: 0,
    done: 0,
    pending: 0,
    failed: 0,
    showingOriginal: false,
    lastError: null,
    elapsedMs: null,
    stopped: false,
    videoFrames,
    subtitles: { available: true, state: 'idle', videoId: null, total: 0, done: 0, error: null },
  };
  return { ...reply, progress };
}


/**
 * Включить или убрать перевод субтитров во вкладке (кнопка в popup). Плеер на самой странице (youtube.com)
 * или встроенный во фреймы (курсы, статьи): тогда команда уходит в каждый встроенный плеер.
 */
async function subtitles(tabId: number, action: 'start' | 'stop'): Promise<ProgressMessage> {
  if (action === 'stop') {
    const command: ContentCommand = { type: 'lmt-subtitles', action, targetLang: '', maxBatchTokens: 0, useContext: false, showOriginal: true };
    for (const frameId of await playerFrames(tabId)) await sendToTab(tabId, command, frameId).catch(() => undefined);
    const reply = await forwardToTab(tabId, command);
    return reply.progress?.subtitles?.available ? reply : tabProgress(tabId);
  }
  let setup: Awaited<ReturnType<typeof translationSetup>>;
  try {
    setup = await translationSetup();
  } catch (err) {
    return progressReply(null, errorText(err));
  }
  const injectError = await ensureInjected(tabId);
  if (injectError) return progressReply(null, injectError);
  stoppedTabs.delete(tabId);
  const command: ContentCommand = {
    type: 'lmt-subtitles',
    action,
    targetLang: setup.settings.targetLang,
    maxBatchTokens: setup.maxBatchTokens,
    useContext: setup.settings.useContext,
    showOriginal: setup.settings.youtubeShowOriginal,
    scale: setup.settings.subtitleScale,
  };
  try {
    const page = await sendToTab(tabId, { type: 'lmt-get-progress' });
    if (page.subtitles?.available || !page.videoFrames) return progressReply(await sendToTab(tabId, command));
    const frames = await playerFrames(tabId);
    if (frames.length === 0) return progressReply(page, t('w_no_embed_access'));
    let subtitlesStatus: SubtitleStatus | undefined;
    for (const frameId of frames) {
      const frameError = await ensureInjected(tabId, frameId);
      if (frameError) continue;
      subtitlesStatus ??= (await sendToTab(tabId, command, frameId)).subtitles;
    }
    if (!subtitlesStatus) return progressReply(page, t('w_no_embed_access'));
    return progressReply({ ...page, subtitles: subtitlesStatus });
  } catch (err) {
    console.error(LOG, err);
    return progressReply(null, t('w_page_no_reply', String(err)));
  }
}

/** Перехват субтитров — в контекст страницы (MAIN world): только там виден fetch плеера. */
async function injectHook(port: chrome.runtime.Port, requestId: number): Promise<void> {
  const tabId = port.sender?.tab?.id;
  let error: string | null = null;
  if (tabId === undefined) error = t('w_unknown_tab');
  else {
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [port.sender?.frameId ?? 0] }, files: ['youtube-hook.js'], world: 'MAIN' });
    } catch (err) {
      error = String(err);
    }
  }
  post(port, { type: 'hook-injected', requestId, error });
}

/**
 * Ключ перевода дорожки целиком: подпись дорожки (видео, язык, текст) + модель, профиль, язык перевода,
 * глоссарий сайта и стиль — как у перевода абзацев. null — кэш выключен или сервер недоступен.
 */
async function subsCacheKey(port: chrome.runtime.Port, signature: string, targetLang: string): Promise<string | null> {
  const url = pageUrl(port);
  const settings = await getSettings();
  if (!settings.cacheEnabled) return null;
  const glossary = await glossaryForSite(siteOf(url), presetLang(settings, targetLang));
  const backend = await resolveBackend(settings);
  const profile = resolveProfile(backend.model, settings.profile);
  return cacheKey(`subs|${profile.id}`, backend.model, targetLang, signature, termsSignature(glossary), styleFor(url, settings));
}

async function subsCacheGet(port: chrome.runtime.Port, requestId: number, signature: string, targetLang: string): Promise<void> {
  let translations: string[] | null = null;
  try {
    const key = await subsCacheKey(port, signature, targetLang);
    const raw = key ? (await cache.getMany([key])).get(key) : undefined;
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(parsed) && parsed.every((t) => typeof t === 'string')) translations = parsed as string[];
  } catch (err) {
    console.warn(LOG, 'Кэш субтитров недоступен:', err);
  }
  post(port, { type: 'subs-cache', requestId, translations });
}

async function subsCachePut(port: chrome.runtime.Port, signature: string, targetLang: string, translations: string[]): Promise<void> {
  try {
    const key = await subsCacheKey(port, signature, targetLang);
    if (key) await cache.putMany([{ key, text: JSON.stringify(translations) }]);
  } catch (err) {
    console.warn(LOG, 'Не удалось сохранить перевод субтитров:', err);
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
      cardScale: setup.settings.cardScale,
      ...(selectionText ? { selectionText } : {}),
    });
    return progressReply(progress);
  } catch (err) {
    console.error(LOG, err);
    return progressReply(null, t('w_page_no_reply', String(err)));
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
  cancelTerms(tabId);
  return forwardToTab(tabId, { type: 'lmt-stop' });
}

// ---------- Поиск имён и терминов (ROADMAP шаг 3) ----------

interface TermsJob {
  state: TermsStatusMessage['state'];
  site: string | null;
  done: number;
  total: number;
  found: number;
  error: string | null;
}

/** Поиск имён по вкладкам (в памяти: после перезапуска service worker ход поиска не нужен). */
const termsJobs = new Map<number, TermsJob>();

/** Владелец задачи поиска в общей очереди: запросы к модели делят её с переводом. */
const termsOwner = (tabId: number): string => `terms:${tabId}`;

function termsStatus(tabId: number): TermsStatusMessage {
  const job = termsJobs.get(tabId) ?? { state: 'idle', site: null, done: 0, total: 0, found: 0, error: null };
  return { type: 'terms-status', ...job };
}

function cancelTerms(tabId: number): TermsStatusMessage {
  queue.cancelOwner(termsOwner(tabId));
  const job = termsJobs.get(tabId);
  if (job?.state === 'running') termsJobs.set(tabId, { ...job, state: 'idle' });
  return termsStatus(tabId);
}

function termsError(tabId: number, error: string): TermsStatusMessage {
  termsJobs.set(tabId, { state: 'error', site: null, done: 0, total: 0, found: 0, error });
  return termsStatus(tabId);
}

/**
 * Модель выписывает имена и термины со страницы. Найденное (кроме уже известного по глоссариям)
 * добавляется в черновик глоссария сайта, и открывается страница настроек, где его можно поправить.
 */
async function findTerms(tabId: number): Promise<TermsStatusMessage> {
  if (termsJobs.get(tabId)?.state === 'running') return termsStatus(tabId);
  let settings: Settings;
  let backend: Backend;
  try {
    settings = await getSettings();
    backend = await resolveBackend(settings, true);
  } catch (err) {
    return termsError(tabId, errorText(err));
  }
  const injectError = await ensureInjected(tabId);
  if (injectError) return termsError(tabId, injectError);
  let page: PageText;
  try {
    page = (await chrome.tabs.sendMessage(tabId, { type: 'lmt-collect-text', targetLang: settings.targetLang } satisfies ContentCommand)) as PageText;
  } catch (err) {
    return termsError(tabId, t('w_page_no_reply', String(err)));
  }
  const site = siteOf(page.url);
  if (!site) return termsError(tabId, t('w_terms_http_only'));
  const text = termsSourceText(page.paragraphs);
  if (!text) return termsError(tabId, t('w_no_text'));

  const job: TermsJob = { state: 'running', site, done: 0, total: 0, found: 0, error: null };
  termsJobs.set(tabId, job);
  queue.push(termsOwner(tabId), 'terms', 'low', async (signal) => {
    try {
      const known = await glossaryForSite(site, presetLang(settings, settings.targetLang));
      const found = await extractTerms(
        text,
        {
          baseUrl: backend.serverUrl,
          model: backend.model,
          profile: resolveProfile(backend.model, settings.profile),
          sourceLang: page.sourceLang,
          targetLang: settings.targetLang,
          glossary: known,
          signal,
        },
        (done, total) => Object.assign(job, { done, total }),
      );
      // К прежнему черновику (если его ещё не разобрали) добавляются новые находки.
      await saveGlossaryDraft(site, cleanGlossary([...(await getGlossaryDraft(site)), ...found]));
      Object.assign(job, { state: 'done', found: found.length });
      await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#glossary=${encodeURIComponent(site)}`) });
    } catch (err) {
      if (signal.aborted) return;
      if (!(err instanceof LlmError)) console.error(LOG, err);
      Object.assign(job, { state: 'error', error: errorText(err) });
    }
  });
  return termsStatus(tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  cancelTerms(tabId);
  termsJobs.delete(tabId);
  void chrome.storage.session.remove(panelHistoryKey(tabId));
});

// ---------- Кэш ----------

const cache = new TranslationCache();

async function cacheInfo(): Promise<CacheInfoMessage> {
  try {
    const { bytes, entries } = await cache.stats();
    return { type: 'cache-info', bytes, entries, error: null };
  } catch (err) {
    console.error(LOG, err);
    return { type: 'cache-info', bytes: 0, entries: 0, error: t('w_cache_unavailable', String(err)) };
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
      return tabProgress(message.tabId);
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
    case 'find-terms':
      return findTerms(message.tabId);
    case 'terms-status':
      return termsStatus(message.tabId);
    case 'cancel-terms':
      return cancelTerms(message.tabId);
    case 'translate-input':
      return translateInput(message.tabId);
    case 'sync-hover':
      return syncRegistrations();
    case 'subtitles':
      return subtitles(message.tabId, message.action);
    case 'learn-mode':
      return learnMode(message.tabId, message.on);
    case 'ruby-mode':
      return rubyMode(message.tabId, message.on);
    case 'dict-info':
      return { type: 'dict-info', dictionaries: await Promise.all([dictionaryInfo('ja', message.load), dictionaryInfo('zh', message.load)]) };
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

/** Владелец задачи — порт вкладки (перевод) или строка termsOwner(tabId) (поиск имён). */
const queue = new TaskQueue<chrome.runtime.Port | string>(1, setKeepAlive);

function post(port: chrome.runtime.Port, message: WorkerToContent): void {
  try {
    port.postMessage(message);
  } catch {
    // порт уже закрыт — вкладку закрыли или перешли на другую страницу
  }
}

interface BatchContext {
  backend: Backend;
  profile: ModelProfile;
  cacheEnabled: boolean;
  glossary: GlossaryEntry[];
  style: StyleId;
}

/** Адрес страницы, открывшей порт (content script работает только в главном фрейме). */
function pageUrl(port: chrome.runtime.Port): string | undefined {
  return port.sender?.url ?? port.sender?.tab?.url;
}

/**
 * Приём пачки: найденное в кэше отдаётся сразу, в очередь к модели уходят только остальные блоки.
 * Делается до очереди, чтобы закэшированные блоки не ждали чужих запросов к модели.
 */
async function acceptBatch(port: chrome.runtime.Port, batch: TranslateBatchMessage): Promise<void> {
  if (isStopped(port)) return; // страница сама вернёт блоки в очередь, когда узнает о стопе
  let context: BatchContext;
  try {
    const url = pageUrl(port);
    const settings = await getSettings();
    const glossary = await glossaryForSite(siteOf(url), presetLang(settings, batch.targetLang));
    const backend = await resolveBackend(settings);
    queue.setConcurrency(clampConcurrency(settings.concurrency));
    context = {
      backend,
      profile: resolveProfile(backend.model, settings.profile),
      cacheEnabled: settings.cacheEnabled,
      glossary,
      style: styleFor(url, settings),
    };
  } catch (err) {
    post(port, { type: 'batch-error', batchId: batch.batchId, error: errorText(err) });
    return;
  }

  const { hits, work } = await lookupCached(batch.items, {
    profile: context.profile,
    model: context.backend.model,
    targetLang: batch.targetLang,
    glossary: context.glossary,
    style: context.style,
    cache: context.cacheEnabled ? cache : null,
    onCacheError: (err) => console.warn(LOG, 'Кэш недоступен, перевожу без него:', err),
  });
  for (const item of batch.items) {
    const hit = hits.get(item.id);
    if (hit !== undefined) post(port, { type: 'batch-part', batchId: batch.batchId, id: item.id, text: hit, plain: false });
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
  { backend, profile, cacheEnabled, glossary, style }: BatchContext,
  signal: AbortSignal,
): Promise<void> {
  try {
    await translateAndStore(
      work,
      {
        baseUrl: backend.serverUrl,
        model: backend.model,
        profile,
        sourceLang: batch.sourceLang,
        targetLang: batch.targetLang,
        glossary,
        style,
        ...(batch.background !== undefined ? { background: batch.background } : {}),
        signal,
      },
      (id, text, plain) => post(port, { type: 'batch-part', batchId: batch.batchId, id, text, plain }),
      {
        cache: cacheEnabled ? cache : null,
        onCacheError: (err) => console.warn(LOG, 'Не удалось записать в кэш:', err),
      },
    );
    post(port, { type: 'batch-done', batchId: batch.batchId });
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
    case 'setup':
      await replySetup(port);
      break;
    case 'subs-cache-get':
      await subsCacheGet(port, message.requestId, message.signature, message.targetLang);
      break;
    case 'subs-cache-put':
      void subsCachePut(port, message.signature, message.targetLang, message.translations);
      break;
    case 'inject-hook':
      await injectHook(port, message.requestId);
      break;
    // Разбор слова не ждёт: словарь грузится, модель отвечает — пачки перевода идут своим чередом.
    case 'learn-lookup':
      void learnLookup(port, message, learnDeps).catch((err: unknown) => console.error(LOG, err));
      break;
    case 'learn-cancel':
      learnCancel(port, message.requestId, learnDeps);
      break;
    case 'learn-more':
      void learnMore(port, message.requestId, message.word);
      break;
    case 'ruby-request':
      void rubyRequest(port, message);
      break;
  }
}

/**
 * Перевод без команды service worker (наведение): странице нужны целевой язык и размер пачки.
 * Запрос — новое действие пользователя, поэтому прежний «Стоп» во вкладке больше не действует.
 */
async function replySetup(port: chrome.runtime.Port): Promise<void> {
  const tabId = port.sender?.tab?.id;
  if (tabId !== undefined) stoppedTabs.delete(tabId);
  try {
    const { settings, maxBatchTokens } = await translationSetup();
    post(port, { type: 'setup', targetLang: settings.targetLang, maxBatchTokens, useContext: settings.useContext, error: null });
  } catch (err) {
    post(port, { type: 'setup', targetLang: '', maxBatchTokens: 0, useContext: false, error: errorText(err) });
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  ports.add(port);
  port.onMessage.addListener((message: ContentToWorker) => {
    intake = intake.then(() => handlePortMessage(port, message)).catch((err: unknown) => console.error(LOG, err));
  });
  port.onDisconnect.addListener(() => {
    // Страница ушла в кэш истории (bfcache) или закрылась: причина в lastError, прочитать — иначе
    // Chrome пишет «Unchecked runtime.lastError» на странице ошибок расширения.
    void chrome.runtime.lastError;
    ports.delete(port);
    queue.cancelOwner(port);
    learnDisconnect(port, learnDeps);
  });
});

// ---------- Режим изучения (ROADMAP шаг 7) ----------

const learnDeps: LearnDeps = {
  queue,
  backend: (settings) => resolveBackend(settings),
  errorText,
  cache: (settings) => (settings.cacheEnabled ? cache : null),
};

/** Включить, выключить или переключить режим изучения во вкладке. */
async function learnMode(tabId: number, on?: boolean): Promise<ProgressMessage> {
  const injectError = await ensureInjected(tabId);
  if (injectError) return progressReply(null, injectError);
  try {
    const { cardScale } = await getSettings();
    return progressReply(await sendToTab(tabId, { type: 'lmt-learn', ...(on !== undefined ? { on } : {}), cardScale }));
  } catch (err) {
    return progressReply(null, errorText(err));
  }
}

/** Фуригана / пиньинь во вкладке: включить, выключить или переключить. */
async function rubyMode(tabId: number, on?: boolean): Promise<ProgressMessage> {
  const injectError = await ensureInjected(tabId);
  if (injectError) return progressReply(null, injectError);
  try {
    const { rubyScale } = await getSettings();
    return progressReply(await sendToTab(tabId, { type: 'lmt-ruby', ...(on !== undefined ? { on } : {}), scale: rubyScale }));
  } catch (err) {
    return progressReply(null, errorText(err));
  }
}

/**
 * «Подробнее» в карточке слова: объяснение в панели помощника. Слово уже выделено на странице, задача
 * ждёт панель в chrome.storage.session. Панель открывается только по действию пользователя в окне
 * расширения или Chrome; если отсюда не вышло — подсказка открыть её самому (задача дождётся).
 */
async function learnMore(port: chrome.runtime.Port, requestId: number, word: string): Promise<void> {
  const tab = port.sender?.tab;
  const reply = (error: string | null): void => {
    try {
      port.postMessage({ type: 'learn-more', requestId, error } satisfies WorkerToContent);
    } catch {
      // вкладку закрыли
    }
  };
  if (tab?.id === undefined) return reply(t('w_no_tab'));
  const opened = chrome.sidePanel.open({ tabId: tab.id }).then(
    () => true,
    () => false,
  );
  try {
    await preparePending(tab.id, 'explain', word, assistantDeps);
  } catch (err) {
    console.warn(LOG, 'Помощник:', err);
  }
  reply((await opened) ? null : t('w_open_panel'));
}

// ---------- Боковая панель-помощник (ROADMAP шаг 6) ----------

const assistantDeps: AssistantDeps = {
  queue,
  ensureInjected,
  backend: (settings) => resolveBackend(settings, true),
  serverContext,
  errorText,
};

chrome.runtime.onConnect.addListener((port) => attachPanelPort(port, assistantDeps));

/** Открыть панель: вызывать сразу в обработчике действия пользователя, до любого await. */
function openPanel(tab: chrome.tabs.Tab): void {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((err: unknown) => console.warn(LOG, 'Панель не открылась:', err));
}

// Новая загрузка страницы во вкладке — прежние вопросы и ответы к ней больше не относятся.
// (Адрес вкладки без разрешения tabs не виден, а начало загрузки — видно.)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') void chrome.storage.session.remove(panelHistoryKey(tabId));
});

// ---------- Контекстное меню и горячая клавиша ----------

const MENU_PAGE = 'lmt-translate-page';
const MENU_SELECTION = 'lmt-translate-selection';
const MENU_EXPLAIN = 'lmt-assistant-explain';
const MENU_WHO = 'lmt-assistant-who';

/** Пункты контекстного меню на языке интерфейса (при установке и при смене языка в настройках). */
async function createMenus(): Promise<void> {
  await i18nReady;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_PAGE, title: t('w_menu_page'), contexts: ['page'] });
    chrome.contextMenus.create({ id: MENU_SELECTION, title: t('w_menu_selection'), contexts: ['selection'] });
    chrome.contextMenus.create({ id: MENU_EXPLAIN, title: t('w_menu_explain'), contexts: ['selection'] });
    chrome.contextMenus.create({ id: MENU_WHO, title: t('w_menu_who'), contexts: ['selection'] });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void syncRegistrations().catch(logRegistrationError);
  void createMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab?.id;
  if (tabId === undefined || tabId < 0) return;
  const done = (reply: ProgressMessage): void => {
    if (reply.error) console.warn(LOG, reply.error);
  };
  if (info.menuItemId === MENU_PAGE) void startTranslation(tabId).then(done);
  else if (info.menuItemId === MENU_SELECTION) void translateSelection(tabId, info.selectionText).then(done);
  else if (info.menuItemId === MENU_EXPLAIN || info.menuItemId === MENU_WHO) {
    openPanel(tab!);
    void preparePending(tabId, info.menuItemId === MENU_EXPLAIN ? 'explain' : 'who', info.selectionText, assistantDeps).catch((err: unknown) =>
      console.warn(LOG, 'Помощник:', err),
    );
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined || tab.id < 0) return;
  if (command === 'open-assistant') {
    openPanel(tab);
    return;
  }
  if (command === 'toggle-learning') {
    void learnMode(tab.id).then((reply) => {
      if (reply.error) console.warn(LOG, reply.error);
    });
    return;
  }
  const run = command === 'translate-page' ? toggleTranslation : command === 'translate-input' ? translateInput : null;
  void run?.(tab.id).then((reply) => {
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
  if (await hasTranslation(tabId)) return; // страница уже переводится (например, переход внутри SPA)
  const reply = await startTranslation(tabId);
  if (reply.error) console.warn(LOG, `Автоперевод не запустился: ${reply.error}`);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url) return;
  maybeAutoTranslate(tabId, tab.url).catch((err: unknown) => console.warn(LOG, 'Автоперевод:', err));
});
