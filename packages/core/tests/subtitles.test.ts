import { describe, expect, it } from 'vitest';
import {
  SENTENCE_MAX_CHARS,
  buildSentences,
  parseJson3,
  parseTimedtextUrl,
  sentenceAt,
  trackSignature,
  withoutTlang,
} from '../src/subtitles';

const manual = {
  events: [
    { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'My name is Mara Quill,' }] },
    { tStartMs: 2000, dDurationMs: 2500, segs: [{ utf8: 'and I kept\nthe harbor ledgers.' }] },
    { tStartMs: 5000, dDurationMs: 1500, segs: [{ utf8: '\n' }] },
    { tStartMs: 7000, dDurationMs: 2000, segs: [{ utf8: '"You are tired," he said.' }] },
  ],
};

/** Автоматические субтитры: слова со смещениями, события-переносы aAppend, «бегущая строка». */
const asr = {
  events: [
    { tStartMs: 0, dDurationMs: 9000, segs: [] },
    { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'the' }, { utf8: ' lighthouse', tOffsetMs: 300 }, { utf8: ' was', tOffsetMs: 900 }] },
    { tStartMs: 2500, dDurationMs: 3000, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 2500, dDurationMs: 3000, segs: [{ utf8: 'dark' }, { utf8: ' tonight', tOffsetMs: 400 }] },
    { tStartMs: 7000, dDurationMs: 2000, segs: [{ utf8: 'nobody' }, { utf8: ' came', tOffsetMs: 500 }] },
  ],
};

describe('parseJson3', () => {
  it('ручная дорожка: строка события, перенос внутри — пробел, пустые события пропускаются', () => {
    expect(parseJson3(JSON.stringify(manual))).toEqual([
      { start: 0, end: 2000, text: 'My name is Mara Quill,' },
      { start: 2000, end: 4500, text: 'and I kept the harbor ledgers.' },
      { start: 7000, end: 9000, text: '"You are tired," he said.' },
    ]);
  });

  it('автоматическая дорожка: слова с их временем, aAppend пропускается, конец — не позже следующего слова', () => {
    expect(parseJson3(asr)).toEqual([
      { start: 1000, end: 1300, text: 'the' },
      { start: 1300, end: 1900, text: 'lighthouse' },
      { start: 1900, end: 2500, text: 'was' },
      { start: 2500, end: 2900, text: 'dark' },
      { start: 2900, end: 5500, text: 'tonight' },
      { start: 7000, end: 7500, text: 'nobody' },
      { start: 7500, end: 9000, text: 'came' },
    ]);
  });

  it('пустой ответ (YouTube без токена), не JSON и чужой JSON — пустой список', () => {
    expect(parseJson3('')).toEqual([]);
    expect(parseJson3('<html>')).toEqual([]);
    expect(parseJson3({ items: [] })).toEqual([]);
    expect(parseJson3(null)).toEqual([]);
  });
});

describe('buildSentences', () => {
  it('ручные строки склеиваются до конца фразы', () => {
    expect(buildSentences(parseJson3(manual), 'en')).toEqual([
      { start: 0, end: 4500, text: 'My name is Mara Quill, and I kept the harbor ledgers.' },
      { start: 7000, end: 9000, text: '"You are tired," he said.' },
    ]);
  });

  it('слова без знаков препинания: граница по паузе больше 1,2 с', () => {
    expect(buildSentences(parseJson3(asr), 'en')).toEqual([
      { start: 1000, end: 5500, text: 'the lighthouse was dark tonight' },
      { start: 7000, end: 9000, text: 'nobody came' },
    ]);
  });

  it('граница по длине', () => {
    const cues = Array.from({ length: 100 }, (_, i) => ({ start: i * 300, end: i * 300 + 300, text: 'word' }));
    const sentences = buildSentences(cues, 'en');
    expect(sentences.length).toBeGreaterThan(1);
    expect(sentences.every((s) => s.text.length <= SENTENCE_MAX_CHARS + 5)).toBe(true);
    expect(sentences.map((s) => s.text).join(' ')).toBe(cues.map((c) => c.text).join(' '));
  });

  it('японский: склейка без пробелов, конец по 。', () => {
    const cues = [
      { start: 0, end: 1000, text: '私の名前は' },
      { start: 1000, end: 2000, text: '佐倉美咲です。' },
      { start: 2100, end: 3000, text: 'よろしく' },
    ];
    expect(buildSentences(cues, 'ja').map((s) => s.text)).toEqual(['私の名前は佐倉美咲です。', 'よろしく']);
  });
});

describe('sentenceAt', () => {
  const sentences = [
    { start: 1000, end: 3000, text: 'A.' },
    { start: 3200, end: 5000, text: 'B.' },
    { start: 9000, end: 10000, text: 'C.' },
  ];

  it('внутри предложения, в короткой паузе — предыдущее, в длинной — ничего', () => {
    expect(sentenceAt(sentences, 500)).toBe(-1);
    expect(sentenceAt(sentences, 1000)).toBe(0);
    expect(sentenceAt(sentences, 3100)).toBe(0);
    expect(sentenceAt(sentences, 4000)).toBe(1);
    expect(sentenceAt(sentences, 5400)).toBe(1);
    expect(sentenceAt(sentences, 7000)).toBe(-1);
    expect(sentenceAt(sentences, 9500)).toBe(2);
    expect(sentenceAt(sentences, 20_000)).toBe(-1);
    expect(sentenceAt([], 0)).toBe(-1);
  });
});

describe('адрес дорожки и подпись', () => {
  const url = 'https://www.youtube.com/api/timedtext?v=abc123&lang=en&kind=asr&fmt=json3&tlang=ru&pot=TOKEN';

  it('parseTimedtextUrl', () => {
    expect(parseTimedtextUrl(url)).toEqual({ videoId: 'abc123', lang: 'en', kind: 'asr', tlang: 'ru' });
    expect(parseTimedtextUrl('/api/timedtext?v=x&lang=ja')).toEqual({ videoId: 'x', lang: 'ja', kind: '', tlang: '' });
    expect(parseTimedtextUrl('https://www.youtube.com/watch?v=abc')).toBeNull();
    expect(parseTimedtextUrl('https://www.youtube.com/api/timedtext?lang=en')).toBeNull();
  });

  it('withoutTlang оставляет остальные параметры, в том числе токен', () => {
    const plain = new URL(withoutTlang(url));
    expect(plain.searchParams.get('tlang')).toBeNull();
    expect(plain.searchParams.get('pot')).toBe('TOKEN');
    expect(plain.searchParams.get('v')).toBe('abc123');
  });

  it('trackSignature: другое видео, язык или текст — другая подпись', () => {
    const s = [{ start: 0, end: 1, text: 'Hello.' }];
    const base = trackSignature({ videoId: 'a', lang: 'en', kind: '' }, s);
    expect(trackSignature({ videoId: 'a', lang: 'en', kind: '' }, s)).toBe(base);
    expect(trackSignature({ videoId: 'b', lang: 'en', kind: '' }, s)).not.toBe(base);
    expect(trackSignature({ videoId: 'a', lang: 'en', kind: 'asr' }, s)).not.toBe(base);
    expect(trackSignature({ videoId: 'a', lang: 'en', kind: '' }, [{ start: 0, end: 1, text: 'Hello!' }])).not.toBe(base);
  });
});
