/**
 * Замер помощника (ROADMAP шаг 6): те же задачи и тот же отбор текста, что в боковой панели (runAssistant),
 * на реальной модели. Для каждой задачи — время до первых слов и до конца, проверка ответа по ключевым
 * словам (что должно и чего не должно быть) и сам ответ — для оценки глазами.
 *
 *   npm run bench -- --model hy-mt3-7b --pages fiction-en,long-en --assistant --concurrency 2
 */
import {
  assistantTextTokens,
  chatCompletion,
  runAssistant,
  stripThink,
  translateBatch,
  type AnswerLength,
  type AssistantInput,
  type AssistantTask,
  type ChatMessage,
  type ModelProfile,
} from '@lm-translate/core';

interface Scenario {
  task: AssistantTask;
  question?: string;
  fragment?: string;
  /** Текст до этого места (включительно): «кто это?» и «что тут произошло?» — без спойлеров. */
  until?: string;
  /** Абзац с фрагментом (объяснение). */
  focus?: string;
  length?: AnswerLength;
  must?: RegExp[];
  mustNot?: RegExp[];
}

const NOT_IN_TEXT = /не (указан|сказано|говорится|упомина|уточня|описан)|нет (информации|сведений|данных|упоминан)|отсутству/i;

export const SCENARIOS: Readonly<Record<string, Scenario[]>> = {
  'fiction-en': [
    { task: 'summary', must: [/Мар/i, /масл/i, /маяк/i] },
    { task: 'question', question: 'Кто такая Ilsa Varn?', must: [/помощни|старпом/i] },
    { task: 'question', question: 'Кто украл масло для маяка?', must: [/Бессик/i] },
    { task: 'question', question: 'Сколько ящиков масла не дошло до маяка?', must: [/шест|\b6\b/i] },
    { task: 'question', question: 'Какого цвета корабль капитана Одрена?', must: [NOT_IN_TEXT] },
    { task: 'who', fragment: 'Harl Bessick', until: 'It belonged to Harl Bessick', must: [/Бессик/i], mustNot: [/корабл|судн/i] },
    { task: 'recap', until: 'throwing pebbles at the gulls', must: [/маяк/i], mustNot: [/Бессик|Корвейн.*(звон|колокол)/i] },
    { task: 'explain', fragment: 'gone down off the Needles', focus: 'gone down off the Needles', must: [/Нидл|скал|затону|крушен|утону|разбил/i] },
  ],
  'long-en': [
    { task: 'summary', must: [/Ирен|Адлер/i, /фотограф|снимок|карточк/i, /корол/i] },
    { task: 'question', question: 'Что король Богемии просил Холмса вернуть?', must: [/фотограф|снимок|карточк/i] },
    { task: 'question', question: 'За кого вышла замуж Ирен Адлер?', must: [/Нортон/i] },
    { task: 'question', question: 'Сколько денег король дал Холмсу на расходы?', must: [/тысяч|1000|300|700|триста|семьсот/i] },
    {
      task: 'who',
      fragment: 'Godfrey Norton',
      until: 'Godfrey Norton, of the Inner Temple.',
      must: [/Нортон/i],
      mustNot: [/свадьб|венча|обвенча|женил|вышла (за него )?замуж|(её|ее) муж/i],
    },
    { task: 'recap', until: 'Godfrey Norton came running as hard as he could', must: [/Холмс/i], mustNot: [/сбежал|уехал|покинул (Англию|Лондон|страну)/i] },
  ],
};

export interface AssistantBenchPage {
  name: string;
  title: string;
  sourceLang: string;
  paragraphs: string[];
}

interface Row {
  scenario: Scenario;
  firstMs: number | null;
  totalMs: number;
  requests: number;
  answer: string;
  failed: string[];
}

