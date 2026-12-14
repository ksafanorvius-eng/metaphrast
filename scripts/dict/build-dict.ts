/**
 * npm run dict — собирает словари режима изучения (ROADMAP шаг 7) в data/dict/:
 *   ja.dict.gz — из JMdict (английская версия jmdict-simplified, скачивается с GitHub);
 *   zh.dict.gz — из CC-CEDICT: файл cedict_1_0_ts_utf-8_mdbg.txt.gz (или .zip) скачивается вручную
 *     с https://www.mdbg.net/chinese/dictionary?page=cedict (сайт запрещает скачивание скриптом)
 *     и кладётся в data/dict-src/.
 * `npm run build` копирует data/dict/ в dist/dict/. В git данные не попадают.
 *
 * Флаги: --offline — не ходить в сеть, взять уже скачанный JMdict; --only ja|zh.
 * Обновлять раз в месяц-два: лицензия JMdict (EDRDG) требует регулярно обновлять данные.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';
import {
  buildCharReadings,
  buildDictFile,
  DICT_FORMAT,
  DICT_VERSION,
  encodeJaEntry,
  encodeZhEntry,
  parseCedictLine,
  type DictHeader,
  type JaEntry,
  type ZhEntry,
} from '@lm-translate/core';

const SRC = 'data/dict-src';
const OUT = 'data/dict';
const JMDICT_REPO = 'scriptin/jmdict-simplified';
const CEDICT_FILE = 'cedict_1_0_ts_utf-8_mdbg.txt.gz';

/** Сколько значений (gloss) брать в одном значении слова и сколько значений слова: размер файла. */
const MAX_GLOSSES = 4;
const MAX_SENSES = 10;

const args = process.argv.slice(2);
const offline = args.includes('--offline');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const today = new Date().toISOString().slice(0, 10);

mkdirSync(SRC, { recursive: true });
mkdirSync(OUT, { recursive: true });

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

/** Первый файл .json из архива .tgz (формат tar: заголовок 512 байт, размер — восьмеричное число). */
function jsonFromTgz(tgz: Buffer): Buffer {
  const tar = gunzipSync(tgz);
  let pos = 0;
  while (pos + 512 <= tar.length) {
    const name = tar.subarray(pos, pos + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tar.subarray(pos + 124, pos + 136).toString('utf8').replace(/\0.*$/s, '').trim(), 8);
    const data = pos + 512;
    if (name.endsWith('.json')) return tar.subarray(data, data + size);
    pos = data + Math.ceil(size / 512) * 512;
  }
  throw new Error('В архиве JMdict нет файла .json');
}

/** Первый файл из архива .zip (локальный заголовок: метод сжатия, размеры, имя; deflate или без сжатия). */
function firstFromZip(zip: Buffer): Buffer {
  if (zip.readUInt32LE(0) !== 0x04034b50) throw new Error('Это не архив zip');
  const method = zip.readUInt16LE(8);
  let size = zip.readUInt32LE(18);
  const nameLength = zip.readUInt16LE(26);
  const extraLength = zip.readUInt16LE(28);
  const data = 30 + nameLength + extraLength;
  // Размер может быть записан после данных (флаг 0x08): тогда распаковываем до конца потока deflate.
  if (size === 0) size = zip.length - data;
  const body = zip.subarray(data, data + size);
  if (method === 0) return body;
  if (method === 8) return inflateRawSync(body);
  throw new Error(`Архив zip: метод сжатия ${method} не поддерживается`);
}

// ---------- JMdict ----------

interface SimplifiedTag {
  common: boolean;
  text: string;
  tags: string[];
  appliesToKanji?: string[];
}
interface SimplifiedSense {
  partOfSpeech: string[];
  appliesToKanji: string[];
  appliesToKana: string[];
  misc: string[];
  info: string[];
  gloss: { lang: string; text: string }[];
}
interface SimplifiedWord {
  id: string;
  kanji: SimplifiedTag[];
  kana: SimplifiedTag[];
  sense: SimplifiedSense[];
}
interface Simplified {
  version: string;
  dictDate: string;
  words: SimplifiedWord[];
}

