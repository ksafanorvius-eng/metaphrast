// Токены единого стиля (ROADMAP шаг 10): контраст пар «текст / фон» по WCAG AA в обеих темах.
// Читает файл через Node, поэтому проверяется типами Node (tsconfig.node.json), а не tsconfig.json.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../src/shared/ui.css', import.meta.url), 'utf8');

/** Цвета вида #rrggbb из блока CSS. */
function colors(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const light = colors(css.slice(0, darkStart));
const dark = { ...light, ...colors(css.slice(darkStart)) };

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const hi = Math.max(luminance(a), luminance(b));
  const lo = Math.min(luminance(a), luminance(b));
  return (hi + 0.05) / (lo + 0.05);
}

/** Текст / фон, которые встречаются в интерфейсе. */
const PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-2'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['muted', 'surface-2'],
  ['accent', 'bg'],
  ['accent', 'surface'],
  ['accent', 'accent-soft'],
  ['accent-text', 'accent'],
  ['success', 'bg'],
  ['success', 'surface'],
  ['danger', 'bg'],
  ['danger', 'surface'],
];

describe('токены ui.css', () => {
  it('контраст считается по WCAG: чёрный на белом — 21, одинаковые — 1', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#2a64d8', '#2a64d8')).toBe(1);
  });

  it('в обеих темах заданы одни и те же цвета', () => {
    const darkOwn = colors(css.slice(darkStart));
    expect(Object.keys(darkOwn).sort()).toEqual(Object.keys(light).sort());
  });

  for (const [theme, tokens] of [['светлая', light], ['тёмная', dark]] as const) {
    it.each(PAIRS)(`${theme}: %s на %s — не ниже 4,5 : 1`, (fg, bg) => {
      const [a, b] = [tokens[fg], tokens[bg]];
      expect(a, fg).toBeDefined();
      expect(b, bg).toBeDefined();
      expect(contrast(a ?? '', b ?? '')).toBeGreaterThanOrEqual(4.5);
    });
  }
});
