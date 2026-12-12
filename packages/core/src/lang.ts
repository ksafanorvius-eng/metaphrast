/**
 * Языки, их названия для промптов и определение письменности.
 * Таблица — 33 базовых языка из раздела Supported Languages README Hy-MT3
 * (https://github.com/Tencent-Hunyuan/Hy-MT3): английское и китайское названия — оттуда дословно.
 */
export interface Language {
  /** Код, который используем внутри расширения (BCP-47, как отдаёт браузер). */
  code: string;
  /** Английское название из README Hy-MT3 — для английских шаблонов Hy-MT3. */
  hyName: string;
  /** Китайское название из README Hy-MT3 — для китайских шаблонов Hy-MT3. */
  hyZhName: string;
  /** Название для профиля general (английский системный промпт). */
  name: string;
  /** Название для интерфейса. */
  ruName: string;
}

function lang(code: string, hyName: string, hyZhName: string, ruName: string, name = hyName): Language {
  return { code, hyName, hyZhName, name, ruName };
}

export const LANGUAGES: readonly Language[] = [
  lang('ru', 'Russian', '俄语', 'Русский'),
  lang('en', 'English', '英语', 'Английский'),
  lang('zh', 'Chinese', '中文', 'Китайский (упрощённый)', 'Chinese (Simplified)'),
  lang('zh-TW', 'Traditional Chinese', '繁体中文', 'Китайский (традиционный)', 'Chinese (Traditional)'),
  lang('ja', 'Japanese', '日语', 'Японский'),
  lang('ko', 'Korean', '韩语', 'Корейский'),
  lang('uk', 'Ukrainian', '乌克兰语', 'Украинский'),
  lang('de', 'German', '德语', 'Немецкий'),
  lang('fr', 'French', '法语', 'Французский'),
  lang('es', 'Spanish', '西班牙语', 'Испанский'),
  lang('pt', 'Portuguese', '葡萄牙语', 'Португальский'),
  lang('it', 'Italian', '意大利语', 'Итальянский'),
  lang('pl', 'Polish', '波兰语', 'Польский'),
  lang('cs', 'Czech', '捷克语', 'Чешский'),
  lang('nl', 'Dutch', '荷兰语', 'Нидерландский'),
  lang('tr', 'Turkish', '土耳其语', 'Турецкий'),
  lang('ar', 'Arabic', '阿拉伯语', 'Арабский'),
  lang('fa', 'Persian', '波斯语', 'Персидский'),
  lang('he', 'Hebrew', '希伯来语', 'Иврит'),
  lang('hi', 'Hindi', '印地语', 'Хинди'),
  lang('bn', 'Bengali', '孟加拉语', 'Бенгальский'),
  lang('ur', 'Urdu', '乌尔都语', 'Урду'),
  lang('mr', 'Marathi', '马拉地语', 'Маратхи'),
  lang('gu', 'Gujarati', '古吉拉特语', 'Гуджарати'),
  lang('ta', 'Tamil', '泰米尔语', 'Тамильский'),
  lang('te', 'Telugu', '泰卢固语', 'Телугу'),
  lang('th', 'Thai', '泰语', 'Тайский'),
  lang('vi', 'Vietnamese', '越南语', 'Вьетнамский'),
  lang('id', 'Indonesian', '印尼语', 'Индонезийский'),
  lang('ms', 'Malay', '马来语', 'Малайский'),
  lang('tl', 'Filipino', '菲律宾语', 'Филиппинский'),
  lang('km', 'Khmer', '高棉语', 'Кхмерский'),
  lang('my', 'Burmese', '缅甸语', 'Бирманский'),
];

const BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));

export const UNKNOWN_LANG = 'und';

/** Приводит код из `<html lang>` или `chrome.i18n.detectLanguage` к коду из таблицы. */
export function normalizeLangCode(raw: string | null | undefined): string {
  const code = (raw ?? '').trim().replace(/_/g, '-').toLowerCase();
  if (!code || code === 'und') return UNKNOWN_LANG;
  if (code.startsWith('zh')) {
    return /^zh-(tw|hk|mo|hant)/.test(code) ? 'zh-TW' : 'zh';
  }
  const primary = code.split('-')[0] ?? code;
  if (primary === 'iw') return 'he';
  if (primary === 'fil') return 'tl';
  if (primary === 'in') return 'id';
  return primary;
}

export function getLanguage(code: string): Language | undefined {
  return BY_CODE.get(code);
}

export function isChinese(code: string): boolean {
  return code === 'zh' || code === 'zh-TW';
}

/** Английское название языка для профиля general; для неизвестных — через Intl. */
export function languageName(code: string): string {
  const known = BY_CODE.get(code);
  if (known) return known.name;
  if (code === UNKNOWN_LANG) return 'the source language';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

// ---------- Письменность ----------

const LETTER = /\p{L}/u;
const LETTERS_G = /\p{L}/gu;
const HAN_G = /\p{Script=Han}/gu;
const KANA_G = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const CJK_G = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Языки с собственной письменностью: по ней видно, что текст уже на этом языке. */
const SCRIPT_BY_LANG: Record<string, RegExp> = {
  ru: /\p{Script=Cyrillic}/gu,
  uk: /\p{Script=Cyrillic}/gu,
  ko: /\p{Script=Hangul}/gu,
  ar: /\p{Script=Arabic}/gu,
  fa: /\p{Script=Arabic}/gu,
  ur: /\p{Script=Arabic}/gu,
  he: /\p{Script=Hebrew}/gu,
  hi: /\p{Script=Devanagari}/gu,
  mr: /\p{Script=Devanagari}/gu,
  bn: /\p{Script=Bengali}/gu,
  gu: /\p{Script=Gujarati}/gu,
  ta: /\p{Script=Tamil}/gu,
  te: /\p{Script=Telugu}/gu,
  th: /\p{Script=Thai}/gu,
  km: /\p{Script=Khmer}/gu,
  my: /\p{Script=Myanmar}/gu,
};

function count(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/** Есть ли в тексте хотя бы одна буква (числа, URL и знаки не переводим). */
export function hasLetters(text: string): boolean {
  return LETTER.test(text);
}

/**
 * Текст уже на целевом языке? Определяется по письменности: больше 50 % букв — в письменности языка.
 * Для языков на латинице так не определить — возвращает false.
 */
export function isAlreadyInLanguage(text: string, langCode: string): boolean {
  const letters = count(text, LETTERS_G);
  if (letters === 0) return false;
  const kana = count(text, KANA_G);
  if (langCode === 'ja') {
    return kana > 0 && (kana + count(text, HAN_G)) / letters > 0.5;
  }
  if (isChinese(langCode)) {
    return kana === 0 && count(text, HAN_G) / letters > 0.5;
  }
  const script = SCRIPT_BY_LANG[langCode];
  return script ? count(text, script) / letters > 0.5 : false;
}

/**
 * Оценка числа токенов: китайский, японский, корейский — по токену на символ, остальное — длина / 4.
 * Замеры на Hy-MT3 (docs/benchmark.md): китайский ≈ 1,2 символа на токен, японский ≈ 1,0;
 * прежняя оценка «длина / 1.5» занижала размер пачки на 25–50 %.
 */
export function estimateTokens(text: string): number {
  const cjk = count(text, CJK_G);
  return Math.ceil(cjk + (text.length - cjk) / 4);
}
