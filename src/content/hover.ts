/**
 * Перевод при наведении (ROADMAP шаг 4): курсор над абзацем при зажатой клавише (Alt, Ctrl или Shift) —
 * после короткой задержки переводится блок под курсором. Новое нажатие клавиши над переведённым так
 * абзацем убирает перевод. При обычном движении мыши — только проверка клавиши, без обхода DOM.
 */
import type { HoverKey } from '../shared/settings';

/** Задержка: курсор должен остановиться над абзацем, а не пролетать над ним. */
export const HOVER_DELAY_MS = 150;

export interface HoverHandlers {
  /** Перевести блок, в котором лежит узел. */
  translate(target: Node): void;
  /** Клавишу нажали над узлом: убрать перевод, если это абзац, переведённый наведением. true — убран. */
  toggleOff(target: Node): boolean;
}

function held(e: MouseEvent | KeyboardEvent, key: HoverKey): boolean {
  if (key === 'Alt') return e.altKey;
  if (key === 'Control') return e.ctrlKey;
  return e.shiftKey;
}

/** Узел под курсором, включая открытые shadowRoot. */
function eventTarget(e: Event): Node | null {
  const first = e.composedPath()[0];
  return first instanceof Node ? first : null;
}

export class HoverTranslator {
  private key: HoverKey | null = null;
  private lastTarget: Node | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerTarget: Node | null = null;
  /** Клавишу использовали для перевода — её отпускание не должно делать ничего ещё (меню Chrome по Alt). */
  private used = false;

  private readonly handlers: HoverHandlers;
  private readonly delayMs: number;
  private readonly win: Window;

  constructor(handlers: HoverHandlers, delayMs = HOVER_DELAY_MS, win: Window = window) {
    this.handlers = handlers;
    this.delayMs = delayMs;
    this.win = win;
  }

  /** Включить с клавишей; null — выключить. */
  setKey(key: HoverKey | null): void {
    if (key === this.key) return;
    if (this.key === null && key !== null) this.listen(true);
    if (this.key !== null && key === null) this.listen(false);
    this.key = key;
    this.cancel();
  }

  get enabled(): boolean {
    return this.key !== null;
  }

  private listen(on: boolean): void {
    if (on) {
      this.win.addEventListener('mousemove', this.onMove, true);
      this.win.addEventListener('keydown', this.onKeyDown, true);
      this.win.addEventListener('keyup', this.onKeyUp, true);
      this.win.addEventListener('blur', this.onBlur);
    } else {
      this.win.removeEventListener('mousemove', this.onMove, true);
      this.win.removeEventListener('keydown', this.onKeyDown, true);
      this.win.removeEventListener('keyup', this.onKeyUp, true);
      this.win.removeEventListener('blur', this.onBlur);
    }
  }

  private readonly onMove = (e: MouseEvent): void => {
    this.lastTarget = eventTarget(e);
    if (!this.key || !held(e, this.key) || !this.lastTarget) {
      this.cancel();
      return;
    }
    this.schedule(this.lastTarget);
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.key || e.key !== this.key || e.repeat || !this.lastTarget) return;
    this.used = false;
    if (this.handlers.toggleOff(this.lastTarget)) {
      this.used = true;
      return;
    }
    this.schedule(this.lastTarget);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (!this.key || e.key !== this.key) return;
    this.cancel();
    if (this.used) e.preventDefault();
    this.used = false;
  };

  private readonly onBlur = (): void => this.cancel();

  private schedule(target: Node): void {
    if (this.timer !== null && this.timerTarget === target) return;
    this.cancel();
    this.timerTarget = target;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerTarget = null;
      this.used = true;
      this.handlers.translate(target);
    }, this.delayMs);
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.timerTarget = null;
  }
}
