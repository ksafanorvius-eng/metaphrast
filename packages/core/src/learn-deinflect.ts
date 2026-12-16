/**
 * Японские спряжения → словарная форма (ROADMAP шаг 7). Таблица своя: по грамматике, не из чужого кода
 * (у Yomichan и 10ten лицензия GPL).
 *
 * Слово снимается слоями с конца: 食べられなかった → 食べられない (прошедшее) → 食べられる (отрицание)
 * → 食べる (страдательный залог / возможность). У каждого правила:
 *   in  — каким словом должна быть форма, к которой оно применяется (ичидан, годан, прилагательное…);
 *   out — каким словом становится результат.
 * Исходное слово может быть чем угодно (ANY). Окончательный ответ проверяется по части речи в словаре.
 */

/** Классы слов (биты). */
export const WordType = {
  /** Ичидан (食べる). */
  V1: 1,
  /** Годан (書く, 暮らす). */
  V5: 2,
  /** 来る. */
  VK: 4,
  /** Глаголы на する (する, 愛する). */
  VS: 8,
  /** Прилагательное на い, а также ない, たい. */
  ADJI: 16,
  /** Существительное, которое сочетается с する (勉強). */
  VSN: 32,
  /** て-форма: к ней присоединяются いる, しまう, ください… */
  TE: 64,
  /** Только 行く и составные с ним: 行って, 行った. */
  V5KS: 128,
  /** なさる, くださる, いらっしゃる: なさい, なさいます. */
  V5ARU: 256,
  /** Конечная форма: применяется только к слову со страницы, а не к промежуточному результату. */
  FINAL: 512,
} as const;

export const ANY_TYPE = 0x3ff;

export type FormId =
  | 'negative'
  | 'zu'
  | 'past'
  | 'te'
  | 'polite'
  | 'polite-past'
  | 'polite-negative'
  | 'polite-negative-past'
  | 'polite-volitional'
  | 'potential'
  | 'passive'
  | 'passive-potential'
  | 'causative'
  | 'causative-passive'
  | 'volitional'
  | 'ba'
  | 'tara'
  | 'tari'
  | 'imperative'
  | 'tai'
  | 'stem'
  | 'nagara'
  | 'nasai'
  | 'sou'
  | 'sugiru'
  | 'yasui'
  | 'nikui'
  | 'adverb'
  | 'noun-sa'
  | 'te-iru'
  | 'te-oku'
  | 'te-shimau'
  | 'te-aru'
  | 'te-iku'
  | 'te-kuru'
  | 'te-miru'
  | 'te-kureru'
  | 'te-morau'
  | 'te-ageru'
  | 'te-kudasai'
  | 'te-hoshii'
  | 'te-kara'
  | 'te-mo'
  | 'te-wa'
  | 'suru';

/** Название формы и что она добавляет — для разбора слова в карточке. */
export const FORM_INFO: Readonly<Record<FormId, string>> = {
  negative: 'отрицание (-ない): «не …»',
  zu: 'книжное отрицание (-ず, -ずに): «не …», «не …я»',
  past: 'прошедшее время (-た)',
  te: 'て-форма: связывает действия («…и», «после того как …»), основа для -ている, -ください и др.',
  polite: 'вежливая форма (-ます)',
  'polite-past': 'вежливая форма, прошедшее время (-ました)',
  'polite-negative': 'вежливое отрицание (-ません)',
  'polite-negative-past': 'вежливое отрицание в прошедшем (-ませんでした)',
  'polite-volitional': 'вежливое предложение (-ましょう): «давайте …»',
  potential: 'потенциальная форма: «мочь …», «уметь …»',
  passive: 'страдательный залог (а также вежливость)',
  'passive-potential': 'страдательный залог или потенциальная форма (-られる)',
  causative: 'побудительный залог: «заставить / позволить …»',
  'causative-passive': 'побудительно-страдательный залог: «быть вынужденным …»',
  volitional: 'волитивная форма: «давай …», «собираюсь …»',
  ba: 'условная форма (-ば): «если …»',
  tara: 'условная форма (-たら): «если / когда …»',
  tari: '-たり: перечисление действий («то …, то …»)',
  imperative: 'повелительное наклонение (грубое)',
  tai: 'желательная форма (-たい): «хочу …»',
  stem: 'основа -ます: связывает действия, образует сложные слова',
  nagara: '-ながら: «одновременно с …», «хотя …»',
  nasai: '-なさい: мягкий приказ',
  sou: '-そう: «похоже, что …», «выглядит …»',
  sugiru: '-すぎる: «слишком …»',
  yasui: '-やすい: «легко …»',
  nikui: '-にくい: «трудно …»',
  adverb: 'наречная форма (-く)',
  'noun-sa': 'существительное от прилагательного (-さ): «…ость»',
  'te-iru': '-ている: действие длится или сохраняется его результат',
  'te-oku': '-ておく: сделать заранее, впрок',
  'te-shimau': '-てしまう: действие завершено до конца (часто — с сожалением)',
  'te-aru': '-てある: результат чьего-то действия (сделано и так оставлено)',
  'te-iku': '-ていく: действие удаляется или продолжается дальше',
  'te-kuru': '-てくる: действие приближается или начинается',
  'te-miru': '-てみる: попробовать …',
  'te-kureru': '-てくれる: кто-то делает для говорящего',
  'te-morau': '-てもらう: получить услугу — «мне …ют»',
  'te-ageru': '-てあげる: делать для кого-то',
  'te-kudasai': '-てください: просьба «пожалуйста, …»',
  'te-hoshii': '-てほしい: «хочу, чтобы …»',
  'te-kara': '-てから: «после того как …»',
  'te-mo': '-ても: «даже если …»',
  'te-wa': '-ては: «если …» (часто с запретом)',
  suru: 'сочетание с する: «делать …»',
};

