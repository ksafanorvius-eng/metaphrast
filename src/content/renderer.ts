/**
 * Вставка перевода и откат (SPEC.md, «Алгоритм», шаг 6).
 * - Замена: содержимое блока заменяется переводом, исходные узлы хранятся в Segment.snapshot.
 * - Оригинал + перевод: оригинальный DOM не меняется, перевод — в отдельном элементе `.lmt-translation`
 *   рядом с блоком (тот же тег) или, где соседний элемент сломал бы разметку (ячейка таблицы, summary,
 *   ссылка), — в конце самого блока.
 * Ответ модели превращается в текстовые узлы + исходные элементы (или их копии) — никакого innerHTML.
 */
import { RUN_ATTR, TRANSLATION_CLASS, unwrapRun } from './collector';
import { buildTranslation, restoreOriginal, type Segment } from './segmenter';
import { plainFallback } from '@lm-translate/core';
import type { DisplayMode } from '../shared/settings';

export const PENDING_CLASS = 'lmt-pending';
export const ID_ATTR = 'data-lmt-id';
const LOG = '[lm-translate]';

/**
 * Теги, рядом с которыми можно поставить такой же элемент с переводом.
 * li с переводом не получает своего номера в списке (display: block в styles.css).
 */
const SIBLING_TAGS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'dt', 'dd', 'div']);

/** Снимает класс ожидания; пустой атрибут class не оставляем, чтобы DOM страницы остался прежним. */
function clearPending(el: HTMLElement): void {
  el.classList.remove(PENDING_CLASS);
  if (el.classList.length === 0) el.removeAttribute('class');
}

/** queued — найден, но ещё не отправлен; pending — ждёт перевода. */
type EntryState = 'queued' | 'pending' | 'translated' | 'failed';

/** Что сейчас на странице: оригинал, перевод вместо оригинала или перевод рядом с ним. */
type Shown = 'original' | 'replace' | 'dual';

interface Entry {
  el: HTMLElement;
  segment: Segment;
  translation: string | null;
  /** Перевод вставляется простым текстом: модель так и не сохранила метки. */
  plain: boolean;
  state: EntryState;
  /** Блок — обёртка прогона в смешанном элементе (collector.wrapRun). */
  run: boolean;
  /** Обёртка снята, пока показан оригинал: DOM страницы в точности исходный. */
  unwrapped: boolean;
  shown: Shown;
  /** Элемент с переводом в режиме «оригинал + перевод». */
  box: HTMLElement | null;
  /**
   * Всегда «оригинал + перевод», при любом режиме страницы (перевод при наведении). Такой блок
   * показывает перевод и тогда, когда остальная страница показана в оригинале.
   */
  dual: boolean;
}

export interface RegisterOptions {
  dual?: boolean;
}

export interface RendererStats {
  total: number;
  done: number;
  pending: number;
  failed: number;
}

/** Подгонка высоты блоков под перевод (height-fixer.ts). */
export interface LayoutFixer {
  fit(target: HTMLElement, owner: HTMLElement): void;
  restore(owner: HTMLElement): void;
}

export class Renderer {
  private readonly entries = new Map<string, Entry>();
  private readonly layout: LayoutFixer | null;

  constructor(layout: LayoutFixer | null = null) {
    this.layout = layout;
  }
  private nextId = 1;
  private showingOriginalFlag = false;
  private modeValue: DisplayMode = 'replace';
  private hintsValue = false;

  get showingOriginal(): boolean {
    return this.showingOriginalFlag;
  }

  get mode(): DisplayMode {
    return this.modeValue;
  }

  /** Меняет режим отображения; уже переведённые блоки перерисовываются сразу. */
  setMode(mode: DisplayMode): void {
    if (mode === this.modeValue) return;
    this.modeValue = mode;
    if (this.showingOriginalFlag) return;
    for (const entry of this.entries.values()) {
      if (entry.state === 'translated') this.render(entry);
    }
  }

