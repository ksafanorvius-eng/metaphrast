/**
 * Клавиши «+» и «−» на странице видео меняют размер перевода субтитров — те же клавиши, которыми
 * YouTube меняет размер своих субтитров. Работают и в полноэкранном режиме, где окна расширения нет.
 */

/** Элемент, куда вводят текст: там «+» и «−» — просто символы. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'range', 'reset', 'submit', 'image', 'color', 'file'].includes(target.type);
  }
  return target instanceof HTMLElement && (target.isContentEditable || target.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') !== null);
}

/**
 * 1 — крупнее, -1 — мельче, 0 — не наша клавиша. Ctrl/Alt/Meta не трогаем: Ctrl + «+» — масштаб страницы.
 * По коду клавиши, чтобы работало и в русской раскладке; e.key — для клавиатур без кодов.
 */
export function scaleKeyDirection(event: KeyboardEvent): 1 | -1 | 0 {
  if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return 0;
  const target = event.composedPath?.()[0] ?? event.target;
  if (isEditable(target)) return 0;
  if (event.code === 'NumpadAdd' || event.code === 'Equal' || (!event.code && (event.key === '+' || event.key === '='))) return 1;
  if (event.code === 'NumpadSubtract' || event.code === 'Minus' || (!event.code && event.key === '-')) return -1;
  return 0;
}
