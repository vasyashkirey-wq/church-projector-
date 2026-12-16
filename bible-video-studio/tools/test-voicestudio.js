// Перевірка озвучки через VoiceStudio на імітованому сервері (API, сумісний з ElevenLabs).
// node tools/test-voicestudio.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ff = require('../lib/ffmpeg');
const tts = require('../lib/tts');
const { voiceSegments } = require('../lib/voice');
const { parseLines } = require('../lib/speech');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bvs-vs-'));
  const beep = path.join(tmp, 'beep.wav');
  await ff.run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '44100', beep]);
  const wav = fs.readFileSync(beep);
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, key: req.headers['xi-api-key'], body: body ? JSON.parse(body) : null });
      if (req.url === '/elevenlabs/v1/voices') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ voices: [{ voice_id: 'default', name: 'Default', category: 'premade' }, { voice_id: 'v_narr', name: 'Оповідач', category: 'cloned' }] }));
      }
      const m = /^\/elevenlabs\/v1\/text-to-speech\/([^?]+)\?output_format=wav_44100$/.exec(req.url);
      if (m && req.method === 'POST') {
        if (m[1] === 'missing') { res.statusCode = 404; return res.end(JSON.stringify({ detail: { status: 'voice_not_found', message: 'Voice not found' } })); }
        res.setHeader('Content-Type', 'audio/wav');
        return res.end(wav);
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `127.0.0.1:${server.address().port}`;
  let n = 0;
  const ok = (name) => { n++; console.log('✓', name); };
  try {
    const voices = await tts.listVoiceStudioVoices({ url });
    assert.deepStrictEqual(voices.map((v) => v.id), ['default', 'v_narr']);
    ok('список голосів VoiceStudio');

    const segs = parseLines('Оповідач: І сказав Бог: «Нехай буде світло». І сталося світло.\nВедучий: Уяви собі!', { splitGod: true });
    const ids = { narrator: 'v_narr', host: 'v_host', god: 'v_god' };
    const res = await voiceSegments({
      segments: segs, provider: 'voicestudio', cacheDir: path.join(tmp, 'cache'), outFile: path.join(tmp, 'scene.wav'),
      optsFor: (sp) => ({ url, voiceId: ids[sp], language: 'uk', rate: 1 }),
    });
    const tsReq = seen.filter((s) => s.method === 'POST');
    assert.deepStrictEqual(tsReq.map((s) => s.url.split('/')[4].split('?')[0]), segs.map((s) => ids[s.speaker]));
    assert.ok(tsReq.every((s) => s.body.language_code === 'uk' && s.body.text));
    assert.ok(!tsReq[0].key, 'локально ключ не надсилається');
    assert.strictEqual(res.segments.length, segs.length);
    assert.ok(res.duration > segs.length - 0.2);
    ok(`озвучка ${segs.length} реплік трьома голосами (${res.duration.toFixed(2)} с)`);

    seen.length = 0;
    const long = 'Довге речення для перевірки поділу тексту. '.repeat(120);
    const out = await tts.synthesize('voicestudio', long, path.join(tmp, 'long'), { url, apiKey: 'k1', voiceId: 'v_narr', rate: 1.1 });
    assert.ok(seen.length >= 2 && seen.every((s) => s.body.text.length <= 4096 && s.key === 'k1' && s.body.voice_settings.speed === 1.1));
    assert.ok(Math.abs((await ff.duration(out)) - seen.length) < 0.2);
    ok(`довгий текст поділено на ${seen.length} запити й склеєно`);

    await assert.rejects(tts.synthesize('voicestudio', 'Привіт.', path.join(tmp, 'x'), { url, voiceId: 'missing' }), /оберіть голос/);
    await assert.rejects(tts.listVoiceStudioVoices({ url: '127.0.0.1:9' }), /Запустіть застосунок VoiceStudio/);
    ok('зрозумілі помилки (немає голосу / VoiceStudio не запущено)');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${n} перевірок VoiceStudio пройдено`);
})().catch((e) => { console.error(e); process.exit(1); });
