import { BUILD_ID } from '../shared/build';
import { LANGUAGES, STYLES, STYLE_IDS, isStyleId, normalizeLangCode } from '@lm-translate/core';
import { sendToBackground, type ProgressMessage, type TermsStatusMessage } from '../shared/messages';
import type { SubtitleStatus } from '../shared/types';
import {
  SUBTITLE_SCALE,
  clampScale,
  getSettings,
  isDisplayMode,
  saveSettings,
  siteOf,
  stepScale,
  styleFor,
  withSiteStyle,
} from '../shared/settings';
import type { ConnectionStatus } from '../shared/types';
import { progressText } from './progress-text';
import { YOUTUBE_ORIGINS } from '../shared/registrations';

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Нет элемента #${id}`);
  return el as T;
}

function option(value: string, label: string): HTMLOptionElement {
  const el = document.createElement('option');
  el.value = value;
  el.textContent = label;
  return el;
}

const dot = $('dot');
const statusText = $('status-text');
const modelBlock = $('model-block');
const modelSelect = $<HTMLSelectElement>('model');
const langSelect = $<HTMLSelectElement>('target-lang');
const inputLangSelect = $<HTMLSelectElement>('input-lang');
const translateButton = $<HTMLButtonElement>('translate');
const originalButton = $<HTMLButtonElement>('show-original');
const stopButton = $<HTMLButtonElement>('stop');
const progressBox = $('progress');
const errorBox = $('error');
const refreshButton = $<HTMLButtonElement>('refresh');
const modeSelect = $<HTMLSelectElement>('display-mode');
const neverRow = $('never-row');
const neverCheckbox = $<HTMLInputElement>('never-site');
const siteHost = $('site-host');
const styleBlock = $('style-block');
const styleSelect = $<HTMLSelectElement>('style');
const termsBlock = $('terms-block');
const termsButton = $<HTMLButtonElement>('find-terms');
const termsStatusText = $('terms-status');
const subsBlock = $('subs-block');
const subsButton = $<HTMLButtonElement>('subs');
const subsStatusText = $('subs-status');
const subsScaleValue = $('subs-scale-value');
const subsSmaller = $<HTMLButtonElement>('subs-smaller');
const subsLarger = $<HTMLButtonElement>('subs-larger');
/** Размер субтитров, %: content script применяет его сразу (следит за subtitleScale в chrome.storage). */
let subtitleScale = 100;

function showSubtitleScale(): void {
  subsScaleValue.textContent = `${subtitleScale} %`;
  subsSmaller.disabled = subtitleScale <= SUBTITLE_SCALE.min;
  subsLarger.disabled = subtitleScale >= SUBTITLE_SCALE.max;
}

function changeSubtitleScale(direction: 1 | -1): void {
  subtitleScale = stepScale(subtitleScale, direction, SUBTITLE_SCALE);
  showSubtitleScale();
  void saveSettings({ subtitleScale });
}
/** Страница видео YouTube — кнопка субтитров видна и до первого перевода (content script ещё не внедрён). */
let youtubeVideo = false;
let subsActive = false;

const STALE_WORKER =
  'Расширение пересобрано, но не перезагружено: service worker работает от старой сборки. ' +
  'Нажмите ⟳ на карточке LM Translate в chrome://extensions и обновите страницу.';

/** Ошибка соединения и ошибка перевода показываются в одном блоке; приоритет — у соединения. */
let connectionError: string | null = null;
let translationError: string | null = null;
let tabId: number | null = null;
const learnButton = $<HTMLButtonElement>('learn');
const rubyButton = $<HTMLButtonElement>('ruby');
/** Название чтений по языку страницы: фуригана — японский, пиньинь — китайский. */
let rubyName = 'Чтения';
let windowId: number | null = null;

function renderError(): void {
  const text = connectionError ?? translationError;
  errorBox.hidden = text === null;
  errorBox.textContent = text ?? '';
}

function renderStatus(status: ConnectionStatus): void {
  dot.className = `dot ${status.connected ? 'ok' : 'fail'}`;
  statusText.textContent = status.connected ? `Подключено: ${status.serverUrl}` : `Нет соединения: ${status.serverUrl}`;
  connectionError = status.error;
  renderError();

  modelBlock.hidden = !status.connected;
  modelSelect.replaceChildren(...status.models.map((m) => option(m.id, m.id)));
  if (status.model) modelSelect.value = status.model;
}

