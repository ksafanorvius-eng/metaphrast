/**
 * Поиск переводимых блоков (SPEC.md, «Алгоритм», шаг 1).
 *
 * Обычный блок — элемент без блочных потомков (абзац, ячейка, пункт списка, div/span с текстом).
 * Смешанный элемент — у которого есть и собственный текст, и блочные потомки, например ячейка таблицы
 * с текстом, ссылками и абзацем ниже. Подряд идущие текст и inline-элементы в нём собираются
 * в «прогон» и переводятся одним блоком; перед переводом прогон оборачивается в span (wrapRun).
 */
import { hasLetters, isAlreadyInLanguage } from '@lm-translate/core';

export interface Block {
  /** Элемент блока; для прогона — его родитель (до оборачивания). */
  el: HTMLElement;
  text: string;
  /** Узлы прогона внутри смешанного элемента: их нужно обернуть (wrapRun) и переводить обёртку. */
  run?: Node[];
}

export interface CollectOptions {
  targetLang: string;
  /** Фильтр видимости; без него берутся все блоки. */
  isVisible?: (el: HTMLElement) => boolean;
  /**
   * Корень сам может быть блоком (новый элемент, который добавил сайт).
   * По умолчанию — нет: при обходе всей страницы корень — это body.
   */
  includeRoot?: boolean;
}

/** Элементы, внутрь которых не заходим. */
const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'pre', 'code', 'kbd', 'samp', 'textarea', 'input', 'select',
  'option', 'svg', 'math', 'template', 'iframe', 'canvas', 'object', 'embed', 'video', 'audio',
]);

/** Содержимое этих элементов не учитывается в тексте прогона (это не видимый текст). */
const NON_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template']);

/** Блоки по тегу (SPEC): берутся целиком, если внутри только inline-содержимое. */
const BLOCK_TAGS = new Set([
  'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th', 'dt', 'dd',
  'blockquote', 'figcaption', 'summary', 'label', 'caption',
]);

/** Блочные элементы: если такой есть внутри, элемент — контейнер, а не блок. */
const BLOCK_LEVEL = new Set([
  'address', 'article', 'aside', 'blockquote', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'hgroup', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'tr', 'ul',
]);
const BLOCK_LEVEL_SELECTOR = [...BLOCK_LEVEL].join(',');

/** Атрибут обёртки прогона. */
export const RUN_ATTR = 'data-lmt-run';

/** Класс элементов, которые вставляет само расширение (перевод в режиме «оригинал + перевод»). */
export const TRANSLATION_CLASS = 'lmt-translation';

export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Одиночный URL или e-mail — переводить нечего. */
export function isUrlLike(text: string): boolean {
  return /^(https?:\/\/|www\.)\S+$/i.test(text) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
}

function isTranslatable(text: string, targetLang: string): boolean {
  return hasLetters(text) && !isUrlLike(text) && !isAlreadyInLanguage(text, targetLang);
}

function shouldSkip(el: Element): boolean {
  if (SKIP_TAGS.has(el.localName)) return true;
  if (el.hasAttribute('data-lmt-id')) return true;
  if (el.getAttribute('translate') === 'no') return true;
  if (el.classList.contains('notranslate')) return true;
  if (el.classList.contains(TRANSLATION_CLASS)) return true;
  const editable = el.getAttribute('contenteditable');
  if (editable !== null && editable !== 'false') return true;
  return false;
}

/**
 * Элемент лежит внутри того, что не переводится (код, поле ввода, notranslate, перевод самого
 * расширения) или внутри уже взятого блока. Нужно для содержимого, которое сайт добавил позже:
 * обход страницы такие места пропускает, а новый корень может оказаться глубоко внутри них.
 */
export function isExcluded(el: Element): boolean {
  for (let node: Element | null = el.parentElement; node; node = node.parentElement) {
    if (shouldSkip(node)) return true;
  }
  return false;
}

function isText(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE;
}

function isBlankText(node: Node): boolean {
  return isText(node) && !/\S/.test(node.nodeValue ?? '');
}

function hasDirectText(el: Element): boolean {
  for (const node of el.childNodes) {
    if (isText(node) && !isBlankText(node)) return true;
  }
  return false;
}

function hasBlockDescendant(el: Element): boolean {
  return el.querySelector(BLOCK_LEVEL_SELECTOR) !== null;
}

/**
 * Блок — элемент без блочных потомков, у которого либо тег из BLOCK_TAGS, либо собственный текст
 * (div/span и другие inline-элементы с прямым текстом, например ссылка меню рядом с вложенным списком).
 */
