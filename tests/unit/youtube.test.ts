// @vitest-environment jsdom
/** Субтитры YouTube (ROADMAP шаг 5): регистрация скриптов, сообщения перехвата, оверлей, управление. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_MATCHES, LOCAL_MATCHES, YOUTUBE_MATCHES, plannedScripts } from '../../src/shared/registrations';
import { SubtitleOverlay, fontSizeFor } from '../../src/youtube/overlay';
import { HIDE_NATIVE_CLASS, pageVideoId } from '../../src/youtube/player';
import { HOOK_SOURCE, isHookMessage } from '../../src/youtube/protocol';
import { YoutubeSubtitles, type SubtitleDeps } from '../../src/youtube/subtitles';

describe('plannedScripts', () => {
  const ids = (s: ReturnType<typeof plannedScripts>) => s.map((x) => `${x.id}:${x.matches.join(' ')}`);

  it('ничего не включено — ничего не регистрируется', () => {
    expect(plannedScripts({ hoverEnabled: false, youtubeAuto: false }, { allSites: true, youtube: true })).toEqual([]);
  });

  it('наведение: все сайты или только localhost', () => {
    expect(ids(plannedScripts({ hoverEnabled: true, youtubeAuto: false }, { allSites: true, youtube: true }))).toEqual([
      `lmt-content:${ALL_MATCHES.join(' ')}`,
    ]);
    expect(ids(plannedScripts({ hoverEnabled: true, youtubeAuto: false }, { allSites: false, youtube: false }))).toEqual([
      `lmt-content:${LOCAL_MATCHES.join(' ')}`,
    ]);
  });

  it('субтитры YouTube: content.js для youtube.com и перехват в MAIN world с document_start', () => {
    const scripts = plannedScripts({ hoverEnabled: false, youtubeAuto: true }, { allSites: false, youtube: true });
    expect(ids(scripts)).toEqual([`lmt-content:${YOUTUBE_MATCHES.join(' ')}`, `lmt-youtube-hook:${YOUTUBE_MATCHES.join(' ')}`]);
    expect(scripts[1]).toMatchObject({ world: 'MAIN', runAt: 'document_start', js: ['youtube-hook.js'] });
  });

  it('без доступа к youtube.com субтитры не регистрируются; с наведением на всех сайтах youtube не дублируется', () => {
    expect(plannedScripts({ hoverEnabled: false, youtubeAuto: true }, { allSites: false, youtube: false })).toEqual([]);
    const both = plannedScripts({ hoverEnabled: true, youtubeAuto: true }, { allSites: true, youtube: false });
    expect(both[0]!.matches).toEqual(ALL_MATCHES);
    // + скрипты встроенных плееров: доступ ко всем сайтам покрывает youtube-nocookie.com (ROADMAP шаг 8).
    expect(both.map((s) => s.id)).toEqual(['lmt-content', 'lmt-youtube-hook', 'lmt-content-embed', 'lmt-youtube-hook-embed']);
    const local = plannedScripts({ hoverEnabled: true, youtubeAuto: true }, { allSites: false, youtube: true });
    expect(local[0]!.matches).toEqual([...LOCAL_MATCHES, ...YOUTUBE_MATCHES]);
  });
});

describe('isHookMessage', () => {
  const data = { source: HOOK_SOURCE, type: 'timedtext', url: 'https://www.youtube.com/api/timedtext?v=a', body: '{}' };

  it('только из своего окна, с меткой и адресом субтитров', () => {
    expect(isHookMessage(new MessageEvent('message', { data, source: window }))).toBe(true);
    expect(isHookMessage(new MessageEvent('message', { data, source: null }))).toBe(false);
    expect(isHookMessage(new MessageEvent('message', { data: { ...data, source: 'site' }, source: window }))).toBe(false);
    expect(isHookMessage(new MessageEvent('message', { data: { ...data, url: 'https://evil.example/x' }, source: window }))).toBe(false);
    expect(isHookMessage(new MessageEvent('message', { data: { ...data, body: 1 }, source: window }))).toBe(false);
  });
});

describe('pageVideoId', () => {
  it('watch?v=, shorts/, другие страницы', () => {
    expect(pageVideoId('https://www.youtube.com/watch?v=abc123&t=10')).toBe('abc123');
    expect(pageVideoId('https://www.youtube.com/shorts/xyz_9')).toBe('xyz_9');
    expect(pageVideoId('https://www.youtube.com/')).toBeNull();
  });
});

/** Имитация плеера YouTube (разметка фикстуры теста). */
function fakePlayer(): { player: HTMLElement; video: HTMLVideoElement; cc: HTMLButtonElement; setTime: (s: number) => void } {
  document.body.innerHTML = `
    <div id="movie_player">
      <video></video>
      <div class="ytp-caption-window-container">native</div>
      <button class="ytp-subtitles-button" aria-pressed="false"></button>
    </div>`;
  const player = document.getElementById('movie_player')!;
  const video = player.querySelector('video')!;
  let time = 0;
  Object.defineProperty(video, 'currentTime', { get: () => time, configurable: true });
  Object.defineProperty(video, 'paused', { get: () => true, configurable: true });
  const cc = player.querySelector<HTMLButtonElement>('.ytp-subtitles-button')!;
  cc.addEventListener('click', () => cc.setAttribute('aria-pressed', cc.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'));
  return {
    player,
    video,
    cc,
    setTime: (s) => {
      time = s;
      video.dispatchEvent(new Event('timeupdate'));
    },
  };
}

describe('SubtitleOverlay', () => {
  it('две строки, «…» пока нет перевода, оригинал можно скрыть, пауза — пусто', () => {
    const { player } = fakePlayer();
    const overlay = new SubtitleOverlay(player);
    expect(player.querySelector('lmt-subtitles')).not.toBeNull();
    overlay.show('Hello.', null);
    expect(overlay.lines).toEqual({ original: 'Hello.', translation: '…', visible: true });
    overlay.show('Hello.', 'Привет.');
    expect(overlay.lines.translation).toBe('Привет.');
    overlay.setShowOriginal(false);
    overlay.show('Hello.', 'Привет.');
    expect(overlay.lines.original).toBe('');
    overlay.show(null, null);
    expect(overlay.lines.visible).toBe(false);
    overlay.destroy();
    expect(player.querySelector('lmt-subtitles')).toBeNull();
  });

  it('шрифт от высоты плеера, не мельче 14 px', () => {
    expect(fontSizeFor(200)).toBe(14);
    expect(fontSizeFor(1080)).toBe(45);
  });
});

describe('YoutubeSubtitles', () => {
  const json3 = (lines: [number, string][]) =>
    JSON.stringify({ events: lines.map(([t, utf8]) => ({ tStartMs: t, dDurationMs: 2000, segs: [{ utf8 }] })) });
  const track = json3([
    [0, 'Hello there, my friends and colleagues.'],
    [3000, 'This is the first minute of the video.'],
    [120_000, 'Much later.'],
  ]);
  const options = { targetLang: 'ru', maxBatchTokens: 4, useContext: true, showOriginal: true };

  let deps: SubtitleDeps & { sent: { items: { id: string; text: string }[]; priority: string; background?: string; lang: string }[] };
  let subs: YoutubeSubtitles;
  let cached: string[] | null;
  let put: string[] | null;

  function hook(url: string, body: string): void {
    window.dispatchEvent(new MessageEvent('message', { data: { source: HOOK_SOURCE, type: 'timedtext', url, body }, source: window }));
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    history.replaceState(null, '', '/watch?v=vid1');
    cached = null;
    put = null;
    let counter = 0;
    deps = {
      sent: [],
      sendBatch(items, lang, _target, priority, background) {
        this.sent.push({ items, priority, background, lang });
        return `b${++counter}`;
      },
      reprioritize: vi.fn(),
      cacheGet: vi.fn(async () => cached),
      cachePut: vi.fn((_s, _t, translations: string[]) => (put = translations)),
      injectHook: vi.fn(async () => undefined),
      detectLanguage: vi.fn(async () => 'en'),
      fetchText: vi.fn(async () => track),
    };
    subs = new YoutubeSubtitles(deps);
  });
  afterEach(() => subs.destroy());

  it('нет плеера — ошибка; нет кнопки субтитров — «нет субтитров»', async () => {
    document.body.innerHTML = '';
    await subs.start(options);
    expect(subs.status()).toMatchObject({ available: false, state: 'error' });
    document.body.innerHTML = '<div id="movie_player"><video></video></div>';
    await subs.start(options);
    expect(subs.status().error).toBe('У этого видео нет субтитров.');
  });

  it('скрипта перехвата нет — просит внедрить, включает CC; дорожка → пачки по приоритету, с контекстом', async () => {
    const { cc } = fakePlayer();
    await subs.start(options);
    expect(deps.injectHook).toHaveBeenCalled();
    expect(cc.getAttribute('aria-pressed')).toBe('true');
    expect(subs.status().state).toBe('waiting');

    hook('https://www.youtube.com/api/timedtext?v=vid1&lang=en&fmt=json3&pot=T', track);
    await flush();
    await flush();
    expect(subs.status()).toMatchObject({ state: 'translating', videoId: 'vid1', total: 3, done: 0 });
    expect(deps.sent.map((b) => b.items.map((i) => i.id))).toEqual([['y0'], ['y1'], ['y2']]);
    expect(deps.sent.map((b) => b.priority)).toEqual(['high', 'high', 'low']);
    expect(deps.sent[0]!.lang).toBe('en');
    expect(deps.sent[0]!.background).toBe('');
    expect(deps.sent[2]!.background).toBe('Hello there, my friends and colleagues. This is the first minute of the video.');
    expect(document.getElementById('movie_player')!.classList.contains(HIDE_NATIVE_CLASS)).toBe(true);
  });

  it('перевод по мере готовности, показ по времени, кэш после всей дорожки, стоп возвращает субтитры YouTube', async () => {
    const { player, setTime } = fakePlayer();
    await subs.start(options);
    hook('https://www.youtube.com/api/timedtext?v=vid1&lang=en&fmt=json3', track);
    await flush();
    await flush();
    const overlay = () => {
      const root = player.querySelector('lmt-subtitles')!.shadowRoot!;
      return [root.querySelector('.original')!.textContent, root.querySelector('.translation')!.textContent];
    };
    setTime(1);
    expect(overlay()).toEqual(['Hello there, my friends and colleagues.', '…']);
    subs.onPart('b1', 'y0', 'Привет.');
    expect(overlay()).toEqual(['Hello there, my friends and colleagues.', 'Привет.']);
    setTime(4);
    expect(overlay()).toEqual(['This is the first minute of the video.', '…']);
    subs.onPart('b2', 'y1', 'Это первая минута.');
    subs.onPart('b3', 'y2', 'Гораздо позже.');
    expect(subs.status()).toMatchObject({ state: 'done', done: 3 });
    expect(put).toEqual(['Привет.', 'Это первая минута.', 'Гораздо позже.']);

    subs.stop();
    expect(player.querySelector('lmt-subtitles')).toBeNull();
    expect(player.classList.contains(HIDE_NATIVE_CLASS)).toBe(false);
    expect(subs.status().state).toBe('idle');
  });

  it('перевод из кэша по видео — без пачек', async () => {
    fakePlayer();
    cached = ['Привет.', 'Это первая минута.', 'Гораздо позже.'];
    await subs.start(options);
    hook('https://www.youtube.com/api/timedtext?v=vid1&lang=en&fmt=json3', track);
    await flush();
    await flush();
    expect(deps.sent).toEqual([]);
    expect(subs.status()).toMatchObject({ state: 'done', done: 3 });
  });

  it('автоперевод YouTube (tlang) — загружается оригинал; дорожка другого видео и уже на русском — нет', async () => {
    fakePlayer();
    await subs.start(options);
    hook('https://www.youtube.com/api/timedtext?v=other&lang=en&fmt=json3', track);
    await flush();
    expect(subs.status().state).toBe('waiting');

    hook('https://www.youtube.com/api/timedtext?v=vid1&lang=en&tlang=ru&fmt=json3&pot=T', '{"events":[]}');
    await flush();
    await flush();
    expect(deps.fetchText).toHaveBeenCalledWith('https://www.youtube.com/api/timedtext?v=vid1&lang=en&fmt=json3&pot=T');
    expect(subs.status().total).toBe(3);

    subs.stop();
    await subs.start(options);
    hook('https://www.youtube.com/api/timedtext?v=vid1&lang=ru&fmt=json3', json3([[0, 'Привет всем.']]));
    await flush();
    await flush();
    expect(subs.status()).toMatchObject({ state: 'error', error: 'Субтитры уже на языке перевода.' });
  });

  it('пустой ответ (YouTube без токена) — понятная ошибка', async () => {
    fakePlayer();
    await subs.start(options);
    hook('https://www.youtube.com/api/timedtext?v=vid1&lang=en&fmt=json3', '');
    await flush();
    expect(subs.status()).toMatchObject({ state: 'error', error: 'YouTube не отдал субтитры (пустой ответ).' });
  });
});
