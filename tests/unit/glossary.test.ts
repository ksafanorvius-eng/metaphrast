import { describe, expect, it } from 'vitest';
import {
  cleanGlossary,
  findTerms,
  glossaryFromCsv,
  glossaryToCsv,
  parseCsv,
  termsSignature,
} from '../../src/shared/glossary';

const g = (source: string, target: string) => ({ source, target });

describe('cleanGlossary', () => {
  it('убирает пустые строки и пробелы по краям', () => {
    expect(cleanGlossary([g('  API ', ' АПИ '), g('', 'x'), g('y', '  ')])).toEqual([g('API', 'АПИ')]);
  });

  it('повтор термина без учёта регистра — побеждает последний', () => {
    expect(cleanGlossary([g('Pod', 'под'), g('Node', 'узел'), g('pod', 'Pod')])).toEqual([g('Node', 'узел'), g('pod', 'Pod')]);
  });
});

describe('findTerms', () => {
  const glossary = [g('API', 'API'), g('pull request', 'пулл-реквест'), g('Kubernetes', 'Kubernetes'), g('神经网络', 'нейросеть')];

  it('находит термин без учёта регистра и только целым словом', () => {
    expect(findTerms(['The api is stable.'], glossary)).toEqual([g('API', 'API')]);
    expect(findTerms(['Capital letters and rapid growth.'], glossary)).toEqual([]);
  });

  it('многословный термин — с любыми пробелами между словами', () => {
    expect(findTerms(['Open a Pull  Request today.'], glossary)).toEqual([g('pull request', 'пулл-реквест')]);
  });

  it('метки <1>…</1> не мешают найти термин', () => {
    expect(findTerms(['Deploy to <1>Kubernetes</1> now.'], glossary)).toEqual([g('Kubernetes', 'Kubernetes')]);
  });

  it('китайский термин ищется как подстрока', () => {
    expect(findTerms(['这是一个神经网络模型。'], glossary)).toEqual([g('神经网络', 'нейросеть')]);
  });

  it('только термины из текстов пачки, в порядке глоссария', () => {
    expect(findTerms(['Kubernetes first.', 'Then the API.'], glossary)).toEqual([g('API', 'API'), g('Kubernetes', 'Kubernetes')]);
    expect(findTerms(['Nothing here.'], glossary)).toEqual([]);
    expect(findTerms(['API'], [])).toEqual([]);
  });

  it('спецсимволы в термине не ломают поиск', () => {
    expect(findTerms(['We use C++ and .NET (v8).'], [g('C++', 'C++'), g('.NET', '.NET'), g('(v8)', '(v8)')])).toHaveLength(3);
  });
});

describe('termsSignature', () => {
  it('пустая для пустого списка и разная для разных переводов', () => {
    expect(termsSignature([])).toBe('');
    expect(termsSignature([g('API', 'АПИ')])).not.toBe(termsSignature([g('API', 'API')]));
  });
});

describe('CSV', () => {
  it('экспорт и импорт без потерь, включая кавычки, запятые и переводы строк', () => {
    const entries = [g('API', 'API'), g('say "hi"', 'скажи «привет»'), g('a, b', 'а; б'), g('line\nbreak', 'перенос')];
    expect(glossaryFromCsv(glossaryToCsv(entries))).toEqual(entries);
  });

  it('экспорт начинается с BOM и заголовка', () => {
    expect(glossaryToCsv([g('x', 'y')])).toBe('﻿source,target\r\nx,y\r\n');
  });

  it('импорт с точкой с запятой (русский Excel) и без заголовка', () => {
    expect(glossaryFromCsv('pod;под\r\nnode;узел\r\n')).toEqual([g('pod', 'под'), g('node', 'узел')]);
  });

  it('лишние колонки и неполные строки', () => {
    expect(glossaryFromCsv('a,b,comment\nonly\n\nc,d')).toEqual([g('a', 'b'), g('c', 'd')]);
  });

  it('parseCsv: удвоенные кавычки внутри поля', () => {
    expect(parseCsv('"a ""q"" b",c', ',')).toEqual([['a "q" b', 'c']]);
  });
});
