/**
 * Замеры перевода на реальной модели (SPEC.md, этап 5).
 *
 * Страницы из tests/fixtures разбираются тем же кодом, что и в расширении (collector → segmenter → batcher),
 * и переводятся через llm-client напрямую, без кэша. Для каждого сочетания модели, размера пачки,
 * temperature и числа параллельных запросов пишется время, токены, сбои разделителей и меток,
 * а также сами переводы — для оценки качества глазами.
 *
 *   npm run bench -- --model hy-mt3-7b --batch 1000,2000 --temp 0.2,0.7
 *   npm run bench -- --model qwen3.8-27b --pages zh-news,ja-news
 *   npm run bench -- --model hy-mt3-7b --pages fiction-en --batch 400 --context off,on --names scripts/bench/names-fiction-en.csv
 *   npm run bench -- --model hy-mt3-7b --pages fiction-en --style normal,literary
 *   npm run bench -- --model hy-mt3-7b --pages fiction-en,fiction-ja --terms --names-dir scripts/bench
 *   npm run bench -- --model hy-mt3-7b --pages fiction-en --subs manual,asr --batch 900 --concurrency 2
 *   npm run bench -- --model hy-mt3-7b --pages fiction-en,long-en --assistant --concurrency 2
 *   npm run bench -- --model hy-mt3-7b --course --concurrency 2
 *
 * Результаты: bench-out/<метка>.json (всё) и bench-out/<метка>.md (сводка и переводы).
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { JSDOM } from 'jsdom';
import {
  PartsAssembler,
  buildSentences,
  extractTerms,
  findTerms,
  glossaryFromCsv,
  glossaryToCsv,
  isStyleId,
  pickBackground,
  termsSourceText,
  estimateTokens,
  hasLetters,
  isAlreadyInLanguage,
  isChinese,
  makeBatches,
  normalizeLangCode,
  resolveProfile,
  stripMarkers,
  translateBatch,
  type BatchItem,
  type BatchResult,
  type GlossaryEntry,
  type ModelProfile,
  type StyleId,
  type TranslateContext,
} from '@lm-translate/core';
import { collectBlocks, wrapRun } from '../../src/content/collector';
import { runAssistantBench } from './assistant-bench';
import { runCourseBench } from './course-bench';
import { runLearnBench } from './learn-bench';
import { buildTranslation, segment } from '../../src/content/segmenter';

const DEFAULT_PAGES = ['docs', 'comments', 'table', 'hard-cases', 'zh-news', 'ja-news'];

// ---------- Аргументы ----------

const { values: argv } = parseArgs({
  options: {
    server: { type: 'string', default: 'http://localhost:1234/v1' },
    model: { type: 'string', multiple: true },
    profile: { type: 'string', default: '' },
    pages: { type: 'string', default: DEFAULT_PAGES.join(',') },
    batch: { type: 'string', default: '' },
    temp: { type: 'string', default: '' },
    concurrency: { type: 'string', default: '1' },
    repeat: { type: 'string', default: '1' },
    target: { type: 'string', default: 'ru' },
    label: { type: 'string', default: '' },
    out: { type: 'string', default: 'bench-out' },
    /** Без запросов к модели: только как страницы делятся на пачки. */
    dry: { type: 'boolean', default: false },
    /** Контекст предыдущих абзацев (ROADMAP шаг 3): off, on или оба через запятую. */
    context: { type: 'string', default: 'off' },
    /** Стили перевода через запятую: normal, literary, precise. */
    style: { type: 'string', default: 'normal' },
    /** Глоссарий (CSV), который передаётся модели. */
    glossary: { type: 'string', default: '' },
    /** Эталонный список имён (CSV): по нему считаются отклонения в переводе и полнота поиска имён. */
    names: { type: 'string', default: '' },
    /** Папка со списками имён names-<страница>.csv (вместо --names для нескольких страниц). */
    'names-dir': { type: 'string', default: '' },
    /** Вместо перевода — поиск имён и терминов (extractTerms). */
    terms: { type: 'boolean', default: false },
    /**
     * Вместо страницы — дорожка субтитров из её текста (ROADMAP шаг 5): manual — строки по полфразы,
     * asr — слова без знаков препинания и заглавных, как автоматические субтитры.
     */
    subs: { type: 'string', default: '' },
    /** Вместо перевода — задачи помощника (ROADMAP шаг 6): пересказ, вопросы, «кто это?» и т. п. */
    assistant: { type: 'boolean', default: false },
    /** Режим изучения (ROADMAP шаг 7): выбор значения слова и перевод слова в предложении. */
    learn: { type: 'boolean', default: false },
    /** Курсы (ROADMAP шаг 8): 10 уроков academy.claude.com без встроенного глоссария и с ним. */
    course: { type: 'boolean', default: false },
  },
});

