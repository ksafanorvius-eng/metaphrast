import { isStyleId, type AnswerLength, type ProfileId, type StyleId } from '@metaphrast/core';
import { defaultTargetLang, type UiLanguageSetting } from './i18n';

/** Настройки пользователя в chrome.storage.sync. */
export interface Settings {
  /** Базовый адрес OpenAI-совместимого API, без завершающего слэша. */
  serverUrl: string;
  /** Выбранная модель; пустая строка — «первая из /v1/models». */
  model: string;
  /** Код целевого языка из shared/lang.ts. */
  targetLang: string;
  /** Ручной выбор профиля; пустая строка — авто по имени модели. */
  profile: ProfileId | '';
  /** Кэш переводов в IndexedDB. */
  cacheEnabled: boolean;
  /** Режим отображения: замена текста или «оригинал + перевод». */
  displayMode: DisplayMode;
  /** Сайты для автоперевода (домены; поддомены тоже подходят). */
  autoSites: string[];
  /** Исходные языки для автоперевода (коды из shared/lang.ts). */
  autoLangs: string[];
  /** Сайты, которые никогда не переводятся автоматически. Ручной перевод на них работает. */
  neverSites: string[];
  /** Сколько пачек переводится одновременно (1–4). */
  concurrency: number;
  /** Размер пачки в токенах; 0 — из профиля модели. */
  maxBatchTokens: number;
  /** Передавать модели 1–2 предыдущих абзаца как контекст (ROADMAP шаг 3). */
  useContext: boolean;
  /** Стиль перевода для сайтов, которым его не выбирали. */
  style: StyleId;
  /** Стиль, выбранный для сайта в popup: домен → стиль. */
  siteStyles: Record<string, StyleId>;
  /** Перевод абзаца при наведении с зажатой клавишей (ROADMAP шаг 4). */
  hoverEnabled: boolean;
  /** Клавиша для перевода при наведении. */
  hoverKey: HoverKey;
  /** На какой язык переводить текст в поле ввода (горячая клавиша translate-input). */
  inputTargetLang: string;
  /** Переводить субтитры YouTube на всех видео автоматически (ROADMAP шаг 5). */
  youtubeAuto: boolean;
  /** Показывать строку оригинала над переводом субтитров. */
  youtubeShowOriginal: boolean;
  /** Масштаб субтитров YouTube, % (SUBTITLE_SCALE). */
  subtitleScale: number;
  /** Масштаб карточки перевода выделенного текста, % (CARD_SCALE). */
  cardScale: number;
  /** Модель помощника в боковой панели (ROADMAP шаг 6); пусто — та же, что для перевода. */
  assistantModel: string;
  /** Длина ответа помощника. */
  assistantLength: AnswerLength;
  /** Колода Anki для экспорта «Моих слов» (ROADMAP шаг 7). */
  ankiDeck: string;
  /** Размер фуриганы и пиньиня, % от текста (RUBY_SCALE). */
  rubyScale: number;
  /** Встроенный глоссарий «ИИ и разработка» (ROADMAP шаг 8), пока только для перевода на русский. */
  presetGlossary: boolean;
  /** Оригинал в скобках рядом с переведёнными названиями кнопок и меню: «Настройки (Settings)». */
  labelHints: boolean;
  /** Язык интерфейса (ROADMAP шаг 11): auto — по языку браузера. */
  uiLanguage: UiLanguageSetting;
}

/** Клавиша-модификатор для наведения — значения KeyboardEvent.key. */
export type HoverKey = 'Alt' | 'Control' | 'Shift';

export function isHoverKey(value: unknown): value is HoverKey {
  return value === 'Alt' || value === 'Control' || value === 'Shift';
}

export type DisplayMode = 'replace' | 'dual';

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'replace' || value === 'dual';
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  serverUrl: 'http://localhost:1234/v1',
  model: '',
  targetLang: 'ru',
  profile: '',
  cacheEnabled: true,
  displayMode: 'replace',
  autoSites: [],
  autoLangs: [],
  neverSites: [],
  // 2, а не 1 из SPEC: замеры этапа 5 — в 1,6–1,7 раза быстрее, контекст 8192 выдерживает (docs/benchmark.md).
  concurrency: 2,
  maxBatchTokens: 0,
  // Замер шага 3: с контекстом меньше ошибок рода и обращений в начале пачки, время то же (docs/benchmark.md).
  useContext: true,
  style: 'normal',
  siteStyles: {},
  // Выключено: наведению нужен content script на всех страницах, а значит доступ ко всем сайтам.
  hoverEnabled: false,
  hoverKey: 'Alt',
  inputTargetLang: 'en',
  // Выключено: нужен доступ к youtube.com и скрипт перехвата на каждой странице YouTube.
  youtubeAuto: false,
  youtubeShowOriginal: true,
  subtitleScale: 100,
  cardScale: 100,
  // Пусто: Hy-MT3-7B справляется с пересказом и вопросами, а вторая модель в 16 ГБ — переключение (шаг 6).
  assistantModel: '',
  assistantLength: 'short',
  ankiDeck: 'Metaphrast',
  rubyScale: 50,
  // Замер шага 8: без глоссария термины курса переводятся по-разному, а Claude становится «Клодом».
  presetGlossary: true,
  // Курсы и справка ссылаются на кнопки английского интерфейса: без оригинала их не найти на экране.
  labelHints: true,
  uiLanguage: 'auto',
};

