/**
 * Замер для курсов (ROADMAP шаг 8): 10 уроков academy.claude.com переводятся так же, как в расширении
 * (сборщик блоков, метки, пачки, контекст), без встроенного глоссария и с ним.
 *
 *   npm run bench -- --model hy-mt3-7b --course --concurrency 2
 *
 * Уроки скачиваются один раз в data/course-src (папка в .gitignore): чужой текст в репозиторий не попадает.
 * Считается:
 * - соблюдение терминов: в скольких блоках с термином глоссария перевод содержит его перевод
 *   (сравнение по началу слов — русские окончания меняются); названия (Claude…) — точное совпадение;
 * - «Клод» вместо Claude;
 * - названия кнопок с оригиналом в скобках — список для проверки глазами;
 * - время перевода урока.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import {
  PartsAssembler,
  findTerms,
  hasLetters,
  makeBatches,
  pickBackground,
  presetGlossary,
  stripMarkers,
  translateBatch,
  type BatchItem,
  type BatchResult,
  type GlossaryEntry,
  type ModelProfile,
} from '@lm-translate/core';
import { collectBlocks, wrapRun } from '../../src/content/collector';
import { HINT_CLASS, buildTranslation, segment, type Segment } from '../../src/content/segmenter';

const SRC_DIR = 'data/course-src';
const BASE = 'https://academy.claude.com/courses/';

/** Уроки, на которых составлялся план шага 8: обычные (Claude 101) и для разработчиков (Claude Code in Action). */
export const LESSONS = [
  'claude-101/what-is-claude',
  'claude-101/your-first-conversation-with-claude',
  'claude-101/getting-better-results',
  'claude-101/claude-desktop-app-chat-cowork-code',
  'claude-101/introduction-to-projects',
  'claude-101/creating-with-artifacts',
  'claude-101/working-with-skills',
  'claude-101/connecting-your-tools',
  'claude-code-in-action/hooks',
  'claude-code-in-action/github-actions-and-code-review',
];

async function lessonHtml(path: string): Promise<string> {
  const file = `${SRC_DIR}/${path.replace('/', '--')}.html`;
  if (existsSync(file)) return readFile(file, 'utf8');
  // Общий заголовок браузера, без сведений о пользователе.
  const response = await fetch(BASE + path, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  const html = await response.text();
  await mkdir(SRC_DIR, { recursive: true });
  await writeFile(file, html);
  return html;
}

interface Lesson {
  path: string;
  document: Document;
  items: BatchItem[];
  segments: Map<string, Segment>;
}

/** Блоки урока: только сам урок (article), без меню и подвала — их переводит любая страница. */
async function prepareLesson(path: string, maxBatchTokens: number): Promise<Lesson> {
  const { window } = new JSDOM(await lessonHtml(path));
  Object.assign(globalThis, { Node: window.Node, NodeFilter: window.NodeFilter });
  const { document } = window;
  const root = document.querySelector('article') ?? document.body;
  const assembler = new PartsAssembler();
  const items: BatchItem[] = [];
  const segments = new Map<string, Segment>();
  let counter = 0;
  for (const block of collectBlocks(root, { targetLang: 'ru' })) {
    const el = block.run ? wrapRun(block.run) : block.el;
    const seg = segment(el);
    if (!hasLetters(stripMarkers(seg.text))) continue;
    const id = `${++counter}`;
    segments.set(id, seg);
    items.push(...assembler.split(id, seg.text, maxBatchTokens));
  }
  return { path, document, items, segments };
}

async function translateLesson(
  lesson: Lesson,
  server: string,
  model: string,
  profile: ModelProfile,
  glossary: GlossaryEntry[],
  concurrency: number,
): Promise<{ results: BatchResult; seconds: number }> {
  const ctx = { baseUrl: server, model, profile, sourceLang: 'en', targetLang: 'ru', glossary, style: 'normal' as const };
  const batches = makeBatches(lesson.items, profile.maxBatchTokens);
  const backgrounds = new Map<BatchItem[], string>();
  let before = 0;
  for (const batch of batches) {
    backgrounds.set(batch, pickBackground(lesson.items.slice(0, before).map((i) => i.text)));
    before += batch.length;
  }
  const results: BatchResult = new Map();
  const t0 = performance.now();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < batches.length) {
      const batch = batches[next++]!;
      const done = await translateBatch(batch, { ...ctx, background: backgrounds.get(batch) ?? '' }, () => {});
      for (const [id, value] of done) results.set(id, value);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { results, seconds: (performance.now() - t0) / 1000 };
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** Перевод содержит перевод термина: каждое слово — по началу (без 2 последних букв, не короче 3). */
export function hasTarget(translation: string, entry: GlossaryEntry): boolean {
  if (entry.source === entry.target) return translation.includes(entry.target);
  const text = norm(translation);
  return norm(entry.target)
    .split(/\s+/)
    .every((word) => text.includes(word.length <= 3 ? word : word.slice(0, Math.max(3, word.length - 2))));
}

interface TermStat {
  total: number;
  kept: number;
}

interface VariantResult {
  seconds: number;
  terms: Map<string, TermStat>;
  klod: number;
  hints: string[];
  failed: number;
}

/** Текст блока целиком: части одного блока (PartsAssembler) склеиваются по порядку. */
function blockTexts(lesson: Lesson, results: BatchResult): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of lesson.items) {
    const blockId = item.id.split('.')[0]!;
    const text = results.get(item.id)?.text ?? '';
    out.set(blockId, out.has(blockId) ? `${out.get(blockId)} ${text}` : text);
  }
  return out;
}

