// YouTube: вхід через Google (OAuth для настільних програм, PKCE), завантаження відео частинами, обкладинка.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');

const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];
const CHUNK = 8 * 1024 * 1024;

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function apiError(res, who) {
  let msg = res.statusText;
  try { const j = await res.json(); msg = (j.error && (j.error.message || j.error_description || j.error)) || j.error_description || JSON.stringify(j); } catch (e) { /* ignore */ }
  const err = new Error(`${who}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)} (HTTP ${res.status})`);
  err.status = res.status;
  return err;
}

/**
 * Відкриває браузер для входу в Google і чекає на код на локальному порту.
 * openBrowser(url) — shell.openExternal. Повертає токени { access_token, refresh_token, expiry }.
 */
function authorize({ clientId, clientSecret, openBrowser, timeoutMs = 5 * 60 * 1000 }) {
  if (!clientId || !clientSecret) return Promise.reject(new Error('Вкажіть Client ID і Client Secret з Google Cloud (див. інструкцію в налаштуваннях).'));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  return new Promise((resolve, reject) => {
    let timer;
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/') { res.writeHead(404); res.end(); return; }
      const page = (msg) => `<!DOCTYPE html><meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;background:#1a1410;color:#f5ead5"><h2>${msg}</h2><p>Це вікно можна закрити й повернутися в програму.</p></body>`;
      const finish = (err, tokens) => { clearTimeout(timer); server.close(); err ? reject(err) : resolve(tokens); };
      if (url.searchParams.get('state') !== state) { res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('Помилка входу (state).')); return; }
      const code = url.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('Вхід скасовано.'));
        finish(new Error('Вхід скасовано: ' + (url.searchParams.get('error') || '')));
        return;
      }
      try {
        const port = server.address().port;
        const tr = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code, client_id: clientId, client_secret: clientSecret, code_verifier: verifier,
            grant_type: 'authorization_code', redirect_uri: `http://127.0.0.1:${port}`,
          }),
        });
        if (!tr.ok) throw await apiError(tr, 'Google');
        const t = await tr.json();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('✅ YouTube підключено'));
        finish(null, { access_token: t.access_token, refresh_token: t.refresh_token, expiry: Date.now() + (t.expires_in - 60) * 1000 });
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page('Помилка: ' + e.message));
        finish(e);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: clientId, redirect_uri: `http://127.0.0.1:${port}`, response_type: 'code',
        scope: SCOPES.join(' '), code_challenge: challenge, code_challenge_method: 'S256',
        state, access_type: 'offline', prompt: 'consent',
      });
      openBrowser(url);
    });
    timer = setTimeout(() => { server.close(); reject(new Error('Час очікування входу минув.')); }, timeoutMs);
  });
}

class YouTubeClient {
  /** saveTokens(tokens) викликається, коли токен оновлено. */
  constructor({ clientId, clientSecret, tokens, saveTokens }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.tokens = tokens;
    this.saveTokens = saveTokens;
  }

