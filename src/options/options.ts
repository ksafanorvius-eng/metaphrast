import {
  cleanGlossary,
  getGlossary,
  glossaryFromCsv,
  glossaryToCsv,
  saveGlossary,
  type GlossaryEntry,
} from '../shared/glossary';
import { LANGUAGES } from '../shared/lang';
import { sendToBackground } from '../shared/messages';
import { MIN_BATCH_TOKENS, PROFILES, batchTokensLimit, isProfileId, resolveProfile } from '../shared/profiles';
import {
  clampConcurrency,
  getSettings,
  normalizeHost,
  normalizeServerUrl,
  saveSettings,
  type Settings,
} from '../shared/settings';
import type { ConnectionStatus } from '../shared/types';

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

function updateBatchHint(): void {
  const profile = currentProfile();
  const limit = batchTokensLimit(profile, currentConcurrency());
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
  return Math.min(batchTokensLimit(currentProfile(), currentConcurrency()), Math.max(MIN_BATCH_TOKENS, value));
}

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

function addGlossaryRow(entry: GlossaryEntry = { source: '', target: '' }, focus = false): void {
  const row = document.createElement('div');
  row.className = 'g-row';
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
  row.append(source, arrow, target, remove);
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
  link.download = 'lm-translate-glossary.csv';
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

// ---------- Горячая клавиша ----------

async function showShortcut(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'translate-page')?.shortcut;
  $('shortcut').textContent = shortcut || 'не назначена';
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
  const glossary = readGlossary();
  await Promise.all([
    saveSettings(modelField.hidden ? common : { ...common, model: modelSelect.value }),
    saveGlossary(glossary),
  ]);
  autoSitesInput.value = auto.autoSites.join('\n');
  neverSitesInput.value = auto.neverSites.join('\n');
  renderGlossary(glossary);

  const warnings: string[] = [];
  if (invalid.length > 0) warnings.push(`Не похоже на домен, пропущено: ${invalid.join(', ')}.`);
  if (!(await permission)) {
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
  const needsAccess = fields.autoSites.length > 0 || fields.autoLangs.length > 0;
  const permission = needsAccess
    ? chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => false)
    : Promise.resolve(true);
  void save(fields, invalid, permission);
});
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void check();
});

modelSelect.addEventListener('change', updateAutoProfileLabel);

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
  updateBatchHint();
  autoSitesInput.value = settings.autoSites.join('\n');
  neverSitesInput.value = settings.neverSites.join('\n');
  renderAutoLangs(settings.autoLangs);
  renderGlossary(await getGlossary());
  void showShortcut();
  void refreshCacheInfo();
  await check();
}

void init();
