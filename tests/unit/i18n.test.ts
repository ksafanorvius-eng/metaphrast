// @vitest-environment jsdom
/**
 * Язык интерфейса (ROADMAP шаг 11, часть В): словари ru/en совпадают по ключам и параметрам, тексты HTML-страниц
 * совпадают со словарём, в английском словаре нет кириллицы.
 */
import optionsHtml from '../../src/options/options.html?raw';
import popupHtml from '../../src/popup/popup.html?raw';
import sidepanelHtml from '../../src/sidepanel/sidepanel.html?raw';
import { afterEach, describe, expect, it } from 'vitest';
import { en } from '../../src/shared/i18n/en';
import { ru } from '../../src/shared/i18n/ru';
import {
  applyI18n,
  defaultTargetLang,
  isTextKey,
  languageLabel,
  setUiLanguage,
  t,
  uiLanguage,
  uiLanguageFor,
} from '../../src/shared/i18n';

const CYRILLIC = /[А-Яа-яЁё]/;
const PAGES: Record<string, string> = { popup: popupHtml, sidepanel: sidepanelHtml, options: optionsHtml };
const ATTRS = ['title', 'placeholder', 'aria-label', 'data-empty'];

/** Значение строки словаря; у строк с параметрами — с подставленными примерами. */
function sample(value: unknown): string {
  if (typeof value === 'string') return value;
  const fn = value as (...args: unknown[]) => string;
  // new String('7') годится и как число (n % 10), и как строка (toLowerCase).
  return fn(...Array.from({ length: fn.length }, () => new String('7')));
}

afterEach(() => setUiLanguage('ru'));

describe('словари', () => {
  it('одинаковые ключи; у строк с параметрами — одинаковое число параметров', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
    for (const [key, value] of Object.entries(ru)) {
      const other = (en as Record<string, unknown>)[key];
      expect(typeof other, key).toBe(typeof value);
      if (typeof value === 'function') expect((other as () => string).length, key).toBe(value.length);
    }
  });

  it('в английском словаре нет кириллицы', () => {
    for (const [key, value] of Object.entries(en)) expect(sample(value), key).not.toMatch(CYRILLIC);
  });

  it('пустых строк нет', () => {
    for (const dict of [ru, en]) for (const [key, value] of Object.entries(dict)) expect(sample(value).trim(), key).not.toBe('');
  });
});

describe('t и выбор языка', () => {
  it('язык интерфейса по языку браузера: русский — для ru, be, kk, иначе английский', () => {
    expect(uiLanguageFor('ru')).toBe('ru');
    expect(uiLanguageFor('ru-RU')).toBe('ru');
    expect(uiLanguageFor('kk')).toBe('ru');
    expect(uiLanguageFor('be-BY')).toBe('ru');
    expect(uiLanguageFor('en-US')).toBe('en');
    expect(uiLanguageFor('de')).toBe('en');
  });

  it('строки с параметрами и переключение языка', () => {
    setUiLanguage('ru');
    expect(t('p_subs_progress', 3, 40)).toBe('Субтитры: переведено 3 из 40');
    expect(t('p_blocks', 21)).toBe('блок');
    setUiLanguage('en');
    expect(uiLanguage()).toBe('en');
    expect(t('p_subs_progress', 3, 40)).toBe('Subtitles: 3 of 40 translated');
    expect(t('p_blocks', 1)).toBe('block');
    expect(t('p_blocks', 2)).toBe('blocks');
  });

  it('названия языков — на языке интерфейса', () => {
    setUiLanguage('ru');
    expect(languageLabel('ja')).toBe('Японский');
    setUiLanguage('en');
    expect(languageLabel('ja')).toBe('Japanese');
    expect(languageLabel('xx')).toBe('xx');
  });

  it('язык перевода по умолчанию — язык браузера, если он есть в списке', () => {
    expect(defaultTargetLang('ru')).toBe('ru');
    expect(defaultTargetLang('de-DE')).toBe('de');
    expect(defaultTargetLang('zh-TW')).toBe('zh-TW');
    expect(defaultTargetLang('en-US')).toBe('en');
    expect(defaultTargetLang('xx')).toBe('en');
  });
});

describe('HTML-страницы', () => {
  for (const [name, html] of Object.entries(PAGES)) {
    describe(name, () => {
      const doc = new DOMParser().parseFromString(html, 'text/html');

      it('у каждого data-i18n есть строка в словаре, а русский текст в HTML совпадает со словарём', () => {
        const nodes = [...doc.querySelectorAll<HTMLElement>('[data-i18n]')];
        expect(nodes.length).toBeGreaterThan(5);
        for (const el of nodes) {
          const key = el.dataset['i18n']!;
          expect(isTextKey(key), key).toBe(true);
          expect(el.textContent!.replace(/\s+/g, ' ').trim(), key).toBe(ru[key as keyof typeof ru]);
        }
        for (const attr of ATTRS) {
          for (const el of doc.querySelectorAll(`[data-i18n-${attr}]`)) {
            const key = el.getAttribute(`data-i18n-${attr}`)!;
            expect(isTextKey(key), key).toBe(true);
            expect(el.getAttribute(attr), key).toBe(ru[key as keyof typeof ru]);
          }
        }
      });

      it('русский текст без ключа не остался (кроме названий языков в списке)', () => {
        const left: string[] = [];
        const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement!;
          if (!CYRILLIC.test(node.nodeValue ?? '') || parent.closest('script, style')) continue;
          if (parent.closest('[data-i18n]') || parent.closest('option[value="ru"]')) continue;
          left.push(node.nodeValue!.trim());
        }
        for (const el of doc.body.querySelectorAll('*')) {
          for (const attr of ATTRS) {
            const value = el.getAttribute(attr);
            if (value && CYRILLIC.test(value) && !el.hasAttribute(`data-i18n-${attr}`)) left.push(`${attr}="${value}"`);
          }
        }
        expect(left).toEqual([]);
      });

      it('applyI18n по-английски не оставляет кириллицы', () => {
        setUiLanguage('en');
        const copy = doc.cloneNode(true) as Document;
        applyI18n(copy);
        copy.querySelectorAll('script, style, option[value="ru"]').forEach((el) => el.remove());
        expect(copy.body.textContent).not.toMatch(CYRILLIC);
        expect(copy.title).not.toMatch(CYRILLIC);
        for (const attr of ATTRS) {
          for (const el of copy.querySelectorAll(`[${attr}]`)) expect(el.getAttribute(attr), attr).not.toMatch(CYRILLIC);
        }
      });
    });
  }
});
