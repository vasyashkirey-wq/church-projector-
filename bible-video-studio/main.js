// Біблійна Відеостудія — головний процес Electron.
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const { Settings, Projects, newSceneId } = require('./lib/store');
const { BibleStore } = require('./lib/bible');
const script = require('./lib/script');
const tts = require('./lib/tts');
const images = require('./lib/images');
const render = require('./lib/render');
const ff = require('./lib/ffmpeg');
const youtube = require('./lib/youtube');
const { imageDataUrl } = require('./lib/dataurl');
const speech = require('./lib/speech');
const voice = require('./lib/voice');
const { IMAGE_STYLES, TONES } = require('./lib/styles');
const agents = require('./lib/agents');
const analytics = require('./lib/analytics');

let win;
let gfxWin;
let settings;
let projects;
let bibles;
const jobs = new Map(); // projectId → AbortController

// ---------- Вікна ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1000,
    minHeight: 680,
    backgroundColor: '#15110d',
    title: 'Біблійна Відеостудія',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  // Зовнішні посилання — у браузер, не в програму
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

async function graphicsWindow() {
  if (gfxWin && !gfxWin.isDestroyed()) return gfxWin;
  gfxWin = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { contextIsolation: true, sandbox: true, offscreen: false, backgroundThrottling: false } });
  await gfxWin.loadFile(path.join(__dirname, 'src', 'graphics.html'));
  return gfxWin;
}

async function graphics(fn, opts) {
  const w = await graphicsWindow();
  return w.webContents.executeJavaScript(`window.G[${JSON.stringify(fn)}](${JSON.stringify(opts)})`);
}

// ---------- Допоміжне ----------

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function progress(projectId, kind, pct, msg) {
  send('job:progress', { projectId, kind, pct, msg });
}

function keys() {
  return {
    anthropic: settings.secret('anthropicKey'),
    openai: settings.secret('openaiKey'),
    eleven: settings.secret('elevenlabsKey'),
    pexels: settings.secret('pexelsKey'),
  };
}

/** Яким сервісом реально користуватися (режим «Авто» = AI, якщо є ключ, інакше безкоштовний). */
function providers() {
  const k = keys();
  const s = settings.data;
  let scriptP = s.scriptProvider;
  if (scriptP === 'auto') scriptP = k.anthropic ? 'claude' : 'bible';
  let ttsP = s.ttsProvider;
  // Обраний голос VoiceStudio — явний вибір користувача, тому він має перевагу в «Авто».
  if (ttsP === 'auto') ttsP = s.vsVoice ? 'voicestudio' : k.openai ? 'openai' : k.eleven ? 'elevenlabs' : (s.piperPath && s.piperModel) ? 'piper' : 'system';
  let imgP = s.imageProvider;
  if (imgP === 'auto') imgP = k.openai ? 'openai' : k.pexels ? 'pexels' : 'none';
  return { script: scriptP, tts: ttsP, images: imgP };
}

function projectDir(id) { return projects.pathOf(id); }

function hostOf(p) {
  return (settings.get('hosts') || []).find((x) => x.id === p.hostId) || null;
}

function insideProject(id, file) {
  return file && path.resolve(file).startsWith(path.resolve(projectDir(id)) + path.sep);
}

function removeAsset(id, file) {
  if (insideProject(id, file)) fs.rmSync(file, { force: true });
}

async function pool(items, limit, fn) {
  const results = [];
  let i = 0;
  const errors = [];
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { results[idx] = await fn(items[idx], idx); } catch (e) { errors.push(e); }
    }
  });
  await Promise.all(workers);
  if (errors.length) throw errors[0];
  return results;
}

function startJob(id) {
  if (jobs.has(id)) throw new Error('Для цього проєкту вже щось виконується. Дочекайтеся або скасуйте.');
  const ac = new AbortController();
  jobs.set(id, ac);
  return ac;
}

async function withJob(id, fn) {
  const ac = startJob(id);
  try { return await fn(ac.signal); } finally { jobs.delete(id); }
}

// ---------- Кроки генерації ----------

