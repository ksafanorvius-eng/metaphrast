/**
 * Наблюдатели (SPEC.md, «Алгоритм», шаги 3 и 7).
 * - IntersectionObserver: зона приоритета — видимая часть плюс один экран вниз (`rootMargin: 0px 0px 100% 0px`).
 * - MutationObserver: новые и изменённые сайтом блоки (ленты, SPA), с задержкой 300 мс.
 */

export const NEAR_ROOT_MARGIN = '0px 0px 100% 0px';

/** Блок в зоне приоритета прямо сейчас (для первичной раскладки, до первых событий IntersectionObserver). */
export function isNearViewport(target: { getBoundingClientRect(): DOMRect }): boolean {
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const height = window.innerHeight;
  return rect.bottom > 0 && rect.top < height * 2 && rect.right > 0 && rect.left < window.innerWidth;
}

export type VisibilityChange = { el: Element; near: boolean };

/** Сообщает, какие блоки вошли в зону приоритета или вышли из неё; изменения приходят пачкой раз в кадр. */
export class ViewportWatcher {
  private readonly observer: IntersectionObserver;

  constructor(onChange: (changes: VisibilityChange[]) => void) {
    this.observer = new IntersectionObserver(
      (entries) => onChange(entries.map((e) => ({ el: e.target, near: e.isIntersecting }))),
      { rootMargin: NEAR_ROOT_MARGIN },
    );
  }

  observe(el: Element): void {
    this.observer.observe(el);
  }

  unobserve(el: Element): void {
    this.observer.unobserve(el);
  }

  disconnect(): void {
    this.observer.disconnect();
  }
}

// ---------- Изменения страницы ----------

export const MUTATION_DELAY_MS = 300;

/**
 * Следит за изменениями DOM и отдаёт их пачкой не чаще раза в delayMs.
 * Свои изменения расширение делает внутри quiet(): записи о них отбрасываются, а записи сайта,
 * накопленные до этого, сохраняются.
 */
export class DomWatcher {
  private readonly observer: MutationObserver;
  private buffer: MutationRecord[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(
    private readonly root: Node,
    private readonly onChange: (records: MutationRecord[]) => void,
    private readonly delayMs = MUTATION_DELAY_MS,
  ) {
    this.observer = new MutationObserver((records) => this.add(records));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
  }

  stop(): void {
    this.running = false;
    this.observer.disconnect();
    this.buffer = [];
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Выполняет изменения DOM, которые делает само расширение, — наблюдатель их не увидит. */
  quiet<T>(fn: () => T): T {
    this.add(this.observer.takeRecords());
    try {
      return fn();
    } finally {
      this.observer.takeRecords();
    }
  }

  private add(records: MutationRecord[]): void {
    if (records.length === 0 || !this.running) return;
    this.buffer.push(...records);
    this.timer ??= setTimeout(() => this.flush(), this.delayMs);
  }

  private flush(): void {
    this.timer = null;
    const records = this.buffer;
    this.buffer = [];
    if (records.length > 0) this.onChange(records);
  }
}

export interface DomChanges {
  /** Уже взятые блоки, содержимое которых изменил сайт. */
  changed: Set<Element>;
  /** Новые элементы, в которых нужно искать блоки (без вложенных друг в друга). */
  roots: Element[];
}

function elementOf(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/**
 * Разбирает записи MutationObserver.
 * @param blockOf — взятый блок, внутри которого лежит элемент (или он сам), либо null.
 * @param isExcluded — элемент внутри того, что не переводится (код, поле ввода, перевод расширения).
 */
export function analyzeMutations(
  records: readonly MutationRecord[],
  blockOf: (el: Element) => Element | null,
  isExcluded: (el: Element) => boolean,
): DomChanges {
  const changed = new Set<Element>();
  const candidates = new Set<Element>();

  for (const record of records) {
    const target = elementOf(record.target);
    if (!target) continue;
    const block = blockOf(target);
    if (block) {
      changed.add(block);
      continue;
    }
    if (record.type === 'characterData') {
      candidates.add(target);
      continue;
    }
    for (const node of record.addedNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) candidates.add(node as Element);
      else if (node.nodeType === Node.TEXT_NODE && /\S/.test(node.nodeValue ?? '')) candidates.add(target);
    }
  }

  const live = [...candidates].filter((el) => el.isConnected && !blockOf(el) && !isExcluded(el));
  const roots = live.filter((el) => !live.some((other) => other !== el && other.contains(el)));
  return { changed, roots };
}
