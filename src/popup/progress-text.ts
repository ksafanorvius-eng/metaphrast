import type { TranslationProgress } from '../shared/types';

/** 0:07, 1:05, 1:02:03. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = String(total % 60).padStart(2, '0');
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** 1 блок, 2 блока, 5 блоков, 21 блок, 11 блоков. */
export function blocksWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'блок';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'блока';
  return 'блоков';
}

/** Строка прогресса в popup. */
export function progressText(p: TranslationProgress): string {
  const failed = p.failed > 0 ? `, ошибок: ${p.failed}` : '';
  const counts = `переведено ${p.done} из ${p.total}${failed}`;
  if (p.showingOriginal) return `Показан оригинал. Переведено ${p.done} из ${p.total} блоков.`;
  if (p.elapsedMs === null) return `Переведено ${p.done} из ${p.total} блоков${failed}.`;
  const time = formatElapsed(p.elapsedMs);
  if (p.pending > 0) return `Переведено ${p.done} из ${p.total} блоков${failed} · ${time}`;
  if (p.stopped) return `Остановлено на ${time} · ${counts}.`;
  if (p.done === p.total) return `Готово за ${time} · ${p.total} ${blocksWord(p.total)}.`;
  return `Готово за ${time} · ${counts}.`;
}
