/**
 * Перевод длиннее оригинала и не помещается в блок фиксированной высоты (news.cn: пункт списка ровно
 * на две строки, `overflow: visible`) — лишние строки рисуются поверх соседнего пункта.
 *
 * После вставки перевода проверяется, вылез ли текст за высоту блока; если да — у блока (и у предков,
 * если вылезают и они, не выше MAX_LEVELS) снимается фиксированная высота стилем самого элемента:
 * `height: auto; max-height: none; min-height: <прежняя высота>`. Блоки, которые сайт обрезает сам
 * (`overflow: hidden`, `line-clamp`), не трогаются: там обрезка задумана.
 * «Показать оригинал» возвращает стиль в точности (вплоть до отсутствия атрибута style).
 */

/** На сколько уровней вверх от блока проверять переполнение. */
const MAX_LEVELS = 3;
/** Переполнение меньше этого (px) — округления, не переполнение. */
const TOLERANCE = 2;
const PROPS = ['height', 'max-height', 'min-height'] as const;

interface Saved {
  /** Был ли атрибут style до правки. */
  hadStyle: boolean;
  values: Record<(typeof PROPS)[number], [value: string, priority: string]>;
  /** Блоки, ради которых правка сделана: элемент общий для многих пунктов списка. */
  owners: Set<HTMLElement>;
}

function overflows(el: HTMLElement): boolean {
  return el.scrollHeight > el.clientHeight + TOLERANCE;
}

/** Сайт сам обрезает содержимое или это не блок с высотой — не трогаем. */
function clipsOrInline(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (style.display === 'inline' || style.display === 'contents' || style.display === 'none') return true;
  if (style.overflowY !== 'visible') return true;
  const clamp = style.getPropertyValue('-webkit-line-clamp');
  return clamp !== '' && clamp !== 'none';
}

export class HeightFixer {
  private readonly saved = new Map<HTMLElement, Saved>();
  /** Что проверить → ради какого блока (в «оригинал + перевод» проверяется вставленный перевод). */
  private readonly queue = new Map<HTMLElement, HTMLElement>();
  /** Запланированная проверка и как её отменить. */
  private frame: { cancel(): void } | null = null;

  /** Проверить блок после вставки перевода (в следующем кадре: страница успеет пересчитать раскладку). */
  fit(target: HTMLElement, owner: HTMLElement = target): void {
    this.queue.set(target, owner);
    if (this.frame) return;
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(() => this.flush());
      this.frame = { cancel: () => cancelAnimationFrame(id) };
    } else {
      // В jsdom (юнит-тесты) кадров нет — следующий тик.
      const id = setTimeout(() => this.flush(), 0);
      this.frame = { cancel: () => clearTimeout(id) };
    }
  }

  /** Вернуть стиль элементам, исправленным ради этого блока (показан оригинал). */
  restore(block: HTMLElement): void {
    for (const [target, owner] of this.queue) if (owner === block) this.queue.delete(target);
    for (const [el, saved] of this.saved) {
      if (!saved.owners.delete(block) || saved.owners.size > 0) continue;
      this.saved.delete(el);
      for (const prop of PROPS) {
        const [value, priority] = saved.values[prop];
        if (value) el.style.setProperty(prop, value, priority);
        else el.style.removeProperty(prop);
      }
      if (!saved.hadStyle && el.getAttribute('style') === '') el.removeAttribute('style');
    }
  }

  /** Сколько элементов сейчас исправлено — для тестов. */
  get size(): number {
    return this.saved.size;
  }

  /** Проверяет накопленные блоки сразу (без ожидания кадра) — для тестов. */
  flush(): void {
    this.frame?.cancel();
    this.frame = null;
    const targets = [...this.queue];
    this.queue.clear();
    for (const [target, block] of targets) {
      if (!target.isConnected) continue;
      let el: HTMLElement | null = target;
      for (let level = 0; el && level < MAX_LEVELS && el !== document.body; level++, el = el.parentElement) {
        if (clipsOrInline(el)) {
          // Строчный блок (span-обёртка) — смотрим его родителя; обрезающий — дальше не идём.
          if (getComputedStyle(el).overflowY !== 'visible') break;
          continue;
        }
        if (!overflows(el)) continue;
        this.loosen(el, block);
      }
    }
  }

  private loosen(el: HTMLElement, owner: HTMLElement): void {
    const known = this.saved.get(el);
    if (known) {
      known.owners.add(owner);
      return;
    }
    const height = el.clientHeight;
    const values = Object.fromEntries(PROPS.map((p) => [p, [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]])) as Saved['values'];
    this.saved.set(el, { hadStyle: el.hasAttribute('style'), values, owners: new Set([owner]) });
    el.style.setProperty('height', 'auto', 'important');
    el.style.setProperty('max-height', 'none', 'important');
    el.style.setProperty('min-height', `${height}px`, 'important');
  }
}
