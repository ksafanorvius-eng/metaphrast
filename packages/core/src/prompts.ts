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
import { activeStyle, type StyleId } from './styles';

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

/**
 * Structured Data 2 — перевод с фоновой информацией. Используется для контекста: фон — предыдущие абзацы
 * страницы (ROADMAP шаг 3).
 */
export const HY_BACKGROUND_EN =
  '[Background Information]\n{background_text}\n\nPlease translate the following text into {target_lang}, taking the provided background information into consideration.\n\n[Source Text]\n{source_text}';
export const HY_BACKGROUND_ZH = '【背景信息】\n{background_text}\n\n请结合背景信息将以下文本翻译为 {target_lang}。\n\n【待翻译文本】\n{source_text}';

/** Style. */
export const HY_STYLE_EN =
  'Please translate the following text into {target_lang}. Note that the translation style must strictly conform to [{target_style}]:\n\n{source_text}';
export const HY_STYLE_ZH = '请将以下文本翻译为 {target_lang}。\n注意翻译的风格要严格符合【{target_style}】\n\n{source_text}';

/**
 * Personalization: текст, затем нумерованные пожелания `{user_preferences}` и последним пунктом — перевод.
 * Здесь — части шаблона; пункты нумеруются при сборке (в английском «1. », в китайском «1、»).
 */
export const HY_PERSONAL_SOURCE_EN = '[Source Text]\n{source_text}\n\n[Translation Tasks]';
export const HY_PERSONAL_LAST_EN = 'Translate the [Source Text] into {target_lang}.';
export const HY_PERSONAL_SOURCE_ZH = '【待翻译文本】\n{source_text}\n\n【翻译任务】';
export const HY_PERSONAL_LAST_ZH = '将【待翻译文本】翻译为 {target_lang}。';

/**
 * Части шаблонов для сочетаний, которых в README нет (контекст или стиль вместе с разделителями
 * и терминами): начало Structured Data 2 до инструкции и фраза о стиле из шаблона Style.
 */
export const HY_BACKGROUND_HEAD_EN = '[Background Information]\n{background_text}\n\n';
export const HY_BACKGROUND_HEAD_ZH = '【背景信息】\n{background_text}\n\n';
export const HY_STYLE_NOTE_EN = 'Note that the translation style must strictly conform to [{target_style}].';
export const HY_STYLE_NOTE_ZH = '注意翻译的风格要严格符合【{target_style}】';

interface Fields {
  target_lang?: string;
  source_text?: string;
  background_text?: string;
  target_style?: string;
}

/**
 * Подставляет значения за один проход по шаблону: подставленный текст страницы
 * (в нём может встретиться «{target_lang}» или «$&») повторно не сканируется.
 */
function fill(template: string, fields: Fields): string {
  return template.replace(/\{(target_lang|source_text|background_text|target_style)\}/g, (all, name: keyof Fields) => fields[name] ?? all);
}

/** Вставляет фразу о стиле отдельной строкой после инструкции — перед пустой строкой, за которой идёт текст. */
function withStyleNote(template: string, note: string): string {
  const at = template.lastIndexOf('\n\n', template.indexOf('{source_text}'));
  return `${template.slice(0, at)}\n${note}${template.slice(at)}`;
}

/** Строки терминов по шаблону Terminology: «термин translates to перевод». */
function termLines(terms: readonly GlossaryEntry[], zh: boolean): string {
  // Шаблон делится по плейсхолдерам, а не заменяется дважды: в самом термине тоже может быть «{text}».
  const [before = '', middle = '', after = ''] = (zh ? HY_TERM_LINE_ZH : HY_TERM_LINE_EN).split('{text}');
  return terms.map((t) => before + t.source + middle + t.target + after).join('\n');
}

export interface PromptExtras {
  /** Предыдущие абзацы страницы — фон для перевода (не переводится). */
  background?: string;
  /** Стиль перевода; normal и отсутствие — промпт как без стиля. */
  style?: StyleId;
}

