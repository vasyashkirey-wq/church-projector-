// Малювання графіки для відео на canvas. Кожна функція повертає data URL (PNG або JPEG).
// Викликається з головного процесу через executeJavaScript (див. lib/graphics.js).
(function () {
  const SANS = "'Segoe UI', 'Helvetica Neue', Arial, 'DejaVu Sans', sans-serif";
  const SERIF = "Georgia, 'Times New Roman', 'DejaVu Serif', serif";

  function canvas(W, H) {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    return [c, c.getContext('2d')];
  }

  async function loadImage(url) {
    if (!url) return null;
    const img = new Image();
    img.src = url;
    try { await img.decode(); return img; } catch (e) { return null; }
  }

  function drawCover(ctx, img, W, H) {
    const s = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  }

  function wrap(ctx, text, maxW) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
    }
    if (line) lines.push(line);
    return lines;
  }

  /** Підбирає розмір шрифту, щоб текст влазив у maxLines рядків. */
  function fit(ctx, text, font, size, minSize, maxW, maxLines) {
    let lines;
    for (; size >= minSize; size -= 2) {
      ctx.font = font.replace('{s}', size);
      lines = wrap(ctx, text, maxW);
      if (lines.length <= maxLines) break;
    }
    return { size, lines };
  }

  function background(W, H, seed) {
    const [c, ctx] = canvas(W, H);
    const palettes = [
      ['#1b1208', '#5a3a17', '#d9a441'], ['#0b1524', '#1f3b5c', '#e0b062'], ['#160d1e', '#4a2848', '#e7a95e'],
      ['#0e1a12', '#2f4a2a', '#d8c27a'], ['#1d0f0a', '#6b2a17', '#f0b45a'],
    ];
    const p = palettes[Math.abs(seed | 0) % palettes.length];
    const g = ctx.createLinearGradient(0, 0, W * 0.3, H);
    g.addColorStop(0, p[0]); g.addColorStop(1, p[1]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // Промені світла згори
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 7; i++) {
      const x = W * (0.2 + 0.1 * i + 0.05 * Math.sin(seed + i));
      const rg = ctx.createLinearGradient(x, 0, x + W * 0.1, H);
      rg.addColorStop(0, p[2] + '1c'); rg.addColorStop(1, p[2] + '00');
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.moveTo(x - W * 0.02, 0); ctx.lineTo(x + W * 0.02, 0); ctx.lineTo(x + W * 0.25, H); ctx.lineTo(x - W * 0.05, H); ctx.fill();
    }
    ctx.restore();
    const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.6)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
    return c;
  }

  const G = {};

  G.background = async function ({ W, H, seed }) {
    return background(W, H, seed || 0).toDataURL('image/png');
  };

  /** Субтитр на прозорому тлі. vertical — для Shorts (текст по центру, крупно). */
  G.subtitle = async function ({ W, H, text, vertical, style, speaker }) {
    const [c, ctx] = canvas(W, H);
    const st = style || 'box';
    const maxW = W * (vertical ? 0.84 : 0.78);
    const base = vertical ? Math.round(W * 0.068) : Math.round(H * 0.052);
    const weight = st === 'clean' ? 500 : vertical ? 800 : 600;
    const { size, lines } = fit(ctx, text, `${weight} {s}px ${SANS}`, base, Math.round(base * 0.6), maxW, vertical ? 4 : 2);
    const lh = size * 1.25;
    const blockH = lines.length * lh;
    // Shorts: вище за низ кадру, бо низ і правий бік закриває інтерфейс YouTube
    const cy = vertical ? H * 0.62 : H - H * 0.09 - blockH / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (st === 'box') {
      const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const pad = size * 0.5;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      roundRect(ctx, W / 2 - widest / 2 - pad, cy - blockH / 2 - pad * 0.6, widest + pad * 2, blockH + pad * 1.2, size * 0.3);
      ctx.fill();
    }
    lines.forEach((l, i) => {
      const y = cy - blockH / 2 + lh * (i + 0.5);
      ctx.lineJoin = 'round';
      if (st === 'clean') { ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = size * 0.35; ctx.shadowOffsetY = size * 0.04; }
      else if (st !== 'box') { ctx.lineWidth = size * 0.16; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(l, W / 2, y); }
      // Колір за мовцем: ведучий — золотий, Бог — кремовий, оповідач — білий
      ctx.fillStyle = speaker === 'host' ? '#F2C14E' : speaker === 'god' ? '#FFF1D0' : (vertical && st === 'bold' ? '#ffe9a8' : '#ffffff');
      ctx.fillText(l, W / 2, y);
    });
    return c.toDataURL('image/png');
  };

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function darkImage(ctx, img, W, H, seed, blur) {
    if (img) {
      ctx.save();
      if (blur) ctx.filter = `blur(${Math.round(W / 200)}px) brightness(0.55)`;
      drawCover(ctx, img, W, H);
      ctx.restore();
      if (!blur) { ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, 0, W, H); }
    } else {
      ctx.drawImage(background(W, H, seed || 0), 0, 0);
    }
  }

  /** Заставка: назва історії + посилання. */
  G.titleCard = async function ({ W, H, title, subtitle, imageUrl, seed }) {
    const [c, ctx] = canvas(W, H);
    darkImage(ctx, await loadImage(imageUrl), W, H, seed, true);
    const vertical = H > W;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const { size, lines } = fit(ctx, title, `700 {s}px ${SERIF}`, Math.round(Math.min(W, H) * (vertical ? 0.11 : 0.1)), 30, W * 0.82, 3);
    const lh = size * 1.15;
    const top = H / 2 - (lines.length * lh) / 2 - (subtitle ? size * 0.4 : 0);
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = size * 0.3;
    ctx.fillStyle = '#fff6e0';
    lines.forEach((l, i) => ctx.fillText(l, W / 2, top + lh * (i + 0.5)));
    if (subtitle) {
      ctx.font = `500 ${Math.round(size * 0.42)}px ${SANS}`;
      ctx.fillStyle = '#e8c27a';
      ctx.fillText(subtitle, W / 2, top + lh * lines.length + size * 0.55);
    }
    // тонка золота лінія
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(232,194,122,0.8)';
    ctx.fillRect(W / 2 - W * 0.08, top - size * 0.45, W * 0.16, Math.max(2, H / 360));
    return c.toDataURL('image/png');
  };

  /** Фінальна заставка: заклик підписатися. */
  G.outroCard = async function ({ W, H, text, channel, imageUrl, seed }) {
    const [c, ctx] = canvas(W, H);
    darkImage(ctx, await loadImage(imageUrl), W, H, seed, true);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const s = Math.round(Math.min(W, H) * 0.065);
    const { size, lines } = fit(ctx, text || 'Дякуємо за перегляд!', `600 {s}px ${SERIF}`, s, 24, W * 0.8, 4);
    const lh = size * 1.25;
    const top = H * 0.45 - (lines.length * lh) / 2;
    ctx.fillStyle = '#fff6e0';
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = size * 0.3;
    lines.forEach((l, i) => ctx.fillText(l, W / 2, top + lh * (i + 0.5)));
    if (channel) {
      ctx.font = `700 ${Math.round(size * 0.7)}px ${SANS}`;
      ctx.fillStyle = '#e8c27a';
      ctx.fillText(channel, W / 2, top + lh * lines.length + size);
    }
    return c.toDataURL('image/png');
  };

  /** Обкладинка YouTube 1280×720 (або 720×1280). */
  G.thumbnail = async function ({ W, H, text, reference, imageUrl, seed }) {
    const [c, ctx] = canvas(W, H);
    const img = await loadImage(imageUrl);
    if (img) drawCover(ctx, img, W, H); else ctx.drawImage(background(W, H, seed || 0), 0, 0);
    const g = ctx.createLinearGradient(0, H * 0.35, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.85)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const { size, lines } = fit(ctx, String(text || '').toUpperCase(), `900 {s}px ${SANS}`, Math.round(H * 0.15), 28, W * 0.9, 2);
    const lh = size * 1.05;
    const bottom = H - H * (reference ? 0.13 : 0.07);
    lines.forEach((l, i) => {
      const y = bottom - lh * (lines.length - 1 - i);
      ctx.lineJoin = 'round'; ctx.lineWidth = size * 0.14; ctx.strokeStyle = '#000';
      ctx.strokeText(l, W / 2, y);
      ctx.fillStyle = i === lines.length - 1 ? '#ffd76a' : '#ffffff';
      ctx.fillText(l, W / 2, y);
    });
    if (reference) {
      ctx.font = `600 ${Math.round(size * 0.32)}px ${SANS}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(reference, W / 2, H - H * 0.045);
    }
    return c.toDataURL('image/jpeg', 0.9);
  };

  /** Напис на екрані («На початку», «День · Ніч») — великий, мальований стиль, прозоре тло. */
  G.caption = async function ({ W, H, text }) {
    const [c, ctx] = canvas(W, H);
    const vertical = H > W;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const { size, lines } = fit(ctx, text, `700 {s}px ${SERIF}`, Math.round(Math.min(W, H) * (vertical ? 0.12 : 0.11)), 28, W * 0.86, 3);
    const lh = size * 1.15;
    const top = H * (vertical ? 0.30 : 0.36) - (lines.length * lh) / 2;
    ctx.shadowColor = 'rgba(27,31,59,0.9)'; ctx.shadowBlur = size * 0.45;
    ctx.fillStyle = '#FFF1D0';
    lines.forEach((l, i) => ctx.fillText(l, W / 2, top + lh * (i + 0.5)));
    return c.toDataURL('image/png');
  };

  /** Водяний знак каналу (прозорий PNG на весь кадр). */
  G.watermark = async function ({ W, H, text }) {
    const [c, ctx] = canvas(W, H);
    const s = Math.round(Math.min(W, H) * 0.028);
    ctx.font = `600 ${s}px ${SANS}`;
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = s * 0.3;
    ctx.fillText(text, W - s * 1.2, s * (H > W ? 3.5 : 1.2));
    return c.toDataURL('image/png');
  };

  window.G = G;
})();
