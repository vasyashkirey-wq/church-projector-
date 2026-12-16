// Аналізатор YouTube: які відео «залітають» у ніші і на вашому каналі (YouTube Data API v3).
// Доступ: токен підключеного каналу (дозвіл youtube.readonly) або простий API-ключ Google.

const DEFAULT_BASE = 'https://www.googleapis.com/youtube/v3';

/** «PT1H2M3S» → секунди. */
function isoDuration(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + Math.round(+m[4] || 0);
}

function median(arr) {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return 0;
  const i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
}

class YouTubeData {
  /** auth: { token } або { apiKey }. */
  constructor({ token, apiKey, base } = {}) {
    if (!token && !apiKey) throw new Error('Для аналітики підключіть канал YouTube або додайте API-ключ YouTube у налаштуваннях.');
    this.token = token;
    this.apiKey = apiKey;
    this.base = base || DEFAULT_BASE;
  }

  async get(path, params) {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
    if (!this.token) q.set('key', this.apiKey);
    const res = await fetch(`${this.base}/${path}?${q}`, { headers: this.token ? { Authorization: 'Bearer ' + this.token } : {} });
    if (!res.ok) {
      let msg = res.statusText;
      try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) { /* ignore */ }
      if (res.status === 403 && /quota/i.test(msg)) msg = 'вичерпано денний ліміт запитів YouTube (оновлюється опівночі за тихоокеанським часом)';
      if (res.status === 403 && /has not been used|disabled/i.test(msg)) msg = 'у проєкті Google Cloud не ввімкнено YouTube Data API v3';
      throw new Error(`YouTube: ${msg} (HTTP ${res.status})`);
    }
    return res.json();
  }

  /** Деталі відео й каналів, з метриками «залітання». */
  async details(ids) {
    const videos = [];
    for (let i = 0; i < ids.length; i += 50) {
      const j = await this.get('videos', { part: 'snippet,statistics,contentDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 });
      videos.push(...(j.items || []));
    }
    const chIds = [...new Set(videos.map((v) => v.snippet.channelId))];
    const subs = {};
    for (let i = 0; i < chIds.length; i += 50) {
      const j = await this.get('channels', { part: 'snippet,statistics', id: chIds.slice(i, i + 50).join(','), maxResults: 50 });
      for (const c of j.items || []) subs[c.id] = { subs: +(c.statistics.subscriberCount || 0), hidden: !!c.statistics.hiddenSubscriberCount, title: c.snippet.title };
    }
    const now = Date.now();
    return videos.map((v) => {
      const st = v.statistics || {};
      const views = +(st.viewCount || 0);
      const likes = +(st.likeCount || 0);
      const comments = +(st.commentCount || 0);
      const ageDays = Math.max(1, (now - Date.parse(v.snippet.publishedAt)) / 86400000);
      const ch = subs[v.snippet.channelId] || { subs: 0, hidden: true };
      const th = v.snippet.thumbnails || {};
      const durationSec = isoDuration(v.contentDetails && v.contentDetails.duration);
      return {
        id: v.id,
        url: 'https://www.youtube.com/watch?v=' + v.id,
        title: v.snippet.title,
        description: (v.snippet.description || '').slice(0, 400),
        tags: (v.snippet.tags || []).slice(0, 15),
        channel: v.snippet.channelTitle,
        channelId: v.snippet.channelId,
        publishedAt: v.snippet.publishedAt,
        thumbnail: (th.medium || th.high || th.default || {}).url || '',
        durationSec,
        short: durationSec > 0 && durationSec <= 180,
        views, likes, comments,
        ageDays: Math.round(ageDays),
        viewsPerDay: Math.round(views / ageDays),
        subs: ch.subs,
        // У скільки разів переглядів більше, ніж підписників: головна ознака, що відео «залетіло» поза аудиторію каналу.
        outlier: +(views / Math.max(ch.subs, 1000)).toFixed(2),
        engagement: views ? +(((likes + comments) / views) * 100).toFixed(2) : 0,
      };
    });
  }

  /** Пошук у ніші: найпопулярніші відео за період, відсортовані за «залітанням». */
  async searchNiche({ query, days = 90, language = 'uk', region = '', duration = 'any', max = 30 }) {
    if (!query || !query.trim()) throw new Error('Вкажіть, що шукати (наприклад: біблійні історії).');
    const after = new Date(Date.now() - days * 86400000).toISOString();
    const ids = [];
    let pageToken = '';
    while (ids.length < max) {
      const j = await this.get('search', {
        part: 'id', type: 'video', q: query.trim(), order: 'viewCount', publishedAfter: after,
        relevanceLanguage: language, regionCode: region, videoDuration: duration === 'any' ? '' : duration,
        maxResults: Math.min(50, max - ids.length), pageToken,
      });
      for (const it of j.items || []) if (it.id && it.id.videoId && !ids.includes(it.id.videoId)) ids.push(it.id.videoId);
      if (!j.nextPageToken || !(j.items || []).length) break;
      pageToken = j.nextPageToken;
    }
    const list = await this.details(ids);
    return list.sort((a, b) => b.outlier - a.outlier || b.viewsPerDay - a.viewsPerDay);
  }

  /** Відео вашого каналу і в скільки разів кожне краще/гірше за медіану каналу. */
  async myChannel({ max = 50 } = {}) {
    if (!this.token) throw new Error('Щоб бачити свій канал, підключіть YouTube (вкладка YouTube у налаштуваннях).');
    const c = await this.get('channels', { part: 'snippet,contentDetails,statistics', mine: 'true' });
    const ch = c.items && c.items[0];
    if (!ch) throw new Error('YouTube: канал не знайдено.');
    const uploads = ch.contentDetails.relatedPlaylists.uploads;
    const ids = [];
    let pageToken = '';
    while (ids.length < max) {
      const j = await this.get('playlistItems', { part: 'contentDetails', playlistId: uploads, maxResults: 50, pageToken });
      for (const it of j.items || []) ids.push(it.contentDetails.videoId);
      if (!j.nextPageToken) break;
      pageToken = j.nextPageToken;
    }
    const list = await this.details(ids.slice(0, max));
    const med = median(list.map((v) => v.views));
    for (const v of list) v.vsMedian = med ? +(v.views / med).toFixed(2) : 0;
    return {
      channel: { id: ch.id, title: ch.snippet.title, subs: +(ch.statistics.subscriberCount || 0), videos: +(ch.statistics.videoCount || 0), medianViews: med },
      videos: list.sort((a, b) => b.vsMedian - a.vsMedian),
    };
  }
}

/** Мініатюра відео як JPEG для Claude (YouTube віддає їх без ключа). */
async function fetchThumb(url) {
  if (!url) return null;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const ct = r.headers.get('content-type') || 'image/jpeg';
    if (!/^image\/(jpeg|png|webp)/.test(ct)) return null;
    return { buf: Buffer.from(await r.arrayBuffer()), type: ct.split(';')[0] };
  } catch (e) {
    return null;
  }
}

module.exports = { YouTubeData, isoDuration, median, fetchThumb };
