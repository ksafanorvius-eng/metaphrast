/**
 * «Мои слова» и экспорт в Anki (ROADMAP шаг 7). Хранит расширение (chrome.storage.local), здесь —
 * только данные: как слово добавляется и как превращается в файл для импорта в Anki.
 *
 * Формат — текстовый файл Anki 2.1.55+ со служебными строками в начале (#separator, #html, #deck…):
 * колода, тип записи и теги выбираются сами, ничего настраивать при импорте не нужно.
 */
import type { RubySpan } from './learn-japanese';

export interface VocabExample {
  /** Предложение со страницы и где в нём слово. */
  sentence: string;
  surface: string;
  translation: string;
  url: string;
  title: string;
  at: number;
}

export interface VocabEntry {
  /** Ключ: язык и словарная форма (или слово, если словаря нет). */
  id: string;
  lang: string;
  /** Словарная форма (или слово со страницы). */
  word: string;
  reading: string | null;
  /** Чтения над иероглифами словарной формы — для лицевой стороны карточки (индексы в word). */
  ruby: RubySpan[];
  /** Значение по-русски: выбранное значение словаря или перевод слова в предложении. */
  meaning: string;
  /** Другие значения из словаря, уже по-русски (или по-английски, если перевода нет). */
  senses: string[];
  examples: VocabExample[];
  added: number;
  updated: number;
}

/** Сколько примеров хранить у слова. */
export const MAX_EXAMPLES = 5;

export function vocabId(lang: string, word: string): string {
  return `${lang}:${word.trim().toLowerCase()}`;
}

/**
 * Добавляет слово в список или новый пример к уже сохранённому (тот же пример второй раз не добавляется).
 * Значение обновляется, если раньше его не было.
 */
export function addToVocab(list: Readonly<Record<string, VocabEntry>>, entry: VocabEntry): Record<string, VocabEntry> {
  const known = list[entry.id];
  if (!known) return { ...list, [entry.id]: { ...entry, examples: entry.examples.slice(0, MAX_EXAMPLES) } };
  const examples = [...known.examples];
  for (const example of entry.examples) {
    if (!examples.some((e) => e.sentence === example.sentence)) examples.unshift(example);
  }
  return {
    ...list,
    [entry.id]: {
      ...known,
      reading: known.reading ?? entry.reading,
      ruby: known.ruby.length > 0 ? known.ruby : entry.ruby,
      meaning: known.meaning || entry.meaning,
      senses: known.senses.length > 0 ? known.senses : entry.senses,
      examples: examples.slice(0, MAX_EXAMPLES),
      updated: entry.updated,
    },
  };
}

// ---------- Экспорт ----------

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Поле Anki: HTML без табуляций и переводов строк (они разделяют поля и записи). */
function field(html: string): string {
  return html.replace(/[\t\r\n]+/g, ' ').trim();
}

/** Слово с чтением как <ruby>: 食<rt>た</rt>べる. */
export function rubyHtml(word: string, ruby: readonly RubySpan[]): string {
  let out = '';
  let pos = 0;
  for (const span of [...ruby].sort((a, b) => a.start - b.start)) {
    if (span.start < pos || span.end > word.length) continue;
    out += escapeHtml(word.slice(pos, span.start));
    out += `<ruby>${escapeHtml(word.slice(span.start, span.end))}<rt>${escapeHtml(span.reading)}</rt></ruby>`;
    pos = span.end;
  }
  return out + escapeHtml(word.slice(pos));
}

/** Предложение с выделенным словом. */
function exampleHtml(example: VocabExample): string {
  const at = example.surface ? example.sentence.indexOf(example.surface) : -1;
  const sentence =
    at < 0
      ? escapeHtml(example.sentence)
      : `${escapeHtml(example.sentence.slice(0, at))}<b>${escapeHtml(example.surface)}</b>${escapeHtml(example.sentence.slice(at + example.surface.length))}`;
  return example.translation ? `${sentence}<br><i>${escapeHtml(example.translation)}</i>` : sentence;
}

export interface AnkiOptions {
  deck: string;
  /** Только слова, добавленные или дополненные после этого времени (мс). */
  since?: number;
}

/** Тег Anki: без пробелов. */
function tag(text: string): string {
  return text.trim().replace(/\s+/g, '_');
}

/** Текст файла для импорта в Anki (Файл → Импорт); слова — от старых к новым. */
export function ankiExport(entries: readonly VocabEntry[], options: AnkiOptions): string {
  const lines = [
    '#separator:tab',
    '#html:true',
    '#notetype:Basic',
    `#deck:${options.deck.replace(/[\r\n]+/g, ' ').trim() || 'LM Translate'}`,
    '#tags column:3',
  ];
  const picked = entries.filter((e) => options.since === undefined || e.updated > options.since).sort((a, b) => a.added - b.added);
  for (const entry of picked) {
    const front = rubyHtml(entry.word, entry.ruby);
    const reading = entry.reading && entry.ruby.length === 0 ? `<br><small>${escapeHtml(entry.reading)}</small>` : '';
    const meaning = `<b>${escapeHtml(entry.meaning)}</b>`;
    const others = entry.senses.filter((s) => s !== entry.meaning);
    const sensesHtml = others.length > 0 ? `<br><small>${others.map(escapeHtml).join('; ')}</small>` : '';
    const examples = entry.examples.map(exampleHtml).join('<hr>');
    const back = `${meaning}${sensesHtml}${examples ? `<hr>${examples}` : ''}`;
    lines.push([field(front + reading), field(back), field(`lm-translate ${tag(entry.lang)}`)].join('\t'));
  }
  return `${lines.join('\n')}\n`;
}
