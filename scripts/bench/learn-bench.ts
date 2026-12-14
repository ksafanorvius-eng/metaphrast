/**
 * Замер режима изучения (ROADMAP шаг 7): те же разбор слова и запросы, что в расширении, на настоящих
 * словарях (data/dict, npm run dict) и модели. Для каждого слова с несколькими значениями заранее известно,
 * какое подходит; модель выбирает номер. Плюс перевод слова в предложении — для оценки глазами — и время.
 *
 *   npm run bench -- --model hy-mt3-7b --learn
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  analyzeChinese,
  analyzeJapanese,
  chatCompletion,
  cleanShortAnswer,
  parseJaDictionary,
  parseSenseAnswer,
  parseZhDictionary,
  senseMessages,
  sentenceAround,
  stripThink,
  wordInContextMessages,
  type ChatMessage,
  type ModelProfile,
  type WordInfo,
} from '@lm-translate/core';

interface Case {
  lang: 'ja' | 'zh';
  sentence: string;
  /** Слово в предложении (первое вхождение). */
  word: string;
  /** Подходящее значение: по английскому значению словаря (или по слову-омониму). */
  expect: RegExp;
}

/** Предложения из тестовых страниц fiction-ja, ja-news, zh-news и похожие. */
export const CASES: Case[] = [
  { lang: 'ja', sentence: '最終列車に乗らなければならなかったのだ。', word: '乗らなければ', expect: /to get on|to ride|to board|to take \(a train/ },
  { lang: 'ja', sentence: '駅長の黒田さんが一人で切符を売り、ホームの雪をかき、ストーブに石炭をくべている。', word: 'かき', expect: /shovel|clear away/ },
  { lang: 'ja', sentence: '霧ヶ浜駅は町の外れにある。', word: '外れ', expect: /outskirts|end|edge/ },
  { lang: 'ja', sentence: '一日に六本しか列車が止まらない無人駅に近い駅で', word: '止まらない', expect: /to stop|halt/ },
  { lang: 'ja', sentence: 'その日、私は学校の帰りに駅に寄った。', word: '寄った', expect: /drop in|stop by|call at|visit/ },
  { lang: 'ja', sentence: '祖父の薬を町の病院から受け取るために、最終列車に乗った。', word: '受け取る', expect: /to receive|to get|to accept/ },
  { lang: 'ja', sentence: '雪で信号が動かないんだ。', word: '動かない', expect: /to work|to operate|to run|to go/ },
  { lang: 'ja', sentence: '本を積んだ車が集落を回る「移動図書館」が、およそ１５年ぶりに運行を再開しました。', word: '回る', expect: /go around|make the rounds|circle|tour|visit/ },
  { lang: 'ja', sentence: 'レバーは赤いほうを手前に引くんだよ。', word: '引く', expect: /pull/ },
  { lang: 'ja', sentence: '私はおじいちゃんの薬を取りに行くの。', word: '取り', expect: /take|get|fetch|pick up|obtain/ },
  { lang: 'ja', sentence: '近くの商店が閉店して日用品の買い物に困っているという声が多く寄せられています。', word: '声', expect: /opinion|view|voice \(of|wish|demand/ },
  { lang: 'ja', sentence: '冬の間は雪で通れなくなる道もあります。', word: '間', expect: /space|interval|during|while|time/ },
  { lang: 'ja', sentence: '私が先を歩き、健太が後ろから懐中電灯で足元を照らしてくれた。', word: '先', expect: /ahead|front|first/ },
  { lang: 'zh', sentence: '滨江有轨电车一期今日开通，全程 18 公里设站 21 座。', word: '开通', expect: /to open|launch/ },
  { lang: 'zh', sentence: '不少市民专程赶来“尝鲜”，有的还带着孩子和相机。', word: '还', expect: /still|also|in addition/ },
  { lang: 'zh', sentence: '线路在北站、市民中心和科学城三处与地铁实现换乘。', word: '处', expect: /place|location|spot/ },
  { lang: 'zh', sentence: '开通初期高峰时段发车间隔为 6 分钟。', word: '为', expect: /as|to be|to act as|become/ },
  { lang: 'zh', sentence: '首班车从北站开出时，站台上已经排起了长队。', word: '长', expect: /long|length/ },
  { lang: 'zh', sentence: '交警部门提醒，驾驶员应减速慢行，切勿抢行。', word: '应', expect: /should|ought/ },
  { lang: 'zh', sentence: '票价实行分段计价，起步价 2 元。', word: '实行', expect: /implement|carry out|put into practice/ },
];

function load<D>(path: string, parse: (bytes: Uint8Array) => D): D {
  return parse(new Uint8Array(gunzipSync(readFileSync(path))));
}

export async function runLearnBench(server: string, model: string, profile: ModelProfile, target: string): Promise<{ summary: string; markdown: string }> {
  const ja = load('data/dict/ja.dict.gz', parseJaDictionary);
  const zh = load('data/dict/zh.dict.gz', parseZhDictionary);
  const ask = async (messages: ChatMessage[]): Promise<{ text: string; ms: number }> => {
    const started = performance.now();
    const text = await chatCompletion(server, { model, messages, ...profile.params, temperature: 0, max_tokens: 40 });
    return { text: stripThink(text), ms: performance.now() - started };
  };
  const rows: string[] = ['| Слово | Значений | Выбрано | Верно | Здесь (перевод слова) | Время выбора, перевода |', '|---|---|---|---|---|---|'];
  let correct = 0;
  let total = 0;
  const times: number[] = [];
  for (const c of CASES) {
    const offset = c.sentence.indexOf(c.word);
    const started = performance.now();
    const word: WordInfo | null = c.lang === 'ja' ? analyzeJapanese(ja, c.sentence, offset) : analyzeChinese(zh, c.sentence, offset);
    const dictMs = performance.now() - started;
    if (!word) {
      rows.push(`| ${c.word} | — | слово не найдено | ✗ | | |`);
      total++;
      continue;
    }
    const sentence = sentenceAround(c.sentence, word.start, word.end, c.lang);
    const context = await ask(wordInContextMessages(sentence, word.surface, target));
    let chosen = '—';
    let ok = word.senses.length === 1 && c.expect.test(word.senses[0]!.glosses.join('; '));
    let senseMs = 0;
    if (word.senses.length > 1) {
      const answer = await ask(senseMessages(sentence, word.lemma ?? word.surface, word.senses));
      senseMs = answer.ms;
      const index = parseSenseAnswer(answer.text, word.senses.length);
      const sense = index !== null ? word.senses[index]! : null;
      chosen = sense ? `${index! + 1}. ${sense.lemma ? `${sense.lemma}: ` : ''}${sense.glosses.join('; ')}` : `не понять: «${answer.text}»`;
      ok = sense !== null && (c.expect.test(sense.glosses.join('; ')) || (sense.lemma !== undefined && c.expect.test(sense.lemma)));
    } else if (word.senses.length === 1) chosen = word.senses[0]!.glosses.join('; ');
    total++;
    if (ok) correct++;
    times.push(senseMs, context.ms);
    rows.push(
      `| ${word.surface} → ${word.lemma ?? ''} | ${word.senses.length} | ${chosen.replace(/\|/g, '/')} | ${ok ? '✓' : '✗'} | ${cleanShortAnswer(context.text)} | ` +
        `${Math.round(senseMs)} мс, ${Math.round(context.ms)} мс (словарь ${dictMs.toFixed(1)} мс) |`,
    );
  }
  const avg = times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0;
  const summary = `режим изучения ${model}: значение выбрано верно ${correct} из ${total}, средний запрос ${avg} мс`;
  return { summary, markdown: [`# ${summary}`, '', ...rows].join('\n') };
}