/** Встроенных плееров YouTube на странице (курсы, статьи) — для них по нажатию нужен доступ к YouTube. */
let videoFrames = 0;

function renderProgress(reply: ProgressMessage): void {
  if (!reply.ok) translationError = reply.error;
  const p = reply.progress;
  if (p) videoFrames = p.videoFrames ?? 0;
  if (p) {
    if (reply.ok) translationError = p.lastError;
    progressBox.hidden = p.total === 0;
    progressBox.textContent = progressText(p);
    originalButton.disabled = p.done === 0 || p.showingOriginal;
    stopButton.disabled = p.pending === 0;
    translateButton.textContent = p.showingOriginal ? 'Показать перевод' : 'Перевести страницу';
  }
  renderSubtitles(p?.subtitles ?? null);
  learnButton.classList.toggle('on', p?.learning === true);
  learnButton.textContent = p?.learning ? 'Изучение: вкл.' : 'Изучение';
  if (p?.ruby?.on) rubyButton.hidden = false;
  rubyButton.classList.toggle('on', p?.ruby?.on === true);
  rubyButton.textContent = p?.ruby?.on ? `${rubyName}: вкл.` : rubyName;
  if (p?.ruby?.error) translationError = p.ruby.error;
  renderError();
}

/** Фуригана / пиньинь во вкладке (ROADMAP шаг 7). */
async function toggleRuby(): Promise<void> {
  if (tabId === null) return;
  rubyButton.disabled = true;
  try {
    renderProgress(await sendToBackground({ type: 'ruby-mode', tabId }));
  } catch (err) {
    translationError = String(err);
    renderError();
  } finally {
    rubyButton.disabled = false;
  }
}

/** Кнопка чтений — на японских и китайских страницах (язык страницы по Chrome). */
async function showRubyButton(id: number): Promise<void> {
  try {
    const lang = normalizeLangCode(await chrome.tabs.detectLanguage(id));
    if (lang === 'ja') rubyName = 'Фуригана';
    else if (lang === 'zh' || lang === 'zh-TW') rubyName = 'Пиньинь';
    else return;
  } catch {
    // язык не определился (служебная страница) — кнопки нет
    return;
  }
  rubyButton.hidden = false;
  rubyButton.textContent = rubyButton.classList.contains('on') ? `${rubyName}: вкл.` : rubyName;
}

/** Режим изучения во вкладке: клик по слову — разбор (ROADMAP шаг 7). */
async function toggleLearning(): Promise<void> {
  if (tabId === null) return;
  learnButton.disabled = true;
  try {
    const reply = await sendToBackground({ type: 'learn-mode', tabId });
    renderProgress(reply);
    if (reply.ok && reply.progress?.learning) window.close();
  } catch (err) {
    translationError = String(err);
    renderError();
  } finally {
    learnButton.disabled = false;
  }
}

function renderSubtitles(status: SubtitleStatus | null): void {
  subsBlock.hidden = !(youtubeVideo || status?.available);
  subsActive = status !== null && status.state !== 'idle';
  subsButton.textContent = subsActive ? 'Убрать перевод субтитров' : 'Перевести субтитры';
  subsStatusText.textContent = !status
    ? ''
    : status.state === 'error'
      ? (status.error ?? 'Ошибка')
      : status.state === 'waiting'
        ? 'Жду субтитры от плеера… Если видео ещё не запущено — запустите его.'
        : status.total > 0 && status.state !== 'idle'
          ? `Субтитры: переведено ${status.done} из ${status.total}`
          : '';
}

