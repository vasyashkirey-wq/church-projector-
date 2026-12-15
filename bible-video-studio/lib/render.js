// Збирання відео: сцени з ефектом Ken Burns, субтитри, заставки, музика з приглушенням під голос.
const fs = require('fs');
const path = require('path');
const ff = require('./ffmpeg');
const { plainText } = require('./speech');

const FPS = 30;
const LEAD = 0.35; // пауза перед голосом у кожній сцені
const TAIL = 0.55; // пауза після голосу
const FADE = 0.4;

function sizeFor(format) {
  return format === 'short' ? { W: 1080, H: 1920 } : { W: 1920, H: 1080 };
}

/** Розбиває текст на шматки для субтитрів (до maxChars символів, по реченнях, комах, словах). */
function chunkText(text, maxChars) {
  const sentences = String(text).replace(/\s+/g, ' ').trim().match(/[^.!?…]+[.!?…]*["»”]?\s*/g) || [];
  const out = [];
  for (let s of sentences) {
    s = s.trim();
    if (!s) continue;
    if (s.length <= maxChars) { out.push(s); continue; }
    // Довге речення: спершу по комах/двокрапках, потім по словах
    const parts = s.split(/(?<=[,;:—])\s+/);
    let cur = '';
    for (const p of parts) {
      if (p.length > maxChars) {
        if (cur) { out.push(cur); cur = ''; }
        let line = '';
        for (const w of p.split(' ')) {
          if (line && (line + ' ' + w).length > maxChars) { out.push(line); line = w; } else line = line ? line + ' ' + w : w;
        }
        cur = line;
      } else if (cur && (cur + ' ' + p).length > maxChars) { out.push(cur); cur = p; } else cur = cur ? cur + ' ' + p : p;
    }
    if (cur) out.push(cur);
  }
  // Склеїти надто короткі хвостики з попереднім шматком
  const merged = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && c.length < 12 && (last + ' ' + c).length <= maxChars * 1.15) merged[merged.length - 1] = last + ' ' + c;
    else merged.push(c);
  }
  return merged;
}

/** Розподіл часу субтитрів пропорційно довжині тексту. */
function timeChunks(chunks, start, dur) {
  const weights = chunks.map((c) => c.length + 4);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let t = start;
  return chunks.map((text, i) => {
    const d = (dur * weights[i]) / total;
    const r = { text, start: t, end: t + d };
    t += d;
    return r;
  });
}

function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

