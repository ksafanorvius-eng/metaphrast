import {
  LANGUAGES,
  BACKGROUND_MAX_TOKENS,
  MIN_BATCH_TOKENS,
  PROFILES,
  STYLES,
  STYLE_IDS,
  batchTokensLimit,
  cleanGlossary,
  glossaryFromCsv,
  glossaryToCsv,
  isProfileId,
  presetGlossary,
  isStyleId,
  resolveProfile,
  serverName,
  type GlossaryEntry,
} from '@metaphrast/core';
import {
  clearGlossaryDraft,
  getGlossary,
  getGlossaryDraft,
  getSiteGlossary,
  glossarySites,
  saveGlossary,
  saveSiteGlossary,
} from '../shared/glossary-storage';
import { icon, logoMark, type IconName } from '../shared/icons';
import { sendToBackground } from '../shared/messages';
import {
  CARD_SCALE,
  RUBY_SCALE,
  SUBTITLE_SCALE,
  clampConcurrency,
  clampScale,
  DEFAULT_SETTINGS,
  getSettings,
  isAnswerLength,
  isDisplayMode,
  isHoverKey,
  normalizeHost,
  normalizeServerUrl,
  saveSettings,
  scaleOptions,
  type Settings,
} from '../shared/settings';
import type { ConnectionStatus } from '../shared/types';
import { YOUTUBE_ORIGINS } from '../shared/registrations';
import { matchLanguages, parseSites, sectionFromHash, type SectionId } from './options-logic';

/*
 * Настройки (ROADMAP шаг 10, часть В): разделы слева, каждое изменение сохраняется сразу.
 * Кнопка «Сохранить» осталась одна — у имён и терминов, найденных на странице: это предложение модели,
 * его нужно проверить и принять.
 */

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

// ---------- Сохранение и «Сохранено» ----------

const savedLabel = $('saved');
let savedTimer: ReturnType<typeof setTimeout> | undefined;

function flashSaved(): void {
  savedLabel.hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => (savedLabel.hidden = true), 1500);
}

/** Сохраняет часть настроек и показывает «Сохранено». */
async function persist(patch: Partial<Settings>): Promise<void> {
  await saveSettings(patch);
  flashSaved();
}

/** Откладывает вызов, пока пользователь печатает. */
function debounce(fn: () => void, ms = 600): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
}

/** Запрос доступа — прямо в обработчике действия: Chrome показывает запрос только в ответ на действие пользователя. */
function requestOrigins(origins: string[]): Promise<boolean> {
  return chrome.permissions.request({ origins }).catch(() => false);
}

/** Сегментный выбор: кнопки с data-value, выбранная — aria-pressed. */
function setupSeg(group: HTMLElement, onPick: (value: string) => void): (value: string) => void {
  const show = (value: string): void => {
    for (const b of group.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String(b.dataset['value'] === value));
    }
  };
  group.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-value]');
    if (!button?.dataset['value']) return;
    show(button.dataset['value']);
    onPick(button.dataset['value']);
  });
  return show;
}

// ---------- Разделы ----------

const navLinks = [...document.querySelectorAll<HTMLAnchorElement>('nav a[data-section]')];
const sections = [...document.querySelectorAll<HTMLElement>('main section[data-section]')];