async function stepScript(id, signal) {
  const p = projects.get(id);
  const prov = providers().script;
  progress(id, 'script', 5, prov === 'claude' ? 'Claude пише сценарій…' : 'Складаю сцени з тексту Біблії…');

  let bibleText = p.bibleText;
  let verses = null;
  if (p.bibleId && p.reference) {
    try {
      const pass = bibles.passage(p.bibleId, p.reference);
      verses = pass.verses;
      if (!bibleText) bibleText = pass.text;
    } catch (e) {
      if (prov === 'bible' && !bibleText) throw e;
    }
  }
  let res;
  if (prov === 'claude') {
    res = await script.generateWithClaude({
      apiKey: keys().anthropic, topic: p.topic || p.title, reference: p.reference, bibleText,
      audience: p.audience, format: p.format, length: p.length, language: settings.get('language'), extra: p.extra,
      host: hostOf(p), commentary: p.commentary, commentaryName: p.commentaryName, tone: (TONES[p.tone] || TONES.classic).prompt,
    });
  } else {
    res = script.generateFromBible({ topic: p.topic || p.title, reference: p.reference, verses: p.bibleText ? null : verses, bibleText, format: p.format });
  }
  if (signal.aborted) throw new Error('Скасовано');
  // Старі файли сцен прибираємо
  for (const s of p.scenes) { removeAsset(id, s.audio); removeAsset(id, s.image); }
  const q = projects.get(id);
  q.title = q.title || res.title;
  q.scenes = res.scenes.map((s) => ({ ...s, id: newSceneId(), image: null, video: null, audio: null, audioText: null, segments: null }));
  q.youtube = { ...q.youtube, title: res.youtube.title, description: res.youtube.description, tags: res.youtube.tags };
  q.thumbnailText = res.thumbnailText;
  q.scriptBy = prov;
  q.render = null;
  projects.save(q);
  progress(id, 'script', 100, 'Сценарій готовий');
  return q;
}

/** Параметри синтезу для ролі: голос ведучого/Бога, якщо не задано, — як в оповідача. */
function voiceOpts(prov, speaker) {
  const k = keys();
  const g = (base) => {
    const suffix = speaker === 'host' ? 'Host' : speaker === 'god' ? 'God' : '';
    return (suffix && settings.get(base + suffix)) || settings.get(base);
  };
  const o = { rate: settings.get('speechRate') };
  if (prov === 'openai') Object.assign(o, { apiKey: k.openai, voice: g('openaiVoice'), instructions: g('ttsInstructions') });
  else if (prov === 'elevenlabs') Object.assign(o, { apiKey: k.eleven, voiceId: g('elevenVoiceId') });
  else if (prov === 'voicestudio') Object.assign(o, { url: settings.get('voicestudioUrl'), apiKey: settings.secret('voicestudioKey'), voiceId: g('vsVoice') || 'default', language: settings.get('language') || 'uk' });
  else if (prov === 'system') Object.assign(o, { voice: g('systemVoice') });
  else if (prov === 'piper') Object.assign(o, { piperPath: settings.get('piperPath'), piperModel: g('piperModel') });
  return o;
}

async function voiceScene(id, sceneId, signal) {
  const prov = providers().tts;
  const p0 = projects.get(id);
  const s0 = p0.scenes.find((s) => s.id === sceneId);
  if (!s0) throw new Error('Сцену не знайдено.');
  const text = s0.narration.trim();
  const host = hostOf(p0);
  const segments = speech.parseLines(text, { hostName: host && host.name });
  if (!segments.length) throw new Error('Порожній текст сцени.');
  const dir = path.join(projectDir(id), 'audio');
  const out = path.join(dir, `${sceneId}-${Date.now().toString(36)}.wav`);
  const res = await voice.voiceSegments({
    segments, provider: prov, optsFor: (sp) => voiceOpts(prov, sp), cacheDir: path.join(dir, 'cache'), outFile: out,
    godEcho: settings.get('godEcho') !== false, signal,
  });
  if (signal && signal.aborted) { fs.rmSync(out, { force: true }); throw new Error('Скасовано'); }
  const p = projects.get(id);
  const s = p.scenes.find((x) => x.id === sceneId);
  if (!s) { fs.rmSync(out, { force: true }); return p; }
  removeAsset(id, s.audio);
  s.audio = out;
  s.audioText = text;
  s.segments = res.segments;
  s.voice = prov;
  projects.save(p);
  return p;
}

