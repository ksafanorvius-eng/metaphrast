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
  type DisplayMode,
} from '../shared/settings';
import type { ConnectionStatus } from '../shared/types';
import { mainAction, progressFraction, progressText } from './progress-text';
import { YOUTUBE_ORIGINS } from '../shared/registrations';
import { icon, logoMark, type IconName } from '../shared/icons';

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

/** Подпись кнопки — в <span class="label">, рядом с иконкой. */
function setLabel(button: HTMLElement, text: string): void {
  const label = button.querySelector('.label');
  if (label) label.textContent = text;
  else button.textContent = text;
}

/** Иконка перед подписью кнопки (один раз). */
function withIcon(button: HTMLElement, name: IconName): void {
  button.prepend(icon(name));
}

const dot = $('dot');
const statusText = $('status-text');
const statusLabel = $('status-label');
const statusChip = $('status-chip');
const modelSelect = $<HTMLSelectElement>('model');
const langSelect = $<HTMLSelectElement>('target-lang');
const pageLang = $('page-lang');
const inputLangSelect = $<HTMLSelectElement>('input-lang');
const translateButton = $<HTMLButtonElement>('translate');
const originalButton = $<HTMLButtonElement>('show-original');
const stopButton = $<HTMLButtonElement>('stop');
const progBox = $('prog');
const progressBar = $('progress-bar');
const progressBox = $('progress');
const errorBox = $('error');
const modeGroup = $('display-mode');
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
const learnButton = $<HTMLButtonElement>('learn');
const rubyButton = $<HTMLButtonElement>('ruby');
const assistantButton = $<HTMLButtonElement>('assistant');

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
/** Страница видео YouTube — блок «Видео» виден и до первого перевода (content script ещё не внедрён). */
let youtubeVideo = false;
let subsActive = false;

const STALE_WORKER =
  'Расширение пересобрано, но не перезагружено: service worker работает от старой сборки. ' +
  'Нажмите ⟳ на карточке Metaphrast в chrome://extensions и обновите страницу.';

/** Ошибка соединения и ошибка перевода показываются в одном блоке; приоритет — у соединения. */
let connectionError: string | null = null;
let translationError: string | null = null;
let tabId: number | null = null;
/** Название чтений по языку страницы: фуригана — японский, пиньинь — китайский. */
let rubyName = 'Чтения';
/** Страница японская или китайская — чтения доступны. */
let rubyLanguage = false;
let windowId: number | null = null;
let connected = false;

function renderError(): void {
  const text = connectionError ?? translationError;
  errorBox.hidden = text === null;
  errorBox.textContent = text ?? '';
}

/**
 * Строка состояния в шапке: точка и модель. Модель меняется прямо здесь — список открывается по клику.
 * Для экранных дикторов то же состояние — словами в #status-text.
 */
function renderStatus(status: ConnectionStatus): void {
  connected = status.connected;
  dot.className = `dot ${status.connected ? 'ok' : 'fail'}`;
  statusText.textContent = status.connected ? `Подключено: ${status.serverUrl}` : `Нет соединения: ${status.serverUrl}`;
  statusChip.title = status.connected ? `Подключено: ${status.serverUrl}` : `Нет соединения: ${status.serverUrl}`;
  connectionError = status.error;
  renderError();

  const hasModels = status.connected && status.models.length > 0;
  modelSelect.hidden = !hasModels;
  statusLabel.hidden = hasModels;
  statusLabel.textContent = !status.connected ? 'нет связи' : 'нет моделей';
  if (hasModels) {
    const current = modelSelect.value;
    const ids = status.models.map((m) => m.id);
    if (ids.join('\n') !== [...modelSelect.options].map((o) => o.value).join('\n')) {
      modelSelect.replaceChildren(...ids.map((id) => option(id, id)));
    }
    // Пока пользователь держит список открытым, выбор не сбиваем.
    if (document.activeElement !== modelSelect) modelSelect.value = status.model ?? current;
  }
}

