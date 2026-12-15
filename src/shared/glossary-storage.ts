/**
 * Хранение глоссариев в chrome.storage.local (логика глоссария — в @lm-translate/core):
 * общий (ключ `glossary`) и глоссарии сайтов (`glossary:site:<домен>`, ROADMAP шаг 3).
 * Черновик найденных имён до правки пользователем — в chrome.storage.session.
 */
import { cleanGlossary, withPreset, type GlossaryEntry } from '@lm-translate/core';

export const GLOSSARY_KEY = 'glossary';
export const SITE_GLOSSARY_PREFIX = 'glossary:site:';
export const GLOSSARY_DRAFT_PREFIX = 'glossary-draft:';

function parseEntries(stored: unknown): GlossaryEntry[] {
  if (!Array.isArray(stored)) return [];
  return cleanGlossary(
    stored.filter(
      (e): e is GlossaryEntry =>
        typeof (e as GlossaryEntry | null)?.source === 'string' && typeof (e as GlossaryEntry).target === 'string',
    ),
  );
}

export async function getGlossary(): Promise<GlossaryEntry[]> {
  return parseEntries((await chrome.storage.local.get(GLOSSARY_KEY))[GLOSSARY_KEY]);
}

export async function saveGlossary(entries: readonly GlossaryEntry[]): Promise<void> {
  await chrome.storage.local.set({ [GLOSSARY_KEY]: cleanGlossary(entries) });
}

export async function getSiteGlossary(site: string): Promise<GlossaryEntry[]> {
  const key = SITE_GLOSSARY_PREFIX + site;
  return parseEntries((await chrome.storage.local.get(key))[key]);
}

/** Пустой глоссарий сайта удаляется. */
export async function saveSiteGlossary(site: string, entries: readonly GlossaryEntry[]): Promise<void> {
  const clean = cleanGlossary(entries);
  const key = SITE_GLOSSARY_PREFIX + site;
  if (clean.length === 0) await chrome.storage.local.remove(key);
  else await chrome.storage.local.set({ [key]: clean });
}

/** Сайты, у которых есть глоссарий, по алфавиту. */
export async function glossarySites(): Promise<string[]> {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((key) => key.startsWith(SITE_GLOSSARY_PREFIX))
    .map((key) => key.slice(SITE_GLOSSARY_PREFIX.length))
    .sort();
}

/** Общий глоссарий и глоссарий сайта вместе; при совпадении термина побеждает сайт. */
export function mergeGlossaries(common: readonly GlossaryEntry[], site: readonly GlossaryEntry[]): GlossaryEntry[] {
  return cleanGlossary([...common, ...site]);
}

/**
 * Глоссарий для перевода страницы сайта: встроенный «ИИ и разработка» (если presetLang — язык перевода,
 * а не null) + общий + сайта. При совпадении термина побеждает сайт, затем общий.
 */
export async function glossaryForSite(site: string | null, presetLang: string | null = null): Promise<GlossaryEntry[]> {
  const [common, own] = await Promise.all([getGlossary(), site ? getSiteGlossary(site) : Promise.resolve([])]);
  return withPreset(mergeGlossaries(common, own), presetLang);
}

// ---------- Черновик найденных имён ----------

export async function getGlossaryDraft(site: string): Promise<GlossaryEntry[]> {
  const key = GLOSSARY_DRAFT_PREFIX + site;
  return parseEntries((await chrome.storage.session.get(key))[key]);
}

export async function saveGlossaryDraft(site: string, entries: readonly GlossaryEntry[]): Promise<void> {
  await chrome.storage.session.set({ [GLOSSARY_DRAFT_PREFIX + site]: cleanGlossary(entries) });
}

export async function clearGlossaryDraft(site: string): Promise<void> {
  await chrome.storage.session.remove(GLOSSARY_DRAFT_PREFIX + site);
}
