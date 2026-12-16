// Спільний виклик Claude зі структурованою JSON-відповіддю (сценарист і агенти-оцінювачі).
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = 'claude-opus-5-5';

/**
 * content — рядок або масив блоків (text / image base64).
 * Повертає розібраний JSON за схемою. what — для повідомлень про помилки («сценарій», «оцінку»…).
 */
async function askJSON({ apiKey, system, content, schema, effort = 'medium', maxTokens = 32000, what = 'відповідь', signal, baseURL }) {
  if (!apiKey) throw new Error('Потрібен ключ Claude (Налаштування → Ключі AI-сервісів).');
  const client = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort, format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content }],
  }, signal ? { signal } : undefined);
  let msg;
  try {
    msg = await stream.finalMessage();
  } catch (e) {
    if (signal && signal.aborted) throw new Error('Скасовано');
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Невірний ключ Claude. Перевірте його в налаштуваннях.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('Ключ Claude не має доступу до моделі ' + MODEL + '.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude: забагато запитів або вичерпано ліміт. Спробуйте за хвилину.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Немає з’єднання з Claude. Перевірте інтернет.');
    if (e instanceof Anthropic.APIError) throw new Error('Claude: ' + e.message);
    throw e;
  }
  if (msg.stop_reason === 'refusal') {
    throw new Error(`Claude відмовився готувати ${what}` + (msg.stop_details && msg.stop_details.explanation ? ': ' + msg.stop_details.explanation : '.'));
  }
  if (msg.stop_reason === 'max_tokens') throw new Error(`Claude: ${what} вийшла задовгою і обірвалася. Спробуйте ще раз.`);
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try { return JSON.parse(text); } catch (e) { throw new Error('Claude повернув некоректну відповідь. Спробуйте ще раз.'); }
}

/** Блок-картинка для Claude з файлу JPEG/PNG. */
function imageBlock(buf, mediaType = 'image/jpeg') {
  return { type: 'image', source: { type: 'base64', media_type: mediaType, data: Buffer.from(buf).toString('base64') } };
}

async function testKey(apiKey) {
  const client = new Anthropic({ apiKey });
  await client.models.retrieve(MODEL);
  return true;
}

module.exports = { askJSON, imageBlock, testKey, MODEL };
