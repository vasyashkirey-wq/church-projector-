// Сценарій відео: або Claude пише переказ, або сцени складаються прямо з тексту Біблії.
const Anthropic = require('@anthropic-ai/sdk');
const { linesToText } = require('./speech');

const MODEL = 'claude-opus-5-5';

const SCRIPT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Коротка назва історії' },
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          frame: { type: 'string', description: 'Що на екрані (кадр), мовою озвучки' },
          image_prompt: { type: 'string', description: 'English description of the picture for this scene' },
          image_query: { type: 'string', description: '2-4 English keywords for a stock photo search' },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                speaker: { type: 'string', enum: ['narrator', 'host', 'god'] },
                text: { type: 'string' },
              },
              required: ['speaker', 'text'],
              additionalProperties: false,
            },
          },
          caption: { type: 'string', description: 'Короткий напис на екрані або порожній рядок' },
          fact: { type: 'boolean', description: 'Сцена містить цікавинку з коментаря' },
          host_in_frame: { type: 'boolean' },
          animation: { type: 'string', enum: ['puppet', 'ai_video'] },
        },
        required: ['frame', 'image_prompt', 'image_query', 'lines', 'caption', 'fact', 'host_in_frame', 'animation'],
        additionalProperties: false,
      },
    },
    youtube_title: { type: 'string' },
    youtube_description: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    thumbnail_text: { type: 'string', description: '2-5 слів великими літерами для обкладинки' },
  },
  required: ['title', 'scenes', 'youtube_title', 'youtube_description', 'tags', 'thumbnail_text'],
  additionalProperties: false,
};

const SYSTEM = `You write scripts for a YouTube channel that retells Bible stories as an animated series.

Faithfulness comes first:
- Retell what the passage says. Do not invent dialogue, names, motives or events that are not in Scripture. Where you add historical, linguistic or cultural context, keep it well established and present it as explanation, not as part of the text.
- Do not push one denomination's doctrine. A short closing thought is fine if it stays with what the passage itself teaches.
- God the Father never has a human form: in frames and image prompts He is present only as light, radiance, rays, cloud or fire, and as a voice. Jesus may be shown respectfully.

Voices (each scene has one or more lines, in the narration language, natural spoken style, short sentences that read well aloud):
- narrator: retells the story close to the Bible text and quotes it.
- god: the words God speaks in the passage, exactly as in the Bible text, as their own line (the narrator introduces them, e.g. "And God said:").
- host: only if a host character is given. A friendly guide who leads the viewer through the story, reacts, makes a light joke now and then, and explains one interesting detail at a time. Never mocks the text.

Interesting facts ("fact": true): when a commentary text is provided, the host explains short, concrete facts from it (word meanings, context). Retell the commentary faithfully in simple words and do not attribute to it anything it does not say. Without a commentary, use only widely accepted facts, and use them sparingly.

Scenes:
- One picture or short clip plus the lines heard over it. Split at natural turns in the story. Each scene about 10-25 seconds.
- frame: what the viewer sees, in the narration language, like a storyboard note (setting, action, light, what the host does).
- image_prompt: in English, one illustration of that frame: setting, people, action, light, mood; historically plausible ancient Near Eastern clothing and places; no text or letters in the image; no gore. When the host is in the frame, describe him with his fixed traits. Repeat each character's look in every prompt where they appear.
- caption: a short on-screen title when the frame calls for one (e.g. "In the beginning", "Day 1"), otherwise empty. Captions are added by the editor, never drawn into the picture.
- animation: "ai_video" only for 3-5 key dramatic moments (e.g. light breaking through darkness), "puppet" for the rest.
- image_query: 2-4 plain English keywords for a stock-photo search, never names of people.

YouTube:
- youtube_title: under 70 characters, honest and inviting, no clickbait.
- youtube_description: 2-3 short paragraphs about the story, then the Bible reference, then 3-5 hashtags on the last line.
- tags: 8-15 search tags in the narration language, plus a few in English.`;

const AUDIENCE = {
  adults: 'дорослі глядачі',
  family: 'сімейний перегляд, зрозуміло і дітям, і дорослим',
  kids: 'діти 6–10 років: прості слова, теплий тон, без страшних подробиць',
};

function targetFor(format, length) {
  if (format === 'short') return { words: '90-130', scenes: '4-6', note: 'This is a YouTube Short under 60 seconds: start with a strong hook in the first sentence, end with one memorable line.' };
  if (length === 'xl') return { words: '1400-1900', scenes: '16-24', note: 'Long-form video of about 10-14 minutes.' };
  if (length === 'long') return { words: '900-1300', scenes: '12-16', note: 'Video of about 6-9 minutes.' };
  return { words: '450-700', scenes: '7-10', note: 'Video of about 3-5 minutes.' };
}