/** То же по-английски — для английского интерфейса расширения (ROADMAP шаг 11). */
export const FORM_INFO_EN: Readonly<Record<FormId, string>> = {
  negative: 'negative (-ない): “not …”',
  zu: 'literary negative (-ず, -ずに): “not …”, “without …ing”',
  past: 'past tense (-た)',
  te: 'て-form: links actions (“… and”, “after …”), the base for -ている, -ください etc.',
  polite: 'polite form (-ます)',
  'polite-past': 'polite past (-ました)',
  'polite-negative': 'polite negative (-ません)',
  'polite-negative-past': 'polite negative past (-ませんでした)',
  'polite-volitional': 'polite suggestion (-ましょう): “let’s …”',
  potential: 'potential form: “can …”, “be able to …”',
  passive: 'passive voice (also politeness)',
  'passive-potential': 'passive or potential form (-られる)',
  causative: 'causative: “make / let … do”',
  'causative-passive': 'causative passive: “be made to …”',
  volitional: 'volitional form: “let’s …”, “I’m going to …”',
  ba: 'conditional (-ば): “if …”',
  tara: 'conditional (-たら): “if / when …”',
  tari: '-たり: listing actions (“doing things like … and …”)',
  imperative: 'imperative (blunt)',
  tai: 'desiderative (-たい): “want to …”',
  stem: '-ます stem: links actions, forms compound words',
  nagara: '-ながら: “while …”, “although …”',
  nasai: '-なさい: gentle command',
  sou: '-そう: “seems …”, “looks …”',
  sugiru: '-すぎる: “too …”',
  yasui: '-やすい: “easy to …”',
  nikui: '-にくい: “hard to …”',
  adverb: 'adverbial form (-く)',
  'noun-sa': 'noun from an adjective (-さ): “…ness”',
  'te-iru': '-ている: the action continues or its result remains',
  'te-oku': '-ておく: do in advance, for later',
  'te-shimau': '-てしまう: the action is completed (often with regret)',
  'te-aru': '-てある: the result of someone’s action (done and left so)',
  'te-iku': '-ていく: the action moves away or goes on',
  'te-kuru': '-てくる: the action comes closer or begins',
  'te-miru': '-てみる: try …ing',
  'te-kureru': '-てくれる: someone does it for the speaker',
  'te-morau': '-てもらう: receive a favour — “have someone …”',
  'te-ageru': '-てあげる: do it for someone',
  'te-kudasai': '-てください: request “please …”',
  'te-hoshii': '-てほしい: “I want (someone) to …”',
  'te-kara': '-てから: “after …”',
  'te-mo': '-ても: “even if …”',
  'te-wa': '-ては: “if …” (often with a prohibition)',
  suru: 'combined with する: “to do …”',
};

/** Язык подписей в разборе слова. */
export type LabelLang = 'ru' | 'en';

