// @vitest-environment jsdom
/** Размер текста субтитров YouTube и карточки перевода (доработка ROADMAP шага 5). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARD_SCALE, DEFAULT_SETTINGS, SUBTITLE_SCALE, clampScale, scaleOptions, stepScale } from '../../src/shared/settings';
import { SelectionCard } from '../../src/content/selection-card';
import { MIN_FONT_PX, SubtitleOverlay, fitFontSize, fontSizeFor } from '../../src/youtube/overlay';
import { scaleKeyDirection } from '../../src/youtube/scale-keys';

describe('масштаб в настройках', () => {
  it('по умолчанию 100 % — как было', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ subtitleScale: 100, cardScale: 100 });
  });

  it('в пределах диапазона и кратно шагу; мусор — 100 %', () => {
    expect(clampScale(30, SUBTITLE_SCALE)).toBe(50);
    expect(clampScale(500, SUBTITLE_SCALE)).toBe(200);
    expect(clampScale(123, SUBTITLE_SCALE)).toBe(120);
    expect(clampScale('x', SUBTITLE_SCALE)).toBe(100);
    expect(clampScale(undefined, CARD_SCALE)).toBe(100);
    expect(clampScale(50, CARD_SCALE)).toBe(80);
  });

  it('шаг вверх и вниз упирается в края', () => {
    expect(stepScale(100, 1, SUBTITLE_SCALE)).toBe(110);
    expect(stepScale(100, -1, SUBTITLE_SCALE)).toBe(90);
    expect(stepScale(200, 1, SUBTITLE_SCALE)).toBe(200);
    expect(stepScale(50, -1, SUBTITLE_SCALE)).toBe(50);
  });

  it('варианты для списка', () => {
    expect(scaleOptions(SUBTITLE_SCALE)).toHaveLength(16);
    expect(scaleOptions(CARD_SCALE)[0]).toBe(80);
    expect(scaleOptions(CARD_SCALE).at(-1)).toBe(200);
  });
});

describe('шрифт субтитров', () => {
  it('без масштаба — как раньше; с масштабом — пропорционально, не мельче 12 px', () => {
    expect(fontSizeFor(1080, 1)).toBe(fontSizeFor(1080));
    expect(fontSizeFor(1080, 0.5)).toBe(23);
    expect(fontSizeFor(1080, 1.5)).toBe(68);
    expect(fontSizeFor(200, 0.5)).toBe(MIN_FONT_PX);
    expect(fontSizeFor(200, 2)).toBe(28);
  });

  it('вписывание: блок помещается — шрифт тот же', () => {
    expect(fitFontSize(40, 300, () => 120)).toBe(40);
  });

  it('вписывание: высокий блок уменьшается, пока не поместится', () => {
    // Высота как квадрат шрифта: при 40 px — 640, предел 300.
    const measure = vi.fn((px: number) => (px * px) / 2.5);
    const size = fitFontSize(40, 300, measure);
    expect(measure(size)).toBeLessThanOrEqual(300);
    expect(size).toBeGreaterThan(20);
    expect(size).toBeLessThan(40);
  });

  it('вписывание: не мельче 12 px, даже если не помещается', () => {
    expect(fitFontSize(40, 10, () => 1000)).toBe(MIN_FONT_PX);
  });
});

describe('SubtitleOverlay: масштаб', () => {
  afterEach(() => document.body.replaceChildren());

  it('меняет шрифт сразу и показывает подсказку', () => {
    vi.useFakeTimers();
    const player = document.createElement('div');
    document.body.append(player);
    const overlay = new SubtitleOverlay(player);
    overlay.show('Hello.', 'Привет.');
    // В jsdom у плеера нет высоты — берётся 360 px.
    expect(overlay.fontSize).toBe(fontSizeFor(360));
    overlay.setScale(1.5);
    expect(overlay.fontSize).toBe(fontSizeFor(360, 1.5));
    expect(overlay.fontSize).toBeGreaterThan(fontSizeFor(360));
    overlay.setScale(0.5);
    expect(overlay.fontSize).toBe(MIN_FONT_PX);

    const badge = player.querySelector('lmt-subtitles')!.shadowRoot!.querySelector<HTMLElement>('.badge')!;
    expect(badge.hidden).toBe(true);
    overlay.flashBadge('Размер субтитров: 150 %');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('Размер субтитров: 150 %');
    vi.advanceTimersByTime(1300);
    expect(badge.hidden).toBe(true);
    overlay.destroy();
    vi.useRealTimers();
  });
});

describe('клавиши «+» и «−»', () => {
  afterEach(() => document.body.replaceChildren());

  function press(init: KeyboardEventInit, target: EventTarget = document.body): 1 | -1 | 0 {
    let result: 1 | -1 | 0 = 0;
    const listener = (e: Event) => (result = scaleKeyDirection(e as KeyboardEvent));
    document.addEventListener('keydown', listener, true);
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, ...init }));
    document.removeEventListener('keydown', listener, true);
    return result;
  }

  it('«+» и «=» (любая раскладка), цифровой блок — крупнее; «−» — мельче', () => {
    expect(press({ key: '+', code: 'Equal', shiftKey: true })).toBe(1);
    expect(press({ key: '=', code: 'Equal' })).toBe(1);
    expect(press({ key: '+', code: 'NumpadAdd' })).toBe(1);
    expect(press({ key: '-', code: 'Minus' })).toBe(-1);
    expect(press({ key: '-', code: 'NumpadSubtract' })).toBe(-1);
    expect(press({ key: '+' })).toBe(1);
  });

  it('другие клавиши и сочетания с Ctrl/Alt/Meta — не наши', () => {
    expect(press({ key: 'f', code: 'KeyF' })).toBe(0);
    expect(press({ key: '=', code: 'Equal', ctrlKey: true })).toBe(0);
    expect(press({ key: '-', code: 'Minus', altKey: true })).toBe(0);
    expect(press({ key: '-', code: 'Minus', metaKey: true })).toBe(0);
  });

  it('в полях ввода и редактируемом тексте не срабатывают', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    editable.append(inner);
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    document.body.append(input, textarea, editable, checkbox);
    expect(press({ key: '+', code: 'Equal' }, input)).toBe(0);
    expect(press({ key: '-', code: 'Minus' }, textarea)).toBe(0);
    expect(press({ key: '-', code: 'Minus' }, inner)).toBe(0);
    expect(press({ key: '+', code: 'Equal' }, checkbox)).toBe(1);
  });
});

describe('SelectionCard: масштаб', () => {
  afterEach(() => document.documentElement.querySelectorAll('lmt-selection-card').forEach((el) => el.remove()));

  const scaleOf = () => document.querySelector<HTMLElement>('lmt-selection-card')!.style.getPropertyValue('--lmt-scale');

  it('новая карточка берёт масштаб; открытая меняется сразу', () => {
    const card = new SelectionCard();
    card.open(null);
    expect(scaleOf()).toBe('1');
    card.setScale(150);
    expect(scaleOf()).toBe('1.5');
    expect(card.scalePercent).toBe(150);
    card.close();
    card.open(null);
    expect(scaleOf()).toBe('1.5');
    card.close();
  });
});