/**
 * Промпт Hy-MT3 (одно user-сообщение). README: в китайских промптах — китайские названия языков,
 * в английских — английские. Китайский шаблон берём, если исходный или целевой язык китайский.
 *
 * Без терминов, фона и стиля — шаблоны Default Translation (один блок) и Delimiters (пачка). Иначе:
 * - terms — термины глоссария, найденные в этих текстах. Один блок — шаблон Terminology целиком;
 *   пачка — заголовок и строки терминов из Terminology, затем шаблон Delimiters
 *   (в README нет шаблона, где есть и термины, и разделители);
 * - background — один блок без терминов: шаблон Structured Data 2 целиком; иначе его начало
 *   «[Background Information]» с фоном ставится перед остальным промптом;
 * - style — один блок без терминов и фона: шаблон Style целиком; иначе фраза о стиле из шаблона Style
 *   добавляется после инструкции (замер шага 3: так же надёжно, как шаблон Personalization со стилем
 *   и требованием разделителей, и сочетается с фоном и терминами — docs/benchmark.md).
 */
export function buildHyPrompt(
  texts: readonly string[],
  sourceLang: string,
  targetLang: string,
  delimiter: string,
  terms: readonly GlossaryEntry[] = [],
  extras: PromptExtras = {},
): string {
  const zh = isChinese(sourceLang) || isChinese(targetLang);
  const target = getLanguage(targetLang);
  const targetName = zh ? (target?.hyZhName ?? languageName(targetLang)) : (target?.hyName ?? languageName(targetLang));
  const style = activeStyle(extras.style);
  const fields: Fields = {
    target_lang: targetName,
    source_text: texts.length === 1 ? (texts[0] ?? '') : texts.join(delimiter),
    background_text: extras.background?.trim() ?? '',
    target_style: style ? (zh ? style.zh : style.en) : '',
  };
  const background = Boolean(fields.background_text);
  const termsBlock = terms.length > 0 ? `${zh ? HY_TERMS_HEADER_ZH : HY_TERMS_HEADER_EN}\n${termLines(terms, zh)}\n` : '';

  let head = '';
  let template: string;
  if (texts.length === 1) {
    if (termsBlock) {
      template = zh ? HY_TERMS_TAIL_ZH : HY_TERMS_TAIL_EN;
      if (background) head = fill(zh ? HY_BACKGROUND_HEAD_ZH : HY_BACKGROUND_HEAD_EN, fields);
      head += termsBlock;
    } else if (background) {
      template = zh ? HY_BACKGROUND_ZH : HY_BACKGROUND_EN;
    } else if (style) {
      return fill(zh ? HY_STYLE_ZH : HY_STYLE_EN, fields);
    } else {
      template = zh ? HY_DEFAULT_ZH : HY_DEFAULT_EN;
    }
  } else {
    template = zh ? HY_DELIMITERS_ZH : HY_DELIMITERS_EN;
    if (background) head = fill(zh ? HY_BACKGROUND_HEAD_ZH : HY_BACKGROUND_HEAD_EN, fields);
    // Между терминами и инструкцией — тот же разрыв, что в шаблоне Terminology.
    head += termsBlock + (termsBlock && !zh ? '\n' : '');
  }
  if (style) template = withStyleNote(template, zh ? HY_STYLE_NOTE_ZH : HY_STYLE_NOTE_EN);
  return head + fill(template, fields);
}

/** Шаблон Personalization: текст, пожелания по номерам, последний пункт — перевод. */
function personalization(preferences: readonly string[], fields: Fields, zh: boolean): string {
  const tasks = [...preferences, zh ? HY_PERSONAL_LAST_ZH : HY_PERSONAL_LAST_EN];
  const lines = tasks.map((task, i) => `${i + 1}${zh ? '、' : '. '}${task}`);
  return fill([zh ? HY_PERSONAL_SOURCE_ZH : HY_PERSONAL_SOURCE_EN, ...lines].join('\n'), fields);
}

