// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { RUN_ATTR, collectBlocks, unwrapRun, wrapRun } from '../../src/content/collector';

function texts(targetLang = 'ru', isVisible?: (el: HTMLElement) => boolean): string[] {
  return collectBlocks(document.body, { targetLang, isVisible }).map((b) => b.text);
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe('collectBlocks', () => {
  it('находит абзацы, заголовки, элементы списков и ячейки', () => {
    document.body.innerHTML = `
      <h1>Title here</h1>
      <p>Read <a href="/docs">the docs</a> before <b>installing</b>.</p>
      <ul><li>First item</li><li>Second item</li></ul>
      <table><tr><th>Name</th><td>Value cell</td></tr></table>`;
    expect(texts()).toEqual(['Title here', 'Read the docs before installing.', 'First item', 'Second item', 'Name', 'Value cell']);
  });

  it('div с прямым текстом — блок, контейнер — нет', () => {
    document.body.innerHTML = `
      <div class="wrap">
        <div>Plain div text with <span>span</span></div>
        <div><p>Inside paragraph</p></div>
      </div>`;
    expect(texts()).toEqual(['Plain div text with span', 'Inside paragraph']);
  });

  it('ссылка рядом с вложенным списком берётся отдельным блоком', () => {
    document.body.innerHTML = `<ul><li><a href="#a">Section link</a><ul><li>Nested item</li></ul></li></ul>`;
    expect(texts()).toEqual(['Section link', 'Nested item']);
  });

  it('пропускает код, скрипты, поля ввода, translate=no, notranslate, contenteditable', () => {
    document.body.innerHTML = `
      <script>var x = "Some script";</script>
      <style>.a { content: "style text"; }</style>
      <pre>Preformatted code text</pre>
      <code>inlineCode block</code>
      <textarea>Text area</textarea>
      <div translate="no"><p>Do not translate</p></div>
      <p class="notranslate">Brand Name</p>
      <div contenteditable="true"><p>Editable text</p></div>
      <p>Normal text</p>`;
    expect(texts()).toEqual(['Normal text']);
  });

  it('пропускает текст без букв и текст на целевом языке', () => {
    document.body.innerHTML = `
      <p>12 345,67</p>
      <p>https://example.com/path?q=1</p>
      <p>www.example.com</p>
      <p>user@example.com</p>
      <p>Уже по-русски написано</p>
      <p>English sentence with https://example.com inside</p>`;
    expect(texts()).toEqual(['English sentence with https://example.com inside']);
  });

  it('пропускает уже обработанные блоки (data-lmt-id)', () => {
    document.body.innerHTML = `<p data-lmt-id="1">Done</p><p>Not yet</p>`;
    expect(texts()).toEqual(['Not yet']);
  });

  it('схлопывает пробелы и переводы строк', () => {
    document.body.innerHTML = `<p>  Many
         spaces\there  </p>`;
    expect(texts()).toEqual(['Many spaces here']);
  });

  it('обходит открытый shadowRoot', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const p = document.createElement('p');
    p.textContent = 'Inside shadow';
    shadow.append(p);
    expect(texts()).toEqual(['Inside shadow']);
  });

  it('фильтр видимости: невидимые блоки не берутся и не мешают соседям', () => {
    document.body.innerHTML = `<p id="a">Visible one</p><p id="b">Hidden one</p><p id="c">Visible two</p>`;
    expect(texts('ru', (el) => el.id !== 'b')).toEqual(['Visible one', 'Visible two']);
  });

  it('смешанная ячейка: текст со ссылками и сносками — один прогон, абзац ниже — отдельно', () => {
    // как ячейка float в статье Википедии о Python
    document.body.innerHTML = `<table><tr><td>64-bit <a href="/d">double-precision floating-point number</a>
      (<a href="/i">IEEE 754</a> number with 53 bits of precision).<sup><a href="#c105">[105]</a></sup>
      Python's built-in type <code>memoryview</code> does support floats.
      <span style="font-size:85%">16-bit bfloat is supported in several packages.</span>
      <p>Most implementations of Python choose double.</p></td></tr></table>`;
    const blocks = collectBlocks(document.body, { targetLang: 'ru' });
    expect(blocks.map((b) => [b.text, b.run ? 'run' : b.el.localName])).toEqual([
      [
        "64-bit double-precision floating-point number (IEEE 754 number with 53 bits of precision).[105] Python's built-in type memoryview does support floats. 16-bit bfloat is supported in several packages.",
        'run',
      ],
      ['Most implementations of Python choose double.', 'p'],
    ]);
    const run = blocks[0]!.run!;
    expect(run[0]!.nodeType).toBe(Node.TEXT_NODE);
    expect((run[run.length - 1] as Element).localName).toBe('span');
  });

  it('пункт списка с текстом и вложенным списком: текст пункта — прогон', () => {
    document.body.innerHTML = `<ul><li>Plain item text with <a href="#">a link</a><ul><li>Nested item</li></ul></li></ul>`;
    const blocks = collectBlocks(document.body, { targetLang: 'ru' });
    expect(blocks.map((b) => [b.text, Boolean(b.run)])).toEqual([
      ['Plain item text with a link', true],
      ['Nested item', false],
    ]);
  });

  it('несколько прогонов между блочными детьми', () => {
    document.body.innerHTML = `<div>First run <b>bold</b><div>Inner block</div>Second run</div>`;
    expect(texts()).toEqual(['First run bold', 'Second run', 'Inner block']);
  });

  it('wrapRun и unwrapRun возвращают DOM к исходному', () => {
    document.body.innerHTML = `<div>Text <a href="#">link</a> more<p>Para</p></div>`;
    const before = document.body.innerHTML;
    const [runBlock] = collectBlocks(document.body, { targetLang: 'ru' });
    const wrapper = wrapRun(runBlock!.run!);
    expect(wrapper.hasAttribute(RUN_ATTR)).toBe(true);
    expect(wrapper.textContent).toBe('Text link more');
    expect(document.querySelector('div')!.firstChild).toBe(wrapper);
    unwrapRun(wrapper);
    expect(document.body.innerHTML).toBe(before);
  });

  it('обёрнутый и взятый прогон второй раз не собирается', () => {
    document.body.innerHTML = `<div>Text <a href="#">link</a><p>Para</p></div>`;
    const [runBlock] = collectBlocks(document.body, { targetLang: 'ru' });
    wrapRun(runBlock!.run!).setAttribute('data-lmt-id', '1');
    document.querySelector('p')!.setAttribute('data-lmt-id', '2');
    expect(texts()).toEqual([]);
  });

  it('японский текст собирается для перевода на русский', () => {
    document.body.innerHTML = `<p>今日はいい天気です。</p>`;
    expect(texts('ru')).toEqual(['今日はいい天気です。']);
  });
});
