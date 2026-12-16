/**
 * Режим изучения (ROADMAP шаг 7), часть service worker: разбор слова по клику.
 *
 * Сразу — то, что знает словарь (чтение, словарная форма, грамматика, значения по-английски).
 * Потом, по мере готовности, — ответы модели через общую очередь с высоким приоритетом:
 *   1. перевод слова в этом предложении (≈ 0,2 с на Hy-MT3-7B);
 *   2. номер подходящего значения (≈ 0,1 с);
 *   3. перевод предложения (шаблон перевода, с кэшем);
 *   4. значения на языке пользователя (шаблон перевода, с кэшем: у слова они всегда одни и те же).
 */
import {
  LlmError,
  analyzeChinese,
  analyzeJapanese,
  analyzePlain,
  furigana,
  pinyin,
  chatCompletion,
  cleanShortAnswer,
  isChinese,
  lookupCached,
  normalizeLangCode,
  parseSenseAnswer,
  resolveProfile,
  senseMessages,
  sentenceAround,
  stripThink,
  translateAndStore,
  wordInContextMessages,
  type ChatMessage,
  type RubySpan,
  type TaskQueue,
  type TranslationCache,
  type WordInfo,
} from '@metaphrast/core';
import type { LearnLookupMessage, RubyRequestMessage, WorkerToContent } from '../shared/messages';
import { clampConcurrency, getSettings, type Settings } from '../shared/settings';
import { t, uiLanguage } from '../shared/i18n';
import { getJaDictionary, getZhDictionary } from './dictionaries';

const LOG = '[Metaphrast]';

export interface LearnDeps {
  queue: TaskQueue<chrome.runtime.Port | string>;
  backend(settings: Settings): Promise<{ serverUrl: string; model: string }>;
  errorText(err: unknown): string;
  cache(settings: Settings): TranslationCache | null;
}

/** Ответ на короткие вопросы: номер значения, слово — много токенов не нужно. */
const SHORT_ANSWER_TOKENS = 40;

/** Запросы слова в очереди: владелец и как отклонить ещё не выполненные. */
interface Job {
  owner: string;
  cancelled: boolean;
  rejects: Set<(err: unknown) => void>;
}

/** Разборы слов по порту вкладки и номеру запроса: закрытая карточка или вкладка снимает их запросы. */
const jobs = new Map<chrome.runtime.Port, Map<number, Job>>();
let ownerSeq = 0;

const aborted = (): LlmError => new LlmError('aborted', t('e_stopped'), undefined, 'aborted', ['stopped']);

function cancelJob(job: Job, queue: LearnDeps['queue']): void {
  job.cancelled = true;
  queue.cancelOwner(job.owner);
  for (const reject of job.rejects) reject(aborted());
  job.rejects.clear();
}

/** Карточку закрыли или открыли другое слово. */
export function learnCancel(port: chrome.runtime.Port, requestId: number, deps: Pick<LearnDeps, 'queue'>): void {
  const job = jobs.get(port)?.get(requestId);
  if (job) cancelJob(job, deps.queue);
}

/** Вкладку закрыли или ушли со страницы. */
export function learnDisconnect(port: chrome.runtime.Port, deps: Pick<LearnDeps, 'queue'>): void {
  for (const job of jobs.get(port)?.values() ?? []) cancelJob(job, deps.queue);
  jobs.delete(port);
}

export const noDictionaryText = (): string => t('w_no_dictionary');

/** Фуригана или пиньинь для абзацев (часть В): словарь грузится при первом обращении. */
export async function rubyRequest(port: chrome.runtime.Port, message: RubyRequestMessage): Promise<void> {
  const reply = (spans: RubySpan[][] | null, error: string | null): void => {
    try {
      port.postMessage({ type: 'ruby-result', requestId: message.requestId, spans, error } satisfies WorkerToContent);
    } catch {
      // вкладку закрыли
    }
  };
  try {
    if (message.lang === 'ja') {
      const dict = await getJaDictionary();
      return dict ? reply(message.texts.map((text) => furigana(dict, text)), null) : reply(null, noDictionaryText());
    }
    const dict = await getZhDictionary();
    return dict ? reply(message.texts.map((text) => pinyin(dict, text, message.locale)), null) : reply(null, noDictionaryText());
  } catch (err) {
    console.error(LOG, err);
    reply(null, String(err));
  }
}

/** Слово под курсором: из словаря (японский, китайский) или просто граница слова. */
export async function analyzeWord(text: string, offset: number, lang: string): Promise<WordInfo | null> {
  const code = normalizeLangCode(lang);
  if (code === 'ja') {
    const dict = await getJaDictionary();
    if (dict) return analyzeJapanese(dict, text, offset, uiLanguage()) ?? analyzePlain(text, offset, code);
  } else if (isChinese(code)) {
    const dict = await getZhDictionary();
    if (dict) return analyzeChinese(dict, text, offset, code === 'zh-TW' ? 'zh-Hant' : 'zh') ?? analyzePlain(text, offset, code);
  }
  return analyzePlain(text, offset, code);
}

