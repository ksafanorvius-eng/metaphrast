import { describe, expect, it } from 'vitest';
import {
  hasMarkers,
  isWellFormed,
  markerDepthAt,
  plainFallback,
  stripMarkers,
  tokenize,
  validateMarkers,
} from '../../src/shared/markers';

const SRC = 'Read <1>the docs</1> before <2>installing</2>.';

describe('tokenize', () => {
  it('разбирает парные и одиночные метки', () => {
    expect(tokenize('A <1>b</1><x2/> c')).toEqual([
      { kind: 'text', text: 'A ' },
      { kind: 'open', id: 1 },
      { kind: 'text', text: 'b' },
      { kind: 'close', id: 1 },
      { kind: 'atom', id: 2 },
      { kind: 'text', text: ' c' },
    ]);
  });
  it('терпим к пробелам и регистру', () => {
    expect(tokenize('< 1 >x</ 1 ><X3 />').map((t) => t.kind)).toEqual(['open', 'text', 'close', 'atom']);
  });
  it('обычные угловые скобки остаются текстом', () => {
    expect(tokenize('a < b > c <b>')).toEqual([{ kind: 'text', text: 'a < b > c <b>' }]);
  });
});

describe('validateMarkers', () => {
  it('те же метки — ок, порядок может меняться', () => {
    expect(validateMarkers(SRC, 'Прочитайте <1>документацию</1> перед <2>установкой</2>.')).toBe(true);
    expect(validateMarkers(SRC, 'Перед <2>установкой</2> прочитайте <1>документацию</1>.')).toBe(true);
  });
  it('пропущенная метка', () => {
    expect(validateMarkers(SRC, 'Прочитайте документацию перед <2>установкой</2>.')).toBe(false);
  });
  it('дубль', () => {
    expect(validateMarkers(SRC, '<1>а</1> <1>б</1> <2>в</2>')).toBe(false);
  });
  it('неправильная вложенность и незакрытая метка', () => {
    expect(validateMarkers(SRC, '<1>а <2>б</1> в</2>')).toBe(false);
    expect(validateMarkers(SRC, '<1>а <2>б</2>')).toBe(false);
  });
  it('чужой id или атом вместо пары', () => {
    expect(validateMarkers(SRC, '<1>а</1> <3>б</3>')).toBe(false);
    expect(validateMarkers(SRC, '<1>а</1> <x2/>')).toBe(false);
  });
  it('одиночные метки', () => {
    const src = 'Line<x1/>next <2>bold</2>';
    expect(validateMarkers(src, 'Строка<x1/>дальше <2>жирный</2>')).toBe(true);
    expect(validateMarkers(src, 'Строка дальше <2>жирный</2>')).toBe(false);
    expect(validateMarkers(src, 'Строка<x1/><x1/> <2>жирный</2>')).toBe(false);
  });
  it('вложенные пары', () => {
    const src = '<1>a <2>b</2> c</1>';
    expect(validateMarkers(src, '<1>а <2>б</2> в</1>')).toBe(true);
    expect(validateMarkers(src, '<2>б</2><1>а в</1>')).toBe(true);
  });
  it('без меток — любой текст ок', () => {
    expect(validateMarkers('plain', 'простой')).toBe(true);
    expect(validateMarkers('plain', 'простой <1>x</1>')).toBe(false);
  });
});

describe('stripMarkers и hasMarkers', () => {
  it('убирает метки', () => {
    expect(stripMarkers('Прочитайте <1>документацию</1> перед <x2/> <3>установкой</3>.')).toBe('Прочитайте документацию перед установкой.');
    expect(hasMarkers(SRC)).toBe(true);
    expect(hasMarkers('нет меток')).toBe(false);
  });
});

describe('markerDepthAt', () => {
  it('глубина вложенности', () => {
    const text = 'a <1>b <2>c</2></1> d';
    const depth = markerDepthAt(text);
    expect(depth(0)).toBe(0);
    expect(depth(text.indexOf('b'))).toBe(1);
    expect(depth(text.indexOf('c'))).toBe(2);
    expect(depth(text.indexOf('d'))).toBe(0);
  });
});

describe('текст страницы, похожий на метки', () => {
  const source = 'In the template, write <1> for the first argument.';

  it('isWellFormed отличает разметку от текста', () => {
    expect(isWellFormed('Read <1>the docs</1> and <x2/>.')).toBe(true);
    expect(isWellFormed('No markers at all')).toBe(true);
    expect(isWellFormed(source)).toBe(false);
    expect(isWellFormed('<1>a</1> <1>b</1>')).toBe(false);
  });

  it('validateMarkers: «метки» из текста должны остаться в переводе как есть', () => {
    expect(validateMarkers(source, 'В шаблоне пишите <1> для первого аргумента.')).toBe(true);
    expect(validateMarkers(source, 'В шаблоне пишите 1 для первого аргумента.')).toBe(false);
    expect(validateMarkers(source, 'Пишите <1> и <2>.')).toBe(false);
  });

  it('plainFallback не вырезает «метки» из такого текста', () => {
    expect(plainFallback(source, ' Пишите <1>, а не <2>. ')).toBe('Пишите <1>, а не <2>.');
    expect(plainFallback('Read <1>the docs</1>.', 'Читайте <1>документацию.')).toBe('Читайте документацию.');
  });
});
