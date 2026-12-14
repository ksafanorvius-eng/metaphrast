/**
 * «Мои слова» (ROADMAP шаг 7) в chrome.storage.local: сохраняет карточка слова на странице,
 * показывает и экспортирует боковая панель. Как слово добавляется — addToVocab из ядра.
 */
import { addToVocab, type VocabEntry } from '@lm-translate/core';

export const VOCAB_KEY = 'vocab';
/** Когда был последний экспорт в Anki (мс): «только новые» — слова, изменённые после него. */
export const VOCAB_EXPORTED_KEY = 'vocabExportedAt';

export async function loadVocab(): Promise<Record<string, VocabEntry>> {
  const stored = await chrome.storage.local.get(VOCAB_KEY);
  const value = stored[VOCAB_KEY] as unknown;
  return value && typeof value === 'object' ? (value as Record<string, VocabEntry>) : {};
}

/** Сохраняет слово (или новый пример к сохранённому). true — слово новое. */
export async function saveWord(entry: VocabEntry): Promise<boolean> {
  const list = await loadVocab();
  const isNew = !(entry.id in list);
  await chrome.storage.local.set({ [VOCAB_KEY]: addToVocab(list, entry) });
  return isNew;
}

export async function removeWord(id: string): Promise<void> {
  const list = await loadVocab();
  if (!(id in list)) return;
  delete list[id];
  await chrome.storage.local.set({ [VOCAB_KEY]: list });
}

export async function lastExport(): Promise<number | null> {
  const stored = await chrome.storage.local.get(VOCAB_EXPORTED_KEY);
  const value = stored[VOCAB_EXPORTED_KEY];
  return typeof value === 'number' ? value : null;
}

export async function markExported(at: number): Promise<void> {
  await chrome.storage.local.set({ [VOCAB_EXPORTED_KEY]: at });
}
