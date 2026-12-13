// @vitest-environment jsdom
/** Перевод при наведении (ROADMAP шаг 4): блок под курсором, контекст, перевод под абзацем. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findBlockAt, previousBlockTexts } from '../../src/content/collector';
import { HoverTranslator } from '../../src/content/hover';
import { ID_ATTR, Renderer } from '../../src/content/renderer';
import { segment } from '../../src/content/segmenter';

const opts = { targetLang: 'ru' };
const text = (node: Node | null | undefined): Node => node!.firstChild ?? node!;

/** Разметка фикстуры теста (не ответ модели). */
function page(html: string): void {
  document.body.innerHTML = html;
}

describe('findBlockAt', () => {
  it('абзац — и для текста, и для ссылки внутри него', () => {
    page('<article><p id="p">Read <a id="a" href="#">the docs</a> before installing.</p></article>');
    const p = document.getElementById('p')!;
    expect(findBlockAt(text(p), opts)?.el).toBe(p);
    expect(findBlockAt(text(document.getElementById('a')), opts)?.el).toBe(p);
    expect(findBlockAt(p, opts)?.text).toBe('Read the docs before installing.');
  });

  it('прогон в смешанном элементе: текст и ссылка до вложенного абзаца', () => {
    page('<div id="cell">Intro text with <a id="a" href="#">a link</a><p id="p">Nested paragraph here.</p></div>');
    const run = findBlockAt(text(document.getElementById('a')), opts);
    expect(run?.run?.map((n) => n.textContent)).toEqual(['Intro text with ', 'a link']);
    expect(findBlockAt(text(document.getElementById('p')), opts)?.el.id).toBe('p');
  });

  it('ячейка таблицы и пункт списка', () => {
    page('<table><tr><td id="td">Cell text <b id="b">bold</b></td></tr></table><ul><li id="li">List item text</li></ul>');
    expect(findBlockAt(text(document.getElementById('b')), opts)?.el.id).toBe('td');
    expect(findBlockAt(text(document.getElementById('li')), opts)?.el.id).toBe('li');
  });

  it('не трогает поля, код, notranslate, contenteditable, перевод расширения, взятые блоки', () => {
    page(`
      <pre id="code">npm install</pre>
      <textarea id="ta">Some text</textarea>
      <div class="notranslate"><p id="nt">Do not translate this.</p></div>
      <div contenteditable="true"><p id="ce">Editable paragraph.</p></div>
      <p class="lmt-translation" id="tr">Перевод расширения.</p>
      <p id="taken" ${ID_ATTR}="5">Already taken paragraph.</p>`);
    for (const id of ['code', 'ta', 'nt', 'ce', 'tr', 'taken']) {
      expect(findBlockAt(text(document.getElementById(id)), opts), id).toBeNull();
    }
  });

  it('текст уже на целевом языке — не блок', () => {
    page('<p id="p">Этот абзац уже на русском языке и переводить его не нужно.</p>');
    expect(findBlockAt(text(document.getElementById('p')), opts)).toBeNull();
  });

  it('открытый shadowRoot', () => {
    page('<div id="host"></div>');
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    const p = document.createElement('p');
    p.textContent = 'Paragraph inside a shadow root.';
    root.append(p);
    expect(findBlockAt(text(p), opts)?.el).toBe(p);
  });
});

describe('previousBlockTexts', () => {
  it('блоки перед элементом по порядку, внешний блок вместо ссылки в нём, без полей и кода', () => {
    page(`
      <nav>Home · About</nav>
      <h2>Title</h2>
      <p>First paragraph with <a href="#">a link</a> inside.</p>
      <textarea>typed text</textarea>
      <pre>code block</pre>
      <section><p>Second paragraph.</p></section>
      <p id="target">Target paragraph.</p>
      <p>After.</p>`);
    expect(previousBlockTexts(document.getElementById('target')!, 3, () => null)).toEqual([
      'Title',
      'First paragraph with a link inside.',
      'Second paragraph.',
    ]);
  });

  it('у взятого блока — исходный текст из textOf (на странице может стоять перевод)', () => {
    page(`<p ${ID_ATTR}="1">Перевод абзаца</p><p id="target">Target.</p>`);
    expect(previousBlockTexts(document.getElementById('target')!, 2, () => 'Original paragraph.')).toEqual(['Original paragraph.']);
  });
});