function kenBurns(i, N, W, H) {
  const moves = [
    { z: `1+0.12*on/${N}`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' },
    { z: '1.1', x: `(iw-iw/zoom)*on/${N}`, y: 'ih/2-(ih/zoom/2)' },
    { z: `1.12-0.12*on/${N}`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' },
    { z: '1.1', x: `(iw-iw/zoom)*(1-on/${N})`, y: 'ih/2-(ih/zoom/2)' },
  ];
  const m = moves[i % moves.length];
  // Збільшуємо картинку вдвічі перед zoompan — так рух плавніший (менше «тремтіння»)
  return `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},setsar=1,` +
    `zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${N}:s=${W}x${H}:fps=${FPS}`;
}

/** Кодує один кліп: картинка + (аудіо) + накладки PNG з часом показу. */
async function encodeClip({ image, video, audio, overlays, watermark, dur, index, out, W, H, onTime, signal }) {
  const N = Math.max(1, Math.round(dur * FPS));
  // Власний кліп (напр. AI-відео з Canva) зациклюється на тривалість сцени, інакше — картинка з рухом камери
  const args = video ? ['-stream_loop', '-1', '-i', video] : ['-i', image];
  if (audio) args.push('-i', audio);
  else args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
  let inputs = 2;
  const ovIdx = [];
  for (const o of overlays) { args.push('-i', o.file); ovIdx.push(inputs++); }
  let wmIdx = null;
  if (watermark) { args.push('-i', watermark); wmIdx = inputs++; }

  const f = [video
    ? `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS},trim=duration=${dur.toFixed(3)},setpts=PTS-STARTPTS[v0]`
    : `[0:v]${kenBurns(index, N, W, H)}[v0]`];
  let last = 'v0';
  overlays.forEach((o, k) => {
    const nx = `v${k + 1}`;
    f.push(`[${last}][${ovIdx[k]}:v]overlay=0:0:enable='between(t,${o.start.toFixed(3)},${o.end.toFixed(3)})'[${nx}]`);
    last = nx;
  });
  if (wmIdx != null) { f.push(`[${last}][${wmIdx}:v]overlay=0:0[vw]`); last = 'vw'; }
  f.push(`[${last}]fade=t=in:st=0:d=${FADE},fade=t=out:st=${(dur - FADE).toFixed(3)}:d=${FADE},format=yuv420p[vout]`);
  const delay = audio ? Math.round(LEAD * 1000) : 0;
  f.push(`[1:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${delay}|${delay},apad,atrim=0:${dur.toFixed(3)}[aout]`);

  args.push('-filter_complex', f.join(';'), '-map', '[vout]', '-map', '[aout]',
    '-t', dur.toFixed(3), '-r', String(FPS),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', out);
  await ff.run(args, { onTime, signal });
}

function saveDataUrl(dataUrl, file) {
  fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return file;
}

/**
 * Головна функція рендеру.
 * graphics(fn, opts) → data URL (див. src/graphics.js). toImageUrl(path) → data URL картинки.
 * Повертає { video, srt, thumbnail, duration }.
 */
async function renderProject({ project, dir, settings, graphics, toImageUrl, onProgress, signal }) {
  const format = project.format === 'short' ? 'short' : 'long';
  const { W, H } = sizeFor(format);
  const vertical = format === 'short';
  const tmp = path.join(dir, 'render-tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const progress = (pct, msg) => onProgress && onProgress(Math.max(0, Math.min(100, pct)), msg);

  const scenes = project.scenes || [];
  if (!scenes.length) throw new Error('У проєкті немає сцен.');
  const missing = scenes.findIndex((s) => !s.audio || !fs.existsSync(s.audio));
  if (missing >= 0) throw new Error(`Сцена ${missing + 1} ще не озвучена. Натисніть «Озвучити всі».`);

  progress(1, 'Підготовка графіки…');
  const durations = [];
  for (const s of scenes) durations.push(await ff.duration(s.audio));

  const showSubs = settings.subtitles !== false;
  const maxChars = vertical ? 34 : 80;
  const firstImage = scenes.find((s) => s.image && fs.existsSync(s.image));
  const firstImageUrl = firstImage ? toImageUrl(firstImage.image) : null;

  let watermark = null;
  if (settings.channelName && settings.watermark !== false) {
    watermark = saveDataUrl(await graphics('watermark', { W, H, text: settings.channelName }), path.join(tmp, 'wm.png'));
  }

  // План кліпів
  const clips = [];
  const srt = [];
  let timeline = 0;
  const introDur = vertical ? 2.2 : 3.5;
  if (settings.intro !== false) {
    const card = saveDataUrl(await graphics('titleCard', {
      W, H, title: project.title || 'Біблійна історія', subtitle: project.reference || '', imageUrl: firstImageUrl, seed: 1,
    }), path.join(tmp, 'intro.png'));
    clips.push({ image: card, audio: null, overlays: [], dur: introDur });
    timeline += introDur;
  }
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const d = durations[i] || 3;
    const dur = LEAD + d + TAIL;
    const video = s.video && fs.existsSync(s.video) ? s.video : null;
    let image = s.image && fs.existsSync(s.image) ? s.image : null;
    if (!image && !video) image = saveDataUrl(await graphics('background', { W, H, seed: i + 3 }), path.join(tmp, `bg${i}.png`));
    const overlays = [];
    if (s.caption && s.caption.trim()) {
      const file = saveDataUrl(await graphics('caption', { W, H, text: s.caption.trim() }), path.join(tmp, `cap${i}.png`));
      overlays.push({ file, start: 0.2, end: dur - 0.3 });
    }
    // Субтитри за репліками (з часом кожної репліки), щоб текст ішов синхронно з голосом
    const segs = (s.segments && s.segments.length ? s.segments : [{ speaker: 'narrator', text: plainText(s.narration), start: 0, end: d }]);
    const scale = s.segments && s.segments.length ? d / Math.max(0.01, s.segments[s.segments.length - 1].end) : 1;
    let k = 0;
    for (const seg of segs) {
      const timed = timeChunks(chunkText(seg.text, maxChars), LEAD + seg.start * scale, (seg.end - seg.start) * scale);
      for (const c of timed) {
        srt.push({ start: timeline + c.start, end: timeline + c.end, text: c.text });
        if (showSubs) {
          const file = saveDataUrl(await graphics('subtitle', { W, H, text: c.text, vertical, speaker: seg.speaker, style: settings.subtitleStyle || (vertical ? 'bold' : 'box') }), path.join(tmp, `sub${i}_${k++}.png`));
          overlays.push({ file, start: c.start, end: c.end });
        }
      }
    }
    clips.push({ image, video, audio: s.audio, overlays, dur });
    timeline += dur;
    progress(2 + (8 * (i + 1)) / scenes.length, 'Підготовка графіки…');
  }
  if (settings.outro !== false) {
    const outroDur = vertical ? 2.5 : 5;
    const card = saveDataUrl(await graphics('outroCard', {
      W, H, text: settings.outroText || 'Дякуємо за перегляд! Підпишіться, щоб не пропустити нові історії.',
      channel: settings.channelName || '', imageUrl: firstImageUrl, seed: 2,
    }), path.join(tmp, 'outro.png'));
    clips.push({ image: card, audio: null, overlays: [], dur: outroDur });
    timeline += outroDur;
  }

  // Кодування кліпів
  const total = timeline;
  let done = 0;
  const parts = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const out = path.join(tmp, `clip${String(i).padStart(3, '0')}.mp4`);
    await encodeClip({
      ...c, index: i, out, W, H, signal,
      watermark: c.audio ? watermark : null,
      onTime: (t) => progress(10 + (80 * (done + Math.min(t, c.dur))) / total, `Рендер сцени ${i + 1} з ${clips.length}…`),
    });
    done += c.dur;
    parts.push(out);
  }

  progress(90, 'Склеювання…');
  const list = path.join(tmp, 'list.txt');
  fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  const joined = path.join(tmp, 'joined.mp4');
  await ff.run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined], { signal });

  progress(93, 'Звук: музика і гучність…');
  const outName = format === 'short' ? 'video-shorts.mp4' : 'video.mp4';
  const out = path.join(dir, outName);
  const music = settings.musicPath && fs.existsSync(settings.musicPath) ? settings.musicPath : null;
  const vol = Math.max(0, Math.min(1, settings.musicVolume == null ? 0.25 : settings.musicVolume));
  const fadeStart = Math.max(0, total - 3).toFixed(2);
  if (music) {
    await ff.run(['-i', joined, '-stream_loop', '-1', '-i', music, '-filter_complex',
      `[0:a]asplit=2[voice][key];` +
      `[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=${vol},atrim=0:${total.toFixed(3)},afade=t=in:d=2,afade=t=out:st=${fadeStart}:d=3[mus];` +
      `[mus][key]sidechaincompress=threshold=0.03:ratio=6:attack=30:release=600[duck];` +
      `[voice][duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]`,
      '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out],
    { signal, onTime: (t) => progress(93 + (6 * t) / total, 'Звук: музика і гучність…') });
  } else {
    await ff.run(['-i', joined, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out],
      { signal, onTime: (t) => progress(93 + (6 * t) / total, 'Звук: гучність…') });
  }

  const srtFile = out.replace(/\.mp4$/, '.srt');
  fs.writeFileSync(srtFile, srt.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n'), 'utf8');

  const thumbnail = await renderThumbnail({ project, dir, graphics, toImageUrl });

  if (!settings.keepTemp) fs.rmSync(tmp, { recursive: true, force: true });
  progress(100, 'Готово');
  return { video: out, srt: srtFile, thumbnail, duration: total };
}

async function renderThumbnail({ project, dir, graphics, toImageUrl }) {
  const scenes = project.scenes || [];
  const pick = scenes.find((s) => s.image && fs.existsSync(s.image) && s.id === project.thumbnailSceneId) ||
    scenes.find((s) => s.image && fs.existsSync(s.image));
  const vertical = project.format === 'short';
  const file = path.join(dir, 'thumbnail.jpg');
  saveDataUrl(await graphics('thumbnail', {
    W: vertical ? 720 : 1280, H: vertical ? 1280 : 720,
    text: project.thumbnailText || project.title || '', reference: project.reference || '',
    imageUrl: pick ? toImageUrl(pick.image) : null, seed: 4,
  }), file);
  return file;
}

module.exports = { renderProject, renderThumbnail, chunkText, timeChunks, sizeFor };
