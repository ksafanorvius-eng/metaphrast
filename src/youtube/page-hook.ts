/**
 * Перехват субтитров YouTube (ROADMAP шаг 5). Работает в контексте страницы (MAIN world): только там
 * видны fetch и XMLHttpRequest плеера. Сами субтитры без токена плеера (pot) YouTube не отдаёт,
 * поэтому берём ответ на собственный запрос плеера к /api/timedtext.
 *
 * Ответы пересылаются content script расширения через window.postMessage (в том же окне) и хранятся
 * в памяти страницы, чтобы content script, загруженный позже, мог попросить их ещё раз (replay).
 * Скрипт ничего не отправляет по сети и не меняет ответы плеера.
 */
import { HOOK_SOURCE, CONTENT_SOURCE, isCaptionUrl, type HookMessage, type HookReadyMessage } from './protocol';

declare global {
  interface Window {
    __lmtYoutubeHook?: boolean;
  }
}

/** Сколько последних дорожек помнить для replay. */
const KEEP = 5;

(() => {
  if (window.__lmtYoutubeHook) return; // скрипт внедрили повторно
  window.__lmtYoutubeHook = true;
  const captured: HookMessage[] = [];

  const send = (url: string, body: string): void => {
    const message: HookMessage = { source: HOOK_SOURCE, type: 'timedtext', url, body };
    captured.push(message);
    if (captured.length > KEEP) captured.shift();
    window.postMessage(message, location.origin);
  };

  const originalFetch = window.fetch;
  window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
    const response = await originalFetch.apply(this, args);
    try {
      const input = args[0];
      const url = response.url || (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (isCaptionUrl(url)) {
        response
          .clone()
          .text()
          .then((body) => send(url, body))
          .catch(() => undefined);
      }
    } catch {
      // перехват не должен ломать запросы страницы
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const urls = new WeakMap<XMLHttpRequest, string>();
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    try {
      const url = args[1];
      urls.set(this, typeof url === 'string' ? url : url instanceof URL ? url.href : String(url));
      if (isCaptionUrl(urls.get(this)!)) {
        this.addEventListener('load', () => {
          try {
            const body = this.responseType === 'json' ? JSON.stringify(this.response) : String(this.responseText ?? '');
            send(this.responseURL || urls.get(this)!, body);
          } catch {
            // ответ другого типа — пропускаем
          }
        });
      }
    } catch {
      // перехват не должен ломать запросы страницы
    }
    return (originalOpen as (...a: unknown[]) => void).apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;

  // Content script загрузился позже первого запроса плеера — повторяем всё, что было.
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { source?: unknown; type?: unknown } | null;
    if (event.source !== window || data?.source !== CONTENT_SOURCE || data.type !== 'replay') return;
    window.postMessage({ source: HOOK_SOURCE, type: 'ready' } satisfies HookReadyMessage, location.origin);
    for (const message of captured) window.postMessage(message, location.origin);
  });
})();