  /** Оригинал в скобках у названий кнопок (настройка labelHints); переведённые блоки перерисовываются сразу. */
  setLabelHints(on: boolean): void {
    if (on === this.hintsValue) return;
    this.hintsValue = on;
    for (const entry of this.entries.values()) {
      if (entry.state === 'translated' && (!this.showingOriginalFlag || entry.dual)) this.render(entry);
    }
  }

  /** Берёт блок под управление: присваивает id и запоминает исходную структуру. */
  register(el: HTMLElement, segment: Segment, options: RegisterOptions = {}): string {
    const id = String(this.nextId++);
    el.setAttribute(ID_ATTR, id);
    this.entries.set(id, {
      el,
      segment,
      translation: null,
      plain: false,
      state: 'queued',
      run: el.hasAttribute(RUN_ATTR),
      unwrapped: false,
      shown: 'original',
      box: null,
      dual: options.dual === true,
    });
    return id;
  }

  /** Блок показывает перевод всегда под собой (перевод при наведении). */
  isDual(id: string): boolean {
    return this.entries.get(id)?.dual === true;
  }

  /** id блока, к которому относится узел: сам блок или его перевод рядом («оригинал + перевод»). */
  idAt(node: Node): string | null {
    for (const [id, entry] of this.entries) {
      if (entry.el.contains(node) || entry.box?.contains(node)) return id;
    }
    return null;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  getElement(id: string): HTMLElement | undefined {
    return this.entries.get(id)?.el;
  }

  getSegment(id: string): Segment | undefined {
    return this.entries.get(id)?.segment;
  }

  /** id блоков без перевода и не в работе (после ошибки или «Стоп») — их можно отправить ещё раз. */
  unsentIds(): string[] {
    return [...this.entries].filter(([, e]) => e.state === 'failed' || e.state === 'queued').map(([id]) => id);
  }

  markPending(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.state === 'translated') return;
    entry.state = 'pending';
    entry.el.classList.add(PENDING_CLASS);
  }