async function toggleSubtitles(): Promise<void> {
  if (tabId === null) return;
  // Встроенный плеер — фрейм с youtube-nocookie.com или youtube.com: доступа к нему activeTab не даёт.
  // Запрос — сразу в обработчике нажатия (Chrome показывает его только в ответ на действие); уже выданный
  // доступ Chrome подтверждает без окна.
  const access =
    !subsActive && !youtubeVideo && videoFrames > 0
      ? chrome.permissions.request({ origins: YOUTUBE_ORIGINS }).catch(() => false)
      : Promise.resolve(true);
  subsButton.disabled = true;
  try {
    if (!(await access)) {
      translationError = 'Без доступа к YouTube перевести субтитры встроенного видео нельзя.';
      renderError();
      return;
    }
    renderProgress(await sendToBackground({ type: 'subtitles', tabId, action: subsActive ? 'stop' : 'start' }));
  } catch (err) {
    translationError = String(err);
    renderError();
  } finally {
    subsButton.disabled = false;
  }
}

async function refreshStatus(): Promise<void> {
  refreshButton.disabled = true;
  dot.className = 'dot';
  statusText.textContent = 'Проверка соединения…';
  try {
    const reply = await sendToBackground({ type: 'get-status' });
    renderStatus(reply.status);
    if (reply.buildId !== BUILD_ID) {
      connectionError = STALE_WORKER;
      renderError();
    }
  } catch (err) {
    dot.className = 'dot fail';
    statusText.textContent = 'Ошибка расширения';
    connectionError = String(err);
    renderError();
  } finally {
    refreshButton.disabled = false;
  }
}

async function pollProgress(): Promise<void> {
  if (tabId === null) return;
  try {
    renderProgress(await sendToBackground({ type: 'get-progress', tabId }));
  } catch {
    // service worker перезапускается — попробуем на следующем тике
  }
}

async function translate(): Promise<void> {
  if (tabId === null) return;
  translateButton.disabled = true;
  translationError = null;
  renderError();
  try {
    renderProgress(await sendToBackground({ type: 'start', tabId }));
  } catch (err) {
    translationError = String(err);
    renderError();
  } finally {
    translateButton.disabled = false;
  }
}

/** Команда вкладке; ошибку показываем, а не теряем. */
async function command(type: 'show-original' | 'stop'): Promise<void> {
  if (tabId === null) return;
  try {
    renderProgress(await sendToBackground({ type, tabId }));
  } catch (err) {
    translationError = `Команда не выполнена: ${String(err)}`;
    renderError();
  }
}

async function stop(): Promise<void> {
  stopButton.disabled = true;
  await command('stop');
}

// ---------- Поиск имён ----------

let termsState: TermsStatusMessage['state'] = 'idle';

function renderTerms(status: TermsStatusMessage): void {
  termsState = status.state;
  termsButton.textContent = status.state === 'running' ? 'Отменить поиск' : 'Найти имена и термины';
  switch (status.state) {
    case 'running':
      termsStatusText.textContent = status.total > 0 ? `Ищу имена… ${status.done} из ${status.total}` : 'Ищу имена…';
      break;
    case 'done':
      termsStatusText.replaceChildren(`Найдено: ${status.found}. `, openGlossaryLink(status.site));
      break;
    case 'error':
      termsStatusText.textContent = status.error ?? 'Ошибка';
      break;
    default:
      termsStatusText.textContent = '';
  }
}

