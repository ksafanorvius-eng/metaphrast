/**
 * Маленькие словари для тестов режима изучения: статьи записаны вручную по образцу JMdict и CC-CEDICT
 * (только то, что нужно тестам), без настоящих файлов словарей.
 *
 * Японская статья: ja(написания, чтения, значения)
 *   написания и чтения — через пробел; «*» — частое; «#rK» — пометка; «@今日» у чтения — только к этому написанию;
 *   значение — «части речи: gloss; gloss | пометки».
 */
import {
  buildCharReadings,
  buildDictFile,
  DICT_FORMAT,
  DICT_VERSION,
  encodeJaEntry,
  encodeZhEntry,
  parseCedictLine,
  parseJaDictionary,
  parseZhDictionary,
  type JaEntry,
  type JaDictionary,
  type ZhDictionary,
  type ZhEntry,
} from '../src/index';

let nextId = 1_000_000;

function forms(spec: string) {
  return spec
    .split(' ')
    .filter(Boolean)
    .map((raw) => {
      const [main, applies] = raw.split('@');
      const [textCommon, ...tags] = main!.split('#');
      const common = textCommon!.endsWith('*');
      return { text: common ? textCommon!.slice(0, -1) : textCommon!, common, tags, appliesTo: applies ? applies.split(',') : null };
    });
}

export function ja(kanji: string, kana: string, senses: string[]): JaEntry {
  return {
    id: String(nextId++),
    kanji: forms(kanji).map(({ text, common, tags }) => ({ text, common, tags })),
    kana: forms(kana),
    senses: senses.map((sense) => {
      const [posGloss, misc = ''] = sense.split(' | ');
      const [pos, glosses] = posGloss!.split(': ');
      return {
        pos: pos!.split(','),
        glosses: glosses!.split('; '),
        misc: misc ? misc.split(',') : [],
        kanjiOnly: null,
        kanaOnly: null,
        info: '',
      };
    }),
  };
}

export const JA_ENTRIES: JaEntry[] = [
  ja('暮らす* 暮す', 'くらす*', ['v5s,vi: to live; to lead a life']),
  ja('暮らし*', 'くらし*', ['n: life; living']),
  ja('食べる*', 'たべる*', ['v1,vt: to eat']),
  ja('亡くなる*', 'なくなる*', ['v5r,vi: to die']),
  ja('焼べる#rK 焚べる#rK', 'くべる', ['v1,vt: to put into the fire | uk']),
  ja('女子高生*', 'じょしこうせい*', ['n: female high-school student']),
  ja('女子*', 'じょし*', ['n: woman; girl']),
  ja('石炭*', 'せきたん* いしずみ#ok', ['n: coal']),
  ja('今日*', 'きょう*#gikun こんにち*', ['n,adv: today', 'n,adv: these days']),
  ja('今日は* 今日わ#sK', 'こんにちは*', ['int: hello | uk']),
  ja('人*', 'じん*', ['suf: -ian; -ite', 'suf: person']),
  ja('人*', 'ひと* ヒト', ['n: person', 'n: human being', 'n: people']),
  ja('人*', 'にん*', ['ctr: counter for people']),
  ja('元* 本* 素', 'もと*', ['n: origin', 'n: basis', 'n: cause']),
  ja('本*', 'ほん*', ['n: book', 'pref: this; present', 'ctr: counter for long objects']),
  ja('前*', 'ぜん*', ['n-pref: former', 'n-suf: before']),
  ja('前*', 'まえ*', ['n: front', 'n,adv: before', 'n: ago']),
  ja('車*', 'くるま*', ['n: car', 'n: wheel']),
  ja('車', 'しゃ', ['suf: car; vehicle']),
  ja('図書館*', 'としょかん*', ['n: library']),
  ja('一日*', 'いちにち* ついたち*', ['n: one day', 'n: first day of the month']),
  ja('二人*', 'ふたり*', ['n: two people']),
  ja('一人*', 'ひとり*', ['n: one person']),
  ja('十*', 'じゅう*', ['num: ten']),
  ja('七*', 'なな* しち*', ['num: seven']),
  ja('三*', 'さん*', ['num: three']),
  ja('来る*', 'くる*', ['vk: to come']),
  ja('', 'する*', ['vs-i: to do']),
  ja('勉強*', 'べんきょう*', ['n,vs,vt: study']),
  ja('行く* 往く', 'いく* ゆく*', ['v5k-s,vi: to go']),
  ja('書く*', 'かく*', ['v5k,vt: to write']),
  ja('掻く*', 'かく*', ['v5k,vt: to scratch', 'v5k,vt: to shovel; to clear away (snow)']),
  ja('読む*', 'よむ*', ['v5m,vt: to read']),
  ja('待つ*', 'まつ*', ['v5t,vt: to wait']),
  ja('見る*', 'みる*', ['v1,vt: to see']),
  ja('居る', 'いる*', ['v1,vi: to be; to exist | uk']),
  ja('高い*', 'たかい*', ['adj-i: high; expensive']),
  ja('良い* 善い', 'よい* いい*', ['adj-i: good']),
  ja('地区*', 'ちく*', ['n: district']),
  ja('奥*', 'おく*', ['n: inner part']),
  ja('沢*', 'さわ*', ['n: swamp; mountain stream']),
  ja('沢地', 'さわち', ['n: marsh']),
  ja('金曜日*', 'きんようび*', ['n,adv: Friday']),
  ja('と金', 'ときん', ['n: promoted pawn (shogi)']),
  ja('仕組み* 仕組', 'しくみ*', ['n: structure; mechanism']),
  ja('出向く*', 'でむく*', ['v5k,vi: to go to; to proceed to']),
  ja('出向*', 'しゅっこう*', ['n,vs,vi: temporary transfer']),
  ja('山*', 'やま*', ['n: mountain']),
  ja('田*', 'た*', ['n: rice field']),
  ja('先生*', 'せんせい*', ['n: teacher']),
  ja('霧*', 'きり*', ['n: fog']),
  ja('浜*', 'はま*', ['n: beach']),
  ja('駅*', 'えき*', ['n: station']),
  ja('誰*', 'だれ* たれ#ok', ['pn: who']),
  ja('誰が', 'たが', ['exp: whose | poet']),
  ja('東京*', 'とうきょう*', ['n: Tokyo']),
  ja('東京都*', 'とうきょうと*', ['n: Tokyo Metropolis']),
  ja('都庁*', 'とちょう*', ['n: metropolitan government']),
  ja('引き出し* 引出し', 'ひきだし*', ['n: drawer']),
  ja('上野', 'こうずけ', ['n: Kōzuke (former province) | hist']),
  ja('美しい*', 'うつくしい*', ['adj-i: beautiful']),
  ja('私*', 'わたし* わたくし*', ['pn: I; me']),
  ja('', 'の*', ['prt: possessive particle']),
  ja('', 'は*', ['prt: topic marker particle']),
];