/** Текст до места (включительно, абзац обрезан по концу метки). */
function until(paragraphs: readonly string[], mark: string): string[] {
  const index = paragraphs.findIndex((p) => p.includes(mark));
  if (index < 0) throw new Error(`Нет текста «${mark}»`);
  const last = paragraphs[index]!;
  return [...paragraphs.slice(0, index), last.slice(0, last.indexOf(mark) + mark.length)];
}

export async function runAssistantBench(
  server: string,
  model: string,
  profile: ModelProfile,
  page: AssistantBenchPage,
  targetLang: string,
  concurrency: number,
): Promise<{ summary: string; markdown: string }> {
  const rows: Row[] = [];
  for (const scenario of SCENARIOS[page.name] ?? []) {
    const length = scenario.length ?? 'short';
    let paragraphs = page.paragraphs;
    if (scenario.until) paragraphs = until(paragraphs, scenario.until);
    const input: AssistantInput = {
      task: scenario.task,
      paragraphs,
      targetLang,
      title: page.title,
      ...(scenario.question ? { question: scenario.question } : {}),
      ...(scenario.fragment ? { fragment: scenario.fragment } : {}),
      ...(scenario.focus ? { focus: paragraphs.findIndex((p) => p.includes(scenario.focus!)) } : {}),
    };
    let requests = 0;
    let firstMs: number | null = null;
    const t0 = performance.now();
    const complete = async (messages: ChatMessage[], maxTokens: number, onText?: (t: string) => void) => {
      requests++;
      const text = await chatCompletion(server, { model, messages, ...profile.params, max_tokens: maxTokens }, {}, (soFar) => {
        if (onText && soFar.trim()) firstMs ??= performance.now() - t0;
        onText?.(soFar);
      });
      return stripThink(text);
    };
    const translateQuery = async (question: string) => {
      requests++;
      const result = await translateBatch([{ id: 'q', text: question }], { baseUrl: server, model, profile, sourceLang: targetLang, targetLang: page.sourceLang }, () => {});
      return result.get('q')?.text ?? '';
    };
    let answer: string;
    try {
      answer = await runAssistant(
        input,
        { textTokens: assistantTextTokens(profile.contextLimit, concurrency, length), length, parallel: concurrency, ...(profile.noThinkSuffix && profile.noThinkMatch?.test(model) ? { noThinkSuffix: profile.noThinkSuffix } : {}) },
        complete,
        { onText: () => undefined, translateQuery },
      );
    } catch (err) {
      answer = `ОШИБКА: ${String(err)}`;
    }
    const failed = [
      ...(scenario.must ?? []).filter((re) => !re.test(answer)).map((re) => `нет ${re.source}`),
      ...(scenario.mustNot ?? []).filter((re) => re.test(answer)).map((re) => `есть ${re.source}`),
    ];
    rows.push({ scenario, firstMs, totalMs: performance.now() - t0, requests, answer, failed });
  }

  const sec = (ms: number | null) => (ms === null ? '—' : (ms / 1000).toFixed(1));
  const name = (s: Scenario) => `${s.task}${s.question ? `: ${s.question}` : s.fragment ? `: ${s.fragment}` : ''}`;
  const passed = rows.filter((r) => r.failed.length === 0).length;
  const summary =
    `${model} помощник ${page.name}, парал.=${concurrency}: проверок пройдено ${passed} из ${rows.length}; ` +
    rows.map((r) => `${r.scenario.task} ${sec(r.firstMs)}/${sec(r.totalMs)} с (${r.requests} запр.)${r.failed.length ? ' ✗' : ''}`).join(', ');
  const markdown = [
    `# ${summary}`,
    '',
    '| Задача | Первые слова, с | Всего, с | Запросов | Проверка |',
    '|---|---|---|---|---|',
    ...rows.map((r) => `| ${name(r.scenario)} | ${sec(r.firstMs)} | ${sec(r.totalMs)} | ${r.requests} | ${r.failed.length ? r.failed.join('; ') : 'да'} |`),
    '',
    ...rows.flatMap((r) => [`## ${name(r.scenario)}`, '', r.answer, '']),
  ].join('\n');
  return { summary, markdown };
}
