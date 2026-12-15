// @vitest-environment jsdom
/** Встроенный плеер YouTube на чужих сайтах (ROADMAP шаг 8): регистрация скриптов, адреса, кнопка CC. */
import { describe, expect, it, vi } from 'vitest';
import { EMBED_MATCHES, YOUTUBE_MATCHES, plannedScripts } from '../../src/shared/registrations';
import { captionsOn, countYoutubeEmbeds, isYoutubeEmbedUrl, pageVideoId } from '../../src/youtube/player';
import { HOOK_SOURCE } from '../../src/youtube/protocol';
import { YoutubeSubtitles, type SubtitleDeps } from '../../src/youtube/subtitles';

describe('plannedScripts: встроенные плееры', () => {
  const auto = { hoverEnabled: false, youtubeAuto: true };

  it('доступ к youtube.com и youtube-nocookie.com — скрипты во всех фреймах встроенных плееров', () => {
    const scripts = plannedScripts(auto, { allSites: false, youtube: true, embeds: true });
    expect(scripts.map((s) => s.id)).toEqual(['lmt-content', 'lmt-youtube-hook', 'lmt-content-embed', 'lmt-youtube-hook-embed']);
    const [content, hook, embedContent, embedHook] = scripts;
    expect(embedContent).toMatchObject({ matches: EMBED_MATCHES, allFrames: true, js: ['content.js'], css: ['content.css'] });
    expect(embedHook).toMatchObject({ matches: EMBED_MATCHES, allFrames: true, world: 'MAIN', runAt: 'document_start' });
    // Адрес плеера, открытый как страница, не получает скрипты дважды.
    expect(content!.matches).toEqual(YOUTUBE_MATCHES);
    expect(content!.excludeMatches).toEqual(EMBED_MATCHES);
    expect(hook!.excludeMatches).toEqual(['https://www.youtube.com/embed/*']);
  });

  it('без доступа к youtube-nocookie.com — как раньше, только youtube.com', () => {
    for (const access of [{ allSites: false, youtube: true }, { allSites: false, youtube: true, embeds: false }]) {
      const scripts = plannedScripts(auto, access);
      expect(scripts.map((s) => s.id)).toEqual(['lmt-content', 'lmt-youtube-hook']);
      expect(scripts[0]!.excludeMatches).toBeUndefined();
    }
  });

  it('доступ ко всем сайтам покрывает и встроенные плееры; без автоперевода субтитров — ничего', () => {
    expect(plannedScripts(auto, { allSites: true, youtube: false }).map((s) => s.id)).toContain('lmt-content-embed');
    expect(plannedScripts({ hoverEnabled: false, youtubeAuto: false }, { allSites: true, youtube: true, embeds: true })).toEqual([]);
  });
});

describe('адреса встроенного плеера', () => {
  it('ID видео из embed/…', () => {
    expect(pageVideoId('https://www.youtube-nocookie.com/embed/o9-NIQF9tNw?enablejsapi=1&rel=0')).toBe('o9-NIQF9tNw');
    expect(pageVideoId('https://www.youtube.com/embed/abc_1')).toBe('abc_1');
  });

  it('встроенный плеер по адресу фрейма', () => {
    expect(isYoutubeEmbedUrl('https://www.youtube-nocookie.com/embed/o9-NIQF9tNw?enablejsapi=1')).toBe(true);
    expect(isYoutubeEmbedUrl('https://www.youtube.com/embed/abc')).toBe(true);
    expect(isYoutubeEmbedUrl('https://www.youtube.com/watch?v=abc')).toBe(false);
    expect(isYoutubeEmbedUrl('https://player.vimeo.com/video/1')).toBe(false);
    expect(isYoutubeEmbedUrl('https://example.com/?next=youtube.com/embed/x')).toBe(false);
  });

  it('countYoutubeEmbeds считает только плееры YouTube', () => {
    document.body.innerHTML = `
      <iframe src="https://www.youtube-nocookie.com/embed/a"></iframe>
      <iframe src="https://www.youtube.com/embed/b"></iframe>
      <iframe src="https://widget.intercom.io/frame"></iframe>`; // фикстура теста
    expect(countYoutubeEmbeds(document)).toBe(2);
  });
});

describe('кнопка субтитров нового встроенного плеера', () => {
  it('ytmClosedCaptioningButtonButton понимается так же, как ytp-subtitles-button', () => {
    document.body.innerHTML = '<div id="movie_player"><button class="ytmClosedCaptioningButtonButton" aria-pressed="true"></button></div>';
    const player = document.getElementById('movie_player')!;
    expect(captionsOn(player)).toBe(true);
    player.querySelector('button')!.setAttribute('aria-pressed', 'false');
    expect(captionsOn(player)).toBe(false);
  });
});

describe('плеер выбрал перевод YouTube, а списка дорожек не отдал', () => {
  const json3 = (text: string) => JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: text }] }] });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const hook = (url: string, body: string) =>
    window.dispatchEvent(new MessageEvent('message', { data: { source: HOOK_SOURCE, type: 'timedtext', url, body }, source: window }));

  function deps(original: string): SubtitleDeps {
    return {
      sendBatch: () => 'b1',
      reprioritize: vi.fn(),
      cacheGet: vi.fn(async () => null),
      cachePut: vi.fn(),
      injectHook: vi.fn(async () => undefined),
      detectLanguage: vi.fn(async () => 'en'),
      fetchText: vi.fn(async () => original),
    };
  }

  function player(): void {
    history.replaceState(null, '', '/embed/vid1');
    document.body.innerHTML =
      '<div id="movie_player"><video></video><button class="ytmClosedCaptioningButtonButton" aria-pressed="true"></button></div>';
  }

  const RU_URL = 'https://www.youtube-nocookie.com/api/timedtext?v=vid1&caps=asr&kind=asr&lang=ru&variant=timing-optimized&fmt=json3&signature=S';

  it('берётся английский оригинал тем же запросом: lang=en, без variant', async () => {
    player();
    const d = deps(json3('Hello there, my friends.'));
    const subs = new YoutubeSubtitles(d);
    await subs.start({ targetLang: 'ru', maxBatchTokens: 100, useContext: false, showOriginal: true });
    hook(RU_URL, json3('Привет всем.'));
    await flush();
    await flush();
    expect(d.fetchText).toHaveBeenCalledWith(
      'https://www.youtube-nocookie.com/api/timedtext?v=vid1&caps=asr&kind=asr&lang=en&fmt=json3&signature=S',
    );
    expect(subs.status()).toMatchObject({ state: 'translating', total: 1 });
    subs.destroy();
  });

  it('английского оригинала нет — понятная подсказка', async () => {
    player();
    const subs = new YoutubeSubtitles(deps(''));
    await subs.start({ targetLang: 'ru', maxBatchTokens: 100, useContext: false, showOriginal: true });
    hook(RU_URL, json3('Привет всем.'));
    await flush();
    await flush();
    expect(subs.status()).toMatchObject({
      state: 'error',
      error: 'Плеер показывает перевод YouTube, а исходные субтитры видео не нашлись. Выберите в плеере субтитры на языке видео.',
    });
    subs.destroy();
  });
});
