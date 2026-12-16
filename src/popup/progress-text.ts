import { t } from '../shared/i18n';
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
  return t('p_blocks', n);
}

/** Строка прогресса в popup. */
export function progressText(p: TranslationProgress): string {
  const failed = p.failed > 0 ? t('p_failed_suffix', p.failed) : '';
  const counts = t('p_counts', p.done, p.total, failed);
  if (p.showingOriginal) return t('p_showing_original', p.done, p.total);
  if (p.elapsedMs === null) return t('p_translated', p.done, p.total, failed);
  const time = formatElapsed(p.elapsedMs);
  if (p.pending > 0) return t('p_translating', p.done, p.total, failed, time);
  if (p.stopped) return t('p_stopped', time, counts);
  if (p.done === p.total) return t('p_done_all', time, p.total, blocksWord(p.total));
  return t('p_done_part', time, counts);
}

/**
 * Главное действие попапа (ROADMAP шаг 10) — одна большая кнопка:
 * идёт перевод — «Стоп»; показан оригинал — «Показать перевод»; что-то переведено — «Показать оригинал»;
 * иначе — «Перевести страницу».
 */
export type MainAction = 'translate' | 'stop' | 'show-translation' | 'show-original';

export function mainAction(p: TranslationProgress | null | undefined): MainAction {
  if (!p) return 'translate';
  if (p.pending > 0) return 'stop';
  if (p.showingOriginal) return 'show-translation';
  if (p.done > 0) return 'show-original';
  return 'translate';
}

/** Доля переведённого для полосы хода, 0…1. */
export function progressFraction(p: TranslationProgress): number {
  return p.total > 0 ? Math.min(1, p.done / p.total) : 0;
}