const CEDICT = `
# CC-CEDICT (тестовая выборка)
開通 开通 [kai1 tong1] /to open (a new road or railway line)/to launch (a service)/
開通 开通 [kai1 tong5] /open-minded/
銀行 银行 [yin2 hang2] /bank/
行走 行走 [xing2 zou3] /to walk/
行 行 [hang2] /row/line/
行 行 [xing2] /to walk/to go/
了 了 [le5] /(completed action marker)/
了 了 [liao3] /to finish/
到 到 [dao4] /to arrive/
到了 到了 [dao4 liao3] /at last/finally/
不了 不了 [bu4 liao3] /unable to/
我 我 [wo3] /I/me/
們 们 [men5] /plural marker/
綠 绿 [lu:4] /green/
女 女 [nu:3] /female/
女兒 女儿 [nu:3 er2] /daughter/
中國 中国 [Zhong1 guo2] /China/
有軌電車 有轨电车 [you3 gui3 dian4 che1] /tram/
車 车 [che1] /car/vehicle/
車 车 [ju1] /war chariot (piece in Chinese chess)/
一點兒 一点儿 [yi1 dian3 r5] /a little/
濱 滨 [bin1] /shore/beach/
江 江 [Jiang1] /surname Jiang/
江 江 [jiang1] /river/
還 还 [hai2] /still/yet/
還 还 [huan2] /to return/
歸還 归还 [gui1 huan2] /to return sth/
還原 还原 [huan2 yuan2] /to restore/
償還 偿还 [chang2 huan2] /to repay/
為了 为了 [wei4 le5] /in order to/
長 长 [chang2] /long/
長 长 [zhang3] /chief/
很 很 [hen3] /very/
好 好 [hao3] /good/
`;

export const ZH_ENTRIES: ZhEntry[] = CEDICT.split('\n').map(parseCedictLine).filter((e): e is ZhEntry => e !== null);

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function jaDictText(entries: readonly JaEntry[] = JA_ENTRIES): string {
  return buildDictFile(
    {
      format: DICT_FORMAT,
      version: DICT_VERSION,
      lang: 'ja',
      source: 'JMdict',
      sourceDate: '2026-12-07',
      built: '2026-12-14',
      entries: entries.length,
      attribution: 'JMdict © EDRDG, CC BY-SA 4.0',
    },
    entries.map(encodeJaEntry),
  );
}

export function zhDictText(entries: readonly ZhEntry[] = ZH_ENTRIES): string {
  return buildDictFile(
    {
      format: DICT_FORMAT,
      version: DICT_VERSION,
      lang: 'zh',
      source: 'CC-CEDICT',
      sourceDate: '2026-12-12',
      built: '2026-12-14',
      entries: entries.length,
      attribution: 'CC-CEDICT © MDBG, CC BY-SA 4.0',
      charReadings: buildCharReadings(entries),
    },
    entries.map(encodeZhEntry),
  );
}

export function jaDict(): JaDictionary {
  return parseJaDictionary(bytes(jaDictText()));
}

export function zhDict(): ZhDictionary {
  return parseZhDictionary(bytes(zhDictText()));
}
