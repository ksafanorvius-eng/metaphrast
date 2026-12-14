/**
 * Вкладка «Слова» боковой панели (ROADMAP шаг 7): сохранённые слова, поиск, удаление, экспорт в Anki
 * и кнопка режима изучения для текущей вкладки. Всё показывается элементами DOM и textContent.
 */
import { ankiExport, getLanguage, type VocabEntry } from '@lm-translate/core';
import { appendRuby } from '../shared/ruby-dom';
import type { ProgressMessage } from '../shared/messages';
import { getSettings } from '../shared/settings';
import { VOCAB_EXPORTED_KEY, VOCAB_KEY, lastExport, loadVocab, markExported, removeWord } from '../shared/vocab-storage';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export interface WordsFilter {
  query: string;
  lang: string;
}

/** Слова под фильтр: новые сверху; поиск — по слову, чтению, значению и примерам. */
export function filterWords(entries: readonly VocabEntry[], filter: WordsFilter): VocabEntry[] {
  const query = filter.query.trim().toLowerCase();
  return entries
    .filter((e) => !filter.lang || e.lang === filter.lang)
    .filter(
      (e) =>
        !query ||
        [e.word, e.reading ?? '', e.meaning, ...e.senses, ...e.examples.map((x) => x.sentence)].some((t) => t.toLowerCase().includes(query)),
    )
    .sort((a, b) => b.updated - a.updated);
}

function langName(code: string): string {
  return getLanguage(code)?.ruName ?? code;
}

/** Предложение с выделенным словом (без HTML: части — текстом, слово — в <b>). */
function exampleNode(sentence: string, surface: string): HTMLElement {
  const box = el('span');
  const at = surface ? sentence.indexOf(surface) : -1;
  if (at < 0) {
    box.textContent = sentence;
    return box;
  }
  box.append(sentence.slice(0, at), el('b', '', surface), sentence.slice(at + surface.length));
  return box;
}

/** Пустой список: как добавить слово (по шагам). learning — режим изучения во вкладке уже включён. */
function howTo(learning: boolean): HTMLElement {
  const box = el('div', 'howto muted');
  box.append(el('div', '', 'Слов пока нет. Как добавить слово:'));
  const steps = el('ol');
  steps.append(
    el('li', '', learning ? 'Режим изучения включён ✓' : 'Включите режим изучения — кнопка выше или Alt+L.'),
    el('li', '', 'Кликните слово в тексте страницы — рядом со словом появится карточка разбора.'),
    el('li', '', 'Нажмите в карточке «Сохранить».'),
  );
  box.append(steps, el('div', '', 'Слово появится здесь, и станет доступен «Экспорт в Anki».'));
  return box;
}

/** Список слов. onDelete — крестик у слова; learning — для подсказки в пустом списке. */
export function renderWords(container: HTMLElement, entries: readonly VocabEntry[], onDelete: (id: string) => void, learning = false): void {
  container.replaceChildren();
  if (entries.length === 0) {
    container.append(howTo(learning));
    return;
  }
  for (const entry of entries) {
    const box = el('div', 'word-entry');
    box.dataset['id'] = entry.id;
    const head = el('div', 'w');
    const word = el('span', 'word');
    appendRuby(word, entry.word, entry.ruby);
    head.append(word);
    if (entry.reading && entry.ruby.length === 0 && entry.reading !== entry.word) head.append(el('span', 'reading', entry.reading));
    head.append(el('span', 'lang', langName(entry.lang)), el('span', 'spacer'));
    const del = el('button', 'del', '×');
    del.type = 'button';
    del.title = 'Удалить слово';
    del.addEventListener('click', () => onDelete(entry.id));
    head.append(del);
    box.append(head);
    if (entry.meaning) box.append(el('div', 'meaning', entry.meaning));
    const example = entry.examples[0];
    if (example) {
      const line = el('div', 'example');
      line.append(exampleNode(example.sentence, example.surface));
      if (example.translation) line.append(' ', el('span', 'tr', `— ${example.translation}`));
      if (/^https?:/i.test(example.url)) {
        const link = el('a', '', example.title || example.url);
        link.href = example.url;
        link.target = '_blank';
        link.rel = 'noopener';
        line.append(' ', link);
      }
      box.append(line);
    }
    container.append(box);
  }
}

/** Скачать текст как файл (Blob и ссылка — разрешение downloads не нужно). */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = el('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface WordsViewOptions {
  /** Вкладка, к которой относится кнопка режима изучения. */
  tabId(): number | null;
}

