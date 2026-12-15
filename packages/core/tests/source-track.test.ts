/** Выбор дорожки для перевода: оригинал вместо перевода YouTube (доработка ROADMAP шага 5). */
import { describe, expect, it } from 'vitest';
import { chooseSourceTrack, isTranslatedTrack, spokenLanguage, trackOfUrl, trackUrl, type CaptionTrack } from '../src/subtitles';

const enAsr: CaptionTrack = { lang: 'en', kind: 'asr', variant: 'unified' };
const ruAsr: CaptionTrack = { lang: 'ru', kind: 'asr', variant: 'timing-optimized' };
const esAsr: CaptionTrack = { lang: 'es', kind: 'asr', variant: 'timing-optimized' };
const enManual: CaptionTrack = { lang: 'en', kind: '', variant: '' };
const ruManual: CaptionTrack = { lang: 'ru', kind: '', variant: '' };

describe('выбор дорожки', () => {
  it('перевод YouTube — автоматическая дорожка не на языке речи', () => {
    expect(isTranslatedTrack(ruAsr)).toBe(true);
    expect(isTranslatedTrack(enAsr)).toBe(false);
    expect(isTranslatedTrack({ lang: 'en', kind: 'asr', variant: '' })).toBe(false);
    expect(isTranslatedTrack(enManual)).toBe(false);
  });

  it('язык речи — по автоматической дорожке-оригиналу', () => {
    expect(spokenLanguage([ruAsr, esAsr, enAsr])).toBe('en');
    expect(spokenLanguage([enManual])).toBe('');
  });

  it('плеер выбрал русскую автоматическую (интерфейс на русском) — берём английский оригинал', () => {
    expect(chooseSourceTrack(ruAsr, [enAsr, ruAsr, esAsr], 'ru')).toBe(enAsr);
  });

  it('есть ручные субтитры на языке речи — они лучше автоматических', () => {
    expect(chooseSourceTrack(ruAsr, [enAsr, ruAsr, enManual], 'ru')).toBe(enManual);
  });

  it('ручные русские на английском видео — берём английские', () => {
    expect(chooseSourceTrack(ruManual, [enAsr, ruManual, enManual], 'ru')).toBe(enManual);
  });

  it('пойманная дорожка — уже оригинал не на целевом языке: она и остаётся', () => {
    expect(chooseSourceTrack(enManual, [enAsr, ruAsr, enManual], 'ru')).toBe(enManual);
    expect(chooseSourceTrack(enAsr, [enAsr, ruAsr], 'ru')).toBe(enAsr);
  });

  it('видео на русском — оригинал русский (расширение скажет «уже на языке перевода»)', () => {
    const ruOriginal: CaptionTrack = { lang: 'ru', kind: 'asr', variant: 'unified' };
    expect(chooseSourceTrack(ruOriginal, [ruOriginal, { lang: 'en', kind: 'asr', variant: 'timing-optimized' }], 'ru')).toBe(ruOriginal);
  });

  it('оригинал с variant=gemini (встроенный плеер, 2026) — не перевод; его и берём вместо русского', () => {
    const enGemini: CaptionTrack = { lang: 'en', kind: 'asr', variant: 'gemini' };
    expect(isTranslatedTrack(enGemini)).toBe(false);
    expect(spokenLanguage([ruAsr, enGemini, esAsr])).toBe('en');
    expect(chooseSourceTrack(ruAsr, [enGemini, ruAsr, esAsr], 'ru')).toBe(enGemini);
  });

  it('списка дорожек нет — пойманная', () => {
    expect(chooseSourceTrack(ruAsr, [], 'ru')).toBe(ruAsr);
  });
});

describe('адрес дорожки', () => {
  const url =
    'https://www.youtube.com/api/timedtext?v=vid&caps=asr&kind=asr&lang=ru&variant=timing-optimized&name=X&potc=1&pot=TOKEN&fmt=json3&tlang=de&c=WEB';

  it('из адреса запроса плеера', () => {
    expect(trackOfUrl(url)).toEqual(ruAsr);
    expect(trackOfUrl('/api/timedtext?v=x&lang=en')).toEqual(enManual);
  });

  it('другая дорожка: язык, вид, variant; токен и формат те же, без автоперевода', () => {
    const asr = new URL(trackUrl(url, enAsr));
    expect(asr.searchParams.get('lang')).toBe('en');
    expect(asr.searchParams.get('kind')).toBe('asr');
    expect(asr.searchParams.get('variant')).toBe('unified');
    expect(asr.searchParams.get('pot')).toBe('TOKEN');
    expect(asr.searchParams.get('fmt')).toBe('json3');
    expect(asr.searchParams.get('v')).toBe('vid');
    expect(asr.searchParams.has('tlang')).toBe(false);
    expect(asr.searchParams.has('name')).toBe(false);

    const manual = new URL(trackUrl(url, enManual));
    expect(manual.searchParams.has('kind')).toBe(false);
    expect(manual.searchParams.has('variant')).toBe(false);
    expect(manual.searchParams.get('lang')).toBe('en');
  });
});