export async function learnLookup(port: chrome.runtime.Port, message: LearnLookupMessage, deps: LearnDeps): Promise<void> {
  const { requestId } = message;
  const post = (reply: WorkerToContent): void => {
    try {
      port.postMessage(reply);
    } catch {
      // вкладку закрыли
    }
  };
  let word: WordInfo | null;
  try {
    word = await analyzeWord(message.text, message.offset, message.lang);
  } catch (err) {
    console.error(LOG, err);
    post({ type: 'learn-word', requestId, word: null, sentence: '', error: String(err) });
    return;
  }
  const lang = normalizeLangCode(message.lang);
  const sentence = word ? sentenceAround(message.text, word.start, word.end, lang) : '';
  post({ type: 'learn-word', requestId, word, sentence, error: null });
  if (!word) return;

  const job: Job = { owner: `learn:${++ownerSeq}`, cancelled: false, rejects: new Set() };
  let portJobs = jobs.get(port);
  if (!portJobs) jobs.set(port, (portJobs = new Map()));
  portJobs.set(requestId, job);
  try {
    await runModel(post, requestId, word, sentence, lang, job, deps);
  } finally {
    portJobs.delete(requestId);
    if (portJobs.size === 0 && jobs.get(port) === portJobs) jobs.delete(port);
  }
}

async function runModel(
  post: (reply: WorkerToContent) => void,
  requestId: number,
  word: WordInfo,
  sentence: string,
  lang: string,
  job: Job,
  deps: LearnDeps,
): Promise<void> {
  let settings: Settings;
  let backend: { serverUrl: string; model: string };
  try {
    settings = await getSettings();
    backend = await deps.backend(settings);
  } catch (err) {
    post({ type: 'learn-update', requestId, part: 'done', error: deps.errorText(err) });
    return;
  }
  const profile = resolveProfile(backend.model, settings.profile);
  deps.queue.setConcurrency(clampConcurrency(settings.concurrency));
  const cache = deps.cache(settings);
  let seq = 0;

  /** Запрос через очередь (высокий приоритет — человек ждёт карточку); отменённый — отклоняется. */
  const viaQueue = <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (job.cancelled) {
        reject(aborted());
        return;
      }
      job.rejects.add(reject);
      deps.queue.push(job.owner, `${job.owner}:${seq++}`, 'high', async (signal) => {
        try {
          resolve(await run(signal));
        } catch (err) {
          reject(signal.aborted ? aborted() : err);
        } finally {
          job.rejects.delete(reject);
        }
      });
    });

  const ask = (messages: ChatMessage[]): Promise<string> =>
    viaQueue((signal) =>
      chatCompletion(backend.serverUrl, { model: backend.model, messages, ...profile.params, temperature: 0, max_tokens: SHORT_ANSWER_TOKENS }, { signal }),
    ).then(stripThink);

  /** Перевод шаблоном перевода (Hy-MT3) и с кэшем — тот же путь, что у страницы. */
  /**
   * Тексты одной пачкой: у пачки перевода есть проверка ответа и повтор, у каждого текста — своя запись
   * в кэше. Непереведённый — пустая строка.
   */
  const translate = async (texts: readonly string[], sourceLang: string): Promise<string[]> => {
    const items = texts.map((text, i) => ({ id: String(i), text }));
    const options = { profile, model: backend.model, targetLang: settings.targetLang, cache };
    const { hits, work } = await lookupCached(items, options);
    const result =
      work.length === 0
        ? new Map<string, { text: string }>()
        : await viaQueue((signal) =>
            translateAndStore(
              work,
              { baseUrl: backend.serverUrl, model: backend.model, profile, sourceLang, targetLang: settings.targetLang, signal },
              () => undefined,
              { cache },
            ),
          );
    return items.map((item) => hits.get(item.id) ?? result.get(item.id)?.text ?? '');
  };

  const errors: string[] = [];
  const part = async (name: 'context' | 'sense' | 'senses' | 'sentence', run: () => Promise<Partial<Extract<WorkerToContent, { type: 'learn-update' }>>>) => {
    try {
      post({ type: 'learn-update', requestId, part: name, ...(await run()) });
    } catch (err) {
      if (err instanceof LlmError && err.kind === 'aborted') return;
      if (!(err instanceof LlmError)) console.error(LOG, err);
      errors.push(deps.errorText(err));
      post({ type: 'learn-update', requestId, part: name, error: deps.errorText(err) });
    }
  };

  const senses = word.senses;
  const surface = word.surface;
  await Promise.all([
    part('context', async () => ({ text: cleanShortAnswer(await ask(wordInContextMessages(sentence, surface, settings.targetLang))) })),
    senses.length > 1
      ? part('sense', async () => ({ index: parseSenseAnswer(await ask(senseMessages(sentence, word.lemma ?? surface, senses)), senses.length) }))
      : Promise.resolve(),
    sentence && sentence !== surface ? part('sentence', async () => ({ text: (await translate([sentence], lang))[0] })) : Promise.resolve(),
    // Значения словаря — по-английски (JMdict, CC-CEDICT): каждое отдельной частью пачки.
    senses.length > 0
      ? part('senses', async () => {
          const translated = await translate(
            senses.map((s) => s.glosses.join('; ')),
            'en',
          );
          return { list: translated.map((text, i) => text.trim() || senses[i]!.glosses.join('; ')) };
        })
      : Promise.resolve(),
  ]);
  if (!job.cancelled) post({ type: 'learn-update', requestId, part: 'done', ...(errors[0] ? { error: errors[0] } : {}) });
}
