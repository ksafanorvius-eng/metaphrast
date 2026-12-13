/**
 * Плеер YouTube: всё, что зависит от разметки YouTube, — здесь (ROADMAP шаг 5). Если YouTube поменяет
 * классы, править нужно только этот файл.
 */

export const PLAYER_SELECTOR = '#movie_player';
const VIDEO_SELECTOR = 'video';
const CC_BUTTON_SELECTOR = '.ytp-subtitles-button';
/** Класс на плеере: свои субтитры YouTube скрыты (правило — в content.css). */
export const HIDE_NATIVE_CLASS = 'lmt-yt-hide-captions';

export function findPlayer(doc: Document = document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(PLAYER_SELECTOR);
}

export function findVideo(player: HTMLElement): HTMLVideoElement | null {
  return player.querySelector<HTMLVideoElement>(VIDEO_SELECTOR);
}

function ccButton(player: HTMLElement): HTMLElement | null {
  return player.querySelector<HTMLElement>(CC_BUTTON_SELECTOR);
}

/** Включены ли субтитры (кнопка CC нажата). null — кнопки нет (у видео нет субтитров). */
export function captionsOn(player: HTMLElement): boolean | null {
  const button = ccButton(player);
  if (!button || button.getAttribute('aria-disabled') === 'true') return null;
  return button.getAttribute('aria-pressed') === 'true';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Заставить плеер запросить дорожку субтитров: включить CC, а если субтитры уже были включены —
 * выключить и включить снова (плеер загрузил дорожку раньше, чем появился перехват).
 * false — кнопки субтитров нет.
 */
export async function requestCaptions(player: HTMLElement): Promise<boolean> {
  const button = ccButton(player);
  const on = captionsOn(player);
  if (!button || on === null) return false;
  if (on) {
    button.click();
    await sleep(300);
  }
  button.click();
  return true;
}

export function hideNativeCaptions(player: HTMLElement, hide: boolean): void {
  player.classList.toggle(HIDE_NATIVE_CLASS, hide);
}

/** ID видео страницы (watch?v=…, shorts/…). */
export function pageVideoId(url: string = location.href): string | null {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get('v') ?? /^\/shorts\/([\w-]+)/.exec(parsed.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}
