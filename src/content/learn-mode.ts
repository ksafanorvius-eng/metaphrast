/**
 * Режим изучения (ROADMAP шаг 7) на странице: клик по слову — карточка разбора.
 *
 * - Клики по ссылкам, кнопкам и полям ввода работают как обычно; слово в ссылке разбирается по Alt+клику.
 * - Текст абзаца собирается без подписей <rt> (фуригана) и без вставленных переводов.
 * - Слово подсвечивается через CSS Custom Highlight API: в DOM страницы ничего не вставляется.
 * - Разбор делает service worker (словарь и модель); карточка заполняется по мере ответов.
 */
import { normalizeLangCode, rubyFor, vocabId, type VocabEntry, type WordInfo } from '@lm-translate/core';
import type { ContentToWorker, LearnMoreResultMessage, LearnUpdateMessage, LearnWordMessage } from '../shared/messages';
import { saveWord } from '../shared/vocab-storage';
import { WordCard } from './word-card';
import { adoptCardStyles } from './card-style';

/** Плашка «Изучение: клик по слову» в углу окна — цвета акцента Metaphrast. */
const BADGE_CSS = `
:host { all: initial; }
.badge {
  display: flex; gap: 6px; align-items: center; padding: 4px 6px 4px 12px; border-radius: 999px;
  font: 12px/1.4 var(--font); color: var(--accent-text); background: var(--accent);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.25);
}
.off { all: unset; cursor: pointer; padding: 0 6px; font-size: 15px; color: var(--accent-text); border-radius: 999px; }
.off:hover { background: rgb(255 255 255 / 0.18); }
.off:focus-visible { outline: 2px solid var(--accent-text); }
`;

const LOG = '[lm-translate]';

/** Строчные элементы: абзац — ближайший предок не из них. */
const INLINE = new Set(
  'a abbr b bdi bdo cite code data dfn em font i kbd label mark q rb ruby s samp small span strong sub sup time u var wbr del ins nobr big tt'.split(' '),
);
/** Не текст абзаца: подписи фуриганы, служебное, вставки расширения. */
const SKIP = new Set(['rt', 'rp', 'script', 'style', 'noscript', 'template', 'textarea', 'select']);
const INTERACTIVE =
  'a[href], button, input, textarea, select, label, summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="link"], [role="tab"], [role="menuitem"]';
/** Сколько знаков абзаца отправлять в разбор (вокруг слова). */
const MAX_TEXT = 3000;
/** Сколько ждать ответа словаря. */
const LOOKUP_TIMEOUT_MS = 15_000;
const HIGHLIGHT = 'lmt-word';

function skipped(el: Element): boolean {
  return SKIP.has(el.localName) || el.localName.startsWith('lmt-') || el.classList.contains('lmt-translation');
}

/** Абзац узла: ближайший предок, который не строчный элемент. */
export function blockOf(node: Node): Element | null {
  let el = node.parentElement;
  while (el && INLINE.has(el.localName) && el.parentElement) el = el.parentElement;
  return el;
}

export interface ParagraphText {
  text: string;
  /** Язык из атрибута lang ближайшего элемента ('' — не указан). */
  lang: string;
  /** Позиция клика в text. */
  offset: number;
  /** Range кусочка text (для подсветки, положения карточки и выделения). */
  range(start: number, end: number): Range | null;
}

/** Текст абзаца с узлом node и позиция offset в нём; длинный абзац — кусок вокруг позиции. */
export function paragraphAt(node: Text, offset: number): ParagraphText | null {
  const block = blockOf(node);
  if (!block) return null;
  for (let el: Element | null = node.parentElement; el && el !== block.parentElement; el = el.parentElement) {
    if (skipped(el)) return null;
  }
  const pieces: { node: Text; start: number }[] = [];
  let text = '';
  let clicked = -1;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && skipped(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType !== Node.TEXT_NODE) continue;
    const t = n as Text;
    if (t === node) clicked = text.length + offset;
    pieces.push({ node: t, start: text.length });
    text += t.data;
  }
  if (clicked < 0) return null;
  // Длинный абзац — кусок вокруг клика.
  let from = 0;
  if (text.length > MAX_TEXT) {
    from = Math.max(0, Math.min(clicked - MAX_TEXT / 2, text.length - MAX_TEXT));
    text = text.slice(from, from + MAX_TEXT);
  }
  const locate = (pos: number): { node: Text; offset: number } | null => {
    const abs = pos + from;
    for (let i = pieces.length - 1; i >= 0; i--) {
      const piece = pieces[i]!;
      if (piece.start <= abs) return { node: piece.node, offset: Math.min(abs - piece.start, piece.node.data.length) };
    }
    return null;
  };
  return {
    text,
    lang: block.closest('[lang]')?.getAttribute('lang') ?? '',
    offset: clicked - from,
    range(start, end) {
      const a = locate(start);
      const b = locate(end);
      if (!a || !b) return null;
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      return range;
    },
  };
}

