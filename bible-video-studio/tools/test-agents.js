// Агенти-оцінювачі й аналітика YouTube на імітованих серверах Claude і YouTube.
// node tools/test-agents.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ff = require('../lib/ffmpeg');

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

/** Відповідь Claude потоком SSE, як справжній API. */
function sse(res, json) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  const text = JSON.stringify(json);
  for (let i = 0; i < text.length; i += 200) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 200) } });
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } });
  ev('message_stop', {});
  res.end();
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bvs-ag-'));
  const claudeReqs = [];
  const claude = await listen((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const body = JSON.parse(b);
      claudeReqs.push({ url: req.url, body, headers: req.headers });
      const sys = body.system;
      if (/script editor/.test(sys)) {
        return sse(res, { overall: 7, verdict: 'Добре, але хук слабкий.', scores: [{ criterion: 'Хук: чи тримають перші 5–10 секунд', score: 5, comment: 'Повільно.' }], strengths: ['Вірно до тексту'],
          scene_fixes: [{ scene: 1, problem: 'Слабкий початок', suggestion: 'Почніть з питання', new_narration: 'Ведучий: А ти знаєш, що було до світла?', new_frame: '' }], title_ideas: ['Що було до світла?'], thumbnail_ideas: ['Ліхтарик у темряві'] });
      }
      if (/animation director/.test(sys)) {
        return sse(res, { overall: 6, verdict: 'Субтитри дрібні.', scores: [], issues: [{ frame: 2, scene: 2, problem: 'Дрібний напис', fix: 'Більший шрифт' }], style: { change_recommended: true, reason: 'Кіно-3D краще для Shorts', new_style_prompt: 'Cinematic 3D animated film still. No text.' } });
      }
      if (/strategist/.test(sys)) {
        return sse(res, { summary: 'Залітають короткі драматичні історії.', patterns: [{ pattern: 'Питання в назві', evidence: '№1 x40' }], title_formulas: ['Чому …?'], thumbnail_style: 'Обличчя крупно', ideal_length: '45 с', animation_style: { recommendation: '3D', preset: 'cinematic3d', custom_prompt: '' },
          video_ideas: [{ title: 'Давид проти велетня', bible_reference: '1 Самуїла 17:1-50', format: 'short', hook: 'Хлопчик з пращею', why: 'Тема №1' }], for_my_channel: 'Більше Shorts.' });
      }
      res.statusCode = 400; res.end('{}');
    });
  });
  process.env.ANTHROPIC_BASE_URL = claude.base;

  const ytReqs = [];
  const now = Date.now();
  const iso = (daysAgo) => new Date(now - daysAgo * 86400000).toISOString();
  const VIDEOS = {
    a: { views: 400000, ch: 'c1', d: 'PT45S', age: 10, title: 'Давид і Голіаф за 45 секунд' },
    b: { views: 90000, ch: 'c2', d: 'PT12M3S', age: 40, title: 'Ноїв ковчег' },
    c: { views: 5000, ch: 'c2', d: 'PT1H2M', age: 80, title: 'Книга Буття повністю' },
    m1: { views: 300, ch: 'me', d: 'PT58S', age: 5, title: 'Створення світу' },
    m2: { views: 100, ch: 'me', d: 'PT8M', age: 20, title: 'Йона' },
    m3: { views: 50, ch: 'me', d: 'PT7M', age: 30, title: 'Рут' },
  };
  const yt = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    ytReqs.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), auth: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    const ids = (u.searchParams.get('id') || '').split(',');
    if (u.pathname === '/search') return res.end(JSON.stringify({ items: ['b', 'a', 'c'].map((id) => ({ id: { videoId: id } })) }));
    if (u.pathname === '/videos') {
      return res.end(JSON.stringify({ items: ids.map((id) => ({ id, snippet: { title: VIDEOS[id].title, channelId: VIDEOS[id].ch, channelTitle: 'Канал ' + VIDEOS[id].ch, publishedAt: iso(VIDEOS[id].age), thumbnails: { medium: { url: '' } }, tags: ['біблія'] },
        statistics: { viewCount: String(VIDEOS[id].views), likeCount: '10', commentCount: '2' }, contentDetails: { duration: VIDEOS[id].d } })) }));
    }
    if (u.pathname === '/channels') {
      if (u.searchParams.get('mine')) return res.end(JSON.stringify({ items: [{ id: 'me', snippet: { title: 'Мій канал' }, contentDetails: { relatedPlaylists: { uploads: 'UUme' } }, statistics: { subscriberCount: '120', videoCount: '3' } }] }));
      const subs = { c1: 2000, c2: 500000, me: 120 };
      return res.end(JSON.stringify({ items: ids.map((id) => ({ id, snippet: { title: id }, statistics: { subscriberCount: String(subs[id]) } })) }));
    }
    if (u.pathname === '/playlistItems') return res.end(JSON.stringify({ items: ['m1', 'm2', 'm3'].map((v) => ({ contentDetails: { videoId: v } })) }));
    res.statusCode = 404; res.end('{}');
  });

  const agents = require('../lib/agents');
  const { YouTubeData, isoDuration, median } = require('../lib/analytics');
  let n = 0;
  const ok = (m) => { n++; console.log('✓', m); };
  try {
    assert.strictEqual(isoDuration('PT1H2M3S'), 3723);
    assert.strictEqual(isoDuration('PT45S'), 45);
    assert.strictEqual(median([5, 1, 3, 100]), 4);
    ok('тривалість ISO і медіана');

    const data = new YouTubeData({ apiKey: 'AIzaTEST', base: yt.base });
    const found = await data.searchNiche({ query: 'біблійні історії', days: 90, language: 'uk', duration: 'any', max: 10 });
    assert.deepStrictEqual(found.map((v) => v.id), ['a', 'b', 'c']);
    assert.strictEqual(found[0].outlier, 200); // 400 000 переглядів / 2 000 підписників
    assert.ok(found[0].short && !found[1].short);
    const s = ytReqs.find((r) => r.path === '/search');
    assert.strictEqual(s.q.order, 'viewCount');
    assert.strictEqual(s.q.relevanceLanguage, 'uk');
    assert.strictEqual(s.q.key, 'AIzaTEST');
    ok('ніша: сортування за «залітанням» (перегляди / підписники), Shorts розпізнано');

    const mine = await new YouTubeData({ token: 'tok', base: yt.base }).myChannel();
    assert.strictEqual(mine.channel.medianViews, 100);
    assert.deepStrictEqual(mine.videos.map((v) => [v.id, v.vsMedian]), [['m1', 3], ['m2', 1], ['m3', 0.5]]);
    assert.ok(ytReqs.filter((r) => r.auth === 'Bearer tok').length >= 3);
    ok('мій канал: відео порівняно з медіаною каналу, запити з токеном');
    assert.rejects(() => new YouTubeData({ apiKey: 'k', base: yt.base }).myChannel(), /підключіть YouTube/);
    assert.throws(() => new YouTubeData({}), /підключіть канал YouTube або додайте API-ключ/);

    const project = {
      title: 'Створення світу', format: 'short', audience: 'family', reference: 'Буття 1:1-5', bibleText: 'На початку Бог створив небо і землю.',
      youtube: { title: 'Створення світу', description: '' }, thumbnailText: 'НА ПОЧАТКУ',
      scenes: [{ frame: 'Темрява', narration: 'Ведучий: Уяви темряву.', caption: '' }, { frame: 'Світло', narration: 'Бог: Нехай буде світло.', caption: 'День' }],
    };
    const rs = await agents.reviewScript({ apiKey: 'sk-test', project, host: { name: 'Писар', traits: 'young scribe' } });
    assert.strictEqual(rs.overall, 7);
    assert.strictEqual(rs.scene_fixes[0].new_narration, 'Ведучий: А ти знаєш, що було до світла?');
    const r1 = claudeReqs[0].body;
    assert.strictEqual(r1.model, 'claude-opus-5-5');
    assert.strictEqual(r1.output_config.format.type, 'json_schema');
    assert.match(r1.messages[0].content, /Сцена 2[\s\S]*Бог: Нехай буде світло/);
    assert.match(r1.messages[0].content, /God the Father is never shown in human form/);
    assert.strictEqual(claudeReqs[0].headers.authorization, 'Bearer sk-test');
    ok('критик сценарію: запит зі сценарієм, текстом Біблії й правилами каналу; правки з новим текстом');

    const vid = path.join(tmp, 'v.mp4');
    await ff.run(['-f', 'lavfi', '-i', 'testsrc=size=540x960:rate=30:duration=8', '-pix_fmt', 'yuv420p', vid]);
    const thumb = path.join(tmp, 't.jpg');
    await ff.run(['-f', 'lavfi', '-i', 'testsrc=size=1280x720', '-frames:v', '1', thumb]);
    const rv = await agents.reviewVideo({ apiKey: 'sk-test', project, videoFile: vid, thumbnail: thumb, duration: 8, stylePrompt: 'Painted 2D', tmpDir: path.join(tmp, 'fr') });
    assert.ok(rv.style.change_recommended);
    const r2 = claudeReqs[1].body.messages[0].content;
    const imgs = r2.filter((b) => b.type === 'image');
    assert.strictEqual(imgs.length, 1 + agents.frameTimes(project, 8).length);
    assert.ok(imgs.every((b) => b.source.type === 'base64' && b.source.media_type === 'image/jpeg' && b.source.data.length > 1000));
    assert.ok(r2.some((b) => b.type === 'text' && /Кадр 0 — обкладинка/.test(b.text)));
    ok(`оцінювач відео: обкладинка + ${imgs.length - 1} кадрів з відео надіслано як зображення`);

    const tr = await agents.analyzeTrends({ apiKey: 'sk-test', query: 'біблійні історії', videos: found, mine, stylePrompt: 'Painted 2D', presets: { painted2d: '2D', cinematic3d: '3D' } });
    assert.strictEqual(tr.animation_style.preset, 'cinematic3d');
    const r3 = claudeReqs[2].body.messages[0].content[0].text;
    assert.match(r3, /1\. «Давид і Голіаф за 45 секунд».*x200 до підписників/);
    assert.match(r3, /Мій канал.*120 subscribers/);
    ok('аналітик трендів: дані ніші й вашого каналу передано з цифрами; рекомендація стилю');
  } finally {
    claude.server.close();
    yt.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${n} перевірок агентів і аналітики пройдено`);
})().catch((e) => { console.error(e); process.exit(1); });
