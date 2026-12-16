/**
 * Логика страницы настроек без DOM (ROADMAP шаг 10, часть В): разделы, разбор доменов, поиск языка.
 */
import { LANGUAGES, type Language } from '@lm-translate/core';
import { normalizeHost } from '../shared/settings';

/** Разделы настроек в порядке навигации. */
export const SECTIONS = [
  'general',
  'translation',
  'sites',
  'glossary',
  'youtube',
  'assistant',
  'learn',
  'keys',
  'advanced',
] as const;

export type SectionId = (typeof SECTIONS)[number];

export function isSectionId(value: unknown): value is SectionId {
  return typeof value === 'string' && (SECTIONS as readonly string[]).includes(value);
}

/** Раздел по адресу: «#sites» → sites, «#glossary=example.com» → glossary, иначе — «Основное». */
export function sectionFromHash(hash: string): SectionId {
  const name = hash.replace(/^#/, '').split('=')[0] ?? '';
  return isSectionId(name) ? name : 'general';
}

/** Домены из текстового поля; нераспознанные строки — отдельно, чтобы показать их пользователю. */
export function parseSites(text: string): { sites: string[]; invalid: string[] } {
  const sites: string[] = [];
  const invalid: string[] = [];
  for (const line of text.split(/[\n,]+/)) {
    if (!line.trim()) continue;
    const host = normalizeHost(line);
    if (host === null) invalid.push(line.trim());
    else if (!sites.includes(host)) sites.push(host);
  }
  return { sites, invalid };
}

/**
 * Языки для поля поиска: по русскому или английскому названию и по коду, без уже выбранных.
 * Сначала — те, чьё название начинается с запроса. Пустой запрос — пустой список.
 */
export function matchLanguages(query: string, exclude: readonly string[] = [], limit = 8): Language[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: { lang: Language; score: number }[] = [];
  for (const lang of LANGUAGES) {
    if (exclude.includes(lang.code)) continue;
    const names = [lang.ruName, lang.name, lang.hyName].map((n) => n.toLowerCase());
    if (lang.code.toLowerCase() === q) scored.push({ lang, score: 0 });
    else if (names.some((n) => n.startsWith(q))) scored.push({ lang, score: 1 });
    else if (names.some((n) => n.includes(q))) scored.push({ lang, score: 2 });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((s) => s.lang);
}
