// Ілюстрації: OpenAI Images, Pexels (безкоштовні фото), або власні файли.
const fs = require('fs');
const path = require('path');

async function httpError(res, who) {
  let msg = res.statusText;
  try { const j = await res.json(); msg = (j.error && (j.error.message || j.error)) || j.message || JSON.stringify(j); } catch (e) { /* ignore */ }
  if (res.status === 401) msg = 'невірний API-ключ';
  return new Error(`${who}: ${msg} (HTTP ${res.status})`);
}

async function openaiImage(prompt, outFile, { apiKey, portrait, style }) {
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-image-1',
      prompt: [prompt, style].filter(Boolean).join('. ') + '. No text, no letters, no watermark.',
      size: portrait ? '1024x1536' : '1536x1024',
      quality: 'medium',
      n: 1,
    }),
  });
  if (!res.ok) throw await httpError(res, 'OpenAI Images');
  const j = await res.json();
  const b64 = j.data && j.data[0] && j.data[0].b64_json;
  if (!b64) throw new Error('OpenAI Images: порожня відповідь.');
  fs.writeFileSync(outFile, Buffer.from(b64, 'base64'));
}

async function pexelsImage(query, outFile, { apiKey, portrait, pick = 0 }) {
  const url = 'https://api.pexels.com/v1/search?' + new URLSearchParams({
    query: query || 'bible', orientation: portrait ? 'portrait' : 'landscape', per_page: '10',
  });
  const res = await fetch(url, { headers: { Authorization: apiKey } });
  if (!res.ok) throw await httpError(res, 'Pexels');
  const j = await res.json();
  if (!j.photos || !j.photos.length) throw new Error('Pexels: нічого не знайдено за запитом «' + query + '».');
  const photo = j.photos[pick % j.photos.length];
  const img = await fetch(photo.src.large2x || photo.src.original);
  if (!img.ok) throw await httpError(img, 'Pexels (завантаження)');
  fs.writeFileSync(outFile, Buffer.from(await img.arrayBuffer()));
  return { credit: `Фото: ${photo.photographer} / Pexels` };
}

/**
 * provider: openai | pexels. Повертає { file, credit? }.
 * pick — номер варіанту для Pexels (щоб «Інша картинка» давала нову).
 */
async function generate(provider, scene, outBase, opts) {
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  if (provider === 'openai') {
    const file = outBase + '.png';
    await openaiImage(scene.imagePrompt, file, opts);
    return { file };
  }
  if (provider === 'pexels') {
    const file = outBase + '.jpg';
    const r = await pexelsImage(scene.imageQuery || scene.imagePrompt, file, opts);
    return { file, credit: r.credit };
  }
  throw new Error('Невідоме джерело картинок: ' + provider);
}

module.exports = { generate };