function list(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function numbers(text: string): number[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

if (!argv.model?.length) {
  console.error('Укажите модель: npm run bench -- --model hy-mt3-7b');
  process.exit(1);
}

// ---------- Счётчик запросов ----------

interface RequestStat {
  /** Оценка токенов промпта нашей эвристикой (estimateTokens). */
  estimated: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  start: number;
  firstChunk: number | null;
  end: number | null;
}

/** fetch, который просит у сервера usage в потоке и засекает время первого куска и конца ответа. */
function meteredFetch(requests: RequestStat[]): typeof fetch {
  return async (input, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content: string }[] } & Record<string, unknown>;
    body.stream_options = { include_usage: true };
    const stat: RequestStat = {
      estimated: estimateTokens((body.messages ?? []).map((m) => m.content).join('\n')),
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      start: performance.now(),
      firstChunk: null,
      end: null,
    };
    requests.push(stat);
    const response = await fetch(input, { ...init, body: JSON.stringify(body) });
    if (!response.body || !(response.headers.get('Content-Type') ?? '').includes('event-stream')) return response;

    const decoder = new TextDecoder();
    let buffer = '';
    const inspect = (line: string): void => {
      if (!line.startsWith('data:') || !line.includes('"usage"')) return;
      try {
        const usage = (JSON.parse(line.slice(5)) as { usage?: Record<string, unknown> | null }).usage;
        if (!usage) return;
        stat.promptTokens = Number(usage.prompt_tokens) || 0;
        stat.completionTokens = Number(usage.completion_tokens) || 0;
        const details = usage.completion_tokens_details as { reasoning_tokens?: number } | undefined;
        stat.reasoningTokens = Number(details?.reasoning_tokens) || 0;
      } catch {
        // не JSON — пропускаем
      }
    };
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        stat.firstChunk ??= performance.now();
        // llm-client перестаёт читать поток после [DONE], и flush может не вызваться — конец засекаем по куску.
        stat.end = performance.now();
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          inspect(buffer.slice(0, newline).trim());
          buffer = buffer.slice(newline + 1);
        }
        controller.enqueue(chunk);
      },
      flush() {
        inspect(buffer.trim());
        stat.end = performance.now();
      },
    });
    return new Response(response.body.pipeThrough(tap), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

// ---------- Сообщения llm-client ----------

/** llm-client пишет о повторах и запасных вариантах в консоль — считаем эти сообщения. */
function captureConsole(): { counts: { splits: number; markerFallbacks: number; retries: number }; restore: () => void } {
  const counts = { splits: 0, markerFallbacks: 0, retries: 0 };
  const original = { warn: console.warn, info: console.info };
  const count = (args: unknown[]): void => {
    const text = args.map(String).join(' ');
    if (text.includes('Делю пачку пополам')) counts.splits++;
    else if (text.includes('Метки потеряны')) counts.markerFallbacks++;
    else if (text.includes('Повтор через')) counts.retries++;
  };
  console.warn = (...args: unknown[]) => count(args);
  console.info = (...args: unknown[]) => count(args);
  return { counts, restore: () => Object.assign(console, original) };
}

// ---------- Проверки качества ----------

const LETTER = /\p{L}/gu;
const CYRILLIC = /\p{Script=Cyrillic}/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const ARABIC = /\p{Script=Arabic}/gu;

function count(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/** Подозрительные переводы — повод посмотреть глазами, а не приговор. */
function flagsFor(source: string, translation: string, sourceLang: string, targetLang: string, plain: boolean): string[] {
  const flags: string[] = [];
  const src = stripMarkers(source);
  const out = stripMarkers(translation);
  if (plain) flags.push('метки потеряны');
  if (!out.trim()) return [...flags, 'пусто'];
  // Короткие строки (названия, числа, одно слово) проверять по письменности и длине бессмысленно.
  const short = src.trim().split(/\s+/).length < 4 && src.length < 24;
  const letters = count(out, LETTER);
  if (!short && letters > 0 && count(out, CYRILLIC) / letters < 0.3) flags.push('мало кириллицы');
  const cjkSource = sourceLang === 'ja' || isChinese(sourceLang);
  if (cjkSource && count(out, CJK) > 0) flags.push(`иероглифы: ${count(out, CJK)}`);
  const ratio = out.length / Math.max(1, src.length);
  const [low, high] = cjkSource ? [0.8, 6] : [0.5, 2.2];
  if (!short && (ratio < low || ratio > high)) flags.push(`длина ×${ratio.toFixed(2)}`);
  if (/^(перевод|translation|译文)\s*[:：]/i.test(out) || /(примечание|note:)/i.test(out)) flags.push('пояснения');
  // Казахский (ROADMAP шаг 2): ответ должен быть кириллицей нужного языка, а не арабской графикой
  // (в README Hy-MT3 `kk` — арабская графика) и не русским вместо казахского.
  const arabic = count(out, ARABIC);
  if (arabic > 0) flags.push(`арабская графика: ${arabic}`);
  const long = !short && letters >= 40;
  if (long && targetLang === 'kk' && !isAlreadyInLanguage(out, 'kk')) flags.push('не похоже на казахский');
  if (long && targetLang === 'ru' && sourceLang === 'kk' && !isAlreadyInLanguage(out, 'ru')) flags.push('не похоже на русский');
  return flags;
}

// ---------- Имена ----------

async function readGlossaryCsv(path: string): Promise<GlossaryEntry[]> {
  return path ? glossaryFromCsv(await readFile(path, 'utf8')) : [];
}

/** Список имён для страницы: --names или <names-dir>/names-<страница>.csv. */
async function namesFor(page: string): Promise<GlossaryEntry[]> {
  if (argv.names) return readGlossaryCsv(argv.names);
  const path = argv['names-dir'] ? `${argv['names-dir']}/names-${page}.csv` : '';
  return path && existsSync(path) ? readGlossaryCsv(path) : [];
}

/** Основа слова для поиска с учётом падежных окончаний: без двух последних букв, но не короче трёх. */
function stems(target: string): string[] {
  return target
    .toLowerCase()
    .split(/[\s-]+/)
    .filter((w) => w.length >= 3)
    .map((w) => w.slice(0, Math.max(3, w.length - 2)));
}

/**
 * Имена переведены не так, как в списке: блок содержит исходное имя, а в переводе нет основы
 * каждого слова перевода из списка. Возвращает «имя → число отклонений».
 */
function nameDeviations(items: readonly ItemResult[], names: readonly GlossaryEntry[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const item of items) {
    if (!item.translation) continue;
    const out = stripMarkers(item.translation).toLowerCase();
    for (const name of findTerms([item.source], names)) {
      if (!stems(name.target).every((stem) => out.includes(stem))) result.set(name.source, (result.get(name.source) ?? 0) + 1);
    }
  }
  return result;
}

// ---------- Страница ----------

interface PreparedPage {
  name: string;
  sourceLang: string;
  items: BatchItem[];
  /** Сегменты блоков: проверка, что перевод собирается обратно в DOM. */
  segments: Map<string, ReturnType<typeof segment>>;
  document: Document;
}

/**
 * Составные страницы: тексты нескольких страниц одного языка подряд. Отдельные страницы короткие
 * (1–3 пачки), а размер пачки заметно влияет на скорость только на длинных — как статья в Википедии.
 */
const COMBINED: Record<string, string[]> = {
  'en-all': ['docs', 'comments', 'table', 'hard-cases'],
};

/** Текст элемента фикстуры с пробелами, схлопнутыми в один. */
async function fixtureText(fixture: string, selector: string): Promise<string[]> {
  const { document } = new JSDOM(await readFile(`tests/fixtures/${fixture}.html`, 'utf8')).window;
  return Array.from(document.querySelectorAll(selector), (el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim());
}

/** Страница из абзацев: каждый абзац повторяется repeat раз. Текст вставляется как текст, не разметка. */
function paragraphsPage(lang: string, paragraphs: string[], repeat: number): string {
  const { document } = new JSDOM('<!doctype html><html><body></body></html>').window;
  document.documentElement.lang = lang;
  for (let i = 0; i < repeat; i++) {
    for (const text of paragraphs) document.body.append(Object.assign(document.createElement('p'), { textContent: text }));
  }
  return document.documentElement.outerHTML;
}

/** Абзац про маяк из hard-cases (~1100 токенов), разрезанный на три абзаца по ~370 токенов. */
async function lighthouseParagraphs(): Promise<string[]> {
  const [long] = await fixtureText('hard-cases', '#long');
  const sentences = long!.match(/[^.!?]+[.!?]+["”]?\s*/g) ?? [long!];
  const third = Math.ceil(sentences.length / 3);
  return [0, 1, 2].map((i) => sentences.slice(i * third, (i + 1) * third).join('').trim());
}

/**
 * Длинные абзацы, как в Википедии: на них видно, умещается ли перевод пачки в max_tokens.
 * На страницах с короткими абзацами пачку раньше ограничивает предел в 20 блоков.
 */
const GENERATED: Record<string, () => Promise<string>> = {
  // Абзац про маяк (~1100 токенов), разрезанный на три абзаца по ~370 токенов, три раза.
  'en-paragraphs': async () => paragraphsPage('en', await lighthouseParagraphs(), 3),
  // То же, шесть раз: 6 больших пачек — проверка, хватает ли контекста параллельным запросам.
  'en-paragraphs-x6': async () => paragraphsPage('en', await lighthouseParagraphs(), 6),
  // Китайской страницы с длинными абзацами нет: повтор одного абзаца модель склеивает, замер выходит неверным.
};

async function pageHtml(name: string): Promise<string> {
  const generated = GENERATED[name];
  if (generated) return generated();
  const parts = COMBINED[name];
  if (!parts) return readFile(`tests/fixtures/${name}.html`, 'utf8');
  const docs = await Promise.all(
    parts.map(async (part) => new JSDOM(await readFile(`tests/fixtures/${part}.html`, 'utf8')).window.document),
  );
  // Чтение разметки своих фикстур, не вставка ответа модели.
  const bodies = docs.map((doc) => `<section>${doc.body.innerHTML}</section>`).join('');
  return `<!doctype html><html lang="${docs[0]!.documentElement.lang}"><body>${bodies}</body></html>`;
}

async function preparePage(name: string, maxBatchTokens: number, targetLang: string): Promise<PreparedPage> {
  const { window } = new JSDOM(await pageHtml(name));
  Object.assign(globalThis, { Node: window.Node, NodeFilter: window.NodeFilter });
  const { document } = window;
  const sourceLang = normalizeLangCode(document.documentElement.lang);
  const assembler = new PartsAssembler();
  const items: BatchItem[] = [];
  const segments = new Map<string, ReturnType<typeof segment>>();
  let counter = 0;
  for (const block of collectBlocks(document.body, { targetLang })) {
    const el = block.run ? wrapRun(block.run) : block.el;
    const seg = segment(el);
    if (!hasLetters(stripMarkers(seg.text))) continue;
    const id = `${++counter}`;
    segments.set(id, seg);
    items.push(...assembler.split(id, seg.text, maxBatchTokens));
  }
  return { name, sourceLang, items, segments, document };
}

// ---------- Прогон ----------

interface ItemResult {
  id: string;
  source: string;
  translation: string;
  plain: boolean;
  flags: string[];
}

interface RunResult {
  model: string;
  profile: string;
  context: boolean;
  style: StyleId;
  /** Отклонения от списка имён (--names): всего и по именам. */
  nameMisses: number | null;
  nameMissesBy: Record<string, number>;
  page: string;
  sourceLang: string;
  batchTokens: number;
  temperature: number;
  concurrency: number;
  repeat: number;
  blocks: number;
  batches: number;
  requests: number;
  seconds: number;
  firstSeconds: number | null;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  /** Реальные токены промпта / оценка estimateTokens. */
  estimateRatio: number | null;
  /** Скорость генерации без учёта обработки промпта, токенов в секунду. */
  decodeSpeed: number | null;
  splits: number;
  markerFallbacks: number;
  retries: number;
  failedBatches: number;
  errors: string[];
  flagged: number;
  items: ItemResult[];
}

interface Variant {
  context: boolean;
  style: StyleId;
  glossary: GlossaryEntry[];
}

async function runPage(
  page: PreparedPage,
  model: string,
  profile: ModelProfile,
  batchTokens: number,
  concurrency: number,
  repeat: number,
  variant: Variant,
): Promise<RunResult> {
  const requests: RequestStat[] = [];
  const ctx: TranslateContext = {
    baseUrl: argv.server,
    model,
    profile,
    sourceLang: page.sourceLang,
    targetLang: argv.target,
    fetchImpl: meteredFetch(requests),
    style: variant.style,
    glossary: variant.glossary,
  };
  const batches = makeBatches(page.items, batchTokens);
  // Контекст — как в расширении: тексты, стоящие на странице перед первым блоком пачки.
  const backgrounds = new Map<BatchItem[], string>();
  let before = 0;
  for (const batch of batches) {
    backgrounds.set(batch, pickBackground(page.items.slice(0, before).map((i) => i.text)));
    before += batch.length;
  }
  const results: BatchResult = new Map();
  const errors: string[] = [];
  let failedBatches = 0;
  let firstAt: number | null = null;

  const { counts, restore } = captureConsole();
  const t0 = performance.now();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < batches.length) {
      const batch = batches[next++]!;
      try {
        const batchCtx = variant.context ? { ...ctx, background: backgrounds.get(batch) ?? '' } : ctx;
        const done = await translateBatch(batch, batchCtx, () => (firstAt ??= performance.now() - t0));
        for (const [id, value] of done) results.set(id, value);
      } catch (err) {
        failedBatches++;
        errors.push(String((err as Error).message ?? err));
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: concurrency }, worker));
  } finally {
    restore();
  }
  const seconds = (performance.now() - t0) / 1000;

  const items: ItemResult[] = page.items.map((item) => {
    const got = results.get(item.id);
    const translation = got?.text ?? '';
    const plain = got?.plain ?? false;
    const flags = got ? flagsFor(item.text, translation, page.sourceLang, ctx.targetLang, plain) : ['не переведено'];
    // Перевод целого блока (не части) должен собираться обратно в DOM.
    const seg = page.segments.get(item.id);
    if (got && !plain && seg && buildTranslation(seg, translation, page.document, true) === null) flags.push('не собирается в DOM');
    return { id: item.id, source: item.text, translation, plain, flags };
  });

  const sum = (pick: (r: RequestStat) => number): number => requests.reduce((acc, r) => acc + pick(r), 0);
  const promptTokens = sum((r) => r.promptTokens);
  const decoding = requests.filter((r) => r.completionTokens > 1 && r.firstChunk !== null && r.end !== null);
  const decodeSeconds = decoding.reduce((acc, r) => acc + (r.end! - r.firstChunk!) / 1000, 0);

  const names = await namesFor(page.name);
  const misses = names.length ? nameDeviations(items, names) : null;
  return {
    model,
    profile: profile.id,
    context: variant.context,
    style: variant.style,
    nameMisses: misses ? [...misses.values()].reduce((a, b) => a + b, 0) : null,
    nameMissesBy: misses ? Object.fromEntries(misses) : {},
    page: page.name,
    sourceLang: page.sourceLang,
    batchTokens,
    temperature: profile.params.temperature,
    concurrency,
    repeat,
    blocks: new Set(page.items.map((i) => i.id.split('.')[0])).size,
    batches: batches.length,
    requests: requests.length,
    seconds,
    firstSeconds: firstAt === null ? null : firstAt / 1000,
    promptTokens,
    completionTokens: sum((r) => r.completionTokens),
    reasoningTokens: sum((r) => r.reasoningTokens),
    estimateRatio: promptTokens > 0 ? promptTokens / sum((r) => (r.promptTokens > 0 ? r.estimated : 0)) : null,
    decodeSpeed: decodeSeconds > 0 ? decoding.reduce((acc, r) => acc + r.completionTokens, 0) / decodeSeconds : null,
    splits: counts.splits,
    markerFallbacks: counts.markerFallbacks,
    retries: counts.retries,
    failedBatches,
    errors,
    flagged: items.filter((i) => i.flags.length > 0).length,
    items,
  };
}

/** Короткий запрос, чтобы LM Studio загрузила модель до замеров. */
async function warmUp(model: string): Promise<void> {
  const started = performance.now();
  const response = await fetch(`${argv.server}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Hello' }] }),
  });
  if (!response.ok) throw new Error(`Модель ${model} не отвечает: ${response.status} ${await response.text()}`);
  await response.text();
  console.log(`Модель ${model} готова (${((performance.now() - started) / 1000).toFixed(1)} с).`);
}

// ---------- Отчёт ----------

const fmt = (n: number | null, digits = 1): string => (n === null || !Number.isFinite(n) ? '—' : n.toFixed(digits));

function configKey(r: RunResult): string {
  return `${r.model} | ${r.profile} | ${r.batchTokens} | ${r.temperature} | ${r.concurrency} | ${variantLabel(r)}`;
}

function variantLabel(r: Pick<RunResult, 'context' | 'style'>): string {
  return `${r.context ? 'контекст' : 'без контекста'}, ${r.style === 'normal' ? 'обычный' : r.style}`;
}

function summaryTables(runs: RunResult[]): string {
  const lines: string[] = [];
  lines.push('### По страницам', '');
  lines.push(
    '| Модель | Профиль | Вариант | Страница | Язык | Пачка | t° | Парал. | Блоков | Пачек | Запросов | Время, с | Первый, с | Ток. вход | Ток. выход | Генерация, ток/с | Реальные/оценка | Делений | Без меток | Подозр. | Ошибок | Имена не по списку |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  );
  for (const r of runs) {
    const misses = r.nameMisses === null ? '—' : `${r.nameMisses}${r.nameMisses ? ` (${Object.entries(r.nameMissesBy).map(([n, c]) => `${n} ${c}`).join(', ')})` : ''}`;
    lines.push(
      `| ${r.model} | ${r.profile} | ${variantLabel(r)} | ${r.page} | ${r.sourceLang} | ${r.batchTokens} | ${r.temperature} | ${r.concurrency} | ${r.blocks} | ${r.batches} | ${r.requests} | ${fmt(r.seconds)} | ${fmt(r.firstSeconds)} | ${r.promptTokens} | ${r.completionTokens}${r.reasoningTokens ? ` (${r.reasoningTokens} рассужд.)` : ''} | ${fmt(r.decodeSpeed, 0)} | ${fmt(r.estimateRatio, 2)} | ${r.splits} | ${r.markerFallbacks} | ${r.flagged} | ${r.failedBatches} | ${misses} |`,
    );
  }

  lines.push('', '### Итого по настройкам (все страницы)', '');
  lines.push(
    '| Модель | Профиль | Вариант | Пачка | t° | Парал. | Время, с | Первый блок, с (среднее) | Ток. выход | Выход ток/с | Запросов | Делений | Без меток | Подозр. | Ошибок |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  );
  const groups = new Map<string, RunResult[]>();
  for (const r of runs) groups.set(configKey(r), [...(groups.get(configKey(r)) ?? []), r]);
  for (const group of groups.values()) {
    const repeats = new Set(group.map((r) => r.repeat)).size;
    const total = (pick: (r: RunResult) => number): number => group.reduce((acc, r) => acc + pick(r), 0) / repeats;
    const firsts = group.map((r) => r.firstSeconds).filter((x): x is number => x !== null);
    const r0 = group[0]!;
    const seconds = total((r) => r.seconds);
    lines.push(
      `| ${r0.model} | ${r0.profile} | ${variantLabel(r0)} | ${r0.batchTokens} | ${r0.temperature} | ${r0.concurrency} | ${fmt(seconds)} | ${fmt(firsts.reduce((a, b) => a + b, 0) / Math.max(1, firsts.length))} | ${Math.round(total((r) => r.completionTokens))} | ${fmt(total((r) => r.completionTokens) / seconds, 0)} | ${fmt(total((r) => r.requests), 0)} | ${fmt(total((r) => r.splits), 0)} | ${fmt(total((r) => r.markerFallbacks), 0)} | ${fmt(total((r) => r.flagged), 0)} | ${fmt(total((r) => r.failedBatches), 0)} |`,
    );
  }
  return lines.join('\n');
}

function reviewSection(runs: RunResult[]): string {
  const lines: string[] = ['## Переводы', ''];
  for (const r of runs) {
    lines.push(`### ${r.page} — ${configKey(r)}${r.repeat > 1 ? ` — повтор ${r.repeat}` : ''}`, '');
    if (r.errors.length) lines.push(`Ошибки: ${r.errors.join('; ')}`, '');
    for (const item of r.items) {
      const flags = item.flags.length ? ` **[${item.flags.join(', ')}]**` : '';
      lines.push(`- \`${item.id}\`${flags}`, `  - ${item.source}`, `  - ${item.translation || '—'}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- Запуск ----------

async function main(): Promise<void> {
  const pages = argv.pages.split(',').map((s) => s.trim()).filter(Boolean);
  const concurrencies = numbers(argv.concurrency);
  const repeats = Math.max(1, Number(argv.repeat) || 1);
  const label = argv.label || new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runs: RunResult[] = [];

  if (argv.dry) {
    const base = resolveProfile(argv.model![0]!, argv.profile);
    for (const batchTokens of numbers(argv.batch).length ? numbers(argv.batch) : [base.maxBatchTokens]) {
      for (const name of pages) {
        const page = await preparePage(name, batchTokens, argv.target);
        const sizes = makeBatches(page.items, batchTokens).map((b) => b.reduce((acc, i) => acc + estimateTokens(i.text), 0));
        console.log(`${name} пачка=${batchTokens}: частей ${page.items.length}, пачек ${sizes.length}, токенов по оценке: ${sizes.join(' ')}`);
      }
    }
    return;
  }

  if (argv.subs) {
    for (const model of argv.model!) {
      await warmUp(model);
      const base = resolveProfile(model, argv.profile);
      for (const batchTokens of numbers(argv.batch).length ? numbers(argv.batch) : [base.maxBatchTokens]) {
        for (const concurrency of concurrencies) {
          for (const name of pages) {
            for (const kind of list(argv.subs)) console.log(await runSubs(model, name, kind, batchTokens, concurrency, label));
          }
        }
      }
    }
    return;
  }

  if (argv.course) {
    for (const model of argv.model!) {
      await warmUp(model);
      const profile = resolveProfile(model, argv.profile);
      const { summary, markdown } = await runCourseBench(argv.server, model, profile, concurrencies[0] ?? 1);
      console.log(markdown);
      console.log(summary);
      await mkdir(argv.out, { recursive: true });
      await writeFile(`${argv.out}/${label}-course.md`, `${markdown}\n`);
    }
    return;
  }

  if (argv.learn) {
    for (const model of argv.model!) {
      await warmUp(model);
      const { summary, markdown } = await runLearnBench(argv.server, model, resolveProfile(model, argv.profile), argv.target);
      console.log(markdown);
      console.log(summary);
      await mkdir(argv.out, { recursive: true });
      await writeFile(`${argv.out}/${label}-learn.md`, `${markdown}\n`);
    }
    return;
  }

  if (argv.assistant) {
    for (const model of argv.model!) {
      await warmUp(model);
      const profile = resolveProfile(model, argv.profile);
      for (const concurrency of concurrencies) {
        for (const name of pages) {
          const page = await preparePage(name, 1_000_000, argv.target);
          const paragraphs = page.items.map((i) => stripMarkers(i.text).replace(/\s+/g, ' ').trim()).filter(Boolean);
          const { summary, markdown } = await runAssistantBench(
            argv.server,
            model,
            profile,
            { name, title: page.document.title, sourceLang: page.sourceLang, paragraphs },
            argv.target,
            concurrency,
          );
          console.log(summary);
          await mkdir(argv.out, { recursive: true });
          await writeFile(`${argv.out}/${label}-assistant-${name}.md`, `${markdown}\n`);
        }
      }
    }
    return;
  }

  if (argv.terms) {
    for (const model of argv.model!) {
      await warmUp(model);
      for (const name of pages) await runTerms(model, name, label);
    }
    return;
  }

  const contexts = list(argv.context).map((v) => v === 'on');
  const styles = list(argv.style).filter(isStyleId);
  const glossary = await readGlossaryCsv(argv.glossary);
  const variants: Variant[] = contexts.flatMap((context) =>
    styles.map((style) => ({ context, style, glossary })),
  );

  for (const model of argv.model!) {
    await warmUp(model);
    const base = resolveProfile(model, argv.profile);
    const batchSizes = numbers(argv.batch).length ? numbers(argv.batch) : [base.maxBatchTokens];
    const temps = numbers(argv.temp).length ? numbers(argv.temp) : [base.params.temperature];
    for (const batchTokens of batchSizes) {
      for (const temperature of temps) {
        const profile: ModelProfile = { ...base, params: { ...base.params, temperature } };
        for (const concurrency of concurrencies) {
          for (let repeat = 1; repeat <= repeats; repeat++) {
            for (const variant of variants) {
              for (const name of pages) {
                const page = await preparePage(name, batchTokens, argv.target);
                const run = await runPage(page, model, profile, batchTokens, concurrency, repeat, variant);
                runs.push(run);
                console.log(
                  `${model} ${profile.id} пачка=${batchTokens} t=${temperature} парал.=${concurrency} #${repeat} ${variantLabel(run)} ${name}: ` +
                    `${fmt(run.seconds)} с, первый ${fmt(run.firstSeconds)} с, запросов ${run.requests}, ` +
                    `делений ${run.splits}, без меток ${run.markerFallbacks}, подозр. ${run.flagged}, ошибок ${run.failedBatches}` +
                    (run.nameMisses === null ? '' : `, имена не по списку ${run.nameMisses}`),
                );
              }
            }
          }
        }
      }
    }
  }

  await mkdir(argv.out, { recursive: true });
  const summary = summaryTables(runs);
  await writeFile(`${argv.out}/${label}.json`, JSON.stringify(runs, null, 2));
  await writeFile(`${argv.out}/${label}.md`, `# Замеры: ${label}\n\n${summary}\n\n${reviewSection(runs)}`);
  console.log(`\n${summary}\n\nПодробно: ${argv.out}/${label}.md`);
}