function showSection(id: SectionId): void {
  for (const s of sections) s.hidden = s.dataset['section'] !== id;
  for (const a of navLinks) {
    if (a.dataset['section'] === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => {
  showSection(sectionFromHash(location.hash));
  const site = siteFromHash();
  if (site && site !== glossaryKey) void fillGlossarySelect(site).then(() => showGlossary(site));
});

/** options.html#glossary=<домен> — открыть глоссарий сайта (после поиска имён). */
function siteFromHash(): string | null {
  const hashSite = /^#glossary=(.+)$/.exec(location.hash)?.[1];
  return hashSite ? normalizeHost(decodeURIComponent(hashSite)) : null;
}

// «?» — подробности под настройкой.
for (const help of document.querySelectorAll<HTMLButtonElement>('button.help')) {
  const target = document.getElementById(help.getAttribute('aria-controls') ?? '');
  if (!target) continue;
  help.setAttribute('aria-expanded', 'false');
  help.setAttribute('aria-label', 'Подробнее');
  help.addEventListener('click', () => {
    target.hidden = !target.hidden;
    help.setAttribute('aria-expanded', String(!target.hidden));
  });
}

// ---------- Основное: сервер, модель, язык ----------

const urlInput = $<HTMLInputElement>('server-url');
const checkButton = $<HTMLButtonElement>('check');
const checkResult = $('check-result');
const modelField = $('model-field');
const modelSelect = $<HTMLSelectElement>('model');
const langSelect = $<HTMLSelectElement>('target-lang');
const profileSelect = $<HTMLSelectElement>('profile');
let savedServerUrl = '';

function showResult(ok: boolean | null, text: string): void {
  checkResult.hidden = false;
  checkResult.className = ok === null ? 'result muted' : `result ${ok ? 'ok' : 'fail'}`;
  checkResult.replaceChildren(...(ok ? [icon('check')] : []), text);
}

function renderStatus(status: ConnectionStatus): void {
  if (status.connected) {
    const server = status.server && status.server !== 'other' ? ` (${serverName(status.server)})` : '';
    showResult(true, `Соединение есть${server}. Моделей: ${status.models.length}.`);
  } else {
    showResult(false, status.error ?? 'Нет соединения.');
  }
  modelField.hidden = !status.connected;
  modelSelect.replaceChildren(...status.models.map((m) => option(m.id, m.id)));
  if (status.model) modelSelect.value = status.model;
  updateAutoProfileLabel();
  renderAssistantModels(status.models.map((m) => m.id));
}

async function check(): Promise<void> {
  checkButton.disabled = true;
  showResult(null, 'Проверка…');
  try {
    const response = await sendToBackground({ type: 'check-server', serverUrl: urlInput.value });
    if (!response) throw new Error('Service worker не ответил');
    renderStatus(response.status);
  } catch (err) {
    showResult(false, `Ошибка расширения: ${String(err)}`);
  } finally {
    checkButton.disabled = false;
  }
}

/** Сохраняет адрес сервера, если он изменился и корректен; false — адрес неверный. */
async function commitServerUrl(): Promise<boolean> {
  const serverUrl = normalizeServerUrl(urlInput.value);
  if (serverUrl === null) {
    showResult(false, 'Некорректный адрес сервера. Пример: http://localhost:1234/v1');
    return false;
  }
  urlInput.value = serverUrl;
  if (serverUrl !== savedServerUrl) {
    savedServerUrl = serverUrl;
    await persist({ serverUrl });
  }
  return true;
}

async function commitAndCheck(): Promise<void> {
  if (await commitServerUrl()) await check();
}

checkButton.addEventListener('click', () => void commitAndCheck());
$('server-presets').addEventListener('click', (e) => {
  const url = (e.target as HTMLElement).closest<HTMLElement>('[data-url]')?.dataset['url'];
  if (!url) return;
  urlInput.value = url;
  void commitAndCheck();
});
urlInput.addEventListener('change', () => void commitAndCheck());
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') urlInput.blur();
});

modelSelect.addEventListener('change', () => {
  updateAutoProfileLabel();
  void persist({ model: modelSelect.value });
});
langSelect.addEventListener('change', () => void persist({ targetLang: langSelect.value }));

/** Показывает в пункте «Авто», какой профиль выберется для текущей модели. */
function updateAutoProfileLabel(): void {
  const auto = profileSelect.options[0];
  if (!auto) return;
  auto.textContent = modelSelect.value ? `Авто (${resolveProfile(modelSelect.value).title})` : 'Авто';
  updateBatchHint();
}

// ---------- Перевод ----------

const useContextInput = $<HTMLInputElement>('use-context');
const presetGlossaryInput = $<HTMLInputElement>('preset-glossary');
const labelHintsInput = $<HTMLInputElement>('label-hints');
const cardScaleSelect = $<HTMLSelectElement>('card-scale');
const styleGroup = $('default-style');
styleGroup.replaceChildren(
  ...STYLE_IDS.map((id) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset['value'] = id;
    b.textContent = STYLES[id].title;
    return b;
  }),
);
const showStyle = setupSeg(styleGroup, (value) => {
  if (isStyleId(value)) void persist({ style: value });
});
const showDisplayMode = setupSeg($('display-mode'), (value) => {
  if (isDisplayMode(value)) void persist({ displayMode: value });
});

/** Список встроенного глоссария: «термин → перевод», названия без перевода — одним словом. */
function showPresetGlossary(): void {
  const entries = presetGlossary('ru');
  $('preset-count').textContent = String(entries.length);
  $('preset-list').replaceChildren(
    ...entries.map(({ source, target }) => {
      const line = document.createElement('div');
      line.textContent = source === target ? source : `${source} → ${target}`;
      return line;
    }),
  );
}

