import { describe, expect, it } from 'vitest';
import { BACKGROUND_MAX_TOKENS, isProse, pickBackground } from '../src/context';
import { estimateTokens } from '../src/lang';

const P1 = 'My name is Mara Quill, and for eleven years I kept the harbor ledgers.';
const P2 = 'That autumn the ship came back late, and her captain climbed the steps.';
const P3 = 'He put his papers on my desk and did not sit down, though he was tired.';

describe('isProse', () => {
  it('абзац — да, пункт меню и подпись — нет', () => {
    expect(isProse(P1)).toBe(true);
    expect(isProse('Library · Stories · Authors')).toBe(false);
    expect(isProse('Chapter 3')).toBe(false);
  });

  it('китайский и японский считаются по знакам', () => {
    expect(isProse('私の名前は佐倉美咲。十七歳の女子高生です。')).toBe(true);
    expect(isProse('ホーム · 小説')).toBe(false);
  });
});

describe('pickBackground', () => {
  it('два последних абзаца по порядку, через пустую строку', () => {
    expect(pickBackground([P1, P2, P3])).toBe(`${P2}\n\n${P3}`);
  });

  it('пропускает короткие блоки (меню, заголовки)', () => {
    expect(pickBackground([P1, 'The keeper', P2, 'Next page'])).toBe(`${P1}\n\n${P2}`);
  });

  it('метки убираются, пробелы схлопываются', () => {
    expect(pickBackground(['That autumn the <1>Silverwake</1> came back\n   late, and her captain climbed.'])).toBe(
      'That autumn the Silverwake came back late, and her captain climbed.',
    );
  });

  it('нет абзацев — пустая строка', () => {
    expect(pickBackground([])).toBe('');
    expect(pickBackground(['Home', 'About'])).toBe('');
  });

  it('длинный ближайший абзац — его конец целыми предложениями в пределах лимита', () => {
    const sentences = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`);
    const result = pickBackground([P1, sentences.join(' ')]);
    expect(estimateTokens(result)).toBeLessThanOrEqual(BACKGROUND_MAX_TOKENS);
    expect(result.endsWith('Sentence number 59 is here.')).toBe(true);
    expect(result.startsWith('Sentence number')).toBe(true);
    expect(result).not.toContain(P1);
  });

  it('второй абзац не помещается целиком — от него остаётся конец', () => {
    const long = Array.from({ length: 20 }, (_, i) => `Old sentence ${i} goes on.`).join(' ');
    const result = pickBackground([long, P3], 60);
    expect(result.endsWith(`\n\n${P3}`)).toBe(true);
    expect(result.split('\n\n')[0]!.endsWith('Old sentence 19 goes on.')).toBe(true);
    expect(estimateTokens(result.replace('\n\n', ' '))).toBeLessThanOrEqual(61);
  });

  it('одно предложение длиннее лимита — режется по запятым и пробелам', () => {
    const sentence = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    const result = pickBackground([sentence], 50);
    expect(result.length).toBeGreaterThan(0);
    expect(estimateTokens(result)).toBeLessThanOrEqual(50);
    expect(sentence.endsWith(result)).toBe(true);
  });

  it('число абзацев настраивается', () => {
    expect(pickBackground([P1, P2, P3], 300, 1)).toBe(P3);
  });
});
