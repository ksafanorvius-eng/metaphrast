import { describe, expect, it } from 'vitest';
import { alignReading, furigana, matchAt, parseKanjiNumber, readNumber, toHiragana, type RubySpan } from '../src/index';
import { jaDict } from './learn-fixtures';

const dict = jaDict();

/** Текст с чтениями в скобках — так нагляднее, чем массив отрезков. */
function show(text: string, spans: RubySpan[] = furigana(dict, text)): string {
  let out = '';
  let pos = 0;
  for (const span of spans) {
    out += `${text.slice(pos, span.start)}${text.slice(span.start, span.end)}(${span.reading})`;
    pos = span.end;
  }
  return out + text.slice(pos);
}

describe('раскладка чтения по иероглифам', () => {
  it('окончание-кана снимается', () => {
    expect(alignReading('暮らす', 'くらす')).toEqual([{ text: '暮', reading: 'く' }, { text: 'らす' }]);
    expect(alignReading('美しい', 'うつくしい')).toEqual([{ text: '美', reading: 'うつく' }, { text: 'しい' }]);
  });

  it('кана внутри слова делит чтение между иероглифами', () => {
    expect(alignReading('引き出し', 'ひきだし')).toEqual([
      { text: '引', reading: 'ひ' },
      { text: 'き' },
      { text: '出', reading: 'だ' },
      { text: 'し' },
    ]);
  });

  it('несколько иероглифов подряд — одно чтение на группу', () => {
    expect(alignReading('切符', 'きっぷ')).toEqual([{ text: '切符', reading: 'きっぷ' }]);
  });

  it('не разложилось — чтение на всё слово; без иероглифов — без чтения', () => {
    expect(alignReading('取り', 'とる')).toEqual([{ text: '取り', reading: 'とる' }]);
    expect(alignReading('くべる', 'くべる')).toEqual([{ text: 'くべる' }]);
  });

  it('катакана в написании сравнивается с хираганой чтения', () => {
    expect(toHiragana('ヒト')).toBe('ひと');
  });
});

describe('фуригана абзаца', () => {
  it('над формой глагола — только над основой', () => {
    expect(show('祖父と二人で暮らしている。')).toBe('祖父と二人(ふたり)で暮(く)らしている。');
    expect(show('食べられなかった')).toBe('食(た)べられなかった');
  });

  it('слово каной — без чтения', () => {
    expect(furigana(dict, 'ストーブに石炭をくべている')).toEqual([{ start: 5, end: 7, reading: 'せきたん' }]);
  });

  it('частое и основное чтение: 人 — ひと, 本 — ほん, 前 — まえ', () => {
    expect(show('人が本を前に置いた')).toBe('人(ひと)が本(ほん)を前(まえ)に置いた');
  });

  it('одиночный иероглиф после составного слова — суффикс: 図書館車', () => {
    expect(show('図書館車で')).toBe('図書館(としょかん)車(しゃ)で');
    expect(show('車で')).toBe('車(くるま)で');
  });

  it('«слово + частица» иероглифами — слово и частица: 今日は, 誰が', () => {
    expect(show('今日は遅い')).toBe('今日(きょう)は遅い');
    expect(show('誰が行く')).toBe('誰(だれ)が行(い)く');
  });

  it('слово с хираганы не разрезает цепочку иероглифов: と金|曜日', () => {
    expect(show('と金曜日に')).toBe('と金曜日(きんようび)に');
  });

  it('цепочка иероглифов делится на меньшее число слов, при равенстве первое короче', () => {
    expect(show('東京都庁')).toBe('東京(とうきょう)都庁(とちょう)');
    expect(show('仕組みを')).toBe('仕組(しく)みを');
    expect(show('出向く')).toBe('出向(でむ)く');
  });

  it('имена без чтения: одиночные иероглифы подряд и неизвестные', () => {
    expect(show('山田先生')).toBe('山田先生(せんせい)');
    expect(show('奥沢地区')).toBe('奥沢地区(ちく)');
    expect(show('源三と')).toBe('源三と');
    expect(show('霧ヶ浜駅')).toBe('霧ヶ浜駅');
    expect(show('霧の駅')).toBe('霧(きり)の駅(えき)');
  });

  it('редкое историческое слово вместо имени — без чтения: 上野', () => {
    expect(show('上野地区')).toBe('上野地区(ちく)');
  });

  it('来る: き, こ или く по форме', () => {
    expect(show('来た')).toBe('来(き)た');
    expect(show('来ない')).toBe('来(こ)ない');
    expect(show('来れば')).toBe('来(く)れば');
  });

  it('пустой текст и текст без японского', () => {
    expect(furigana(dict, '')).toEqual([]);
    expect(furigana(dict, 'Hello, world!')).toEqual([]);
  });
});