useContextInput.addEventListener('change', () => {
  updateBatchHint();
  void persist({ useContext: useContextInput.checked, ...batchPatch() });
});
presetGlossaryInput.addEventListener('change', () => void persist({ presetGlossary: presetGlossaryInput.checked }));
labelHintsInput.addEventListener('change', () => void persist({ labelHints: labelHintsInput.checked }));
cardScaleSelect.addEventListener('change', () => {
  void persist({ cardScale: clampScale(Number(cardScaleSelect.value), CARD_SCALE) });
});

// ---------- Для опытных: профиль, скорость, кэш ----------

const concurrencySelect = $<HTMLSelectElement>('concurrency');
const batchInput = $<HTMLInputElement>('batch-tokens');
const batchHint = $('batch-hint');
const cacheEnabled = $<HTMLInputElement>('cache-enabled');
const cacheInfoText = $('cache-info');
const cacheClearButton = $<HTMLButtonElement>('cache-clear');

/** Профиль, который будет использоваться с выбранными сейчас моделью и профилем. */
function currentProfile() {
  return resolveProfile(modelSelect.value, profileSelect.value);
}

function currentConcurrency(): number {
  return clampConcurrency(Number(concurrencySelect.value));
}

/** Место под контекст в пределе пачки (как в service worker). */
function contextReserve(): number {
  return useContextInput.checked ? BACKGROUND_MAX_TOKENS : 0;
}

function updateBatchHint(): void {
  const profile = currentProfile();
  const limit = batchTokensLimit(profile, currentConcurrency(), contextReserve());
  batchInput.max = String(limit);
  batchInput.placeholder = `из профиля: ${Math.min(profile.maxBatchTokens, limit)}`;
  batchHint.textContent =
    `Пусто — из профиля «${profile.title}» (${profile.maxBatchTokens}). ` +
    `Сейчас допустимо ${MIN_BATCH_TOKENS}–${limit}: перевод пачки должен уместиться в ответ модели, ` +
    'а при параллельных запросах контекст модели делится между ними, поэтому предел меньше. ' +
    'На скорость размер пачки почти не влияет.';
}

