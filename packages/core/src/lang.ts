/**
 * Языки, их названия для промптов и определение письменности.
 * Таблица — 33 базовых языка из раздела Supported Languages README Hy-MT3 и казахский (кириллица,
 * `kk-Cyrl` в README, новый в Hy-MT3) (https://github.com/Tencent-Hunyuan/Hy-MT3):
 * английское и китайское названия — оттуда дословно.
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
  // README: «Cyrillic Kazakh | kk-Cyrl | 西里尔哈萨克语». Внутри расширения kk — кириллица (так его отдают
  // браузер и <html lang> казахстанских сайтов); в README `kk` — арабская графика, её не поддерживаем.
  lang('kk', 'Cyrillic Kazakh', '西里尔哈萨克语', 'Казахский (кириллица)', 'Kazakh (Cyrillic)'),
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

// ---------- Казахский и русский ----------

const CYRILLIC_G = /\p{Script=Cyrillic}/gu;
/** Буквы казахского алфавита, которых нет в русском (і есть и в украинском, и в белорусском). */
const KAZAKH_G = /[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/gu;
/** Только казахские из них — без і, чтобы не принять украинский текст за казахский. */
const KAZAKH_ONLY_G = /[әғқңөұүһӘҒҚҢӨҰҮҺ]/gu;
/**
 * Порог доли казахских букв среди кириллицы. В обычном казахском тексте их 8–15 %;
 * русский абзац с одним казахским названием («Қарағанды») остаётся заметно ниже 3 %.
 */
export const KAZAKH_SHARE = 0.03;
/** Сколько кириллических букв нужно, чтобы по отсутствию казахских букв решить, что текст русский. */
const MIN_LETTERS_FOR_RUSSIAN = 200;

interface CyrillicStats {
  letters: number;
  cyrillic: number;
  /** Буквы, которых нет в русском (с і). */
  nonRussian: number;
  /** Только казахские (без і). */
  kazakh: number;
}

function cyrillicStats(text: string): CyrillicStats {
  return {
    letters: count(text, LETTERS_G),
    cyrillic: count(text, CYRILLIC_G),
    nonRussian: count(text, KAZAKH_G),
    kazakh: count(text, KAZAKH_ONLY_G),
  };
}

/** Кириллицы больше половины букв, и казахских букв (без і) больше порога — текст казахский. */
function looksKazakh({ letters, cyrillic, kazakh }: CyrillicStats): boolean {
  return letters > 0 && cyrillic / letters > 0.5 && kazakh > 0 && kazakh / cyrillic > KAZAKH_SHARE;
}

/**
 * Уточняет язык кириллического текста: chrome.i18n.detectLanguage на коротких фрагментах путает
 * казахский с русским, а двуязычные сайты пишут `<html lang="ru">` и над казахским текстом.
 * - ru, und + казахские буквы выше порога → kk (украинский и белорусский не трогаем: у них своё і);
 * - kk, но в длинной выборке нет ни одной казахской буквы → ru.
 * Остальные языки не трогает.
 */
export function refineCyrillicLang(code: string, text: string): string {
  const stats = cyrillicStats(text);
  if ((code === 'ru' || code === UNKNOWN_LANG) && looksKazakh(stats)) return 'kk';
  if (code === 'kk' && stats.nonRussian === 0 && stats.cyrillic >= MIN_LETTERS_FOR_RUSSIAN && stats.cyrillic / stats.letters > 0.5) {
    return 'ru';
  }
  return code;
}

/**
 * Текст уже на целевом языке? Определяется по письменности: больше 50 % букв — в письменности языка.
 * Русский и казахский — оба на кириллице, их различают казахские буквы (ә ғ қ ң ө ұ ү һ і).
 * Русский — только если букв, которых нет в русском, не больше порога: украинский (і) при целевом
 * русском тоже переводится.
 * Для языков на латинице так не определить — возвращает false.
 */
export function isAlreadyInLanguage(text: string, langCode: string): boolean {
  const letters = count(text, LETTERS_G);
  if (letters === 0) return false;
  if (langCode === 'ru' || langCode === 'kk') {
    const stats = cyrillicStats(text);
    if (stats.cyrillic / letters <= 0.5) return false;
    return langCode === 'kk' ? looksKazakh(stats) : stats.nonRussian / stats.cyrillic <= KAZAKH_SHARE;
  }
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
 * Токенов на букву кириллицы — замер на токенизаторе Hy-MT3 (ROADMAP шаг 2, docs/benchmark.md):
 * русский текст ≈ 2 символа на токен (0,57 токена на букву), казахский ≈ 1,4 (0,84 токена на букву).
 * Прежняя оценка «длина / 4» занижала русский в 2 раза, казахский — в 2,9.
 */
/** В сотых долях токена: считаем в целых, чтобы 400 × 0,55 было ровно 220, а не 220,00000000000003. */
const CENTI_TOKENS_PER_CYRILLIC = 55;
const CENTI_TOKENS_PER_CYRILLIC_KAZAKH = 85;

/**
 * Оценка числа токенов: китайский, японский, корейский — по токену на символ, кириллица — 0,55 токена
 * на букву (казахский текст — 0,85), остальное — длина / 4.
 * Замеры на Hy-MT3 (docs/benchmark.md): английский ≈ 4 символа на токен, китайский ≈ 1,2, японский ≈ 1,0;
 * прежняя оценка «длина / 1.5» для CJK занижала размер пачки на 25–50 %.
 */
export function estimateTokens(text: string): number {
  const cjk = count(text, CJK_G);
  const stats = cyrillicStats(text);
  const perCyrillic = looksKazakh(stats) ? CENTI_TOKENS_PER_CYRILLIC_KAZAKH : CENTI_TOKENS_PER_CYRILLIC;
  const rest = text.length - cjk - stats.cyrillic;
  return Math.ceil((100 * cjk + perCyrillic * stats.cyrillic + 25 * rest) / 100);
}
