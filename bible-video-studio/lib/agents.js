// Агенти-оцінювачі на Claude: критик сценарію, оцінювач готового відео, аналітик трендів YouTube.
const fs = require('fs');
const path = require('path');
const ff = require('./ffmpeg');
const { askJSON, imageBlock } = require('./claude');

const CHANNEL = `The channel: Ukrainian-language Bible stories for YouTube (long 16:9 videos and Shorts 9:16), for families and believers.
Script format: three voices — "Оповідач" (narrator), "Ведучий" (host character), "Бог" (God, deeper voice). Each scene has a frame description ("Кадр"), an optional on-screen caption and narration lines.
Non-negotiable channel rules: faithfulness to Scripture (no invented doctrine, no contradictions with the Bible text); God the Father is never shown in human form — only light, radiance, rays, a voice (Jesus may be shown); respectful tone towards God, Scripture and faith; family-friendly.
Write all your feedback in Ukrainian, concrete and practical, addressed to the channel author. Praise only what is really strong. Never invent numbers.`;

const SCORE = {
  type: 'object',
  properties: { criterion: { type: 'string' }, score: { type: 'integer', description: '1..10' }, comment: { type: 'string' } },
  required: ['criterion', 'score', 'comment'],
  additionalProperties: false,
};

// ---------- 1. Критик сценарію ----------

const SCRIPT_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    overall: { type: 'integer', description: 'Overall score 1..10' },
    verdict: { type: 'string', description: '2-3 sentences: is it ready to publish and what matters most' },
    scores: { type: 'array', items: SCORE },
    strengths: { type: 'array', items: { type: 'string' } },
    scene_fixes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          scene: { type: 'integer', description: '1-based scene number' },
          problem: { type: 'string' },
          suggestion: { type: 'string' },
          new_narration: { type: 'string', description: 'Full rewritten narration of the scene in the same "Роль: текст" line format, or empty string if only advice' },
          new_frame: { type: 'string', description: 'Rewritten frame description or empty string' },
        },
        required: ['scene', 'problem', 'suggestion', 'new_narration', 'new_frame'],
        additionalProperties: false,
      },
    },
    title_ideas: { type: 'array', items: { type: 'string' } },
    thumbnail_ideas: { type: 'array', items: { type: 'string' } },
  },
  required: ['overall', 'verdict', 'scores', 'strengths', 'scene_fixes', 'title_ideas', 'thumbnail_ideas'],
  additionalProperties: false,
};

const SCRIPT_CRITERIA = [
  'Хук: чи тримають перші 5–10 секунд',
  'Вірність Писанню',
  'Захопливість і утримання до кінця',
  'Зрозумілість для аудиторії',
  'Ролі й голоси (оповідач, ведучий, Бог; правило про Бога Отця)',
  'Темп і довжина',
  'Упаковка: назва, обкладинка, опис',
];

function scriptForReview(p) {
  return p.scenes.map((s, i) => [
    `### Сцена ${i + 1}${s.animation === 'ai_video' ? ' (AI-відео)' : ''}${s.fact ? ' 💡' : ''}`,
    s.frame ? `Кадр: ${s.frame}` : '',
    s.caption ? `Напис: ${s.caption}` : '',
    s.narration,
  ].filter(Boolean).join('\n')).join('\n\n');
}

async function reviewScript({ apiKey, project: p, host, signal }) {
  if (!p.scenes.length) throw new Error('Немає сценарію для оцінки. Спершу створіть або вставте сценарій.');
  const content = [
    CHANNEL,
    `Format: ${p.format === 'short' ? 'YouTube Shorts, up to 60 s, vertical' : 'long video 16:9'}. Audience: ${p.audience || 'family'}.`,
    host ? `Host character: ${host.name} — ${host.traits}` : 'No host in this video.',
    p.reference ? `Bible reference: ${p.reference}` : '',
    p.bibleText ? `Bible text (the source to check faithfulness against):\n"""\n${p.bibleText.slice(0, 15000)}\n"""` : '',
    `YouTube title: ${(p.youtube && p.youtube.title) || p.title || '(none)'}\nThumbnail text: ${p.thumbnailText || '(none)'}\nDescription: ${((p.youtube && p.youtube.description) || '').slice(0, 1500)}`,
    `Script:\n${scriptForReview(p)}`,
    `Score each of these criteria (use exactly these names): ${SCRIPT_CRITERIA.join('; ')}.
Then list concrete fixes for specific scenes (most important first, at most 8). When a fix is a rewrite, give the complete new narration of that scene in the same "Роль: текст" format so it can be applied with one click. Give 3-5 title ideas and 2-3 thumbnail ideas.`,
  ].filter(Boolean).join('\n\n');
  return askJSON({
    apiKey, signal, what: 'оцінку сценарію', schema: SCRIPT_REVIEW_SCHEMA, effort: 'high',
    system: 'You are a demanding YouTube script editor and a careful Bible teacher who reviews scripts for a Christian Bible-stories channel.',
    content,
  });
}

