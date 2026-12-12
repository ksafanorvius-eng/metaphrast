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
import { hasLetters } from '../shared/lang';
import { hasMarkerLikeText, tokenize, validateMarkers } from '../shared/markers';

export interface Segment {
  /** Текст для модели, с метками. */
  text: string;
  /** Элементы по номерам меток (и парные, и одиночные). */
  slots: Map<number, Element>;
  /** Исходные дочерние узлы блока и всех затронутых элементов — для отката. */
  snapshot: Array<[Element, Node[]]>;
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

/** Строит текст с метками для блока и запоминает его исходную структуру. */
export function segment(block: Element): Segment {
  const slots = new Map<number, Element>();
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
      if (isTransparent(el)) {
        snapshot.push([el, Array.from(el.childNodes)]);
        walk(el);
        continue;
      }
      const id = ++counter;
      slots.set(id, el);
      snapshot.push([el, Array.from(el.childNodes)]);
      raw += `<${id}>`;
      walk(el);
      raw += `</${id}>`;
    }
  };
  walk(block);

  // Текст страницы сам похож на метки (например, «<1>» в статье о HTML) — переводим без форматирования.
  if (slots.size === 0 || hasMarkerLikeText(plain)) {
    return { text: collapse(plain), slots: new Map(), snapshot };
  }
  return { text: collapse(raw), slots, snapshot };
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

/**
 * Собирает узлы перевода: текстовые узлы + те же элементы на местах меток.
 * clone = true — копии элементов вместо них самих: оригинал остаётся на месте нетронутым.
 * Возвращает null, если метки в переводе не совпадают с исходными.
 */
export function buildTranslation(seg: Segment, rawTranslation: string, doc: Document, clone = false): Node[] | null {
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
        stack[stack.length - 1]!.children.push(frame.el!);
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
