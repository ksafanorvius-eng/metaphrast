/**
 * Помощник в боковой панели (ROADMAP шаг 6), часть service worker: собирает текст вкладки, выполняет задачу
 * (runAssistant из ядра) и шлёт панели ответ по мере генерации. Каждый запрос к модели идёт через общую
 * очередь с высоким приоритетом: параллельные запросы из настроек соблюдаются, «Стоп» прерывает все.
 */
import {
  AssistantInputError,
  LlmError,
  assistantTextTokens,
  chatCompletion,
  contextLimitFor,
  normalizeLangCode,
  resolveProfile,
  runAssistant,
  stripThink,
  textBeforeSelection,
  translateBatch,
  visibleSoFar,
  type AssistantInput,
  type AssistantStage,
  type AssistantTask,
  type ChatMessage,
  type ServerContext,
  type TaskQueue,
} from '@metaphrast/core';
import {
  PANEL_PENDING_KEY,
  PANEL_PORT_NAME,
  type ContentCommand,
  type PageContext,
  type PanelAskMessage,
  type PanelPending,
  type PanelToWorker,
  type WorkerToPanel,
} from '../shared/messages';
import { clampConcurrency, getSettings, isAnswerLength, type Settings } from '../shared/settings';
import { t } from '../shared/i18n';

const LOG = '[Metaphrast]';

export interface AssistantDeps {
  queue: TaskQueue<chrome.runtime.Port | string>;
  /** Внедрить content script; текст ошибки или null. */
  ensureInjected(tabId: number): Promise<string | null>;
  /** Сервер и модель перевода; бросает LlmError, если сервер недоступен. */
  backend(settings: Settings): Promise<{ serverUrl: string; model: string }>;
  /** Настоящий контекст модели у сервера (ROADMAP шаг 11); null — сервер не сообщил. */
  serverContext(serverUrl: string, model: string): Promise<ServerContext | null>;
  errorText(err: unknown): string;
}

export const noAccessText = (): string => t('w_assistant_no_access');

/** Этап помощника на языке интерфейса. */
function stageText(stage: AssistantStage): string {
  switch (stage.code) {
    case 'search':
      return t('a_stage_search');
    case 'read-parts':
      return t('a_stage_read', stage.done, stage.total);
    case 'merge-parts':
      return t('a_stage_merge', stage.done, stage.total);
    case 'write':
      return t('a_stage_write');
  }
}

function inputErrorText(err: AssistantInputError): string {
  if (err.code === 'no-selection') return t('a_no_selection');
  if (err.code === 'no-question') return t('a_no_question');
  return t('a_no_text');
}

/** Задача панели: её запросы в очереди и как их прервать. */
interface Job {
  owner: string;
  seq: number;
  cancelled: boolean;
  rejects: Set<(err: unknown) => void>;
}

const aborted = (): LlmError => new LlmError('aborted', t('e_stopped'), undefined, 'aborted', ['stopped']);

function cancelJob(job: Job, queue: AssistantDeps['queue']): void {
  job.cancelled = true;
  queue.cancelOwner(job.owner);
  for (const reject of job.rejects) reject(aborted());
  job.rejects.clear();
}

/** Запрос к модели через очередь; отменённый до начала — отклоняется сразу. */
function viaQueue<T>(job: Job, queue: AssistantDeps['queue'], run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (job.cancelled) {
      reject(aborted());
      return;
    }
    job.rejects.add(reject);
    queue.push(job.owner, `${job.owner}:${job.seq++}`, 'high', async (signal) => {
      try {
        resolve(await run(signal));
      } catch (err) {
        reject(signal.aborted ? aborted() : err);
      } finally {
        job.rejects.delete(reject);
      }
    });
  });
}

/** Текст вкладки для задачи; null — нет доступа к странице. */
export async function collectContext(tabId: number, mode: 'page' | 'before-viewport' | 'selection', deps: AssistantDeps): Promise<PageContext | null> {
  if (await deps.ensureInjected(tabId)) return null;
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: 'lmt-collect-context', mode } satisfies ContentCommand)) as PageContext;
  } catch (err) {
    console.warn(LOG, 'Помощник: страница не ответила:', err);
    return null;
  }
}

function modeFor(task: AssistantTask): 'page' | 'before-viewport' | 'selection' {
  return task === 'recap' ? 'before-viewport' : task === 'explain' || task === 'who' ? 'selection' : 'page';
}

/** Что получит ядро: для «кто это?» — только текст до выделения. */
export function assistantInput(message: Pick<PanelAskMessage, 'task' | 'question' | 'fragment'>, context: PageContext, targetLang: string): AssistantInput {
  const selection = context.selection;
  const fragment = (message.fragment ?? selection?.text ?? '').trim();
  let paragraphs = context.paragraphs;
  if (message.task === 'who' && selection && selection.focus >= 0) paragraphs = textBeforeSelection(paragraphs, selection.focus, selection.offset);
  return {
    task: message.task,
    paragraphs,
    visible: context.visible,
    targetLang,
    title: context.title,
    ...(message.question ? { question: message.question } : {}),
    ...(fragment ? { fragment } : {}),
    ...(selection && selection.focus >= 0 ? { focus: selection.focus } : {}),
  };
}

