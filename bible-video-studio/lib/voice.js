// Озвучка сцени кількома голосами: оповідач, ведучий, Бог. Кожна репліка кешується,
// тож після правки однієї репліки переозвучується лише вона.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ff = require('./ffmpeg');
const tts = require('./tts');

const GAP = 0.3; // пауза між репліками, с
// Голос Бога: трохи нижче й з глибоким відлунням
const GOD_FX = 'asetrate=48000*0.93,aresample=48000,aecho=0.8:0.6:90|170:0.28|0.16';

/**
 * segments: [{speaker, text}]; optsFor(speaker) → параметри для tts.synthesize (без зміни між викликами).
 * Повертає { file, segments: [{speaker, text, start, end}], duration }.
 */
async function voiceSegments({ segments, provider, optsFor, cacheDir, outFile, godEcho = true, signal }) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const parts = [];
  for (const seg of segments) {
    if (signal && signal.aborted) throw new Error('Скасовано');
    const opts = optsFor(seg.speaker);
    const { apiKey, ...stable } = opts;
    const fx = seg.speaker === 'god' && godEcho ? GOD_FX : '';
    const key = crypto.createHash('sha1').update(JSON.stringify([provider, stable, seg.text, fx])).digest('hex').slice(0, 20);
    const norm = path.join(cacheDir, key + '.wav');
    if (!fs.existsSync(norm)) {
      const raw = await tts.synthesize(provider, seg.text, path.join(cacheDir, key + '-raw'), opts);
      const af = [fx, 'aresample=48000', 'aformat=channel_layouts=mono'].filter(Boolean).join(',');
      await ff.run(['-i', raw, '-af', af, '-ar', '48000', '-ac', '1', norm + '.tmp.wav']);
      fs.renameSync(norm + '.tmp.wav', norm);
      fs.rmSync(raw, { force: true });
    }
    parts.push({ ...seg, file: norm, dur: await ff.duration(norm) });
  }
  if (!parts.length) throw new Error('Порожній текст сцени.');

  // Склеюємо репліки з короткими паузами
  const args = [];
  parts.forEach((p) => args.push('-i', p.file));
  const chain = parts.map((p, i) => (i < parts.length - 1 ? `[${i}:a]apad=pad_dur=${GAP}[p${i}]` : `[${i}:a]anull[p${i}]`));
  const filter = chain.join(';') + ';' + parts.map((p, i) => `[p${i}]`).join('') + `concat=n=${parts.length}:v=0:a=1[out]`;
  args.push('-filter_complex', filter, '-map', '[out]', '-ar', '48000', '-ac', '1', outFile);
  await ff.run(args, { signal });

  let t = 0;
  const timed = parts.map((p, i) => {
    const r = { speaker: p.speaker, text: p.text, start: t, end: t + p.dur };
    t += p.dur + (i < parts.length - 1 ? GAP : 0);
    return r;
  });
  return { file: outFile, segments: timed, duration: t };
}

module.exports = { voiceSegments };
