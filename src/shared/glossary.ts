/**
 * Глоссарий: пары «исходный термин → перевод» (SPEC.md, «Настройки пользователя»).
 * Хранится в chrome.storage.local. В промпт попадают только термины, которые есть в текущей пачке.
 */
import { stripMarkers } from './markers';

export interface GlossaryEntry {
  source: string;
  target: string;
}

export const GLOSSARY_KEY = 'glossary';

/** Убирает пустые и повторные термины (повтор — тот же исходный термин без учёта регистра; побеждает последний). */
export function cleanGlossary(entries: readonly GlossaryEntry[]): GlossaryEntry[] {
  const bySource = new Map<string, GlossaryEntry>();
  for (const { source, target } of entries) {
    const s = source.trim();
    const t = target.trim();
    if (!s || !t) continue;
    bySource.delete(s.toLowerCase()); // новая пара встаёт на место последней
    bySource.set(s.toLowerCase(), { source: s, target: t });
  }
  return [...bySource.values()];
}

export async function getGlossary(): Promise<GlossaryEntry[]> {
  const stored = (await chrome.storage.local.get(GLOSSARY_KEY))[GLOSSARY_KEY] as unknown;
  if (!Array.isArray(stored)) return [];
  return cleanGlossary(
    stored.filter(
      (e): e is GlossaryEntry =>
        typeof (e as GlossaryEntry | null)?.source === 'string' && typeof (e as GlossaryEntry).target === 'string',
    ),
  );
}

export async function saveGlossary(entries: readonly GlossaryEntry[]): Promise<void> {
  await chrome.storage.local.set({ [GLOSSARY_KEY]: cleanGlossary(entries) });
}

// ---------- Поиск терминов в тексте ----------

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Письменности без пробелов между словами: там термин ищется как подстрока. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const patternCache = new Map<string, RegExp>();

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Регулярка для термина: без учёта регистра; пробелы внутри — любые пробельные символы.
 * Если термин начинается или кончается буквой, рядом с ним не должно быть других букв:
 * «API» не находится в «capital». Для китайского и японского границ слов нет — ищем подстроку.
 */
function termPattern(term: string): RegExp {
  let re = patternCache.get(term);
  if (re) return re;
  const body = term.trim().split(/\s+/).map(escapeRegExp).join('\\s+');
  const first = term.trim()[0] ?? '';
  const last = term.trim().slice(-1);
  const before = WORD_CHAR.test(first) && !NO_SPACES.test(first) ? '(?<![\\p{L}\\p{N}])' : '';
  const after = WORD_CHAR.test(last) && !NO_SPACES.test(last) ? '(?![\\p{L}\\p{N}])' : '';
  re = new RegExp(`${before}${body}${after}`, 'iu');
  if (patternCache.size > 5000) patternCache.clear();
  patternCache.set(term, re);
  return re;
}

/** Термины глоссария, которые встречаются хотя бы в одном из текстов (метки <1>…</1> не мешают). */
export function findTerms(texts: readonly string[], glossary: readonly GlossaryEntry[]): GlossaryEntry[] {
  if (glossary.length === 0 || texts.length === 0) return [];
  const plain = texts.map(stripMarkers);
  return glossary.filter((entry) => {
    const re = termPattern(entry.source);
    return plain.some((text) => re.test(text));
  });
}

/** Подпись найденных терминов для ключа кэша: перевод с другим глоссарием — другой перевод. */
export function termsSignature(terms: readonly GlossaryEntry[]): string {
  return terms.map((t) => `${t.source}\u0002${t.target}`).join('\u0003');
}

// ---------- CSV ----------

function csvField(value: string): string {
  return /[",;\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** CSV с заголовком source,target и BOM (чтобы Excel открыл кириллицу правильно). */
export function glossaryToCsv(entries: readonly GlossaryEntry[]): string {
  const lines = ['source,target', ...entries.map((e) => `${csvField(e.source)},${csvField(e.target)}`)];
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Разбирает CSV (RFC 4180: кавычки, "" внутри кавычек, переводы строк в кавычках). */
export function parseCsv(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === separator) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Глоссарий из CSV: две колонки «термин, перевод». Разделитель — запятая или точка с запятой
 * (так сохраняет русский Excel). Строка-заголовок source,target пропускается.
 */
export function glossaryFromCsv(text: string): GlossaryEntry[] {
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const separator = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const rows = parseCsv(clean, separator);
  const header = rows[0]?.map((c) => c.trim().toLowerCase());
  if (header?.[0] === 'source' && header[1] === 'target') rows.shift();
  return cleanGlossary(rows.map(([source = '', target = '']) => ({ source, target })));
}
