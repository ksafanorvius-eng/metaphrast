// @vitest-environment jsdom
/** Помощник (ROADMAP шаг 6): показ ответа, текст страницы, что получает ядро. */
import { afterEach, describe, expect, it } from 'vitest';
import { assistantInput } from '../../src/background/assistant';
import { pageBlocks, readCount, selectionFocus, visibleIndices } from '../../src/content/page-context';
import type { PageContext } from '../../src/shared/messages';
import { renderAnswer } from '../../src/sidepanel/answer-view';

afterEach(() => document.body.replaceChildren());

describe('показ ответа', () => {
  it('абзацы, списки, нумерация, заголовок и жирный', () => {
    const box = document.createElement('div');
    renderAnswer(box, '# Итог\n**Мара** ведёт книги.\nВторая строка.\n\n- первый\n- **второй**\n\n1. раз\n2) два\nКонец.');
    expect([...box.children].map((el) => el.localName)).toEqual(['p', 'p', 'ul', 'ol', 'p']);
    expect(box.children[0]!.innerHTML).toBe('<strong>Итог</strong>');
    expect(box.children[1]!.innerHTML).toBe('<strong>Мара</strong> ведёт книги.<br>Вторая строка.');
    expect([...box.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['первый', 'второй']);
    expect(box.querySelector('ul li strong')!.textContent).toBe('второй');
    expect([...box.querySelectorAll('ol li')].map((li) => li.textContent)).toEqual(['раз', 'два']);
  });

  it('HTML из ответа остаётся текстом', () => {
    const box = document.createElement('div');
    renderAnswer(box, 'Смотрите <img src=x onerror="alert(1)"> и <script>alert(2)</script> **<b>жирное</b>**');
    expect(box.querySelector('img, script, b')).toBeNull();
    expect(box.textContent).toBe('Смотрите <img src=x onerror="alert(1)"> и <script>alert(2)</script> <b>жирное</b>');
  });

  it('повторный показ заменяет прежний ответ', () => {
    const box = document.createElement('div');
    renderAnswer(box, 'Раз');
    renderAnswer(box, 'Два');
    expect(box.textContent).toBe('Два');
  });
});

describe('текст страницы', () => {
  function page(): HTMLElement[] {
    document.body.innerHTML = `
      <h1>Title of the story</h1>
      <p id="a">First paragraph about the harbor.</p>
      <p id="b">Here is Bessick. Later he stole the oil.</p>
      <p id="c">Последний абзац на русском.</p>`;
    return ['a', 'b', 'c'].map((id) => document.getElementById(id)!);
  }

  it('все абзацы по порядку, переведённые — в оригинале, язык не фильтруется', () => {
    const [a] = page();
    a!.textContent = '[RU] Первый абзац о гавани.';
    a!.setAttribute('data-lmt-id', '1');
    const blocks = pageBlocks(document.body, [{ el: a!, source: 'First <1>paragraph</1> about the harbor.' }]);
    expect(blocks.map((b) => b.text)).toEqual([
      'Title of the story',
      'First paragraph about the harbor.',
      'Here is Bessick. Later he stole the oil.',
      'Последний абзац на русском.',
    ]);
    expect(blocks[1]!.inDom).toBe(false);
    expect(blocks[2]!.inDom).toBe(true);
  });

  it('выделение: абзац и знаки до конца выделения', () => {
    const [, b] = page();
    const blocks = pageBlocks(document.body, []);
    const text = b!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 'Here is '.length);
    range.setEnd(text, 'Here is Bessick'.length);
    expect(selectionFocus(blocks, range)).toEqual({ focus: 2, offset: 'Here is Bessick'.length });
  });

  it('видимые и прочитанные абзацы — по положению на экране', () => {
    const els = page();
    const tops: Record<string, number> = { a: 100, b: 500, c: 1200 };
    for (const el of [...els, document.querySelector('h1')!]) {
      const top = tops[el.id] ?? 10;
      el.getBoundingClientRect = () => ({ top, bottom: top + 50, height: 50, left: 0, right: 100, width: 100, x: 0, y: top, toJSON() {} }) as DOMRect;
    }
    const blocks = pageBlocks(document.body, []);
    expect(visibleIndices(blocks, 800)).toEqual([0, 1, 2]);
    expect(readCount(blocks, 800)).toBe(3);
    expect(readCount(blocks, 300)).toBe(2);
  });
});

describe('что получает ядро', () => {
  const context: PageContext = {
    url: 'https://example.com/',
    title: 'Story',
    sourceLang: 'en',
    paragraphs: ['a', 'Here is Bessick. Later he stole the oil.', 'c'],
    visible: [1],
    selection: { text: 'Bessick', focus: 1, offset: 'Here is Bessick'.length },
  };

  it('«кто это?» — только текст до выделения', () => {
    expect(assistantInput({ task: 'who' }, context, 'ru')).toMatchObject({
      task: 'who',
      paragraphs: ['a', 'Here is Bessick'],
      fragment: 'Bessick',
      focus: 1,
      targetLang: 'ru',
      title: 'Story',
    });
  });

  it('объяснение и вопрос — вся страница', () => {
    expect(assistantInput({ task: 'explain' }, context, 'ru').paragraphs).toEqual(context.paragraphs);
    expect(assistantInput({ task: 'question', question: 'Кто?' }, context, 'ru')).toMatchObject({ question: 'Кто?', visible: [1] });
  });
});
