// Переклади Біблії: імпорт файлу, збереження, розбір посилання, витяг уривку.
const fs = require('fs');
const path = require('path');
const { fmtParseBible, fmtBookId, FMT_UA_ALIASES } = require('./bible-formats');

class BibleStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.cache = {};
  }

  list() {
    return fs.readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const id = f.replace(/\.json$/, '');
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
          return { id, name: meta.name || id, count: meta.count || 0 };
        } catch (e) { return null; }
      })
      .filter(Boolean);
  }

  importFile(file) {
    const text = fs.readFileSync(file, 'utf8');
    const res = fmtParseBible(text, file);
    if (!res) throw new Error('Не вдалося розпізнати формат Біблії. Підтримуються JSON, Zefania XML, OSIS, USFM, TXT, CSV.');
    const name = res.name || path.basename(file).replace(/\.[^.]+$/, '');
    const id = name.toLowerCase().replace(/[^a-z0-9а-яіїєґ]+/gi, '-').replace(/^-|-$/g, '') || 'bible';
    fs.writeFileSync(path.join(this.dir, id + '.json'), JSON.stringify({ name, count: res.count, books: res.books, bookNames: res.bookNames }));
    delete this.cache[id];
    return { id, name, count: res.count };
  }

  remove(id) {
    const f = path.join(this.dir, path.basename(id) + '.json');
    if (fs.existsSync(f)) fs.unlinkSync(f);
    delete this.cache[id];
  }

  get(id) {
    if (!this.cache[id]) {
      const f = path.join(this.dir, path.basename(id) + '.json');
      if (!fs.existsSync(f)) return null;
      this.cache[id] = JSON.parse(fs.readFileSync(f, 'utf8'));
    }
    return this.cache[id];
  }

  /** Повертає { label, text, verses: [{ch, v, text}] } або кидає помилку з поясненням. */
  passage(id, reference) {
    const bible = this.get(id);
    if (!bible) throw new Error('Переклад не знайдено. Імпортуйте Біблію в налаштуваннях.');
    const ref = parseReference(reference);
    const book = bible.books[ref.bookId];
    if (!book) throw new Error('У цьому перекладі немає книги «' + ref.bookRaw + '».');
    const verses = [];
    const chFrom = ref.chapter;
    const chTo = ref.chapterTo || ref.chapter;
    for (let ch = chFrom; ch <= chTo; ch++) {
      const chapter = book[ch];
      if (!chapter) continue;
      const nums = Object.keys(chapter).map(Number).sort((a, b) => a - b);
      for (const v of nums) {
        if (ch === chFrom && ref.verseFrom && v < ref.verseFrom) continue;
        if (ch === chTo && ref.verseTo && v > ref.verseTo) continue;
        verses.push({ ch, v, text: String(chapter[v]).trim() });
      }
    }
    if (!verses.length) throw new Error('Не знайдено віршів за посиланням «' + reference + '».');
    const bookName = (bible.bookNames && bible.bookNames[ref.bookId]) || bookDisplayName(ref.bookId);
    let label = bookName + ' ' + chFrom;
    if (ref.verseFrom) label += ':' + ref.verseFrom;
    if (ref.chapterTo && ref.chapterTo !== chFrom) label += '–' + ref.chapterTo + (ref.verseTo ? ':' + ref.verseTo : '');
    else if (ref.verseTo && ref.verseTo !== ref.verseFrom) label += '–' + ref.verseTo;
    return { label, verses, text: verses.map((x) => x.text).join(' '), translation: bible.name };
  }
}

/**
 * Розбирає «1 Самуїла 17:1-58», «Луки 15:11–32», «Буття 6:9-9:17», «Йона 1-4», «Івана 3:16».
 */
function parseReference(input) {
  const s = String(input || '').trim().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  const m = /^(.+?)\s*(\d+)(?:\s*[:,.]\s*(\d+))?(?:\s*-\s*(\d+)(?:\s*[:,.]\s*(\d+))?)?$/.exec(s);
  if (!m) throw new Error('Не вдалося розібрати посилання «' + input + '». Приклад: «1 Самуїла 17:1-50».');
  const bookRaw = m[1].trim();
  const bookId = fmtBookId(bookRaw);
  if (!bookId) throw new Error('Невідома книга «' + bookRaw + '».');
  const chapter = +m[2];
  let verseFrom = m[3] ? +m[3] : null;
  let chapterTo = null;
  let verseTo = null;
  if (m[4]) {
    if (m[5]) { chapterTo = +m[4]; verseTo = +m[5]; }
    else if (verseFrom) { verseTo = +m[4]; }
    else { chapterTo = +m[4]; }
  } else if (verseFrom) {
    verseTo = verseFrom;
  }
  return { bookRaw, bookId, chapter, verseFrom, chapterTo, verseTo };
}

function bookDisplayName(id) {
  const a = FMT_UA_ALIASES[id];
  if (!a || !a.length) return id;
  return a[0].replace(/(^|\s)(\S)/g, (x, sp, c) => sp + c.toUpperCase());
}

module.exports = { BibleStore, parseReference, bookDisplayName };
