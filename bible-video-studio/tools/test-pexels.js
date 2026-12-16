// Вибір відеокліпу з Pexels на імітованому сервері: node tools/test-pexels.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { pexelsVideo } = require('../lib/images');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bvs-px-'));
  const seen = [];
  let base = '';
  const vid = (id, duration, name) => ({
    id, duration, user: { name },
    video_files: [
      { file_type: 'video/mp4', width: 3840, height: 2160, link: `${base}/f/${id}-4k.mp4` },
      { file_type: 'video/mp4', width: 1920, height: 1080, link: `${base}/f/${id}-hd.mp4` },
      { file_type: 'video/mp4', width: 960, height: 540, link: `${base}/f/${id}-sd.mp4` },
    ],
  });
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (req.url.startsWith('/videos/search')) {
      const q = new URL(req.url, base).searchParams.get('query');
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ videos: q === 'nothing' ? [] : [vid(1, 4, 'Ann'), vid(2, 12, 'Bob'), vid(3, 20, 'Cid')] }));
    }
    if (req.url.startsWith('/f/')) return res.end(Buffer.from('MP4:' + req.url));
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let n = 0;
  const ok = (m) => { n++; console.log('✓', m); };
  try {
    const out = path.join(tmp, 'a.mp4');
    const r = await pexelsVideo('sunrise sky', out, { apiKey: 'K', minDuration: 10, apiBase: base });
    assert.strictEqual(fs.readFileSync(out, 'utf8'), 'MP4:/f/2-hd.mp4');
    assert.strictEqual(r.credit, 'Відео: Bob / Pexels');
    assert.strictEqual(seen[0].auth, 'K');
    assert.match(seen[0].url, /orientation=landscape/);
    ok('кліп не коротший за сцену, якість Full HD, автор у підписі');

    await pexelsVideo('sunrise sky', out, { apiKey: 'K', minDuration: 10, pick: 1, apiBase: base, portrait: true });
    assert.strictEqual(fs.readFileSync(out, 'utf8'), 'MP4:/f/3-hd.mp4');
    assert.match(seen[2].url, /orientation=portrait/);
    ok('«Інший кліп» бере наступний варіант; Shorts шукає вертикальні');

    await pexelsVideo('sunrise sky', out, { apiKey: 'K', minDuration: 60, apiBase: base });
    assert.strictEqual(fs.readFileSync(out, 'utf8'), 'MP4:/f/3-hd.mp4');
    ok('якщо всі кліпи коротші — найдовший (у монтажі він зациклюється)');

    await assert.rejects(pexelsVideo('nothing', out, { apiKey: 'K', apiBase: base }), /не знайдено відео/);
    await assert.rejects(pexelsVideo('x', out, { apiBase: base }), /додайте безкоштовний ключ/);
    ok('зрозумілі помилки');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${n} перевірок Pexels пройдено`);
})().catch((e) => { console.error(e); process.exit(1); });