// ---------- Субтитры ----------

/** Реплики дорожки из текста страницы: темп речи ~15 знаков в секунду, паузы между предложениями. */
async function subtitleCues(name: string, kind: string): Promise<{ start: number; end: number; text: string }[]> {
  const page = await preparePage(name, 100_000, argv.target);
  const text = page.items.map((i) => stripMarkers(i.text)).join(' ');
  const sentences = text.match(/[^.!?]+[.!?]+["”]?/g)?.map((x) => x.trim()) ?? [text];
  const cues: { start: number; end: number; text: string }[] = [];
  let t = 0;
  if (kind === 'phrase') {
    // Как дорожка-оригинал YouTube (variant=unified): куски по 8 слов со знаками препинания, границы кусков
    // не совпадают с границами предложений, речь почти без пауз.
    const words = sentences.join(' ').split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += 8) {
      const part = words.slice(i, i + 8).join(' ');
      const duration = Math.round((part.length / 15) * 1000);
      cues.push({ start: t, end: t + duration, text: part });
      t += duration + (/[.!?]["”]?$/.test(part) ? 400 : 80);
    }
    return cues;
  }
  for (const sentence of sentences) {
    if (kind === 'asr') {
      for (const word of sentence.toLowerCase().replace(/[.,!?;:"“”]/g, '').split(/\s+/).filter(Boolean)) {
        const duration = 150 + word.length * 55;
        cues.push({ start: t, end: t + duration, text: word });
        t += duration;
      }
      t += 600; // пауза короче порога предложения: границы — по длине, как у речи без пауз
    } else {
      const words = sentence.split(' ');
      const half = Math.ceil(words.length / 2);
      for (const part of [words.slice(0, half).join(' '), words.slice(half).join(' ')].filter(Boolean)) {
        const duration = Math.round((part.length / 15) * 1000);
        cues.push({ start: t, end: t + duration, text: part });
        t += duration;
      }
      t += 400;
    }
  }
  return cues;
}

/** Перевод дорожки субтитров так же, как в расширении: пачки предложений, контекст — 4 предыдущих. */
async function runSubs(model: string, name: string, kind: string, batchTokens: number, concurrency: number, label: string): Promise<string> {
  const profile = resolveProfile(model, argv.profile);
  const page = await preparePage(name, 100_000, argv.target);
  const sentences = buildSentences(await subtitleCues(name, kind), page.sourceLang);
  const items: BatchItem[] = sentences.map((s, i) => ({ id: `y${i}`, text: s.text }));
  const requests: RequestStat[] = [];
  const ctx: TranslateContext = {
    baseUrl: argv.server,
    model,
    profile,
    sourceLang: page.sourceLang,
    targetLang: argv.target,
    fetchImpl: meteredFetch(requests),
  };
  const batches: { items: BatchItem[]; background: string }[] = [];
  let first = 0;
  for (const batch of makeBatches(items, batchTokens)) {
    const previous = sentences.slice(Math.max(0, first - 4), first).map((s) => s.text).join(' ');
    batches.push({ items: batch, background: pickBackground([previous]) });
    first += batch.length;
  }
  const results: BatchResult = new Map();
  const { counts, restore } = captureConsole();
  const t0 = performance.now();
  let firstAt: number | null = null;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < batches.length) {
      const { items: batch, background } = batches[next++]!;
      const done = await translateBatch(batch, { ...ctx, background }, () => (firstAt ??= performance.now() - t0));
      for (const [id, value] of done) results.set(id, value);
    }
  };
  try {
    await Promise.all(Array.from({ length: concurrency }, worker));
  } finally {
    restore();
  }
  const seconds = (performance.now() - t0) / 1000;
  const lengths = sentences.map((s) => s.text.length);
  // Предложение начинается с начала, а не с хвоста прошлого (для дорожек со знаками и заглавными).
  const capital = sentences.filter((s) => /^["“'(«]?\p{Lu}/u.test(s.text)).length;
  const summary =
    `${model} субтитры ${name}/${kind}: предложений ${sentences.length} (средняя длина ${Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length)} зн., ` +
    `макс. ${Math.max(...lengths)}, с заглавной ${Math.round((capital / sentences.length) * 100)} %), пачек ${batches.length}, пачка=${batchTokens}, парал.=${concurrency}: всего ${fmt(seconds)} с, ` +
    `первая строка ${fmt(firstAt === null ? null : firstAt / 1000)} с, запросов ${requests.length}, делений ${counts.splits}, ` +
    `без перевода ${items.filter((i) => !results.get(i.id)).length}`;
  const rows = sentences.map((s, i) => `- \`${(s.start / 1000).toFixed(1)} с\` ${s.text}\n  - ${results.get(`y${i}`)?.text ?? '—'}`);
  await mkdir(argv.out, { recursive: true });
  await writeFile(`${argv.out}/${label}-${name}-${kind}.md`, `# ${summary}\n\n${rows.join('\n')}\n`);
  return summary;
}

/** Поиск имён и терминов на странице: что нашлось, полнота по списку имён, время. */
async function runTerms(model: string, name: string, label: string): Promise<void> {
  const base = resolveProfile(model, argv.profile);
  const page = await preparePage(name, base.maxBatchTokens, argv.target);
  const text = termsSourceText(page.items.map((i) => i.text));
  const answers: string[] = [];
  const t0 = performance.now();
  const found = await extractTerms(text, {
    baseUrl: argv.server,
    model,
    profile: base,
    sourceLang: page.sourceLang,
    targetLang: argv.target,
  }, undefined, (chunk, answer) => answers.push(`### Кусок (${estimateTokens(chunk)} ток.)\n\n${chunk}\n\n**Ответ:**\n\n${answer}\n`));
  const seconds = (performance.now() - t0) / 1000;
  const names = await namesFor(name);
  const foundSources = new Set(found.map((t) => t.source.toLowerCase()));
  const hit = names.filter((n) => foundSources.has(n.source.toLowerCase()) || found.some((t) => t.source.toLowerCase().includes(n.source.toLowerCase())));
  const missed = names.filter((n) => !hit.includes(n));
  console.log(`\n${model} ${name}: ${fmt(seconds)} с, найдено ${found.length}` + (names.length ? `, из списка ${hit.length}/${names.length}` : ''));
  for (const t of found) console.log(`  ${t.source} → ${t.target}`);
  if (missed.length) console.log(`  не найдены: ${missed.map((n) => n.source).join(', ')}`);
  await mkdir(argv.out, { recursive: true });
  await writeFile(`${argv.out}/${label}-${name}-terms.csv`, glossaryToCsv(found));
  await writeFile(`${argv.out}/${label}-${name}-terms.md`, answers.join('\n'));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
