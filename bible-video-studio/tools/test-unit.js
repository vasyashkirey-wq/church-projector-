// Швидкі перевірки без мережі й без Electron: node tools/test-unit.js
const assert = require('assert');
const { parseReference } = require('../lib/bible');
const { chunkText, timeChunks } = require('../lib/render');
const { cleanTags } = require('../lib/youtube');
const { generateFromBible } = require('../lib/script');
const { parseLines, importScript, captionFromFrame } = require('../lib/speech');

let n = 0;
function t(name, fn) { fn(); n++; console.log('✓', name); }

t('посилання з віршами', () => assert.deepStrictEqual(parseReference('1 Самуїла 17:1-50'),
  { bookRaw: '1 Самуїла', bookId: '1sa', chapter: 17, verseFrom: 1, chapterTo: null, verseTo: 50 }));
t('посилання через тире «–»', () => { const r = parseReference('Луки 15:11–32'); assert.strictEqual(r.bookId, 'luk'); assert.strictEqual(r.verseTo, 32); });
t('кілька розділів', () => { const r = parseReference('Йона 1-4'); assert.strictEqual(r.bookId, 'jon'); assert.strictEqual(r.chapterTo, 4); });
t('через розділи з віршами', () => { const r = parseReference('Буття 6:9-9:17'); assert.deepStrictEqual([r.chapter, r.verseFrom, r.chapterTo, r.verseTo], [6, 9, 9, 17]); });
t('один вірш', () => { const r = parseReference('Івана 3:16'); assert.deepStrictEqual([r.verseFrom, r.verseTo], [16, 16]); });
t('невідома книга', () => assert.throws(() => parseReference('Гаррі Поттер 1:1'), /Невідома книга/));

t('субтитри не довші за ліміт', () => {
  const text = 'А Давид сказав филистимлянинові: Ти йдеш на мене з мечем, і з списом, і з ратищем, а я йду на тебе в Ім’я Господа Саваота, Бога Ізраїлевих військ, якого ти зневажав. Цього дня видасть тебе Господь у мою руку!';
  const chunks = chunkText(text, 40);
  assert.ok(chunks.length >= 4);
  for (const c of chunks) assert.ok(c.length <= 46, c);
  assert.strictEqual(chunks.join(' ').replace(/\s+/g, ' '), text);
});
t('час субтитрів покриває весь голос', () => {
  const tc = timeChunks(['раз два', 'три чотири п’ять'], 0.35, 10);
  assert.ok(Math.abs(tc[0].start - 0.35) < 1e-9);
  assert.ok(Math.abs(tc[1].end - 10.35) < 1e-9);
});
t('теги в межах 500 символів', () => {
  const tags = cleanTags(Array.from({ length: 100 }, (_, i) => 'біблійна історія ' + i));
  assert.ok(tags.join(',').length < 500);
});
t('сценарій з тексту Біблії', () => {
  const verses = Array.from({ length: 40 }, (_, i) => ({ ch: 1, v: i + 1, text: `Вірш номер ${i + 1}, у якому розповідається частина історії.` }));
  const s = generateFromBible({ topic: 'Тест', reference: 'Буття 1', verses, format: 'short' });
  assert.ok(s.scenes.length >= 2 && s.scenes.length <= 8);
  assert.ok(s.scenes[0].narration.startsWith('Оповідач: Тест. Буття 1.'));
  const total = s.scenes.reduce((a, x) => a + x.narration.length, 0);
  assert.ok(total < 1300, 'Shorts має бути коротким: ' + total);
});
t('репліки за ролями', () => {
  const segs = parseLines('Оповідач: «А земля була пуста.»\n💡 Ведучий (за кадром): Слово «безодня»…\nпродовження ведучого');
  assert.deepStrictEqual(segs.map((x) => x.speaker), ['narrator', 'host']);
  assert.strictEqual(segs[0].text, 'А земля була пуста.');
  assert.ok(segs[1].text.endsWith('продовження ведучого'));
});
t('слова Бога — окремим голосом', () => {
  const segs = parseLines('Оповідач: «І сказав Бог: «Нехай буде світло». І сталося світло.»');
  assert.deepStrictEqual(segs.map((x) => [x.speaker, x.text]), [['narrator', 'І сказав Бог:'], ['god', 'Нехай буде світло.'], ['narrator', 'І сталося світло.']]);
});
t('напис з опису кадру', () => {
  assert.strictEqual(captionFromFrame('на темряві повільно проступає напис «На початку».'), 'На початку');
  assert.strictEqual(captionFromFrame('Над ними з\'являються написи «День» і «Ніч».'), 'День · Ніч');
});
t('імпорт сценарію у форматі серії', () => {
  const r = importScript([
    'Текст: Буття 1:1–2:3 · Тривалість: ~7 хв',
    'Сцена 1 · 0:00–0:12 🎭', '- Кадр: повна темрява. Ведучий запалює ліхтарик.', '- Ведучий: «Уяви…»',
    'День 1 — світло',
    'Сцена 6 · 1:25–1:45 🎬 💡', 'Кадр: світло заливає екран.', 'Оповідач: «І сказав Бог: «Нехай буде світло». І сталося світло.»',
    'Shorts з цієї серії (~45 с)', '0–3 с: ведучий здивовано',
  ].join('\n'));
  assert.strictEqual(r.reference, 'Буття 1:1-2:3');
  assert.strictEqual(r.scenes.length, 2);
  assert.ok(r.scenes[0].hostInFrame);
  assert.strictEqual(r.scenes[1].animation, 'ai_video');
  assert.ok(r.scenes[1].fact);
  assert.ok(!/День 1/.test(r.scenes[0].narration), 'заголовок розділу не має потрапити в репліки');
  assert.strictEqual(r.scenes[1].narration, 'Оповідач: І сказав Бог:\nБог: Нехай буде світло.\nОповідач: І сталося світло.');
});
console.log(`\n${n} перевірок пройдено`);
