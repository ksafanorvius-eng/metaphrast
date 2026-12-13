/**
 * Контекст для перевода (ROADMAP шаг 3): 1–2 абзаца, которые стоят на странице перед пачкой.
 * Модель получает их как фон, чтобы в начале пачки сохранялись род, обращения и имена.
 */
import { splitOversized, splitSentences } from './batcher';
import { estimateTokens } from './lang';
import { stripMarkers } from './markers';

/** Сколько абзацев брать. */
export const BACKGROUND_BLOCKS = 2;
/** Наибольший объём контекста в токенах (по estimateTokens). Учитывается в пределе пачки. */
export const BACKGROUND_MAX_TOKENS = 300;
/** Блок короче — меню, подпись, кнопка, а не абзац: в контекст не берётся. */
export const BACKGROUND_MIN_LETTERS = 40;
/** Для китайского и японского — в иероглифах и кане (в них больше смысла на знак). */
export const BACKGROUND_MIN_CJK = 15;

const LETTER = /\p{L}/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/** Похож ли текст на абзац, а не на пункт меню. */
export function isProse(text: string): boolean {
  const letters = text.match(LETTER)?.length ?? 0;
  const cjk = text.match(CJK)?.length ?? 0;
  return letters >= BACKGROUND_MIN_LETTERS || cjk >= BACKGROUND_MIN_CJK;
}

/**
 * Контекст из текстов, стоящих перед пачкой (в порядке документа, ближайший — последний).
 * Берёт до BACKGROUND_BLOCKS последних абзацев (короткие блоки пропускает), без меток.
 * Если они длиннее maxTokens, остаётся конец: целые предложения с конца, а предложение длиннее
 * лимита режется по запятым и пробелам. Пустая строка — контекста нет.
 */
export function pickBackground(
  previous: readonly string[],
  maxTokens = BACKGROUND_MAX_TOKENS,
  maxBlocks = BACKGROUND_BLOCKS,
): string {
  const picked: string[] = [];
  for (let i = previous.length - 1; i >= 0 && picked.length < maxBlocks; i--) {
    const text = stripMarkers(previous[i] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (isProse(text)) picked.unshift(text);
  }
  const kept: string[] = [];
  let tokens = 0;
  for (let i = picked.length - 1; i >= 0; i--) {
    const text = picked[i]!;
    const cost = estimateTokens(text);
    if (tokens + cost <= maxTokens) {
      kept.unshift(text);
      tokens += cost;
      continue;
    }
    const tail = tailWithin(text, maxTokens - tokens);
    if (tail) kept.unshift(tail);
    break;
  }
  return kept.join('\n\n');
}

/** Конец текста не длиннее budget токенов: целые предложения с конца. */
function tailWithin(text: string, budget: number): string {
  if (budget <= 0) return '';
  const sentences = splitSentences(text);
  let tail = '';
  for (let i = sentences.length - 1; i >= 0; i--) {
    const next = sentences[i]! + tail;
    if (estimateTokens(next.trim()) > budget) {
      // Ни одно предложение целиком не входит — берём конец последнего, порезанного по запятым и пробелам.
      if (!tail) return splitOversized(sentences[i]!, budget).at(-1) ?? '';
      break;
    }
    tail = next;
  }
  return tail.trim();
}
