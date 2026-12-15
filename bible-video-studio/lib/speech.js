// Репліки сцени («Оповідач: …», «Ведучий: …», «Бог: …») та імпорт готового сценарію з тексту.

const SPEAKERS = { narrator: 'Оповідач', host: 'Ведучий', god: 'Бог' };

function speakerOf(label, hostName) {
  const l = label.toLowerCase().replace(/\(.*?\)/g, '').trim();
  if (/^(оповідач|диктор|narrator)$/.test(l)) return 'narrator';
  if (/^(ведучий|ведуча|host)$/.test(l) || (hostName && l === hostName.toLowerCase())) return 'host';
  if (/^(бог|голос бога|голос|god)$/.test(l)) return 'god';
  return null;
}

function stripQuotes(s) {
  s = s.trim();
  if (s.startsWith('«') && s.endsWith('»')) {
    // знімаємо лише зовнішні лапки, якщо вони парні
    const inner = s.slice(1, -1);
    let depth = 0;
    let ok = true;
    for (const ch of inner) {
      if (ch === '«') depth++;
      else if (ch === '»') { depth--; if (depth < 0) { ok = false; break; } }
    }
    if (ok && depth === 0) return inner.trim();
  }
  return s;
}

/** Слова Бога в репліці оповідача («І сказав Бог: «Нехай буде світло». …») — окремим голосом. */
function splitGodWords(text) {
  const re = /((?:сказав|мовив|промовив|рече)\s+Бог|Бог\s+(?:сказав|мовив|промовив|рече))\s*:\s*«([^«»]+)»/gi;
  const out = [];
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(last, m.index + m[1].length + 1).trim(); // включно з двокрапкою
    if (before) out.push({ speaker: 'narrator', text: before });
    const g = m[2].trim();
    out.push({ speaker: 'god', text: /[.!?…]$/.test(g) ? g : g + '.' });
    last = re.lastIndex;
  }
  const rest = text.slice(last).replace(/^[\s.,]+/, '').trim();
  if (rest) out.push({ speaker: 'narrator', text: rest });
  return out.length ? out : [{ speaker: 'narrator', text }];
}

/**
 * Розбирає текст сцени на репліки. Рядок «Мовець: текст» змінює мовця,
 * рядок без мітки продовжує попереднього (на початку — оповідач).
 */
function parseLines(text, { hostName, splitGod = true } = {}) {
  const segs = [];
  let speaker = 'narrator';
  for (let raw of String(text || '').split(/\r?\n/)) {
    raw = raw.replace(/^[\s\-•*]+/, '').replace(/^💡\s*/, '').trim();
    if (!raw) continue;
    const m = /^([А-ЯЇІЄҐA-Z][\wА-Яа-яЇїІіЄєҐґ'’ ]{1,30}?(?:\s*\([^)]*\))?)\s*:\s*(.+)$/u.exec(raw);
    let body = raw;
    if (m) {
      const sp = speakerOf(m[1], hostName);
      if (sp) { speaker = sp; body = m[2]; }
    }
    body = stripQuotes(body);
    if (!body) continue;
    const parts = speaker === 'narrator' && splitGod ? splitGodWords(body) : [{ speaker, text: body }];
    for (const p of parts) {
      const prev = segs[segs.length - 1];
      if (prev && prev.speaker === p.speaker) prev.text += ' ' + p.text;
      else segs.push({ ...p });
    }
  }
  return segs;
}

/** Текст для субтитрів/підрахунку слів — без міток мовців. */
function plainText(text, opts) {
  return parseLines(text, opts).map((s) => s.text).join(' ');
}

/** Репліки → текст для поля сцени. */
function linesToText(lines) {
  return lines.map((l) => `${SPEAKERS[l.speaker] || SPEAKERS.narrator}: ${l.text.trim()}`).join('\n');
}

/** Напис на екрані з опису кадру: «напис «На початку»», «написи «День» і «Ніч»». */
function captionFromFrame(frame) {
  const m = /напис(?:и)?[^«]{0,30}«([^»]+)»(?:\s*(?:і|та|,)\s*«([^»]+)»)?/i.exec(frame || '');
  if (!m) return '';
  return m[2] ? `${m[1]} · ${m[2]}` : m[1];
}

/**
 * Імпорт готового сценарію (формат документа «Серія N»):
 *   Сцена 3 · 0:25–0:45 🎭 💡
 *   Кадр: …
 *   Ведучий: «…»
 * Розділи «Shorts…» і «Для твоєї перевірки» пропускаються.
 */
function importScript(text, { hostName } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  const scenes = [];
  let cur = null;
  let title = '';
  let reference = '';
  for (let line of lines) {
    const t = line.replace(/^[\s\-•*#]+/, '').trim();
    if (!t) continue;
    if (!title && !scenes.length && /серія|історії/i.test(t) && !/^сцена/i.test(t)) title = t.replace(/^.*?—\s*/, '').trim();
    const ref = /^текст:\s*([^·]+)/i.exec(t);
    if (ref && !reference) reference = ref[1].trim().replace(/[–—]/g, '-');
    if (/^(shorts\b|для твоєї перевірки|для перевірки|далі:)/i.test(t)) { cur = null; if (scenes.length) break; continue; }
    const head = /^сцена\s+(\d+)\b(.*)$/i.exec(t);
    if (head) {
      cur = { frame: '', text: [], animation: /🎬/.test(head[2]) ? 'ai_video' : 'puppet', fact: /💡/.test(head[2]) };
      scenes.push(cur);
      continue;
    }
    if (!cur) continue;
    const fr = /^кадр\s*:\s*(.+)$/i.exec(t);
    if (fr) { cur.frame += (cur.frame ? ' ' : '') + fr[1].trim(); continue; }
    if (/💡/.test(t)) cur.fact = true;
    // У документі кожна репліка має мітку мовця; рядки без мітки — це заголовки розділів
    const lab = /^(?:💡\s*)?([^:«]{2,40}):/.exec(t);
    if (lab && speakerOf(lab[1], hostName)) cur.text.push(t);
  }
  if (!scenes.length) throw new Error('Не знайдено жодної сцени. Кожна сцена має починатися рядком «Сцена 1», далі «Кадр: …» і репліки «Оповідач: …», «Ведучий: …».');
  return {
    title,
    reference,
    scenes: scenes.map((s) => {
      const segs = parseLines(s.text.join('\n'), { hostName });
      return {
        narration: linesToText(segs),
        frame: s.frame,
        imagePrompt: s.frame,
        imageQuery: '',
        caption: captionFromFrame(s.frame),
        animation: s.animation,
        fact: s.fact,
        hostInFrame: /ведуч/i.test(s.frame) || (hostName ? s.frame.toLowerCase().includes(hostName.toLowerCase()) : false),
      };
    }),
  };
}

module.exports = { parseLines, plainText, linesToText, importScript, captionFromFrame, splitGodWords, SPEAKERS };