/** Значение поля «Размер пачки»: 0 — из профиля; иначе в допустимых пределах. */
function readBatchTokens(): number {
  const value = Math.round(Number(batchInput.value));
  if (!batchInput.value.trim() || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(batchTokensLimit(currentProfile(), currentConcurrency(), contextReserve()), Math.max(MIN_BATCH_TOKENS, value));
}

/** Размер пачки в допустимых пределах — поле показывает то, что сохраняется. */
function batchPatch(): Pick<Settings, 'maxBatchTokens'> {
  const maxBatchTokens = readBatchTokens();
  batchInput.value = maxBatchTokens ? String(maxBatchTokens) : '';
  return { maxBatchTokens };
}

profileSelect.addEventListener('change', () => {
  updateBatchHint();
  const profile = isProfileId(profileSelect.value) ? profileSelect.value : '';
  void persist({ profile, ...batchPatch() });
});
concurrencySelect.addEventListener('change', () => {
  updateBatchHint();
  void persist({ concurrency: currentConcurrency(), ...batchPatch() });
});
batchInput.addEventListener('change', () => void persist(batchPatch()));
cacheEnabled.addEventListener('change', () => void persist({ cacheEnabled: cacheEnabled.checked }));

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

async function refreshCacheInfo(type: 'cache-info' | 'cache-clear' = 'cache-info'): Promise<void> {
  try {
    const info = await sendToBackground({ type });
    cacheInfoText.textContent = info.error ?? `Занято ${formatBytes(info.bytes)}, переводов: ${info.entries}`;
  } catch (err) {
    cacheInfoText.textContent = `Ошибка расширения: ${String(err)}`;
  }
}

cacheClearButton.addEventListener('click', async () => {
  cacheClearButton.disabled = true;
  await refreshCacheInfo('cache-clear');
  cacheClearButton.disabled = false;
});

// ---------- Сайты: автоперевод ----------

const autoSitesInput = $<HTMLTextAreaElement>('auto-sites');
const neverSitesInput = $<HTMLTextAreaElement>('never-sites');
const autoLangsBox = $('auto-langs');
const langSearch = $<HTMLInputElement>('auto-lang-search');
const langMatches = $('auto-lang-matches');
const autoWarning = $('auto-warning');
let autoLangs: string[] = [];

const ruName = (code: string): string => LANGUAGES.find((l) => l.code === code)?.ruName ?? code;

function chipButton(text: string, iconName: IconName | null, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.append(text);
  if (iconName) b.append(icon(iconName));
  b.setAttribute('aria-label', label);
  return b;
}

function renderAutoLangs(): void {
  autoLangsBox.replaceChildren(
    ...autoLangs.map((code) => {
      const chip = chipButton(ruName(code), 'x', `Убрать: ${ruName(code)}`);
      chip.classList.add('picked');
      chip.dataset['code'] = code;
      return chip;
    }),
  );
}

function renderMatches(): void {
  langMatches.replaceChildren(
    ...matchLanguages(langSearch.value, autoLangs).map((lang) => {
      const chip = chipButton(lang.ruName, null, `Добавить: ${lang.ruName}`);
      chip.dataset['code'] = lang.code;
      return chip;
    }),
  );
}

/** Есть что переводить автоматически — нужен доступ ко всем сайтам. */
function autoNeedsAccess(): boolean {
  return parseSites(autoSitesInput.value).sites.length > 0 || autoLangs.length > 0;
}

/** Предупреждения о доменах и доступе: после ответа Chrome на запрос разрешения. */
async function afterAutoChange(permission: Promise<boolean>): Promise<void> {
  const invalid = [...parseSites(autoSitesInput.value).invalid, ...parseSites(neverSitesInput.value).invalid];
  const warnings: string[] = [];
  if (invalid.length > 0) warnings.push(`Не похоже на домен, пропущено: ${invalid.join(', ')}.`);
  if (autoNeedsAccess() && !(await permission)) {
    warnings.push('Доступ к сайтам не разрешён — автоперевод будет работать только на localhost.');
  }
  autoWarning.hidden = warnings.length === 0;
  autoWarning.textContent = warnings.join(' ');
}

function addAutoLang(code: string): void {
  if (autoLangs.includes(code)) return;
  const permission = requestOrigins(['<all_urls>']);
  autoLangs = [...autoLangs, code];
  langSearch.value = '';
  renderAutoLangs();
  renderMatches();
  langSearch.focus();
  void persist({ autoLangs }).then(() => afterAutoChange(permission));
}

langSearch.addEventListener('input', renderMatches);
langSearch.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const first = matchLanguages(langSearch.value, autoLangs)[0];
  if (first) addAutoLang(first.code);
});
langMatches.addEventListener('click', (e) => {
  const code = (e.target as HTMLElement).closest<HTMLElement>('[data-code]')?.dataset['code'];
  if (code) addAutoLang(code);
});
autoLangsBox.addEventListener('click', (e) => {
  const code = (e.target as HTMLElement).closest<HTMLElement>('[data-code]')?.dataset['code'];
  if (!code) return;
  autoLangs = autoLangs.filter((c) => c !== code);
  renderAutoLangs();
  renderMatches();
  void persist({ autoLangs }).then(() => afterAutoChange(Promise.resolve(true)));
});

/** Поле доменов: пока печатают — сохраняется разобранный список, после — поле приводится к нему. */
function setupSitesField(input: HTMLTextAreaElement, key: 'autoSites' | 'neverSites'): void {
  const saveParsed = (): Promise<void> => {
    const sites = parseSites(input.value).sites;
    return persist(key === 'autoSites' ? { autoSites: sites } : { neverSites: sites });
  };
  input.addEventListener('input', debounce(() => void saveParsed()));
  input.addEventListener('change', () => {
    const permission =
      key === 'autoSites' && parseSites(input.value).sites.length > 0 ? requestOrigins(['<all_urls>']) : Promise.resolve(true);
    void saveParsed().then(async () => {
      await afterAutoChange(permission);
      input.value = parseSites(input.value).sites.join('\n');
    });
  });
}
setupSitesField(autoSitesInput, 'autoSites');
setupSitesField(neverSitesInput, 'neverSites');

// ---------- Глоссарий ----------

const glossaryRows = $('glossary-rows');
const glossaryInfo = $('glossary-info');
const glossaryFile = $<HTMLInputElement>('glossary-file');
const glossarySelect = $<HTMLSelectElement>('glossary-select');
const glossaryClear = $<HTMLButtonElement>('glossary-clear');
const glossaryScope = $('glossary-scope');
const draftBar = $('draft-bar');
const draftMsg = $('draft-msg');
/** Выбранный глоссарий: '' — общий, иначе домен сайта. */
let glossaryKey = '';