/** Вкладка «Слова»: подписывается на изменения хранилища и перерисовывается сама. */
export function initWordsView(options: WordsViewOptions): { refresh(): Promise<void>; refreshLearning(): Promise<void> } {
  const list = document.getElementById('words-list')!;
  const search = document.getElementById('words-search') as HTMLInputElement;
  const langSelect = document.getElementById('words-lang') as HTMLSelectElement;
  const summary = document.getElementById('words-summary')!;
  const count = document.getElementById('words-count')!;
  const exportAll = document.getElementById('export-all') as HTMLButtonElement;
  const exportNew = document.getElementById('export-new') as HTMLButtonElement;
  const learnToggle = document.getElementById('learn-toggle') as HTMLButtonElement;
  const rubyToggle = document.getElementById('ruby-toggle') as HTMLButtonElement;
  let entries: VocabEntry[] = [];
  let exportedAt: number | null = null;
  let learning = false;

  const draw = (): void => {
    const shown = filterWords(entries, { query: search.value, lang: langSelect.value });
    renderWords(list, shown, (id) => void removeWord(id), learning);
    const fresh = entries.filter((e) => exportedAt === null || e.updated > exportedAt).length;
    count.textContent = entries.length > 0 ? `(${entries.length})` : '';
    summary.textContent = entries.length === 0 ? '' : `Слов: ${entries.length}${exportedAt !== null ? `, новых после экспорта: ${fresh}` : ''}`;
    exportAll.disabled = entries.length === 0;
    exportNew.disabled = fresh === 0 || exportedAt === null;
    exportAll.title = entries.length === 0 ? 'Сначала сохраните слова: клик по слову на странице → «Сохранить»' : 'Файл для импорта в Anki (Файл → Импорт)';
    exportNew.title = exportedAt === null ? 'Станет доступен после первого экспорта' : 'Слова, добавленные или дополненные после прошлого экспорта';
    const langs = [...new Set(entries.map((e) => e.lang))].sort();
    const chosen = langSelect.value;
    langSelect.replaceChildren(el('option', '', 'Все языки'), ...langs.map((code) => Object.assign(el('option', '', langName(code)), { value: code })));
    (langSelect.firstElementChild as HTMLOptionElement).value = '';
    langSelect.value = langs.includes(chosen) ? chosen : '';
  };

  const refresh = async (): Promise<void> => {
    entries = Object.values(await loadVocab());
    exportedAt = await lastExport();
    draw();
  };

  const runExport = async (onlyNew: boolean): Promise<void> => {
    const { ankiDeck } = await getSettings();
    const now = Date.now();
    const text = ankiExport(entries, { deck: ankiDeck, ...(onlyNew && exportedAt !== null ? { since: exportedAt } : {}) });
    download(`lm-translate-anki-${new Date(now).toISOString().slice(0, 10)}.txt`, text);
    await markExported(now);
  };

  const setLearning = (on: boolean | null): void => {
    learnToggle.classList.toggle('on', on === true);
    learnToggle.textContent = on ? 'Режим изучения: вкл.' : 'Режим изучения';
    if (learning !== (on === true)) {
      learning = on === true;
      if (entries.length === 0) draw();
    }
  };

  const setRuby = (on: boolean): void => {
    rubyToggle.classList.toggle('on', on);
    rubyToggle.textContent = on ? 'Чтения: вкл.' : 'Чтения';
  };

  const refreshLearning = async (): Promise<void> => {
    const tabId = options.tabId();
    if (tabId === null) {
      setRuby(false);
      return setLearning(null);
    }
    try {
      const reply = (await chrome.runtime.sendMessage({ type: 'get-progress', tabId })) as ProgressMessage | undefined;
      setLearning(reply?.progress?.learning === true);
      setRuby(reply?.progress?.ruby?.on === true);
    } catch {
      setLearning(null);
      setRuby(false);
    }
  };

  rubyToggle.addEventListener('click', () => {
    const tabId = options.tabId();
    if (tabId === null) return;
    void (chrome.runtime.sendMessage({ type: 'ruby-mode', tabId }) as Promise<ProgressMessage | undefined>).then((reply) => {
      const error = reply?.error ?? reply?.progress?.ruby?.error;
      if (error) summary.textContent = error;
      setRuby(reply?.progress?.ruby?.on === true);
    });
  });

  learnToggle.addEventListener('click', () => {
    const tabId = options.tabId();
    if (tabId === null) return;
    void (chrome.runtime.sendMessage({ type: 'learn-mode', tabId }) as Promise<ProgressMessage | undefined>).then((reply) => {
      if (reply?.error) summary.textContent = reply.error;
      setLearning(reply?.progress?.learning === true);
    });
  });
  search.addEventListener('input', draw);
  langSelect.addEventListener('change', draw);
  exportAll.addEventListener('click', () => void runExport(false));
  exportNew.addEventListener('click', () => void runExport(true));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (VOCAB_KEY in changes || VOCAB_EXPORTED_KEY in changes)) void refresh();
  });
  return { refresh, refreshLearning };
}
