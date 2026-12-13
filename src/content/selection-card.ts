/**
 * Всплывающая карточка с переводом выделенного текста (SPEC.md, «Контекстное меню»).
 * Стили изолированы в shadow DOM, текст вставляется только через textContent.
 * Хост карточки висит на <html>, вне <body>: наблюдатель изменений страницы его не видит.
 */

const CARD_CSS = `
:host { all: initial; }
.card {
  box-sizing: border-box; max-width: min(calc(440px * var(--lmt-scale, 1)), calc(100vw - 16px));
  min-width: min(calc(220px * var(--lmt-scale, 1)), calc(100vw - 16px));
  max-height: 50vh; overflow: auto; padding: 10px 12px; border-radius: 8px;
  font: calc(14px * var(--lmt-scale, 1))/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328; background: #fff;
  border: 1px solid #d0d7de; box-shadow: 0 8px 24px rgba(31, 35, 40, 0.18);
}
.head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; color: #59636e; font-size: calc(12px * var(--lmt-scale, 1)); }
.title { flex: 1; }
.close {
  all: unset; cursor: pointer; width: 20px; height: 20px; line-height: 20px; text-align: center;
  border-radius: 4px; font-size: 16px; color: #59636e;
}
.close:hover { background: #eff2f5; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.text.waiting { color: #59636e; }
.text.error { color: #cf222e; }
@media (prefers-color-scheme: dark) {
  .card { color: #e6edf3; background: #161b22; border-color: #30363d; }
  .head, .close, .text.waiting { color: #9198a1; }
  .close:hover { background: #262c36; }
  .text.error { color: #ff7b72; }
}
`;

let sheet: CSSStyleSheet | null = null;

/** Стили через adoptedStyleSheets: на них не действует CSP страницы, в отличие от <style>. */
function applyStyles(root: ShadowRoot): void {
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(CARD_CSS);
    }
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = CARD_CSS;
    root.append(style);
  }
}

export class SelectionCard {
  private host: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private scale = 1;
  private rect: DOMRect | null = null;
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.close();
  };
  private readonly onPointer = (e: Event): void => {
    if (this.host && !e.composedPath().includes(this.host)) this.close();
  };

  /** Вызывается при закрытии карточки (крестик, Esc, клик мимо). */
  onClose: (() => void) | null = null;

  get isOpen(): boolean {
    return this.host !== null;
  }

  /** Масштаб текста карточки, % (100 — 14 px). Открытая карточка меняется сразу. */
  setScale(percent: number): void {
    const scale = percent / 100;
    if (!(scale > 0) || scale === this.scale) return;
    this.scale = scale;
    if (!this.host) return;
    this.host.style.setProperty('--lmt-scale', String(scale));
    this.place(this.rect);
  }

  /** Масштаб, % — для тестов. */
  get scalePercent(): number {
    return Math.round(this.scale * 100);
  }

  /** Показывает карточку под прямоугольником выделения (координаты окна). */
  open(rect: DOMRect | null): void {
    this.close();
    const host = document.createElement('lmt-selection-card');
    host.setAttribute('translate', 'no');
    host.className = 'notranslate';
    const root = host.attachShadow({ mode: 'open' });
    applyStyles(root);

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Перевод выделенного');
    const head = document.createElement('div');
    head.className = 'head';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = 'LM Translate';
    const close = document.createElement('button');
    close.className = 'close';
    close.type = 'button';
    close.title = 'Закрыть';
    close.textContent = '×';
    close.addEventListener('click', () => this.close());
    head.append(title, close);
    const text = document.createElement('div');
    text.className = 'text';
    card.append(head, text);
    root.append(card);

    Object.assign(host.style, { position: 'absolute', zIndex: '2147483647', left: '0px', top: '0px' });
    host.style.setProperty('--lmt-scale', String(this.scale));
    document.documentElement.append(host);
    this.host = host;
    this.textEl = text;
    this.rect = rect;
    this.place(rect);

    document.addEventListener('keydown', this.onKey, true);
    // Клик, которым открыли меню, уже прошёл; закрываем по следующему нажатию мимо карточки.
    document.addEventListener('pointerdown', this.onPointer, true);
  }

  setWaiting(text: string): void {
    this.setText(text, 'waiting');
  }

  setTranslation(text: string): void {
    this.setText(text, '');
  }

  setError(text: string): void {
    this.setText(text, 'error');
  }

  /** Текст карточки — для тестов. */
  get text(): string {
    return this.textEl?.textContent ?? '';
  }

  close(): void {
    if (!this.host) return;
    this.host.remove();
    this.host = null;
    this.textEl = null;
    document.removeEventListener('keydown', this.onKey, true);
    document.removeEventListener('pointerdown', this.onPointer, true);
    this.onClose?.();
  }

  private setText(text: string, kind: '' | 'waiting' | 'error'): void {
    if (!this.textEl) return;
    this.textEl.textContent = text;
    this.textEl.className = kind ? `text ${kind}` : 'text';
  }

  /** Под выделением, а если внизу нет места — над ним; не выходит за края окна. */
  private place(rect: DOMRect | null): void {
    const host = this.host!;
    const margin = 8;
    const width = host.offsetWidth || 320;
    const height = host.offsetHeight || 80;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    let left: number;
    let top: number;
    if (rect && (rect.width > 0 || rect.height > 0)) {
      left = Math.min(Math.max(rect.left, margin), Math.max(margin, vw - width - margin));
      top = rect.bottom + margin + height <= vh || rect.top - margin - height < 0 ? rect.bottom + margin : rect.top - margin - height;
    } else {
      left = Math.max(margin, vw - width - margin * 2);
      top = margin * 2;
    }
    host.style.left = `${left + window.scrollX}px`;
    host.style.top = `${top + window.scrollY}px`;
  }
}