/** fresh — термин из черновика (найден на странице, ещё не принят): строка подсвечена и не сохраняется сама. */
function addGlossaryRow(entry: GlossaryEntry = { source: '', target: '' }, focus = false, fresh = false): void {
  const row = document.createElement('div');
  row.className = fresh ? 'g-row g-new' : 'g-row';
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = fresh ? 'новое' : '';
  const source = document.createElement('input');
  source.type = 'text';
  source.className = 'field';
  source.placeholder = 'Термин';
  source.value = entry.source;
  source.dataset['role'] = 'source';
  source.setAttribute('aria-label', 'Термин');
  const arrow = icon('arrow');
  arrow.classList.add('arrow');
  arrow.setAttribute('width', '16');
  arrow.setAttribute('height', '16');
  const target = document.createElement('input');
  target.type = 'text';
  target.className = 'field';
  target.placeholder = 'Перевод';
  target.value = entry.target;
  target.dataset['role'] = 'target';
  target.setAttribute('aria-label', 'Перевод');
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-btn';
  remove.title = 'Удалить';
  remove.setAttribute('aria-label', 'Удалить');
  remove.append(icon('x'));
  remove.addEventListener('click', () => {
    const wasFresh = row.classList.contains('g-new');
    row.remove();
    if (wasFresh) updateDraftBar();
    else void saveCurrentGlossary();
  });
  row.append(badge, source, arrow, target, remove);
  glossaryRows.append(row);
  if (focus) source.focus();
}

function readRows(rows: Iterable<Element>): GlossaryEntry[] {
  return cleanGlossary(
    [...rows].map((row) => ({
      source: row.querySelector<HTMLInputElement>('[data-role=source]')?.value ?? '',
      target: row.querySelector<HTMLInputElement>('[data-role=target]')?.value ?? '',
    })),
  );
}

/** Принятые термины: найденные на странице, но ещё не принятые, не считаются. */
function readGlossary(): GlossaryEntry[] {
  return readRows(glossaryRows.querySelectorAll('.g-row:not(.g-new)'));
}

function freshRows(): HTMLElement[] {
  return [...glossaryRows.querySelectorAll<HTMLElement>('.g-row.g-new')];
}

function renderGlossary(entries: readonly GlossaryEntry[]): void {
  glossaryRows.replaceChildren();
  for (const entry of entries) addGlossaryRow(entry);
  updateGlossaryInfo();
}

function updateGlossaryInfo(note = ''): void {
  glossaryInfo.textContent = `Терминов: ${readGlossary().length}${note ? ` · ${note}` : ''}`;
}

function updateDraftBar(): void {
  const count = freshRows().length;
  draftBar.hidden = count === 0;
  draftMsg.textContent = `Найдено на странице: ${count}. Проверьте переводы, поправьте и сохраните.`;
}

async function saveCurrentGlossary(note = ''): Promise<void> {
  const entries = readGlossary();
  await (glossaryKey ? saveSiteGlossary(glossaryKey, entries) : saveGlossary(entries));
  updateGlossaryInfo(note);
  flashSaved();
}
const saveGlossarySoon = debounce(() => void saveCurrentGlossary());

async function fillGlossarySelect(extra: string | null = null): Promise<void> {
  const sites = new Set(await glossarySites());
  if (extra) sites.add(extra);
  if (glossaryKey) sites.add(glossaryKey);
  glossarySelect.replaceChildren(
    option('', 'Общий — для всех сайтов'),
    ...[...sites].sort().map((site) => option(site, `Сайт: ${site}`)),
  );
  glossarySelect.value = glossaryKey;
}

async function showGlossary(key: string): Promise<void> {
  glossaryKey = key;
  glossarySelect.value = key;
  resetClearButton();
  const entries = key ? await getSiteGlossary(key) : await getGlossary();
  renderGlossary(entries);
  glossaryClear.hidden = key === '' || entries.length === 0;
  glossaryScope.textContent = key
    ? `Действует только на страницах ${key}, вместе с общим глоссарием; при совпадении термина побеждает этот. ` +
      'Имена и термины можно найти на странице кнопкой «Найти имена и термины» в окне расширения.'
    : 'Термины переводятся так, как указано здесь. В запрос к модели попадают только термины, которые есть в переводимом тексте.';
  // Найденное на странице показывается, пока его не приняли или не отклонили.
  if (key) {
    const known = new Set(entries.map((e) => e.source.toLowerCase()));
    for (const entry of (await getGlossaryDraft(key)).filter((e) => !known.has(e.source.toLowerCase()))) {
      addGlossaryRow(entry, false, true);
    }
  }
  updateDraftBar();
}

