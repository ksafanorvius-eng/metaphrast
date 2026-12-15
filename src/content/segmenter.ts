/**
 * Inline-теги → метки и обратно (SPEC.md, «Алгоритм», шаг 2).
 *
 *   Оригинал:  Read <a href="/docs">the docs</a> before <b>installing</b>.
 *   Модели:    Read <1>the docs</1> before <2>installing</2>.
 *   Ответ:     Прочитайте <1>документацию</1> перед <2>установкой</2>.
 *
 * Ответ разбирается собственным токенизатором (shared/markers.ts), без innerHTML/DOMParser.
 * Метки переносят те же самые элементы (ссылка остаётся той же ссылкой с обработчиками),
 * текст внутри — новые текстовые узлы.
 */
import { hasLetters, hasMarkerLikeText, tokenize, validateMarkers } from '@lm-translate/core';

export interface Segment {
  /** Текст для модели, с метками. */
  text: string;
  /** Элементы по номерам меток (и парные, и одиночные). */
  slots: Map<number, Element>;
  /** Исходные дочерние узлы блока и всех затронутых элементов — для отката. */
  snapshot: Array<[Element, Node[]]>;
  /** Парные метки — названия кнопок и меню (isLabel): номер → исходный текст для подсказки в скобках. */
  labels: Map<number, string>;
}

/*
 * Парными считаются все остальные элементы с буквами внутри: a, b, strong, i, em, u, s, mark, sup, sub,
 * small, abbr, span с атрибутами и т. п. Неизвестные элементы тоже переносятся как пара — так вёрстка
 * сохраняется надёжнее, чем если бы их содержимое растворялось в тексте родителя.
 */

/** Одиночные: содержимое не переводится и возвращается как есть. */
const ATOMIC = new Set([
  'br', 'wbr', 'img', 'picture', 'svg', 'math', 'code', 'kbd', 'samp', 'pre', 'input', 'button', 'select',
  'textarea', 'video', 'audio', 'canvas', 'iframe', 'object', 'embed', 'meter', 'progress', 'script',
  'style', 'noscript', 'template',
]);

/** Подписи ruby (фуригана) в текст для модели не попадают. */
const IGNORED = new Set(['rt', 'rp']);

/** Контейнеры без собственного смысла: их содержимое разворачивается в текст родителя. */
const TRANSPARENT = new Set(['ruby', 'rb', 'nobr']);

function isNoTranslate(el: Element): boolean {
  if (el.getAttribute('translate') === 'no' || el.classList.contains('notranslate')) return true;
  const editable = el.getAttribute('contenteditable');
  return editable !== null && editable !== 'false';
}

function isTransparent(el: Element): boolean {
  if (TRANSPARENT.has(el.localName)) return true;
  // span без атрибутов ничего не оформляет — метка для него только мешала бы модели
  return el.localName === 'span' && el.attributes.length === 0;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Оформление, у которого нет своего смысла, кроме выделения. */
const EMPHASIS = new Set(['em', 'i', 'strong', 'b', 'u']);

/** Служебные слова английского: союзы, частицы, предлоги, связки. */
const FUNCTION_WORDS = new Set([
  'and', 'or', 'nor', 'not', 'both', 'either', 'neither', 'but', 'yet', 'so', 'only', 'also', 'even', 'just',
  'all', 'any', 'no', 'never', 'always', 'very', 'too', 'more', 'most', 'less', 'least', 'than', 'then', 'if',
  'is', 'are', 'was', 'were', 'be', 'do', 'does', 'did', 'can', 'will', 'must', 'should', 'may', 'might',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'the', 'a', 'an', 'before', 'after',
]);

/**
 * Выделено одно служебное слово. Метка вокруг него сбивает модель: «both automate <1>and</1> augment» →
 * «как <1>, так и</1> усилить» — «автоматизировать» пропадает 10 раз из 10, без метки — 0 из 10
 * (замер шага 8). Такое выделение растворяется в тексте: в переводе его не будет, смысл сохранится.
 */
function isFunctionWordEmphasis(el: Element): boolean {
  if (!EMPHASIS.has(el.localName) || el.children.length > 0) return false;
  return FUNCTION_WORDS.has(collapse(el.textContent ?? '').toLowerCase());
}

const LABEL_TAGS = new Set(['strong', 'b']);
const LABEL_MAX_WORDS = 5;
const LABEL_MAX_CHARS = 40;

/**
 * Короткий жирный текст с заглавной буквы внутри предложения — обычно название кнопки, меню или вкладки:
 * «go to <b>Settings > Capabilities</b>», «click <b>Update</b>». Его перевод получает оригинал в скобках,
 * чтобы кнопку можно было найти в английском интерфейсе. Не названия: выделение в начале блока
 * (вступление «<b>Dictation.</b> Talk…»), со строчной буквы («work with <b>your actual files</b>»),
 * длинное, со вложенными элементами. На 10 уроках academy.claude.com правило находит все 17 названий;
 * лишние — названия тарифов («Team plans»), подсказка у них не мешает.
 * @returns исходный текст названия или null.
 */
function labelText(el: Element, textBefore: string): string | null {
  if (!LABEL_TAGS.has(el.localName) || el.children.length > 0 || !collapse(textBefore)) return null;
  if (el.closest('a')) return null; // ссылка — не кнопка интерфейса
  const text = collapse(el.textContent ?? '');
  if (text.length > LABEL_MAX_CHARS || text.split(' ').length > LABEL_MAX_WORDS) return null;
  return /^[^\p{L}]*\p{Lu}/u.test(text) || text.includes('>') ? text : null;
}

/** Строит текст с метками для блока и запоминает его исходную структуру. */
export function segment(block: Element): Segment {
  const slots = new Map<number, Element>();
  const labels = new Map<number, string>();
  const snapshot: Array<[Element, Node[]]> = [[block, Array.from(block.childNodes)]];
  let raw = '';
  let plain = '';
  let counter = 0;

  const walk = (parent: Element): void => {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        raw += node.nodeValue ?? '';
        plain += node.nodeValue ?? '';
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const el = node as Element;
      const name = el.localName;
      if (IGNORED.has(name)) continue;

      if (ATOMIC.has(name) || isNoTranslate(el) || !hasLetters(el.textContent ?? '')) {
        const id = ++counter;
        slots.set(id, el);
        raw += `<x${id}/>`;
        plain += el.textContent ?? '';
        continue;
      }
      if (isTransparent(el) || isFunctionWordEmphasis(el)) {
        snapshot.push([el, Array.from(el.childNodes)]);
        walk(el);
        continue;
      }
      const id = ++counter;
      slots.set(id, el);
      snapshot.push([el, Array.from(el.childNodes)]);
      const label = labelText(el, plain);
      if (label !== null) labels.set(id, label);
      raw += `<${id}>`;
      walk(el);
      raw += `</${id}>`;
    }
  };
  walk(block);

  // Текст страницы сам похож на метки (например, «<1>» в статье о HTML) — переводим без форматирования.
  if (slots.size === 0 || hasMarkerLikeText(plain)) {
    return { text: collapse(plain), slots: new Map(), snapshot, labels: new Map() };
  }
  return { text: collapse(raw), slots, snapshot, labels };
}