/** Встроенных плееров YouTube на странице (курсы, статьи) — для них по нажатию нужен доступ к YouTube. */
let videoFrames = 0;

function renderMainButton(reply: ProgressMessage['progress']): void {
  const action = mainAction(reply);
  translateButton.hidden = action !== 'translate' && action !== 'show-translation';
  stopButton.hidden = action !== 'stop';
  originalButton.hidden = action !== 'show-original';
  setLabel(translateButton, action === 'show-translation' ? 'Показать перевод' : 'Перевести страницу');
}

function renderProgress(reply: ProgressMessage): void {
  if (!reply.ok) translationError = reply.error;
  const p = reply.progress;
  if (p) videoFrames = p.videoFrames ?? 0;
  if (p) {
    if (reply.ok) translationError = p.lastError;
    progBox.hidden = p.total === 0;
    progressBox.hidden = p.total === 0;
    // Полоса — только пока идёт перевод; итог — одной строкой с галочкой.
    progressBar.hidden = p.pending === 0;
    const bar = progressBar.firstElementChild as HTMLElement | null;
    if (bar) bar.style.width = `${Math.round(progressFraction(p) * 100)}%`;
    progressBox.replaceChildren(progressText(p));
    if (p.pending === 0 && p.done > 0 && !p.stopped && !p.showingOriginal) progressBox.prepend(icon('check'));
    originalButton.disabled = p.done === 0 || p.showingOriginal;
    stopButton.disabled = p.pending === 0;
  }
  if (p || reply.ok) renderMainButton(p);
  renderSubtitles(p?.subtitles ?? null);
  setTool(learnButton, p?.learning === true);
  if (p?.ruby?.on) rubyButton.disabled = false;
  setTool(rubyButton, p?.ruby?.on === true);
  if (p?.ruby?.error) translationError = p.ruby.error;
  renderError();
}

/** Инструмент внизу: включённый подсвечен. */
function setTool(button: HTMLButtonElement, on: boolean): void {
  button.classList.toggle('on', on);
  button.setAttribute('aria-pressed', String(on));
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
    rubyButton.disabled = !rubyLanguage && !rubyButton.classList.contains('on');
  }
}