  /** «Стоп»: блок больше не ждёт перевода, но при следующем «Перевести» будет отправлен снова. */
  markQueued(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== 'pending') return;
    entry.state = 'queued';
    clearPending(entry.el);
  }

  applyTranslation(id: string, text: string, plain = false): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.translation = text;
    entry.plain = plain;
    entry.state = 'translated';
    clearPending(entry.el);
    if (!this.showingOriginalFlag || entry.dual) this.render(entry);
  }

  markFailed(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.state === 'translated') return;
    entry.state = 'failed';
    clearPending(entry.el);
  }

  /** Возвращает исходные узлы во все переведённые блоки, без запросов к модели; обёртки прогонов снимаются. */
  showOriginal(): void {
    this.showingOriginalFlag = true;
    for (const entry of this.entries.values()) {
      this.toOriginal(entry);
      this.unwrap(entry);
    }
  }

  /** Снова показывает переводы из памяти. */
  showTranslation(): void {
    if (!this.showingOriginalFlag) return;
    this.showingOriginalFlag = false;
    for (const entry of this.entries.values()) {
      this.rewrap(entry); // и для непереведённых — иначе обход взял бы их текст вторым блоком
      if (entry.state === 'translated') this.render(entry);
    }
  }

  /** Полный откат: оригинал на место, все пометки сняты (например, при смене целевого языка). */
  reset(): void {
    for (const entry of this.entries.values()) {
      this.toOriginal(entry);
      this.unwrap(entry);
      clearPending(entry.el);
      entry.el.removeAttribute(ID_ATTR);
    }
    this.entries.clear();
    this.showingOriginalFlag = false;
  }

  /**
   * Перестаёт вести блок, который изменил сам сайт: его содержимое теперь новое, откатывать нечего.
   * Перевод рядом с блоком убирается, обёртка прогона снимается.
   * Возвращает элемент, в котором блок нужно искать заново (для прогона — его родитель), или null.
   */
  forget(id: string): HTMLElement | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    this.entries.delete(id);
    entry.box?.remove();
    this.layout?.restore(entry.el);
    clearPending(entry.el);
    entry.el.removeAttribute(ID_ATTR);
    if (!entry.run) return entry.el;
    const parent = entry.el.parentElement;
    if (!entry.unwrapped && parent) unwrapRun(entry.el);
    return parent;
  }

  /** Убирает блоки, которых больше нет на странице (сайт удалил их). Возвращает их id. */
  dropDetached(): string[] {
    const dropped: string[] = [];
    for (const [id, entry] of this.entries) {
      if (entry.unwrapped || entry.el.isConnected) continue;
      entry.box?.remove();
      this.entries.delete(id);
      dropped.push(id);
    }
    return dropped;
  }

  private toOriginal(entry: Entry): void {
    this.layout?.restore(entry.el);
    if (entry.shown === 'replace') restoreOriginal(entry.segment);
    entry.box?.remove();
    entry.box = null;
    entry.shown = 'original';
  }

  private unwrap(entry: Entry): void {
    if (!entry.run || entry.unwrapped) return;
    unwrapRun(entry.el);
    entry.unwrapped = true;
  }

  /** Возвращает обёртку прогона на место его исходных узлов. */
  private rewrap(entry: Entry): void {
    if (!entry.run || !entry.unwrapped) return;
    const nodes = entry.segment.snapshot[0]![1];
    const first = nodes[0];
    if (!first?.parentNode) return; // сайт убрал этот текст
    first.parentNode.insertBefore(entry.el, first);
    entry.el.append(...nodes);
    entry.unwrapped = false;
  }

  stats(): RendererStats {
    let done = 0;
    let pending = 0;
    let failed = 0;
    for (const entry of this.entries.values()) {
      if (entry.state === 'translated') done++;
      else if (entry.state === 'pending') pending++;
      else if (entry.state === 'failed') failed++;
    }
    return { total: this.entries.size, done, pending, failed };
  }

  /** Узлы перевода; при сломанных метках — простой текст. */
  private translationNodes(entry: Entry, clone: boolean): Node[] {
    const doc = entry.el.ownerDocument;
    const text = entry.translation ?? '';
    const nodes = entry.plain ? null : buildTranslation(entry.segment, text, doc, clone, this.hintsValue);
    if (nodes !== null) return nodes;
    if (!entry.plain) {
      console.info(LOG, 'Метки в переводе не совпали, вставляю простой текст:', { source: entry.segment.text, text });
      entry.plain = true;
    }
    return [doc.createTextNode(plainFallback(entry.segment.text, text))];
  }

  private render(entry: Entry): void {
    this.rewrap(entry);
    if (entry.unwrapped) return;
    if (this.modeValue === 'dual' || entry.dual) this.renderDual(entry);
    else this.renderReplace(entry);
  }

  private renderReplace(entry: Entry): void {
    entry.box?.remove();
    entry.box = null;
    entry.el.replaceChildren(...this.translationNodes(entry, false));
    entry.shown = 'replace';
    this.layout?.fit(entry.el, entry.el);
  }

  private renderDual(entry: Entry): void {
    if (entry.shown === 'replace') restoreOriginal(entry.segment);
    const nodes = this.translationNodes(entry, true);
    if (!entry.box?.isConnected) {
      entry.box?.remove();
      entry.box = this.createBox(entry);
    }
    entry.box.replaceChildren(...nodes);
    entry.shown = 'dual';
    this.layout?.fit(entry.box, entry.el);
  }

  /** Элемент для перевода в режиме «оригинал + перевод»: рядом с блоком или в его конце. */
  private createBox(entry: Entry): HTMLElement {
    const el = entry.el;
    const sibling = !entry.run && SIBLING_TAGS.has(el.localName);
    const box = el.ownerDocument.createElement(sibling ? el.localName : 'span');
    box.className = TRANSLATION_CLASS;
    if (sibling || entry.run) el.after(box);
    else el.append(box);
    return box;
  }
}
