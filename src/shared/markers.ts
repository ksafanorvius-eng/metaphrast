/**
 * Метки inline-элементов в тексте для модели (SPEC.md, «Алгоритм», шаг 2):
 * `<1>…</1>` — парный элемент (ссылка, жирный), `<x2/>` — одиночный (br, img, inline-code).
 * Чистые функции без DOM: используются и в service worker (проверка ответа), и в content script (сборка).
 */

export type MarkerToken =
  | { kind: 'text'; text: string }
  | { kind: 'open'; id: number }
  | { kind: 'close'; id: number }
  | { kind: 'atom'; id: number };

/** Допускаем пробелы, которые модели иногда вставляют: `< 1 >`, `</ 1>`, `<x2 />`, `<X2>`. */
const MARKER_RE = /<\s*(\/?)\s*(\d+)\s*>|<\s*x\s*(\d+)\s*\/?\s*>/gi;

export function hasMarkerLikeText(text: string): boolean {
  MARKER_RE.lastIndex = 0;
  return MARKER_RE.test(text);
}

export function tokenize(text: string): MarkerToken[] {
  const tokens: MarkerToken[] = [];
  let last = 0;
  for (const match of text.matchAll(MARKER_RE)) {
    const index = match.index;
    if (index > last) tokens.push({ kind: 'text', text: text.slice(last, index) });
    if (match[3] !== undefined) tokens.push({ kind: 'atom', id: Number(match[3]) });
    else tokens.push({ kind: match[1] ? 'close' : 'open', id: Number(match[2]) });
    last = index + match[0].length;
  }
  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) });
  return tokens;
}

interface MarkerSpec {
  pairs: Set<number>;
  atoms: Set<number>;
}

function specOf(source: string): MarkerSpec {
  const spec: MarkerSpec = { pairs: new Set(), atoms: new Set() };
  for (const token of tokenize(source)) {
    if (token.kind === 'open') spec.pairs.add(token.id);
    else if (token.kind === 'atom') spec.atoms.add(token.id);
  }
  return spec;
}

/**
 * Перевод содержит те же метки, что исходный текст: каждый id ровно один раз,
 * парные метки правильно вложены, лишних id нет. Порядок может меняться.
 */
export function validateMarkers(source: string, translation: string): boolean {
  const spec = specOf(source);
  const seen = new Set<number>();
  const stack: number[] = [];
  for (const token of tokenize(translation)) {
    switch (token.kind) {
      case 'open':
        if (!spec.pairs.has(token.id) || seen.has(token.id)) return false;
        seen.add(token.id);
        stack.push(token.id);
        break;
      case 'close':
        if (stack.pop() !== token.id) return false;
        break;
      case 'atom':
        if (!spec.atoms.has(token.id) || seen.has(token.id)) return false;
        seen.add(token.id);
        break;
      case 'text':
        break;
    }
  }
  return stack.length === 0 && seen.size === spec.pairs.size + spec.atoms.size;
}

/** Текст без меток — запасной вариант, когда модель сломала разметку. */
export function stripMarkers(text: string): string {
  return text.replace(MARKER_RE, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/** Есть ли в тексте метки. */
export function hasMarkers(text: string): boolean {
  return tokenize(text).some((t) => t.kind !== 'text');
}

/**
 * Глубина вложенности парных меток в каждой позиции: depth[i] — сколько пар открыто перед символом i.
 * Нужна, чтобы делить длинный блок по предложениям только вне меток.
 */
export function markerDepthAt(text: string): (index: number) => number {
  const changes: { at: number; depth: number }[] = [];
  let depth = 0;
  for (const match of text.matchAll(MARKER_RE)) {
    if (match[3] !== undefined) continue;
    depth += match[1] ? -1 : 1;
    changes.push({ at: match.index + match[0].length, depth });
  }
  return (index) => {
    let current = 0;
    for (const change of changes) {
      if (change.at > index) break;
      current = change.depth;
    }
    return current;
  };
}
