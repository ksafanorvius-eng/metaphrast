/**
 * Текст страницы для помощника (ROADMAP шаг 6): абзацы по порядку документа, какие из них на экране,
 * где выделение. Уже переведённые блоки отдаются в оригинале (текст из сегмента), остальные — как есть.
 */
import { stripMarkers, UNKNOWN_LANG } from '@lm-translate/core';
import { collectBlocks, normalizeText } from './collector';

export interface ContextBlock {
  el: HTMLElement;
  text: string;
  /** Узлы прогона внутри смешанного элемента (у обычного блока — нет). */
  nodes?: readonly Node[];
  /** Текст в DOM совпадает с text (блок не заменён переводом) — по нему можно мерить выделение. */
  inDom: boolean;
}

/** Блок, взятый расширением под перевод: элемент и исходный текст (с метками). */
export interface RegisteredBlock {
  el: HTMLElement;
  source: string;
}

function firstNode(block: ContextBlock): Node {
  return block.nodes?.[0] ?? block.el;
}

/**
 * Все абзацы страницы: переведённые (registered) и ещё не тронутые, по порядку документа.
 * Язык не фильтруется: пересказать можно и страницу на своём языке.
 */
export function pageBlocks(root: HTMLElement, registered: readonly RegisteredBlock[]): ContextBlock[] {
  const blocks: ContextBlock[] = registered
    .map((r) => {
      const text = normalizeText(stripMarkers(r.source));
      // В DOM оригинал: перевод ещё не пришёл, показан оригинал или режим «оригинал + перевод».
      return { el: r.el, text, inDom: normalizeText(r.el.textContent ?? '') === text };
    })
    .filter((b) => b.text !== '' && b.el.isConnected);
  for (const block of collectBlocks(root, { targetLang: UNKNOWN_LANG })) {
    blocks.push({ el: block.el, text: block.text, ...(block.run ? { nodes: block.run } : {}), inDom: true });
  }
  blocks.sort((a, b) => {
    const pos = firstNode(a).compareDocumentPosition(firstNode(b));
    return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : pos & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
  });
  return blocks;
}

function rectOf(block: ContextBlock): DOMRect | null {
  if (!block.nodes) return block.el.getBoundingClientRect();
  const range = document.createRange();
  range.setStartBefore(block.nodes[0]!);
  range.setEndAfter(block.nodes[block.nodes.length - 1]!);
  return range.getBoundingClientRect();
}

/** Номера абзацев, которые хоть частью видны на экране. */
export function visibleIndices(blocks: readonly ContextBlock[], viewportHeight: number): number[] {
  const out: number[] = [];
  blocks.forEach((block, i) => {
    const rect = rectOf(block);
    if (rect && rect.height > 0 && rect.bottom > 0 && rect.top < viewportHeight) out.push(i);
  });
  return out;
}

/** Сколько абзацев прочитано: все, что начинаются выше нижнего края экрана. */
export function readCount(blocks: readonly ContextBlock[], viewportHeight: number): number {
  let count = 0;
  blocks.forEach((block, i) => {
    const rect = rectOf(block);
    if (rect && rect.height > 0 && rect.top < viewportHeight) count = i + 1;
  });
  return count;
}

function contains(block: ContextBlock, node: Node): boolean {
  if (block.nodes) return block.nodes.some((n) => n === node || n.contains(node));
  return block.el.contains(node);
}

/**
 * Абзац с выделением и сколько знаков абзаца до конца выделения (для «кто это?» без спойлеров).
 * Блок, заменённый переводом, меряется целиком: знаки перевода и оригинала не совпадают.
 */
export function selectionFocus(blocks: readonly ContextBlock[], range: Range): { focus: number; offset: number } | null {
  const focus = blocks.findIndex((b) => contains(b, range.endContainer));
  const index = focus >= 0 ? focus : blocks.findIndex((b) => contains(b, range.startContainer));
  if (index < 0) return null;
  const block = blocks[index]!;
  if (!block.inDom) return { focus: index, offset: block.text.length };
  const before = document.createRange();
  before.setStartBefore(firstNode(block));
  before.setEnd(range.endContainer, range.endOffset);
  return { focus: index, offset: Math.min(block.text.length, normalizeText(before.toString()).length) };
}
