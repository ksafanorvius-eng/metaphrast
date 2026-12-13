/**
 * Плашка у элемента: «Перевожу на английский…», подсказки и ошибки перевода поля ввода и наведения
 * (ROADMAP шаг 4). Как карточка выделенного: shadow DOM, текст только через textContent,
 * хост висит на <html>, вне <body>, чтобы наблюдатель изменений страницы его не видел.
 */

const TOAST_CSS = `
:host { all: initial; }
.toast {
  box-sizing: border-box; max-width: min(360px, calc(100vw - 16px)); padding: 4px 10px; border-radius: 6px;
  font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #fff; background: #1f2328;
  box-shadow: 0 4px 12px rgba(31, 35, 40, 0.25); overflow-wrap: anywhere;
}
.toast.error { background: #cf222e; }
`;

let sheet: CSSStyleSheet | null = null;

function applyStyles(root: ShadowRoot): void {
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(TOAST_CSS);
    }
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = TOAST_CSS;
    root.append(style);
  }
}

export class Toast {
  private host: HTMLElement | null = null;
  private box: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Текст плашки — для тестов; пустая строка, если плашки нет. */
  get text(): string {
    return this.box?.textContent ?? '';
  }

  /**
   * Показывает плашку над элементом (или под ним, если сверху нет места).
   * hideAfterMs — убрать сама; без него висит до hide() или следующего show().
   */
  show(anchor: Element | null, text: string, options: { error?: boolean; hideAfterMs?: number } = {}): void {
    if (!this.host) this.create();
    this.box!.textContent = text;
    this.box!.className = options.error ? 'toast error' : 'toast';
    this.place(anchor);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = options.hideAfterMs ? setTimeout(() => this.hide(), options.hideAfterMs) : null;
  }

  hide(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.host?.remove();
    this.host = null;
    this.box = null;
  }

  private create(): void {
    const host = document.createElement('lmt-toast');
    host.setAttribute('translate', 'no');
    host.className = 'notranslate';
    const root = host.attachShadow({ mode: 'open' });
    applyStyles(root);
    const box = document.createElement('div');
    box.className = 'toast';
    box.setAttribute('role', 'status');
    root.append(box);
    Object.assign(host.style, { position: 'absolute', zIndex: '2147483647', left: '0px', top: '0px', pointerEvents: 'none' });
    document.documentElement.append(host);
    this.host = host;
    this.box = box;
  }

  private place(anchor: Element | null): void {
    const host = this.host!;
    const margin = 6;
    const rect = anchor?.getBoundingClientRect();
    const height = host.offsetHeight || 24;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const width = host.offsetWidth || 200;
    let left = margin;
    let top = margin;
    if (rect && (rect.width > 0 || rect.height > 0)) {
      left = Math.min(Math.max(rect.left, margin), Math.max(margin, vw - width - margin));
      top = rect.top - height - margin >= 0 ? rect.top - height - margin : rect.bottom + margin;
    }
    host.style.left = `${left + window.scrollX}px`;
    host.style.top = `${top + window.scrollY}px`;
  }
}
