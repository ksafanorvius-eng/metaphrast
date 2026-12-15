import { describe, expect, it } from 'vitest';
import { findTerms, presetGlossary, withPreset } from '../src';

describe('встроенный глоссарий «ИИ и разработка»', () => {
  it('есть только для перевода на русский', () => {
    expect(presetGlossary('ru').length).toBeGreaterThan(60);
    expect(presetGlossary('en')).toEqual([]);
    expect(presetGlossary('kk-Cyrl')).toEqual([]);
  });

  it('без пустых и повторных терминов', () => {
    const entries = presetGlossary('ru');
    const sources = entries.map((e) => e.source.toLowerCase());
    expect(new Set(sources).size).toBe(sources.length);
    for (const { source, target } of entries) {
      expect(source.trim()).toBe(source);
      expect(target.trim()).not.toBe('');
    }
  });

  it('Claude и названия курсов не переводятся', () => {
    const byName = new Map(presetGlossary('ru').map((e) => [e.source, e.target]));
    expect(byName.get('Claude')).toBe('Claude');
    expect(byName.get('Claude 101')).toBe('Claude 101');
    expect(byName.get('Claude Code in Action')).toBe('Claude Code in Action');
  });

  it('в пачку попадают только термины из текста; множественное число — своя строка', () => {
    const found = findTerms(['Ask <1>Claude</1> to edit your skills and open a pull request.'], presetGlossary('ru'));
    expect(found.map((t) => `${t.source}=${t.target}`).sort()).toEqual(['Claude=Claude', 'pull request=пул-реквест', 'skills=навыки']);
  });

  it('проблемные места замера шага 8 покрыты', () => {
    const text = 'Claude is your thinking partner. Could a search box handle this? Register the hook. Enterprise Search.';
    const sources = findTerms([text], presetGlossary('ru')).map((t) => t.source);
    expect(sources).toEqual(expect.arrayContaining(['Claude', 'thinking partner', 'search box', 'hook', 'Enterprise Search']));
  });

  it('термин пользователя важнее встроенного, порядок без дублей', () => {
    const merged = withPreset([{ source: 'Hook', target: 'перехватчик' }], 'ru');
    expect(merged.filter((e) => e.source.toLowerCase() === 'hook')).toEqual([{ source: 'Hook', target: 'перехватчик' }]);
    expect(merged.length).toBe(presetGlossary('ru').length);
  });

  it('выключен (null) — только глоссарий пользователя', () => {
    expect(withPreset([{ source: 'a', target: 'б' }], null)).toEqual([{ source: 'a', target: 'б' }]);
  });
});
