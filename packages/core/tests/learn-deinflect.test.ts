import { describe, expect, it } from 'vitest';
import { deinflect, FORM_INFO, matchAt, typeOfPos, WordType, type FormId } from '../src/index';
import { jaDict } from './learn-fixtures';

const dict = jaDict();

/** Слово со страницы → словарная форма и формы от внешней к внутренней. */
const CASES: [string, string, FormId[]][] = [
  // Годан
  ['書かない', '書く', ['negative']],
  ['書きます', '書く', ['polite']],
  ['書きました', '書く', ['polite-past']],
  ['書きません', '書く', ['polite-negative']],
  ['書きませんでした', '書く', ['polite-negative-past']],
  ['書きましょう', '書く', ['polite-volitional']],
  ['書いた', '書く', ['past']],
  ['書いて', '書く', ['te']],
  ['書ける', '書く', ['potential']],
  ['書かれる', '書く', ['passive']],
  ['書かせる', '書く', ['causative']],
  ['書かされる', '書く', ['causative-passive']],
  ['書こう', '書く', ['volitional']],
  ['書けば', '書く', ['ba']],
  ['書いたら', '書く', ['tara']],
  ['書きたい', '書く', ['tai']],
  ['書きたくなかった', '書く', ['past', 'negative', 'tai']],
  ['書きながら', '書く', ['nagara']],
  ['読んでいる', '読む', ['te-iru', 'te']],
  ['読んでいた', '読む', ['past', 'te-iru', 'te']],
  ['待って', '待つ', ['te']],
  ['暮らしている', '暮らす', ['te-iru', 'te']],
  ['亡くなって', '亡くなる', ['te']],
  ['行って', '行く', ['te']],
  ['行った', '行く', ['past']],
  ['行かない', '行く', ['negative']],
  // Ичидан
  ['食べない', '食べる', ['negative']],
  ['食べた', '食べる', ['past']],
  ['食べられる', '食べる', ['passive-potential']],
  ['食べられなかった', '食べる', ['past', 'negative', 'passive-potential']],
  ['食べさせられる', '食べる', ['passive-potential', 'causative']],
  ['食べよう', '食べる', ['volitional']],
  ['食べろ', '食べる', ['imperative']],
  ['食べちゃった', '食べる', ['past', 'te-shimau', 'te']],
  ['見ている', '見る', ['te-iru', 'te']],
  ['見てる', '見る', ['te-iru', 'te']],
  ['くべている', 'くべる', ['te-iru', 'te']],
  // 来る и する
  ['来た', '来る', ['past']],
  ['来ない', '来る', ['negative']],
  ['きます', 'くる', ['polite']],
  ['こられる', 'くる', ['passive-potential']],
  ['した', 'する', ['past']],
  ['勉強した', '勉強', ['past', 'suru']],
  ['勉強できる', '勉強', ['potential', 'suru']],
  // Прилагательные
  ['高くない', '高い', ['negative']],
  ['高かった', '高い', ['past']],
  ['高くて', '高い', ['te']],
  ['高ければ', '高い', ['ba']],
  ['高く', '高い', ['adverb']],
  ['高さ', '高い', ['noun-sa']],
  ['高すぎる', '高い', ['sugiru']],
  ['美しかった', '美しい', ['past']],
];

describe('спряжения японских слов', () => {
  it.each(CASES)('%s → %s', (surface, base, forms) => {
    expect(deinflect(surface).some((c) => c.text === base)).toBe(true);
    const match = matchAt(dict, surface, 0);
    expect(match?.surface).toBe(surface);
    expect(match?.base).toBe(base);
    expect(match?.forms).toEqual(forms);
  });

  it('у каждой формы есть название по-русски', () => {
    const forms = new Set(CASES.flatMap(([, , f]) => f));
    for (const form of forms) expect(FORM_INFO[form]).toMatch(/[а-я]/);
  });

  it('слово как есть — первым, без форм', () => {
    expect(deinflect('暮らし')[0]).toEqual({ text: '暮らし', type: expect.any(Number), forms: [] });
    expect(matchAt(dict, '暮らしが', 0)?.base).toBe('暮らし');
  });

  it('форма должна подходить к части речи: 書いて — не ичидан «書いる»', () => {
    const candidates = deinflect('書いて');
    expect(candidates.find((c) => c.text === '書いる')?.type).toBe(WordType.V1);
    expect(matchAt(dict, '書いて', 0)?.base).toBe('書く');
  });

  it('части речи JMdict → классы слов', () => {
    expect(typeOfPos(['v5s', 'vi'])).toBe(WordType.V5);
    expect(typeOfPos(['v5k-s'])).toBe(WordType.V5 | WordType.V5KS);
    expect(typeOfPos(['v1', 'vt'])).toBe(WordType.V1);
    expect(typeOfPos(['n', 'vs'])).toBe(WordType.VSN);
    expect(typeOfPos(['adj-ix'])).toBe(WordType.ADJI);
    expect(typeOfPos(['n'])).toBe(0);
  });

  it('длинное слово не взрывает перебор', () => {
    const started = performance.now();
    expect(deinflect('食べさせられたくなかったでしょうかね').length).toBeLessThanOrEqual(300);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
