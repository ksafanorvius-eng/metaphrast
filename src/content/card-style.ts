/**
 * Стили карточек на странице (ROADMAP шаг 10): общие токены Metaphrast (src/shared/ui-tokens.ts) и свои
 * правила карточки. Через adoptedStyleSheets: на них не действует CSP страницы, в отличие от <style>.
 * Внутри Shadow DOM токены задаются на :host, поэтому одноимённые переменные сайта до карточки не доходят.
 */
import { TOKENS_CSS } from '../shared/ui-tokens';
import { logoMark } from '../shared/icons';

/** Общие правила карточек: шрифт, знак, кнопка закрытия. Размеры — с учётом масштаба --lmt-scale. */
export const CARD_BASE_CSS = `
:host { all: initial; }
.card {
  box-sizing: border-box; overflow: auto; padding: 10px 12px 12px;
  border-radius: var(--radius-lg); border: 1px solid var(--border);
  font: calc(14px * var(--lmt-scale, 1))/1.5 var(--font); color: var(--text); background: var(--bg);
  box-shadow: 0 2px 4px rgb(16 24 40 / 0.08), 0 12px 32px rgb(16 24 40 / 0.18);
}
.head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; color: var(--muted); font-size: calc(12px * var(--lmt-scale, 1)); }
.head .logo {
  width: 18px; height: 18px; border-radius: 5px; flex: none; background: var(--logo-bg);
  display: inline-flex; align-items: center; justify-content: center;
}
.head .logo svg { width: 78%; height: 78%; }
.title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.close {
  all: unset; cursor: pointer; width: 24px; height: 24px; line-height: 24px; text-align: center;
  border-radius: var(--radius-sm); font-size: 18px; color: var(--muted);
}
.close:hover { background: var(--surface-2); color: var(--text); }
.close:focus-visible { outline: 2px solid var(--accent); }
`;

const sheets = new Map<string, CSSStyleSheet>();

function sheetFor(css: string): CSSStyleSheet {
  let sheet = sheets.get(css);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    sheets.set(css, sheet);
  }
  return sheet;
}

/** Токены и стили карточки в её shadow root. */
export function adoptCardStyles(root: ShadowRoot, css: string): void {
  try {
    root.adoptedStyleSheets = [sheetFor(TOKENS_CSS), sheetFor(css)];
  } catch {
    const style = document.createElement('style');
    style.textContent = `${TOKENS_CSS}\n${css}`;
    root.append(style);
  }
}

/** Значок Metaphrast для шапки карточки. */
export function cardLogo(): HTMLElement {
  const box = document.createElement('span');
  box.className = 'logo';
  box.append(logoMark());
  return box;
}
