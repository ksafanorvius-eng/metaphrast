import { describe, expect, it } from 'vitest';
import {
  rubyFor,
  analyzeChinese,
  analyzeJapanese,
  analyzePlain,
  cleanShortAnswer,
  parseSenseAnswer,
  posName,
  senseMessages,
  sentenceAround,
  wordInContextMessages,
} from '../src/index';
import { jaDict, zhDict } from './learn-fixtures';

const ja = jaDict();
const zh = zhDict();

describe('разбор японского слова', () => {
  const text = '祖父と二人で暮らしている。母が亡くなってから。';

  it('клик в середину формы глагола — всё слово, словарная форма, чтение и грамматика', () => {
    const word = analyzeJapanese(ja, text, 8)!;
    expect(word).toMatchObject({ lang: 'ja', start: 6, end: 12, surface: '暮らしている', lemma: '暮らす', reading: 'くらす' });
    expect(word.ruby).toEqual([{ start: 0, end: 1, reading: 'く' }]);
    expect(word.lemmaRuby).toEqual([{ start: 0, end: 1, reading: 'く' }]);
    expect(word.grammar.map((g) => g.form)).toEqual(['te', 'te-iru']);
    expect(word.grammar[1]!.text).toMatch(/длится/);
    expect(word.pos).toEqual(['глагол (годан)']);
    expect(word.senses[0]).toEqual({ label: 'глагол (годан)', glosses: ['to live', 'to lead a life'] });
    expect(word.entryId).toMatch(/^ja:\d+$/);
    expect(word.source).toContain('JMdict');
  });

  it('слово каной — без чтения; vt/vi не считаются частью речи', () => {
    const word = analyzeJapanese(ja, 'ストーブに石炭をくべている', 9)!;
    expect(word).toMatchObject({ surface: 'くべている', lemma: 'くべる', reading: null, ruby: [] });
    expect(word.pos).toEqual(['глагол (ичидан)']);
  });

  it('слово каной с омонимами — значения нескольких статей, у каждого своё слово', () => {
    const word = analyzeJapanese(ja, '雪をかき、', 3)!;
    expect(word).toMatchObject({ surface: 'かき', lemma: 'かく', reading: null });
    // Статьи — в порядке оценки (у 掻く больше обычных значений), значения каждой — по порядку словаря.
    expect(word.senses.map((s) => [s.lemma, s.glosses[0]])).toEqual([
      ['掻く', 'to scratch'],
      ['掻く', 'to shovel'],
      ['書く', 'to write'],
    ]);
    expect(word.senses[1]!.label).toBe('掻く · глагол (годан)');
    expect(word.pos).toEqual([]);
    expect(rubyFor('掻く', 'かく')).toEqual([{ start: 0, end: 1, reading: 'か' }]);
  });

  it('не японский символ — нет слова', () => {
    expect(analyzeJapanese(ja, 'abc', 1)).toBeNull();
    expect(analyzeJapanese(ja, text, 12)).toBeNull(); // «。»
  });
});

describe('разбор китайского слова', () => {
  it('слово сегментатора, пиньинь, значения по статьям с разным чтением', () => {
    const word = analyzeChinese(zh, '我们开通了银行', 3)!;
    expect(word).toMatchObject({ lang: 'zh', start: 2, end: 4, surface: '开通', lemma: '开通', reading: 'kāitōng' });
    expect(word.ruby).toEqual([
      { start: 0, end: 1, reading: 'kāi' },
      { start: 1, end: 2, reading: 'tōng' },
    ]);
    expect(word.senses.map((s) => s.label)).toEqual(['kāitōng', 'kāitong']);
    expect(word.senses[1]!.glosses).toEqual(['open-minded']);
  });

  it('у статей разное чтение — подпись значения — чтение', () => {
    expect(analyzeChinese(zh, '还', 0)!.senses.map((s) => s.label)).toEqual(['hái', 'huán']);
  });

  it('одно чтение — каждое значение отдельно, без подписи', () => {
    const word = analyzeChinese(zh, '有轨电车', 1)!;
    expect(word.senses).toEqual([{ label: '', glosses: ['tram'] }]);
  });
});

describe('слово без словаря', () => {
  it('граница слова по Intl.Segmenter', () => {
    expect(analyzePlain('He had slipped the letter.', 9, 'en')).toMatchObject({ start: 7, end: 14, surface: 'slipped', lemma: null, senses: [] });
    expect(analyzePlain('He had slipped the letter.', 6, 'en')).toBeNull(); // пробел
  });

  it('незнакомый Intl язык не ломает разбор', () => {
    expect(analyzePlain('слово', 1, 'und')?.surface).toBe('слово');
  });
});

describe('предложение вокруг слова', () => {
  it('предложение, в котором слово', () => {
    const text = 'First one. He had slipped the letter under the door. Last one.';
    expect(sentenceAround(text, 14, 21, 'en')).toBe('He had slipped the letter under the door.');
    expect(sentenceAround('母が亡くなった。私は泣いた。', 9, 10, 'ja')).toBe('私は泣いた。');
  });

  it('очень длинное — кусок вокруг слова', () => {
    const text = `${'a '.repeat(500)}WORD ${'b '.repeat(500)}`;
    const sentence = sentenceAround(text, 1000, 1004, 'en');
    expect(sentence.length).toBeLessThanOrEqual(400);
    expect(sentence).toContain('WORD');
  });
});

describe('запросы к модели', () => {
  it('выбор значения: список с номерами и «ответь номером»', () => {
    const [message] = senseMessages('S', 'W', [
      { label: '', glosses: ['a', 'b'] },
      { label: '', glosses: ['c'] },
    ]);
    expect(message!.content).toBe('Sentence: S\nWord: W\nDictionary senses:\n1. a; b\n2. c\n\nWhich sense is used in the sentence? Answer with the number only.');
  });

  it.each([
    ['2', 1],
    ['2.', 1],
    ['Sense 2', 1],
    ['1\n', 0],
    ['5', null],
    ['0', null],
    ['не знаю', null],
  ])('номер из ответа «%s» → %s', (answer, index) => {
    expect(parseSenseAnswer(answer, 3)).toBe(index);
  });

  it('слово в контексте — на язык пользователя', () => {
    expect(wordInContextMessages('S', 'かき', 'ru')[0]!.content).toContain('Translate only the word "かき" as it is used in this sentence into Russian');
  });

  it('короткий ответ: первая строка без кавычек и точки', () => {
    expect(cleanShortAnswer('«сгребать снег».\nПояснение')).toBe('сгребать снег');
    expect(cleanShortAnswer('  "просунул"  ')).toBe('просунул');
  });

  it('части речи по-русски', () => {
    expect(posName('v5r')).toBe('глагол (годан)');
    expect(posName('adj-na')).toBe('прилагательное на な');
    expect(posName('unknown-code')).toBe('unknown-code');
  });
});
