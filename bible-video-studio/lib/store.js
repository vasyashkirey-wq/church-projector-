// Налаштування (ключі шифруються системним сховищем) і проєкти на диску.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SECRET_KEYS = ['anthropicKey', 'openaiKey', 'elevenlabsKey', 'voicestudioKey', 'pexelsKey', 'youtubeClientSecret', 'youtubeTokens', 'youtubeApiKey'];

const DEFAULTS = {
  language: 'uk',
  scriptProvider: 'auto', // auto | claude | bible
  ttsProvider: 'auto', // auto | openai | elevenlabs | voicestudio | system | piper | none
  imageProvider: 'auto', // auto | openai | pexels | none
  // Голоси за ролями: оповідач, ведучий, Бог (порожнє = як в оповідача)
  openaiVoice: 'sage',
  openaiVoiceHost: 'verse',
  openaiVoiceGod: 'onyx',
  ttsInstructions: 'Спокійний, теплий голос оповідача біблійних історій. Чітка українська вимова, без поспіху, природні паузи.',
  ttsInstructionsHost: 'Живий, дружній, трохи грайливий голос ведучого дитячого каналу. Говорить з цікавістю й усмішкою, чітка українська вимова.',
  ttsInstructionsGod: 'Глибокий, повільний, величний і лагідний голос. Урочисто, з паузами, без театральності.',
  elevenVoiceId: '',
  elevenVoiceHost: '',
  elevenVoiceGod: '',
  // VoiceStudio — локальний застосунок (github.com/debpalash/VoiceStudio), API як в ElevenLabs.
  voicestudioUrl: 'http://127.0.0.1:3900',
  vsVoice: '',
  vsVoiceHost: '',
  vsVoiceGod: '',
  systemVoice: '',
  systemVoiceHost: '',
  systemVoiceGod: '',
  speechRate: 1,
  piperPath: '',
  piperModel: '',
  piperModelHost: '',
  piperModelGod: '',
  godEcho: true,
  // Паспорт стилю каналу: цей блок іде на початку кожного запиту на картинку
  imageStyle: 'Classic hand-drawn 2D animated feature film style: near-realistic proportions, elegant expressive ink line work, painted gouache backgrounds with visible soft brush strokes, stylized simplified shapes, NOT photorealistic. Dramatic warm lighting, one main light source. Palette: deep indigo #1B1F3B, blue #2E4A7D, warm gold #F2C14E, cream #FFF1D0, sand #D9B98A, terracotta #B5562F, olive #6B7B3A. No text, no letters.',
  hosts: [
    { id: 'scribe', name: 'Юний писар', traits: 'a 12-year-old boy scribe with curly dark hair, a linen tunic, a woven belt and sandals, holding a scroll and a small oil lamp', refs: [] },
    { id: 'shepherd', name: 'Пастух-дідусь', traits: 'a kind old shepherd with a long white beard, a striped woolen cloak, a wooden staff and a kind wrinkled face, together with his grey donkey with long ears and an expressive face, carrying a leather bag of scrolls', refs: [] },
  ],
  musicPath: '',
  pexelsVideos: false, // Pexels: брати відеокліпи замість фото
  musicVolume: 0.25,
  subtitles: true,
  subtitleStyle: '',
  channelName: '',
  watermark: true,
  intro: true,
  outro: true,
  outroText: 'Дякуємо за перегляд! Підпишіться, щоб не пропустити нові історії.',
  youtubeClientId: '',
  youtubeCategory: '22',
  youtubePrivacy: 'private',
  youtubeSynthetic: true,
  descriptionFooter: '',
};

class Settings {
  /** crypt: { encrypt(str)→Buffer, decrypt(Buffer)→str, available() } — Electron safeStorage. */
  constructor(file, crypt) {
    this.file = file;
    this.crypt = crypt;
    this.data = { ...DEFAULTS };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { /* перший запуск */ }
  }

  secret(name) {
    const v = this.data['enc_' + name];
    if (!v) return '';
    try {
      if (v.startsWith('plain:')) return Buffer.from(v.slice(6), 'base64').toString('utf8');
      return this.crypt.decrypt(Buffer.from(v, 'base64'));
    } catch (e) { return ''; }
  }

  setSecret(name, value) {
    if (!value) { delete this.data['enc_' + name]; return; }
    if (this.crypt && this.crypt.available()) this.data['enc_' + name] = this.crypt.encrypt(value).toString('base64');
    else this.data['enc_' + name] = 'plain:' + Buffer.from(value, 'utf8').toString('base64');
  }

  /** Для інтерфейсу: усе, крім секретів; замість них — has_<name>. */
  public() {
    const out = {};
    for (const [k, v] of Object.entries(this.data)) if (!k.startsWith('enc_')) out[k] = v;
    for (const k of SECRET_KEYS) out['has_' + k] = !!this.secret(k);
    return out;
  }

  update(patch) {
    for (const [k, v] of Object.entries(patch || {})) {
      if (SECRET_KEYS.includes(k)) this.setSecret(k, v);
      else if (k in DEFAULTS) this.data[k] = v;
    }
    this.save();
  }

  get(k) { return this.data[k]; }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

class Projects {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  pathOf(id) { return path.join(this.dir, path.basename(String(id))); }

  list() {
    return fs.readdirSync(this.dir)
      .map((id) => {
        try {
          const p = JSON.parse(fs.readFileSync(path.join(this.dir, id, 'project.json'), 'utf8'));
          return { id: p.id, title: p.title, reference: p.reference, format: p.format, updated: p.updated, rendered: !!(p.render && p.render.video && fs.existsSync(p.render.video)), uploaded: !!(p.upload && p.upload.url) };
        } catch (e) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => (b.updated || 0) - (a.updated || 0));
  }

  create(init) {
    const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const p = {
      id, title: '', topic: '', reference: '', bibleId: '', bibleText: '', audience: 'family', format: 'long', length: 'medium', extra: '',
      hostId: '', commentary: '', commentaryName: '', imageStyle: '', tone: 'classic',
      scenes: [], youtube: { title: '', description: '', tags: [], privacy: '', publishAt: '', madeForKids: false },
      thumbnailText: '', created: Date.now(), ...init,
    };
    fs.mkdirSync(this.pathOf(id), { recursive: true });
    this.save(p);
    return p;
  }

  get(id) {
    const f = path.join(this.pathOf(id), 'project.json');
    if (!fs.existsSync(f)) throw new Error('Проєкт не знайдено.');
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  }

  save(p) {
    p.updated = Date.now();
    const dir = this.pathOf(p.id);
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'project.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(p, null, 2));
    fs.renameSync(f + '.tmp', f);
    return p;
  }

  remove(id) {
    fs.rmSync(this.pathOf(id), { recursive: true, force: true });
  }
}

function newSceneId() { return 's' + crypto.randomBytes(4).toString('hex'); }

module.exports = { Settings, Projects, DEFAULTS, newSceneId };