/** «Сохранить найденные»: найденные термины становятся обычными, черновик удаляется. */
async function acceptDraft(): Promise<void> {
  for (const row of freshRows()) {
    row.classList.remove('g-new');
    const badge = row.querySelector('.badge');
    if (badge) badge.textContent = '';
  }
  renderGlossary(readGlossary());
  if (glossaryKey) await clearGlossaryDraft(glossaryKey);
  updateDraftBar();
  await saveCurrentGlossary();
  glossaryClear.hidden = glossaryKey === '' || readGlossary().length === 0;
  await fillGlossarySelect();
}

async function discardDraft(): Promise<void> {
  for (const row of freshRows()) row.remove();
  if (glossaryKey) await clearGlossaryDraft(glossaryKey);
  updateDraftBar();
}

$('save').addEventListener('click', () => void acceptDraft());
$('draft-discard').addEventListener('click', () => void discardDraft());

async function importGlossary(file: File): Promise<void> {
  const imported = glossaryFromCsv(await file.text());
  const fresh = readRows(freshRows());
  renderGlossary(cleanGlossary([...readGlossary(), ...imported]));
  for (const entry of fresh) addGlossaryRow(entry, false, true);
  await saveCurrentGlossary(`импортировано ${imported.length}`);
}

function exportGlossary(): void {
  const blob = new Blob([glossaryToCsv(readGlossary())], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = glossaryKey ? `metaphrast-glossary-${glossaryKey}.csv` : 'metaphrast-glossary.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('glossary-add').addEventListener('click', () => {
  addGlossaryRow(undefined, true);
  updateGlossaryInfo();
});
$('glossary-import').addEventListener('click', () => glossaryFile.click());
$('glossary-export').addEventListener('click', exportGlossary);
glossaryFile.addEventListener('change', () => {
  const file = glossaryFile.files?.[0];
  glossaryFile.value = '';
  if (file) importGlossary(file).catch((err: unknown) => updateGlossaryInfo(`ошибка импорта: ${String(err)}`));
});
glossaryRows.addEventListener('input', (e) => {
  // Правка найденного термина — ещё не согласие с ним: сохраняется по «Сохранить найденные».
  if ((e.target as HTMLElement).closest('.g-new')) return;
  updateGlossaryInfo();
  saveGlossarySoon();
});
glossarySelect.addEventListener('change', () => void showGlossary(glossarySelect.value));

// Удаление глоссария сайта — необратимо, поэтому в два нажатия.
const CLEAR_TEXT = 'Удалить все термины сайта';
let clearArmed: ReturnType<typeof setTimeout> | undefined;
function resetClearButton(): void {
  clearTimeout(clearArmed);
  clearArmed = undefined;
  glossaryClear.textContent = CLEAR_TEXT;
}
glossaryClear.addEventListener('click', () => {
  if (clearArmed === undefined) {
    glossaryClear.textContent = `Точно удалить ${readGlossary().length}?`;
    clearArmed = setTimeout(resetClearButton, 4000);
    return;
  }
  resetClearButton();
  for (const row of glossaryRows.querySelectorAll('.g-row:not(.g-new)')) row.remove();
  glossaryClear.hidden = true;
  void saveCurrentGlossary('глоссарий сайта удалён');
});

// ---------- YouTube ----------

const youtubeAutoInput = $<HTMLInputElement>('youtube-auto');
const youtubeOriginalInput = $<HTMLInputElement>('youtube-original');
const youtubeWarning = $('youtube-warning');
const youtubeScaleSelect = $<HTMLSelectElement>('youtube-scale');

youtubeAutoInput.addEventListener('change', () => {
  const permission = youtubeAutoInput.checked ? requestOrigins(YOUTUBE_ORIGINS) : Promise.resolve(true);
  void persist({ youtubeAuto: youtubeAutoInput.checked }).then(() => permission).then(syncHover);
});
youtubeOriginalInput.addEventListener('change', () => void persist({ youtubeShowOriginal: youtubeOriginalInput.checked }));
youtubeScaleSelect.addEventListener('change', () => {
  void persist({ subtitleScale: clampScale(Number(youtubeScaleSelect.value), SUBTITLE_SCALE) });
});

// ---------- Помощник ----------