async function stepVoice(id, signal, onlyMissing = true) {
  const p = projects.get(id);
  const todo = p.scenes.filter((s) => !onlyMissing || !s.audio || !fs.existsSync(s.audio) || s.audioText !== s.narration.trim());
  if (!todo.length) return p;
  const prov = providers().tts;
  let done = 0;
  progress(id, 'voice', 1, `Озвучка 0 з ${todo.length}…`);
  await pool(todo, prov === 'openai' || prov === 'elevenlabs' ? 3 : 1, async (s) => {
    if (signal.aborted) throw new Error('Скасовано');
    await voiceScene(id, s.id, signal);
    done++;
    progress(id, 'voice', (100 * done) / todo.length, `Озвучка ${done} з ${todo.length}…`);
  });
  return projects.get(id);
}

async function imageScene(id, sceneId, signal) {
  const prov = providers().images;
  if (prov === 'none') throw new Error('Не налаштовано джерело картинок. Додайте ключ OpenAI або Pexels у налаштуваннях, або оберіть власну картинку.');
  const p0 = projects.get(id);
  const s0 = p0.scenes.find((s) => s.id === sceneId);
  if (!s0) throw new Error('Сцену не знайдено.');
  const k = keys();
  const pick = (s0.imagePick || 0) + (s0.image ? 1 : 0);
  const host = hostOf(p0);
  let prompt = (s0.imagePrompt || s0.frame || p0.title || '').trim();
  let refs = [];
  if (host && s0.hostInFrame) {
    prompt += `\nThe guide character in this scene: ${host.traits}.`;
    refs = (host.refs || []).filter((f) => fs.existsSync(f));
  }
  if (!prompt) throw new Error('Опишіть, що має бути на картинці (поле «Кадр» або «Опис картинки»).');
  const r = await images.generate(prov, { ...s0, imagePrompt: prompt }, path.join(projectDir(id), 'images', `${sceneId}-${Date.now().toString(36)}`), {
    apiKey: prov === 'openai' ? k.openai : k.pexels, portrait: p0.format === 'short', style: (IMAGE_STYLES[p0.imageStyle] || {}).prompt || settings.get('imageStyle'), pick, refs,
  });
  if (signal && signal.aborted) { fs.rmSync(r.file, { force: true }); throw new Error('Скасовано'); }
  const p = projects.get(id);
  const s = p.scenes.find((x) => x.id === sceneId);
  if (!s) { fs.rmSync(r.file, { force: true }); return p; }
  removeAsset(id, s.image);
  s.image = r.file;
  s.imageSource = prov;
  s.imageCredit = r.credit || '';
  s.imagePick = pick;
  projects.save(p);
  return p;
}

/** Тривалість озвученої сцени (для вибору достатньо довгого кліпу). */
function sceneSeconds(s) {
  const segs = s.segments || [];
  return segs.length ? segs[segs.length - 1].end : Math.max(4, (s.narration || '').length / 14);
}