function openGlossaryLink(site: string | null): HTMLAnchorElement {
  const link = document.createElement('a');
  link.textContent = 'Открыть глоссарий';
  link.addEventListener('click', () => {
    const hash = site ? `#glossary=${encodeURIComponent(site)}` : '';
    void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html${hash}`) });
  });
  return link;
}

async function pollTerms(): Promise<void> {
  if (tabId === null) return;
  try {
    renderTerms(await sendToBackground({ type: 'terms-status', tabId }));
  } catch {
    // service worker перезапускается
  }
}

async function toggleTerms(): Promise<void> {
  if (tabId === null) return;
  termsButton.disabled = true;
  try {
    renderTerms(await sendToBackground({ type: termsState === 'running' ? 'cancel-terms' : 'find-terms', tabId }));
  } catch (err) {
    termsStatusText.textContent = String(err);
  } finally {
    termsButton.disabled = false;
  }
}

/** Стиль перевода выбирается для сайта; совпадающий с общим не хранится. */
async function setStyle(site: string, value: string): Promise<void> {
  if (!isStyleId(value)) return;
  const settings = await getSettings();
  await saveSettings({ siteStyles: withSiteStyle(settings, site, value) });
}

/** Горячая клавиша перевода поля ввода — рядом с выбором языка. */
async function showShortcuts(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'translate-input')?.shortcut;
  $('input-shortcut').textContent = shortcut ? `(${shortcut} в поле ввода)` : '';
}

/** «Никогда не переводить автоматически»: сайт в списке neverSites (поддомены тоже). */
async function setNever(site: string, never: boolean): Promise<void> {
  const { neverSites } = await getSettings();
  const rest = neverSites.filter((s) => s !== site);
  await saveSettings({ neverSites: never ? [...rest, site] : rest });
}

async function init(): Promise<void> {
  const settings = await getSettings();
  langSelect.replaceChildren(...LANGUAGES.map((l) => option(l.code, l.ruName)));
  langSelect.value = settings.targetLang;
  inputLangSelect.replaceChildren(...LANGUAGES.map((l) => option(l.code, l.ruName)));
  inputLangSelect.value = settings.inputTargetLang;
  modeSelect.value = settings.displayMode;
  subtitleScale = clampScale(settings.subtitleScale, SUBTITLE_SCALE);
  showSubtitleScale();
  void showShortcuts();
  if (settings.hoverEnabled) {
    const keyName = settings.hoverKey === 'Control' ? 'Ctrl' : settings.hoverKey;
    $('hover-hint').hidden = false;
    $('hover-hint').textContent = `${keyName} + курсор над абзацем — перевод абзаца.`;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id ?? null;
  windowId = tab?.windowId ?? null;
  if (tabId === null) translateButton.disabled = true;
  else void showRubyButton(tabId);

  youtubeVideo = /^https:\/\/(www\.|m\.)?youtube\.com\/(watch|shorts\/)/.test(tab?.url ?? '');
  subsBlock.hidden = !youtubeVideo;
  const site = siteOf(tab?.url);
  if (site) {
    neverRow.hidden = false;
    siteHost.textContent = site;
    neverCheckbox.checked = settings.neverSites.includes(site);
    neverCheckbox.addEventListener('change', () => void setNever(site, neverCheckbox.checked));

    styleBlock.hidden = false;
    $('style-host').textContent = site;
    styleSelect.replaceChildren(...STYLE_IDS.map((id) => option(id, STYLES[id].title)));
    styleSelect.value = styleFor(tab?.url, settings);
    styleSelect.addEventListener('change', () => void setStyle(site, styleSelect.value));
    termsBlock.hidden = tabId === null;
  }

  await Promise.all([refreshStatus(), pollProgress(), pollTerms()]);
  setInterval(() => {
    void pollProgress();
    void pollTerms();
  }, 500);
}

modelSelect.addEventListener('change', () => void saveSettings({ model: modelSelect.value }));
langSelect.addEventListener('change', () => void saveSettings({ targetLang: langSelect.value }));
inputLangSelect.addEventListener('change', () => void saveSettings({ inputTargetLang: inputLangSelect.value }));
// Страница перерисовывается сама: content script следит за displayMode в chrome.storage.
modeSelect.addEventListener('change', () => {
  if (isDisplayMode(modeSelect.value)) void saveSettings({ displayMode: modeSelect.value });
});
translateButton.addEventListener('click', () => void translate());
originalButton.addEventListener('click', () => void command('show-original'));
stopButton.addEventListener('click', () => void stop());
refreshButton.addEventListener('click', () => void refreshStatus());
termsButton.addEventListener('click', () => void toggleTerms());
subsButton.addEventListener('click', () => void toggleSubtitles());
subsSmaller.addEventListener('click', () => changeSubtitleScale(-1));
subsLarger.addEventListener('click', () => changeSubtitleScale(1));
$('open-options').addEventListener('click', () => void chrome.runtime.openOptionsPage());
learnButton.addEventListener('click', () => void toggleLearning());
rubyButton.addEventListener('click', () => void toggleRuby());
// Панель открывается прямо в обработчике клика: Chrome разрешает это только в ответ на действие пользователя.
$('assistant').addEventListener('click', () => {
  if (windowId === null) return;
  chrome.sidePanel.open({ windowId }).then(
    () => window.close(),
    (err: unknown) => console.warn('[lm-translate] Панель не открылась:', err),
  );
});

void init();