export async function runCourseBench(
  server: string,
  model: string,
  profile: ModelProfile,
  concurrency: number,
): Promise<{ summary: string; markdown: string }> {
  const preset = presetGlossary('ru');
  const variants: Array<[string, GlossaryEntry[]]> = [
    ['без глоссария', []],
    ['встроенный глоссарий', preset],
  ];
  const lessons: Lesson[] = [];
  for (const path of LESSONS) lessons.push(await prepareLesson(path, profile.maxBatchTokens));

  const byVariant = new Map<string, VariantResult>();
  for (const [name, glossary] of variants) {
    const result: VariantResult = { seconds: 0, terms: new Map(), klod: 0, hints: [], failed: 0 };
    for (const lesson of lessons) {
      const { results, seconds } = await translateLesson(lesson, server, model, profile, glossary, concurrency);
      result.seconds += seconds;
      const texts = blockTexts(lesson, results);
      for (const [id, seg] of lesson.segments) {
        const translation = texts.get(id) ?? '';
        if (!translation) {
          result.failed++;
          continue;
        }
        const source = stripMarkers(seg.text);
        for (const entry of findTerms([source], preset)) {
          const stat = result.terms.get(entry.source) ?? { total: 0, kept: 0 };
          stat.total++;
          if (hasTarget(stripMarkers(translation), entry)) stat.kept++;
          result.terms.set(entry.source, stat);
        }
        result.klod += (translation.match(/Клод/g) ?? []).length;
        if (glossary.length > 0 && seg.labels.size > 0) {
          const nodes = buildTranslation(seg, translation, lesson.document, true, true) ?? [];
          const box = lesson.document.createElement('span');
          box.append(...nodes);
          for (const hint of box.querySelectorAll(`.${HINT_CLASS}`)) {
            result.hints.push(`${(hint.previousSibling?.textContent ?? '').trim()}${hint.textContent}`);
          }
        }
      }
    }
    byVariant.set(name, result);
  }

  const totals = (r: VariantResult) => [...r.terms.values()].reduce((a, s) => ({ total: a.total + s.total, kept: a.kept + s.kept }), { total: 0, kept: 0 });
  const pct = (a: number, b: number) => (b === 0 ? '—' : `${Math.round((a / b) * 100)} %`);
  const lines: string[] = [
    `## Курсы: ${LESSONS.length} уроков academy.claude.com, ${model}, параллельно ${concurrency}`,
    '',
    '| Вариант | Термины как в глоссарии | «Клод» | Время, с (на урок) | Блоков без перевода |',
    '|---|---|---|---|---|',
  ];
  for (const [name, r] of byVariant) {
    const t = totals(r);
    lines.push(`| ${name} | ${t.kept} из ${t.total} (${pct(t.kept, t.total)}) | ${r.klod} | ${r.seconds.toFixed(1)} (${(r.seconds / LESSONS.length).toFixed(1)}) | ${r.failed} |`);
  }
  lines.push('', '### По терминам (без глоссария → с глоссарием)', '', '| Термин | Вхождений | Без | С |', '|---|---|---|---|');
  const off = byVariant.get('без глоссария')!;
  const on = byVariant.get('встроенный глоссарий')!;
  const sorted = [...on.terms.entries()].sort((a, b) => b[1].total - a[1].total);
  for (const [term, s] of sorted) {
    const o = off.terms.get(term) ?? { total: 0, kept: 0 };
    lines.push(`| ${term} | ${s.total} | ${pct(o.kept, o.total)} | ${pct(s.kept, s.total)} |`);
  }
  lines.push('', `### Названия кнопок с оригиналом (${on.hints.length})`, '', ...on.hints.map((h) => `- ${h}`));
  const summary = [...byVariant].map(([name, r]) => `${name}: термины ${pct(totals(r).kept, totals(r).total)}, «Клод» ${r.klod}, ${r.seconds.toFixed(1)} с`).join('; ');
  return { summary, markdown: lines.join('\n') };
}
