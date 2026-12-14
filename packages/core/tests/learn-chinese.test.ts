import { describe, expect, it } from 'vitest';
import { buildCharReadings, markedPinyin, markTone, pinyin, rankZhEntries, zhWordAt, type RubySpan } from '../src/index';
import { ZH_ENTRIES, zhDict } from './learn-fixtures';

const dict = zhDict();

function show(text: string, spans: RubySpan[] = pinyin(dict, text)): string {
  let out = '';
  let pos = 0;
  for (const span of spans) {
    out += `${text.slice(pos, span.start)}${text.slice(span.start, span.end)}(${span.reading})`;
    pos = span.end;
  }
  return out + text.slice(pos);
}

describe('тоны', () => {
  it.each([
    ['hao3', 'hǎo'],
    ['lu:4', 'lǜ'],
    ['nu:3', 'nǚ'],
    ['lu:e4', 'lüè'],
    ['er2', 'ér'],
    ['r5', 'r'],
    ['de5', 'de'],
    ['Zhong1', 'Zhōng'],
    ['liu4', 'liù'],
    ['gui4', 'guì'],
    ['zhuang1', 'zhuāng'],
    ['you3', 'yǒu'],
    ['ai4', 'ài'],
    ['xue2', 'xué'],
  ])('%s → %s', (syllable, marked) => {
    expect(markTone(syllable)).toBe(marked);
  });

  it('пиньинь слова', () => {
    expect(markedPinyin('kai1 tong1')).toBe('kāi tōng');
  });
});

describe('пиньинь абзаца', () => {
  it('над каждым иероглифом свой слог, по слову из словаря', () => {
    expect(show('我们开通了银行')).toBe('我(wǒ)们(men)开(kāi)通(tōng)了(le)银(yín)行(háng)');
  });

  it('многозначный иероглиф читается по слову: 银行 háng, 行走 xíng', () => {
    expect(show('行走')).toBe('行(xíng)走(zǒu)');
  });

  it('из нескольких статей — обычное слово, а не фамилия или вариант', () => {
    expect(show('长江很长')).toBe('长(cháng)江(jiāng)很(hěn)长(cháng)');
  });

  it('служебные иероглифы вне слов — по таблице, а не по частоте в словаре (还 — hái)', () => {
    expect(dict.header.charReadings?.['还']).toBe('huan2');
    expect(show('还')).toBe('还(hái)');
  });

  it('глагол + 了 — частица le, кроме 不了', () => {
    expect(show('他到了')).toBe('他到(dào)了(le)');
    expect(show('受不了')).toBe('受不(bù)了(liǎo)');
  });

  it('слово целиком из словаря: 有轨电车', () => {
    expect(show('有轨电车')).toBe('有(yǒu)轨(guǐ)电(diàn)车(chē)');
  });

  it('иероглиф, которого нет в словаре, — без чтения; цифры и латиница — тоже', () => {
    expect(show('他 18 km')).toBe('他 18 km');
    expect(pinyin(dict, '')).toEqual([]);
  });
});

describe('слово под курсором', () => {
  it('слово сегментатора с позицией клика; статьи — обычные первыми', () => {
    const match = zhWordAt(dict, '我们开通了', 3);
    expect(match).toMatchObject({ start: 2, surface: '开通' });
    expect(match?.entries.map((e) => e.pinyin)).toEqual(['kai1 tong1', 'kai1 tong5']);
  });

  it('слова нет в словаре — самый длинный словарный кусок с позицией клика', () => {
    // «他在» сегментатор склеивает; в словаре его нет, нет и «他», «在» — ничего не находится.
    expect(zhWordAt(dict, '他在行走', 0)).toBeNull();
    expect(zhWordAt(dict, '他在行走', 2)?.surface).toBe('行走');
  });

  it('не иероглиф — нет слова', () => {
    expect(zhWordAt(dict, 'abc 我', 1)).toBeNull();
  });
});

describe('частые чтения иероглифов', () => {
  it('по словам из нескольких иероглифов, без имён собственных', () => {
    const readings = buildCharReadings(ZH_ENTRIES);
    expect(readings['还']).toBe('huan2');
    expect(readings['江']).toBe('jiang1');
    expect(readings['女']).toBe('nu:3');
  });

  it('статьи: строчный пиньинь раньше имён, варианты написания — в конце', () => {
    const ranked = rankZhEntries([
      { traditional: '江', simplified: '江', pinyin: 'Jiang1', glosses: ['surname Jiang'] },
      { traditional: '江', simplified: '江', pinyin: 'jiang1', glosses: ['variant of 杠'] },
      { traditional: '江', simplified: '江', pinyin: 'jiang1', glosses: ['river'] },
    ]);
    expect(ranked.map((e) => e.glosses[0])).toEqual(['river', 'variant of 杠', 'surname Jiang']);
  });
});