export function formInfo(form: FormId, lang: LabelLang = 'ru'): string {
  return (lang === 'en' ? FORM_INFO_EN : FORM_INFO)[form];
}

interface Rule {
  from: string;
  to: string;
  in: number;
  out: number;
  form: FormId;
}

const { V1, V5, VK, VS, ADJI, VSN, TE, V5KS, V5ARU, FINAL } = WordType;

/** Годан: окончание словарной формы и его ряды: a, i, e, o, て-форма, た-форма. */
const GODAN: readonly (readonly [string, string, string, string, string, string, string])[] = [
  ['う', 'わ', 'い', 'え', 'お', 'って', 'った'],
  ['く', 'か', 'き', 'け', 'こ', 'いて', 'いた'],
  ['ぐ', 'が', 'ぎ', 'げ', 'ご', 'いで', 'いだ'],
  ['す', 'さ', 'し', 'せ', 'そ', 'して', 'した'],
  ['つ', 'た', 'ち', 'て', 'と', 'って', 'った'],
  ['ぬ', 'な', 'に', 'ね', 'の', 'んで', 'んだ'],
  ['ぶ', 'ば', 'び', 'べ', 'ぼ', 'んで', 'んだ'],
  ['む', 'ま', 'み', 'め', 'も', 'んで', 'んだ'],
  ['る', 'ら', 'り', 'れ', 'ろ', 'って', 'った'],
];

/** Окончания после основы -ます (и у ичидан — после основы): [окончание, in, форма]. */
const AFTER_STEM: readonly (readonly [string, number, FormId])[] = [
  ['ます', FINAL, 'polite'],
  ['ました', FINAL, 'polite-past'],
  ['ません', FINAL, 'polite-negative'],
  ['ませんでした', FINAL, 'polite-negative-past'],
  ['ましょう', FINAL, 'polite-volitional'],
  ['まして', FINAL, 'te'],
  ['たい', ADJI, 'tai'],
  ['ながら', FINAL, 'nagara'],
  ['なさい', FINAL, 'nasai'],
  ['そう', FINAL, 'sou'],
  ['すぎる', V1, 'sugiru'],
  ['やすい', ADJI, 'yasui'],
  ['にくい', ADJI, 'nikui'],
];

/** К て-форме: [что присоединяется, каким словом становится всё вместе, форма]. */
const TE_AUX: readonly (readonly [string, number, FormId])[] = [
  ['いる', V1, 'te-iru'],
  ['る', V1, 'te-iru'],
  ['おく', V5, 'te-oku'],
  ['しまう', V5, 'te-shimau'],
  ['ある', V5, 'te-aru'],
  ['いく', V5 | V5KS, 'te-iku'],
  ['くる', VK, 'te-kuru'],
  ['みる', V1, 'te-miru'],
  ['くれる', V1, 'te-kureru'],
  ['もらう', V5, 'te-morau'],
  ['あげる', V1, 'te-ageru'],
  ['ください', FINAL, 'te-kudasai'],
  ['ほしい', ADJI, 'te-hoshii'],
  ['から', FINAL, 'te-kara'],
  ['も', FINAL, 'te-mo'],
  ['は', FINAL, 'te-wa'],
];

