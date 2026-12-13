/**
 * Две строки субтитров поверх плеера: оригинал и перевод (ROADMAP шаг 5). Элемент — внутри плеера,
 * поэтому виден и в полноэкранном режиме. Shadow DOM, текст только через textContent.
 */

const OVERLAY_CSS = `
:host { all: initial; position: absolute; left: 0; right: 0; bottom: 12%; z-index: 60; display: flex;
  justify-content: center; pointer-events: none; }
.box { max-width: 86%; padding: 4px 10px; border-radius: 6px; background: rgba(8, 8, 8, 0.75); text-align: center;
  font-family: "YouTube Noto", Roboto, Arial, sans-serif; line-height: 1.3; pointer-events: auto; }
.original { color: #e6e6e6; font-size: 0.8em; }
.translation { color: #fff; font-size: 1em; }
.translation.waiting { color: #b0b0b0; }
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

/** Шрифт от высоты плеера: как у субтитров YouTube, не мельче 14 px. */
export function fontSizeFor(playerHeight: number): number {
  return Math.max(14, Math.round(playerHeight * 0.042));
}

export class SubtitleOverlay {
  readonly host: HTMLElement;
  private readonly box: HTMLElement;
  private readonly originalEl: HTMLElement;
  private readonly translationEl: HTMLElement;
  private readonly resize: ResizeObserver | null;
  private showOriginal = true;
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
    root.append(this.box);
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

  /**
   * original — текст предложения (null — сейчас ничего не говорят); translation — перевод,
   * null — ещё не готов (показывается «…»).
   */
  show(original: string | null, translation: string | null): void {
    if (original === null) {
      this.box.hidden = true;
      return;
    }
    this.box.hidden = false;
    this.originalEl.textContent = original;
    this.originalEl.hidden = !this.showOriginal;
    this.translationEl.textContent = translation ?? '…';
    this.translationEl.className = translation === null ? 'translation waiting' : 'translation';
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
    this.resize?.disconnect();
    this.host.remove();
  }

  private fit(): void {
    this.host.style.fontSize = `${fontSizeFor(this.player.clientHeight || 360)}px`;
  }
}
