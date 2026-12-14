// @vitest-environment jsdom
/** Режим изучения на странице (ROADMAP шаг 7): текст абзаца под кликом, карточка слова, сохранение, «Слова». */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VocabEntry, WordInfo } from '@lm-translate/core';
import { LearnMode, paragraphAt, scriptLang } from '../../src/content/learn-mode';
import { WordCard } from '../../src/content/word-card';
import type { ContentToWorker } from '../../src/shared/messages';
import { filterWords, renderWords } from '../../src/sidepanel/words-view';
import { loadVocab, removeWord, saveWord } from '../../src/shared/vocab-storage';

/** chrome.storage.local в памяти. */
function stubStorage(): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
        set: async (items: Record<string, unknown>) => Object.assign(data, structuredClone(items)),
      },
    },
  });
  return data;
}

function textNode(selector: string): Text {
  const node = document.querySelector(selector)!.firstChild;
  if (!(node instanceof Text)) throw new Error('нет текста');
  return node;
}

const WORD: WordInfo = {
  lang: 'ja',
  start: 6,
  end: 12,
  surface: '暮らしている',
  lemma: '暮らす',
  reading: 'くらす',
  ruby: [{ start: 0, end: 1, reading: 'く' }],
  lemmaRuby: [{ start: 0, end: 1, reading: 'く' }],
  grammar: [
    { form: 'te', text: 'て-форма' },
    { form: 'te-iru', text: '-ている: действие длится' },
  ],
  pos: ['глагол (годан)'],
  senses: [
    { label: 'глагол (годан)', glosses: ['to live', 'to lead a life'] },
    { label: 'глагол (годан)', glosses: ['to make a living'] },
  ],
  entryId: 'ja:1',
  source: 'JMdict © EDRDG, CC BY-SA 4.0 (www.edrdg.org)',
};

beforeEach(() => stubStorage());
afterEach(() => {
  document.body.replaceChildren();
  for (const el of document.querySelectorAll('lmt-word-card, lmt-learn-badge')) el.remove();
  vi.unstubAllGlobals();
});

describe('текст абзаца под кликом', () => {
  it('абзац целиком, без подписей фуриганы и вставленного перевода; позиция клика', () => {
    document.body.innerHTML =
      '<p>祖父と<ruby>二人<rt>ふたり</rt></ruby>で<b id="w">暮らしている</b>。<span class="lmt-translation">Живу с дедом.</span></p>';
    const paragraph = paragraphAt(textNode('#w'), 2)!;
    expect(paragraph.text).toBe('祖父と二人で暮らしている。');
    expect(paragraph.offset).toBe(8);
    expect(paragraph.range(6, 12)!.toString()).toBe('暮らしている');
    // Range подсветки — по DOM: подпись <rt> внутри него остаётся (на странице она не выделяется).
    expect(paragraph.range(0, 3)!.toString()).toBe('祖父と');
  });

  it('клик внутри подписи фуриганы или перевода — не слово страницы', () => {
    document.body.innerHTML = '<p><ruby>二人<rt id="rt">ふたり</rt></ruby><span class="lmt-translation" id="tr">Двое</span></p>';
    expect(paragraphAt(textNode('#rt'), 1)).toBeNull();
    expect(paragraphAt(textNode('#tr'), 1)).toBeNull();
  });

  it('длинный абзац — кусок вокруг клика, позиции согласованы', () => {
    document.body.innerHTML = `<p>${'a'.repeat(5000)}<b id="w">WORD</b>${'b'.repeat(5000)}</p>`;
    const paragraph = paragraphAt(textNode('#w'), 1)!;
    expect(paragraph.text.length).toBe(3000);
    expect(paragraph.text.slice(paragraph.offset - 1, paragraph.offset + 3)).toBe('WORD');
    expect(paragraph.range(paragraph.offset - 1, paragraph.offset + 3)!.toString()).toBe('WORD');
  });

  it('язык по письменности: кана — японский, иероглифы без каны — китайский', () => {
    expect(scriptLang('私は学生です', 'en')).toBe('ja');
    expect(scriptLang('我们开通了', 'en')).toBe('zh');
    expect(scriptLang('漢字', 'ja')).toBe('ja');
    expect(scriptLang('開通', 'zh-TW')).toBe('zh-TW');
    expect(scriptLang('hello', 'en')).toBeNull();
  });
});

