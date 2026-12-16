/**
 * Боковая панель-помощник (ROADMAP шаг 6). Следует за активной вкладкой окна; у каждой вкладки своя
 * история вопросов и ответов (chrome.storage.session). Задачи уходят в service worker через порт
 * lmt-panel, ответ приходит по мере генерации.
 *
 * sidepanel.html?tabId=N — панель для конкретной вкладки, не следующая за активной (для тестов).
 */
import type { AnswerLength, AssistantTask } from '@metaphrast/core';
import {
  PANEL_PENDING_KEY,
  PANEL_PORT_NAME,
  panelHistoryKey,
  type PageContext,
  type PanelPending,
  type WorkerToPanel,
} from '../shared/messages';
import { getSettings, isAnswerLength, saveSettings } from '../shared/settings';
import { renderAnswer } from './answer-view';
import { initWordsView } from './words-view';
import { icon, logoMark } from '../shared/icons';
import { applyI18n, initI18n, t } from '../shared/i18n';

export interface PanelEntry {
  id: string;
  task: AssistantTask;
  question?: string;
  fragment?: string;
  answer: string;
  error: string | null;
  stage: string | null;
  state: 'running' | 'done' | 'error';
  model: string | null;
}

export interface PanelHistory {
  title: string;
  entries: PanelEntry[];
}

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Нет элемента #${id}`);
  return el as T;
}

const titleEl = $('title');
const statusEl = $('status');
const historyEl = $('history');
const emptyEl = $('empty');
const summaryButton = $<HTMLButtonElement>('summary');
const recapButton = $<HTMLButtonElement>('recap');
/** Длина ответа: «Коротко | Подробно» рядом с полем вопроса. */
const lengthGroup = $('length');

function answerLength(): AnswerLength | undefined {
  const value = lengthGroup.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.dataset.value;
  return value !== undefined && isAnswerLength(value) ? value : undefined;
}

function showAnswerLength(length: AnswerLength): void {
  for (const b of lengthGroup.querySelectorAll<HTMLButtonElement>('button[data-value]')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === length));
  }
}
const form = $<HTMLFormElement>('ask-form');
const questionInput = $<HTMLTextAreaElement>('question');
const stopButton = $<HTMLButtonElement>('stop');
const clearButton = $<HTMLButtonElement>('clear');

const forcedTab = Number(new URLSearchParams(location.search).get('tabId')) || null;
let windowId: number | null = null;
let tabId: number | null = null;
/** Истории вкладок в памяти; ответ может прийти, когда панель уже показывает другую вкладку. */
const histories = new Map<number, PanelHistory>();
/** Какой вкладке принадлежит задача. */
const owners = new Map<string, number>();
/** Последнее, что панель сама записала в storage, — чтобы не реагировать на своё же изменение. */
const written = new Map<string, string>();
let port: chrome.runtime.Port | null = null;

const TASK_LABELS: Record<AssistantTask, () => string> = {
  summary: () => t('s_task_summary'),
  recap: () => t('s_task_recap'),
  question: () => t('s_task_question'),
  explain: () => t('s_task_explain'),
  who: () => t('s_task_who'),
};

function historyOf(id: number): PanelHistory {
  let history = histories.get(id);
  if (!history) {
    history = { title: '', entries: [] };
    histories.set(id, history);
  }
  return history;
}

async function loadHistory(id: number): Promise<void> {
  const key = panelHistoryKey(id);
  const stored = (await chrome.storage.session.get(key))[key] as PanelHistory | undefined;
  const local = histories.get(id);
  // Идущие задачи — в памяти, они свежее сохранённого.
  if (local?.entries.some((e) => e.state === 'running')) return;
  histories.set(id, stored ? { title: stored.title ?? '', entries: stored.entries ?? [] } : { title: '', entries: [] });
}

const saveTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** Сохраняет историю вкладки; во время генерации — не чаще раза в 500 мс. */
function saveHistory(id: number, now = false): void {
  const run = (): void => {
    saveTimers.delete(id);
    const key = panelHistoryKey(id);
    const value = historyOf(id);
    written.set(key, JSON.stringify(value));
    void chrome.storage.session.set({ [key]: value });
  };
  if (now) {
    clearTimeout(saveTimers.get(id));
    run();
  } else if (!saveTimers.has(id)) {
    saveTimers.set(id, setTimeout(run, 500));
  }
}

// ---------- Показ ----------

