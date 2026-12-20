// Склейка роликов Reels из снятых сцен (scripts/promo/promo.spec.ts): bench-out/promo/<язык>/scenes.json
// + bench-out/promo/music.wav → bench-out/promo/metaphrast-reels-<язык>.mp4 (1080×1920, H.264, 30 к/с, AAC).
// Без music.wav — ролик без звука и предупреждение. ffmpeg — из PATH или переменной FFMPEG.
// Запуск: node scripts/promo/assemble.mjs [ru] [kk]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const OUT = 'bench-out/promo';
const MUSIC = `${OUT}/music.wav`;
const FPS = 30;
const FADE_OUT = 1.8;
const ENCODE = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS)];

const ffmpeg = (args) => execFileSync(FFMPEG, ['-y', '-v', 'error', ...args], { stdio: 'inherit' });
const seconds = (ms) => (ms / 1000).toFixed(3);

async function assemble(lang) {
  const dir = `${OUT}/${lang}`;
  const { frame, scenes } = JSON.parse(await readFile(`${dir}/scenes.json`, 'utf8'));
  const work = `${dir}/segments`;
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const segments = [];
  let total = 0;
  for (const [i, scene] of scenes.entries()) {
    const out = `${work}/s${i}.mp4`;
    if (scene.kind === 'still') {
      // Заставка проявляется из фона, финал появляется быстро.
      const fade = i === 0 ? 'fade=t=in:st=0:d=0.5:color=white,' : 'fade=t=in:st=0:d=0.2:color=white,';
      ffmpeg(['-loop', '1', '-t', seconds(scene.ms), '-i', `${dir}/${scene.image}`, '-vf', `${fade}fps=${FPS},format=yuv420p`, ...ENCODE, out]);
      total += scene.ms;
    } else {
      const ms = scene.frames.reduce((sum, f) => sum + f.ms, 0);
      const list = scene.frames.flatMap((f) => [`file '../${f.file}'`, `duration ${seconds(f.ms)}`]);
      list.push(`file '../${scene.frames.at(-1).file}'`); // concat берёт длительность последнего кадра, только если он повторён
      await writeFile(`${work}/s${i}.txt`, list.join('\n'));
      const { x, y, width, height } = scene.window;
      ffmpeg([
        '-loop', '1', '-i', `${dir}/${scene.background}`,
        '-f', 'concat', '-safe', '0', '-i', `${work}/s${i}.txt`,
        '-filter_complex',
        `[1:v]scale=${width}:${height}:flags=lanczos,fps=${FPS},tpad=stop_mode=clone:stop_duration=1[p];` +
          `[0:v][p]overlay=${x}:${y},format=yuv420p`,
        '-t', seconds(ms), ...ENCODE, out,
      ]);
      total += ms;
    }
    segments.push(`file 's${i}.mp4'`);
  }
  await writeFile(`${work}/segments.txt`, segments.join('\n'));
  const video = `${work}/video.mp4`;
  ffmpeg(['-f', 'concat', '-safe', '0', '-i', `${work}/segments.txt`, '-c', 'copy', video]);

  const result = `${OUT}/metaphrast-reels-${lang}.mp4`;
  const length = total / 1000;
  if (existsSync(MUSIC)) {
    // Громкость −14 LUFS (норма Instagram) в два прохода: замер, затем точная линейная подстройка.
    const shape = `atrim=0:${length.toFixed(3)},afade=t=out:st=${(length - FADE_OUT).toFixed(3)}:d=${FADE_OUT}`;
    const target = 'I=-14.5:TP=-1.5:LRA=11'; // на 0,5 тише: AAC добавляет ~0,4 LU
    const pass = spawnSync(FFMPEG, ['-hide_banner', '-i', MUSIC, '-af', `${shape},loudnorm=${target}:print_format=json`, '-f', 'null', '-'], {
      encoding: 'utf8',
    });
    const m = JSON.parse(/\{[^{}]*"input_i"[^{}]*\}/.exec(pass.stderr)?.[0] ?? 'null');
    if (!m) throw new Error(`Не удалось замерить громкость музыки:\n${pass.stderr.slice(-500)}`);
    ffmpeg([
      '-i', video, '-i', MUSIC,
      '-filter_complex',
      `[1:a]${shape},loudnorm=${target}:linear=true:measured_I=${m.input_i}:measured_TP=${m.input_tp}:` +
        `measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset},aresample=48000[a]`,
      '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', result,
    ]);
  } else {
    console.warn(`Нет ${MUSIC}: ролик ${lang} без звука.`);
    ffmpeg(['-i', video, '-c', 'copy', '-movflags', '+faststart', result]);
  }
  console.log(`${result}: ${frame.width}×${frame.height}, ${length.toFixed(1)} с`);
}

const langs = process.argv.slice(2);
for (const lang of langs.length ? langs : ['ru', 'kk']) {
  if (!existsSync(`${OUT}/${lang}/scenes.json`)) {
    console.warn(`Нет ${OUT}/${lang}/scenes.json: сначала съёмка (npm run promo).`);
    continue;
  }
  await assemble(lang);
}