describe('карточка слова', () => {
  it('слово с ruby, словарная форма, грамматика и значения — элементами, без HTML', () => {
    const card = new WordCard();
    card.open(null, 'LM Translate');
    card.showWord({ ...WORD, senses: [{ label: '', glosses: ['<img src=x onerror="alert(1)">'] }] });
    const root = card.root!;
    expect(root.querySelector('.word ruby')!.textContent).toBe('暮く');
    expect(root.querySelector('.word rt')!.textContent).toBe('く');
    expect(root.querySelector('.lemma')!.textContent).toBe('→ 暮らす 【くらす】');
    expect([...root.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['て-форма', '-ている: действие длится']);
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('ol li')!.textContent).toBe('<img src=x onerror="alert(1)">');
    expect(root.querySelector('.source')!.textContent).toBe('JMdict © EDRDG, CC BY-SA 4.0');
    card.close();
  });

  it('ответы модели: значение здесь, выбранное значение, перевод значений и предложения; прочерки в конце', () => {
    const card = new WordCard();
    card.open(null, 'LM Translate');
    card.showWord(WORD);
    card.setContext('живу');
    card.setSense(1);
    card.setSenses(['жить; вести жизнь', 'зарабатывать на жизнь']);
    card.finish();
    const root = card.root!;
    expect(root.querySelector('.context')!.textContent).toBe('живу');
    expect([...root.querySelectorAll('ol li')].map((li) => li.className)).toEqual(['', 'chosen']);
    expect(root.querySelector('ol li .gloss')!.textContent).toBe('жить; вести жизнь');
    expect(root.querySelector('.sentence')!.textContent).toBe('—');
    card.close();
  });

  it('Esc закрывает карточку', () => {
    const card = new WordCard();
    const onClose = vi.fn();
    card.onClose = onClose;
    card.open(null, 'LM Translate');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(card.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('режим изучения', () => {
  function setup() {
    const posted: ContentToWorker[] = [];
    const learn = new LearnMode({ post: (m) => posted.push(m), language: async () => 'ja', pageLang: () => 'ja' });
    document.body.innerHTML = '<p>祖父と二人で<b id="w">暮らしている</b>。</p>';
    return { learn, posted, paragraph: paragraphAt(textNode('#w'), 2)! };
  }

  it('включение — плашка; выключение — плашки и карточки нет', () => {
    const { learn } = setup();
    learn.setEnabled(true);
    expect(document.querySelector('lmt-learn-badge')).not.toBeNull();
    learn.setEnabled(false);
    expect(document.querySelector('lmt-learn-badge')).toBeNull();
  });

  it('разбор: запрос в service worker, ответы заполняют карточку, чужие ответы не трогают', async () => {
    const { learn, posted, paragraph } = setup();
    await learn.lookup(paragraph);
    expect(posted).toEqual([{ type: 'learn-lookup', requestId: 1, text: '祖父と二人で暮らしている。', offset: 8, lang: 'ja' }]);
    learn.onMessage({ type: 'learn-word', requestId: 99, word: { ...WORD, surface: 'чужое' }, sentence: '', error: null });
    expect(learn.card.text).toContain('Ищу слово');
    learn.onMessage({ type: 'learn-word', requestId: 1, word: WORD, sentence: '祖父と二人で暮らしている。', error: null });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'context', text: 'живу' });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'sense', index: 0 });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'senses', list: ['жить; вести жизнь', 'зарабатывать на жизнь'] });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'sentence', text: 'Живу вдвоём с дедом.' });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'done' });
    expect(learn.card.text).toContain('живу');
    expect(learn.card.text).toContain('Живу вдвоём с дедом.');

    const entry = learn.entry()!;
    expect(entry).toMatchObject({
      id: 'ja:暮らす',
      word: '暮らす',
      reading: 'くらす',
      ruby: [{ start: 0, end: 1, reading: 'く' }],
      meaning: 'жить; вести жизнь',
      senses: ['жить; вести жизнь', 'зарабатывать на жизнь'],
    });
    expect(entry.examples[0]).toMatchObject({ sentence: '祖父と二人で暮らしている。', surface: '暮らしている', translation: 'Живу вдвоём с дедом.' });
  });

  it('значение здесь — когда номер значения не пришёл', async () => {
    const { learn, paragraph } = setup();
    await learn.lookup(paragraph);
    learn.onMessage({ type: 'learn-word', requestId: 1, word: WORD, sentence: 's', error: null });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'context', text: 'живу' });
    expect(learn.entry()!.meaning).toBe('живу');
  });

  it('новое слово отменяет запросы прежнего; закрытие карточки — тоже', async () => {
    const { learn, posted, paragraph } = setup();
    await learn.lookup(paragraph);
    await learn.lookup(paragraph);
    expect(posted.map((m) => m.type)).toEqual(['learn-lookup', 'learn-cancel', 'learn-lookup']);
    expect(posted[1]).toEqual({ type: 'learn-cancel', requestId: 1 });
    learn.card.close();
    expect(posted[3]).toEqual({ type: 'learn-cancel', requestId: 2 });
  });

  it('омоним каной: выбранное моделью слово — в строке словарной формы и в «Моих словах»', async () => {
    const { learn, paragraph } = setup();
    await learn.lookup(paragraph);
    const homonym: WordInfo = {
      ...WORD,
      surface: 'かき',
      lemma: 'かき',
      reading: null,
      ruby: [],
      lemmaRuby: [],
      grammar: [],
      senses: [
        { label: '垣 · существительное', glosses: ['fence'], lemma: '垣', reading: 'かき' },
        { label: '掻く · глагол (годан)', glosses: ['to shovel'], lemma: '掻く', reading: 'かく' },
      ],
    };
    learn.onMessage({ type: 'learn-word', requestId: 1, word: homonym, sentence: '雪をかき', error: null });
    learn.onMessage({ type: 'learn-update', requestId: 1, part: 'sense', index: 1 });
    expect(learn.card.root!.querySelector('.lemma')!.textContent).toBe('→ 掻く 【かく】');
    expect(learn.entry()).toMatchObject({ id: 'ja:掻く', word: '掻く', reading: 'かく', ruby: [{ start: 0, end: 1, reading: 'か' }], meaning: 'to shovel' });
  });

  it('нет слова под курсором — сообщение', async () => {
    const { learn, paragraph } = setup();
    await learn.lookup(paragraph);
    learn.onMessage({ type: 'learn-word', requestId: 1, word: null, sentence: '', error: null });
    expect(learn.card.text).toContain('Здесь нет слова');
  });
});