describe('Renderer: перевод под абзацем у отдельного блока', () => {
  beforeEach(() => page('<p id="a">First <b>bold</b> text.</p><p id="b">Second text.</p>'));

  it('dual-блок показывается под абзацем при режиме «замена», остальные — заменой', () => {
    const r = new Renderer();
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    const ida = r.register(a, segment(a), { dual: true });
    const idb = r.register(b, segment(b));
    r.applyTranslation(ida, 'Первый <1>жирный</1> текст.');
    r.applyTranslation(idb, 'Второй текст.');
    expect(a.textContent).toBe('First bold text.');
    expect(a.nextElementSibling?.className).toBe('lmt-translation');
    expect(a.nextElementSibling?.textContent).toBe('Первый жирный текст.');
    expect(b.textContent).toBe('Второй текст.');
    expect(r.isDual(ida)).toBe(true);
    expect(r.isDual(idb)).toBe(false);
    expect(r.idAt(a.nextElementSibling!.firstChild!)).toBe(ida);
    expect(r.idAt(b.firstChild!)).toBe(idb);
  });

  it('«Показать оригинал» убирает и его перевод; новый dual-перевод при показанном оригинале виден сразу', () => {
    const r = new Renderer();
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    const ida = r.register(a, segment(a), { dual: true });
    r.applyTranslation(ida, 'Первый <1>жирный</1> текст.');
    r.showOriginal();
    expect(document.querySelectorAll('.lmt-translation')).toHaveLength(0);
    const idb = r.register(b, segment(b), { dual: true });
    r.applyTranslation(idb, 'Второй текст.');
    expect(b.nextElementSibling?.textContent).toBe('Второй текст.');
  });

  it('forget убирает перевод и пометку блока', () => {
    const r = new Renderer();
    const a = document.getElementById('a')!;
    const id = r.register(a, segment(a), { dual: true });
    r.applyTranslation(id, 'Первый <1>жирный</1> текст.');
    r.forget(id);
    expect(document.querySelectorAll('.lmt-translation')).toHaveLength(0);
    expect(a.hasAttribute(ID_ATTR)).toBe(false);
  });
});

describe('HoverTranslator', () => {
  let translated: Node[];
  let toggled: boolean;
  let hover: HoverTranslator;
  let target: HTMLElement;

  const move = (alt: boolean) => target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, composed: true, altKey: alt }));
  const key = (type: 'keydown' | 'keyup', name = 'Alt', repeat = false) =>
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: name, altKey: type === 'keydown' && name === 'Alt', repeat }));

  beforeEach(() => {
    vi.useFakeTimers();
    page('<p id="p">Hover me please.</p>');
    target = document.getElementById('p')!;
    translated = [];
    toggled = false;
    hover = new HoverTranslator(
      { translate: (node) => translated.push(node), toggleOff: () => toggled },
      150,
    );
    hover.setKey('Alt');
  });
  afterEach(() => {
    hover.setKey(null);
    vi.useRealTimers();
  });

  it('перевод только при зажатой клавише и после задержки', () => {
    move(false);
    vi.advanceTimersByTime(500);
    expect(translated).toEqual([]);
    move(true);
    vi.advanceTimersByTime(100);
    expect(translated).toEqual([]);
    vi.advanceTimersByTime(60);
    expect(translated).toEqual([target]);
  });

  it('движение над тем же абзацем не перезапускает задержку; отпускание клавиши отменяет', () => {
    move(true);
    vi.advanceTimersByTime(100);
    move(true);
    vi.advanceTimersByTime(60);
    expect(translated).toHaveLength(1);
    move(true);
    key('keyup');
    vi.advanceTimersByTime(500);
    expect(translated).toHaveLength(1);
  });

  it('нажатие клавиши над абзацем: перевод; над переведённым — убрать, без нового перевода', () => {
    move(false);
    key('keydown');
    vi.advanceTimersByTime(200);
    expect(translated).toHaveLength(1);
    toggled = true;
    key('keydown');
    vi.advanceTimersByTime(200);
    expect(translated).toHaveLength(1);
  });

  it('другая клавиша из настроек; выключение снимает слушатели', () => {
    hover.setKey('Shift');
    move(true); // Alt — не та клавиша
    vi.advanceTimersByTime(200);
    expect(translated).toEqual([]);
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, shiftKey: true }));
    vi.advanceTimersByTime(200);
    expect(translated).toHaveLength(1);
    hover.setKey(null);
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, shiftKey: true }));
    vi.advanceTimersByTime(200);
    expect(translated).toHaveLength(1);
    expect(hover.enabled).toBe(false);
  });
});
