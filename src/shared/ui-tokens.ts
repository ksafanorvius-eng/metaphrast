/**
 * Токены единого стиля Metaphrast (ROADMAP шаг 10), вид «Спокойный» — единственный источник цветов.
 * Светлая и тёмная тема — по настройке системы (prefers-color-scheme).
 *
 * Куда попадают:
 * - страницы расширения (попап, боковая панель, настройки) — в dist/ui.css: build.mjs склеивает эти токены
 *   с компонентами из src/shared/ui.css;
 * - карточки на странице (Shadow DOM) — через adoptedStyleSheets (src/content/card-style.ts). Там действует
 *   :host: токены задаются заново и не наследуют одноимённые переменные сайта.
 *
 * Пары «текст / фон» проверяет tests/unit/ui-tokens.test.ts (WCAG AA, не ниже 4,5 : 1).
 * Макеты — docs/design/mockups.html.
 */
export const TOKENS_CSS = `:root,
:host {
  color-scheme: light dark;

  /* Цвета: светлая тема */
  --bg: #ffffff;
  --surface: #f5f6f8;
  --surface-2: #eceef2;
  --border: #dfe3e8;
  --text: #1b1f24;
  --muted: #5b6470;
  --accent: #2a64d8;
  --accent-soft: #e8f0fe;
  --accent-text: #ffffff;
  --success: #1d7f46;
  --danger: #c1352f;
  --shadow: 0 1px 2px rgb(16 24 40 / 0.06), 0 4px 12px rgb(16 24 40 / 0.08);

  /* Знак: меандр и подстрочная строка */
  --logo-bg: #2a64d8;
  --logo-line: #9fbcf5;

  /* Отступы по сетке 4 px */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;

  /* Скругления */
  --radius-sm: 6px;
  --radius: 8px;
  --radius-lg: 12px;

  /* Шрифт: системный, размеры 12–15 px */
  --font: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
  --font-mono: ui-monospace, "Cascadia Mono", Consolas, monospace;
  --text-xs: 12px;
  --text-sm: 13px;
  --text-md: 14px;
  --text-lg: 15px;
}

@media (prefers-color-scheme: dark) {
  :root,
  :host {
    /* Цвета: тёмная тема */
    --bg: #16181c;
    --surface: #1e2126;
    --surface-2: #272b31;
    --border: #33383f;
    --text: #e8eaed;
    --muted: #9aa3ad;
    --accent: #6a96ff;
    --accent-soft: #1f2a44;
    --accent-text: #0d1424;
    --success: #4cc283;
    --danger: #ff7b72;
    --shadow: 0 1px 2px rgb(0 0 0 / 0.4), 0 6px 16px rgb(0 0 0 / 0.35);

    --logo-bg: #3d73e6;
    --logo-line: #a9c3ff;
  }
}
`;