/** Язык для встроенного глоссария: язык перевода, если глоссарий включён, иначе null. */
export function presetLang(settings: Pick<Settings, 'presetGlossary'>, targetLang: string): string | null {
  return settings.presetGlossary ? targetLang : null;
}

export function isAnswerLength(value: unknown): value is AnswerLength {
  return value === 'short' || value === 'detailed';
}

// ---------- Масштаб текста ----------

export interface ScaleRange {
  min: number;
  max: number;
  step: number;
}

/** Субтитры: 50–200 %, шаг 10 %. */
export const SUBTITLE_SCALE: Readonly<ScaleRange> = { min: 50, max: 200, step: 10 };
/** Карточка выделенного текста: 80–200 %, шаг 10 %. */
export const CARD_SCALE: Readonly<ScaleRange> = { min: 80, max: 200, step: 10 };
/** Размер фуриганы и пиньиня над иероглифами, % от текста. */
export const RUBY_SCALE: Readonly<ScaleRange> = { min: 40, max: 80, step: 10 };

/** Масштаб в процентах в пределах диапазона, кратный шагу; не число — 100 %. */
export function clampScale(value: unknown, range: ScaleRange): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 100;
  const stepped = Math.round(n / range.step) * range.step;
  return Math.min(range.max, Math.max(range.min, stepped));
}

/** Масштаб на шаг больше (direction 1) или меньше (-1). */
export function stepScale(value: unknown, direction: 1 | -1, range: ScaleRange): number {
  return clampScale(clampScale(value, range) + direction * range.step, range);
}

/** Все значения диапазона — для списков в настройках. */
export function scaleOptions(range: ScaleRange): number[] {
  const values: number[] = [];
  for (let v = range.min; v <= range.max; v += range.step) values.push(v);
  return values;
}

export const MAX_CONCURRENCY = 4;

/** Число параллельных запросов в допустимых пределах 1–4. */
export function clampConcurrency(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 1;
  return Math.min(MAX_CONCURRENCY, Math.max(1, n));
}

/**
 * Приводит адрес сервера к виду `http(s)://host[:port]/path` без завершающего слэша.
 * Возвращает null, если адрес некорректен.
 */
export function normalizeServerUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.search || url.hash || url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;
}

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS));
  // Язык перевода, пока его не выбирали, — язык браузера (у русского браузера — русский, как раньше).
  return { ...DEFAULT_SETTINGS, targetLang: defaultTargetLang(), ...(stored as Partial<Settings>) };
}

// ---------- Сайты ----------

/**
 * Домен из того, что ввёл пользователь: `reddit.com`, `https://www.reddit.com/r/x`, `*.reddit.com`.
 * Начальное `www.` отбрасывается, чтобы запись подходила и к другим поддоменам. null — не домен.
 */
export function normalizeHost(input: string): string | null {
  let text = input.trim().toLowerCase();
  if (!text) return null;
  text = text.replace(/^\*\./, '');
  let host: string;
  try {
    host = new URL(/^[a-z][a-z\d+.-]*:\/\//.test(text) ? text : `http://${text}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!host || !/^[\p{L}\p{N}.-]+$/u.test(host) || host.startsWith('.') || host.includes('..')) return null;
  return host;
}

/** Адрес страницы относится к одному из сайтов списка (сам домен или поддомен). */
export function hostMatches(url: string, sites: readonly string[]): boolean {
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    host = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

/** Домен страницы для списков сайтов; null — не http(s). */
export function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return normalizeHost(parsed.hostname);
  } catch {
    return null;
  }
}

// ---------- Стиль ----------

type StyleSettings = Pick<Settings, 'style' | 'siteStyles'>;

/** Стиль перевода для страницы: выбранный для её сайта, иначе общий. */
export function styleFor(url: string | undefined, settings: StyleSettings): StyleId {
  const site = siteOf(url);
  const chosen = site ? settings.siteStyles[site] : undefined;
  if (isStyleId(chosen) && Object.hasOwn(settings.siteStyles, site!)) return chosen;
  return isStyleId(settings.style) ? settings.style : 'normal';
}

/** Новый список стилей сайтов: стиль, совпадающий с общим, не хранится. */
export function withSiteStyle(settings: StyleSettings, site: string, style: StyleId): Record<string, StyleId> {
  const rest = Object.fromEntries(Object.entries(settings.siteStyles).filter(([host]) => host !== site));
  return style === settings.style ? rest : { ...rest, [site]: style };
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  await chrome.storage.sync.set(patch);
}

// ---------- Автоперевод ----------

type AutoSettings = Pick<Settings, 'autoSites' | 'autoLangs' | 'neverSites'>;

export function autoTranslateEnabled(settings: AutoSettings): boolean {
  return settings.autoSites.length > 0 || settings.autoLangs.length > 0;
}

/**
 * Переводить ли загруженную страницу автоматически: сайт из списка автоперевода или язык страницы
 * из списка языков — и сайта нет в списке «Не переводить». Язык определяется, только если он нужен.
 */
export async function shouldAutoTranslate(
  url: string,
  settings: AutoSettings,
  pageLang: () => Promise<string>,
): Promise<boolean> {
  if (!autoTranslateEnabled(settings) || siteOf(url) === null) return false;
  if (hostMatches(url, settings.neverSites)) return false;
  if (hostMatches(url, settings.autoSites)) return true;
  if (settings.autoLangs.length === 0) return false;
  return settings.autoLangs.includes(await pageLang());
}
