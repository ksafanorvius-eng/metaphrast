import { describe, expect, it } from 'vitest';
import { SECTIONS, isSectionId, matchLanguages, parseSites, sectionFromHash } from '../../src/options/options-logic';

describe('sectionFromHash', () => {
  it('раздел по имени', () => {
    expect(sectionFromHash('#sites')).toBe('sites');
    expect(sectionFromHash('#advanced')).toBe('advanced');
  });

  it('#glossary=<домен> — раздел «Глоссарий»', () => {
    expect(sectionFromHash('#glossary=example.com')).toBe('glossary');
  });

  it('пусто или неизвестно — «Основное»', () => {
    expect(sectionFromHash('')).toBe('general');
    expect(sectionFromHash('#')).toBe('general');
    expect(sectionFromHash('#nope')).toBe('general');
  });

  it('у каждого раздела есть проверка имени', () => {
    for (const id of SECTIONS) expect(isSectionId(id)).toBe(true);
    expect(isSectionId('save')).toBe(false);
    expect(isSectionId(1)).toBe(false);
  });
});

describe('parseSites', () => {
  it('домены по строкам и через запятую, без повторов, поддомены и адреса приводятся к домену', () => {
    expect(parseSites('reddit.com\nhttps://X.com/home, reddit.com\n\n')).toEqual({
      sites: ['reddit.com', 'x.com'],
      invalid: [],
    });
  });

  it('нераспознанные строки — отдельно', () => {
    const { sites, invalid } = parseSites('github.com\nне домен');
    expect(sites).toEqual(['github.com']);
    expect(invalid).toEqual(['не домен']);
  });
});

describe('matchLanguages', () => {
  const codes = (q: string, exclude: string[] = []) => matchLanguages(q, exclude).map((l) => l.code);

  it('по началу русского названия, без учёта регистра', () => {
    expect(codes('япо')).toEqual(['ja']);
    expect(codes('КОР')).toEqual(['ko']);
  });

  it('по английскому названию и по коду', () => {
    expect(codes('japanese')).toEqual(['ja']);
    expect(codes('de')[0]).toBe('de');
  });

  it('совпадение с началом названия — раньше совпадения в середине', () => {
    const list = codes('кит');
    expect(list.slice(0, 2).sort()).toEqual(['zh', 'zh-TW']);
  });

  it('уже выбранные не предлагаются; пустой запрос — пусто', () => {
    expect(codes('япо', ['ja'])).toEqual([]);
    expect(codes('  ')).toEqual([]);
  });

  it('не больше limit', () => {
    expect(matchLanguages('а', [], 3).length).toBeLessThanOrEqual(3);
  });
});