describe('числа и счётные слова', () => {
  it('числа иероглифами', () => {
    expect(parseKanjiNumber('十七')).toBe(17);
    expect(parseKanjiNumber('三百五')).toBe(305);
    expect(parseKanjiNumber('二〇二六')).toBe(2026);
    expect(parseKanjiNumber('一万二千')).toBe(12000);
    expect(parseKanjiNumber('百')).toBe(100);
    expect(parseKanjiNumber('七七十')).toBeNull();
  });

  it('чтение числа', () => {
    expect(readNumber(17)).toBe('じゅうなな');
    expect(readNumber(300)).toBe('さんびゃく');
    expect(readNumber(600)).toBe('ろっぴゃく');
    expect(readNumber(800)).toBe('はっぴゃく');
    expect(readNumber(3000)).toBe('さんぜん');
    expect(readNumber(8000)).toBe('はっせん');
    expect(readNumber(2026)).toBe('にせんにじゅうろく');
    expect(readNumber(10000)).toBe('いちまん');
  });

  it.each([
    ['六本', 'ろっぽん'],
    ['三本', 'さんぼん'],
    ['一本', 'いっぽん'],
    ['十本', 'じゅっぽん'],
    ['百本', 'ひゃっぽん'],
    ['三階', 'さんがい'],
    ['六回', 'ろっかい'],
    ['八冊', 'はっさつ'],
    ['十七歳', 'じゅうななさい'],
    ['二十歳', 'はたち'],
    ['四時', 'よじ'],
    ['一分', 'いっぷん'],
    ['三分', 'さんぷん'],
    ['三十分', 'さんじゅっぷん'],
    ['四十分', 'よんじゅっぷん'],
    ['二十人', 'にじゅうにん'],
    ['三日', 'みっか'],
  ])('%s — %s', (text, reading) => {
    expect(furigana(dict, text)).toEqual([{ start: 0, end: text.length, reading }]);
  });

  it('словарное слово той же длины побеждает число: 一日, 二人', () => {
    expect(show('一日に')).toBe('一日(いちにち)に');
    expect(show('一人で')).toBe('一人(ひとり)で');
  });

  it('цифрами: чтение только над счётным словом', () => {
    expect(show('6本')).toBe('6本(ぽん)');
    expect(show('４０分')).toBe('４０分(ぷん)');
    expect(show('5分')).toBe('5分(ふん)');
    expect(show('20日')).toBe('20日(はつか)');
    expect(show('2人')).toBe('2人(ふたり)');
    expect(show('18 公里')).toBe('18 公里');
  });
});

describe('слово под курсором', () => {
  it('с позиции клика — самое длинное слово со спряжением', () => {
    const text = '本が食べられなかった。';
    const match = matchAt(dict, text, 2);
    expect(match).toMatchObject({ start: 2, surface: '食べられなかった', base: '食べる' });
    expect(match?.entries[0]?.senses[0]?.glosses).toEqual(['to eat']);
  });

  it('не японский текст — нет слова', () => {
    expect(matchAt(dict, 'abc', 0)).toBeNull();
  });
});