/**
 * Копия элемента для режима «оригинал + перевод»: парный — без содержимого (его заменит перевод),
 * одиночный — целиком. id убираются, чтобы на странице не было двух элементов с одним id.
 */
function cloneSlot(el: Element, deep: boolean): Element {
  const copy = el.cloneNode(deep) as Element;
  copy.removeAttribute('id');
  if (deep) for (const inner of copy.querySelectorAll('[id]')) inner.removeAttribute('id');
  return copy;
}

/** Класс подсказки с оригиналом названия кнопки: « (Settings)». */
export const HINT_CLASS = 'lmt-hint';

function hintNode(doc: Document, original: string): HTMLElement {
  const hint = doc.createElement('span');
  hint.className = HINT_CLASS;
  hint.textContent = ` (${original})`;
  return hint;
}

/**
 * Собирает узлы перевода: текстовые узлы + те же элементы на местах меток.
 * clone = true — копии элементов вместо них самих: оригинал остаётся на месте нетронутым.
 * hints = true — после переведённых названий кнопок (Segment.labels) оригинал в скобках;
 * если перевод совпал с оригиналом (название не переводилось), подсказки нет.
 * Возвращает null, если метки в переводе не совпадают с исходными.
 */
export function buildTranslation(
  seg: Segment,
  rawTranslation: string,
  doc: Document,
  clone = false,
  hints = false,
): Node[] | null {
  const translation = rawTranslation.trim();
  if (seg.slots.size === 0) return [doc.createTextNode(translation)];
  if (!validateMarkers(seg.text, translation)) return null;

  type Frame = { el: Element | null; children: Node[] };
  const stack: Frame[] = [{ el: null, children: [] }];
  for (const token of tokenize(translation)) {
    const top = stack[stack.length - 1]!;
    switch (token.kind) {
      case 'text':
        top.children.push(doc.createTextNode(token.text));
        break;
      case 'atom': {
        const el = seg.slots.get(token.id)!;
        top.children.push(clone ? cloneSlot(el, true) : el);
        break;
      }
      case 'open': {
        const el = seg.slots.get(token.id)!;
        stack.push({ el: clone ? cloneSlot(el, false) : el, children: [] });
        break;
      }
      case 'close': {
        const frame = stack.pop()!;
        frame.el!.replaceChildren(...frame.children);
        const parent = stack[stack.length - 1]!.children;
        parent.push(frame.el!);
        const original = hints ? seg.labels.get(token.id) : undefined;
        if (original !== undefined && collapse(frame.el!.textContent ?? '').toLowerCase() !== original.toLowerCase()) {
          parent.push(hintNode(doc, original));
        }
        break;
      }
    }
  }
  return stack[0]!.children;
}

/** Возвращает блок к исходному виду: те же узлы на тех же местах. */
export function restoreOriginal(seg: Segment): void {
  // Сначала вложенные элементы, в конце сам блок.
  for (let i = seg.snapshot.length - 1; i >= 0; i--) {
    const [el, children] = seg.snapshot[i]!;
    el.replaceChildren(...children);
  }
}