async function pexelsVideoScene(id, sceneId, signal) {
  const k = keys();
  if (!k.pexels) throw new Error('Для кліпів з Pexels додайте безкоштовний ключ Pexels у налаштуваннях.');
  const p0 = projects.get(id);
  const s0 = p0.scenes.find((s) => s.id === sceneId);
  if (!s0) throw new Error('Сцену не знайдено.');
  const query = (s0.imageQuery || '').trim() || (s0.imagePrompt || '').split(/[.,\n]/)[0].slice(0, 80);
  if (!query) throw new Error('Вкажіть ключові слова для пошуку (поле під описом картинки), англійською найкраще.');
  const pick = (s0.videoPick || 0) + (s0.video && s0.videoSource === 'pexels' ? 1 : 0);
  const dir = path.join(projectDir(id), 'video');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${sceneId}-${Date.now().toString(36)}.mp4`);
  const r = await images.pexelsVideo(query, out, { apiKey: k.pexels, portrait: p0.format === 'short', pick, minDuration: sceneSeconds(s0), apiBase: process.env.BVS_PEXELS_API || undefined });
  if (signal && signal.aborted) { fs.rmSync(out, { force: true }); throw new Error('Скасовано'); }
  const p = projects.get(id);
  const s = p.scenes.find((x) => x.id === sceneId);
  if (!s) { fs.rmSync(out, { force: true }); return p; }
  removeAsset(id, s.video);
  Object.assign(s, { video: out, videoSource: 'pexels', videoCredit: r.credit, videoPick: pick });
  projects.save(p);
  return p;
}

async function stepImages(id, signal, onlyMissing = true) {
  const pr = providers().images;
  if (pr === 'pexels' && settings.get('pexelsVideos')) {
    const p = projects.get(id);
    const todo = p.scenes.filter((s) => !onlyMissing || ((!s.video || !fs.existsSync(s.video)) && !(s.image && s.imageSource === 'own' && fs.existsSync(s.image))));
    if (!todo.length) return p;
    let done = 0;
    progress(id, 'images', 1, `Кліпи Pexels 0 з ${todo.length}…`);
    await pool(todo, 2, async (s) => {
      if (signal.aborted) throw new Error('Скасовано');
      try {
        await pexelsVideoScene(id, s.id, signal);
      } catch (e) {
        if (/Скасовано/.test(e.message)) throw e;
        await imageScene(id, s.id, signal); // немає відео — беремо фото
      }
      done++;
      progress(id, 'images', (100 * done) / todo.length, `Кліпи Pexels ${done} з ${todo.length}…`);
    });
    return projects.get(id);
  }
  if (providers().images === 'none') return projects.get(id);
  const p = projects.get(id);
  const todo = p.scenes.filter((s) => !onlyMissing || ((!s.image || !fs.existsSync(s.image)) && !(s.video && fs.existsSync(s.video))));
  if (!todo.length) return p;
  let done = 0;
  progress(id, 'images', 1, `Картинки 0 з ${todo.length}…`);
  await pool(todo, 3, async (s) => {
    if (signal.aborted) throw new Error('Скасовано');
    await imageScene(id, s.id, signal);
    done++;
    progress(id, 'images', (100 * done) / todo.length, `Картинки ${done} з ${todo.length}…`);
  });
  return projects.get(id);
}

async function stepRender(id, signal) {
  await stepVoice(id, signal, true);
  const p = projects.get(id);
  const res = await render.renderProject({
    project: p, dir: projectDir(id), settings: settings.data, graphics, toImageUrl: imageDataUrl, signal,
    onProgress: (pct, msg) => progress(id, 'render', pct, msg),
  });
  const q = projects.get(id);
  q.render = { ...res, at: Date.now() };
  projects.save(q);
  return q;
}

function youtubeClient() {
  const tokens = settings.secret('youtubeTokens');
  return new youtube.YouTubeClient({
    clientId: settings.get('youtubeClientId'),
    clientSecret: settings.secret('youtubeClientSecret'),
    tokens: tokens ? JSON.parse(tokens) : null,
    saveTokens: (t) => settings.update({ youtubeTokens: JSON.stringify(t) }),
  });
}

// ---------- Агенти-оцінювачі й аналітика ----------

function channelStyle(p) {
  return (p && (IMAGE_STYLES[p.imageStyle] || {}).prompt) || settings.get('imageStyle') || '';
}

function saveReview(id, kind, res) {
  const p = projects.get(id);
  p.reviews = { ...(p.reviews || {}), [kind]: { ...res, at: Date.now(), applied: [] } };
  return projects.save(p);
}

async function agentScript(id, signal) {
  progress(id, 'review', 10, 'Агент читає сценарій…');
  const p = projects.get(id);
  const res = await agents.reviewScript({ apiKey: keys().anthropic, project: p, host: hostOf(p), signal });
  progress(id, 'review', 100, 'Оцінку готово');
  return saveReview(id, 'script', res);
}

async function agentVideo(id, signal) {
  const p = projects.get(id);
  if (!(p.render && p.render.video && fs.existsSync(p.render.video))) throw new Error('Спершу змонтуйте відео.');
  progress(id, 'review', 10, 'Беру кадри з відео…');
  const duration = p.render.duration || await ff.duration(p.render.video);
  const tmpDir = path.join(projectDir(id), 'cache', 'review');
  progress(id, 'review', 30, 'Агент дивиться кадри…');
  const res = await agents.reviewVideo({ apiKey: keys().anthropic, project: p, videoFile: p.render.video, thumbnail: p.render.thumbnail, duration, stylePrompt: channelStyle(p), tmpDir, signal });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  progress(id, 'review', 100, 'Оцінку готово');
  return saveReview(id, 'video', res);
}

/** Застосувати правку агента до сцени (новий текст і/або кадр). */
function applyFix(id, i) {
  const p = projects.get(id);
  const r = p.reviews && p.reviews.script;
  const fix = r && r.scene_fixes[i];
  if (!fix) throw new Error('Правку не знайдено.');
  const s = p.scenes[fix.scene - 1];
  if (!s) throw new Error(`Сцени ${fix.scene} вже немає.`);
  if (fix.new_narration && fix.new_narration.trim()) s.narration = fix.new_narration.trim();
  if (fix.new_frame && fix.new_frame.trim()) s.frame = fix.new_frame.trim();
  r.applied = [...new Set([...(r.applied || []), i])];
  return projects.save(p);
}

const analyticsDir = () => path.join(app.getPath('userData'), 'analytics');
function analyticsState() {
  try { return JSON.parse(fs.readFileSync(path.join(analyticsDir(), 'last.json'), 'utf8')); } catch (e) { return {}; }
}
function saveAnalytics(patch) {
  fs.mkdirSync(analyticsDir(), { recursive: true });
  const st = { ...analyticsState(), ...patch };
  fs.writeFileSync(path.join(analyticsDir(), 'last.json'), JSON.stringify(st, null, 1));
  return st;
}

async function ytData() {
  const base = process.env.BVS_YT_API || undefined;
  if (settings.secret('youtubeTokens')) {
    try { return new analytics.YouTubeData({ token: await youtubeClient().accessToken(), base }); } catch (e) {
      if (!settings.secret('youtubeApiKey')) throw e;
    }
  }
  return new analytics.YouTubeData({ apiKey: settings.secret('youtubeApiKey'), base });
}

function buildDescription(p) {
  const parts = [p.youtube.description || ''];
  const credits = [...new Set(p.scenes.flatMap((s) => [s.video ? s.videoCredit : '', s.video ? '' : s.imageCredit]).filter(Boolean))];
  if (credits.length) parts.push(credits.join('\n'));
  if (p.bibleId) {
    const b = bibles.list().find((x) => x.id === p.bibleId);
    if (b) parts.push('Текст Біблії: ' + b.name);
  }
  if (settings.get('descriptionFooter')) parts.push(settings.get('descriptionFooter'));
  let d = parts.filter(Boolean).join('\n\n');
  if (p.format === 'short' && !/#shorts/i.test(d)) d += '\n\n#Shorts';
  return d;
}

async function stepUpload(id, signal) {
  const p = projects.get(id);
  if (!p.render || !p.render.video || !fs.existsSync(p.render.video)) throw new Error('Спершу зробіть рендер відео.');
  const yt = youtubeClient();
  progress(id, 'upload', 0, 'Завантаження на YouTube…');
  const usedAI = p.scenes.some((s) => s.imageSource === 'openai') || p.scenes.some((s) => ['openai', 'elevenlabs', 'voicestudio'].includes(s.voice));
  const res = await yt.upload(p.render.video, {
    title: p.youtube.title || p.title,
    description: buildDescription(p),
    tags: p.youtube.tags,
    categoryId: settings.get('youtubeCategory'),
    privacy: p.youtube.privacy || settings.get('youtubePrivacy'),
    publishAt: p.youtube.publishAt || null,
    madeForKids: !!p.youtube.madeForKids,
    synthetic: usedAI && settings.get('youtubeSynthetic') !== false,
    language: settings.get('language'),
  }, { signal, onProgress: (f) => progress(id, 'upload', f * 97, `Завантаження на YouTube… ${Math.round(f * 100)}%`) });
  let thumbNote = '';
  if (p.render.thumbnail && fs.existsSync(p.render.thumbnail) && p.format !== 'short') {
    try { await yt.setThumbnail(res.id, p.render.thumbnail); } catch (e) { thumbNote = 'Обкладинку не встановлено: ' + e.message; }
  }
  const q = projects.get(id);
  q.upload = { ...res, at: Date.now(), note: thumbNote };
  projects.save(q);
  progress(id, 'upload', 100, 'Опубліковано');
  return q;
}

// ---------- IPC ----------

function handle(name, fn) {
  ipcMain.handle(name, async (e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; } catch (err) {
      console.error(name, err);
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

function registerIpc() {
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, providers: providers(), models: { script: script.MODEL },
    imageStyles: Object.fromEntries(Object.entries(IMAGE_STYLES).map(([k, v]) => [k, { name: v.name, prompt: v.prompt }])),
    tones: Object.fromEntries(Object.entries(TONES).map(([k, v]) => [k, v.name])) }));
  handle('settings:get', () => ({ ...settings.public(), providers: providers() }));
  handle('settings:set', (patch) => { settings.update(patch); return { ...settings.public(), providers: providers() }; });
  handle('settings:pickFile', async (kind) => {
    const filters = {
      music: [{ name: 'Аудіо', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'] }],
      piper: [{ name: 'Програма', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }],
      piperModel: [{ name: 'Модель Piper', extensions: ['onnx'] }],
    }[kind] || [];
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('voices:list', () => tts.listSystemVoices());
  handle('voicestudio:voices', () => tts.listVoiceStudioVoices({ url: settings.get('voicestudioUrl'), apiKey: settings.secret('voicestudioKey') }));
  handle('claude:test', () => script.testClaudeKey(keys().anthropic));

  handle('bible:list', () => bibles.list());
  handle('bible:import', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Біблія', extensions: ['json', 'xml', 'osis', 'usfm', 'sfm', 'txt', 'csv', 'tsv', 'xmm'] }] });
    if (r.canceled) return null;
    return r.filePaths.map((f) => bibles.importFile(f));
  });
  handle('bible:remove', (id) => bibles.remove(id));
  handle('bible:passage', (id, ref) => bibles.passage(id, ref));

  handle('project:list', () => projects.list());
  handle('project:create', (init) => projects.create({ bibleId: (bibles.list()[0] || {}).id || '', hostId: ((settings.get('hosts') || [])[0] || {}).id || '', ...init }));
  handle('project:get', (id) => projects.get(id));
  handle('project:save', (p) => {
    const cur = projects.get(p.id);
    // Шляхи до файлів і оцінки агентів змінює лише головний процес
    p.reviews = cur.reviews;
    const keep = Object.fromEntries(cur.scenes.map((s) => [s.id, s]));
    p.scenes = (p.scenes || []).map((s) => {
      const k = keep[s.id] || {};
      return { ...s, id: s.id || newSceneId(), image: k.image || null, video: k.video || null, audio: k.audio || null, audioText: k.audioText || null, segments: k.segments || null, imageSource: k.imageSource, imageCredit: k.imageCredit, imagePick: k.imagePick, voice: k.voice, videoSource: k.videoSource, videoCredit: k.videoCredit, videoPick: k.videoPick };
    });
    for (const s of cur.scenes) if (!p.scenes.find((x) => x.id === s.id)) { removeAsset(p.id, s.image); removeAsset(p.id, s.audio); removeAsset(p.id, s.video); }
    p.render = cur.render; p.upload = cur.upload;
    return projects.save(p);
  });
  handle('project:delete', (id) => projects.remove(id));
  handle('project:makeShort', async (id) => {
    const src = projects.get(id);
    const short = projects.create({
      title: src.title, topic: src.topic, reference: src.reference, bibleId: src.bibleId, bibleText: src.bibleText,
      audience: src.audience, extra: src.extra, format: 'short', length: 'short',
      hostId: src.hostId, commentary: src.commentary, commentaryName: src.commentaryName, imageStyle: src.imageStyle, tone: src.tone,
    });
    return short;
  });
  handle('project:openFolder', (id) => shell.openPath(projectDir(id)));
  handle('file:show', (id, f) => { if (insideProject(id, f)) shell.showItemInFolder(f); });
  handle('file:url', (f) => pathToFileURL(f).href);

  handle('scene:new', () => ({ id: newSceneId(), narration: '', frame: '', caption: '', animation: 'puppet', fact: false, hostInFrame: false, imagePrompt: '', imageQuery: '', image: null, video: null, audio: null }));
  handle('scene:pickImage', async (id, sceneId) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
    if (r.canceled) return projects.get(id);
    const dir = path.join(projectDir(id), 'images');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${sceneId}-own-${Date.now().toString(36)}${path.extname(r.filePaths[0]).toLowerCase()}`);
    fs.copyFileSync(r.filePaths[0], dest);
    const p = projects.get(id);
    const s = p.scenes.find((x) => x.id === sceneId);
    if (!s) { fs.rmSync(dest, { force: true }); return p; }
    removeAsset(id, s.image);
    Object.assign(s, { image: dest, imageSource: 'own', imageCredit: '' });
    return projects.save(p);
  });
  handle('scene:clearImage', (id, sceneId) => {
    const p = projects.get(id);
    const s = p.scenes.find((x) => x.id === sceneId);
    if (s) { removeAsset(id, s.image); s.image = null; s.imageSource = null; s.imageCredit = ''; }
    return projects.save(p);
  });
  handle('scene:image', (id, sceneId) => imageScene(id, sceneId));
  handle('scene:pexelsVideo', (id, sceneId) => pexelsVideoScene(id, sceneId));
  handle('scene:pickVideo', async (id, sceneId) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Відео', extensions: ['mp4', 'mov', 'webm', 'm4v', 'mkv'] }] });
    if (r.canceled) return projects.get(id);
    const dir = path.join(projectDir(id), 'video');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${sceneId}-${Date.now().toString(36)}${path.extname(r.filePaths[0]).toLowerCase()}`);
    fs.copyFileSync(r.filePaths[0], dest);
    const p = projects.get(id);
    const s = p.scenes.find((x) => x.id === sceneId);
    if (!s) { fs.rmSync(dest, { force: true }); return p; }
    removeAsset(id, s.video);
    Object.assign(s, { video: dest, videoSource: 'own', videoCredit: '' });
    return projects.save(p);
  });
  handle('scene:clearVideo', (id, sceneId) => {
    const p = projects.get(id);
    const s = p.scenes.find((x) => x.id === sceneId);
    if (s) { removeAsset(id, s.video); Object.assign(s, { video: null, videoSource: null, videoCredit: '' }); }
    return projects.save(p);
  });
  handle('project:importScript', (id, text) => {
    const p = projects.get(id);
    const host = hostOf(p);
    const res = speech.importScript(text, { hostName: host && host.name });
    for (const s of p.scenes) { removeAsset(id, s.audio); removeAsset(id, s.image); removeAsset(id, s.video); }
    p.scenes = res.scenes.map((s) => ({ ...s, id: newSceneId(), image: null, video: null, audio: null, audioText: null, segments: null }));
    if (!p.title && res.title) p.title = res.title;
    if (!p.reference && res.reference) p.reference = res.reference;
    p.scriptBy = 'import';
    p.render = null;
    return projects.save(p);
  });
  handle('hosts:addRef', async (hostId) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (r.canceled) return settings.public();
    const dir = path.join(app.getPath('userData'), 'hosts');
    fs.mkdirSync(dir, { recursive: true });
    const hosts = JSON.parse(JSON.stringify(settings.get('hosts') || []));
    const h = hosts.find((x) => x.id === hostId);
    if (!h) throw new Error('Ведучого не знайдено.');
    for (const f of r.filePaths) {
      const dest = path.join(dir, `${hostId}-${Date.now().toString(36)}${path.extname(f).toLowerCase()}`);
      fs.copyFileSync(f, dest);
      h.refs = [...(h.refs || []), dest];
    }
    settings.update({ hosts });
    return { ...settings.public(), providers: providers() };
  });
  handle('hosts:removeRef', (hostId, file) => {
    const hosts = JSON.parse(JSON.stringify(settings.get('hosts') || []));
    const h = hosts.find((x) => x.id === hostId);
    if (h) {
      h.refs = (h.refs || []).filter((f) => f !== file);
      if (path.resolve(file).startsWith(path.resolve(app.getPath('userData'), 'hosts') + path.sep)) fs.rmSync(file, { force: true });
    }
    settings.update({ hosts });
    return { ...settings.public(), providers: providers() };
  });
  handle('scene:voice', (id, sceneId) => voiceScene(id, sceneId));

  handle('job:script', (id) => withJob(id, (sig) => stepScript(id, sig)));
  handle('job:images', (id, all) => withJob(id, (sig) => stepImages(id, sig, !all)));
  handle('job:voice', (id, all) => withJob(id, (sig) => stepVoice(id, sig, !all)));
  handle('job:render', (id) => withJob(id, (sig) => stepRender(id, sig)));
  handle('job:thumbnail', async (id) => {
    const p = projects.get(id);
    const thumbnail = await render.renderThumbnail({ project: p, dir: projectDir(id), graphics, toImageUrl: imageDataUrl });
    const q = projects.get(id);
    q.render = { ...(q.render || {}), thumbnail, thumbAt: Date.now() };
    return projects.save(q);
  });
  handle('job:all', (id, opts) => withJob(id, async (sig) => {
    const p = projects.get(id);
    if (!p.scenes.length || (opts && opts.rescript)) await stepScript(id, sig);
    await stepImages(id, sig, true);
    await stepVoice(id, sig, true);
    await stepRender(id, sig);
    if (opts && opts.upload) await stepUpload(id, sig);
    return projects.get(id);
  }));
  handle('job:upload', (id) => withJob(id, (sig) => stepUpload(id, sig)));
  handle('job:cancel', (id) => { const j = jobs.get(id); if (j) j.abort(); return !!j; });
  handle('job:running', () => [...jobs.keys()]);

  handle('youtube:connect', async () => {
    const tokens = await youtube.authorize({
      clientId: settings.get('youtubeClientId'), clientSecret: settings.secret('youtubeClientSecret'), openBrowser: (u) => shell.openExternal(u),
    });
    if (!tokens.refresh_token) throw new Error('Google не видав постійний доступ. Відкличте доступ програми в акаунті Google і спробуйте знову.');
    settings.update({ youtubeTokens: JSON.stringify(tokens) });
    return youtubeClient().channel();
  });
  handle('agent:script', (id) => withJob(id, (sig) => agentScript(id, sig)));
  handle('agent:video', (id) => withJob(id, (sig) => agentVideo(id, sig)));
  handle('agent:applyFix', (id, i) => applyFix(id, i));
  handle('trends:state', () => analyticsState());
  handle('trends:search', async (q) => {
    const yt = await ytData();
    const videos = await yt.searchNiche(q);
    return saveAnalytics({ query: q, videos, searchedAt: Date.now() });
  });
  handle('trends:mine', async () => saveAnalytics({ mine: { ...(await (await ytData()).myChannel()), at: Date.now() } }));
  handle('trends:analyze', async () => {
    const st = analyticsState();
    const videos = st.videos || [];
    const top = videos.slice(0, 8);
    const thumbs = await Promise.all(top.map(async (v, i) => ({ n: i + 1, img: await analytics.fetchThumb(v.thumbnail) })));
    const report = await agents.analyzeTrends({
      apiKey: keys().anthropic, query: (st.query && st.query.query) || '', videos, mine: st.mine, thumbs, stylePrompt: settings.get('imageStyle'),
      presets: Object.fromEntries(Object.entries(IMAGE_STYLES).map(([k, v]) => [k, v.name])),
    });
    return saveAnalytics({ report: { ...report, at: Date.now() } });
  });
  handle('style:apply', ({ preset, prompt }) => {
    const text = (prompt && prompt.trim()) || (IMAGE_STYLES[preset] || {}).prompt;
    if (!text) throw new Error('Немає опису стилю.');
    settings.update({ imageStyle: text });
    return { ...settings.public(), providers: providers() };
  });
  handle('youtube:channel', async () => (settings.secret('youtubeTokens') ? youtubeClient().channel() : null));
  handle('youtube:disconnect', () => { settings.update({ youtubeTokens: '' }); return true; });
  handle('open:external', (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
}

// ---------- Старт ----------

app.whenReady().then(() => {
  const ud = app.getPath('userData');
  settings = new Settings(path.join(ud, 'settings.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s) => safeStorage.encryptString(s),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  projects = new Projects(path.join(ud, 'projects'));
  bibles = new BibleStore(path.join(ud, 'bibles'));
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().filter((w) => w !== gfxWin).length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  for (const j of jobs.values()) j.abort();
  app.quit();
});
