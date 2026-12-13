/**
 * Блоки страницы в порядке документа (ROADMAP шаг 3): по ним для пачки находятся абзацы,
 * которые стоят перед ней, — контекст для модели. Блоки добавляются и при первом проходе,
 * и позже, когда MutationObserver находит новые (лента, SPA), поэтому вставка — двоичным поиском.
 */
export class BlockOrder {
  private readonly ids: string[] = [];
  private readonly elements = new Map<string, Element>();

  get size(): number {
    return this.ids.length;
  }

  add(id: string, el: Element): void {
    if (this.elements.has(id)) return;
    this.elements.set(id, el);
    // Обычно блоки идут по порядку — сначала проверяем конец.
    const last = this.ids.at(-1);
    if (last === undefined || isAfter(el, this.elements.get(last)!)) {
      this.ids.push(id);
      return;
    }
    let lo = 0;
    let hi = this.ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (isAfter(el, this.elements.get(this.ids[mid]!)!)) lo = mid + 1;
      else hi = mid;
    }
    this.ids.splice(lo, 0, id);
  }

  remove(id: string): void {
    if (!this.elements.delete(id)) return;
    const index = this.ids.indexOf(id);
    if (index >= 0) this.ids.splice(index, 1);
  }

  clear(): void {
    this.ids.length = 0;
    this.elements.clear();
  }

  /** До count блоков перед id, ближайший — последний. Неизвестный id — пустой список. */
  before(id: string, count: number): string[] {
    const index = this.ids.indexOf(id);
    return index <= 0 ? [] : this.ids.slice(Math.max(0, index - count), index);
  }

  /** Все блоки по порядку. */
  all(): readonly string[] {
    return this.ids;
  }
}

/** el стоит в документе после other. */
function isAfter(el: Element, other: Element): boolean {
  return (other.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}
