/** Подписи разбора слова по-английски (ROADMAP шаг 11): формы и части речи. */
import { describe, expect, it } from 'vitest';
import { FORM_INFO, FORM_INFO_EN, formInfo, posName, type FormId } from '../src/index';

describe('подписи разбора слова по-английски', () => {
  it('у каждой формы есть английское описание без кириллицы', () => {
    expect(Object.keys(FORM_INFO_EN).sort()).toEqual(Object.keys(FORM_INFO).sort());
    for (const [form, text] of Object.entries(FORM_INFO_EN)) expect(text, form).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('formInfo и posName: по умолчанию по-русски, en — по-английски', () => {
    expect(formInfo('te-iru' as FormId)).toMatch(/^-ている: действие/);
    expect(formInfo('te-iru' as FormId, 'en')).toMatch(/^-ている: the action/);
    expect(posName('v5r')).toBe('глагол (годан)');
    expect(posName('v5r', 'en')).toBe('verb (godan)');
    expect(posName('adj-na', 'en')).toBe('な-adjective');
    expect(posName('unknown-code', 'en')).toBe('unknown-code');
  });
});
