/** Границы предложений в субтитрах: внутри реплик, длинные — по запятой или паузе (доработка ROADMAP шага 5). */
import { describe, expect, it } from 'vitest';
import { SENTENCE_MAX_CHARS, SENTENCE_MIN_CUT_CHARS, buildSentences, parseJson3, type Cue } from '../src/subtitles';

const texts = (cues: Cue[], lang = 'en') => buildSentences(cues, lang).map((s) => s.text);

describe('точка внутри реплики', () => {
  it('делит предложение; время второй части — по доле текста', () => {
    // Как дорожка-оригинал YouTube: куски фраз, границы кусков не совпадают с предложениями.
    const cues: Cue[] = [
      { start: 0, end: 2000, text: 'you can find the code on GitHub. So say' },
      { start: 2000, end: 4000, text: 'you made your own version of Unreal.' },
    ];
    const sentences = buildSentences(cues, 'en');
    expect(sentences.map((s) => s.text)).toEqual(['you can find the code on GitHub.', 'So say you made your own version of Unreal.']);
    expect(sentences[0]!.start).toBe(0);
    // «you can find the code on GitHub.» — 32 знака из 39: конец около 1,6 с.
    expect(sentences[0]!.end).toBeGreaterThan(1500);
    expect(sentences[0]!.end).toBeLessThan(1800);
    expect(sentences[1]!.start).toBe(sentences[0]!.end);
    expect(sentences[1]!.end).toBe(4000);
  });

  it('вопрос и восклицание, кавычки после знака', () => {
    expect(texts([{ start: 0, end: 3000, text: 'Are you sure? "Yes!" she said. Fine.' }])).toEqual(['Are you sure?', '"Yes!"', 'she said.', 'Fine.']);
  });

  it('сокращения, инициалы и числа не делят предложение', () => {
    expect(texts([{ start: 0, end: 4000, text: 'Mr. Smith met Dr. Jones in the U.S. and J. Doe on version 5.9 today.' }])).toEqual([
      'Mr. Smith met Dr. Jones in the U.S. and J. Doe on version 5.9 today.',
    ]);
    expect(texts([{ start: 0, end: 2000, text: 'I said no. Then I left, etc. Done.' }])).toEqual(['I said no.', 'Then I left, etc.', 'Done.']);
  });

  it('японский: конец по 。！？ внутри реплики', () => {
    expect(texts([{ start: 0, end: 3000, text: 'こんにちは。元気ですか？はい、元気です' }], 'ja')).toEqual(['こんにちは。', '元気ですか？', 'はい、元気です']);
  });

  it('дорожка словами (tOffsetMs) — как раньше', () => {
    const asr = {
      events: [
        { tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: 'it', tOffsetMs: 0 }, { utf8: ' works.', tOffsetMs: 400 }, { utf8: ' really', tOffsetMs: 1500 }] },
      ],
    };
    const sentences = buildSentences(parseJson3(asr), 'en');
    expect(sentences).toEqual([
      { start: 0, end: 1500, text: 'it works.' },
      { start: 1500, end: 3000, text: 'really' },
    ]);
  });
});

describe('длинное предложение', () => {
  const words = (text: string, msPerWord = 300, start = 0): Cue[] =>
    text.split(' ').map((w, i) => ({ start: start + i * msPerWord, end: start + (i + 1) * msPerWord, text: w }));

  it('режется по последней запятой, хвост — в следующее предложение', () => {
    const long =
      'so say you made your own version of the engine with better sprites and tile map tools for the team, and then you wanted to share it with everyone else who works on games in the studio.';
    const sentences = texts(words(long));
    expect(sentences[0]).toBe('so say you made your own version of the engine with better sprites and tile map tools for the team,');
    expect(sentences[1]).toBe('and then you wanted to share it with everyone else who works on games in the studio.');
  });

  it('заканчивается чуть позже предела — не режется (нет обрывка вроде «fourteenth.»)', () => {
    const long = 'I had written the crates into my ledger with my own hand, and I had watched them loaded onto a cart on the morning of the fourteenth.';
    expect(long.length).toBeGreaterThan(SENTENCE_MAX_CHARS);
    expect(texts(words(long))).toEqual([long]);
  });

  it('без запятых — по самой заметной паузе', () => {
    const first = 'the keeper climbed the tower every evening before sunset and checked the lamp and the lens';
    const second = 'then he wrote everything into the old ledger by the window';
    const cues = [...words(first), ...words(second, 300, first.split(' ').length * 300 + 900)];
    expect(texts(cues)).toEqual([first, second]);
  });

  it('без запятых и пауз — по пределу, как раньше; первые части не короче минимума', () => {
    const cues = words(Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '));
    const sentences = texts(cues);
    expect(sentences.length).toBeGreaterThan(1);
    expect(sentences.slice(0, -1).every((s) => s.length >= SENTENCE_MIN_CUT_CHARS && s.length <= SENTENCE_MAX_CHARS + 10)).toBe(true);
    expect(sentences.join(' ')).toBe(cues.map((c) => c.text).join(' '));
  });

  it('запятая раньше минимума длины не используется', () => {
    const long = 'well, ' + Array.from({ length: 25 }, (_, i) => `w${i}`).join(' ') + ' the end of this long sentence';
    const sentences = texts(words(long));
    expect(sentences[0]!.startsWith('well, w0')).toBe(true);
    expect(sentences[0]!.length).toBeGreaterThanOrEqual(SENTENCE_MIN_CUT_CHARS);
  });
});