/**
 * Пожелание для поиска имён и терминов (ROADMAP шаг 3) — наш текст для `{user_preferences}`
 * шаблона Personalization. Строки ответа — в форме строки шаблона Terminology.
 */
export const HY_TERMS_TASK_EN =
  "Do not translate the [Source Text]. Only list the personal names, place names and organizations. Write each one in its original script exactly as it appears in the [Source Text], then 'translates to', then its {target_lang} translation, one per line.";
export const HY_TERMS_TASK_ZH =
  '不要翻译【待翻译文本】。只列出人名、地名和机构名。每个名称按【待翻译文本】中的原文书写，后接“翻译成”，再写 {target_lang} 译文，每行一个。';

/** Промпт Hy-MT3 для поиска имён и терминов: шаблон Personalization с пожеланием HY_TERMS_TASK. */
export function buildHyTermsPrompt(text: string, sourceLang: string, targetLang: string): string {
  const zh = isChinese(sourceLang) || isChinese(targetLang);
  const target = getLanguage(targetLang);
  const targetName = zh ? (target?.hyZhName ?? languageName(targetLang)) : (target?.hyName ?? languageName(targetLang));
  return personalization([zh ? HY_TERMS_TASK_ZH : HY_TERMS_TASK_EN], { target_lang: targetName, source_text: text }, zh);
}

/** Поиск имён и терминов для JSON-профилей: системный промпт и схема ответа. */
export const GENERAL_TERMS_PROMPT = `You build a glossary for translating a book or a website from {source_lang} into {target_lang}.
From the user's text, list every personal name, place name, organization, title and special term with its {target_lang} translation.
Rules:
- Return only JSON matching the schema {"terms":[{"source":string,"target":string}]}.
- "source" is spelled exactly as in the text. Do not list common words.
- No explanations, notes or text outside the JSON.`;

export const TERMS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    terms: {
      type: 'array',
      items: {
        type: 'object',
        properties: { source: { type: 'string' }, target: { type: 'string' } },
        required: ['source', 'target'],
        additionalProperties: false,
      },
    },
  },
  required: ['terms'],
  additionalProperties: false,
} as const;

export function buildGeneralTermsMessages(text: string, sourceLang: string, targetLang: string, noThinkSuffix?: string): ChatMessage[] {
  const system = GENERAL_TERMS_PROMPT.replaceAll('{source_lang}', () => languageName(sourceLang)).replaceAll(
    '{target_lang}',
    () => languageName(targetLang),
  );
  return [
    { role: 'system', content: system },
    { role: 'user', content: noThinkSuffix ? `${text}\n${noThinkSuffix}` : text },
  ];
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

/** Правила, которые добавляются к системному промпту SPEC только при стиле и контексте (ROADMAP шаг 3). */
export const GENERAL_STYLE_RULE = '- Style: {style}.';
export const GENERAL_CONTEXT_RULE =
  '- "context" is the preceding text of the page, for reference only: use it for gender, forms of address and names; do not translate it or return it.';

export function buildGeneralMessages(
  items: readonly JsonItem[],
  sourceLang: string,
  targetLang: string,
  noThinkSuffix?: string,
  terms: readonly GlossaryEntry[] = [],
  extras: Pick<PromptExtras, 'background' | 'style'> = {},
): ChatMessage[] {
  const style = activeStyle(extras.style);
  const background = extras.background?.trim() ?? '';
  const rules = [
    ...(style ? [GENERAL_STYLE_RULE.replace('{style}', () => style.en)] : []),
    ...(background ? [GENERAL_CONTEXT_RULE] : []),
  ];
  const block = [...rules, glossaryBlock(terms)].filter(Boolean).join('\n');
  const system = GENERAL_SYSTEM_PROMPT.replaceAll('{source_lang}', () => languageName(sourceLang))
    .replaceAll('{target_lang}', () => languageName(targetLang))
    .replace('{glossary_block}', () => block)
    .trimEnd();
  let user = JSON.stringify(background ? { context: background, items } : { items });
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
