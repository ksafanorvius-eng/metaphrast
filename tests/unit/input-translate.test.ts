// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  deepActiveElement,
  editableField,
  isUnchanged,
  joinLines,
  readField,
  replaceFieldText,
  splitLines,
} from '../../src/content/input-translate';

/** Разметка фикстуры теста (не ответ модели). */
beforeEach(() => {
  document.body.innerHTML = `
    <textarea id="ta"></textarea>
    <input id="text" type="text"><input id="plain"><input id="search" type="search">
    <input id="pw" type="password"><input id="email" type="email"><input id="num" type="number">
    <input id="ro" type="text" readonly><textarea id="dis" disabled></textarea>
    <div id="rich" contenteditable="true"><p id="inner">Привет</p></div>
    <p id="p">Просто абзац</p>`;
});

const $ = (id: string) => document.getElementById(id)!;

describe('editableField', () => {
  it('textarea, input text/search/без типа — да; пароль, e-mail, число, readonly, disabled — нет', () => {
    for (const id of ['ta', 'text', 'plain', 'search']) expect(editableField($(id))?.kind, id).toBe('text');
    for (const id of ['pw', 'email', 'num', 'ro', 'dis', 'p']) expect(editableField($(id)), id).toBeNull();
    expect(editableField(null)).toBeNull();
  });

  it('contenteditable: корень редактируемой области', () => {
    // jsdom не вычисляет isContentEditable — задаём, как в браузере.
    for (const el of [$('rich'), $('inner')]) Object.defineProperty(el, 'isContentEditable', { value: true });
    const field = editableField($('inner'));
    expect(field?.kind).toBe('rich');
    expect(field?.el).toBe($('rich'));
  });

  it('deepActiveElement заходит в shadowRoot', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const input = document.createElement('input');
    host.attachShadow({ mode: 'open' }).append(input);
    input.focus();
    expect(deepActiveElement(document)).toBe(input);
  });
});

describe('readField и замена', () => {
  it('без выделения — всё поле; с выделением — только оно', () => {
    const ta = $('ta') as HTMLTextAreaElement;
    ta.value = 'Первая строка\nВторая строка';
    const field = editableField(ta)!;
    ta.setSelectionRange(0, 0);
    expect(readField(field)).toMatchObject({ text: 'Первая строка\nВторая строка', selection: false, start: 0, end: 27 });
    ta.setSelectionRange(14, 27);
    expect(readField(field)).toMatchObject({ text: 'Вторая строка', selection: true, start: 14, end: 27 });
  });

  it('запасная замена (без execCommand): значение через сеттер, событие input, остальной текст на месте', () => {
    const ta = $('ta') as HTMLTextAreaElement;
    ta.value = 'Первая строка\nВторая строка';
    const field = editableField(ta)!;
    ta.setSelectionRange(14, 27);
    const read = readField(field);
    const events: string[] = [];
    ta.addEventListener('input', (e) => events.push((e as InputEvent).inputType));
    expect(replaceFieldText(field, read, 'Second line')).toBe(false);
    expect(ta.value).toBe('Первая строка\nSecond line');
    expect(events).toEqual(['insertReplacementText']);
  });

  it('isUnchanged: поле изменили — false', () => {
    const input = $('text') as HTMLInputElement;
    input.value = 'Привет';
    const field = editableField(input)!;
    const read = readField(field);
    expect(isUnchanged(field, read)).toBe(true);
    input.value = 'Привет!';
    expect(isUnchanged(field, read)).toBe(false);
  });
});

describe('строки', () => {
  it('splitLines: \\r\\n и \\r → \\n, пустые строки на месте', () => {
    expect(splitLines('Раз\r\n\r\nДва\rТри')).toEqual(['Раз', '', 'Два', 'Три']);
  });

  it('joinLines: переведённые строки по номерам, остальные как были', () => {
    expect(joinLines(['Раз', '', '  Два', '123'], new Map([[0, 'One'], [2, '  Two']]))).toBe('One\n\n  Two\n123');
  });
});
