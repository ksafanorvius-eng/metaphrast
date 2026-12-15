/**
 * Content script: собирает блоки, отправляет пачки в service worker, вставляет переводы.
 * О сервере модели ничего не знает. Внедряется по запросу через chrome.scripting.executeScript.
 *
 * Переводится вся страница: блоки в зоне видимости (экран + один экран вниз) идут с высоким
 * приоритетом, остальные — с низким. При прокрутке приоритет ещё не начатых пачек меняется.
 * Пока перевод включён, новые блоки (ленты, SPA) находит MutationObserver и переводит сам;
 * блок, который сайт перерисовал, переводится заново — обычно прямо из кэша.
 *
 * ROADMAP шаг 4: перевод абзаца при наведении с зажатой клавишей (тогда скрипт загружается на всех
 * страницах заранее и до первого перевода только слушает клавишу) и перевод текста в поле ввода.
 */
import { HeightFixer } from './height-fixer';
import { LearnMode } from './learn-mode';
import { RubyMode } from './ruby';
import {
  PartsAssembler,
  UNKNOWN_LANG,
  getLanguage,
  hasLetters,
  isAlreadyInLanguage,
  isChinese,
  makeBatches,
  normalizeLangCode,
  pickBackground,
  refineCyrillicLang,
  stripMarkers,
  type BatchItem,
} from '@lm-translate/core';
import { BlockOrder } from './block-order';
import { collectBlocks, findBlockAt, isExcluded, previousBlockTexts, unwrapRun, wrapRun } from './collector';
import { HoverTranslator } from './hover';
import {
  deepActiveElement,
  editableField,
  isUnchanged,
  joinLines,
  readField,
  replaceFieldText,
  splitLines,
  type EditableField,
  type FieldText,
} from './input-translate';
import { Toast } from './toast';
import { countYoutubeEmbeds, findPlayer, pageVideoId } from '../youtube/player';
import { scaleKeyDirection } from '../youtube/scale-keys';
import { YoutubeSubtitles, type SubtitleDeps, type SubtitleOptions } from '../youtube/subtitles';
import { DomWatcher, ViewportWatcher, analyzeMutations, isNearViewport, type VisibilityChange } from './observers';
import { ID_ATTR, Renderer } from './renderer';
import { SelectionCard } from './selection-card';
import { pageBlocks, readCount, selectionFocus, visibleIndices } from './page-context';
import { segment } from './segmenter';
import {
  PORT_NAME,
  type ContentCommand,
  type ContentToWorker,
  type PageContext,
  type PageText,
  type Priority,
  type SetupMessage,
  type RubyResultMessage,
  type WorkerToContent,
} from '../shared/messages';
import {
  CARD_SCALE,
  DEFAULT_SETTINGS,
  RUBY_SCALE,
  SUBTITLE_SCALE,
  clampScale,
  isDisplayMode,
  isHoverKey,
  stepScale,
  type DisplayMode,
} from '../shared/settings';
import type { TranslationProgress } from '../shared/types';
import { WorkTimer } from './work-timer';

const LOG = '[lm-translate]';
const LANG_SAMPLE_CHARS = 2000;
/** Сколько раз переводить заново блок, который сайт снова и снова перерисовывает. */
const MAX_RETRANSLATIONS = 5;
/** Ограничение на «Перевести выделенное». */
const MAX_SELECTION_CHARS = 20_000;
/** Сколько блоков перед пачкой просматривать в поисках 1–2 абзацев для контекста (короткие пропускаются). */
const CONTEXT_LOOKBACK = 8;

/** Язык текста через chrome.i18n.detectLanguage; UNKNOWN_LANG, если определить не удалось. */
async function detectTextLanguage(sample: string): Promise<string> {
  if (!sample.trim()) return UNKNOWN_LANG;
  try {
    const result = await chrome.i18n.detectLanguage(sample.slice(0, LANG_SAMPLE_CHARS));
    const best = [...result.languages].sort((a, b) => b.percentage - a.percentage)[0];
    return refineCyrillicLang(normalizeLangCode(best?.language), sample);
  } catch (err) {
    console.warn(LOG, 'Не удалось определить язык:', err);
    return refineCyrillicLang(UNKNOWN_LANG, sample);
  }
}

/** Язык страницы: `<html lang>`, затем chrome.i18n.detectLanguage по выборке текста. */
async function detectPageLanguage(sample: string): Promise<string> {
  const declared = normalizeLangCode(document.documentElement.lang);
  if (declared !== UNKNOWN_LANG) return refineCyrillicLang(declared, sample); // lang="ru" над казахским текстом
  return detectTextLanguage(sample);
}

function rangeOf(nodes: readonly Node[]): Range {
  const range = document.createRange();
  range.setStartBefore(nodes[0]!);
  range.setEndAfter(nodes[nodes.length - 1]!);
  return range;
}

/** Части переводов склеиваются пробелом; для китайского и японского — без пробела. */
function joinerFor(lang: string): string {
  return isChinese(lang) || lang === 'ja' ? '' : ' ';
}

interface BatchState {
  /** Всё содержимое пачки — чтобы после перезапуска service worker отправить недополученное заново. */
  items: BatchItem[];
  received: Set<string>;
  blockIds: Set<string>;
  priority: Priority;
  sourceLang: string;
  targetLang: string;
  /** Предыдущие абзацы страницы для модели; нет — контекст выключен. */
  background?: string;
  /** Пачка перевода выделенного: номер задания (SelectionJob.seq). */
  selection?: number;
  /** Пачка перевода поля ввода: номер задания (InputJob.seq). */
  input?: number;
  /** Пачка предложений субтитров YouTube. */
  subtitles?: true;
}

/** Перевод текста в поле ввода: строки поля и их переводы по мере готовности. */
interface InputJob {
  seq: number;
  field: EditableField;
  read: FieldText;
  lines: string[];
  /** Отступ в начале строки: переводится текст без него, отступ возвращается на место. */
  indents: Map<number, string>;
  translated: Map<number, string>;
  assembler: PartsAssembler;
  batchIds: Set<string>;
  error: string | null;
}

/** Сколько ждать ответа service worker на setup (перевод при наведении). */
const SETUP_TIMEOUT_MS = 15_000;

