// Озвучка: OpenAI, ElevenLabs, VoiceStudio (локально), системний голос (macOS/Windows/Linux), Piper, або без голосу.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ff = require('./ffmpeg');

function spawnP(cmd, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(cmd + ': ' + (err || 'код ' + code).slice(-500)))));
    if (input != null) { p.stdin.write(input); p.stdin.end(); }
  });
}

async function httpError(res, who) {
  let msg = '';
  try { const j = await res.json(); msg = (j.error && (j.error.message || j.error)) || (j.detail && (j.detail.message || j.detail)) || JSON.stringify(j); } catch (e) { msg = res.statusText; }
  if (res.status === 401) msg = 'невірний API-ключ';
  return new Error(`${who}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)} (HTTP ${res.status})`);
}

async function openaiTTS(text, outFile, { apiKey, voice, instructions }) {
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts',
      voice: voice || 'onyx',
      input: text,
      response_format: 'mp3',
      instructions: instructions || 'Спокійний, теплий голос оповідача біблійних історій. Чітка українська вимова, без поспіху, природні паузи.',
    }),
  });
  if (!res.ok) throw await httpError(res, 'OpenAI TTS');
  fs.writeFileSync(outFile, Buffer.from(await res.arrayBuffer()));
}

async function elevenTTS(text, outFile, { apiKey, voiceId }) {
  if (!voiceId) throw new Error('ElevenLabs: вкажіть Voice ID у налаштуваннях.');
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.55, similarity_boost: 0.75 } }),
  });
  if (!res.ok) throw await httpError(res, 'ElevenLabs');
  fs.writeFileSync(outFile, Buffer.from(await res.arrayBuffer()));
}

// ---------- VoiceStudio (github.com/debpalash/VoiceStudio) ----------
// Локальний застосунок на комп’ютері користувача; має API, сумісний з ElevenLabs,
// за адресою http://127.0.0.1:3900/elevenlabs. Ключ потрібен лише для віддаленого сервера.

function vsBase(url) {
  let u = String(url || 'http://127.0.0.1:3900').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  if (!/\/elevenlabs$/i.test(u)) u += '/elevenlabs';
  return u;
}

function vsHeaders(apiKey, json) {
  const h = {};
  if (json) h['Content-Type'] = 'application/json';
  if (apiKey) h['xi-api-key'] = apiKey;
  return h;
}

async function vsFetch(url, init) {
  try {
    return await fetch(url, init);
  } catch (e) {
    throw new Error('VoiceStudio не відповідає за адресою ' + url.replace(/\/elevenlabs.*$/, '') + '. Запустіть застосунок VoiceStudio на цьому комп’ютері (або перевірте адресу в налаштуваннях).');
  }
}

