/**
 * Ссылки и картинки в документации (ROADMAP шаг 11, часть Е): каждый относительный путь из Markdown-ссылок
 * и атрибутов src/href ведёт к файлу или папке в репозитории. Внешние адреса и якоря не проверяются.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DOCS = ['README.md', 'README.ru.md', 'CONTRIBUTING.md', 'PRIVACY.md', 'THIRD_PARTY.md', 'packages/core/README.md'];

/** Относительные ссылки: [текст](путь), src="путь", href="путь". Код в `обратных кавычках` и блоках не смотрим. */
function relativeLinks(markdown: string): string[] {
  const text = markdown.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const found = [
    ...[...text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]!),
    ...[...text.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!),
  ];
  return found
    .filter((link) => !/^[a-z][a-z0-9+.-]*:/i.test(link) && !link.startsWith('#'))
    .map((link) => decodeURIComponent(link.split('#')[0]!));
}

describe('relativeLinks', () => {
  it('берёт пути из ссылок и атрибутов, пропускает внешние адреса, якоря и код', () => {
    const md = [
      '[a](docs/a.md) [b](https://x.org) [c](#top) [d](LICENSE#l1)',
      '<img src="docs/images/x.png"> <a href="mailto:a@b.c">',
      '`[e](not/a/link.md)`',
      '```\n[f](also/not.md)\n```',
    ].join('\n');
    expect(relativeLinks(md)).toEqual(['docs/a.md', 'LICENSE', 'docs/images/x.png']);
  });
});

describe.each(DOCS)('%s', (doc) => {
  it('все относительные ссылки и картинки ведут к существующим файлам', () => {
    const missing = relativeLinks(readFileSync(doc, 'utf8')).filter((link) => !existsSync(resolve(dirname(doc), link)));
    expect(missing).toEqual([]);
  });
});