/** Текстовый узел и позиция символа под точкой окна; мимо текста — null. */
export function textPointAt(x: number, y: number): { node: Text; offset: number } | null {
  let node: Node | null = null;
  let offset = 0;
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) [node, offset] = [pos.offsetNode, pos.offset];
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    if (range) [node, offset] = [range.startContainer, range.startOffset];
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const text = node as Text;
  // Каретка встаёт между символами: символ под точкой — справа или слева от неё.
  for (const at of [offset, offset - 1]) {
    if (at < 0 || at >= text.data.length) continue;
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    const rect = range.getBoundingClientRect();
    if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) return { node: text, offset: at };
  }
  return null;
}

/** Сколько символов ссылки проверять, ища ближайший к точке клика. */
const MAX_NEAREST = 400;

/**
 * Ближайшая к точке буква внутри элемента (Alt+клик по ссылке мимо букв: в отступ, между строк).
 * Подписи <rt> не считаются. null — букв нет (ссылка-картинка).
 */
export function nearestLetterIn(el: Element, x: number, y: number): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && skipped(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let best: { node: Text; offset: number } | null = null;
  let bestDistance = Infinity;
  let checked = 0;
  for (let n = walker.nextNode(); n && checked < MAX_NEAREST; n = walker.nextNode()) {
    if (n.nodeType !== Node.TEXT_NODE) continue;
    const text = n as Text;
    for (let i = 0; i < text.data.length && checked < MAX_NEAREST; i++) {
      if (!/[\p{L}\p{N}]/u.test(text.data[i]!)) continue;
      checked++;
      const range = document.createRange();
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      const rect = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
      if (!rect) return { node: text, offset: i };
      const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) [best, bestDistance] = [{ node: text, offset: i }, distance];
    }
  }
  return best;
}

/** Японский — есть кана; китайский — иероглифы без каны; иначе — по странице. */
export function scriptLang(text: string, pageLang: string): string | null {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/\p{Script=Han}/u.test(text)) {
    if (pageLang === 'ja') return 'ja';
    return pageLang === 'zh-TW' ? 'zh-TW' : 'zh';
  }
  return null;
}

export interface LearnHost {
  post(message: ContentToWorker): void;
  /** Язык текста (chrome.i18n.detectLanguage и lang страницы). */
  language(text: string): Promise<string>;
  /** Язык страницы из <html lang> или уже определённый. */
  pageLang(): string;
}

interface Current {
  requestId: number;
  paragraph: ParagraphText;
  lang: string;
  word: WordInfo | null;
  sentence: string;
  context: string;
  senseIndex: number | null;
  senses: string[] | null;
  sentenceTranslation: string;
  timer: ReturnType<typeof setTimeout> | null;
}

export class LearnMode {
  readonly card = new WordCard();
  private on = false;
  private seq = 0;
  private current: Current | null = null;
  private badge: HTMLElement | null = null;
  private readonly host: LearnHost;

  constructor(host: LearnHost) {
    this.host = host;
    this.card.onClose = () => this.forget();
    this.card.onSave = () => void this.save();
    this.card.onMore = () => this.more();
  }

  get enabled(): boolean {
    return this.on;
  }