// ---------- 2. Оцінювач готового відео ----------

const VIDEO_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    overall: { type: 'integer' },
    verdict: { type: 'string' },
    scores: { type: 'array', items: SCORE },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          frame: { type: 'integer', description: 'Number of the frame image the issue is seen on (0 = thumbnail)' },
          scene: { type: 'integer', description: '1-based scene number, 0 if not tied to a scene' },
          problem: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['frame', 'scene', 'problem', 'fix'],
        additionalProperties: false,
      },
    },
    style: {
      type: 'object',
      properties: {
        change_recommended: { type: 'boolean' },
        reason: { type: 'string' },
        new_style_prompt: { type: 'string', description: 'If a change is recommended: an English style block for the image generator, in the same form as the current one; otherwise empty' },
      },
      required: ['change_recommended', 'reason', 'new_style_prompt'],
      additionalProperties: false,
    },
  },
  required: ['overall', 'verdict', 'scores', 'issues', 'style'],
  additionalProperties: false,
};

const VIDEO_CRITERIA = [
  'Відповідність стилю каналу',
  'Однаковість персонажів між кадрами',
  'Читабельність субтитрів і написів',
  'Композиція під формат (Shorts: важливе в центрі)',
  'Динаміка і монтаж',
  'Обкладинка: чи хочеться клікнути',
];

function mmss(t) {
  const s = Math.max(0, Math.round(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Кадри з відео в моменти times (секунди) → JPEG-буфери. */
async function extractFrames(videoFile, times, tmpDir, signal) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const out = [];
  for (let i = 0; i < times.length; i++) {
    if (signal && signal.aborted) throw new Error('Скасовано');
    const f = path.join(tmpDir, `f${i}.jpg`);
    await ff.run(['-ss', times[i].toFixed(2), '-i', videoFile, '-frames:v', '1', '-vf', 'scale=768:-2', '-q:v', '4', f]);
    if (fs.existsSync(f)) out.push({ t: times[i], buf: fs.readFileSync(f) });
    fs.rmSync(f, { force: true });
  }
  return out;
}

/** Моменти для кадрів: середина кожної сцени (за тривалістю озвучки), не більше max. */
function frameTimes(project, duration, max = 12) {
  const n = Math.min(max, Math.max(4, project.scenes.length || 6));
  const times = [];
  for (let i = 0; i < n; i++) times.push(((i + 0.5) / n) * duration);
  return times;
}

async function reviewVideo({ apiKey, project: p, videoFile, thumbnail, duration, stylePrompt, tmpDir, signal }) {
  if (!videoFile || !fs.existsSync(videoFile)) throw new Error('Спершу змонтуйте відео (вкладка «Відео»).');
  const frames = await extractFrames(videoFile, frameTimes(p, duration), tmpDir, signal);
  const content = [{ type: 'text', text: [
    CHANNEL,
    `Current channel image style (prompt used for every picture):\n${stylePrompt || '(not set)'}`,
    `Video: "${p.title}", ${p.format === 'short' ? 'Shorts 9:16 (the bottom and right side are covered by YouTube UI)' : '16:9'}, ${mmss(duration)} long, ${p.scenes.length} scenes.`,
    'Scene list:\n' + p.scenes.map((s, i) => `${i + 1}. ${(s.frame || s.imagePrompt || '').slice(0, 160)}${s.caption ? ` [напис: ${s.caption}]` : ''}`).join('\n'),
  ].join('\n\n') }];
  if (thumbnail && fs.existsSync(thumbnail)) {
    content.push({ type: 'text', text: 'Кадр 0 — обкладинка (thumbnail):' }, imageBlock(fs.readFileSync(thumbnail)));
  }
  frames.forEach((f, i) => content.push({ type: 'text', text: `Кадр ${i + 1} — ${mmss(f.t)}:` }, imageBlock(f.buf)));
  content.push({ type: 'text', text: `Score each of these criteria (use exactly these names): ${VIDEO_CRITERIA.join('; ')}.
List concrete visible issues with the frame number (most important first, at most 10) and how to fix them in this app (regenerate the scene picture, change the frame description, change subtitle style, use a video clip, etc.).
Finally decide whether the channel's visual style itself should change to perform better on YouTube; recommend a change only with a clear reason, and then give a complete new English style block.` });
  return askJSON({
    apiKey, signal, what: 'оцінку відео', schema: VIDEO_REVIEW_SCHEMA, effort: 'high',
    system: 'You are an experienced animation director and YouTube packaging expert reviewing frames of a finished video for a Christian Bible-stories channel.',
    content,
  });
}

// ---------- 3. Аналітик трендів ----------

const TRENDS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'What is working in this niche now, 3-5 sentences' },
    patterns: {
      type: 'array',
      items: {
        type: 'object',
        properties: { pattern: { type: 'string' }, evidence: { type: 'string', description: 'Which videos (by number) show it, with their numbers' } },
        required: ['pattern', 'evidence'],
        additionalProperties: false,
      },
    },
    title_formulas: { type: 'array', items: { type: 'string' } },
    thumbnail_style: { type: 'string' },
    ideal_length: { type: 'string' },
    animation_style: {
      type: 'object',
      properties: {
        recommendation: { type: 'string' },
        preset: { type: 'string', enum: ['keep', 'painted2d', 'cinematic3d', 'storybook', 'custom'] },
        custom_prompt: { type: 'string', description: 'English style block if preset is custom, else empty' },
      },
      required: ['recommendation', 'preset', 'custom_prompt'],
      additionalProperties: false,
    },
    video_ideas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          bible_reference: { type: 'string', description: 'Bible reference in Ukrainian, e.g. "1 Самуїла 17:1-50"' },
          format: { type: 'string', enum: ['long', 'short'] },
          hook: { type: 'string' },
          why: { type: 'string' },
        },
        required: ['title', 'bible_reference', 'format', 'hook', 'why'],
        additionalProperties: false,
      },
    },
    for_my_channel: { type: 'string', description: 'What to change on the author channel, based on its own numbers if given' },
  },
  required: ['summary', 'patterns', 'title_formulas', 'thumbnail_style', 'ideal_length', 'animation_style', 'video_ideas', 'for_my_channel'],
  additionalProperties: false,
};