async function jmdictArchive(): Promise<string> {
  const local = readdirSync(SRC).filter((f) => /^jmdict-eng-\d.*\.json\.tgz$/.test(f)).sort();
  if (offline) {
    const last = local[local.length - 1];
    if (!last) throw new Error(`Нет скачанного JMdict в ${SRC} (запустите без --offline)`);
    return join(SRC, last);
  }
  const response = await fetch(`https://api.github.com/repos/${JMDICT_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lm-translate-dict-builder' },
  });
  if (!response.ok) throw new Error(`GitHub: ${response.status} ${response.statusText}`);
  const release = (await response.json()) as { tag_name: string; assets: { name: string; browser_download_url: string; size: number }[] };
  const asset = release.assets.find((a) => /^jmdict-eng-\d.*\.json\.tgz$/.test(a.name));
  if (!asset) throw new Error(`В релизе ${release.tag_name} нет jmdict-eng-*.json.tgz`);
  const path = join(SRC, asset.name);
  if (existsSync(path) && readFileSync(path).length === asset.size) {
    console.log(`JMdict ${release.tag_name}: уже скачан`);
    return path;
  }
  console.log(`JMdict ${release.tag_name}: скачиваю ${asset.name} (${mb(asset.size)})…`);
  const file = await fetch(asset.browser_download_url);
  if (!file.ok) throw new Error(`Скачивание JMdict: ${file.status}`);
  writeFileSync(path, Buffer.from(await file.arrayBuffer()));
  return path;
}

function toJaEntry(word: SimplifiedWord): JaEntry {
  const all = (list: string[]) => (list.length === 0 || list[0] === '*' ? null : list);
  return {
    id: word.id,
    kanji: word.kanji.map((k) => ({ text: k.text, common: k.common, tags: k.tags })),
    kana: word.kana.map((k) => ({ text: k.text, common: k.common, tags: k.tags, appliesTo: all(k.appliesToKanji ?? ['*']) })),
    senses: word.sense.slice(0, MAX_SENSES).map((s) => ({
      pos: s.partOfSpeech,
      glosses: s.gloss.filter((g) => g.lang === 'eng').slice(0, MAX_GLOSSES).map((g) => g.text),
      misc: s.misc,
      kanjiOnly: all(s.appliesToKanji),
      kanaOnly: all(s.appliesToKana),
      info: s.info.join('; '),
    })),
  };
}

async function buildJa(): Promise<void> {
  const archive = await jmdictArchive();
  console.log(`JMdict: читаю ${archive}…`);
  const data = JSON.parse(jsonFromTgz(readFileSync(archive)).toString('utf8')) as Simplified;
  const lines = data.words.map((w) => encodeJaEntry(toJaEntry(w)));
  const header: DictHeader = {
    format: DICT_FORMAT,
    version: DICT_VERSION,
    lang: 'ja',
    source: 'JMdict',
    sourceDate: data.dictDate,
    built: today,
    entries: lines.length,
    attribution: 'JMdict © EDRDG, CC BY-SA 4.0 (www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project)',
  };
  write('ja', buildDictFile(header, lines));
}

// ---------- CC-CEDICT ----------

function buildZh(): void {
  const path = join(SRC, CEDICT_FILE);
  const plain = join(SRC, CEDICT_FILE.replace(/\.gz$/, ''));
  const zip = join(SRC, CEDICT_FILE.replace(/\.txt\.gz$/, '.zip'));
  if (!existsSync(path) && !existsSync(plain) && !existsSync(zip)) {
    console.warn(
      `CC-CEDICT не найден: скачайте ${CEDICT_FILE} с https://www.mdbg.net/chinese/dictionary?page=cedict ` +
        `и положите в ${SRC}/. Китайский словарь пропущен.`,
    );
    return;
  }
  const text = existsSync(path)
    ? gunzipSync(readFileSync(path)).toString('utf8')
    : existsSync(zip)
      ? firstFromZip(readFileSync(zip)).toString('utf8')
      : readFileSync(plain, 'utf8');
  const date = /^#! date=(\S+)/m.exec(text)?.[1] ?? '';
  const entries = text.split(/\r?\n/).map(parseCedictLine).filter((e): e is ZhEntry => e !== null);
  const header: DictHeader = {
    format: DICT_FORMAT,
    version: DICT_VERSION,
    lang: 'zh',
    source: 'CC-CEDICT',
    sourceDate: date.slice(0, 10),
    built: today,
    entries: entries.length,
    attribution: 'CC-CEDICT © MDBG, CC BY-SA 4.0 (www.mdbg.net/chinese/dictionary?page=cedict)',
    charReadings: buildCharReadings(entries),
  };
  write('zh', buildDictFile(header, entries.map(encodeZhEntry)));
}

function write(lang: string, text: string): void {
  const raw = Buffer.from(text, 'utf8');
  const packed = gzipSync(raw, { level: 9 });
  const out = join(OUT, `${lang}.dict.gz`);
  writeFileSync(out, packed);
  console.log(`${out}: ${mb(raw.length)} → ${mb(packed.length)} в gzip`);
}

if (only !== 'zh') await buildJa();
if (only !== 'ja') buildZh();