async function questionLanguage(text: string, fallback: string): Promise<string> {
  try {
    const result = await chrome.i18n.detectLanguage(text);
    const best = result.languages?.[0]?.language;
    return best ? normalizeLangCode(best) : fallback;
  } catch {
    return fallback;
  }
}

async function ask(port: chrome.runtime.Port, message: PanelAskMessage, jobs: Map<string, Job>, deps: AssistantDeps): Promise<void> {
  const post = (reply: WorkerToPanel): void => {
    try {
      port.postMessage(reply);
    } catch {
      // панель закрыли
    }
  };
  const job: Job = { owner: `assistant:${message.requestId}`, seq: 0, cancelled: false, rejects: new Set() };
  jobs.set(message.requestId, job);
  let model: string | null = null;
  try {
    const settings = await getSettings();
    const translation = await deps.backend(settings);
    model = settings.assistantModel.trim() || translation.model;
    const profile = resolveProfile(model, settings.assistantModel.trim() ? '' : settings.profile);
    const concurrency = clampConcurrency(settings.concurrency);
    deps.queue.setConcurrency(concurrency);
    const length = isAnswerLength(message.length) ? message.length : settings.assistantLength;

    post({ type: 'panel-stage', requestId: message.requestId, stage: t('w_reading_page') });
    const context = message.context ?? (await collectContext(message.tabId, modeFor(message.task), deps));
    if (job.cancelled) throw aborted();
    if (!context) {
      post({ type: 'panel-done', requestId: message.requestId, text: '', error: noAccessText(), noAccess: true, model });
      return;
    }
    const input = assistantInput(message, context, settings.targetLang);

    const complete = (messages: ChatMessage[], maxTokens: number, onText?: (text: string) => void): Promise<string> =>
      viaQueue(job, deps.queue, (signal) =>
        chatCompletion(
          translation.serverUrl,
          { model, messages, ...profile.params, max_tokens: maxTokens },
          { signal },
          onText ? (soFar) => onText(visibleSoFar(soFar)) : undefined,
        ),
      ).then(stripThink);

    // Вопрос на другом языке, чем страница: для поиска нужных мест он переводится моделью перевода.
    const translateQuery = async (question: string): Promise<string> => {
      const from = await questionLanguage(question, settings.targetLang);
      if (from === context.sourceLang || context.sourceLang === 'und') return question;
      const result = await viaQueue(job, deps.queue, (signal) =>
        translateBatch(
          [{ id: 'q', text: question }],
          {
            baseUrl: translation.serverUrl,
            model: translation.model,
            profile: resolveProfile(translation.model, settings.profile),
            sourceLang: from,
            targetLang: context.sourceLang,
            signal,
          },
          () => undefined,
        ),
      );
      return result.get('q')?.text ?? question;
    };

    const text = await runAssistant(
      input,
      {
        textTokens: assistantTextTokens(
          contextLimitFor(profile, await deps.serverContext(translation.serverUrl, model), concurrency),
          concurrency,
          length,
        ),
        length,
        parallel: concurrency,
        ...(profile.noThinkSuffix && profile.noThinkMatch?.test(model) ? { noThinkSuffix: profile.noThinkSuffix } : {}),
      },
      complete,
      {
        onText: (soFar) => post({ type: 'panel-text', requestId: message.requestId, text: soFar }),
        onStage: (_stage, info) => post({ type: 'panel-stage', requestId: message.requestId, stage: stageText(info) }),
        translateQuery,
      },
    );
    post({ type: 'panel-done', requestId: message.requestId, text, error: null, model, title: context.title });
  } catch (err) {
    const error = err instanceof AssistantInputError ? inputErrorText(err) : job.cancelled ? t('e_stopped') : deps.errorText(err);
    if (!(err instanceof LlmError) && !(err instanceof AssistantInputError)) console.error(LOG, err);
    post({ type: 'panel-done', requestId: message.requestId, text: '', error, model });
  } finally {
    jobs.delete(message.requestId);
  }
}

/** Порт боковой панели: задачи, «Стоп», закрытие панели прерывает её запросы. */
export function attachPanelPort(port: chrome.runtime.Port, deps: AssistantDeps): void {
  if (port.name !== PANEL_PORT_NAME) return;
  const jobs = new Map<string, Job>();
  port.onMessage.addListener((message: PanelToWorker) => {
    if (message.type === 'panel-ask') void ask(port, message, jobs, deps);
    else if (message.type === 'panel-stop') {
      for (const [id, job] of jobs) if (!message.requestId || message.requestId === id) cancelJob(job, deps.queue);
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    for (const job of jobs.values()) cancelJob(job, deps.queue);
  });
}

/**
 * Пункт контекстного меню («Объяснить», «Кто это?»): выделение снимается сразу, пока оно есть,
 * и ждёт панель в chrome.storage.session. Панель открывает вызывающий — до любого await (жест пользователя).
 */
export async function preparePending(tabId: number, task: AssistantTask, selectionText: string | undefined, deps: AssistantDeps): Promise<void> {
  const context = await collectContext(tabId, 'selection', deps);
  const fragment = (context?.selection?.text ?? selectionText ?? '').trim();
  const pending: PanelPending = {
    tabId,
    task,
    fragment,
    context,
    error: context ? null : noAccessText(),
    at: Date.now(),
  };
  await chrome.storage.session.set({ [PANEL_PENDING_KEY]: pending });
}
