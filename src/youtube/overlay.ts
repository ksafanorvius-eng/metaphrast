/**
 * Две строки субтитров поверх плеера: оригинал и перевод (ROADMAP шаг 5). Элемент — внутри плеера,
 * поэтому виден и в полноэкранном режиме. Shadow DOM, текст только через textContent.
 */

const OVERLAY_CSS = `
:host { all: initial; position: absolute; left: 0; right: 0; bottom: 12%; z-index: 60; display: flex;
  justify-content: center; pointer-events: none; }
.box { max-width: 90%; padding: 4px 10px; border-radius: 6px; background: rgba(8, 8, 8, 0.75); text-align: center;
  font-family: "YouTube Noto", Roboto, Arial, sans-serif; line-height: 1.3; pointer-events: auto; }
.original { color: #e6e6e6; font-size: 0.8em; }
.translation { color: #fff; font-size: 1em; }
.translation.waiting { color: #b0b0b0; }
.badge { position: absolute; top: 4%; left: 50%; transform: translateX(-50%); padding: 4px 10px; border-radius: 6px;
  background: rgba(8, 8, 8, 0.75); color: #fff; font: 14px/1.3 Roboto, Arial, sans-serif; }
[hidden] { display: none !important; }
`;

let sheet: CSSStyleSheet | null = null;

function applyStyles(root: ShadowRoot): void {
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(OVERLAY_CSS);
    }
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    root.append(style);
  }
}

/** Мельче этого шрифт не бывает ни при каком масштабе и вписывании. */
export const MIN_FONT_PX = 12;
/** Блок субтитров не выше этой доли плеера: длинная реплика уменьшается, чтобы поместиться. */
export const MAX_BOX_SHARE = 0.4;

/**
 * Шрифт от высоты плеера: как у субтитров YouTube, при масштабе 1 не мельче 14 px.
 * scale — масштаб из настроек (1 = 100 %); меньше MIN_FONT_PX не бывает.
 */
export function fontSizeFor(playerHeight: number, scale = 1): number {
  return Math.max(MIN_FONT_PX, Math.round(Math.max(14, playerHeight * 0.042) * scale));
}

/**
 * Шрифт, при котором блок помещается в limit px по высоте. measure(px) — высота блока при таком шрифте.
 * Высота растёт примерно как квадрат шрифта (строк больше и они выше), отсюда первая оценка через корень;
 * дальше — по 8 % вниз, пока не поместится или не дойдёт до MIN_FONT_PX.
 */
export function fitFontSize(base: number, limit: number, measure: (px: number) => number): number {
  let size = base;
  let height = measure(size);
  if (height <= limit || height <= 0) return size;
  size = Math.max(MIN_FONT_PX, Math.floor(size * Math.sqrt(limit / height)));
  for (let i = 0; i < 8; i++) {
    height = measure(size);
    if (height <= limit || size <= MIN_FONT_PX) break;
    size = Math.max(MIN_FONT_PX, Math.floor(size * 0.92));
  }
  return size;
}

export class SubtitleOverlay {
  readonly host: HTMLElement;
  private readonly box: HTMLElement;
  private readonly originalEl: HTMLElement;
  private readonly translationEl: HTMLElement;
  private readonly badgeEl: HTMLElement;
  private readonly resize: ResizeObserver | null;
  private showOriginal = true;
  private scale = 1;
  /** Шрифт по высоте плеера и масштабу, до вписывания. */
  private baseFont = 14;
  /** Что показано сейчас: вписывание пересчитывается только при смене текста или размера. */
  private shown = '';
  private badgeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly player: HTMLElement;

  constructor(player: HTMLElement) {
    this.player = player;
    const host = document.createElement('lmt-subtitles');
    host.setAttribute('translate', 'no');
    host.className = 'notranslate';
    const root = host.attachShadow({ mode: 'open' });
    applyStyles(root);
    this.box = document.createElement('div');
    this.box.className = 'box';
    this.originalEl = document.createElement('div');
    this.originalEl.className = 'original';
    this.translationEl = document.createElement('div');
    this.translationEl.className = 'translation';
    this.box.append(this.originalEl, this.translationEl);
    this.badgeEl = document.createElement('div');
    this.badgeEl.className = 'badge';
    this.badgeEl.hidden = true;
    root.append(this.box, this.badgeEl);
    this.host = host;
    player.append(host);
    this.resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.fit()) : null;
    this.resize?.observe(player);
    this.fit();
    this.show(null, null);
  }

  setShowOriginal(show: boolean): void {
    this.showOriginal = show;
  }

  /** Масштаб текста (1 = 100 %); применяется сразу. */
  setScale(scale: number): void {
    if (!(scale > 0) || scale === this.scale) return;
    this.scale = scale;
    this.fit();
  }

  /** Подсказка «Субтитры: 120 %» на секунду — видна, даже когда сейчас никто не говорит. */
  flashBadge(text: string, ms = 1200): void {
    this.badgeEl.textContent = text;
    this.badgeEl.hidden = false;
    if (this.badgeTimer !== null) clearTimeout(this.badgeTimer);
    this.badgeTimer = setTimeout(() => {
      this.badgeTimer = null;
      this.badgeEl.hidden = true;
    }, ms);
  }

  /** Текущий размер шрифта перевода, px — для тестов. */
  get fontSize(): number {
    return parseFloat(this.host.style.fontSize) || this.baseFont;
  }

  /**
   * original — текст предложения (null — сейчас ничего не говорят); translation — перевод,
   * null — ещё не готов (показывается «…»).
   */
  show(original: string | null, translation: string | null): void {
    if (original === null) {
      this.box.hidden = true;
      this.shown = '';
      return;
    }
    this.box.hidden = false;
    const shownText = translation ?? '…';
    const key = `${this.showOriginal ? original : ''}\u0000${shownText}`;
    this.originalEl.textContent = original;
    this.originalEl.hidden = !this.showOriginal;
    this.translationEl.textContent = shownText;
    this.translationEl.className = translation === null ? 'translation waiting' : 'translation';
    if (key !== this.shown) {
      this.shown = key;
      this.fitText();
    }
  }

  /** Текст строк — для тестов. */
  get lines(): { original: string; translation: string; visible: boolean } {
    return {
      original: this.originalEl.hidden ? '' : (this.originalEl.textContent ?? ''),
      translation: this.translationEl.textContent ?? '',
      visible: !this.box.hidden,
    };
  }

  destroy(): void {
    if (this.badgeTimer !== null) clearTimeout(this.badgeTimer);
    this.resize?.disconnect();
    this.host.remove();
  }

  /** Размер плеера или масштаб изменились. */
  private fit(): void {
    this.baseFont = fontSizeFor(this.player.clientHeight || 360, this.scale);
    this.fitText();
  }

  /** Длинная реплика уменьшается, чтобы блок не занял больше MAX_BOX_SHARE высоты плеера. */
  private fitText(): void {
    const limit = (this.player.clientHeight || 360) * MAX_BOX_SHARE;
    const size = this.box.hidden
      ? this.baseFont
      : fitFontSize(this.baseFont, limit, (px) => {
          this.host.style.fontSize = `${px}px`;
          return this.box.offsetHeight;
        });
    this.host.style.fontSize = `${size}px`;
  }
}