  async accessToken() {
    if (!this.tokens || !this.tokens.refresh_token) throw new Error('YouTube не підключено. Натисніть «Підключити YouTube» у налаштуваннях.');
    if (this.tokens.access_token && this.tokens.expiry > Date.now()) return this.tokens.access_token;
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, refresh_token: this.tokens.refresh_token, grant_type: 'refresh_token' }),
    });
    if (!r.ok) {
      const e = await apiError(r, 'Google');
      if (r.status === 400 || r.status === 401) e.message = 'Доступ до YouTube відкликано або він застарів. Підключіть YouTube знову.';
      throw e;
    }
    const t = await r.json();
    this.tokens = { ...this.tokens, access_token: t.access_token, expiry: Date.now() + (t.expires_in - 60) * 1000 };
    if (this.saveTokens) this.saveTokens(this.tokens);
    return this.tokens.access_token;
  }

  async channel() {
    const r = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { Authorization: 'Bearer ' + await this.accessToken() },
    });
    if (!r.ok) throw await apiError(r, 'YouTube');
    const j = await r.json();
    const c = j.items && j.items[0];
    return c ? { id: c.id, title: c.snippet.title, thumbnail: c.snippet.thumbnails && c.snippet.thumbnails.default && c.snippet.thumbnails.default.url } : null;
  }

  /**
   * Завантажити відео. meta: { title, description, tags, categoryId, privacy, publishAt, madeForKids, synthetic, language }.
   * onProgress(0..1). Повертає { id, url }.
   */
  async upload(file, meta, { onProgress, signal } = {}) {
    const size = fs.statSync(file).size;
    const body = {
      snippet: {
        title: String(meta.title || 'Біблійна історія').slice(0, 100),
        description: String(meta.description || '').slice(0, 5000),
        tags: cleanTags(meta.tags),
        categoryId: String(meta.categoryId || '22'),
        defaultLanguage: meta.language || 'uk',
        defaultAudioLanguage: meta.language || 'uk',
      },
      status: {
        privacyStatus: meta.publishAt ? 'private' : (meta.privacy || 'private'),
        selfDeclaredMadeForKids: !!meta.madeForKids,
        containsSyntheticMedia: !!meta.synthetic,
      },
    };
    if (meta.publishAt) body.status.publishAt = new Date(meta.publishAt).toISOString();

    const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + await this.accessToken(),
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'video/mp4',
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!init.ok) throw await apiError(init, 'YouTube');
    const location = init.headers.get('location');
    if (!location) throw new Error('YouTube не повернув адресу для завантаження.');

    const fd = fs.openSync(file, 'r');
    try {
      let offset = 0;
      let retries = 0;
      while (offset < size) {
        const len = Math.min(CHUNK, size - offset);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, offset);
        let r;
        try {
          r = await fetch(location, {
            method: 'PUT',
            headers: { Authorization: 'Bearer ' + await this.accessToken(), 'Content-Length': String(len), 'Content-Range': `bytes ${offset}-${offset + len - 1}/${size}` },
            body: buf,
            signal,
          });
        } catch (e) {
          if (signal && signal.aborted) throw new Error('Скасовано');
          if (++retries > 5) throw e;
          await new Promise((res) => setTimeout(res, 2000 * retries));
          offset = await this.uploadedBytes(location, size);
          continue;
        }
        if (r.status === 308) {
          const range = r.headers.get('range');
          offset = range ? +range.split('-')[1] + 1 : offset;
          retries = 0;
          if (onProgress) onProgress(offset / size);
          continue;
        }
        if (r.status >= 500 && ++retries <= 5) {
          await new Promise((res) => setTimeout(res, 2000 * retries));
          offset = await this.uploadedBytes(location, size);
          continue;
        }
        if (!r.ok) throw await apiError(r, 'YouTube');
        const v = await r.json();
        if (onProgress) onProgress(1);
        return { id: v.id, url: 'https://youtu.be/' + v.id };
      }
      throw new Error('Завантаження не завершилося.');
    } finally {
      fs.closeSync(fd);
    }
  }

  async uploadedBytes(location, size) {
    const r = await fetch(location, { method: 'PUT', headers: { Authorization: 'Bearer ' + await this.accessToken(), 'Content-Length': '0', 'Content-Range': `bytes */${size}` } });
    if (r.status === 308) {
      const range = r.headers.get('range');
      return range ? +range.split('-')[1] + 1 : 0;
    }
    return 0;
  }

  /** Обкладинка (працює лише для підтвердженого каналу). */
  async setThumbnail(videoId, jpegFile) {
    const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await this.accessToken(), 'Content-Type': 'image/jpeg' },
      body: fs.readFileSync(jpegFile),
    });
    if (!r.ok) throw await apiError(r, 'YouTube (обкладинка)');
  }
}

function cleanTags(tags) {
  const out = [];
  let total = 0;
  for (let t of tags || []) {
    t = String(t).replace(/[<>",]/g, '').trim();
    if (!t) continue;
    const cost = t.length + (t.includes(' ') ? 2 : 0) + 1;
    if (total + cost > 480) break;
    total += cost;
    out.push(t);
  }
  return out;
}

module.exports = { authorize, YouTubeClient, cleanTags };
