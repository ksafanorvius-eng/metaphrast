/**
 * Перевод субтитров YouTube (ROADMAP шаг 5): дорожка от скрипта перехвата → предложения → пачки
 * через общий порт и очередь → две строки над плеером. Перевод всей дорожки сохраняется в кэше по видео.
 * О порте и service worker модуль не знает: всё нужное ему передаёт content script (SubtitleDeps).
 */
import {
  buildSentences,
  chooseSourceTrack,
  isAlreadyInLanguage,
  isTranslatedTrack,
  makeBatches,
  normalizeLangCode,
  parseJson3,
  parseTimedtextUrl,
  pickBackground,
  sentenceAt,
  stripMarkers,
  trackOfUrl,
  trackSignature,
  trackUrl,
  withoutTlang,
  type BatchItem,
  type Sentence,
  type TimedtextInfo,
} from '@lm-translate/core';
import type { Priority } from '../shared/messages';
import type { SubtitleState, SubtitleStatus } from '../shared/types';
import { SubtitleOverlay } from './overlay';
import { findPlayer, findVideo, hideNativeCaptions, pageVideoId, playbackStarted, requestCaptions } from './player';
import { CONTENT_SOURCE, hookTracks, isHookMessage, isHookReady, type HookMessage } from './protocol';

export interface SubtitleDeps {
  /** Отправить пачку предложений; ответы придут в onPart / onBatchClosed. Возвращает id пачки. */
  sendBatch(items: BatchItem[], sourceLang: string, targetLang: string, priority: Priority, background?: string): string;
  reprioritize(batchId: string, priority: Priority): void;
  /** Перевод всей дорожки из кэша по видео; null — нет. */
  cacheGet(signature: string, targetLang: string): Promise<string[] | null>;
  cachePut(signature: string, targetLang: string, translations: string[]): void;
  /** Внедрить скрипт перехвата, если его нет на странице (делает service worker). */
  injectHook(): Promise<void>;
  detectLanguage(text: string): Promise<string>;
  /** Загрузить дорожку другим адресом (оригинал вместо автоперевода YouTube). */
  fetchText(url: string): Promise<string>;
}

export interface SubtitleOptions {
  targetLang: string;
  maxBatchTokens: number;
  useContext: boolean;
  showOriginal: boolean;
  /** Масштаб текста, % (100 — как субтитры YouTube). */
  scale?: number;
}

/** Предложения от текущего момента и на столько вперёд переводятся первыми. */
export const PRIORITY_AHEAD_MS = 60_000;
/** Сколько ждать дорожку от плеера. */
export const TRACK_TIMEOUT_MS = 8000;
/** Сколько предыдущих предложений давать модели как контекст пачки. */
const CONTEXT_SENTENCES = 4;
/** Сколько ждать ответа скрипта перехвата, прежде чем просить его внедрить. */
const HOOK_PING_MS = 300;
/** После запуска встроенного плеера: время, чтобы появилась кнопка CC и плеер сам запросил субтитры. */
const PLAYBACK_SETTLE_MS = 1500;
/**
 * Язык речи, если плеер не отдал список дорожек, а выбрал перевод YouTube. Встроенный плеер 2026 года
 * (youtube-nocookie.com) списка не отдаёт: getPlayerResponse() — null. Курсы и документация — на английском.
 */
const GUESSED_SPOKEN_LANG = 'en';

interface BatchRange {
  first: number;
  last: number;
  priority: Priority;
  closed: boolean;
}

