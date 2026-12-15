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
  type GlossaryEntry,
} from '@lm-translate/core';
import {
  clearGlossaryDraft,
  getGlossary,
  getGlossaryDraft,
  getSiteGlossary,
  glossarySites,
  saveGlossary,
  saveSiteGlossary,
} from '../shared/glossary-storage';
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
  isHoverKey,
  normalizeHost,
  normalizeServerUrl,
  saveSettings,
  scaleOptions,
  type Settings,
} from '../shared/settings';
import type { ConnectionStatus } from '../shared/types';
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

const profileSelect = $<HTMLSelectElement>('profile');
const langSelect = $<HTMLSelectElement>('target-lang');
const cacheEnabled = $<HTMLInputElement>('cache-enabled');
const cacheInfoText = $('cache-info');
const cacheClearButton = $<HTMLButtonElement>('cache-clear');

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

const urlInput = $<HTMLInputElement>('server-url');
const checkButton = $<HTMLButtonElement>('check');
const checkResult = $('check-result');
const modelField = $('model-field');
const modelSelect = $<HTMLSelectElement>('model');
const saveButton = $<HTMLButtonElement>('save');
const savedLabel = $('saved');

function showResult(ok: boolean, text: string): void {
  checkResult.hidden = false;
  checkResult.className = `result ${ok ? 'ok' : 'fail'}`;
  checkResult.textContent = text;
}

function renderStatus(status: ConnectionStatus): void {
  if (status.connected) {
    showResult(true, `Соединение есть. Моделей: ${status.models.length}.`);
  } else {
    showResult(false, status.error ?? 'Нет соединения.');
  }
  modelField.hidden = !status.connected;
  modelSelect.replaceChildren(...status.models.map((m) => option(m.id, m.id)));
  if (status.model) modelSelect.value = status.model;
  updateAutoProfileLabel();
  renderAssistantModels(status.models.map((m) => m.id));
}

/** Показывает в пункте «Авто», какой профиль выберется для текущей модели. */
function updateAutoProfileLabel(): void {
  const auto = profileSelect.options[0];
  if (!auto) return;
  auto.textContent = modelSelect.value ? `Авто (${resolveProfile(modelSelect.value).title})` : 'Авто';
  updateBatchHint();
}

// ---------- Скорость ----------

const concurrencySelect = $<HTMLSelectElement>('concurrency');
const batchInput = $<HTMLInputElement>('batch-tokens');
const batchHint = $('batch-hint');

/** Профиль, который будет использоваться с выбранными сейчас моделью и профилем. */
function currentProfile() {
  return resolveProfile(modelSelect.value, profileSelect.value);
}

function currentConcurrency(): number {
  return clampConcurrency(Number(concurrencySelect.value));
}

const useContextInput = $<HTMLInputElement>('use-context');
const presetGlossaryInput = $<HTMLInputElement>('preset-glossary');
const labelHintsInput = $<HTMLInputElement>('label-hints');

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
const defaultStyleSelect = $<HTMLSelectElement>('default-style');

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

useContextInput.addEventListener('change', updateBatchHint);

profileSelect.addEventListener('change', updateBatchHint);
concurrencySelect.addEventListener('change', updateBatchHint);