function entryView(entry: PanelEntry): HTMLElement {
  const box = document.createElement('div');
  box.className = 'entry';
  box.dataset['task'] = entry.task;
  const q = document.createElement('div');
  q.className = 'q';
  q.textContent = entry.task === 'question' ? (entry.question ?? '') : TASK_LABELS[entry.task]();
  if (entry.fragment) {
    const fragment = document.createElement('span');
    fragment.className = 'fragment';
    fragment.textContent = `: «${entry.fragment.length > 120 ? `${entry.fragment.slice(0, 120)}…` : entry.fragment}»`;
    q.append(fragment);
  }
  const a = document.createElement('div');
  a.className = 'a';
  if (entry.answer) renderAnswer(a, entry.answer);
  box.append(q, a);
  if (entry.state === 'running') {
    const stage = document.createElement('div');
    stage.className = 'stage';
    stage.textContent = `${entry.stage ?? t('s_thinking')}…`;
    box.append(stage);
  }
  if (entry.error) {
    const error = document.createElement('div');
    error.className = 'error';
    error.textContent = entry.error;
    box.append(error);
  }
  if (entry.state === 'done' && entry.model) {
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = entry.model;
    box.append(meta);
  }
  return box;
}

function render(): void {
  const history = tabId === null ? { title: '', entries: [] } : historyOf(tabId);
  titleEl.textContent = history.title || t('s_tab_assistant');
  titleEl.title = history.title;
  const nearBottom = historyEl.scrollHeight - historyEl.scrollTop - historyEl.clientHeight < 40;
  historyEl.replaceChildren(...(history.entries.length ? history.entries.map(entryView) : [emptyEl]));
  if (nearBottom) historyEl.scrollTop = historyEl.scrollHeight;
  const running = history.entries.some((e) => e.state === 'running');
  stopButton.hidden = !running;
  const disabled = tabId === null;
  for (const button of [summaryButton, recapButton, clearButton]) button.disabled = disabled;
  questionInput.disabled = disabled;
}

function renderIfCurrent(id: number): void {
  if (id === tabId) render();
}

// ---------- Порт ----------

function getPort(): chrome.runtime.Port {
  if (port) return port;
  const p = chrome.runtime.connect({ name: PANEL_PORT_NAME });
  p.onMessage.addListener(onWorkerMessage);
  p.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
    // Service worker перезапустился или расширение перезагружено: идущие задачи не закончатся.
    for (const [requestId, id] of owners) {
      const entry = historyOf(id).entries.find((e) => e.id === requestId);
      if (entry?.state === 'running') Object.assign(entry, { state: 'error', stage: null, error: t('s_connection_lost') });
      saveHistory(id, true);
      renderIfCurrent(id);
    }
    owners.clear();
  });
  port = p;
  return p;
}

function onWorkerMessage(message: WorkerToPanel): void {
  const id = owners.get(message.requestId);
  if (id === undefined) return;
  const history = historyOf(id);
  const entry = history.entries.find((e) => e.id === message.requestId);
  if (!entry) return;
  if (message.type === 'panel-stage') entry.stage = message.stage;
  else if (message.type === 'panel-text') {
    entry.answer = message.text;
    entry.stage = t('s_writing');
  } else {
    owners.delete(message.requestId);
    entry.state = message.error ? 'error' : 'done';
    entry.stage = null;
    entry.error = message.error;
    entry.model = message.model;
    if (message.text) entry.answer = message.text;
    if (message.title) history.title = message.title;
    if (message.model) statusEl.textContent = t('s_model', message.model);
  }
  saveHistory(id, message.type === 'panel-done');
  renderIfCurrent(id);
}

// ---------- Задачи ----------

function newId(): string {
  return crypto.randomUUID();
}

function ask(task: AssistantTask, extra: { question?: string; fragment?: string; context?: PageContext | null; error?: string | null } = {}): void {
  if (tabId === null) return;
  const id = tabId;
  const entry: PanelEntry = {
    id: newId(),
    task,
    ...(extra.question ? { question: extra.question } : {}),
    ...(extra.fragment ? { fragment: extra.fragment } : {}),
    answer: '',
    error: null,
    stage: t('s_sending'),
    state: 'running',
    model: null,
  };
  const history = historyOf(id);
  history.entries.push(entry);
  if (extra.context?.title) history.title = extra.context.title;
  if (extra.error) {
    Object.assign(entry, { state: 'error', stage: null, error: extra.error });
  } else {
    owners.set(entry.id, id);
    const length = answerLength();
    getPort().postMessage({
      type: 'panel-ask',
      requestId: entry.id,
      tabId: id,
      task,
      ...(extra.question ? { question: extra.question } : {}),
      ...(extra.fragment ? { fragment: extra.fragment } : {}),
      ...(length ? { length } : {}),
      ...(extra.context ? { context: extra.context } : {}),
    });
  }
  saveHistory(id, true);
  render();
  historyEl.scrollTop = historyEl.scrollHeight;
}

