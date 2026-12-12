import { describe, expect, it } from 'vitest';
import {
  KAZAKH_SHARE,
  LANGUAGES,
  estimateTokens,
  getLanguage,
  hasLetters,
  isAlreadyInLanguage,
  languageName,
  normalizeLangCode,
  refineCyrillicLang,
} from '../src/lang';

describe('hasLetters', () => {
  it('находит буквы любой письменности', () => {
    expect(hasLetters('Hello')).toBe(true);
    expect(hasLetters('Привет')).toBe(true);
    expect(hasLetters('日本語')).toBe(true);
  });
  it('не считает буквами числа, знаки и пробелы', () => {
    expect(hasLetters('12 345,67 — %')).toBe(false);
    expect(hasLetters('   ')).toBe(false);
    expect(hasLetters('')).toBe(false);
  });
});

describe('isAlreadyInLanguage', () => {
  it('русский: больше половины букв — кириллица', () => {
    expect(isAlreadyInLanguage('Это уже переведённый текст', 'ru')).toBe(true);
    expect(isAlreadyInLanguage('Установите Node.js 24 и npm', 'ru')).toBe(true);
    expect(isAlreadyInLanguage('Install Node.js and npm на компьютер', 'ru')).toBe(false);
    expect(isAlreadyInLanguage('English text', 'ru')).toBe(false);
  });
  it('японский — по кане, китайский — по иероглифам без каны', () => {
    expect(isAlreadyInLanguage('今日はいい天気です', 'ja')).toBe(true);
    expect(isAlreadyInLanguage('今天天气很好', 'ja')).toBe(false);
    expect(isAlreadyInLanguage('今天天气很好', 'zh')).toBe(true);
    expect(isAlreadyInLanguage('今日はいい天気です', 'zh')).toBe(false);
  });
  it('для языков на латинице не определяет', () => {
    expect(isAlreadyInLanguage('This is English', 'en')).toBe(false);
  });
  it('без букв — false', () => {
    expect(isAlreadyInLanguage('123', 'ru')).toBe(false);
  });
});

describe('estimateTokens', () => {
  it('латиница — длина / 4', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });
  // ROADMAP шаг 2: кириллица в токенизаторе Hy-MT3 дороже латиницы (было: 'я' × 400 → 100).
  it('кириллица — 0,55 токена на букву, казахский текст — 0,85', () => {
    expect(estimateTokens('я'.repeat(400))).toBe(220);
    expect(estimateTokens('қаласында '.repeat(40))).toBe(316); // 360 букв × 0,85 + 40 пробелов / 4
  });
  it('китайский и японский — по токену на символ', () => {
    expect(estimateTokens('漢'.repeat(100))).toBe(100);
    expect(estimateTokens('か'.repeat(100))).toBe(100);
  });
  it('смешанный текст', () => {
    expect(estimateTokens('漢'.repeat(10) + 'a'.repeat(40))).toBe(20);
  });
});

describe('normalizeLangCode и languageName', () => {
  it('приводит коды браузера к кодам таблицы', () => {
    expect(normalizeLangCode('en-US')).toBe('en');
    expect(normalizeLangCode('ja')).toBe('ja');
    expect(normalizeLangCode('zh-CN')).toBe('zh');
    expect(normalizeLangCode('zh-Hans')).toBe('zh');
    expect(normalizeLangCode('zh_TW')).toBe('zh-TW');
    expect(normalizeLangCode('zh-Hant-HK')).toBe('zh-TW');
    expect(normalizeLangCode('iw')).toBe('he');
    expect(normalizeLangCode('')).toBe('und');
    expect(normalizeLangCode(undefined)).toBe('und');
  });
  it('английские названия для промпта', () => {
    expect(languageName('ru')).toBe('Russian');
    expect(languageName('zh')).toBe('Chinese (Simplified)');
    expect(languageName('ja')).toBe('Japanese');
    expect(languageName('und')).toBe('the source language');
    expect(languageName('sv')).toBe('Swedish');
  });
});

// Тексты свои; доли казахских букв: KK — 10 % (без і), RU_WITH_NAME — 1,9 %.
const KK = 'Алматы қаласында көктемгі жәрмеңке ашылды. Оған облыстың барлық аудандарынан шаруалар келіп, өз өнімдерін көрсетті.';
const RU_WITH_NAME =
  'Вчера в Қарағанды открылась новая городская библиотека, и уже в первый день туда пришли сотни читателей самых разных возрастов.';