/** Claude пише сценарій. Повертає { title, scenes:[{narration, imagePrompt, imageQuery}], youtube, thumbnailText }. */
async function generateWithClaude({ apiKey, topic, reference, bibleText, audience, format, length, language, extra, host, commentary, commentaryName, tone }) {
  const client = new Anthropic({ apiKey });
  const t = targetFor(format, length);
  const lang = language === 'cs' ? 'Czech' : language === 'en' ? 'English' : language === 'ru' ? 'Russian' : 'Ukrainian';
  const parts = [
    `Story: ${topic || '(see reference)'}`,
    reference ? `Bible reference: ${reference}` : '',
    bibleText ? `Bible text of the passage (use it as the source; quote key lines from it verbatim):\n"""\n${bibleText}\n"""` : '',
    host ? `Host character: ${host.name} — ${host.traits}. Use the host for the intro, the ending and the interesting facts.` : 'No host character in this video: use only narrator and god lines.',
    commentary ? `Commentary for the interesting facts${commentaryName ? ' (' + commentaryName + ')' : ''}:\n"""\n${commentary}\n"""` : '',
    tone || '',
    `Narration language: ${lang}.`,
    `Audience: ${AUDIENCE[audience] || AUDIENCE.family}.`,
    `Length: ${t.words} words of narration in total, ${t.scenes} scenes. ${t.note}`,
    extra ? `Additional wishes from the channel author: ${extra}` : '',
  ].filter(Boolean);

  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCRIPT_SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: parts.join('\n\n') }],
  });
  let msg;
  try {
    msg = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Невірний ключ Claude. Перевірте його в налаштуваннях.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('Ключ Claude не має доступу до моделі ' + MODEL + '.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude: забагато запитів або вичерпано ліміт. Спробуйте за хвилину.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Немає з’єднання з Claude. Перевірте інтернет.');
    if (e instanceof Anthropic.APIError) throw new Error('Claude: ' + e.message);
    throw e;
  }
  if (msg.stop_reason === 'refusal') {
    throw new Error('Claude відмовився писати цей сценарій' + (msg.stop_details && msg.stop_details.explanation ? ': ' + msg.stop_details.explanation : '.'));
  }
  if (msg.stop_reason === 'max_tokens') throw new Error('Сценарій вийшов задовгим і обірвався. Оберіть меншу тривалість.');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('Claude повернув некоректну відповідь. Спробуйте ще раз.'); }
  if (!Array.isArray(data.scenes) || !data.scenes.length) throw new Error('Сценарій без сцен. Спробуйте ще раз.');
  return {
    title: data.title,
    scenes: data.scenes.map((s) => ({
      narration: linesToText(s.lines.filter((l) => l.text && l.text.trim()).map((l) => ({ speaker: host || l.speaker !== 'host' ? l.speaker : 'narrator', text: l.text }))),
      frame: s.frame.trim(),
      imagePrompt: s.image_prompt.trim(),
      imageQuery: s.image_query.trim(),
      caption: s.caption.trim(),
      fact: !!s.fact,
      hostInFrame: !!(host && s.host_in_frame),
      animation: s.animation === 'ai_video' ? 'ai_video' : 'puppet',
    })),
    youtube: { title: data.youtube_title, description: data.youtube_description, tags: data.tags },
    thumbnailText: data.thumbnail_text,
  };
}

/** Перевірка ключа: дешевий запит без генерації. */
async function testClaudeKey(apiKey) {
  const client = new Anthropic({ apiKey });
  await client.models.retrieve(MODEL);
  return true;
}

/**
 * Безкоштовний режим: сцени — це групи віршів, читаємо сам текст Писання.
 * verses: [{ch, v, text}] або просто bibleText.
 */
function generateFromBible({ topic, reference, verses, bibleText, format }) {
  const maxChars = format === 'short' ? 1000 : 6000;
  const perScene = format === 'short' ? 200 : 420;
  let units = (verses && verses.length)
    ? verses.map((v) => v.text)
    : splitSentences(bibleText || '');
  units = units.map((s) => s.trim()).filter(Boolean);
  if (!units.length) throw new Error('Немає тексту. Вставте текст уривку або оберіть переклад і посилання.');

  const scenes = [];
  let total = 0;
  let cur = '';
  for (const u of units) {
    if (total + u.length > maxChars && scenes.length) break;
    if (cur && (cur.length + u.length > perScene)) { scenes.push(cur); cur = ''; }
    cur = cur ? cur + ' ' + u : u;
    total += u.length;
  }
  if (cur) scenes.push(cur);

  const title = topic || reference || 'Біблійна історія';
  const intro = reference ? `${title}. ${reference}.` : `${title}.`;
  scenes[0] = intro + ' ' + scenes[0];
  return {
    title,
    scenes: scenes.map((n) => ({ narration: 'Оповідач: ' + n, frame: '', imagePrompt: `${title}, biblical scene`, imageQuery: 'bible ancient landscape', caption: '', fact: false, hostInFrame: false, animation: 'puppet' })),
    youtube: {
      title: (title + (reference ? ' — ' + reference : '')).slice(0, 95),
      description: `${title}${reference ? ' (' + reference + ')' : ''}.\n\nТекст Святого Письма.\n\n#Біблія #БіблійніІсторії`,
      tags: ['Біблія', 'біблійні історії', 'Святе Письмо', title, 'Bible story'],
    },
    thumbnailText: title.toUpperCase().split(/\s+/).slice(0, 4).join(' '),
  };
}

function splitSentences(text) {
  return String(text).replace(/\s+/g, ' ').match(/[^.!?…]+[.!?…]+["»”]?|[^.!?…]+$/g) || [];
}

module.exports = { generateWithClaude, generateFromBible, testClaudeKey, splitSentences, MODEL };
