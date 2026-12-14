/**
 * Карточка разбора слова (ROADMAP шаг 7): рядом со словом, в shadow DOM, как карточка перевода выделенного.
 * Всё — из словаря и от модели — вставляется только через textContent; чтения — элементами <ruby>/<rt>.
 */
import type { WordInfo } from '@lm-translate/core';
import { appendRuby } from '../shared/ruby-dom';

const CSS = `
:host { all: initial; }
.card {
  box-sizing: border-box; width: min(calc(360px * var(--lmt-scale, 1)), calc(100vw - 16px));
  max-height: 60vh; overflow: auto; padding: 10px 12px; border-radius: 8px;
  font: calc(14px * var(--lmt-scale, 1))/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328; background: #fff;
  border: 1px solid #d0d7de; box-shadow: 0 8px 24px rgba(31, 35, 40, 0.18);
}
.head { display: flex; align-items: center; gap: 8px; color: #59636e; font-size: calc(12px * var(--lmt-scale, 1)); }
.title { flex: 1; }
.close {
  all: unset; cursor: pointer; width: 20px; height: 20px; line-height: 20px; text-align: center;
  border-radius: 4px; font-size: 16px; color: #59636e;
}
.close:hover { background: #eff2f5; }
.word { font-size: 1.6em; line-height: 1.6; margin: 2px 0; overflow-wrap: anywhere; }
.word rt { font-size: 0.45em; color: #59636e; }
.lemma { margin-bottom: 2px; }
.lemma .reading { color: #59636e; }
.pos, .muted, .source { color: #59636e; font-size: 0.86em; }
.section { margin-top: 8px; }
.label { color: #59636e; font-size: 0.86em; }
ul, ol { margin: 2px 0 0; padding-left: 20px; }
li { margin: 1px 0; }
li.chosen { font-weight: 600; }
li.chosen::marker { color: #1f6feb; }
.sense-label { color: #59636e; font-size: 0.86em; margin-right: 4px; }
.context { font-weight: 600; }
.waiting { color: #59636e; }
.error { color: #cf222e; font-size: 0.86em; margin-top: 6px; }
.buttons { display: flex; gap: 6px; margin-top: 10px; }
button.action {
  all: unset; cursor: pointer; padding: 3px 10px; border-radius: 6px; border: 1px solid #d0d7de;
  background: #f6f8fa; font-size: 0.93em;
}
button.action:hover { background: #eff2f5; }
button.action:disabled { cursor: default; opacity: 0.7; }
.source { margin-top: 8px; }
@media (prefers-color-scheme: dark) {
  .card { color: #e6edf3; background: #161b22; border-color: #30363d; }
  .head, .close, .pos, .muted, .source, .label, .waiting, .lemma .reading, .sense-label, .word rt { color: #9198a1; }
  .close:hover, button.action:hover { background: #262c36; }
  button.action { background: #21262d; border-color: #30363d; }
  .error { color: #ff7b72; }
}
`;

let sheet: CSSStyleSheet | null = null;