function buildRules(): Rule[] {
  const rules: Rule[] = [];
  const add = (from: string, to: string, inType: number, out: number, form: FormId) => rules.push({ from, to, in: inType, out, form });

  // Годан.
  for (const [u, a, i, e, o, te, ta] of GODAN) {
    add(`${a}ない`, u, ADJI, V5, 'negative');
    add(`${a}ず`, u, FINAL, V5, 'zu');
    add(`${a}ずに`, u, FINAL, V5, 'zu');
    add(`${a}れる`, u, V1, V5, 'passive');
    add(`${a}せる`, u, V1, V5, 'causative');
    add(`${a}される`, u, V1, V5, 'causative-passive');
    for (const [ending, inType, form] of AFTER_STEM) add(`${i}${ending}`, u, inType, V5, form);
    add(i, u, FINAL, V5, 'stem');
    add(`${e}る`, u, V1, V5, 'potential');
    add(`${e}ば`, u, FINAL, V5, 'ba');
    add(e, u, FINAL, V5, 'imperative');
    add(`${o}う`, u, FINAL, V5, 'volitional');
    add(te, u, TE, V5, 'te');
    add(ta, u, FINAL, V5, 'past');
    add(`${ta}ら`, u, FINAL, V5, 'tara');
    add(`${ta}り`, u, FINAL, V5, 'tari');
  }
  // 行く: 行って, 行った.
  add('って', 'く', TE, V5KS, 'te');
  add('った', 'く', FINAL, V5KS, 'past');
  add('ったら', 'く', FINAL, V5KS, 'tara');
  add('ったり', 'く', FINAL, V5KS, 'tari');
  // なさる, くださる, いらっしゃる: основа на い.
  for (const [ending, , form] of AFTER_STEM.slice(0, 5)) add(`い${ending}`, 'る', FINAL, V5ARU, form);
  add('い', 'る', FINAL, V5ARU, 'imperative');

  // Ичидан: основа без る.
  add('ない', 'る', ADJI, V1, 'negative');
  add('ず', 'る', FINAL, V1, 'zu');
  add('ずに', 'る', FINAL, V1, 'zu');
  for (const [ending, inType, form] of AFTER_STEM) add(ending, 'る', inType, V1, form);
  add('', 'る', FINAL, V1, 'stem');
  add('られる', 'る', V1, V1, 'passive-potential');
  add('れる', 'る', V1, V1, 'potential');
  add('させる', 'る', V1, V1, 'causative');
  add('れば', 'る', FINAL, V1, 'ba');
  add('ろ', 'る', FINAL, V1, 'imperative');
  add('よ', 'る', FINAL, V1, 'imperative');
  add('よう', 'る', FINAL, V1, 'volitional');
  add('て', 'る', TE, V1, 'te');
  add('た', 'る', FINAL, V1, 'past');
  add('たら', 'る', FINAL, V1, 'tara');
  add('たり', 'る', FINAL, V1, 'tari');

  // 来る: каной и иероглифом (来ない — こない, 来た — きた).
  const kuru: readonly (readonly [string, number, FormId])[] = [
    ['こない', ADJI, 'negative'],
    ['こず', FINAL, 'zu'],
    ['きます', FINAL, 'polite'],
    ['きました', FINAL, 'polite-past'],
    ['きません', FINAL, 'polite-negative'],
    ['きませんでした', FINAL, 'polite-negative-past'],
    ['きましょう', FINAL, 'polite-volitional'],
    ['きたい', ADJI, 'tai'],
    ['きながら', FINAL, 'nagara'],
    ['きなさい', FINAL, 'nasai'],
    ['きそう', FINAL, 'sou'],
    ['き', FINAL, 'stem'],
    ['きて', TE, 'te'],
    ['きた', FINAL, 'past'],
    ['きたら', FINAL, 'tara'],
    ['きたり', FINAL, 'tari'],
    ['こよう', FINAL, 'volitional'],
    ['こられる', V1, 'passive-potential'],
    ['これる', V1, 'potential'],
    ['こさせる', V1, 'causative'],
    ['くれば', FINAL, 'ba'],
    ['こい', FINAL, 'imperative'],
  ];
  for (const [ending, inType, form] of kuru) {
    add(ending, 'くる', inType, VK, form);
    add(`来${ending.slice(1)}`, '来る', inType, VK, form);
  }

  // する.
  const suru: readonly (readonly [string, number, FormId])[] = [
    ['しない', ADJI, 'negative'],
    ['せず', FINAL, 'zu'],
    ['せずに', FINAL, 'zu'],
    ['します', FINAL, 'polite'],
    ['しました', FINAL, 'polite-past'],
    ['しません', FINAL, 'polite-negative'],
    ['しませんでした', FINAL, 'polite-negative-past'],
    ['しましょう', FINAL, 'polite-volitional'],
    ['したい', ADJI, 'tai'],
    ['しながら', FINAL, 'nagara'],
    ['しなさい', FINAL, 'nasai'],
    ['しそう', FINAL, 'sou'],
    ['しすぎる', V1, 'sugiru'],
    ['して', TE, 'te'],
    ['した', FINAL, 'past'],
    ['したら', FINAL, 'tara'],
    ['したり', FINAL, 'tari'],
    ['しよう', FINAL, 'volitional'],
    ['される', V1, 'passive'],
    ['させる', V1, 'causative'],
    ['できる', V1, 'potential'],
    ['すれば', FINAL, 'ba'],
    ['しろ', FINAL, 'imperative'],
    ['せよ', FINAL, 'imperative'],
  ];
  for (const [ending, inType, form] of suru) add(ending, 'する', inType, VS, form);
  // 勉強する → 勉強 (существительное, которое сочетается с する).
  add('する', '', VS, VSN, 'suru');

  // Прилагательные на い (и ない, たい).
  add('くない', 'い', ADJI, ADJI, 'negative');
  add('かった', 'い', FINAL, ADJI, 'past');
  add('くて', 'い', FINAL, ADJI, 'te');
  add('ければ', 'い', FINAL, ADJI, 'ba');
  add('かったら', 'い', FINAL, ADJI, 'tara');
  add('かったり', 'い', FINAL, ADJI, 'tari');
  add('く', 'い', FINAL, ADJI, 'adverb');
  add('さ', 'い', FINAL, ADJI, 'noun-sa');
  add('そう', 'い', FINAL, ADJI, 'sou');
  add('すぎる', 'い', V1, ADJI, 'sugiru');
  add('かろう', 'い', FINAL, ADJI, 'volitional');

  // Присоединяется к て-форме (и к で-форме: 読んでいる).
  for (const [aux, inType, form] of TE_AUX) {
    add(`て${aux}`, 'て', inType, TE, form);
    add(`で${aux}`, 'で', inType, TE, form);
  }
  // Разговорные стяжения: 食べちゃう (てしまう), 書いとく (ておく).
  add('ちゃう', 'て', V5, TE, 'te-shimau');
  add('じゃう', 'で', V5, TE, 'te-shimau');
  add('とく', 'て', V5, TE, 'te-oku');
  add('どく', 'で', V5, TE, 'te-oku');
  // て-форма прилагательного не продолжается вспомогательными глаголами — правила て→… выше это учитывают.
  return rules;
}