function stop(): void {
  if (tabId === null || !port) return;
  for (const entry of historyOf(tabId).entries) {
    if (entry.state === 'running') port.postMessage({ type: 'panel-stop', requestId: entry.id });
  }
}

function clear(): void {
  if (tabId === null) return;
  stop();
  const history = historyOf(tabId);
  for (const entry of history.entries) owners.delete(entry.id);
  history.entries = [];
  saveHistory(tabId, true);
  render();
}

/** Задача из контекстного меню («Объяснить», «Кто это?»), если она для этой вкладки. */
async function consumePending(): Promise<void> {
  const pending = (await chrome.storage.session.get(PANEL_PENDING_KEY))[PANEL_PENDING_KEY] as PanelPending | undefined;
  if (!pending || pending.tabId !== tabId || Date.now() - pending.at > 60_000) return;
  await chrome.storage.session.remove(PANEL_PENDING_KEY);
  showView('assistant');
  ask(pending.task, { fragment: pending.fragment, context: pending.context, error: pending.error });
}

// ---------- Вкладки ----------

// ---------- Помощник и «Слова» (ROADMAP шаг 7) ----------

const assistantView = $('assistant-view');
const wordsView = $('words-view');
const assistantTab = $<HTMLButtonElement>('tab-assistant');
const wordsTab = $<HTMLButtonElement>('tab-words');
const wordsTitle = $('words-title');
const words = initWordsView({ tabId: () => tabId });

function showView(view: 'assistant' | 'words'): void {
  assistantView.hidden = view !== 'assistant';
  wordsView.hidden = view !== 'words';
  // Заголовок страницы и модель относятся к помощнику; у «Слов» — свой заголовок.
  titleEl.hidden = statusEl.hidden = view !== 'assistant';
  wordsTitle.hidden = view !== 'words';
  assistantTab.classList.toggle('active', view === 'assistant');
  wordsTab.classList.toggle('active', view === 'words');
  for (const [tab, on] of [[assistantTab, view === 'assistant'], [wordsTab, view === 'words']] as const) {
    tab.setAttribute('aria-selected', String(on));
    tab.setAttribute('aria-pressed', String(on));
  }
  if (view === 'words') void words.refreshLearning();
}

assistantTab.addEventListener('click', () => showView('assistant'));
wordsTab.addEventListener('click', () => showView('words'));
// sidepanel.html#words — сразу вкладка «Слова».
if (location.hash === '#words') showView('words');
void words.refresh();

async function switchTab(id: number | null): Promise<void> {
  tabId = id;
  if (id !== null) await loadHistory(id);
  render();
  if (!wordsView.hidden) void words.refreshLearning();
  await consumePending();
}

async function init(): Promise<void> {
  await initI18n();
  applyI18n();
  // Значки — после текстов: applyI18n заменяет текст кнопок целиком.
  $('logo').append(logoMark());
  $('ask').append(icon('send'));
  summaryButton.prepend(icon('list'));
  recapButton.prepend(icon('book'));
  const settings = await getSettings();
  showAnswerLength(settings.assistantLength);
  windowId = (await chrome.windows.getCurrent()).id ?? null;
  if (forcedTab !== null) {
    await switchTab(forcedTab);
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, windowId: windowId ?? undefined });
  await switchTab(tab?.id ?? null);
}

chrome.tabs.onActivated.addListener((info) => {
  if (forcedTab === null && info.windowId === windowId) void switchTab(info.tabId);
});

chrome.tabs.onRemoved.addListener((id) => histories.delete(id));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  if (PANEL_PENDING_KEY in changes && changes[PANEL_PENDING_KEY]!.newValue) void consumePending();
  if (tabId === null) return;
  const key = panelHistoryKey(tabId);
  const change = changes[key];
  if (!change || (change.newValue !== undefined && JSON.stringify(change.newValue) === written.get(key))) return;
  // Историю очистил service worker (новая загрузка страницы во вкладке).
  if (change.newValue === undefined && !historyOf(tabId).entries.some((e) => e.state === 'running')) {
    histories.set(tabId, { title: '', entries: [] });
    written.delete(key);
    render();
  }
});

summaryButton.addEventListener('click', () => ask('summary'));
recapButton.addEventListener('click', () => ask('recap'));
lengthGroup.addEventListener('click', (event) => {
  const value = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-value]')?.dataset.value;
  if (value === undefined || !isAnswerLength(value)) return;
  showAnswerLength(value);
  void saveSettings({ assistantLength: value });
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const question = questionInput.value.trim();
  if (!question) return;
  questionInput.value = '';
  ask('question', { question });
});
questionInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
stopButton.addEventListener('click', stop);
clearButton.addEventListener('click', clear);

void init();
