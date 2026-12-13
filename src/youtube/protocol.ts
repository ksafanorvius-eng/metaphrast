/** Сообщения между скриптом перехвата (MAIN world) и content script — через window.postMessage. */

export const HOOK_SOURCE = 'lmt-youtube';
export const CONTENT_SOURCE = 'lmt-youtube-content';

export interface HookMessage {
  source: typeof HOOK_SOURCE;
  type: 'timedtext';
  /** Полный адрес запроса плеера (с токеном). */
  url: string;
  /** Тело ответа (json3). */
  body: string;
}

/** Ответ скрипта перехвата на replay: он есть на странице (даже если дорожек ещё не было). */
export interface HookReadyMessage {
  source: typeof HOOK_SOURCE;
  type: 'ready';
}

export function isHookReady(event: MessageEvent, win: Window = window): boolean {
  const data = event.data as Partial<HookReadyMessage> | null;
  return event.source === win && data?.source === HOOK_SOURCE && data.type === 'ready';
}

/** Запрос дорожки субтитров плеера. */
export function isCaptionUrl(url: string): boolean {
  return url.includes('/api/timedtext');
}

/** Сообщение от скрипта перехвата из этого же окна; всё остальное (другие окна, сайт) отбрасывается. */
export function isHookMessage(event: MessageEvent, win: Window = window): event is MessageEvent<HookMessage> {
  const data = event.data as Partial<HookMessage> | null;
  return (
    event.source === win &&
    data?.source === HOOK_SOURCE &&
    data.type === 'timedtext' &&
    typeof data.url === 'string' &&
    typeof data.body === 'string' &&
    isCaptionUrl(data.url)
  );
}