/** «Перевести выделенное»: абзацы выделения и их переводы по мере готовности. */
interface SelectionJob {
  seq: number;
  assembler: PartsAssembler;
  translations: (string | null)[];
  batchIds: Set<string>;
  error: string | null;
}

/** Сколько раз подряд переподключаться, если порт рвётся, не успев ничего передать. */
const MAX_RECONNECTS = 3;

function main(): void {
  // Перевод длиннее оригинала: блоки фиксированной высоты подстраиваются (news.cn).
  const renderer = new Renderer(new HeightFixer());
  renderer.setLabelHints(DEFAULT_SETTINGS.labelHints);
  /** Взятые блоки в порядке документа — для контекста пачек. */
  const order = new BlockOrder();
  let assembler = new PartsAssembler();
  /** Пачки, отправленные в service worker и ещё не завершённые. */
  const batches = new Map<string, BatchState>();
  const batchesOfBlock = new Map<string, Set<string>>();
  /** Блоки в зоне приоритета по данным IntersectionObserver. */
  const nearBlocks = new Set<string>();
  let watcher = new ViewportWatcher(onVisibility);
  const dom = new DomWatcher(document.body, onDomChange);
  /** Сколько раз сайт перерисовывал блок; после MAX_RETRANSLATIONS блок больше не трогаем. */
  const retranslations = new WeakMap<Element, number>();
  const unstable = new WeakSet<Element>();
  const card = new SelectionCard();
  let selectionJob: SelectionJob | null = null;
  let selectionSeq = 0;
  let port: chrome.runtime.Port | null = null;
  let targetLang: string | null = null;
  let sourceLang: string | null = null;
  let maxBatchTokens = 2000;
  /** Передавать с пачкой предыдущие абзацы (настройка «Учитывать предыдущие абзацы»). */
  let useContext = false;
  let lastError: string | null = null;
  let batchCounter = 0;
  let reconnects = 0;
  /** Перевод включён: новые блоки на странице переводятся сами. «Стоп» и «Показать оригинал» выключают. */
  let active = false;

  card.onClose = () => (selectionJob = null);
  const toast = new Toast();
  let inputJob: InputJob | null = null;
  let inputSeq = 0;
  /** Блоки, переведённые наведением (перевод под абзацем; убирается новым нажатием клавиши). */
  const hoverIds = new Set<string>();
  /** Целевой язык из настроек — для быстрой проверки блока под курсором до запроса к service worker. */
  let settingsTargetLang: string | null = null;
  let setupWaiters: ((message: SetupMessage) => void)[] = [];
  const hover = new HoverTranslator({
    translate: (target) => void hoverTranslate(target).catch((err: unknown) => console.error(LOG, err)),
    toggleOff: hoverToggleOff,
  });

  const timer = new WorkTimer();

  // ---------- Режим изучения (ROADMAP шаг 7) ----------

  const learn = new LearnMode({
    post: (message) => post(message),
    language: (text) => detectTextLanguage(text),
    pageLang: () => sourceLang ?? normalizeLangCode(document.documentElement.lang),
  });
  // Фуригана и пиньинь (часть В): чтения — из service worker, свои изменения DOM — мимо наблюдателя перевода.
  const ruby = new RubyMode({
    request: async (lang, locale, texts) => {
      const reply = await askWorker<RubyResultMessage>((requestId) => ({ type: 'ruby-request', requestId, lang, locale, texts }));
      if (!reply.spans) throw new Error(reply.error ?? 'Чтения не получены.');
      return reply.spans;
    },
    quiet: (fn) => dom.quiet(fn),
    pageLang: () => sourceLang ?? normalizeLangCode(document.documentElement.lang),
  });

  // Выключили крестиком на странице: наведение по Alt снова работает.
  learn.onToggle = () => void applyHoverSettings().catch((err: unknown) => console.warn(LOG, 'Настройки наведения:', err));

  const progress = (): TranslationProgress => ({
    ...renderer.stats(),
    showingOriginal: renderer.showingOriginal,
    lastError,
    elapsedMs: timer.elapsed(performance.now()),
    stopped: timer.stopped,
    learning: learn.enabled,
    ruby: ruby.status(),
    videoFrames: window === window.top ? countYoutubeEmbeds() : 0,
    subtitles: youtube?.status() ?? {
      available: findPlayer() !== null,
      state: 'idle',
      videoId: null,
      total: 0,
      done: 0,
      error: null,
    },
  });

  /** Таймер идёт, пока в работе есть пачки страницы (выделенное, поле ввода и субтитры не считаются). */
  function tickTimer(): void {
    const busy = [...batches.values()].some((state) => isPageBatch(state));
    timer.update(busy, performance.now());
  }

  function isPageBatch(state: BatchState): boolean {
    return state.selection === undefined && state.input === undefined && state.subtitles === undefined;
  }

  // ---------- Субтитры YouTube (ROADMAP шаг 5) ----------

  let youtube: YoutubeSubtitles | null = null;
  let requestCounter = 0;
  /** Ответы service worker на запросы субтитров (кэш по видео, внедрение перехвата). */
  const pendingReplies = new Map<number, (message: WorkerToContent) => void>();

  function askWorker<T extends WorkerToContent>(build: (requestId: number) => ContentToWorker): Promise<T> {
    return new Promise((resolve, reject) => {
      const requestId = ++requestCounter;
      const timer = setTimeout(() => {
        pendingReplies.delete(requestId);
        reject(new Error('Расширение не ответило.'));
      }, SETUP_TIMEOUT_MS);
      pendingReplies.set(requestId, (message) => {
        clearTimeout(timer);
        resolve(message as T);
      });
      try {
        post(build(requestId));
      } catch (err) {
        clearTimeout(timer);
        pendingReplies.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  const subtitleDeps: SubtitleDeps = {
    sendBatch(items, lang, target, priority, background) {
      const batchId = `b${++batchCounter}`;
      addBatch(batchId, {
        items,
        received: new Set(),
        blockIds: new Set(),
        priority,
        sourceLang: lang,
        targetLang: target,
        subtitles: true,
        ...(background !== undefined ? { background } : {}),
      });
      return batchId;
    },
    reprioritize(batchId, priority) {
      const state = batches.get(batchId);
      if (!state || state.priority === priority) return;
      state.priority = priority;
      if (port) post({ type: 'reprioritize', batchId, priority });
    },
    async cacheGet(signature, target) {
      try {
        const reply = await askWorker<Extract<WorkerToContent, { type: 'subs-cache' }>>((requestId) => ({
          type: 'subs-cache-get',
          requestId,
          signature,
          targetLang: target,
        }));
        return reply.translations;
      } catch {
        return null;
      }
    },
    cachePut(signature, target, translations) {
      try {
        post({ type: 'subs-cache-put', signature, targetLang: target, translations });
      } catch (err) {
        console.warn(LOG, 'Не удалось сохранить перевод субтитров:', err);
      }
    },
    async injectHook() {
      const reply = await askWorker<Extract<WorkerToContent, { type: 'hook-injected' }>>((requestId) => ({ type: 'inject-hook', requestId }));
      if (reply.error) throw new Error(reply.error);
    },
    detectLanguage: (text) => detectTextLanguage(text),
    async fetchText(url) {
      const response = await fetch(url, { credentials: 'include' });
      return response.text();
    },
  };

  function subtitlesController(): YoutubeSubtitles {
    youtube ??= new YoutubeSubtitles(subtitleDeps);
    return youtube;
  }

  /** Автоперевод субтитров и переход к другому видео: настройки берутся у service worker (setup). */
  async function startSubtitlesFromSettings(): Promise<void> {
    const setup = await requestSetup();
    if (setup.error) {
      console.warn(LOG, 'Субтитры:', setup.error);
      return;
    }
    const stored = await chrome.storage.sync.get(['youtubeShowOriginal', 'subtitleScale']);
    await subtitlesController().start({
      targetLang: setup.targetLang,
      maxBatchTokens: setup.maxBatchTokens,
      useContext: setup.useContext,
      showOriginal: stored['youtubeShowOriginal'] !== false,
      scale: clampScale(stored['subtitleScale'], SUBTITLE_SCALE),
    });
  }

  /** «+» и «−», пока показан перевод субтитров: размер текста. YouTube эти нажатия не получает. */
  function onScaleKey(event: KeyboardEvent): void {
    if (!youtube?.isShowing) return;
    const direction = scaleKeyDirection(event);
    if (direction === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const scale = stepScale(youtube.scale, direction, SUBTITLE_SCALE);
    youtube.setScale(scale, true);
    void chrome.storage.sync.set({ subtitleScale: scale }).catch((err: unknown) => console.warn(LOG, 'Размер субтитров:', err));
  }

  /** Страница видео: автоперевод субтитров включён в настройках или перевод уже идёт (переход к следующему видео). */
  async function maybeAutoSubtitles(): Promise<void> {
    if (!findPlayer() || pageVideoId() === null) return;
    const stored = await chrome.storage.sync.get('youtubeAuto');
    if (stored['youtubeAuto'] === true || youtube?.isActive) await startSubtitlesFromSettings();
  }

  function post(message: ContentToWorker): void {
    getPort().postMessage(message);
  }

  // ---------- Приоритеты ----------

  function onVisibility(changes: VisibilityChange[]): void {
    const touched = new Set<string>();
    for (const { el, near } of changes) {
      const id = el.getAttribute(ID_ATTR);
      if (!id) continue;
      if (near) nearBlocks.add(id);
      else nearBlocks.delete(id);
      for (const batchId of batchesOfBlock.get(id) ?? []) touched.add(batchId);
    }
    for (const batchId of touched) {
      const state = batches.get(batchId);
      if (!state) continue;
      const wanted: Priority = [...state.blockIds].some((id) => nearBlocks.has(id)) ? 'high' : 'low';
      if (wanted === state.priority) continue;
      state.priority = wanted;
      if (port) post({ type: 'reprioritize', batchId, priority: wanted });
    }
  }

  // ---------- Поиск блоков ----------

  /**
   * Находит новые блоки в корнях и берёт их под управление.
   * Сначала геометрия всех блоков (одно чтение раскладки), потом изменения DOM.
   */
  function collectNew(roots: readonly Element[], includeRoot: boolean): { near: BatchItem[]; far: BatchItem[] } {
    const near: BatchItem[] = [];
    const far: BatchItem[] = [];
    const found = roots
      .flatMap((root) => collectBlocks(root, { targetLang: targetLang!, includeRoot }))
      .filter((block) => !unstable.has(block.el))
      .map((block) => ({ ...block, near: isNearViewport(block.run ? rangeOf(block.run) : block.el) }));
    dom.quiet(() => {
      for (const block of found) {
        // Прогон текста в смешанном элементе (ячейка с текстом и абзацем) — оборачиваем, чтобы было что заменять.
        const el = block.run ? wrapRun(block.run) : block.el;
        const seg = segment(el);
        if (!hasLetters(stripMarkers(seg.text))) continue;
        const id = renderer.register(el, seg);
        order.add(id, el);
        watcher.observe(el);
        (block.near ? near : far).push(...assembler.split(id, seg.text, maxBatchTokens));
      }
    });
    return { near, far };
  }

  /** Отправляет найденное: видимое — с высоким приоритетом. */
  async function queueItems(near: BatchItem[], far: BatchItem[]): Promise<void> {
    if (near.length === 0 && far.length === 0) return;
    sourceLang ??= await detectPageLanguage(
      [...near, ...far]
        .slice(0, 50)
        .map((item) => stripMarkers(item.text))
        .join('\n'),
    );
    // Пока определяли язык, перевод могли остановить; блоки остаются в очереди до следующего «Перевести».
    if (!active) return;
    sendItems(near, 'high');
    sendItems(far, 'low');
  }

  /** Перестаёт вести блок (сайт его изменил или удалил). */
  function untrack(id: string): void {
    const el = renderer.getElement(id);
    if (el) watcher.unobserve(el);
    order.remove(id);
    nearBlocks.delete(id);
    assembler.forget(id);
    for (const batchId of batchesOfBlock.get(id) ?? []) batches.get(batchId)?.blockIds.delete(id);
    batchesOfBlock.delete(id);
  }

  // ---------- Изменения страницы (MutationObserver) ----------

  function blockOf(el: Element): Element | null {
    const block = el.closest(`[${ID_ATTR}]`);
    return block && renderer.has(block.getAttribute(ID_ATTR)!) ? block : null;
  }

  function onDomChange(records: MutationRecord[]): void {
    if (targetLang === null) return;
    const { changed, roots } = analyzeMutations(records, blockOf, isExcluded);
    const again: Element[] = [];
    dom.quiet(() => {
      // Сайт перерисовал взятый блок: забываем его и ищем блоки в нём заново.
      for (const block of changed) {
        const id = block.getAttribute(ID_ATTR);
        if (!id) continue;
        untrack(id);
        const root = renderer.forget(id);
        if (!root) continue;
        const count = (retranslations.get(root) ?? 0) + 1;
        retranslations.set(root, count);
        if (count > MAX_RETRANSLATIONS) {
          unstable.add(root);
          console.info(LOG, 'Сайт всё время перерисовывает блок, больше его не перевожу:', root);
        } else {
          again.push(root);
        }
      }
      for (const id of renderer.dropDetached()) untrack(id);
    });
    if (!active) return;

    const candidates = [...roots, ...again].filter((el) => el.isConnected && !blockOf(el) && !isExcluded(el));
    const unique = candidates.filter((el) => !candidates.some((other) => other !== el && other.contains(el)));
    if (unique.length === 0) return;
    const { near, far } = collectNew(unique, true);
    queueItems(near, far).catch((err: unknown) => console.error(LOG, err));
  }

  // ---------- Пачки ----------

  function addBatch(batchId: string, state: BatchState): void {
    batches.set(batchId, state);
    tickTimer();
    post({
      type: 'translate-batch',
      batchId,
      priority: state.priority,
      items: state.items,
      sourceLang: state.sourceLang,
      targetLang: state.targetLang,
      ...(state.background !== undefined ? { background: state.background } : {}),
    });
  }

  /**
   * Контекст пачки: исходный текст блоков, стоящих на странице перед её первым блоком, а для
   * продолжения длинного блока — ещё и его предыдущие части (они стоят в items раньше пачки).
   */
  function backgroundFor(items: readonly BatchItem[], start: number): string {
    const first = items[start];
    if (!first) return '';
    const blockId = assembler.blockIdOf(first.id);
    const previous = order.before(blockId, CONTEXT_LOOKBACK).map((id) => renderer.getSegment(id)?.text ?? '');
    for (const item of items.slice(0, start)) if (assembler.blockIdOf(item.id) === blockId) previous.push(item.text);
    return pickBackground(previous);
  }

  /**
   * Пачки из частей блоков. fixed — язык и контекст заданы заранее (перевод при наведении: язык
   * абзаца определяется отдельно, контекст ищется в DOM, а не среди взятых блоков).
   */
  function sendItems(items: BatchItem[], priority: Priority, fixed?: { sourceLang: string; background?: string }): void {
    if (items.length === 0) return;
    let offset = 0;
    for (const batch of makeBatches(items, maxBatchTokens)) {
      const background = fixed ? (offset === 0 ? fixed.background : backgroundFor(items, offset)) : useContext ? backgroundFor(items, offset) : undefined;
      offset += batch.length;
      const batchId = `b${++batchCounter}`;
      const blockIds = new Set(batch.map((item) => assembler.blockIdOf(item.id)));
      for (const blockId of blockIds) {
        renderer.markPending(blockId);
        let set = batchesOfBlock.get(blockId);
        if (!set) batchesOfBlock.set(blockId, (set = new Set()));
        set.add(batchId);
      }
      addBatch(batchId, {
        items: batch,
        received: new Set(),
        blockIds,
        priority,
        sourceLang: fixed?.sourceLang ?? sourceLang ?? UNKNOWN_LANG,
        targetLang: targetLang!,
        ...(background !== undefined ? { background } : {}),
      });
    }
  }

  function acceptItem(itemId: string, text: string, plain: boolean): void {
    const block = assembler.accept(itemId, text, plain);
    if (block) dom.quiet(() => renderer.applyTranslation(block.blockId, block.text, block.plain));
  }

  /** Закрывает пачку: блоки, перевод которых не пришёл, считаются неудачными. */
  function closeBatch(batchId: string, error?: string): void {
    const state = batches.get(batchId);
    if (!state) return;
    batches.delete(batchId);
    if (state.selection !== undefined) {
      closeSelectionBatch(batchId, state, error);
      return;
    }
    if (state.input !== undefined) {
      closeInputBatch(batchId, state, error);
      return;
    }
    if (state.subtitles) {
      youtube?.onBatchClosed(batchId, error);
      return;
    }
    for (const item of state.items) {
      if (!state.received.has(item.id)) renderer.markFailed(assembler.fail(item.id));
    }
    for (const blockId of state.blockIds) batchesOfBlock.get(blockId)?.delete(batchId);
    if (error) lastError = error;
    tickTimer();
  }

  function failAll(error: string): void {
    for (const batchId of [...batches.keys()]) closeBatch(batchId, error);
  }

  /** Недополученные блоки каждой пачки — снова в service worker (после его перезапуска). */
  function resendUnfinished(): void {
    try {
      for (const [batchId, state] of [...batches]) {
        const rest = state.items.filter((item) => !state.received.has(item.id));
        if (rest.length === 0) {
          closeBatch(batchId);
          continue;
        }
        post({
          type: 'translate-batch',
          batchId,
          priority: state.priority,
          items: rest,
          sourceLang: state.sourceLang,
          targetLang: state.targetLang,
          ...(state.background !== undefined ? { background: state.background } : {}),
        });
      }
    } catch (err) {
      console.warn(LOG, 'Не удалось переподключиться:', err);
      failAll('Расширение перезагружено или отключено. Обновите страницу.');
    }
  }

  /**
   * Порт рвётся, когда Chrome останавливает service worker (простой, принудительная остановка).
   * Состояние пачек хранится здесь, поэтому переподключаемся и отправляем незавершённое заново.
   */
  function onPortDisconnect(): void {
    void chrome.runtime.lastError; // bfcache или перезапуск service worker — см. service worker
    port = null;
    learn.onDisconnect();
    // Ответа на setup уже не будет: наведение покажет ошибку, следующее нажатие переподключится.
    const waiters = setupWaiters;
    setupWaiters = [];
    for (const resolve of waiters) {
      resolve({ type: 'setup', targetLang: '', maxBatchTokens: 0, useContext: false, error: 'Соединение с расширением прервано, попробуйте ещё раз.' });
    }
    if (batches.size === 0) return;
    if (!chrome.runtime?.id) {
      failAll('Расширение перезагружено. Обновите страницу.');
      return;
    }
    if (++reconnects > MAX_RECONNECTS) {
      reconnects = 0;
      failAll('Соединение с расширением всё время обрывается. Нажмите «Перевести» ещё раз.');
      return;
    }
    console.info(LOG, `Соединение с service worker прервано, переподключаюсь (попытка ${reconnects}).`);
    setTimeout(resendUnfinished, 200 * reconnects);
  }

  function onPortMessage(message: WorkerToContent): void {
    reconnects = 0;
    if (message.type === 'setup') {
      const waiters = setupWaiters;
      setupWaiters = [];
      for (const resolve of waiters) resolve(message);
      return;
    }
    if (message.type === 'learn-word' || message.type === 'learn-update' || message.type === 'learn-more') {
      learn.onMessage(message);
      return;
    }
    if (message.type === 'subs-cache' || message.type === 'hook-injected' || message.type === 'ruby-result') {
      pendingReplies.get(message.requestId)?.(message);
      pendingReplies.delete(message.requestId);
      return;
    }
    // Сообщения о пачках, забытых после «Стоп» или смены языка, игнорируем.
    const state = batches.get(message.batchId);
    if (!state) return;
    switch (message.type) {
      case 'batch-part':
        state.received.add(message.id);
        if (state.selection !== undefined) acceptSelectionPart(state.selection, message.id, message.text);
        else if (state.input !== undefined) acceptInputPart(state.input, message.id, message.text);
        else if (state.subtitles) youtube?.onPart(message.batchId, message.id, message.text);
        else acceptItem(message.id, message.text, message.plain);
        break;
      case 'batch-done':
        closeBatch(message.batchId);
        break;
      case 'batch-error':
        console.warn(LOG, message.error);
        closeBatch(message.batchId, message.error);
        break;
    }
  }

  function getPort(): chrome.runtime.Port {
    if (port) return port;
    const p = chrome.runtime.connect({ name: PORT_NAME });
    p.onMessage.addListener(onPortMessage);
    p.onDisconnect.addListener(onPortDisconnect);
    port = p;
    return p;
  }

  /** «Стоп»: отменяем пачки в service worker, неготовые блоки снова ждут команды «Перевести». */
  function stop(): void {
    active = false;
    timer.stop(performance.now());
    for (const state of batches.values()) {
      for (const item of state.items) {
        if (state.received.has(item.id) || !isPageBatch(state)) continue;
        const blockId = assembler.blockIdOf(item.id);
        assembler.forget(blockId);
        renderer.markQueued(blockId);
      }
    }
    batches.clear();
    batchesOfBlock.clear();
    if (inputJob) {
      inputJob = null;
      toast.hide();
    }
    youtube?.stop();
    if (selectionJob) {
      selectionJob.batchIds.clear();
      selectionJob.error = 'Перевод остановлен.';
      renderSelection(selectionJob);
    }
    if (port) post({ type: 'cancel' });
  }

  // ---------- Перевод выделенного ----------

  function renderSelection(job: SelectionJob): void {
    if (job !== selectionJob) return;
    const done = job.translations.filter((t) => t !== null).length;
    if (done === 0) {
      if (job.error) card.setError(job.error);
      else card.setWaiting('Перевожу…');
      return;
    }
    let text = job.translations.map((t) => t ?? '…').join('\n\n');
    if (job.error && done < job.translations.length) text += `\n\n(${job.error})`;
    card.setTranslation(text);
  }

  function acceptSelectionPart(seq: number, itemId: string, text: string): void {
    const job = selectionJob;
    if (!job || job.seq !== seq) return;
    const block = job.assembler.accept(itemId, text, false);
    if (!block) return;
    job.translations[Number(block.blockId.slice(1))] = stripMarkers(block.text);
    renderSelection(job);
  }

  function closeSelectionBatch(batchId: string, state: BatchState, error?: string): void {
    const job = selectionJob;
    if (!job || job.seq !== state.selection) return;
    job.batchIds.delete(batchId);
    const missing = state.items.some((item) => !state.received.has(item.id));
    if (error || missing) job.error = error ?? 'Модель не вернула перевод.';
    renderSelection(job);
  }

  async function translateSelection(newTargetLang: string, maxTokens: number, fallbackText?: string): Promise<void> {
    const selection = window.getSelection();
    let text = selection?.toString() ?? '';
    let rect: DOMRect | null = null;
    if (selection && selection.rangeCount > 0 && text.trim()) rect = selection.getRangeAt(0).getBoundingClientRect();
    if (!text.trim()) text = fallbackText ?? '';

    selectionJob = null;
    card.open(rect);
    const paragraphs = text
      .slice(0, MAX_SELECTION_CHARS)
      .split(/\n+/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter((p) => p !== '');
    if (paragraphs.length === 0) {
      card.setError('Выделите текст на странице.');
      return;
    }
    card.setWaiting('Перевожу…');

    const job: SelectionJob = {
      seq: ++selectionSeq,
      assembler: new PartsAssembler(joinerFor(newTargetLang)),
      translations: paragraphs.map(() => null),
      batchIds: new Set(),
      error: null,
    };
    selectionJob = job;
    const lang = await detectTextLanguage(paragraphs.join('\n'));
    if (selectionJob !== job) return; // карточку закрыли или открыли новую
    const items = paragraphs.flatMap((p, i) => job.assembler.split(`s${i}`, p, maxTokens));
    for (const batch of makeBatches(items, maxTokens)) {
      const batchId = `b${++batchCounter}`;
      addBatch(batchId, {
        items: batch,
        received: new Set(),
        blockIds: new Set(),
        priority: 'high',
        sourceLang: lang,
        targetLang: newTargetLang,
        selection: job.seq,
      });
      job.batchIds.add(batchId);
    }
  }

  // ---------- Команды ----------

  function resetAll(): void {
    dom.quiet(() => renderer.reset());
    order.clear();
    batches.clear();
    batchesOfBlock.clear();
    nearBlocks.clear();
    watcher.disconnect();
    watcher = new ViewportWatcher(onVisibility);
  }

  async function start(newTargetLang: string, newMaxBatchTokens: number, mode: DisplayMode, withContext: boolean): Promise<void> {
    const langChanged = targetLang !== null && targetLang !== newTargetLang;
    useContext = withContext;
    if (langChanged) resetAll(); // старые переводы не годятся
    if (targetLang !== newTargetLang) assembler = new PartsAssembler(joinerFor(newTargetLang));
    targetLang = newTargetLang;
    maxBatchTokens = newMaxBatchTokens;
    lastError = null;
    dom.quiet(() => {
      renderer.setMode(mode);
      renderer.showTranslation();
    });
    active = true;
    dom.start();

    const near: BatchItem[] = [];
    const far: BatchItem[] = [];

    // Неудачные и остановленные блоки — ещё одна попытка.
    for (const id of renderer.unsentIds()) {
      const el = renderer.getElement(id);
      const seg = renderer.getSegment(id);
      if (!el || !seg) continue;
      assembler.forget(id);
      (isNearViewport(el) ? near : far).push(...assembler.split(id, seg.text, maxBatchTokens));
    }

    const found = collectNew([document.body], false);
    near.push(...found.near);
    far.push(...found.far);
    // Таймер — от нажатия «Перевести». После «Стоп» продолжаем отсчёт; если переводить нечего
    // (всё уже переведено, «Показать перевод») — оставляем прежний итог.
    if (near.length > 0 || far.length > 0) {
      if (timer.stopped && !langChanged) timer.update(true, performance.now());
      else timer.reset(performance.now());
    }
    try {
      await queueItems(near, far);
    } finally {
      tickTimer();
    }
  }

  // ---------- Перевод при наведении ----------

  /** Целевой язык, размер пачки и контекст знает только service worker (предел пачки зависит от модели). */
  function requestSetup(): Promise<SetupMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Расширение не ответило.')), SETUP_TIMEOUT_MS);
      setupWaiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
      try {
        post({ type: 'setup' });
      } catch (err) {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function anchorOf(target: Node): Element | null {
    return target.nodeType === Node.ELEMENT_NODE ? (target as Element) : target.parentElement;
  }

  /** Исходный текст уже взятого блока (на странице может стоять перевод). */
  function sourceTextOf(el: Element): string | null {
    const id = el.getAttribute(ID_ATTR);
    return id ? (renderer.getSegment(id)?.text ?? null) : null;
  }

  async function hoverTranslate(target: Node): Promise<void> {
    // Сначала дёшево: есть ли под курсором переводимый блок (язык — из настроек).
    if (!target.isConnected || !findBlockAt(target, { targetLang: targetLang ?? settingsTargetLang ?? 'ru' })) return;
    let setup: SetupMessage;
    try {
      setup = await requestSetup();
    } catch (err) {
      toast.show(anchorOf(target), `Перевод недоступен: ${String(err)}`, { error: true, hideAfterMs: 4000 });
      return;
    }
    if (setup.error) {
      toast.show(anchorOf(target), setup.error, { error: true, hideAfterMs: 4000 });
      return;
    }
    if (targetLang !== null && targetLang !== setup.targetLang) resetAll(); // старые переводы не годятся
    if (targetLang !== setup.targetLang) assembler = new PartsAssembler(joinerFor(setup.targetLang));
    targetLang = setup.targetLang;
    maxBatchTokens = setup.maxBatchTokens;
    lastError = null;

    const block = target.isConnected ? findBlockAt(target, { targetLang }) : null;
    if (!block) return;
    let id: string | null = null;
    let el: HTMLElement | null = null;
    dom.quiet(() => {
      const blockEl = block.run ? wrapRun(block.run) : block.el;
      const seg = segment(blockEl);
      if (!hasLetters(stripMarkers(seg.text))) {
        if (block.run) unwrapRun(blockEl);
        return;
      }
      el = blockEl;
      id = renderer.register(blockEl, seg, { dual: true });
      order.add(id, blockEl);
      renderer.markPending(id);
    });
    if (id === null || el === null) return;
    const blockId: string = id;
    hoverIds.add(blockId);
    const text = renderer.getSegment(blockId)!.text;
    const background = setup.useContext ? pickBackground(previousBlockTexts(el, CONTEXT_LOOKBACK, sourceTextOf)) : undefined;
    // Язык абзаца — свой: наведением обычно переводят иностранный абзац на странице на родном языке.
    const lang = await detectTextLanguage(stripMarkers(text));
    if (!hoverIds.has(blockId)) return; // перевод убрали, пока определяли язык
    sendItems(assembler.split(blockId, text, maxBatchTokens), 'high', { sourceLang: lang, background });
  }

  /** Новое нажатие клавиши над абзацем, переведённым наведением, убирает его перевод. */
  function hoverToggleOff(target: Node): boolean {
    const id = renderer.idAt(target);
    if (id === null || !hoverIds.has(id)) return false;
    hoverIds.delete(id);
    untrack(id);
    dom.quiet(() => renderer.forget(id));
    return true;
  }

  /** Наведение включается настройками; content script следит за ними сам. */
  async function applyHoverSettings(): Promise<void> {
    const stored = await chrome.storage.sync.get(['hoverEnabled', 'hoverKey', 'targetLang']);
    settingsTargetLang = typeof stored['targetLang'] === 'string' ? stored['targetLang'] : null;
    const key = isHoverKey(stored['hoverKey']) ? stored['hoverKey'] : 'Alt';
    // В режиме изучения Alt+клик разбирает слово в ссылке: наведение по Alt мешало бы ему.
    hover.setKey(stored['hoverEnabled'] === true && !(learn.enabled && key === 'Alt') ? key : null);
  }

  // ---------- Перевод поля ввода ----------

  async function translateInput(newTargetLang: string, maxTokens: number): Promise<void> {
    if (inputJob) {
      // Повторное нажатие во время перевода — отмена (ответ модели будет проигнорирован).
      const anchor = inputJob.field.el;
      inputJob = null;
      toast.show(anchor, 'Перевод отменён', { hideAfterMs: 2000 });
      return;
    }
    const active = deepActiveElement(document);
    const field = editableField(active);
    if (!field) {
      toast.show(active, 'Поставьте курсор в поле ввода', { error: true, hideAfterMs: 2500 });
      return;
    }
    const read = readField(field);
    const lines = splitLines(read.text);
    const work = lines.flatMap((line, i) => (hasLetters(line) ? [i] : []));
    const langName = (getLanguage(newTargetLang)?.ruName ?? newTargetLang).toLowerCase();
    if (work.length === 0) {
      toast.show(field.el, 'В поле нет текста для перевода', { hideAfterMs: 2500 });
      return;
    }
    const job: InputJob = {
      seq: ++inputSeq,
      field,
      read,
      lines,
      indents: new Map(),
      translated: new Map(),
      assembler: new PartsAssembler(joinerFor(newTargetLang)),
      batchIds: new Set(),
      error: null,
    };
    inputJob = job;
    toast.show(field.el, `Перевожу на ${langName}…`);
    const lang = await detectTextLanguage(read.text);
    if (inputJob !== job) return;
    if (alreadyIn(read.text, lang, newTargetLang)) {
      inputJob = null;
      toast.show(field.el, `Текст уже на этом языке: ${langName}`, { hideAfterMs: 2500 });
      return;
    }
    const items = work.flatMap((i) => {
      const line = lines[i]!;
      const indent = /^\s*/.exec(line)![0];
      job.indents.set(i, indent);
      return job.assembler.split(`i${i}`, line.trim(), maxTokens);
    });
    for (const batch of makeBatches(items, maxTokens)) {
      const batchId = `b${++batchCounter}`;
      job.batchIds.add(batchId);
      addBatch(batchId, {
        items: batch,
        received: new Set(),
        blockIds: new Set(),
        priority: 'high',
        sourceLang: lang,
        targetLang: newTargetLang,
        input: job.seq,
      });
    }
  }

  /**
   * Текст уже на целевом языке? Для русского и казахского — по буквам, как при переводе страницы:
   * короткий русский текст («Добрый день») детектор языка бывает принимает за казахский.
   */
  function alreadyIn(text: string, detected: string, target: string): boolean {
    if (target === 'ru' || target === 'kk') return isAlreadyInLanguage(text, target);
    return detected === target;
  }

  function acceptInputPart(seq: number, itemId: string, text: string): void {
    const job = inputJob;
    if (!job || job.seq !== seq) return;
    const block = job.assembler.accept(itemId, text, false);
    if (!block) return;
    const line = Number(block.blockId.slice(1));
    job.translated.set(line, (job.indents.get(line) ?? '') + stripMarkers(block.text));
  }

  function closeInputBatch(batchId: string, state: BatchState, error?: string): void {
    const job = inputJob;
    if (!job || job.seq !== state.input) return;
    job.batchIds.delete(batchId);
    if (error || state.items.some((item) => !state.received.has(item.id))) job.error = error ?? 'Модель не вернула перевод.';
    if (job.batchIds.size === 0) finishInput(job);
  }

  function finishInput(job: InputJob): void {
    inputJob = null;
    if (job.error) {
      toast.show(job.field.el, `Не удалось перевести: ${job.error}`, { error: true, hideAfterMs: 5000 });
      return;
    }
    const text = joinLines(job.lines, job.translated);
    if (!isUnchanged(job.field, job.read)) {
      // Пока шёл перевод, текст в поле изменили: не затираем, а показываем перевод для копирования.
      toast.hide();
      card.open(job.field.el.getBoundingClientRect());
      card.setTranslation(text);
      return;
    }
    toast.hide();
    replaceFieldText(job.field, job.read, text);
  }

  // ---------- Текст для поиска имён ----------

  /** Исходный текст страницы: взятые блоки по порядку, а если перевода ещё не было — найденные заново. */
  async function collectText(lang: string): Promise<PageText> {
    let paragraphs = order
      .all()
      .map((id) => renderer.getSegment(id)?.text ?? '')
      .filter((text) => hasLetters(text));
    if (paragraphs.length === 0) {
      paragraphs = collectBlocks(document.body, { targetLang: lang })
        .map((block) => (block.run ? block.run.map((n) => n.textContent ?? '').join('') : (block.el.textContent ?? '')))
        .map((text) => text.replace(/\s+/g, ' ').trim())
        .filter((text) => hasLetters(text));
    }
    const pageLang =
      sourceLang ??
      (await detectPageLanguage(
        paragraphs
          .slice(0, 50)
          .map((text) => stripMarkers(text))
          .join('\n'),
      ));
    return { url: location.href, sourceLang: pageLang, paragraphs };
  }

  // ---------- Текст для помощника (ROADMAP шаг 6) ----------

  async function collectContext(mode: 'page' | 'before-viewport' | 'selection'): Promise<PageContext> {
    const registered = order.all().flatMap((id) => {
      const el = renderer.getElement(id);
      const source = renderer.getSegment(id)?.text;
      return el && source ? [{ el, source }] : [];
    });
    let blocks = pageBlocks(document.body, registered);
    const height = window.innerHeight;
    let selection: PageContext['selection'];
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    if (mode === 'selection' && range && !range.collapsed) {
      const found = selectionFocus(blocks, range);
      const text = window.getSelection()!.toString().replace(/\s+/g, ' ').trim();
      if (text) selection = { text, focus: found?.focus ?? -1, offset: found?.offset ?? 0 };
    }
    if (mode === 'before-viewport') blocks = blocks.slice(0, readCount(blocks, height));
    const paragraphs = blocks.map((b) => b.text);
    const pageLang =
      sourceLang ?? (await detectPageLanguage(paragraphs.slice(0, 50).join('\n')).catch(() => UNKNOWN_LANG));
    return {
      url: location.href,
      title: document.title,
      sourceLang: pageLang,
      paragraphs,
      visible: visibleIndices(blocks, height),
      ...(selection ? { selection } : {}),
    };
  }

  function showOriginal(): void {
    active = false;
    dom.quiet(() => renderer.showOriginal());
  }

  // Режим отображения меняется в popup — применяем сразу, без повторного перевода.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const mode = changes['displayMode']?.newValue;
    if (isDisplayMode(mode)) dom.quiet(() => renderer.setMode(mode));
    if ('hoverEnabled' in changes || 'hoverKey' in changes || 'targetLang' in changes) void applyHoverSettings();
    if ('subtitleScale' in changes && youtube) {
      const scale = clampScale(changes['subtitleScale']!.newValue, SUBTITLE_SCALE);
      if (scale !== youtube.scale) youtube.setScale(scale, youtube.isShowing);
    }
    if ('rubyScale' in changes) ruby.setScale(clampScale(changes['rubyScale']!.newValue, RUBY_SCALE));
    if ('labelHints' in changes) applyLabelHints(changes['labelHints']!.newValue);
    if ('cardScale' in changes) {
      card.setScale(clampScale(changes['cardScale']!.newValue, CARD_SCALE));
      learn.card.setScale(clampScale(changes['cardScale']!.newValue, CARD_SCALE));
    }
  });
  function applyLabelHints(value: unknown): void {
    const on = typeof value === 'boolean' ? value : DEFAULT_SETTINGS.labelHints;
    dom.quiet(() => renderer.setLabelHints(on));
  }
  void chrome.storage.sync
    .get(['cardScale', 'labelHints'])
    .then((stored) => {
      card.setScale(clampScale(stored['cardScale'], CARD_SCALE));
      applyLabelHints(stored['labelHints']);
    })
    .catch((err: unknown) => console.warn(LOG, 'Размер карточки:', err));
  // Окно, фаза перехвата: раньше обработчиков YouTube.
  window.addEventListener('keydown', onScaleKey, true);
  void applyHoverSettings().catch((err: unknown) => console.warn(LOG, 'Настройки наведения:', err));
  // YouTube — SPA: переход к другому видео не перезагружает страницу.
  document.addEventListener('yt-navigate-finish', () => void maybeAutoSubtitles().catch((err: unknown) => console.warn(LOG, 'Субтитры:', err)));
  void maybeAutoSubtitles().catch((err: unknown) => console.warn(LOG, 'Субтитры:', err));

  chrome.runtime.onMessage.addListener((command: ContentCommand, _sender, sendResponse) => {
    switch (command.type) {
      case 'lmt-start':
        start(command.targetLang, command.maxBatchTokens, command.displayMode, command.useContext === true).then(
          () => sendResponse(progress()),
          (err: unknown) => {
            console.error(LOG, err);
            lastError = String(err);
            sendResponse(progress());
          },
        );
        return true;
      case 'lmt-translate-input':
        translateInput(command.targetLang, command.maxBatchTokens).then(
          () => sendResponse(progress()),
          (err: unknown) => {
            console.error(LOG, err);
            inputJob = null;
            toast.show(deepActiveElement(document), `Ошибка: ${String(err)}`, { error: true, hideAfterMs: 4000 });
            sendResponse(progress());
          },
        );
        return true;
      case 'lmt-subtitles': {
        if (command.action === 'stop') {
          youtube?.stop();
          sendResponse(progress());
          return false;
        }
        const options: SubtitleOptions = {
          targetLang: command.targetLang,
          maxBatchTokens: command.maxBatchTokens,
          useContext: command.useContext,
          showOriginal: command.showOriginal,
          scale: clampScale(command.scale, SUBTITLE_SCALE),
        };
        subtitlesController()
          .start(options)
          .then(
            () => sendResponse(progress()),
            (err: unknown) => {
              console.error(LOG, err);
              sendResponse(progress());
            },
          );
        return true;
      }
      case 'lmt-collect-context':
        collectContext(command.mode).then(sendResponse, (err: unknown) => {
          console.error(LOG, err);
          sendResponse({ url: location.href, title: document.title, sourceLang: UNKNOWN_LANG, paragraphs: [], visible: [] } satisfies PageContext);
        });
        return true;
      case 'lmt-collect-text':
        collectText(command.targetLang).then(sendResponse, (err: unknown) => {
          console.error(LOG, err);
          sendResponse({ url: location.href, sourceLang: UNKNOWN_LANG, paragraphs: [] } satisfies PageText);
        });
        return true;
      case 'lmt-show-original':
        showOriginal();
        sendResponse(progress());
        return false;
      case 'lmt-get-progress':
        sendResponse(progress());
        return false;
      case 'lmt-stop':
        stop();
        sendResponse(progress());
        return false;
      case 'lmt-learn':
        if (command.cardScale !== undefined) learn.card.setScale(clampScale(command.cardScale, CARD_SCALE));
        learn.setEnabled(command.on ?? !learn.enabled);
        void applyHoverSettings()
          .catch((err: unknown) => console.warn(LOG, 'Настройки наведения:', err))
          .finally(() => sendResponse(progress()));
        return true;
      case 'lmt-ruby':
        if (command.scale !== undefined) ruby.setScale(clampScale(command.scale, RUBY_SCALE));
        if (command.on ?? !ruby.enabled) ruby.enable();
        else ruby.disable();
        sendResponse(progress());
        return false;
      case 'lmt-translate-selection':
        if (command.cardScale !== undefined) card.setScale(clampScale(command.cardScale, CARD_SCALE));
        translateSelection(command.targetLang, command.maxBatchTokens, command.selectionText).then(
          () => sendResponse(progress()),
          (err: unknown) => {
            console.error(LOG, err);
            card.setError(String(err));
            sendResponse(progress());
          },
        );
        return true;
    }
    return false;
  });
}

// Повторное внедрение не происходит: service worker сначала пингует вкладку (lmt-get-progress)
// и внедряет скрипт, только если ответа нет. Флаг на window здесь не годится: после перезагрузки
// расширения он остаётся от старого, уже нерабочего скрипта.
main();
