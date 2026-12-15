// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { buildTranslation, restoreOriginal, segment } from '../../src/content/segmenter';

function block(html: string): HTMLElement {
  document.body.innerHTML = `<p>${html}</p>`; // фикстура теста, не ответ модели
  return document.querySelector('p')!;
}

function apply(el: HTMLElement, translation: string): boolean {
  const seg = segment(el);
  const nodes = buildTranslation(seg, translation, document);
  if (!nodes) return false;
  el.replaceChildren(...nodes);
  return true;
}

describe('segment', () => {
  it('пример из SPEC', () => {
    const el = block('Read <a href="/docs">the docs</a> before <b>installing</b>.');
    expect(segment(el).text).toBe('Read <1>the docs</1> before <2>installing</2>.');
  });

  it('вложенные элементы', () => {
    const el = block('A <a href="#">link with <em>emphasis</em></a> here');
    expect(segment(el).text).toBe('A <1>link with <2>emphasis</2></1> here');
  });

  it('одиночные: br, img, inline code', () => {
    const el = block('Run <code>npm install</code> now<br>Then <img src="x.png" alt=""> done');
    expect(segment(el).text).toBe('Run <x1/> now<x2/>Then <x3/> done');
  });

  it('элемент без букв (сноска [1], число) — одиночная метка', () => {
    const el = block('Python<sup><a href="#cite-1">[1]</a></sup> was released in <b>1991</b>.');
    expect(segment(el).text).toBe('Python<x1/> was released in <x2/>.');
  });

  it('span без атрибутов прозрачен, со стилем — парный', () => {
    const el = block('Plain <span>inner</span> and <span class="hl">styled</span>');
    expect(segment(el).text).toBe('Plain inner and <1>styled</1>');
  });

  it('translate="no" и notranslate — одиночные метки', () => {
    const el = block('Use <span translate="no">GitHub Actions</span> and <b class="notranslate">Vitest</b>');
    expect(segment(el).text).toBe('Use <x1/> and <x2/>');
  });

  it('ruby: подписи фуриганы не попадают в текст', () => {
    const el = block('<ruby>漢字<rt>かんじ</rt></ruby>を読む');
    expect(segment(el).text).toBe('漢字を読む');
  });

  it('пробелы схлопываются', () => {
    const el = block('  Many\n   <b>bold</b>\n  words  ');
    expect(segment(el).text).toBe('Many <1>bold</1> words');
  });

  it('текст страницы, похожий на метки, — без форматирования', () => {
    const el = block('Tag <code>x</code> and literal &lt;1&gt; text');
    const seg = segment(el);
    expect(seg.slots.size).toBe(0);
    expect(seg.text).toBe('Tag x and literal <1> text');
  });
});