const RU = 'Это уже переведённый текст о погоде и новостях города.';
const UK = 'Сьогодні в місті відкрилася нова бібліотека, і туди прийшли сотні читачів.';

describe('казахский (кириллица)', () => {
  it('в таблице: названия из README Hy-MT3 и для JSON-профилей', () => {
    expect(getLanguage('kk')).toEqual({
      code: 'kk',
      hyName: 'Cyrillic Kazakh',
      hyZhName: '西里尔哈萨克语',
      name: 'Kazakh (Cyrillic)',
      ruName: 'Казахский (кириллица)',
    });
    expect(languageName('kk')).toBe('Kazakh (Cyrillic)');
    expect(LANGUAGES.filter((l) => l.code === 'kk')).toHaveLength(1);
  });

  it('коды браузера и <html lang>', () => {
    expect(normalizeLangCode('kk')).toBe('kk');
    expect(normalizeLangCode('kk-KZ')).toBe('kk');
    expect(normalizeLangCode('kk-Cyrl')).toBe('kk');
  });

  it('при целевом русском казахский текст не считается русским', () => {
    expect(isAlreadyInLanguage(KK, 'ru')).toBe(false);
    expect(isAlreadyInLanguage('Сәлеметсіз бе', 'ru')).toBe(false);
  });

  it('русский абзац с одним казахским названием остаётся русским', () => {
    expect(isAlreadyInLanguage(RU_WITH_NAME, 'ru')).toBe(true);
    expect(isAlreadyInLanguage(RU, 'ru')).toBe(true);
  });

  it('при целевом русском украинский тоже переводится (і — не русская буква)', () => {
    expect(isAlreadyInLanguage(UK, 'ru')).toBe(false);
  });

  it('при целевом казахском: казахский пропускается, русский — нет', () => {
    expect(isAlreadyInLanguage(KK, 'kk')).toBe(true);
    expect(isAlreadyInLanguage(RU, 'kk')).toBe(false);
    expect(isAlreadyInLanguage(RU_WITH_NAME, 'kk')).toBe(false);
    expect(isAlreadyInLanguage(UK, 'kk')).toBe(false);
    expect(isAlreadyInLanguage('Kazakhstan news', 'kk')).toBe(false);
  });

  it('порог — доля казахских букв среди кириллицы', () => {
    const ru = 'а'.repeat(97);
    expect(KAZAKH_SHARE).toBe(0.03);
    expect(isAlreadyInLanguage(ru + 'қққ', 'ru')).toBe(true); // 3 из 100 — ещё русский
    expect(isAlreadyInLanguage(ru + 'ққққ', 'ru')).toBe(false); // 4 из 101
    expect(isAlreadyInLanguage(ru + 'қққ', 'kk')).toBe(false);
    expect(isAlreadyInLanguage(ru + 'ққққ', 'kk')).toBe(true);
  });
});

describe('refineCyrillicLang', () => {
  it('ru или und над казахским текстом → kk', () => {
    expect(refineCyrillicLang('ru', KK)).toBe('kk');
    expect(refineCyrillicLang('und', KK)).toBe('kk');
    expect(refineCyrillicLang('und', 'Сәлеметсіз бе')).toBe('kk');
  });

  it('русский текст оставляет русским, украинский — украинским', () => {
    expect(refineCyrillicLang('ru', RU_WITH_NAME)).toBe('ru');
    expect(refineCyrillicLang('uk', UK)).toBe('uk');
    expect(refineCyrillicLang('und', UK)).toBe('und');
  });

  it('kk над длинным русским текстом → ru, над коротким — не трогает', () => {
    expect(refineCyrillicLang('kk', RU.repeat(6))).toBe('ru');
    expect(refineCyrillicLang('kk', 'Бас бет')).toBe('kk');
    expect(refineCyrillicLang('kk', KK)).toBe('kk');
  });

  it('другие языки не трогает', () => {
    expect(refineCyrillicLang('en', KK)).toBe('en');
    expect(refineCyrillicLang('ja', '今日はいい天気です')).toBe('ja');
  });
});
