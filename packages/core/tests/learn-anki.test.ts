import { describe, expect, it } from 'vitest';
import { addToVocab, ankiExport, MAX_EXAMPLES, rubyHtml, vocabId, type VocabEntry } from '../src/index';

function entry(over: Partial<VocabEntry> = {}): VocabEntry {
  return {
    id: vocabId('ja', '暮らす'),
    lang: 'ja',
    word: '暮らす',
    reading: 'くらす',
    ruby: [{ start: 0, end: 1, reading: 'く' }],
    meaning: 'жить',
    senses: ['жить', 'зарабатывать на жизнь'],
    examples: [{ sentence: '祖父と暮らしている。', surface: '暮らしている', translation: 'Живу с дедом.', url: 'https://a.test/1', title: 'A', at: 1 }],
    added: 1000,
    updated: 1000,
    ...over,
  };
}

describe('мои слова', () => {
  it('ключ — язык и слово без регистра', () => {
    expect(vocabId('en', ' Slipped ')).toBe('en:slipped');
  });

  it('новое слово добавляется', () => {
    const list = addToVocab({}, entry());
    expect(Object.keys(list)).toEqual(['ja:暮らす']);
  });

  it('то же слово — новый пример в начало, значение прежнее, тот же пример не повторяется', () => {
    let list = addToVocab({}, entry());
    const second = entry({
      meaning: 'проживать',
      examples: [{ sentence: '一人で暮らす。', surface: '暮らす', translation: '', url: '', title: '', at: 2 }],
      added: 2000,
      updated: 2000,
    });
    list = addToVocab(list, second);
    list = addToVocab(list, second);
    const saved = list['ja:暮らす']!;
    expect(saved.examples.map((e) => e.sentence)).toEqual(['一人で暮らす。', '祖父と暮らしている。']);
    expect(saved.meaning).toBe('жить');
    expect(saved.added).toBe(1000);
    expect(saved.updated).toBe(2000);
  });

  it('примеров не больше MAX_EXAMPLES', () => {
    let list = addToVocab({}, entry());
    for (let i = 0; i < 10; i++) {
      list = addToVocab(list, entry({ examples: [{ sentence: `s${i}`, surface: '', translation: '', url: '', title: '', at: i }], updated: i }));
    }
    expect(list['ja:暮らす']!.examples).toHaveLength(MAX_EXAMPLES);
  });
});

describe('экспорт в Anki', () => {
  it('служебные строки: разделитель, HTML, тип записи, колода, колонка тегов', () => {
    const lines = ankiExport([entry()], { deck: 'Японский' }).split('\n');
    expect(lines.slice(0, 5)).toEqual(['#separator:tab', '#html:true', '#notetype:Basic', '#deck:Японский', '#tags column:3']);
  });

  it('лицевая сторона — слово с ruby, оборот — значение, другие значения и пример со словом', () => {
    const line = ankiExport([entry()], { deck: 'D' }).split('\n')[5]!;
    const [front, back, tags] = line.split('\t');
    expect(front).toBe('<ruby>暮<rt>く</rt></ruby>らす');
    expect(back).toBe('<b>жить</b><br><small>зарабатывать на жизнь</small><hr>祖父と<b>暮らしている</b>。<br><i>Живу с дедом.</i>');
    expect(tags).toBe('lm-translate ja');
  });

  it('без ruby — чтение под словом', () => {
    const line = ankiExport([entry({ ruby: [] })], { deck: 'D' }).split('\n')[5]!;
    expect(line.split('\t')[0]).toBe('暮らす<br><small>くらす</small>');
  });

  it('HTML, табуляции и переводы строк из текста не ломают файл', () => {
    const tricky = entry({
      word: '<img src=x onerror=alert(1)>',
      ruby: [],
      reading: null,
      meaning: 'a\tb\nc & "d"',
      senses: [],
      examples: [],
    });
    const text = ankiExport([tricky], { deck: 'D\nE' });
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[3]).toBe('#deck:D E');
    const [front, back] = lines[5]!.split('\t');
    expect(front).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(back).toBe('<b>a b c &amp; &quot;d&quot;</b>');
    expect(lines[5]!.split('\t')).toHaveLength(3);
  });

  it('только новые — изменённые после прошлого экспорта; от старых к новым', () => {
    const a = entry({ id: 'ja:a', word: 'a', ruby: [], added: 1, updated: 10 });
    const b = entry({ id: 'ja:b', word: 'b', ruby: [], added: 2, updated: 30 });
    const c = entry({ id: 'ja:c', word: 'c', ruby: [], added: 3, updated: 20 });
    const words = (text: string) => text.split('\n').slice(5, -1).map((l) => l.split('\t')[0]!.replace(/<.*$/, ''));
    expect(words(ankiExport([b, c, a], { deck: 'D' }))).toEqual(['a', 'b', 'c']);
    expect(words(ankiExport([a, b, c], { deck: 'D', since: 15 }))).toEqual(['b', 'c']);
  });

  it('ruby: перекрывающиеся и выходящие за слово чтения пропускаются', () => {
    expect(
      rubyHtml('切符', [
        { start: 0, end: 2, reading: 'きっぷ' },
        { start: 1, end: 3, reading: 'x' },
      ]),
    ).toBe('<ruby>切符<rt>きっぷ</rt></ruby>');
  });
});
