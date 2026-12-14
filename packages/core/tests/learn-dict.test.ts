import { describe, expect, it } from 'vitest';
import { buildDictFile, DictFormatError, encodeJaEntry, parseCedictLine, parseJaDictionary, parseZhDictionary } from '../src/index';
import { ja, jaDict, jaDictText, zhDict, zhDictText } from './learn-fixtures';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('файл словаря', () => {
  it('японская статья проходит запись и чтение без потерь', () => {
    const entry = ja('今日*', 'きょう*#gikun こんにち*@今日', ['n,adv: today; this day', 'n,adv: these days | col,uk']);
    const dict = parseJaDictionary(bytes(jaDictText([entry])));
    expect(dict.lookup('今日')).toEqual([entry]);
    expect(dict.lookup('こんにち')).toEqual([entry]);
    expect(dict.lookup('きょう')[0]!.kana[0]).toEqual({ text: 'きょう', common: true, tags: ['gikun'], appliesTo: null });
  });

  it('написания хранятся только в ключах строки, не повторяются в данных', () => {
    const line = encodeJaEntry(ja('暮らす* 暮す', 'くらす*', ['v5s: to live']));
    const [keys, data] = line.split('\t');
    expect(keys!.split('\u001f')).toEqual(['暮らす', '暮す', 'くらす']);
    expect(data).not.toContain('暮');
    expect(data).not.toContain('くらす');
  });

  it('одно написание у нескольких статей — все, в порядке файла', () => {
    const dict = jaDict();
    expect(dict.lookup('人').map((e) => e.kana[0]!.text)).toEqual(['じん', 'ひと', 'にん']);
    expect(dict.lookup('нет такого')).toEqual([]);
    expect(dict.has('前')).toBe(true);
  });

  it('китайская статья: упрощённое и традиционное написание', () => {
    const dict = zhDict();
    const [first] = dict.lookup('开通');
    expect(first).toEqual({ traditional: '開通', simplified: '开通', pinyin: 'kai1 tong1', glosses: ['to open (a new road or railway line)', 'to launch (a service)'] });
    expect(dict.lookup('開通')).toHaveLength(2);
    expect(dict.header.charReadings?.['还']).toBe('huan2');
  });

  it('строка CC-CEDICT разбирается, комментарии пропускаются', () => {
    expect(parseCedictLine('綠 绿 [lu:4] /green/')).toEqual({ traditional: '綠', simplified: '绿', pinyin: 'lu:4', glosses: ['green'] });
    expect(parseCedictLine('# CC-CEDICT')).toBeNull();
    expect(parseCedictLine('#! version=1')).toBeNull();
    expect(parseCedictLine('')).toBeNull();
  });

  it('чужой файл, другая версия или не тот язык — понятная ошибка', () => {
    expect(() => parseJaDictionary(bytes('{"hello":1}\n'))).toThrow(DictFormatError);
    expect(() => parseJaDictionary(bytes('не json\n'))).toThrow(DictFormatError);
    const old = jaDictText().replace('"version":1', '"version":0');
    expect(() => parseJaDictionary(bytes(old))).toThrow(/npm run dict/);
    expect(() => parseJaDictionary(bytes(zhDictText()))).toThrow(DictFormatError);
    expect(() => parseZhDictionary(bytes(jaDictText()))).toThrow(DictFormatError);
  });

  it('пустой словарь и строки без данных не ломают разбор', () => {
    const header = JSON.parse(jaDictText().split('\n')[0]!);
    const dict = parseJaDictionary(bytes(buildDictFile(header, ['', 'мусор без табуляции'])));
    expect(dict.size).toBe(0);
  });
});
