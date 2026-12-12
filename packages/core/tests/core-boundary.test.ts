import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Граница ядра: оно не знает про Chrome, страницу и код расширения (ROADMAP шаг 1). */
const SRC = join(import.meta.dirname, '..', 'src');
const files = readdirSync(SRC).filter((f) => f.endsWith('.ts'));

/** Код без комментариев: в них упоминать chrome.* можно. */
function code(file: string): string {
  return readFileSync(join(SRC, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('граница @lm-translate/core', () => {
  it('файлы на месте', () => {
    expect(files).toContain('index.ts');
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files)('%s импортирует только модули ядра', (file) => {
    const imports = [...code(file).matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    expect(imports.filter((path) => !path!.startsWith('./'))).toEqual([]);
  });

  it.each(files)('%s не обращается к Chrome и DOM', (file) => {
    const text = code(file);
    expect(text).not.toMatch(/\bchrome\./);
    expect(text).not.toMatch(/\b(document|window|navigator)\./);
    expect(text).not.toMatch(/\b(HTMLElement|Element|Node|Range|MutationObserver|IntersectionObserver)\b/);
  });
});