const assistantModelSelect = $<HTMLSelectElement>('assistant-model');
/** Сохранённая модель помощника: держится в списке, даже если сервер её сейчас не показывает. */
let savedAssistantModel = '';

function renderAssistantModels(models: readonly string[]): void {
  const ids = [...new Set([...models, ...(savedAssistantModel ? [savedAssistantModel] : [])])];
  assistantModelSelect.replaceChildren(option('', 'Та же, что для перевода'), ...ids.map((id) => option(id, id)));
  assistantModelSelect.value = savedAssistantModel;
}

assistantModelSelect.addEventListener('change', () => {
  savedAssistantModel = assistantModelSelect.value;
  void persist({ assistantModel: savedAssistantModel });
});
const showAnswerLength = setupSeg($('assistant-length'), (value) => {
  if (isAnswerLength(value)) void persist({ assistantLength: value });
});

// ---------- Изучение языка ----------

const ankiDeckInput = $<HTMLInputElement>('anki-deck');
const rubyScaleSelect = $<HTMLSelectElement>('ruby-scale');
const dictInfoBox = $('dict-info');

const deckName = (): string => ankiDeckInput.value.replace(/\s+/g, ' ').trim() || DEFAULT_SETTINGS.ankiDeck;
ankiDeckInput.addEventListener('input', debounce(() => void persist({ ankiDeck: deckName() })));
ankiDeckInput.addEventListener('change', () => {
  ankiDeckInput.value = deckName();
  void persist({ ankiDeck: deckName() });
});
rubyScaleSelect.addEventListener('change', () => {
  void persist({ rubyScale: clampScale(Number(rubyScaleSelect.value), RUBY_SCALE) });
});

/** Сколько дней словарь можно не обновлять (лицензия JMdict требует регулярно обновлять данные). */
const DICT_STALE_DAYS = 60;

/** Строка о словарях: какие установлены, даты, источники и лицензии (ROADMAP шаг 7). */
async function showDictionaries(): Promise<void> {
  try {
    const { dictionaries } = await sendToBackground({ type: 'dict-info' });
    const names: Record<string, string> = { ja: 'Японский', zh: 'Китайский' };
    const lines = dictionaries.map((d) => {
      if (!d.installed || !d.header) return `${names[d.lang]}: не установлен — соберите словари (npm run dict), затем npm run build.`;
      const h = d.header;
      const age = Math.floor((Date.now() - Date.parse(h.built)) / 86_400_000);
      const stale = age > DICT_STALE_DAYS ? ` Словарь собран ${age} дн. назад — пора обновить: npm run dict, npm run build.` : '';
      return `${names[d.lang]}: ${h.source} от ${h.sourceDate}, собран ${h.built}, статей: ${h.entries.toLocaleString('ru')}. ${h.attribution}.${stale}`;
    });
    dictInfoBox.replaceChildren(...lines.map((line) => Object.assign(document.createElement('div'), { textContent: line })));
  } catch (err) {
    dictInfoBox.textContent = `Не удалось узнать: ${String(err)}`;
  }
}

// ---------- Клавиши: горячие клавиши, наведение, поля ввода ----------

const hoverEnabledInput = $<HTMLInputElement>('hover-enabled');
const hoverKeySelect = $<HTMLSelectElement>('hover-key');
const inputLangSelect = $<HTMLSelectElement>('input-lang');
const hoverWarning = $('hover-warning');

async function showShortcuts(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const key = (name: string): string => commands.find((c) => c.name === name)?.shortcut || 'не назначена';
  $('shortcut').textContent = key('translate-page');
  $('input-shortcut').textContent = key('translate-input');
  $('assistant-shortcut').textContent = key('open-assistant');
  $('learn-shortcut').textContent = key('toggle-learning');
  const input = commands.find((c) => c.name === 'translate-input')?.shortcut;
  $('input-shortcut-hint').textContent = input || 'горячая клавиша (не назначена)';
}

/** Service worker регистрирует content script; предупреждаем, если доступа к сайтам нет. */
async function syncHover(): Promise<void> {
  try {
    const state = await sendToBackground({ type: 'sync-hover' });
    const limited = state.registered && !state.allSites;
    const noYoutube = youtubeAutoInput.checked && !state.youtubeAccess;
    youtubeWarning.hidden = !noYoutube;
    youtubeWarning.textContent = noYoutube
      ? 'Доступ к youtube.com не разрешён: субтитры переводятся только кнопкой «Перевести субтитры» в окне расширения.'
      : '';
    hoverWarning.hidden = !limited;
    hoverWarning.textContent = limited
      ? 'Доступ ко всем сайтам не разрешён: перевод при наведении работает только на вкладках, где вы уже нажимали «Перевести».'
      : '';
  } catch (err) {
    hoverWarning.hidden = false;
    hoverWarning.textContent = `Ошибка расширения: ${String(err)}`;
  }
}