function videoLine(v, i) {
  const len = v.durationSec ? mmss(v.durationSec) : '?';
  return `${i + 1}. «${v.title}» — ${v.channel}; ${v.views.toLocaleString('uk')} переглядів, ${v.viewsPerDay.toLocaleString('uk')}/день, підписників ${v.subs.toLocaleString('uk')}, ` +
    `x${v.outlier} до підписників${v.vsMedian != null ? `, x${v.vsMedian} до медіани каналу` : ''}, залученість ${v.engagement}%, тривалість ${len}, ${v.ageDays} дн. тому` +
    (v.tags && v.tags.length ? `; теги: ${v.tags.slice(0, 8).join(', ')}` : '');
}

async function analyzeTrends({ apiKey, query, videos, mine, thumbs = [], stylePrompt, presets, signal }) {
  if (!videos.length && !(mine && mine.videos.length)) throw new Error('Немає відео для аналізу. Спершу знайдіть відео.');
  const content = [{ type: 'text', text: [
    CHANNEL,
    `Niche search: "${query}". Videos sorted by how far they broke out beyond their channel size (x = views / subscribers):`,
    videos.slice(0, 25).map(videoLine).join('\n'),
    mine ? `The author's own channel «${mine.channel.title}» (${mine.channel.subs} subscribers, median ${Math.round(mine.channel.medianViews)} views). Its videos, best first (x = views / channel median):\n${mine.videos.slice(0, 20).map(videoLine).join('\n')}` : 'The author\'s channel data is not available.',
    `Current image style of the channel:\n${stylePrompt || '(not set)'}`,
    `Available style presets: ${Object.entries(presets).map(([k, v]) => `${k} — ${v}`).join('; ')}.`,
  ].join('\n\n') }];
  thumbs.forEach((t) => { if (t.img) content.push({ type: 'text', text: `Обкладинка відео №${t.n}:` }, imageBlock(t.img.buf, t.img.type)); });
  content.push({ type: 'text', text: `Explain what makes the breakout videos work (topics, angles, titles, thumbnails, length, visual/animation style), always citing the video numbers and their numbers; do not invent data. Give title formulas adapted to Bible stories in Ukrainian. Recommend whether the channel's animation/image style should change (keep / a preset / custom) and why. Suggest 6 concrete video ideas with Bible references that fit both the trends and the channel rules.` });
  return askJSON({
    apiKey, signal, what: 'аналіз трендів', schema: TRENDS_SCHEMA, effort: 'high',
    system: 'You are a YouTube strategist for faith-based animated channels. You base every claim on the data given.',
    content,
  });
}

module.exports = { reviewScript, reviewVideo, analyzeTrends, frameTimes, extractFrames, SCRIPT_CRITERIA, VIDEO_CRITERIA, mmss };
