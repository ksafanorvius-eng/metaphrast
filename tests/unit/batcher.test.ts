import { describe, expect, it } from 'vitest';
import { PartsAssembler, makeBatches, splitLongText, splitOversized, splitSentences } from '../../src/content/batcher';
import { estimateTokens } from '../../src/shared/lang';
import { validateMarkers } from '../../src/shared/markers';

const block = (tokens: number, tag = '') => ({ text: 'a'.repeat(tokens * 4), tag });

describe('makeBatches', () => {
  it('пустой вход — нет пачек', () => {
    expect(makeBatches([], 2000)).toEqual([]);
  });

  it('собирает соседние блоки до лимита токенов', () => {
    const blocks = [block(800, 'a'), block(800, 'b'), block(800, 'c'), block(100, 'd')];
    const batches = makeBatches(blocks, 2000);
    expect(batches.map((b) => b.map((x) => x.tag))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('не больше 20 блоков в пачке', () => {
    const blocks = Array.from({ length: 45 }, () => block(1));
    expect(makeBatches(blocks, 2000).map((b) => b.length)).toEqual([20, 20, 5]);
  });

  it('блок длиннее лимита идёт отдельной пачкой', () => {
    const blocks = [block(100, 'a'), block(5000, 'big'), block(100, 'b')];
    expect(makeBatches(blocks, 2000).map((b) => b.map((x) => x.tag))).toEqual([['a'], ['big'], ['b']]);
  });

  it('CJK-текст считается по токену на символ', () => {
    const cjk = { text: '漢'.repeat(1000) }; // 1000 токенов
    expect(makeBatches([cjk, cjk, cjk], 2000).map((b) => b.length)).toEqual([2, 1]);
  });
});

describe('splitSentences', () => {
  it('английский: по . ! ? с пробелом, кавычки остаются у предложения', () => {
    expect(splitSentences('First one. Second "quoted!" Third? Last')).toEqual(['First one. ', 'Second "quoted!" ', 'Third? ', 'Last']);
  });

  it('не делит десятичные числа и сокращения без пробела', () => {
    expect(splitSentences('Version 3.12 is out.')).toEqual(['Version 3.12 is out.']);
  });

  it('японский и китайский: по 。！？ без пробела', () => {
    expect(splitSentences('今日は晴れです。明日は雨！本当？はい')).toEqual(['今日は晴れです。', '明日は雨！', '本当？', 'はい']);
    expect(splitSentences('他说：「好。」然后走了。')).toEqual(['他说：「好。」', '然后走了。']);
  });

  it('не делит внутри метки', () => {
    expect(splitSentences('Intro. <1>Inside one. Inside two.</1> Outro. End')).toEqual([
      'Intro. ',
      '<1>Inside one. Inside two.</1> ',
      'Outro. ',
      'End',
    ]);
  });

  it('склейка частей даёт исходный текст', () => {
    const text = 'A b. C <1>d. e</1>! F? 漢字。かな';
    expect(splitSentences(text).join('')).toBe(text);
  });
});

describe('splitLongText', () => {
  const sentence = (i: number) => `Sentence number ${i} has some words in it to make it longer. `;

  it('короткий текст не делится', () => {
    expect(splitLongText('Short. Text.', 2000)).toEqual(['Short. Text.']);
  });

  it('длинный текст — части не больше лимита, текст не теряется', () => {
    const text = Array.from({ length: 60 }, (_, i) => sentence(i)).join('').trim();
    const chunks = splitLongText(text, 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(estimateTokens(chunk)).toBeLessThanOrEqual(200);
    expect(chunks.join(' ')).toBe(text);
  });

  it('CJK делится по 。', () => {
    const text = '今日はとても良い天気です。'.repeat(300); // ≈ 3900 токенов
    const chunks = splitLongText(text, 1000);
    expect(chunks.length).toBe(4);
    for (const chunk of chunks) expect(chunk.endsWith('。')).toBe(true);
    expect(chunks.join('')).toBe(text);
  });

  it('предложение длиннее лимита режется по запятым и пробелам', () => {
    const list = Array.from({ length: 300 }, (_, i) => `item number ${i}`).join(', '); // одно «предложение» ≈ 1300 токенов
    const chunks = splitLongText(`Intro. ${list}.`, 200);
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) expect(estimateTokens(chunk)).toBeLessThanOrEqual(200);
    expect(chunks.join(' ')).toBe(`Intro. ${list}.`);
    // Где получается — по запятой, а не посреди «item number».
    expect(chunks.slice(1, -1).every((c) => c.endsWith(','))).toBe(true);
  });

  it('длинное предложение не режется внутри метки', () => {
    const text = `${'word '.repeat(100)}<1>${'linked text '.repeat(10)}</1> ${'tail '.repeat(100)}`.trim();
    const chunks = splitOversized(text, 50);
    for (const chunk of chunks) expect(validateMarkers(chunk, chunk)).toBe(true);
    expect(chunks.join(' ')).toBe(text);
  });

  it('иероглифы без знаков препинания режутся по символам', () => {
    const text = '漢'.repeat(2000); // ≈ 2000 токенов
    const chunks = splitLongText(text, 500);
    expect(chunks.length).toBe(4);
    for (const chunk of chunks) expect(estimateTokens(chunk)).toBeLessThanOrEqual(500);
    expect(chunks.join('')).toBe(text);
  });

  it('каждая часть — корректная разметка', () => {
    const text = Array.from({ length: 40 }, (_, i) => `See <${i + 1}>link ${i}. More</${i + 1}> text. `).join('').trim();
    const chunks = splitLongText(text, 100);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(validateMarkers(chunk, chunk)).toBe(true);
  });

  it('одно огромное предложение без знаков режется по пробелам', () => {
    const text = 'word '.repeat(3000).trim(); // ≈ 3750 токенов
    const chunks = splitLongText(text, 500);
    expect(chunks.length).toBe(8);
    for (const chunk of chunks) expect(estimateTokens(chunk)).toBeLessThanOrEqual(500);
    expect(chunks.join(' ')).toBe(text);
  });
});

describe('PartsAssembler', () => {
  it('обычный блок — одна часть с id блока', () => {
    const a = new PartsAssembler();
    expect(a.split('7', 'Short.', 2000)).toEqual([{ id: '7', text: 'Short.' }]);
    expect(a.accept('7', 'Коротко.', false)).toEqual({ blockId: '7', text: 'Коротко.', plain: false });
  });

  it('длинный блок собирается, когда пришли все части, в правильном порядке', () => {
    const a = new PartsAssembler(' ');
    const items = a.split('3', 'One. Two. Three.', 2);
    expect(items.map((i) => i.id)).toEqual(['3.0', '3.1', '3.2']);
    expect(a.accept('3.2', 'Три.', false)).toBeNull();
    expect(a.accept('3.0', 'Раз.', false)).toBeNull();
    expect(a.accept('3.1', 'Два.', true)).toEqual({ blockId: '3', text: 'Раз. Два. Три.', plain: true });
  });

  it('для CJK склеивает без пробела', () => {
    const a = new PartsAssembler('');
    a.split('1', 'A. B.', 1);
    a.accept('1.0', '一。', false);
    expect(a.accept('1.1', '二。', false)?.text).toBe('一。二。');
  });

  it('неудачная часть — блок не собирается', () => {
    const a = new PartsAssembler();
    a.split('5', 'One. Two.', 1);
    expect(a.fail('5.0')).toBe('5');
    expect(a.accept('5.1', 'Два.', false)).toBeNull();
  });
});