  /** Включение и выключение меняют прочие режимы страницы (наведение по Alt) — их обновляет вызывающий. */
  setEnabled(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) {
      document.addEventListener('click', this.onClick, true);
      this.showBadge();
    } else {
      document.removeEventListener('click', this.onClick, true);
      this.card.close();
      this.badge?.remove();
      this.badge = null;
    }
  }

  /** Ответы service worker по слову. */
  onMessage(message: LearnWordMessage | LearnUpdateMessage | LearnMoreResultMessage): void {
    const current = this.current;
    if (!current || message.requestId !== current.requestId) return;
    if (message.type === 'learn-more') {
      if (message.error) this.card.setError(message.error);
      return;
    }
    if (message.type === 'learn-word') {
      if (current.timer !== null) clearTimeout(current.timer);
      current.timer = null;
      if (message.error) return this.card.showMessage(message.error, true);
      if (!message.word) {
        this.card.showMessage('Здесь нет слова.');
        this.unhighlight();
        return;
      }
      current.word = message.word;
      current.sentence = message.sentence;
      this.highlight(current.paragraph.range(message.word.start, message.word.end));
      this.card.showWord(message.word);
      return;
    }
    if (message.error && message.part !== 'senses') this.card.setError(message.error);
    switch (message.part) {
      case 'context':
        current.context = message.text ?? '';
        if (message.text !== undefined) this.card.setContext(message.text);
        break;
      case 'sense': {
        current.senseIndex = message.index ?? null;
        this.card.setSense(current.senseIndex);
        const picked = current.senseIndex !== null ? current.word?.senses[current.senseIndex] : undefined;
        if (picked?.lemma) this.card.setLemma(picked.lemma, picked.reading ?? null);
        break;
      }
      case 'senses':
        if (message.list) {
          current.senses = message.list;
          this.card.setSenses(message.list);
        }
        break;
      case 'sentence':
        current.sentenceTranslation = message.text ?? '';
        if (message.text !== undefined) this.card.setSentence(message.text);
        break;
      case 'done':
        this.card.finish();
        break;
    }
  }

  /** Соединение с service worker прервалось: ответа по слову уже не будет. */
  onDisconnect(): void {
    if (this.current && !this.current.word) this.card.showMessage('Соединение с расширением прервано, кликните ещё раз.', true);
  }

  private readonly onClick = (e: MouseEvent): void => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const path = e.composedPath();
    if (path.some((n) => n instanceof Element && n.localName.startsWith('lmt-'))) return;
    const target = e.target instanceof Element ? e.target : null;
    const interactive = target?.closest(INTERACTIVE) ?? null;
    if (interactive && !e.altKey) return;
    // Alt+клик по ссылке у Chrome — «скачать ссылку» (окно сохранения). В режиме изучения это разбор слова,
    // поэтому действие Chrome отменяется всегда, даже если слово не нашлось.
    if (interactive) {
      e.preventDefault();
      e.stopPropagation();
    }
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return; // выделяют текст
    let point = textPointAt(e.clientX, e.clientY);
    // По ссылке мимо букв (отступ, между строк) — ближайшая буква самой ссылки.
    if (interactive && (!point || !interactive.contains(point.node))) point = nearestLetterIn(interactive, e.clientX, e.clientY);
    if (!point || !/[\p{L}\p{N}]/u.test(point.node.data[point.offset] ?? '')) return;
    const paragraph = paragraphAt(point.node, point.offset);
    if (!paragraph) return;
    void this.lookup(paragraph).catch((err: unknown) => console.error(LOG, err));
  };

  /** Разобрать слово в позиции paragraph.offset (клик или тест). */
  async lookup(paragraph: ParagraphText): Promise<void> {
    // Прежняя карточка закрывается до новой: её закрытие отменяет прежний запрос и снимает подсветку.
    this.card.close();
    this.cancelCurrent();
    const requestId = ++this.seq;
    const near = paragraph.range(paragraph.offset, paragraph.offset + 1);
    const current: Current = {
      requestId,
      paragraph,
      lang: '',
      word: null,
      sentence: '',
      context: '',
      senseIndex: null,
      senses: null,
      sentenceTranslation: '',
      timer: null,
    };
    this.current = current;
    // В jsdom у Range нет getBoundingClientRect.
    this.card.open(typeof near?.getBoundingClientRect === 'function' ? near.getBoundingClientRect() : null, 'Metaphrast · разбор слова');
    this.highlight(near);
    const declared = paragraph.lang ? normalizeLangCode(paragraph.lang) : this.host.pageLang();
    const lang = scriptLang(paragraph.text, declared) ?? (paragraph.lang ? declared : await this.host.language(paragraph.text));
    if (this.current !== current) return;
    current.lang = lang;
    current.timer = setTimeout(() => {
      if (this.current === current && !current.word) this.card.showMessage('Расширение не ответило. Кликните ещё раз.', true);
    }, LOOKUP_TIMEOUT_MS);
    try {
      this.host.post({ type: 'learn-lookup', requestId, text: paragraph.text, offset: paragraph.offset, lang });
    } catch (err) {
      this.card.showMessage(`Расширение недоступно: ${String(err)}. Обновите страницу.`, true);
    }
  }

  /** Слово для «Моих слов»: словарная форма, значение здесь, предложение с переводом. */
  entry(): VocabEntry | null {
    const current = this.current;
    const word = current?.word;
    if (!current || !word) return null;
    const senses = current.senses ?? word.senses.map((s) => s.glosses.join('; '));
    // Значение для карточки: выбранное моделью, единственное, иначе перевод слова в этом предложении.
    const chosen = current.senseIndex !== null ? senses[current.senseIndex] : senses.length === 1 ? senses[0] : undefined;
    const meaning = chosen ?? (current.context || senses[0] || '');
    const now = Date.now();
    // Омоним каной: слово — то, чьё значение выбрала модель (かく → 掻く).
    const picked = current.senseIndex !== null ? word.senses[current.senseIndex] : undefined;
    const lemma = picked?.lemma ?? word.lemma ?? word.surface;
    const reading = picked?.lemma ? (picked.reading ?? null) : word.reading;
    return {
      id: vocabId(current.lang, lemma),
      lang: current.lang,
      word: lemma,
      reading,
      ruby: picked?.lemma ? (picked.reading ? rubyFor(picked.lemma, picked.reading) : []) : word.lemmaRuby,
      meaning,
      senses,
      examples: [
        { sentence: current.sentence, surface: word.surface, translation: current.sentenceTranslation, url: location.href, title: document.title, at: now },
      ],
      added: now,
      updated: now,
    };
  }

  private async save(): Promise<void> {
    const entry = this.entry();
    if (!entry) return;
    try {
      const isNew = await saveWord(entry);
      this.card.setSaved(isNew ? 'Сохранено ✓' : 'Пример добавлен ✓');
    } catch (err) {
      this.card.setError(`Не удалось сохранить: ${String(err)}`);
    }
  }

  /** «Подробнее»: слово выделяется на странице, объяснение — в панели помощника. */
  private more(): void {
    const current = this.current;
    const word = current?.word;
    if (!current || !word) return;
    const range = current.paragraph.range(word.start, word.end);
    if (range) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    try {
      this.host.post({ type: 'learn-more', requestId: current.requestId, word: word.surface });
    } catch (err) {
      this.card.setError(String(err));
    }
  }

  private cancelCurrent(): void {
    const current = this.current;
    if (!current) return;
    if (current.timer !== null) clearTimeout(current.timer);
    try {
      this.host.post({ type: 'learn-cancel', requestId: current.requestId });
    } catch {
      // порта нет — отменять нечего
    }
    this.current = null;
  }

  private forget(): void {
    this.cancelCurrent();
    this.unhighlight();
  }

  private highlight(range: Range | null): void {
    const registry = (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights;
    if (!registry || !range || typeof Highlight === 'undefined') return;
    registry.set(HIGHLIGHT, new Highlight(range));
  }

  private unhighlight(): void {
    (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights?.delete(HIGHLIGHT);
  }

  /** Плашка в углу: режим включён; крестик выключает. */
  private showBadge(): void {
    const host = document.createElement('lmt-learn-badge');
    host.setAttribute('translate', 'no');
    const root = host.attachShadow({ mode: 'open' });
    adoptCardStyles(root, BADGE_CSS);
    const box = document.createElement('div');
    box.className = 'badge';
    const label = document.createElement('span');
    label.textContent = 'Изучение: клик по слову';
    const off = document.createElement('button');
    off.type = 'button';
    off.title = 'Выключить режим изучения (Alt+L)';
    off.className = 'off';
    off.textContent = '×';
    off.addEventListener('click', () => {
      this.setEnabled(false);
      this.onToggle?.(false);
    });
    box.append(label, off);
    root.append(box);
    Object.assign(host.style, { position: 'fixed', right: '12px', bottom: '12px', zIndex: '2147483646' });
    document.documentElement.append(host);
    this.badge = host;
  }

  /** Режим выключили на странице (крестик плашки). */
  onToggle: ((on: boolean) => void) | null = null;
}