function applyStyles(root: ShadowRoot): void {
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
    }
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export class WordCard {
  private host: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private parts: {
    context: HTMLElement;
    senses: HTMLOListElement | null;
    sentence: HTMLElement | null;
    error: HTMLElement;
    save: HTMLButtonElement;
    more: HTMLButtonElement;
  } | null = null;
  private scale = 1;
  private rect: DOMRect | null = null;
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.close();
  };
  private readonly onPointer = (e: Event): void => {
    if (this.host && !e.composedPath().includes(this.host)) this.close();
  };

  onClose: (() => void) | null = null;
  onSave: (() => void) | null = null;
  onMore: (() => void) | null = null;

  get isOpen(): boolean {
    return this.host !== null;
  }

  /** Хост карточки — чтобы клик по ней не считался кликом по слову страницы. */
  get element(): HTMLElement | null {
    return this.host;
  }

  setScale(percent: number): void {
    const scale = percent / 100;
    if (!(scale > 0) || scale === this.scale) return;
    this.scale = scale;
    if (!this.host) return;
    this.host.style.setProperty('--lmt-scale', String(scale));
    this.place();
  }

  /** Открывает карточку у слова с надписью «Ищу слово…». */
  open(rect: DOMRect | null, title: string): void {
    this.close();
    const host = document.createElement('lmt-word-card');
    host.setAttribute('translate', 'no');
    host.className = 'notranslate';
    const root = host.attachShadow({ mode: 'open' });
    applyStyles(root);
    const card = el('div', 'card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Разбор слова');
    const head = el('div', 'head');
    const close = el('button', 'close', '×');
    close.type = 'button';
    close.title = 'Закрыть (Esc)';
    close.addEventListener('click', () => this.close());
    head.append(el('span', 'title', title), close);
    const body = el('div', 'body');
    body.append(el('div', 'waiting', 'Ищу слово…'));
    card.append(head, body);
    root.append(card);
    Object.assign(host.style, { position: 'absolute', zIndex: '2147483647', left: '0px', top: '0px' });
    host.style.setProperty('--lmt-scale', String(this.scale));
    document.documentElement.append(host);
    this.host = host;
    this.body = body;
    this.rect = rect;
    this.place();
    document.addEventListener('keydown', this.onKey, true);
    document.addEventListener('pointerdown', this.onPointer, true);
  }

  /** Слово из словаря (сразу) и места для ответов модели. */
  showWord(word: WordInfo): void {
    if (!this.body) return;
    const body = this.body;
    body.replaceChildren();
    const head = el('div', 'word');
    appendRuby(head, word.surface, word.ruby);
    body.append(head);

    if (word.lemma && (word.lemma !== word.surface || word.reading)) {
      const lemma = el('div', 'lemma');
      if (word.lemma !== word.surface) lemma.append(`→ ${word.lemma}`);
      else lemma.append(word.lemma);
      if (word.reading && word.reading !== word.lemma) lemma.append(' ', el('span', 'reading', `【${word.reading}】`));
      body.append(lemma);
    }
    if (word.pos.length > 0) body.append(el('div', 'pos', word.pos.join(', ')));

    if (word.grammar.length > 0) {
      const section = el('div', 'section');
      section.append(el('div', 'label', 'Грамматика'));
      const list = el('ul');
      for (const step of word.grammar) list.append(el('li', '', step.text));
      section.append(list);
      body.append(section);
    }

    const contextSection = el('div', 'section');
    contextSection.append(el('div', 'label', 'Здесь'));
    const context = el('div', 'context waiting', '…');
    contextSection.append(context);
    body.append(contextSection);

    let senses: HTMLOListElement | null = null;
    if (word.senses.length > 0) {
      const section = el('div', 'section');
      section.append(el('div', 'label', 'Значения'));
      senses = el('ol');
      let previous = '';
      for (const sense of word.senses) {
        const li = el('li');
        // Подпись (часть речи, слово омонима, чтение) — только когда она меняется.
        if (sense.label && sense.label !== previous) li.append(el('span', 'sense-label', sense.label));
        previous = sense.label;
        li.append(el('span', 'gloss', sense.glosses.join('; ')));
        senses.append(li);
      }
      section.append(senses);
      body.append(section);
    }

    const sentenceSection = el('div', 'section');
    sentenceSection.append(el('div', 'label', 'Предложение'));
    const sentence = el('div', 'sentence waiting', '…');
    sentenceSection.append(sentence);
    body.append(sentenceSection);

    const error = el('div', 'error');
    error.hidden = true;
    const buttons = el('div', 'buttons');
    const save = el('button', 'action', 'Сохранить');
    save.type = 'button';
    save.addEventListener('click', () => this.onSave?.());
    const more = el('button', 'action', 'Подробнее');
    more.type = 'button';
    more.title = 'Объяснение в боковой панели помощника';
    more.addEventListener('click', () => this.onMore?.());
    buttons.append(save, more);
    body.append(error, buttons);
    if (word.source) body.append(el('div', 'source', word.source.replace(/\s*\(.*\)$/, '')));
    this.parts = { context, senses, sentence, error, save, more };
    this.place();
  }

  /** Под курсором нет слова или ошибка до ответа словаря. */
  showMessage(text: string, isError = false): void {
    if (!this.body) return;
    this.body.replaceChildren(el('div', isError ? 'error' : 'muted', text));
    this.parts = null;
    this.place();
  }

  setContext(text: string): void {
    this.fill(this.parts?.context, text || '—');
  }

  setSentence(text: string): void {
    this.fill(this.parts?.sentence ?? undefined, text || '—');
  }

  /** Слово выбранного значения (омоним каной: かき → 掻く【かく】). */
  setLemma(lemma: string, reading: string | null): void {
    if (!this.body) return;
    let line = this.body.querySelector<HTMLElement>('.lemma');
    if (!line) {
      line = el('div', 'lemma');
      this.body.querySelector('.word')?.after(line);
    }
    line.replaceChildren(`→ ${lemma}`);
    if (reading && reading !== lemma) line.append(' ', el('span', 'reading', `【${reading}】`));
  }

  /** Подходящее значение — выделено. */
  setSense(index: number | null): void {
    const items = this.parts?.senses?.children;
    if (!items) return;
    [...items].forEach((li, i) => li.classList.toggle('chosen', i === index));
  }

  /** Значения на языке пользователя вместо английских. */
  setSenses(list: readonly string[]): void {
    const items = this.parts?.senses?.children;
    if (!items) return;
    [...items].forEach((li, i) => {
      const gloss = li.querySelector('.gloss');
      if (gloss && list[i]) gloss.textContent = list[i]!;
    });
  }

  /** Модель не ответила: что не получилось; места, которые ждали ответа, — прочерк. */
  setError(text: string): void {
    const parts = this.parts;
    if (!parts) return;
    parts.error.textContent = text;
    parts.error.hidden = false;
  }

  /** Все ответы пришли: незаполненные места — прочерк; отметка data-state="done" (для тестов и замеров). */
  finish(): void {
    if (this.body) this.body.dataset['state'] = 'done';
    for (const node of [this.parts?.context, this.parts?.sentence]) {
      if (node?.classList.contains('waiting')) this.fill(node, '—');
    }
  }

  setSaved(text: string, disabled = true): void {
    if (!this.parts) return;
    this.parts.save.textContent = text;
    this.parts.save.disabled = disabled;
  }

  /** Текст карточки — для тестов. */
  get text(): string {
    return this.host?.shadowRoot?.textContent ?? '';
  }

  /** Корень карточки — для тестов. */
  get root(): ShadowRoot | null {
    return this.host?.shadowRoot ?? null;
  }

  close(): void {
    if (!this.host) return;
    this.host.remove();
    this.host = null;
    this.body = null;
    this.parts = null;
    document.removeEventListener('keydown', this.onKey, true);
    document.removeEventListener('pointerdown', this.onPointer, true);
    this.onClose?.();
  }

  private fill(node: HTMLElement | undefined, text: string): void {
    if (!node) return;
    node.textContent = text;
    node.classList.remove('waiting');
    this.place();
  }

  /** Под словом, а если внизу нет места — над ним; не выходит за края окна. */
  private place(): void {
    const host = this.host;
    if (!host) return;
    const rect = this.rect;
    const margin = 8;
    const width = host.offsetWidth || 360;
    const height = host.offsetHeight || 120;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    let left = margin;
    let top = margin * 2;
    if (rect && (rect.width > 0 || rect.height > 0)) {
      left = Math.min(Math.max(rect.left, margin), Math.max(margin, vw - width - margin));
      top = rect.bottom + margin + height <= vh || rect.top - margin - height < 0 ? rect.bottom + margin : rect.top - margin - height;
    }
    host.style.left = `${left + window.scrollX}px`;
    host.style.top = `${top + window.scrollY}px`;
  }
}