async function check(): Promise<void> {
  checkButton.disabled = true;
  showResult(true, 'Проверка…');
  checkResult.className = 'result';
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

// ---------- Автоперевод ----------

const autoSitesInput = $<HTMLTextAreaElement>('auto-sites');
const autoLangsBox = $('auto-langs');
const neverSitesInput = $<HTMLTextAreaElement>('never-sites');
const autoWarning = $('auto-warning');

/** Домены из текстового поля; нераспознанные строки — отдельно, чтобы показать их пользователю. */
function parseSites(text: string): { sites: string[]; invalid: string[] } {
  const sites: string[] = [];
  const invalid: string[] = [];
  for (const line of text.split(/[\n,]+/)) {
    if (!line.trim()) continue;
    const host = normalizeHost(line);
    if (host === null) invalid.push(line.trim());
    else if (!sites.includes(host)) sites.push(host);
  }
  return { sites, invalid };
}

function renderAutoLangs(selected: readonly string[]): void {
  autoLangsBox.replaceChildren(
    ...LANGUAGES.map((lang) => {
      const label = document.createElement('label');
      label.className = 'check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = lang.code;
      box.checked = selected.includes(lang.code);
      label.append(box, lang.ruName);
      return label;
    }),
  );
}

function selectedAutoLangs(): string[] {
  return [...autoLangsBox.querySelectorAll<HTMLInputElement>('input:checked')].map((box) => box.value);
}

type AutoFields = Pick<Settings, 'autoSites' | 'autoLangs' | 'neverSites'>;

function readAuto(): { fields: AutoFields; invalid: string[] } {
  const auto = parseSites(autoSitesInput.value);
  const never = parseSites(neverSitesInput.value);
  return {
    fields: { autoSites: auto.sites, autoLangs: selectedAutoLangs(), neverSites: never.sites },
    invalid: [...auto.invalid, ...never.invalid],
  };
}

function showAutoWarning(text: string | null): void {
  autoWarning.hidden = text === null;
  autoWarning.textContent = text ?? '';
}

// ---------- Глоссарий ----------

const glossaryRows = $('glossary-rows');
const glossaryInfo = $('glossary-info');
const glossaryFile = $<HTMLInputElement>('glossary-file');

/** fresh — термин из черновика (найден на странице, ещё не сохранён): строка подсвечена. */
function addGlossaryRow(entry: GlossaryEntry = { source: '', target: '' }, focus = false, fresh = false): void {
  const row = document.createElement('div');
  row.className = fresh ? 'g-row g-new' : 'g-row';
  const source = document.createElement('input');
  source.type = 'text';
  source.placeholder = 'Термин';
  source.value = entry.source;
  source.dataset['role'] = 'source';
  const arrow = document.createElement('span');
  arrow.className = 'arrow';
  arrow.textContent = '→';
  const target = document.createElement('input');
  target.type = 'text';
  target.placeholder = 'Перевод';
  target.value = entry.target;
  target.dataset['role'] = 'target';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.title = 'Удалить';
  remove.textContent = '×';
  remove.addEventListener('click', () => {
    row.remove();
    updateGlossaryInfo();
  });
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = fresh ? 'новое' : '';
  row.append(badge, source, arrow, target, remove);
  glossaryRows.append(row);
  if (focus) source.focus();
}

function readGlossary(): GlossaryEntry[] {
  return cleanGlossary(
    [...glossaryRows.querySelectorAll('.g-row')].map((row) => ({
      source: row.querySelector<HTMLInputElement>('[data-role=source]')?.value ?? '',
      target: row.querySelector<HTMLInputElement>('[data-role=target]')?.value ?? '',
    })),
  );
}

function renderGlossary(entries: readonly GlossaryEntry[]): void {
  glossaryRows.replaceChildren();
  for (const entry of entries) addGlossaryRow(entry);
  updateGlossaryInfo();
}

function updateGlossaryInfo(note = ''): void {
  const count = readGlossary().length;
  glossaryInfo.textContent = `Терминов: ${count}${note ? ` · ${note}` : ''}`;
}

async function importGlossary(file: File): Promise<void> {
  const imported = glossaryFromCsv(await file.text());
  renderGlossary(cleanGlossary([...readGlossary(), ...imported]));
  updateGlossaryInfo(`импортировано ${imported.length}, нажмите «Сохранить»`);
}

function exportGlossary(): void {
  const blob = new Blob([glossaryToCsv(readGlossary())], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = glossaryKey ? `lm-translate-glossary-${glossaryKey}.csv` : 'lm-translate-glossary.csv';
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
glossaryRows.addEventListener('input', () => updateGlossaryInfo());

// Общий глоссарий и глоссарии сайтов (ROADMAP шаг 3). Правки каждого хранятся до «Сохранить»,
// поэтому между глоссариями можно переключаться, ничего не теряя.
const glossarySelect = $<HTMLSelectElement>('glossary-select');
const glossaryClear = $<HTMLButtonElement>('glossary-clear');
const glossaryScope = $('glossary-scope');
/** Выбранный глоссарий: '' — общий, иначе домен сайта. */
let glossaryKey = '';
const editedGlossaries = new Map<string, GlossaryEntry[]>();
/** Сайты, чей черновик найденных имён уже показан. */
const shownDrafts = new Set<string>();

async function fillGlossarySelect(extra: string | null = null): Promise<void> {
  const sites = new Set(await glossarySites());
  for (const key of editedGlossaries.keys()) if (key) sites.add(key);
  if (extra) sites.add(extra);
  glossarySelect.replaceChildren(
    option('', 'Общий — для всех сайтов'),
    ...[...sites].sort().map((site) => option(site, `Сайт: ${site}`)),
  );
  glossarySelect.value = glossaryKey;
}

async function showGlossary(key: string): Promise<void> {
  editedGlossaries.set(glossaryKey, readGlossary());
  glossaryKey = key;
  glossarySelect.value = key;
  const entries = editedGlossaries.get(key) ?? (key ? await getSiteGlossary(key) : await getGlossary());
  renderGlossary(entries);
  glossaryClear.hidden = key === '';
  glossaryScope.textContent = key
    ? `Действует только на страницах ${key}, вместе с общим глоссарием; при совпадении термина побеждает этот. ` +
      'Имена и термины можно найти на странице кнопкой «Найти имена и термины» в окне расширения.'
    : 'Термины переводятся так, как указано здесь. В запрос к модели попадают только термины, которые есть в переводимом тексте.';
  if (!key || shownDrafts.has(key)) return;
  shownDrafts.add(key);
  const known = new Set(entries.map((e) => e.source.toLowerCase()));
  const fresh = (await getGlossaryDraft(key)).filter((e) => !known.has(e.source.toLowerCase()));
  for (const entry of fresh) addGlossaryRow(entry, false, true);
  if (fresh.length > 0) updateGlossaryInfo(`найдено на странице: ${fresh.length} — проверьте, поправьте и нажмите «Сохранить»`);
}

/** Сохраняет все изменённые глоссарии; черновики показанных сайтов разобраны — удаляются. */
async function saveGlossaries(): Promise<void> {
  editedGlossaries.set(glossaryKey, readGlossary());
  await Promise.all(
    [...editedGlossaries].map(([key, entries]) => (key ? saveSiteGlossary(key, entries) : saveGlossary(entries))),
  );
  await Promise.all([...shownDrafts].map((site) => clearGlossaryDraft(site)));
  const current = editedGlossaries.get(glossaryKey) ?? [];
  editedGlossaries.clear();
  await fillGlossarySelect(glossaryKey || null);
  renderGlossary(cleanGlossary(current));
}

glossarySelect.addEventListener('change', () => void showGlossary(glossarySelect.value));
glossaryClear.addEventListener('click', () => {
  renderGlossary([]);
  updateGlossaryInfo('нажмите «Сохранить», чтобы удалить глоссарий сайта');
});

// ---------- Горячая клавиша ----------

async function showShortcut(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'translate-page')?.shortcut;
  $('shortcut').textContent = shortcut || 'не назначена';
  const input = commands.find((c) => c.name === 'translate-input')?.shortcut;
  $('input-shortcut').textContent = input || 'не назначена';
  $('input-shortcut-hint').textContent = input || 'горячая клавиша (не назначена)';
}

// ---------- Наведение и ввод ----------

const hoverEnabledInput = $<HTMLInputElement>('hover-enabled');
const hoverKeySelect = $<HTMLSelectElement>('hover-key');
const inputLangSelect = $<HTMLSelectElement>('input-lang');
const hoverWarning = $('hover-warning');
const youtubeAutoInput = $<HTMLInputElement>('youtube-auto');
const youtubeOriginalInput = $<HTMLInputElement>('youtube-original');
const youtubeWarning = $('youtube-warning');
const youtubeScaleSelect = $<HTMLSelectElement>('youtube-scale');
const cardScaleSelect = $<HTMLSelectElement>('card-scale');
const assistantModelSelect = $<HTMLSelectElement>('assistant-model');
const assistantLengthSelect = $<HTMLSelectElement>('assistant-length');
const ankiDeckInput = $<HTMLInputElement>('anki-deck');
const rubyScaleSelect = $<HTMLSelectElement>('ruby-scale');
const dictInfoBox = $('dict-info');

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
/** Сохранённая модель помощника: держится в списке, даже если сервер её сейчас не показывает. */
let savedAssistantModel = '';

function renderAssistantModels(models: readonly string[]): void {
  const ids = [...new Set([...models, ...(savedAssistantModel ? [savedAssistantModel] : [])])];
  assistantModelSelect.replaceChildren(option('', 'Та же, что для перевода'), ...ids.map((id) => option(id, id)));
  assistantModelSelect.value = savedAssistantModel;
}

/** После сохранения: service worker регистрирует content script; предупреждаем, если доступа ко всем сайтам нет. */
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

$('open-shortcuts').addEventListener('click', (e) => {
  e.preventDefault();
  void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// ---------- Сохранение ----------

async function save(auto: AutoFields, invalid: string[], permission: Promise<boolean>): Promise<void> {
  const serverUrl = normalizeServerUrl(urlInput.value);
  if (serverUrl === null) {
    showResult(false, 'Некорректный адрес сервера. Пример: http://localhost:1234/v1');
    return;
  }
  urlInput.value = serverUrl;
  batchInput.value = readBatchTokens() ? String(readBatchTokens()) : '';
  const profile = isProfileId(profileSelect.value) ? profileSelect.value : '';
  const common = {
    serverUrl,
    profile,
    targetLang: langSelect.value,
    cacheEnabled: cacheEnabled.checked,
    concurrency: currentConcurrency(),
    maxBatchTokens: readBatchTokens(),
    ...auto,
  } as const;
  const quality = {
    useContext: useContextInput.checked,
    presetGlossary: presetGlossaryInput.checked,
    labelHints: labelHintsInput.checked,
    ...(isStyleId(defaultStyleSelect.value) ? { style: defaultStyleSelect.value } : {}),
    hoverEnabled: hoverEnabledInput.checked,
    ...(isHoverKey(hoverKeySelect.value) ? { hoverKey: hoverKeySelect.value } : {}),
    inputTargetLang: inputLangSelect.value,
    youtubeAuto: youtubeAutoInput.checked,
    youtubeShowOriginal: youtubeOriginalInput.checked,
    subtitleScale: clampScale(Number(youtubeScaleSelect.value), SUBTITLE_SCALE),
    cardScale: clampScale(Number(cardScaleSelect.value), CARD_SCALE),
    assistantModel: assistantModelSelect.value,
    ...(isAnswerLength(assistantLengthSelect.value) ? { assistantLength: assistantLengthSelect.value } : {}),
    ankiDeck: ankiDeckInput.value.replace(/\s+/g, ' ').trim() || DEFAULT_SETTINGS.ankiDeck,
    rubyScale: clampScale(Number(rubyScaleSelect.value), RUBY_SCALE),
  };
  await Promise.all([
    saveSettings(modelField.hidden ? { ...common, ...quality } : { ...common, ...quality, model: modelSelect.value }),
    saveGlossaries(),
  ]);
  autoSitesInput.value = auto.autoSites.join('\n');
  neverSitesInput.value = auto.neverSites.join('\n');
  // Доступ мог прийти только что (запрос при клике): регистрация после ответа Chrome.
  await permission;
  await syncHover();

  const warnings: string[] = [];
  if (invalid.length > 0) warnings.push(`Не похоже на домен, пропущено: ${invalid.join(', ')}.`);
  const autoNeedsAccess = auto.autoSites.length > 0 || auto.autoLangs.length > 0;
  if (autoNeedsAccess && !(await permission)) {
    warnings.push('Доступ к сайтам не разрешён — автоперевод будет работать только на localhost.');
  }
  showAutoWarning(warnings.length > 0 ? warnings.join(' ') : null);
  savedLabel.hidden = false;
  setTimeout(() => (savedLabel.hidden = true), 1500);
}

checkButton.addEventListener('click', () => void check());
saveButton.addEventListener('click', () => {
  // Разрешение запрашивается прямо в обработчике клика: Chrome показывает запрос только в ответ на действие.
  const { fields, invalid } = readAuto();
  const needsAccess = fields.autoSites.length > 0 || fields.autoLangs.length > 0 || hoverEnabledInput.checked;
  // Доступ ко всем сайтам (автоперевод, наведение) или только к YouTube и встроенным плеерам (субтитры) — одним запросом.
  const origins = needsAccess ? ['<all_urls>'] : youtubeAutoInput.checked ? YOUTUBE_ORIGINS : [];
  const permission = origins.length > 0 ? chrome.permissions.request({ origins }).catch(() => false) : Promise.resolve(true);
  void save(fields, invalid, permission);
});
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void check();
});

modelSelect.addEventListener('change', updateAutoProfileLabel);
assistantModelSelect.addEventListener('change', () => (savedAssistantModel = assistantModelSelect.value));

async function init(): Promise<void> {
  const settings = await getSettings();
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
  assistantLengthSelect.value = settings.assistantLength;
  ankiDeckInput.value = settings.ankiDeck;
  rubyScaleSelect.replaceChildren(...scaleOptions(RUBY_SCALE).map((v) => option(String(v), `${v} %`)));
  rubyScaleSelect.value = String(clampScale(settings.rubyScale, RUBY_SCALE));
  void showDictionaries();
  defaultStyleSelect.replaceChildren(...STYLE_IDS.map((id) => option(id, STYLES[id].title)));
  defaultStyleSelect.value = settings.style;
  updateBatchHint();
  autoSitesInput.value = settings.autoSites.join('\n');
  neverSitesInput.value = settings.neverSites.join('\n');
  renderAutoLangs(settings.autoLangs);
  // options.html#glossary=<домен> — открыть глоссарий сайта (после поиска имён).
  const hashSite = /^#glossary=(.+)$/.exec(location.hash)?.[1];
  const site = hashSite ? normalizeHost(decodeURIComponent(hashSite)) : null;
  renderGlossary(await getGlossary());
  await fillGlossarySelect(site);
  if (site) {
    await showGlossary(site);
    $('glossary-section').scrollIntoView();
  }
  void showShortcut();
  void refreshCacheInfo();
  await check();
}

void init();
