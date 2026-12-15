import { describe, expect, it } from 'vitest';
import {
  clampConcurrency,
  hostMatches,
  normalizeHost,
  normalizeServerUrl,
  shouldAutoTranslate,
  siteOf,
  styleFor,
  withSiteStyle,
} from '../../src/shared/settings';
import { mergeGlossaries } from '../../src/shared/glossary-storage';

describe('normalizeServerUrl', () => {
  it('оставляет корректный адрес без изменений', () => {
    expect(normalizeServerUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1');
  });

  it('убирает пробелы и завершающие слэши', () => {
    expect(normalizeServerUrl('  http://localhost:1234/v1//  ')).toBe('http://localhost:1234/v1');
    expect(normalizeServerUrl('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434/v1');
  });

  it('принимает адрес без пути и https', () => {
    expect(normalizeServerUrl('http://localhost:8080/')).toBe('http://localhost:8080');
    expect(normalizeServerUrl('https://example.com/v1')).toBe('https://example.com/v1');
  });

  it('отклоняет пустую строку и мусор', () => {
    expect(normalizeServerUrl('')).toBeNull();
    expect(normalizeServerUrl('   ')).toBeNull();
    expect(normalizeServerUrl('localhost:1234')).toBeNull();
    expect(normalizeServerUrl('не адрес')).toBeNull();
  });

  it('отклоняет другие схемы, query и учётные данные', () => {
    expect(normalizeServerUrl('ftp://localhost/v1')).toBeNull();
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeServerUrl('http://localhost:1234/v1?x=1')).toBeNull();
    expect(normalizeServerUrl('http://user:pass@localhost:1234/v1')).toBeNull();
  });
});

describe('normalizeHost', () => {
  it('домен из адреса, с www и звёздочкой', () => {
    expect(normalizeHost('reddit.com')).toBe('reddit.com');
    expect(normalizeHost('  https://www.Reddit.com/r/rust?x=1 ')).toBe('reddit.com');
    expect(normalizeHost('*.example.org')).toBe('example.org');
    expect(normalizeHost('localhost:8080')).toBe('localhost');
    expect(normalizeHost('пример.рф')).toBe('xn--e1afmkfd.xn--p1ai');
  });

  it('мусор отклоняется', () => {
    expect(normalizeHost('')).toBeNull();
    expect(normalizeHost('not a domain')).toBeNull();
    expect(normalizeHost('http://')).toBeNull();
  });
});

describe('hostMatches и siteOf', () => {
  it('домен и его поддомены, но не похожие имена', () => {
    expect(hostMatches('https://old.reddit.com/r/x', ['reddit.com'])).toBe(true);
    expect(hostMatches('https://reddit.com/', ['reddit.com'])).toBe(true);
    expect(hostMatches('https://notreddit.com/', ['reddit.com'])).toBe(false);
    expect(hostMatches('chrome://extensions', ['extensions'])).toBe(false);
  });

  it('siteOf — домен страницы без www, только http(s)', () => {
    expect(siteOf('https://www.example.com/a')).toBe('example.com');
    expect(siteOf('chrome://newtab/')).toBeNull();
    expect(siteOf(undefined)).toBeNull();
  });
});

describe('shouldAutoTranslate', () => {
  const none = { autoSites: [], autoLangs: [], neverSites: [] };
  const lang = (code: string) => async () => code;
  const noLang = async (): Promise<string> => {
    throw new Error('язык не должен определяться');
  };

  it('выключено, пока списки пусты', async () => {
    expect(await shouldAutoTranslate('https://reddit.com/', none, noLang)).toBe(false);
  });

  it('сайт из списка — без определения языка', async () => {
    expect(await shouldAutoTranslate('https://www.reddit.com/', { ...none, autoSites: ['reddit.com'] }, noLang)).toBe(true);
  });

  it('по языку страницы', async () => {
    const settings = { ...none, autoLangs: ['ja', 'zh'] };
    expect(await shouldAutoTranslate('https://news.example.jp/', settings, lang('ja'))).toBe(true);
    expect(await shouldAutoTranslate('https://news.example.com/', settings, lang('en'))).toBe(false);
  });

  it('«Не переводить» сильнее обоих списков', async () => {
    const settings = { autoSites: ['github.com'], autoLangs: ['en'], neverSites: ['github.com'] };
    expect(await shouldAutoTranslate('https://gist.github.com/', settings, noLang)).toBe(false);
  });

  it('служебные страницы не переводятся', async () => {
    expect(await shouldAutoTranslate('chrome://settings/', { ...none, autoLangs: ['en'] }, noLang)).toBe(false);
  });
});

describe('clampConcurrency', () => {
  it('держит число параллельных запросов в пределах 1–4', () => {
    expect(clampConcurrency(2)).toBe(2);
    expect(clampConcurrency(0)).toBe(1);
    expect(clampConcurrency(9)).toBe(4);
    expect(clampConcurrency(2.6)).toBe(3);
    expect(clampConcurrency(Number.NaN)).toBe(1);
    expect(clampConcurrency('3')).toBe(1);
    expect(clampConcurrency(undefined)).toBe(1);
  });
});

describe('стиль перевода для сайта (ROADMAP шаг 3)', () => {
  const settings = { style: 'normal' as const, siteStyles: { 'ranobe.example': 'literary' as const, 'docs.example': 'precise' as const } };

  it('выбранный для сайта, иначе общий', () => {
    expect(styleFor('https://ranobe.example/book/1', settings)).toBe('literary');
    expect(styleFor('https://www.docs.example/guide', settings)).toBe('precise');
    expect(styleFor('https://news.example/', settings)).toBe('normal');
    expect(styleFor('https://news.example/', { ...settings, style: 'precise' })).toBe('precise');
    expect(styleFor(undefined, settings)).toBe('normal');
    expect(styleFor('chrome://newtab/', settings)).toBe('normal');
  });

  it('ключи прототипа и мусор в хранилище не ломают выбор', () => {
    expect(styleFor('https://constructor/', settings)).toBe('normal');
    expect(styleFor('https://bad.example/', { style: 'normal', siteStyles: { 'bad.example': 'x' as never } })).toBe('normal');
  });

  it('withSiteStyle: стиль, совпадающий с общим, не хранится', () => {
    expect(withSiteStyle(settings, 'ranobe.example', 'normal')).toEqual({ 'docs.example': 'precise' });
    expect(withSiteStyle(settings, 'new.example', 'literary')).toEqual({ ...settings.siteStyles, 'new.example': 'literary' });
  });
});

describe('глоссарий сайта вместе с общим', () => {
  it('при совпадении термина побеждает сайт, остальные термины общего остаются', () => {
    expect(
      mergeGlossaries(
        [
          { source: 'API', target: 'API' },
          { source: 'Mara', target: 'Мэра' },
        ],
        [{ source: 'mara', target: 'Мара' }],
      ),
    ).toEqual([
      { source: 'API', target: 'API' },
      { source: 'mara', target: 'Мара' },
    ]);
  });
});

describe('настройки шага 4', () => {
  it('наведение выключено, клавиша Alt, ввод — на английский', async () => {
    const { DEFAULT_SETTINGS, isHoverKey } = await import('../../src/shared/settings');
    expect(DEFAULT_SETTINGS).toMatchObject({ hoverEnabled: false, hoverKey: 'Alt', inputTargetLang: 'en' });
    expect(['Alt', 'Control', 'Shift'].every(isHoverKey)).toBe(true);
    expect(isHoverKey('Meta')).toBe(false);
  });
});

describe('настройки шага 8', () => {
  it('встроенный глоссарий и оригинал у кнопок включены по умолчанию', async () => {
    const { DEFAULT_SETTINGS, presetLang } = await import('../../src/shared/settings');
    expect(DEFAULT_SETTINGS.presetGlossary).toBe(true);
    expect(DEFAULT_SETTINGS.labelHints).toBe(true);
    expect(presetLang({ presetGlossary: true }, 'ru')).toBe('ru');
    expect(presetLang({ presetGlossary: false }, 'ru')).toBeNull();
  });
});