describe('buildTranslation и restoreOriginal', () => {
  it('ссылка остаётся тем же элементом, с обработчиком', () => {
    const el = block('Read <a href="/docs">the docs</a> before <b>installing</b>.');
    const link = el.querySelector('a')!;
    const onClick = vi.fn();
    link.addEventListener('click', onClick);

    expect(apply(el, 'Прочитайте <1>документацию</1> перед <2>установкой</2>.')).toBe(true);
    expect(el.innerHTML).toBe('Прочитайте <a href="/docs">документацию</a> перед <b>установкой</b>.');
    expect(el.querySelector('a')).toBe(link);
    link.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('порядок меток может меняться', () => {
    const el = block('<b>Bold</b> then <i>italic</i>');
    expect(apply(el, '<2>Курсив</2>, затем <1>жирный</1>')).toBe(true);
    expect(el.innerHTML).toBe('<i>Курсив</i>, затем <b>жирный</b>');
  });

  it('одиночные элементы возвращаются как есть', () => {
    const el = block('Run <code>npm install</code> now<br>done');
    const code = el.querySelector('code')!;
    expect(apply(el, 'Выполните <x1/> сейчас<x2/>готово')).toBe(true);
    expect(el.innerHTML).toBe('Выполните <code>npm install</code> сейчас<br>готово');
    expect(el.querySelector('code')).toBe(code);
  });

  it('без потерь: тот же текст с метками даёт исходный DOM', () => {
    const html = 'A <a href="#x">link with <em>emphasis</em></a>, <code>code</code> and <strong>strong</strong>.';
    const el = block(html);
    expect(apply(el, segment(el).text)).toBe(true);
    expect(el.innerHTML).toBe(html);
  });

  it('сломанные метки → null, DOM не тронут', () => {
    const el = block('Read <a href="/docs">the docs</a> before <b>installing</b>.');
    const seg = segment(el);
    const before = el.innerHTML;
    expect(buildTranslation(seg, 'Прочитайте документацию перед <2>установкой</2>.', document)).toBeNull();
    expect(buildTranslation(seg, '<1>а <2>б</1></2>', document)).toBeNull();
    expect(el.innerHTML).toBe(before);
  });

  it('HTML в ответе модели остаётся текстом', () => {
    const el = block('Hello <b>world</b>');
    expect(apply(el, 'Привет <1><img src=x onerror=alert(1)>мир</1>')).toBe(true);
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('b')!.textContent).toBe('<img src=x onerror=alert(1)>мир');
  });

  it('restoreOriginal возвращает исходную структуру и те же узлы', () => {
    const html = 'Plain <span>inner <a href="#">link</a></span> and <b>bold <i>it</i></b>.';
    const el = block(html);
    const link = el.querySelector('a')!;
    const seg = segment(el);
    el.replaceChildren(...buildTranslation(seg, 'Просто внутри <1>ссылка</1> и <2>жирный <3>курсив</3></2>.', document)!);
    expect(el.innerHTML).not.toBe(html);
    restoreOriginal(seg);
    expect(el.innerHTML).toBe(html);
    expect(el.querySelector('a')).toBe(link);
  });

  it('перевод можно применить повторно после отката', () => {
    const el = block('Read <a href="/docs">the docs</a>.');
    const seg = segment(el);
    const t = 'Прочитайте <1>документацию</1>.';
    el.replaceChildren(...buildTranslation(seg, t, document)!);
    restoreOriginal(seg);
    el.replaceChildren(...buildTranslation(seg, t, document)!);
    expect(el.innerHTML).toBe('Прочитайте <a href="/docs">документацию</a>.');
  });
});

describe('выделение одного служебного слова (ROADMAP шаг 8)', () => {
  it('em вокруг «and» растворяется в тексте: модели не мешает метка', () => {
    const el = block('can both automate <em>and</em> augment your work');
    const seg = segment(el);
    expect(seg.text).toBe('can both automate and augment your work');
    expect(seg.slots.size).toBe(0);
  });

  it('выделенное слово со смыслом остаётся меткой', () => {
    const el = block('The project provides the <em>what</em> and the <strong>Update</strong> button');
    expect(segment(el).text).toBe('The project provides the <1>what</1> and the <2>Update</2> button');
  });

  it('ссылка на служебное слово — всё равно метка (ссылку нельзя потерять)', () => {
    const el = block('Read <a href="#">and</a> go');
    expect(segment(el).text).toBe('Read <1>and</1> go');
  });

  it('откат возвращает em на место', () => {
    const el = block('both automate <em>and</em> augment');
    const before = el.innerHTML;
    const seg = segment(el);
    const nodes = buildTranslation(seg, 'как автоматизировать, так и усилить', document)!;
    el.replaceChildren(...nodes);
    expect(el.querySelector('em')).toBeNull();
    restoreOriginal(seg);
    expect(el.innerHTML).toBe(before);
  });
});

describe('названия кнопок: оригинал в скобках (ROADMAP шаг 8)', () => {
  function translate(html: string, translation: string, hints = true): HTMLElement {
    const el = block(html);
    const seg = segment(el);
    el.replaceChildren(...buildTranslation(seg, translation, document, false, hints)!);
    return el;
  }

  it('короткое жирное с заглавной внутри предложения — подсказка после перевода', () => {
    const el = translate('Then go to <b>Settings &gt; Capabilities</b>.', 'Затем перейдите в <1>Настройки > Возможности</1>.');
    expect(el.textContent).toBe('Затем перейдите в Настройки > Возможности (Settings > Capabilities).');
    expect(el.querySelector('.lmt-hint')!.textContent).toBe(' (Settings > Capabilities)');
    expect(el.querySelector('b')!.textContent).toBe('Настройки > Возможности');
  });

  it('какие выделения считаются названиями', () => {
    const labels = (html: string) => [...segment(block(html)).labels.values()];
    expect(labels('Click <strong>Update</strong> on the new version')).toEqual(['Update']);
    expect(labels('Turn on <strong>Create and edit files</strong> first')).toEqual(['Create and edit files']);
    expect(labels('<strong>Dictation.</strong> Talk through a problem')).toEqual([]); // вступление в начале блока
    expect(labels('Claude can work with <strong>your actual files</strong> now')).toEqual([]); // строчная буква
    expect(labels('This is <strong>A Very Long Bold Phrase Of Many Words</strong> here')).toEqual([]);
    expect(labels('Open <a href="#"><strong>Settings</strong></a> now')).toEqual([]); // ссылка
    expect(labels('Press <em>Enter</em> to send')).toEqual([]); // курсив — не кнопка
  });

  it('название не перевелось (Claude Code) — подсказки нет', () => {
    const el = translate('Open <b>Claude Code</b> in a terminal', 'Откройте <1>Claude Code</1> в терминале');
    expect(el.querySelector('.lmt-hint')).toBeNull();
  });

  it('hints = false — без подсказок', () => {
    const el = translate('Click <b>Update</b> now', 'Нажмите <1>Обновить</1> сейчас', false);
    expect(el.querySelector('.lmt-hint')).toBeNull();
  });

  it('подсказка — текстовый узел, разметка из оригинала не исполняется', () => {
    const el = translate('Click <b>&lt;img src=x onerror=alert(1)&gt; X</b> now', 'Нажмите <1>Y</1> сейчас');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('.lmt-hint')!.textContent).toBe(' (<img src=x onerror=alert(1)> X)');
  });

  it('откат убирает подсказку', () => {
    const el = block('Click <b>Update</b> now');
    const before = el.innerHTML;
    const seg = segment(el);
    el.replaceChildren(...buildTranslation(seg, 'Нажмите <1>Обновить</1> сейчас', document, false, true)!);
    restoreOriginal(seg);
    expect(el.innerHTML).toBe(before);
  });
});
