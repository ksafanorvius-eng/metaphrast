/** Хранение глоссария в chrome.storage.local (логика глоссария — в @lm-translate/core). */
import { cleanGlossary, type GlossaryEntry } from '@lm-translate/core';

export const GLOSSARY_KEY = 'glossary';

export async function getGlossary(): Promise<GlossaryEntry[]> {
  const stored = (await chrome.storage.local.get(GLOSSARY_KEY))[GLOSSARY_KEY] as unknown;
  if (!Array.isArray(stored)) return [];
  return cleanGlossary(
    stored.filter(
      (e): e is GlossaryEntry =>
        typeof (e as GlossaryEntry | null)?.source === 'string' && typeof (e as GlossaryEntry).target === 'string',
    ),
  );
}

export async function saveGlossary(entries: readonly GlossaryEntry[]): Promise<void> {
  await chrome.storage.local.set({ [GLOSSARY_KEY]: cleanGlossary(entries) });
}
