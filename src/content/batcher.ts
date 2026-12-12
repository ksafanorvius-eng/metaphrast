/**
 * Сборка пачек (SPEC.md, «Алгоритм», шаг 3).
 * - Соседние блоки собираются в пачку до лимита токенов профиля и не больше 20 блоков.
 * - Блок длиннее лимита делится по предложениям (для китайского и японского граница — 。！？),
 *   но только вне меток <1>…</1>, чтобы каждая часть оставалась корректной разметкой.
 */
import { estimateTokens } from '../shared/lang';
import { markerDepthAt } from '../shared/markers';
import type { BatchItem } from '../shared/types';

export const MAX_BATCH_ITEMS = 20;

export function makeBatches<T extends { text: string }>(
  blocks: readonly T[],
  maxTokens: number,
  maxItems = MAX_BATCH_ITEMS,
): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let tokens = 0;

  for (const block of blocks) {
    const cost = estimateTokens(block.text);
    if (current.length > 0 && (tokens + cost > maxTokens || current.length >= maxItems)) {
      batches.push(current);
      current = [];
      tokens = 0;
    }
    current.push(block);
    tokens += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Конец предложения: `. ! ? …` (с закрывающими кавычками, скобками и метками `</1>`) и пробел после,
 * либо китайские/японские `。！？` — пробел после них не нужен.
 */
const SENTENCE_END = /[.!?…]+(?:["'”’»)\]]|<\/\d+>)*\s+|[。！？]+(?:[」』）”’]|<\/\d+>)*\s*/g;

/** Делит текст на предложения; склейка частей даёт исходный текст. */
export function splitSentences(text: string): string[] {
  const depthAt = markerDepthAt(text);
  const parts: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    if (end >= text.length) break;
    if (depthAt(end) !== 0) continue; // внутри метки делить нельзя
    parts.push(text.slice(start, end));
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

/** Делит слишком длинный текст на части не больше maxTokens (предложение длиннее лимита — одной частью). */
export function splitLongText(text: string, maxTokens: number): string[] {
  if (estimateTokens(text) <= maxTokens) return [text];
  const chunks: string[] = [];
  let current = '';
  for (const sentence of splitSentences(text)) {
    if (current && estimateTokens(current + sentence) > maxTokens) {
      chunks.push(current.trim());
      current = '';
    }
    current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

interface PartsState {
  texts: (string | null)[];
  plain: boolean;
  failed: boolean;
}

export interface AssembledBlock {
  blockId: string;
  text: string;
  plain: boolean;
}

/**
 * Длинные блоки уходят в модель частями `<blockId>.<n>`; здесь части собираются обратно.
 * Обычный блок — одна часть с id блока.
 */
export class PartsAssembler {
  private readonly parts = new Map<string, PartsState>();

  /** @param joiner — чем склеивать переведённые части (пробел; для китайского и японского — пустая строка). */
  constructor(private readonly joiner = ' ') {}

  split(blockId: string, text: string, maxTokens: number): BatchItem[] {
    const chunks = splitLongText(text, maxTokens);
    if (chunks.length === 1) return [{ id: blockId, text }];
    this.parts.set(blockId, { texts: chunks.map(() => null), plain: false, failed: false });
    return chunks.map((chunk, i) => ({ id: `${blockId}.${i}`, text: chunk }));
  }

  blockIdOf(itemId: string): string {
    const dot = itemId.indexOf('.');
    return dot < 0 ? itemId : itemId.slice(0, dot);
  }

  /** Принимает перевод части; возвращает блок целиком, когда пришли все части. */
  accept(itemId: string, text: string, plain: boolean): AssembledBlock | null {
    const blockId = this.blockIdOf(itemId);
    const state = this.parts.get(blockId);
    if (!state) return { blockId, text, plain };
    const index = Number(itemId.slice(blockId.length + 1));
    if (state.failed || !(index >= 0 && index < state.texts.length)) return null;
    state.texts[index] = text;
    state.plain ||= plain;
    if (state.texts.some((t) => t === null)) return null;
    this.parts.delete(blockId);
    return { blockId, text: state.texts.join(this.joiner), plain: state.plain };
  }

  /** Часть не перевелась — блок целиком считается неудачным. Возвращает id блока. */
  fail(itemId: string): string {
    const blockId = this.blockIdOf(itemId);
    const state = this.parts.get(blockId);
    if (state) state.failed = true;
    return blockId;
  }

  /** Повторная отправка блока: начать сборку заново. */
  forget(blockId: string): void {
    this.parts.delete(blockId);
  }
}