interface Track {
  info: TimedtextInfo;
  body: string;
  lang: string;
  sentences: Sentence[];
  translations: (string | null)[];
  signature: string;
  batches: Map<string, BatchRange>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class YoutubeSubtitles {
  private active = false;
  private options: SubtitleOptions | null = null;
  private track: Track | null = null;
  private stateValue: SubtitleState = 'idle';
  private errorText: string | null = null;
  private overlay: SubtitleOverlay | null = null;
  private video: HTMLVideoElement | null = null;
  private frame: number | null = null;
  private trackTimer: ReturnType<typeof setTimeout> | null = null;
  private hookSeen = false;
  /** Снять ожидание запуска видео (встроенный плеер до первого «Play»). */
  private stopWaitingPlayback: (() => void) | null = null;
  /** Номер запуска: ответы на пачки прежней дорожки игнорируются. */
  private generation = 0;
  private readonly deps: SubtitleDeps;
  private readonly win: Window;

  constructor(deps: SubtitleDeps, win: Window = window) {
    this.deps = deps;
    this.win = win;
    win.addEventListener('message', this.onMessage);
  }

  get isActive(): boolean {
    return this.active;
  }

  status(): SubtitleStatus {
    const translations = this.track?.translations ?? [];
    return {
      available: findPlayer(this.win.document) !== null,
      state: this.stateValue,
      videoId: this.track?.info.videoId ?? null,
      total: translations.length,
      done: translations.filter((t) => t !== null).length,
      error: this.errorText,
    };
  }

  /**
   * Включить перевод субтитров текущего видео. Повторный вызов (новое видео в SPA, новая команда)
   * запрашивает дорожку заново, если текущая — от другого видео.
   */
  async start(options: SubtitleOptions): Promise<void> {
    const sameTarget = this.options?.targetLang === options.targetLang;
    this.options = options;
    this.active = true;
    this.overlay?.setShowOriginal(options.showOriginal);
    this.overlay?.setScale((options.scale ?? 100) / 100);
    const player = findPlayer(this.win.document);
    if (!player) {
      this.fail('На странице нет плеера YouTube.');
      return;
    }
    const pageId = pageVideoId(this.win.location.href);
    if (this.track && sameTarget && (pageId === null || this.track.info.videoId === pageId)) {
      this.render();
      return; // эта дорожка уже переводится или переведена
    }
    // Другой язык перевода или другое видео (переход в SPA) — прежние строки убираются сразу.
    if (this.track && (!sameTarget || (pageId !== null && this.track.info.videoId !== pageId))) this.resetTrack();
    this.setState('waiting');
    this.armTimeout();

    // Скрипт перехвата мог поймать дорожку раньше, чем загрузился content script: просим повторить.
    this.hookSeen = false;
    this.replay();
    await sleep(HOOK_PING_MS);
    if (!this.active) return;
    if (!this.hookSeen) {
      try {
        await this.deps.injectHook();
      } catch (err) {
        this.fail(`Не удалось подключиться к плееру: ${String(err)}`);
        return;
      }
    }
    if (this.track && (pageId === null || this.track.info.videoId === pageId)) return;
    if (await requestCaptions(player)) return;
    // Кнопки CC нет до первого запуска только у встроенного плеера (фрейм); на youtube.com она есть сразу.
    const embedded = this.win !== this.win.top;
    if (embedded && !playbackStarted(player)) this.waitForPlayback(player);
    else this.fail('У этого видео нет субтитров.');
  }

  /**
   * Встроенный плеер до первого запуска — заставка без кнопки субтитров. Ждём «Play» сколько угодно, потом
   * включаем субтитры (если плеер не загрузил их сам: с интерфейсом на русском они включены сразу).
   */
  private waitForPlayback(player: HTMLElement): void {
    this.clearTimeout();
    this.stopWaitingPlayback?.();
    const onPlaying = (): void => {
      this.stopWaitingPlayback?.();
      if (!this.active || this.track) return;
      this.armTimeout();
      void sleep(PLAYBACK_SETTLE_MS).then(async () => {
        if (!this.active || this.track) return;
        // Кнопки CC может не быть, пока панель плеера скрыта: тогда ждём, что субтитры включат вручную
        // (через время ожидания armTimeout подскажет, что делать).
        await requestCaptions(player);
      });
    };
    // События видео не всплывают, но ловятся на плеере в фазе перехвата.
    player.addEventListener('playing', onPlaying, true);
    this.stopWaitingPlayback = () => {
      player.removeEventListener('playing', onPlaying, true);
      this.stopWaitingPlayback = null;
    };
  }

  /** Убрать перевод субтитров: две строки исчезают, субтитры YouTube возвращаются. */
  stop(): void {
    this.active = false;
    this.stopWaitingPlayback?.();
    this.resetTrack();
    this.setState('idle');
    this.errorText = null;
  }

  /** Масштаб текста, %: применяется сразу. badge — показать подсказку с новым размером. */
  setScale(percent: number, badge = false): void {
    if (this.options) this.options = { ...this.options, scale: percent };
    this.overlay?.setScale(percent / 100);
    if (badge) this.overlay?.flashBadge(`Размер субтитров: ${percent} %`);
  }

  /** Масштаб текста сейчас, %. */
  get scale(): number {
    return this.options?.scale ?? 100;
  }

  /** Перевод показан поверх плеера (есть дорожка и две строки). */
  get isShowing(): boolean {
    return this.active && this.overlay !== null;
  }

  /** Пачка этого модуля? */
  ownsBatch(batchId: string): boolean {
    return this.track?.batches.has(batchId) ?? false;
  }

  onPart(batchId: string, itemId: string, text: string): void {
    const track = this.track;
    if (!track?.batches.has(batchId)) return;
    const index = Number(itemId.slice(1));
    if (!Number.isInteger(index) || index < 0 || index >= track.translations.length) return;
    track.translations[index] = stripMarkers(text).trim();
    this.render();
    if (track.translations.every((t) => t !== null)) {
      this.setState('done');
      this.deps.cachePut(track.signature, this.options!.targetLang, track.translations as string[]);
    }
  }

  onBatchClosed(batchId: string, error?: string): void {
    const range = this.track?.batches.get(batchId);
    if (!range) return;
    range.closed = true;
    const missing = this.track!.translations.slice(range.first, range.last + 1).some((t) => t === null);
    if (error || missing) this.fail(`Часть субтитров не переведена: ${error ?? 'модель не вернула перевод'}`);
  }

  destroy(): void {
    this.stop();
    this.win.removeEventListener('message', this.onMessage);
  }

  // ---------- Дорожка ----------

  private replay(): void {
    this.win.postMessage({ source: CONTENT_SOURCE, type: 'replay' }, this.win.location.origin);
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (isHookReady(event, this.win)) {
      this.hookSeen = true;
      return;
    }
    if (!isHookMessage(event, this.win)) return;
    this.hookSeen = true;
    if (!this.active) return;
    void this.acceptTrack(event.data).catch((err: unknown) => this.fail(String(err)));
  };

  private async acceptTrack(message: HookMessage): Promise<void> {
    let info = parseTimedtextUrl(message.url);
    if (!info) return;
    const pageId = pageVideoId(this.win.location.href);
    if (pageId !== null && info.videoId !== pageId) return; // дорожка не этого видео
    if (!this.options) return;
    let body = message.body;
    // Плеер выбрал перевод YouTube: автоперевод (tlang) или автоматическую дорожку на языке интерфейса
    // (variant=timing-optimized) — переводим оригинал, тот же запрос с тем же токеном.
    const captured = trackOfUrl(message.url);
    const tracks = hookTracks(message);
    let source = chooseSourceTrack(captured, tracks, this.options.targetLang);
    // Списка дорожек нет, а пойманная — перевод YouTube: пробуем оригинал на английском (тот же токен).
    const guessed = source === captured && tracks.length === 0 && isTranslatedTrack(captured) && captured.lang !== GUESSED_SPOKEN_LANG;
    if (guessed) source = { lang: GUESSED_SPOKEN_LANG, kind: 'asr', variant: '' };
    if (source !== captured) {
      body = await this.deps.fetchText(trackUrl(message.url, source));
      info = { ...info, lang: source.lang, kind: source.kind, tlang: '' };
    } else if (info.tlang) {
      body = await this.deps.fetchText(withoutTlang(message.url));
      info = { ...info, tlang: '' };
    }
    const options = this.options;
    if (!this.active || !options) return;
    const current = this.track;
    if (current && current.info.videoId === info.videoId && current.info.lang === info.lang && current.info.kind === info.kind && current.body === body) {
      return; // та же дорожка ещё раз (субтитры выключили и включили)
    }
    const cues = parseJson3(body);
    if (cues.length === 0 && guessed) {
      this.fail('Плеер показывает перевод YouTube, а исходные субтитры видео не нашлись. Выберите в плеере субтитры на языке видео.');
      return;
    }
    if (cues.length === 0) {
      this.fail(body.trim() ? 'Не удалось разобрать субтитры.' : 'YouTube не отдал субтитры (пустой ответ).');
      return;
    }
    const sample = cues.slice(0, 60).map((c) => c.text).join(' ');
    const lang = normalizeLangCode(info.lang) !== 'und' ? normalizeLangCode(info.lang) : await this.deps.detectLanguage(sample);
    if (lang === options.targetLang || isAlreadyInLanguage(sample, options.targetLang)) {
      this.resetTrack();
      this.fail('Субтитры уже на языке перевода.');
      return;
    }

    this.resetTrack();
    this.clearTimeout();
    const sentences = buildSentences(cues, lang);
    const track: Track = {
      info,
      body,
      lang,
      sentences,
      translations: sentences.map(() => null),
      signature: trackSignature(info, sentences),
      batches: new Map(),
    };
    this.track = track;
    const generation = ++this.generation;
    this.attach();
    this.setState('translating');

    const cached = await this.deps.cacheGet(track.signature, options.targetLang);
    if (generation !== this.generation) return;
    if (cached && cached.length === sentences.length) {
      track.translations = cached.slice();
      this.setState('done');
      this.render();
      return;
    }
    this.sendBatches(track, options);
    this.render();
  }

  private sendBatches(track: Track, options: SubtitleOptions): void {
    const items: BatchItem[] = track.sentences.map((s, i) => ({ id: `y${i}`, text: s.text }));
    let first = 0;
    for (const batch of makeBatches(items, options.maxBatchTokens)) {
      const last = first + batch.length - 1;
      const priority = this.priorityOf(track, first, last);
      // Реплики короткие: несколько предыдущих склеиваются в один «абзац» речи, иначе фильтр
      // контекста отбросил бы их как пункты меню.
      const previous = track.sentences.slice(Math.max(0, first - CONTEXT_SENTENCES), first).map((s) => s.text);
      const background = options.useContext ? pickBackground([previous.join(track.lang === 'ja' || track.lang.startsWith('zh') ? '' : ' ')]) : undefined;
      const batchId = this.deps.sendBatch(batch, track.lang, options.targetLang, priority, background);
      track.batches.set(batchId, { first, last, priority, closed: false });
      first = last + 1;
    }
  }

  /** Высокий приоритет — пачка звучит сейчас или в ближайшую минуту. */
  private priorityOf(track: Track, first: number, last: number): Priority {
    const now = (this.video?.currentTime ?? 0) * 1000;
    const start = track.sentences[first]!.start;
    const end = track.sentences[last]!.end;
    return end >= now - 5000 && start <= now + PRIORITY_AHEAD_MS ? 'high' : 'low';
  }

  private reprioritize(): void {
    const track = this.track;
    if (!track) return;
    for (const [batchId, range] of track.batches) {
      if (range.closed) continue;
      const priority = this.priorityOf(track, range.first, range.last);
      if (priority === range.priority) continue;
      range.priority = priority;
      this.deps.reprioritize(batchId, priority);
    }
  }

  private resetTrack(): void {
    this.generation++;
    this.track = null;
    this.clearTimeout();
    this.detach();
  }

  private armTimeout(): void {
    this.clearTimeout();
    this.trackTimer = setTimeout(() => {
      this.trackTimer = null;
      if (this.active && this.stateValue === 'waiting') {
        this.fail('Плеер не загрузил субтитры. Включите субтитры (CC) в плеере или обновите страницу.');
      }
    }, TRACK_TIMEOUT_MS);
  }

  private clearTimeout(): void {
    if (this.trackTimer !== null) clearTimeout(this.trackTimer);
    this.trackTimer = null;
  }

  private setState(state: SubtitleState): void {
    this.stateValue = state;
    if (state !== 'error') this.errorText = null;
  }

  private fail(error: string): void {
    this.clearTimeout();
    this.stateValue = 'error';
    this.errorText = error;
  }

  // ---------- Показ ----------

  private attach(): void {
    const player = findPlayer(this.win.document);
    if (!player) return;
    this.video = findVideo(player);
    this.overlay = new SubtitleOverlay(player);
    this.overlay.setShowOriginal(this.options?.showOriginal ?? true);
    this.overlay.setScale((this.options?.scale ?? 100) / 100);
    hideNativeCaptions(player, true);
    for (const type of ['timeupdate', 'seeked', 'pause']) this.video?.addEventListener(type, this.onTime);
    this.video?.addEventListener('seeked', this.onSeek);
    this.video?.addEventListener('play', this.onPlay);
    if (this.video && !this.video.paused) this.onPlay();
  }

  private detach(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    for (const type of ['timeupdate', 'seeked', 'pause']) this.video?.removeEventListener(type, this.onTime);
    this.video?.removeEventListener('seeked', this.onSeek);
    this.video?.removeEventListener('play', this.onPlay);
    this.video = null;
    this.overlay?.destroy();
    this.overlay = null;
    const player = findPlayer(this.win.document);
    if (player) hideNativeCaptions(player, false);
  }

  private readonly onTime = (): void => this.render();
  private readonly onSeek = (): void => this.reprioritize();

  /** Во время воспроизведения — каждый кадр (timeupdate приходит лишь ~4 раза в секунду). */
  private readonly onPlay = (): void => {
    if (this.frame !== null) return;
    const tick = (): void => {
      this.render();
      this.frame = this.video && !this.video.paused ? requestAnimationFrame(tick) : null;
    };
    this.frame = requestAnimationFrame(tick);
  };

  private render(): void {
    const track = this.track;
    if (!track || !this.overlay || !this.video) return;
    const index = sentenceAt(track.sentences, this.video.currentTime * 1000);
    if (index < 0) this.overlay.show(null, null);
    else this.overlay.show(track.sentences[index]!.text, track.translations[index] ?? null);
  }
}
