// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { TRANSLATION_CLASS, collectBlocks, wrapRun } from '../../src/content/collector';
import { ID_ATTR, Renderer } from '../../src/content/renderer';
import { buildTranslation, segment } from '../../src/content/segmenter';

const originalHtml = 'Read <a id="docs" href="/docs">the docs</a> before <b>installing</b>.';
const translated = 'Прочитайте <1>документацию</1> перед <2>установкой</2>.';

beforeEach(() => {
  document.body.innerHTML = `<p id="p">${originalHtml}</p>`; // фикстура теста
});

function p(): HTMLParagraphElement {
  return document.querySelector('#p')!;
}

function translate(r: Renderer, el: HTMLElement, text: string): string {
  const id = r.register(el, segment(el));
  r.markPending(id);
  r.applyTranslation(id, text);
  return id;
}

describe('buildTranslation с копиями', () => {
  it('оригинал не трогается, ссылка в переводе — копия без id', () => {
    const link = p().querySelector('a')!;
    const nodes = buildTranslation(segment(p()), translated, document, true)!;
    const box = document.createElement('div');
    box.append(...nodes);
    expect(p().innerHTML).toBe(originalHtml);
    const copy = box.querySelector('a')!;
    expect(copy).not.toBe(link);
    expect(copy.getAttribute('href')).toBe('/docs');
    expect(copy.hasAttribute('id')).toBe(false);
    expect(box.innerHTML).toBe('Прочитайте <a href="/docs">документацию</a> перед <b>установкой</b>.');
  });
});

describe('Renderer: оригинал + перевод', () => {
  it('перевод — соседний элемент с тем же тегом, оригинал без изменений', () => {
    const r = new Renderer();
    r.setMode('dual');
    translate(r, p(), translated);
    expect(p().innerHTML).toBe(originalHtml);
    const box = p().nextElementSibling as HTMLElement;
    expect(box.localName).toBe('p');
    expect(box.className).toBe(TRANSLATION_CLASS);
    expect(box.textContent).toBe('Прочитайте документацию перед установкой.');
    expect(r.stats().done).toBe(1);
  });

  it('ячейка таблицы — перевод внутри ячейки, а не новой ячейкой', () => {
    document.body.innerHTML = '<table><tr><td id="c">Hello <b>world</b></td></tr></table>';
    const td = document.querySelector<HTMLElement>('#c')!;
    const r = new Renderer();
    r.setMode('dual');
    translate(r, td, 'Привет <1>мир</1>');
    expect(document.querySelectorAll('td')).toHaveLength(1);
    expect(td.innerHTML).toBe(`Hello <b>world</b><span class="${TRANSLATION_CLASS}">Привет <b>мир</b></span>`);
  });

  it('прогон в смешанном элементе — перевод после обёртки', () => {
    document.body.innerHTML = '<div id="cell">Some <a href="#">text</a><p>Para</p></div>';
    const cell = document.querySelector('#cell')!;
    const run = collectBlocks(document.body, { targetLang: 'ru' }).find((b) => b.run)!;
    const wrapper = wrapRun(run.run!);
    const r = new Renderer();
    r.setMode('dual');
    translate(r, wrapper, 'Немного <1>текста</1>');
    expect(wrapper.nextElementSibling?.className).toBe(TRANSLATION_CLASS);
    expect(wrapper.textContent).toBe('Some text');
    r.showOriginal();
    expect(cell.querySelector(`.${TRANSLATION_CLASS}`)).toBeNull();
  });

  it('«Показать оригинал» убирает перевод, повторное включение возвращает', () => {
    const r = new Renderer();
    r.setMode('dual');
    translate(r, p(), translated);
    r.showOriginal();
    expect(document.querySelector(`.${TRANSLATION_CLASS}`)).toBeNull();
    expect(document.body.innerHTML).toBe(`<p id="p" ${ID_ATTR}="1">${originalHtml}</p>`);
    r.showTranslation();
    expect(document.querySelectorAll(`.${TRANSLATION_CLASS}`)).toHaveLength(1);
  });

  it('смена режима на лету: замена ⇄ оригинал + перевод', () => {
    const r = new Renderer();
    const link = p().querySelector('a')!;
    translate(r, p(), translated);
    expect(p().textContent).toBe('Прочитайте документацию перед установкой.');

    r.setMode('dual');
    expect(p().innerHTML).toBe(originalHtml);
    expect(p().querySelector('a')).toBe(link);
    expect(p().nextElementSibling?.textContent).toBe('Прочитайте документацию перед установкой.');

    r.setMode('replace');
    expect(document.querySelector(`.${TRANSLATION_CLASS}`)).toBeNull();
    expect(p().textContent).toBe('Прочитайте документацию перед установкой.');
    expect(p().querySelector('a')).toBe(link);

    r.reset();
    expect(p().innerHTML).toBe(originalHtml);
  });

  it('пункт нумерованного списка — перевод тоже li', () => {
    document.body.innerHTML = '<ol><li id="i">First</li><li>Second</li></ol>';
    const r = new Renderer();
    r.setMode('dual');
    translate(r, document.querySelector<HTMLElement>('#i')!, 'Первый');
    const items = document.querySelectorAll('li');
    expect(items).toHaveLength(3);
    expect(items[1]!.className).toBe(TRANSLATION_CLASS);
  });

  it('обход страницы не берёт перевод расширения как новый блок', () => {
    const r = new Renderer();
    r.setMode('dual');
    translate(r, p(), 'Read the docs (copy)');
    expect(collectBlocks(document.body, { targetLang: 'ru' })).toEqual([]);
  });
});

describe('Renderer.forget и dropDetached', () => {
  it('forget снимает пометки и перевод рядом, возвращает элемент для нового поиска', () => {
    const r = new Renderer();
    r.setMode('dual');
    const id = translate(r, p(), translated);
    expect(r.forget(id)).toBe(p());
    expect(p().hasAttribute(ID_ATTR)).toBe(false);
    expect(document.querySelector(`.${TRANSLATION_CLASS}`)).toBeNull();
    expect(r.has(id)).toBe(false);
    expect(r.stats().total).toBe(0);
  });

  it('forget для прогона снимает обёртку и возвращает родителя', () => {
    document.body.innerHTML = '<div id="d">Loose text<p>Para</p></div>';
    const d = document.querySelector('#d')!;
    const run = collectBlocks(document.body, { targetLang: 'ru' }).find((b) => b.run)!;
    const wrapper = wrapRun(run.run!);
    const r = new Renderer();
    const id = r.register(wrapper, segment(wrapper));
    expect(r.forget(id)).toBe(d);
    expect(d.innerHTML).toBe('Loose text<p>Para</p>');
  });

  it('dropDetached убирает блоки, которые сайт удалил', () => {
    document.body.innerHTML = '<p id="a">One</p><p id="b">Two</p>';
    const r = new Renderer();
    const a = r.register(document.querySelector('#a')!, segment(document.querySelector('#a')!));
    r.register(document.querySelector('#b')!, segment(document.querySelector('#b')!));
    document.querySelector('#a')!.remove();
    expect(r.dropDetached()).toEqual([a]);
    expect(r.stats().total).toBe(1);
  });
});
