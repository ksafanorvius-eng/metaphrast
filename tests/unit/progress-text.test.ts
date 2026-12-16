import { describe, expect, it } from 'vitest';
import { WorkTimer } from '../../src/content/work-timer';
import { blocksWord, formatElapsed, mainAction, progressFraction, progressText } from '../../src/popup/progress-text';
import type { TranslationProgress } from '../../src/shared/types';

const base: TranslationProgress = {
  total: 10,
  done: 10,
  pending: 0,
  failed: 0,
  showingOriginal: false,
  lastError: null,
  elapsedMs: 65_400,
  stopped: false,
};

describe('formatElapsed', () => {
  it('минуты и секунды, часы — если есть', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(7_900)).toBe('0:07');
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
    expect(formatElapsed(-5)).toBe('0:00');
  });
});

describe('blocksWord', () => {
  it('склоняет', () => {
    expect([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111].map(blocksWord)).toEqual([
      'блок', 'блока', 'блока', 'блоков', 'блоков', 'блоков', 'блоков', 'блок', 'блока', 'блоков', 'блок', 'блоков',
    ]);
  });
});

describe('progressText', () => {
  it('во время перевода — счётчик и время', () => {
    expect(progressText({ ...base, done: 4, pending: 6, elapsedMs: 42_000 })).toBe('Переведено 4 из 10 блоков · 0:42');
  });
  it('итог', () => {
    expect(progressText(base)).toBe('Готово за 1:05 · 10 блоков.');
    expect(progressText({ ...base, total: 21, done: 21 })).toBe('Готово за 1:05 · 21 блок.');
    expect(progressText({ ...base, done: 8, failed: 2 })).toBe('Готово за 1:05 · переведено 8 из 10, ошибок: 2.');
  });
  it('после «Стоп»', () => {
    expect(progressText({ ...base, done: 3, stopped: true, elapsedMs: 37_000 })).toBe('Остановлено на 0:37 · переведено 3 из 10.');
  });
  it('без таймера и при показе оригинала — как раньше', () => {
    expect(progressText({ ...base, elapsedMs: null })).toBe('Переведено 10 из 10 блоков.');
    expect(progressText({ ...base, showingOriginal: true })).toBe('Показан оригинал. Переведено 10 из 10 блоков.');
  });
});

describe('mainAction — главная кнопка попапа (ROADMAP шаг 10)', () => {
  it('до перевода и без ответа вкладки — «Перевести страницу»', () => {
    expect(mainAction(null)).toBe('translate');
    expect(mainAction(undefined)).toBe('translate');
    expect(mainAction({ ...base, total: 0, done: 0, elapsedMs: null })).toBe('translate');
  });
  it('идёт перевод — «Стоп», даже если часть уже готова', () => {
    expect(mainAction({ ...base, done: 4, pending: 6 })).toBe('stop');
    expect(mainAction({ ...base, done: 0, pending: 10 })).toBe('stop');
  });
  it('переведено — «Показать оригинал»; показан оригинал — «Показать перевод»', () => {
    expect(mainAction(base)).toBe('show-original');
    expect(mainAction({ ...base, done: 3, stopped: true })).toBe('show-original');
    expect(mainAction({ ...base, showingOriginal: true })).toBe('show-translation');
  });
  it('ничего не перевелось (ошибки) — снова «Перевести страницу»', () => {
    expect(mainAction({ ...base, done: 0, failed: 10 })).toBe('translate');
  });
});

describe('progressFraction', () => {
  it('доля переведённого для полосы хода', () => {
    expect(progressFraction({ ...base, done: 4, pending: 6 })).toBe(0.4);
    expect(progressFraction({ ...base, total: 0, done: 0 })).toBe(0);
    expect(progressFraction(base)).toBe(1);
  });
});

describe('WorkTimer', () => {
  it('до первого перевода — null', () => {
    const t = new WorkTimer();
    t.update(true, 100);
    expect(t.elapsed(500)).toBeNull();
  });
  it('считает только время работы, паузы — нет', () => {
    const t = new WorkTimer();
    t.reset(1000);
    expect(t.elapsed(1500)).toBe(500);
    t.update(false, 3000);
    expect(t.elapsed(10_000)).toBe(2000);
    t.update(true, 20_000); // ленивая страница подгрузила блоки
    t.update(true, 20_500); // повторный сигнал «занят» ничего не меняет
    t.update(false, 21_000);
    expect(t.elapsed(99_000)).toBe(3000);
  });
  it('«Стоп» замораживает, продолжение после него досчитывает', () => {
    const t = new WorkTimer();
    t.reset(0);
    t.stop(4000);
    expect(t.stopped).toBe(true);
    expect(t.elapsed(9000)).toBe(4000);
    t.update(true, 10_000);
    expect(t.stopped).toBe(false);
    t.update(false, 11_000);
    expect(t.elapsed(20_000)).toBe(5000);
  });
  it('«Стоп» после окончания не превращает итог в «Остановлено»', () => {
    const t = new WorkTimer();
    t.reset(0);
    t.update(false, 3000);
    t.stop(5000);
    expect(t.stopped).toBe(false);
    expect(t.elapsed(9000)).toBe(3000);
  });
  it('reset начинает заново', () => {
    const t = new WorkTimer();
    t.reset(0);
    t.stop(4000);
    t.reset(5000);
    expect(t.stopped).toBe(false);
    expect(t.elapsed(6000)).toBe(1000);
  });
});
