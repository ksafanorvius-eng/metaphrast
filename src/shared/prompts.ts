/**
 * Шаблоны промптов.
 *
 * Hy-MT3: дословно из README https://github.com/Tencent-Hunyuan/Hy-MT3,
 * раздел «Hy-MT3 Translation Task Instruction Examples (Chinese-English Comparison)».
 * В README шаблоны записаны в markdown-таблице, поэтому при переносе:
 *   `<br>` → перевод строки; оформление (`**жирный**`, `*курсив*`, обратные кавычки) убрано —
 *   именно так выглядит промпт в python-примере README. Остальной текст, пробелы
 *   и пунктуация не менялись. Системного промпта у Hy-MT3 нет.
 */
import type { GlossaryEntry } from './glossary';
import { getLanguage, isChinese, languageName } from './lang';

// ---------- Hy-MT3 ----------

/** Default Translation. */
export const HY_DEFAULT_EN =
  'Translate the following text into {target_lang}. Note that you should only output the translated result without any additional explanation:\n\n{source_text}';
export const HY_DEFAULT_ZH = '将以下文本翻译为 {target_lang}，注意只需要输出翻译后的结果，不要额外解释：\n\n{source_text}';

/** Delimiters. */
export const HY_DELIMITERS_EN =
  'Please accurately translate the following text into {target_lang}.\nYou must retain the exact same number of delimiters in the translation. Strictly do not omit, escape, or translate these symbols, and pay close attention to their placement.\n\n{source_text}';
export const HY_DELIMITERS_ZH =
  '请将以下文本准确翻译为 {target_lang}。\n你必须在译文中保留等量的分隔符，绝对不可遗漏、转义或翻译该符号，并注意分隔符的位置。\n\n{source_text}';

/**
 * Terminology: заголовок, строки терминов «{text} translates to {text}» (первый {text} — термин,
 * второй — его перевод), затем инструкция. Части склеиваются переводом строки (`<br>` в README),
 * поэтому в английском шаблоне перед инструкцией пустая строка, а в китайском — нет.
 */
export const HY_TERMS_HEADER_EN = 'Reference the following translations:';
export const HY_TERM_LINE_EN = '{text} translates to {text}';
export const HY_TERMS_TAIL_EN =
  '\nTranslate the following text into {target_lang}. Note that you must ONLY output the translated result without any additional explanation:\n\n{source_text}';
export const HY_TERMS_HEADER_ZH = '参考下面的翻译：';
export const HY_TERM_LINE_ZH = '{text} 翻译成 {text}';
export const HY_TERMS_TAIL_ZH = '将以下文本翻译为 {target_lang}，注意只需要输出翻译后的结果，不要额外解释：\n\n{source_text}';

/** Подставляет значения. Каждое поле заменяется один раз и по порядку, поэтому текст страницы не сканируется. */
function fill(template: string, targetLang: string, sourceText: string): string {
  return template.replace('{target_lang}', () => targetLang).replace('{source_text}', () => sourceText);
}

/** Строки терминов по шаблону Terminology: «термин translates to перевод». */
function termLines(terms: readonly GlossaryEntry[], zh: boolean): string {
  // Шаблон делится по плейсхолдерам, а не заменяется дважды: в самом термине тоже может быть «{text}».
  const [before = '', middle = '', after = ''] = (zh ? HY_TERM_LINE_ZH : HY_TERM_LINE_EN).split('{text}');
  return terms.map((t) => before + t.source + middle + t.target + after).join('\n');
}

/**
 * Промпт Hy-MT3 (одно user-сообщение). README: в китайских промптах — китайские названия языков,
 * в английских — английские. Китайский шаблон берём, если исходный или целевой язык китайский.
 *
 * terms — термины глоссария, найденные в этих текстах:
 * - один блок — шаблон Terminology целиком;
 * - пачка с разделителями — заголовок и строки терминов из Terminology, а затем шаблон Delimiters
 *   вместо инструкции Terminology (в README нет шаблона, где есть и термины, и разделители).
 */
export function buildHyPrompt(
  texts: readonly string[],
  sourceLang: string,
  targetLang: string,
  delimiter: string,
  terms: readonly GlossaryEntry[] = [],
): string {
  const zh = isChinese(sourceLang) || isChinese(targetLang);
  const target = getLanguage(targetLang);
  const targetName = zh ? (target?.hyZhName ?? languageName(targetLang)) : (target?.hyName ?? languageName(targetLang));
  const termsBlock = terms.length > 0 ? `${zh ? HY_TERMS_HEADER_ZH : HY_TERMS_HEADER_EN}\n${termLines(terms, zh)}\n` : '';
  if (texts.length === 1) {
    if (termsBlock) return termsBlock + fill(zh ? HY_TERMS_TAIL_ZH : HY_TERMS_TAIL_EN, targetName, texts[0] ?? '');
    return fill(zh ? HY_DEFAULT_ZH : HY_DEFAULT_EN, targetName, texts[0] ?? '');
  }
  // Между терминами и инструкцией — тот же разрыв, что в шаблоне Terminology.
  const gap = termsBlock && !zh ? '\n' : '';
  return termsBlock + gap + fill(zh ? HY_DELIMITERS_ZH : HY_DELIMITERS_EN, targetName, texts.join(delimiter));
}

// ---------- Универсальные модели (режим json) ----------

/** Системный промпт — дословно из SPEC.md, раздел «Универсальные модели». */
export const GENERAL_SYSTEM_PROMPT = `You are a professional translator. Translate every item from {source_lang} into {target_lang}.
Rules:
- Return only JSON matching the schema {"items":[{"id":number,"text":string}]}, same ids, same order.
- Keep tags like <1>...</1> and <x2/> exactly as they are; wrap them around the corresponding translated words.
- Do not translate code, URLs, file names, usernames.
- Keep numbers, units and proper names accurate. Write natural, fluent {target_lang}, not word-for-word.
- No explanations, notes or text outside the JSON.
{glossary_block}`;

export interface JsonItem {
  id: number;
  text: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Блок глоссария для системного промпта (SPEC.md): заголовок и строки `source → target`. */
export const GLOSSARY_BLOCK_HEADER = 'Use these translations for terms:';

export function glossaryBlock(terms: readonly GlossaryEntry[]): string {
  if (terms.length === 0) return '';
  return [GLOSSARY_BLOCK_HEADER, ...terms.map((t) => `${t.source} → ${t.target}`)].join('\n');
}

export function buildGeneralMessages(
  items: readonly JsonItem[],
  sourceLang: string,
  targetLang: string,
  noThinkSuffix?: string,
  terms: readonly GlossaryEntry[] = [],
): ChatMessage[] {
  const system = GENERAL_SYSTEM_PROMPT.replaceAll('{source_lang}', () => languageName(sourceLang))
    .replaceAll('{target_lang}', () => languageName(targetLang))
    .replace('{glossary_block}', () => glossaryBlock(terms))
    .trimEnd();
  let user = JSON.stringify({ items });
  if (noThinkSuffix) user += `\n${noThinkSuffix}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** JSON Schema для `response_format` (структурированный вывод LM Studio). */
export const TRANSLATION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, text: { type: 'string' } },
        required: ['id', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;