const RULES = buildRules();

/** Правила по последнему символу окончания: проверяются только подходящие. */
const BY_LAST = new Map<string, Rule[]>();
const EMPTY_FROM: Rule[] = [];
for (const rule of RULES) {
  if (!rule.from) {
    EMPTY_FROM.push(rule);
    continue;
  }
  const last = rule.from[rule.from.length - 1]!;
  let list = BY_LAST.get(last);
  if (!list) BY_LAST.set(last, (list = []));
  list.push(rule);
}

export interface Deinflection {
  /** Возможная словарная форма. */
  text: string;
  /** Каким словом она должна быть (биты WordType); ANY_TYPE — слово как есть. */
  type: number;
  /** Формы от внешней к внутренней: 食べられなかった → past, negative, passive-potential. */
  forms: FormId[];
}

const MAX_CANDIDATES = 300;

/** Все возможные словарные формы слова, начиная с него самого; чем меньше шагов, тем раньше. */
export function deinflect(word: string): Deinflection[] {
  const results: Deinflection[] = [{ text: word, type: ANY_TYPE, forms: [] }];
  const seen = new Set<string>([`${word}|${ANY_TYPE}`]);
  for (let i = 0; i < results.length && results.length < MAX_CANDIDATES; i++) {
    const current = results[i]!;
    const last = current.text[current.text.length - 1];
    const candidates = last ? (BY_LAST.get(last) ?? []) : [];
    for (const rule of [...candidates, ...EMPTY_FROM]) {
      if (!(current.type & rule.in)) continue;
      if (!current.text.endsWith(rule.from)) continue;
      const text = current.text.slice(0, current.text.length - rule.from.length) + rule.to;
      if (!text || text === current.text) continue;
      const key = `${text}|${rule.out}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ text, type: rule.out, forms: [...current.forms, rule.form] });
    }
  }
  return results;
}

/** Классы слова по частям речи JMdict. */
export function typeOfPos(pos: readonly string[]): number {
  let type = 0;
  for (const p of pos) {
    if (p === 'v1' || p === 'v1-s') type |= V1;
    else if (p.startsWith('v5')) {
      type |= V5;
      if (p === 'v5k-s') type |= V5KS;
      if (p === 'v5aru') type |= V5ARU;
    } else if (p === 'vk') type |= VK;
    else if (p === 'vs-i' || p === 'vs-s') type |= VS;
    else if (p === 'vs') type |= VSN;
    else if (p === 'adj-i' || p === 'adj-ix') type |= ADJI;
  }
  return type;
}
