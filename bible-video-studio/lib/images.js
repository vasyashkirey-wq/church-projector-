// Ілюстрації: OpenAI Images, Pexels (безкоштовні фото й відеокліпи), або власні файли.
const fs = require('fs');
const path = require('path');

async function httpError(res, who) {
  let msg = res.statusText;
  try { const j = await res.json(); msg = (j.error && (j.error.message || j.error)) || j.message || JSON.stringify(j); } catch (e) { /* ignore */ }
  if (res.status === 401) msg = 'невірний API-ключ';
  return new Error(`${who}: ${msg} (HTTP ${res.status})`);
}

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Повний запит: спершу стиль каналу (паспорт стилю), потім сцена. */
function buildPrompt(prompt, { style, portrait, refs }) {
  return [
    style,
    'Scene: ' + prompt,
    refs && refs.length ? 'Use the attached reference image(s) for the character: keep his face, hair and clothing exactly the same.' : '',
    portrait ? 'Vertical 9:16 composition; keep the important action in the centre of the frame.' : 'Wide 16:9 composition with some extra space at the edges for camera movement.',
    'No text, no letters, no watermark.',
  ].filter(Boolean).join('\n');
}

async function openaiImage(prompt, outFile, { apiKey, portrait, style, refs }) {
  const size = portrait ? '1024x1536' : '1536x1024';
  const full = buildPrompt(prompt, { style, portrait, refs });
  let res;
  if (refs && refs.length) {
    // Є ескізи персонажа — генеруємо з референсами, щоб ведучий щоразу був однаковий
    const form = new FormData();
    form.append('model', 'gpt-image-1');
    form.append('prompt', full);
    form.append('size', size);
    form.append('quality', 'medium');
    for (const f of refs.slice(0, 4)) {
      form.append('image[]', new Blob([fs.readFileSync(f)], { type: MIME[path.extname(f).toLowerCase()] || 'image/png' }), path.basename(f));
    }
    res = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey }, body: form });
  } else {
    res = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-image-1', prompt: full, size, quality: 'medium', n: 1 }),
    });
  }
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
 * Безкоштовний відеокліп з Pexels для сцени (як у MoneyPrinterTurbo).
 * Обирає кліп, не коротший за сцену (якщо такий є), і файл mp4 потрібної якості:
 * найменший, що не нижчий за 1080 по короткій стороні, інакше найбільший доступний.
 */
async function pexelsVideo(query, outFile, { apiKey, portrait, pick = 0, minDuration = 0, apiBase = 'https://api.pexels.com' }) {
  if (!apiKey) throw new Error('Pexels: додайте безкоштовний ключ у налаштуваннях.');
  const url = apiBase + '/videos/search?' + new URLSearchParams({
    query: query || 'nature', orientation: portrait ? 'portrait' : 'landscape', size: 'medium', per_page: '15',
  });
  const res = await fetch(url, { headers: { Authorization: apiKey } });
  if (!res.ok) throw await httpError(res, 'Pexels');
  const j = await res.json();
  const all = (j.videos || []).filter((v) => (v.video_files || []).some((f) => /mp4/i.test(f.file_type || '') && f.link));
  if (!all.length) throw new Error('Pexels: не знайдено відео за запитом «' + query + '». Змініть ключові слова сцени.');
  const longEnough = all.filter((v) => (v.duration || 0) >= minDuration);
  const pool = longEnough.length ? longEnough : all.slice().sort((a, b) => (b.duration || 0) - (a.duration || 0));
  const video = pool[pick % pool.length];
  const files = video.video_files.filter((f) => /mp4/i.test(f.file_type || '') && f.link && f.width && f.height);
  const short = (f) => Math.min(f.width, f.height);
  const okSize = files.filter((f) => short(f) >= 1080).sort((a, b) => short(a) - short(b));
  const file = okSize[0] || files.sort((a, b) => short(b) - short(a))[0] || video.video_files.find((f) => f.link);
  const dl = await fetch(file.link);
  if (!dl.ok) throw await httpError(dl, 'Pexels (завантаження відео)');
  fs.writeFileSync(outFile, Buffer.from(await dl.arrayBuffer()));
  const who = (video.user && video.user.name) || 'автор';
  return { credit: `Відео: ${who} / Pexels`, duration: video.duration || 0 };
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

module.exports = { generate, buildPrompt, pexelsVideo };