describe('мои слова', () => {
  const sample = (id: string, over: Partial<VocabEntry> = {}): VocabEntry => ({
    id,
    lang: 'ja',
    word: id,
    reading: null,
    ruby: [],
    meaning: '',
    senses: [],
    examples: [],
    added: 1,
    updated: 1,
    ...over,
  });

  it('сохранение: новое слово и пример к сохранённому; удаление', async () => {
    const entry = sample('ja:暮らす', { examples: [{ sentence: 'a', surface: '', translation: '', url: '', title: '', at: 1 }] });
    expect(await saveWord(entry)).toBe(true);
    expect(await saveWord({ ...entry, examples: [{ sentence: 'b', surface: '', translation: '', url: '', title: '', at: 2 }] })).toBe(false);
    expect((await loadVocab())['ja:暮らす']!.examples.map((e) => e.sentence)).toEqual(['b', 'a']);
    await removeWord('ja:暮らす');
    expect(await loadVocab()).toEqual({});
  });

  it('поиск и язык; новые сверху', () => {
    const list = [
      sample('a', { lang: 'ja', meaning: 'жить', updated: 1 }),
      sample('b', { lang: 'zh', meaning: 'открыть', updated: 3 }),
      sample('c', { lang: 'ja', meaning: 'есть', updated: 2, examples: [{ sentence: 'ЖИТЬ тут', surface: '', translation: '', url: '', title: '', at: 1 }] }),
    ];
    expect(filterWords(list, { query: '', lang: '' }).map((e) => e.id)).toEqual(['b', 'c', 'a']);
    expect(filterWords(list, { query: 'жить', lang: '' }).map((e) => e.id)).toEqual(['c', 'a']);
    expect(filterWords(list, { query: '', lang: 'zh' }).map((e) => e.id)).toEqual(['b']);
  });

  it('список: ruby, пример со словом, ссылка только http(s), HTML остаётся текстом', () => {
    const box = document.createElement('div');
    const onDelete = vi.fn();
    renderWords(
      box,
      [
        sample('ja:x', {
          word: '暮らす',
          ruby: [{ start: 0, end: 1, reading: 'く' }],
          meaning: '<b>жить</b>',
          examples: [{ sentence: '祖父と暮らしている。', surface: '暮らしている', translation: 'Живу.', url: 'javascript:alert(1)', title: 'T', at: 1 }],
        }),
      ],
      onDelete,
    );
    expect(box.querySelector('.word rt')!.textContent).toBe('く');
    expect(box.querySelector('.meaning')!.textContent).toBe('<b>жить</b>');
    expect(box.querySelector('.meaning b')).toBeNull();
    expect(box.querySelector('.example b')!.textContent).toBe('暮らしている');
    expect(box.querySelector('a')).toBeNull();
    (box.querySelector('.del') as HTMLButtonElement).click();
    expect(onDelete).toHaveBeenCalledWith('ja:x');
  });

  it('пустой список — подсказка по шагам; первый шаг зависит от режима изучения', () => {
    const box = document.createElement('div');
    renderWords(box, [], () => undefined);
    expect([...box.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Включите режим изучения — кнопка выше или Alt+L.',
      'Кликните слово в тексте страницы — рядом со словом появится карточка разбора.',
      'Нажмите в карточке «Сохранить».',
    ]);
    renderWords(box, [], () => undefined, true);
    expect(box.querySelector('li')!.textContent).toBe('Режим изучения включён ✓');
  });
});