function isBlockShaped(el: Element): boolean {
  if (!BLOCK_TAGS.has(el.localName) && !hasDirectText(el)) return false;
  return !hasBlockDescendant(el);
}

/** Может ли элемент стоять внутри прогона: inline, без блочных потомков и не содержит уже взятых блоков. */
function isInlineContent(el: Element): boolean {
  if (BLOCK_LEVEL.has(el.localName) || hasBlockDescendant(el)) return false;
  return !el.hasAttribute('data-lmt-id') && el.querySelector('[data-lmt-id]') === null;
}

function runText(nodes: readonly Node[]): string {
  let text = '';
  for (const node of nodes) {
    if (isText(node)) text += node.nodeValue ?? '';
    else if (node.nodeType === Node.ELEMENT_NODE && !NON_TEXT_TAGS.has((node as Element).localName)) {
      text += node.textContent ?? '';
    }
  }
  return text;
}

/**
 * Прогоны смешанного элемента: подряд идущие текст и inline-элементы между блочными детьми.
 * Узлы прогонов помечаются в claimed, чтобы обход не взял вложенные ссылки отдельными блоками.
 */
function collectRuns(el: HTMLElement, claimed: Set<Node>, blocks: Block[], options: CollectOptions): void {
  let run: Node[] = [];
  const flush = (): void => {
    let start = 0;
    let end = run.length;
    while (start < end && isBlankText(run[start]!)) start++;
    while (end > start && isBlankText(run[end - 1]!)) end--;
    const nodes = run.slice(start, end);
    run = [];
    if (nodes.length === 0) return;
    // Прогон из одного элемента обёртка не нужна — его возьмёт обычный обход.
    if (nodes.length === 1 && !isText(nodes[0]!)) return;
    for (const node of nodes) claimed.add(node);
    const text = normalizeText(runText(nodes));
    if (isTranslatable(text, options.targetLang) && (options.isVisible?.(el) ?? true)) {
      blocks.push({ el, text, run: nodes });
    }
  };

  for (const child of el.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE && !isInlineContent(child as Element)) flush();
    else if (isText(child) || child.nodeType === Node.ELEMENT_NODE) run.push(child);
  }
  flush();
}

/** Обходит дерево (включая открытые shadowRoot) и возвращает найденные блоки. */
export function collectBlocks(root: Element | ShadowRoot, options: CollectOptions): Block[] {
  const blocks: Block[] = [];
  const claimed = new Set<Node>();
  const doc = root.ownerDocument ?? document;

  const visit = (el: HTMLElement): boolean => {
    if (claimed.has(el) || shouldSkip(el)) return false;
    if (el.shadowRoot) blocks.push(...collectBlocks(el.shadowRoot, options));
    if (isBlockShaped(el)) {
      const text = normalizeText(el.textContent ?? '');
      if (isTranslatable(text, options.targetLang) && (options.isVisible?.(el) ?? true)) blocks.push({ el, text });
      return false;
    }
    if (hasDirectText(el)) collectRuns(el, claimed, blocks, options);
    return true; // спуститься к детям
  };

  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as HTMLElement;
    if (options.includeRoot) {
      if (!visit(el)) return blocks; // корень — сам блок или пропускается
    } else if (!shouldSkip(el) && !isBlockShaped(el) && hasDirectText(el)) {
      collectRuns(el, claimed, blocks, options);
    }
  }

  // Навигация вручную: у найденного блока или пропущенного элемента потомков не обходим.
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node: Node | null = walker.firstChild();
  while (node) {
    const descend = visit(node as HTMLElement);
    node = descend ? (walker.firstChild() ?? nextSkippingChildren(walker)) : nextSkippingChildren(walker);
  }
  return blocks;
}

function nextSkippingChildren(walker: TreeWalker): Node | null {
  for (;;) {
    const sibling = walker.nextSibling();
    if (sibling) return sibling;
    if (!walker.parentNode()) return null;
  }
}

/** Оборачивает узлы прогона в span — он станет элементом блока. Узлы должны идти подряд у одного родителя. */
export function wrapRun(nodes: readonly Node[]): HTMLElement {
  const first = nodes[0]!;
  const wrapper = first.ownerDocument!.createElement('span');
  wrapper.setAttribute(RUN_ATTR, '');
  first.parentNode!.insertBefore(wrapper, first);
  wrapper.append(...nodes);
  return wrapper;
}

/** Снимает обёртку прогона: её дети встают на её место. */
export function unwrapRun(wrapper: HTMLElement): void {
  wrapper.replaceWith(...Array.from(wrapper.childNodes));
}