/** Язык страницы по Chrome: подпись слева от выбора языка и доступность чтений (японский, китайский). */
async function showPageLanguage(id: number): Promise<void> {
  let lang: string;
  try {
    lang = normalizeLangCode(await chrome.tabs.detectLanguage(id));
  } catch {
    // язык не определился (служебная страница)
    return;
  }
  const known = LANGUAGES.find((l) => l.code === lang);
  if (known) pageLang.textContent = known.ruName;
  if (lang === 'ja') rubyName = 'Фуригана';
  else if (lang === 'zh' || lang === 'zh-TW') rubyName = 'Пиньинь';
  else return;
  rubyLanguage = true;
  rubyButton.disabled = false;
  setLabel(rubyButton, rubyName);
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
  subsBlock.hidden = !(youtubeVideo || videoFrames > 0 || status?.available);
  subsActive = status !== null && status.state !== 'idle';
  setLabel(subsButton, subsActive ? 'Убрать перевод субтитров' : 'Перевести субтитры');
  subsButton.classList.toggle('on', subsActive);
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

/** Состояние соединения обновляется само: без связи — чаще, чтобы поймать запуск сервера. */
async function refreshStatus(): Promise<void> {
  try {
    const reply = await sendToBackground({ type: 'get-status' });
    renderStatus(reply.status);
    if (reply.buildId !== BUILD_ID) {
      connectionError = STALE_WORKER;
      renderError();
    }
  } catch (err) {
    connected = false;
    dot.className = 'dot fail';
    statusLabel.hidden = false;
    statusLabel.textContent = 'ошибка';
    modelSelect.hidden = true;
    statusText.textContent = 'Ошибка расширения';
    connectionError = String(err);
    renderError();
  }
}

function scheduleStatus(): void {
  setTimeout(() => void refreshStatus().finally(scheduleStatus), connected ? 10_000 : 2_000);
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

// ---------- Показ: «Вместо оригинала | Рядом» ----------

function renderDisplayMode(mode: DisplayMode): void {
  for (const b of modeGroup.querySelectorAll<HTMLButtonElement>('button[data-value]')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === mode));
  }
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
  link.href = '#';
  link.textContent = 'Открыть глоссарий';
  link.addEventListener('click', (e) => {
    e.preventDefault();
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
  $('input-shortcut').textContent = shortcut ? `(${shortcut})` : '';
}

/** «Никогда не переводить автоматически»: сайт в списке neverSites (поддомены тоже). */
async function setNever(site: string, never: boolean): Promise<void> {
  const { neverSites } = await getSettings();
  const rest = neverSites.filter((s) => s !== site);
  await saveSettings({ neverSites: never ? [...rest, site] : rest });
}

/** Значки: знак в шапке, иконки кнопок и инструментов. */
function decorate(): void {
  $('logo').append(logoMark());
  $('open-options').append(icon('gear'));
  $('lang-arrow').replaceWith(icon('arrow'));
  $('video-icon').replaceWith(icon('cc'));
  withIcon(translateButton, 'translate');
  withIcon(stopButton, 'stop');
  withIcon(originalButton, 'eye');
  withIcon(learnButton, 'book');
  const glyph = document.createElement('span');
  glyph.className = 'glyph';
  glyph.setAttribute('aria-hidden', 'true');
  glyph.textContent = 'あ';
  rubyButton.prepend(glyph);
  withIcon(assistantButton, 'chat');
}

async function init(): Promise<void> {
  decorate();
  const settings = await getSettings();
  langSelect.replaceChildren(...LANGUAGES.map((l) => option(l.code, l.ruName)));
  langSelect.value = settings.targetLang;
  inputLangSelect.replaceChildren(...LANGUAGES.map((l) => option(l.code, l.ruName)));
  inputLangSelect.value = settings.inputTargetLang;
  renderDisplayMode(settings.displayMode);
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
  else void showPageLanguage(tabId);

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
  scheduleStatus();
  setInterval(() => {
    void pollProgress();
    void pollTerms();
  }, 500);
}

modelSelect.addEventListener('change', () => void saveSettings({ model: modelSelect.value }));
langSelect.addEventListener('change', () => void saveSettings({ targetLang: langSelect.value }));
inputLangSelect.addEventListener('change', () => void saveSettings({ inputTargetLang: inputLangSelect.value }));
// Страница перерисовывается сама: content script следит за displayMode в chrome.storage.
modeGroup.addEventListener('click', (e) => {
  const value = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-value]')?.dataset.value;
  if (!value || !isDisplayMode(value)) return;
  renderDisplayMode(value);
  void saveSettings({ displayMode: value });
});
translateButton.addEventListener('click', () => void translate());
originalButton.addEventListener('click', () => void command('show-original'));
stopButton.addEventListener('click', () => void stop());
termsButton.addEventListener('click', () => void toggleTerms());
subsButton.addEventListener('click', () => void toggleSubtitles());
subsSmaller.addEventListener('click', () => changeSubtitleScale(-1));
subsLarger.addEventListener('click', () => changeSubtitleScale(1));
$('open-options').addEventListener('click', () => void chrome.runtime.openOptionsPage());
learnButton.addEventListener('click', () => void toggleLearning());
rubyButton.addEventListener('click', () => void toggleRuby());
// Панель открывается прямо в обработчике клика: Chrome разрешает это только в ответ на действие пользователя.
assistantButton.addEventListener('click', () => {
  if (windowId === null) return;
  chrome.sidePanel.open({ windowId }).then(
    () => window.close(),
    (err: unknown) => console.warn('[lm-translate] Панель не открылась:', err),
  );
});

void init();
