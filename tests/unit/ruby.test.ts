// @vitest-environment jsdom
/** Фуригана и пиньинь на странице (ROADMAP шаг 7, часть В): расстановка <ruby> и точный возврат страницы. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RubySpan } from '@lm-translate/core';
import { applySpans, blockText, blocksWithHan, RubyMode, undoSpans } from '../../src/content/ruby';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('абзацы с иероглифами', () => {
  it('абзацы — ближайшие нестрочные предки; код, поля ввода, ruby страницы и переводы — мимо', () => {
    document.body.innerHTML = `
      <h1 id="h">見出し</h1>
      <div id="d">前文<p id="p">本文の<b>漢字</b>です。</p></div>
      <p>English only</p>
      <pre>漢字 in code</pre>
      <textarea>入力</textarea>
      <p id="r"><ruby>漢字<rt>かんじ</rt></ruby>と<span class="lmt-translation">иероглифы</span></p>
      <div contenteditable="true">編集</div>`;
    expect(blocksWithHan(document.body).map((b) => b.id)).toEqual(['h', 'd', 'p']);
  });

  it('текст абзаца — без текста вложенных блоков; позиции узлов', () => {
    document.body.innerHTML = '<div id="d">前文<p id="p">本文の<b>漢字</b>です。</p>後</div>';
    expect(blockText(document.getElementById('d')!).text).toBe('前文後');
    const p = blockText(document.getElementById('p')!);
    expect(p.text).toBe('本文の漢字です。');
    expect(p.pieces.map((x) => [x.start, x.data])).toEqual([
      [0, '本文の'],
      [3, '漢字'],
      [5, 'です。'],
    ]);
  });
});

describe('расстановка и снятие чтений', () => {
  const spans: RubySpan[] = [
    { start: 0, end: 2, reading: 'ほんぶん' },
    { start: 3, end: 5, reading: 'かんじ' },
  ];

  it('ruby — элементами; чтение — текстом (HTML не разбирается)', () => {
    document.body.innerHTML = '<p id="p">本文の<b>漢字</b>です。</p>';
    const block = blockText(document.getElementById('p')!);
    applySpans(block, [...spans, { start: 5, end: 6, reading: '<img src=x onerror=alert(1)>' }]);
    const p = document.getElementById('p')!;
    expect(p.innerHTML).toBe(
      '<ruby class="lmt-ruby">本文<rt>ほんぶん</rt></ruby>の<b><ruby class="lmt-ruby">漢字<rt>かんじ</rt></ruby></b>' +
        '<ruby class="lmt-ruby">で<rt>&lt;img src=x onerror=alert(1)&gt;</rt></ruby>す。',
    );
    expect(p.querySelector('img')).toBeNull();
  });

  it('снятие возвращает те же самые текстовые узлы — страница как была', () => {
    document.body.innerHTML = '<p id="p">本文の<b>漢字</b>です。</p>';
    const p = document.getElementById('p')!;
    const before = p.innerHTML;
    const nodes = [...p.childNodes, ...p.querySelector('b')!.childNodes];
    const applied = applySpans(blockText(p), spans);
    expect(p.querySelectorAll('ruby')).toHaveLength(2);
    undoSpans(applied);
    expect(p.innerHTML).toBe(before);
    expect([...p.childNodes, ...p.querySelector('b')!.childNodes]).toEqual(nodes);
    expect(p.childNodes[0]).toBe(nodes[0]);
  });

  it('отрезок через границу тегов и узел, изменённый сайтом, пропускаются', () => {
    document.body.innerHTML = '<p id="p">本<i>文</i>の漢字</p>';
    const p = document.getElementById('p')!;
    const block = blockText(p);
    (p.lastChild as Text).data = 'の漢字!'; // сайт поменял текст после запроса
    const applied = applySpans(block, [
      { start: 0, end: 2, reading: 'ほんぶん' },
      { start: 3, end: 5, reading: 'かんじ' },
    ]);
    expect(applied).toEqual([]);
    expect(p.querySelector('ruby')).toBeNull();
  });

  it('снятие после того, как сайт убрал абзац, не падает', () => {
    document.body.innerHTML = '<p id="p">漢字</p>';
    const p = document.getElementById('p')!;
    const applied = applySpans(blockText(p), [{ start: 0, end: 2, reading: 'かんじ' }]);
    p.remove();
    expect(() => undoSpans(applied)).not.toThrow();
  });
});

describe('режим чтений', () => {
  /** IntersectionObserver jsdom нет: свой, который «показывает» элементы по команде. */
  let observed: Element[];
  let fire: (els: Element[]) => void;
  beforeEach(() => {
    observed = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
          fire = (els) => callback(els.map((target) => ({ target, isIntersecting: true })));
        }
        observe(el: Element) {
          observed.push(el);
        }
        unobserve(el: Element) {
          observed = observed.filter((e) => e !== el);
        }
        disconnect() {
          observed = [];
        }
      },
    );
  });

  function setup(reply: (lang: string, texts: string[]) => RubySpan[][] = (_l, texts) => texts.map(() => [{ start: 0, end: 2, reading: 'よみ' }])) {
    const requests: { lang: string; locale: string; texts: string[] }[] = [];
    const quiet = vi.fn();
    const mode = new RubyMode({
      request: async (lang, locale, texts) => {
        requests.push({ lang, locale, texts });
        return reply(lang, texts);
      },
      quiet: <T,>(fn: () => T): T => {
        quiet();
        return fn();
      },
      pageLang: () => 'ja',
    });
    return { mode, requests, quiet };
  }

  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('абзацы вне экрана ждут прокрутки; японский и китайский — разными запросами', async () => {
    document.body.innerHTML = '<p id="a">漢字です</p><p id="b" lang="zh">汉字很好</p><p id="c">English</p>';
    const { mode, requests, quiet } = setup();
    mode.enable();
    await tick();
    expect(requests).toEqual([]);
    expect(observed.map((e) => e.id)).toEqual(['a', 'b']);
    fire([document.getElementById('a')!, document.getElementById('b')!]);
    await tick();
    await tick();
    expect(requests).toEqual([
      { lang: 'ja', locale: 'zh', texts: ['漢字です'] },
      { lang: 'zh', locale: 'zh', texts: ['汉字很好'] },
    ]);
    expect(document.querySelectorAll('ruby.lmt-ruby')).toHaveLength(2);
    // Изменения DOM — через quiet наблюдателя перевода.
    expect(quiet).toHaveBeenCalled();
    expect(mode.status()).toEqual({ on: true, done: 2, total: 2, error: null });
  });

  it('выключение — страница как до включения; ошибка словаря видна в состоянии', async () => {
    document.body.innerHTML = '<p id="a">漢字です</p>';
    const before = document.body.innerHTML;
    const { mode } = setup();
    mode.enable();
    fire([document.getElementById('a')!]);
    await tick();
    await tick();
    expect(document.body.innerHTML).not.toBe(before);
    mode.disable();
    expect(document.body.innerHTML).toBe(before);
    expect(mode.status()).toEqual({ on: false, done: 0, total: 0, error: null });

    const failing = new RubyMode({
      request: async () => {
        throw new Error('Нет словаря');
      },
      quiet: (fn) => fn(),
      pageLang: () => 'ja',
    });
    failing.enable();
    fire([document.getElementById('a')!]);
    await tick();
    await tick();
    expect(failing.status().error).toBe('Нет словаря');
    failing.disable();
  });

  it('размер чтений — переменная CSS', () => {
    const { mode } = setup();
    mode.setScale(60);
    expect(document.documentElement.style.getPropertyValue('--lmt-rt-scale')).toBe('0.6');
  });
});