hoverEnabledInput.addEventListener('change', () => {
  const permission = hoverEnabledInput.checked ? requestOrigins(['<all_urls>']) : Promise.resolve(true);
  void persist({ hoverEnabled: hoverEnabledInput.checked }).then(() => permission).then(syncHover);
});
hoverKeySelect.addEventListener('change', () => {
  if (isHoverKey(hoverKeySelect.value)) void persist({ hoverKey: hoverKeySelect.value });
});
inputLangSelect.addEventListener('change', () => void persist({ inputTargetLang: inputLangSelect.value }));

$('open-shortcuts').addEventListener('click', (e) => {
  e.preventDefault();
  void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// ---------- Начальное состояние ----------

function decorate(): void {
  $('logo').append(logoMark());
  for (const a of navLinks) a.prepend(icon(a.dataset['icon'] as IconName));
  savedLabel.prepend(icon('check'));
}

async function init(): Promise<void> {
  decorate();
  const settings = await getSettings();
  savedServerUrl = settings.serverUrl;
  urlInput.value = settings.serverUrl;
  profileSelect.replaceChildren(option('', 'Авто'), ...Object.values(PROFILES).map((p) => option(p.id, p.title)));
  profileSelect.value = settings.profile;
  langSelect.replaceChildren(...LANGUAGES.map((l) => option(l.code, l.ruName)));
  langSelect.value = settings.targetLang;
  cacheEnabled.checked = settings.cacheEnabled;
  concurrencySelect.value = String(clampConcurrency(settings.concurrency));
  batchInput.value = settings.maxBatchTokens > 0 ? String(settings.maxBatchTokens) : '';
  useContextInput.checked = settings.useContext;
  presetGlossaryInput.checked = settings.presetGlossary;
  labelHintsInput.checked = settings.labelHints;
  showPresetGlossary();
  showStyle(settings.style);
  showDisplayMode(settings.displayMode);
  hoverEnabledInput.checked = settings.hoverEnabled;
  hoverKeySelect.value = settings.hoverKey;
  inputLangSelect.replaceChildren(...LANGUAGES.map((l) => option(l.code, l.ruName)));
  inputLangSelect.value = settings.inputTargetLang;
  youtubeAutoInput.checked = settings.youtubeAuto;
  youtubeOriginalInput.checked = settings.youtubeShowOriginal;
  youtubeScaleSelect.replaceChildren(...scaleOptions(SUBTITLE_SCALE).map((v) => option(String(v), `${v} %`)));
  youtubeScaleSelect.value = String(clampScale(settings.subtitleScale, SUBTITLE_SCALE));
  cardScaleSelect.replaceChildren(...scaleOptions(CARD_SCALE).map((v) => option(String(v), `${v} %`)));
  cardScaleSelect.value = String(clampScale(settings.cardScale, CARD_SCALE));
  savedAssistantModel = settings.assistantModel;
  renderAssistantModels([]);
  showAnswerLength(settings.assistantLength);
  ankiDeckInput.value = settings.ankiDeck;
  rubyScaleSelect.replaceChildren(...scaleOptions(RUBY_SCALE).map((v) => option(String(v), `${v} %`)));
  rubyScaleSelect.value = String(clampScale(settings.rubyScale, RUBY_SCALE));
  void showDictionaries();
  updateBatchHint();
  autoSitesInput.value = settings.autoSites.join('\n');
  neverSitesInput.value = settings.neverSites.join('\n');
  autoLangs = [...settings.autoLangs];
  renderAutoLangs();
  showSection(sectionFromHash(location.hash));
  const site = siteFromHash();
  await fillGlossarySelect(site);
  await showGlossary(site ?? '');
  void showShortcuts();
  void refreshCacheInfo();
  void syncHoverWarningsQuietly();
  await check();
}

/** Предупреждения о доступе видны сразу при открытии, а не только после изменения. */
async function syncHoverWarningsQuietly(): Promise<void> {
  if (hoverEnabledInput.checked || youtubeAutoInput.checked) await syncHover();
}

void init();