/** VoiceStudio приймає до 4096 символів за запит — довший текст ділимо за реченнями. */
function vsChunks(text, max = 3500) {
  if (text.length <= max) return [text];
  const parts = text.match(/[^.!?…]+[.!?…]+[»"”)]*\s*|[^.!?…]+$/g) || [text];
  const out = [];
  let cur = '';
  for (const p of parts) {
    if (cur && (cur + p).length > max) { out.push(cur.trim()); cur = ''; }
    if (p.length > max) { for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max)); } else cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function voicestudioTTS(text, outFile, { url, apiKey, voiceId, language, rate }) {
  const base = vsBase(url);
  const chunks = vsChunks(text);
  const files = [];
  try {
    for (let i = 0; i < chunks.length; i++) {
      const body = { text: chunks[i], model_id: 'eleven_multilingual_v2' };
      if (language) body.language_code = language;
      if (rate && Number(rate) !== 1) body.voice_settings = { speed: Number(rate) };
      const res = await vsFetch(`${base}/v1/text-to-speech/${encodeURIComponent(voiceId || 'default')}?output_format=wav_44100`, {
        method: 'POST', headers: vsHeaders(apiKey, true), body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await httpError(res, 'VoiceStudio');
        if (res.status === 404) err.message += ' — такого голосу немає у VoiceStudio; оберіть голос у налаштуваннях заново.';
        throw err;
      }
      const f = chunks.length === 1 ? outFile : `${outFile}.${i}.wav`;
      fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
      files.push(f);
    }
    if (chunks.length > 1) {
      const list = outFile + '.txt';
      fs.writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
      try { await ff.run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', outFile]); } finally { fs.rmSync(list, { force: true }); }
    }
  } finally {
    if (chunks.length > 1) files.forEach((f) => fs.rmSync(f, { force: true }));
  }
}

/** Голоси з VoiceStudio: «default» (голос активного рушія) і ваші клоновані голоси. */
async function listVoiceStudioVoices({ url, apiKey }) {
  const base = vsBase(url);
  const res = await vsFetch(`${base}/v1/voices`, { headers: vsHeaders(apiKey) });
  if (!res.ok) throw await httpError(res, 'VoiceStudio');
  const j = await res.json();
  const list = (j.voices || []).map((v) => ({ id: v.voice_id, name: v.name || v.voice_id, category: v.category || '' }));
  if (!list.some((v) => v.id === 'default')) list.unshift({ id: 'default', name: 'Голос рушія за замовчуванням', category: 'default' });
  return list;
}

async function systemTTS(text, outFile, { voice, rate }) {
  const txt = outFile + '.txt';
  fs.writeFileSync(txt, text, 'utf8');
  try {
    if (process.platform === 'darwin') {
      const aiff = outFile + '.aiff';
      const args = ['-f', txt, '-o', aiff];
      if (voice) args.unshift('-v', voice);
      if (rate) args.unshift('-r', String(Math.round(175 * rate)));
      await spawnP('say', args);
      await ff.run(['-i', aiff, outFile]);
      fs.unlinkSync(aiff);
    } else if (process.platform === 'win32') {
      const ps = [
        'Add-Type -AssemblyName System.Speech;',
        '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
        voice ? `$s.SelectVoice('${voice.replace(/'/g, "''")}');` : '',
        rate ? `$s.Rate = ${Math.max(-10, Math.min(10, Math.round((rate - 1) * 10)))};` : '',
        `$s.SetOutputToWaveFile('${outFile.replace(/'/g, "''")}');`,
        `$s.Speak([IO.File]::ReadAllText('${txt.replace(/'/g, "''")}', [Text.Encoding]::UTF8));`,
        '$s.Dispose();',
      ].join(' ');
      await spawnP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    } else {
      const args = ['-f', txt, '-w', outFile, '-v', voice || 'uk'];
      if (rate) args.push('-s', String(Math.round(160 * rate)));
      await spawnP('espeak-ng', args);
    }
  } finally {
    try { fs.unlinkSync(txt); } catch (e) { /* ignore */ }
  }
}

async function piperTTS(text, outFile, { piperPath, piperModel }) {
  if (!piperPath || !piperModel) throw new Error('Piper: вкажіть шлях до програми piper і до голосової моделі (.onnx) у налаштуваннях.');
  await spawnP(piperPath, ['--model', piperModel, '--output_file', outFile], { input: text });
}

/** Без голосу: тиша тривалістю, за яку глядач встигне прочитати субтитри. */
async function silence(text, outFile) {
  const secs = Math.max(3, text.length / 14);
  await ff.run(['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', secs.toFixed(2), outFile]);
}

/**
 * Озвучити текст. provider: openai | elevenlabs | voicestudio | system | piper | none.
 * Повертає шлях до створеного файлу.
 */
async function synthesize(provider, text, outBase, opts) {
  const ext = provider === 'openai' || provider === 'elevenlabs' ? '.mp3' : '.wav';
  const out = outBase + ext;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (provider === 'openai') await openaiTTS(text, out, opts);
  else if (provider === 'elevenlabs') await elevenTTS(text, out, opts);
  else if (provider === 'voicestudio') await voicestudioTTS(text, out, opts);
  else if (provider === 'system') await systemTTS(text, out, opts);
  else if (provider === 'piper') await piperTTS(text, out, opts);
  else await silence(text, out);
  if (!fs.existsSync(out) || fs.statSync(out).size < 100) throw new Error('Озвучка не створила файл.');
  return out;
}

/** Список системних голосів (для налаштувань). Українські — першими. */
async function listSystemVoices() {
  try {
    let voices = [];
    if (process.platform === 'darwin') {
      const out = await spawnP('say', ['-v', '?']);
      voices = out.split('\n').map((l) => {
        const m = /^(.+?)\s{2,}([a-z]{2}[_-][A-Z]{2})/.exec(l);
        return m ? { id: m[1].trim(), name: m[1].trim(), lang: m[2] } : null;
      }).filter(Boolean);
    } else if (process.platform === 'win32') {
      const out = await spawnP('powershell.exe', ['-NoProfile', '-Command',
        'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | % { $_.VoiceInfo.Name + "|" + $_.VoiceInfo.Culture.Name }']);
      voices = out.split(/\r?\n/).filter(Boolean).map((l) => { const [n, c] = l.split('|'); return { id: n, name: n, lang: c || '' }; });
    } else {
      voices = [{ id: 'uk', name: 'espeak-ng українська', lang: 'uk' }];
    }
    const rank = (v) => (/^uk/i.test(v.lang) ? 0 : /^(cs|ru|pl)/i.test(v.lang) ? 1 : 2);
    return voices.sort((a, b) => rank(a) - rank(b));
  } catch (e) {
    return [];
  }
}

module.exports = { synthesize, listSystemVoices, listVoiceStudioVoices, vsBase, vsChunks };
