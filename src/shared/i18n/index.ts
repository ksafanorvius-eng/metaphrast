/**
 * Язык интерфейса (ROADMAP шаг 11, часть В): русский и английский.
 *
 * Словари — модули TS (ru.ts, en.ts), а не _locales/messages.json: компилятор проверяет, что в обоих языках
 * одни и те же ключи и параметры, и язык можно выбрать в настройках, а не только языком браузера.
 * _locales нужен только манифесту (название, описание, горячие клавиши).
 *
 * Строка со значением — `t('key')`, строка с параметрами — функция в словаре: `t('key', n)`.
 * HTML: `data-i18n="key"` — текст элемента, `data-i18n-title`, `-placeholder`, `-aria-label` — атрибуты
 * (applyI18n). Русский текст остаётся и в HTML — тест сверяет его со словарём.
 */
import { getLanguage, normalizeLangCode, type Language, type ModelProfile, type StyleId } from '@metaphrast/core';
import { en } from './en';
import { ru, type Messages } from './ru';

export type UiLanguage = 'ru' | 'en';
export type UiLanguageSetting = 'auto' | UiLanguage;
export type MessageKey = keyof Messages;

const DICTIONARIES: Record<UiLanguage, Messages> = { ru, en };

export function isUiLanguageSetting(value: unknown): value is UiLanguageSetting {
  return value === 'auto' || value === 'ru' || value === 'en';
}

/** Язык браузера; вне браузера (unit-тесты, Node) — русский, как раньше. */
export function browserLanguage(): string {
  try {
    return chrome.i18n.getUILanguage() || 'ru';
  } catch {
    return 'ru';
  }
}

/** Язык интерфейса для языка браузера: русский — для русского, белорусского и казахского, иначе английский. */
export function uiLanguageFor(browserLang: string): UiLanguage {
  const primary = browserLang.toLowerCase().split(/[-_]/)[0];
  return primary === 'ru' || primary === 'be' || primary === 'kk' ? 'ru' : 'en';
}

/** Выбор из настроек. «Авто» не запоминается, а каждый раз спрашивается у браузера — это дёшево. */
let setting: UiLanguageSetting = 'auto';

export function uiLanguage(): UiLanguage {
  return setting === 'auto' ? uiLanguageFor(browserLanguage()) : setting;
}

/** Выбор из настроек: 'auto' — по языку браузера. */
export function setUiLanguage(value: UiLanguageSetting): void {
  setting = value;
}

/**
 * Язык из настроек (chrome.storage.sync, ключ uiLanguage). Страницы вызывают до первого показа текста;
 * без chrome.storage (тесты) остаётся язык браузера.
 */
export async function initI18n(): Promise<UiLanguage> {
  try {
    const { uiLanguage: stored } = await chrome.storage.sync.get('uiLanguage');
    setUiLanguage(isUiLanguageSetting(stored) ? stored : 'auto');
  } catch {
    // нет chrome.storage
  }
  return uiLanguage();
}

type Args<K extends MessageKey> = Messages[K] extends (...args: infer A) => string ? A : [];

export function t<K extends MessageKey>(key: K, ...args: Args<K>): string {
  const message = DICTIONARIES[uiLanguage()][key] as string | ((...a: unknown[]) => string);
  return typeof message === 'function' ? message(...args) : message;
}

/** Есть ли такой ключ-строка (для data-i18n из HTML). */
export function isTextKey(key: string): key is MessageKey {
  return Object.hasOwn(ru, key) && typeof ru[key as MessageKey] === 'string';
}

const ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'data-empty'] as const;

/** Тексты страницы расширения из словаря текущего языка. */
export function applyI18n(root: ParentNode = document): void {
  const text = (key: string | undefined): string | null => {
    if (!key || !isTextKey(key)) {
      console.warn('[Metaphrast] Нет строки интерфейса:', key);
      return null;
    }
    return DICTIONARIES[uiLanguage()][key] as string;
  };
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const value = text(el.dataset['i18n']);
    if (value !== null) el.textContent = value;
  }
  for (const attr of ATTRIBUTES) {
    for (const el of root.querySelectorAll<HTMLElement>(`[data-i18n-${attr}]`)) {
      const value = text(el.getAttribute(`data-i18n-${attr}`) ?? undefined);
      if (value !== null) el.setAttribute(attr, value);
    }
  }
  if (root === document) document.documentElement.lang = uiLanguage();
}

/** Название стиля перевода. */
export function styleLabel(id: StyleId): string {
  return t(`style_${id}`);
}

/** Название профиля модели: у Hy-MT3 — как есть, у остальных — на языке интерфейса. */
export function profileLabel(profile: Pick<ModelProfile, 'id' | 'title'>): string {
  if (profile.id === 'general') return t('profile_general');
  if (profile.id === 'sherkala') return t('profile_sherkala');
  if (profile.id === 'kazllm') return t('profile_kazllm');
  return profile.title;
}

/** Название языка на языке интерфейса. */
export function languageLabel(lang: Language | string): string {
  const info = typeof lang === 'string' ? getLanguage(lang) : lang;
  if (!info) return typeof lang === 'string' ? lang : lang.code;
  return uiLanguage() === 'ru' ? info.ruName : info.name;
}

/** Язык перевода по умолчанию: язык браузера, если он есть в списке, иначе английский. */
export function defaultTargetLang(browserLang = browserLanguage()): string {
  const code = normalizeLangCode(browserLang);
  return getLanguage(code) ? code : 'en';
}
