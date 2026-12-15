// Сценарій відео: або Claude пише переказ, або сцени складаються прямо з тексту Біблії.
const Anthropic = require('@anthropic-ai/sdk');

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
          narration: { type: 'string', description: 'Текст диктора для сцени' },
          image_prompt: { type: 'string', description: 'English prompt for an illustration of this scene' },
          image_query: { type: 'string', description: '2-4 English keywords for a stock photo search' },
        },
        required: ['narration', 'image_prompt', 'image_query'],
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

const SYSTEM = `You write narration scripts for YouTube videos that retell Bible stories.

Faithfulness comes first:
- Retell what the passage says. Do not invent dialogue, names, motives or events that are not in Scripture. Where you add historical or cultural context, keep it well established and phrase it as context, not as part of the text.
- Do not push one denomination's doctrine. A short closing reflection is fine if it stays with what the passage itself teaches.
- Write the narration in the language you are asked for, in natural spoken style, with short sentences that read well aloud. Spell out numbers as words where a narrator would say them.

Scenes:
- Each scene is one picture on screen plus the narration heard over it. Split at natural turns in the story.
- image_prompt is in English and describes one illustration: setting, people, action, light, mood; historically plausible ancient Near Eastern clothing and places; "painterly, cinematic, warm light" style; no text, letters or captions in the image; no gore. Do not depict God the Father as a person: show light, fire, cloud or a voice from heaven instead. Jesus may be shown respectfully.
- Repeat a character's look (age, hair, clothing colour) in every prompt where they appear, so the pictures stay consistent.
- image_query is 2-4 plain English keywords for a stock-photo search (landscape, objects, mood), never names of people.

YouTube:
- youtube_title: under 70 characters, honest and inviting, no clickbait, no ALL CAPS words except the thumbnail.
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
async function generateWithClaude({ apiKey, topic, reference, bibleText, audience, format, length, language, extra }) {
  const client = new Anthropic({ apiKey });
  const t = targetFor(format, length);
  const lang = language === 'cs' ? 'Czech' : language === 'en' ? 'English' : language === 'ru' ? 'Russian' : 'Ukrainian';
  const parts = [
    `Story: ${topic || '(see reference)'}`,
    reference ? `Bible reference: ${reference}` : '',
    bibleText ? `Bible text of the passage (use it as the source; quote key lines from it verbatim):\n"""\n${bibleText}\n"""` : '',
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
    scenes: data.scenes.map((s) => ({ narration: s.narration.trim(), imagePrompt: s.image_prompt.trim(), imageQuery: s.image_query.trim() })),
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
    scenes: scenes.map((n) => ({ narration: n, imagePrompt: `${title}, biblical scene, painterly, cinematic, warm light, no text`, imageQuery: 'bible ancient landscape' })),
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
