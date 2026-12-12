import { describe, expect, it } from 'vitest';
import { estimateTokens, hasLetters, isAlreadyInLanguage, languageName, normalizeLangCode } from '../../src/shared/lang';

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
  it('латиница и кириллица — длина / 4', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    expect(estimateTokens('я'.repeat(400))).toBe(100);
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
