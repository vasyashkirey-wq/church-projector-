// Перевірка рендеру без Electron: графіку малює Chromium через Playwright.
// Запуск: node tools/test-render.js [short]
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');
const ff = require('../lib/ffmpeg');
const { renderProject } = require('../lib/render');
const { generateFromBible } = require('../lib/script');

(async () => {
  const format = process.argv[2] === 'short' ? 'short' : 'long';
  const dir = path.join(process.env.TEST_OUT || require('os').tmpdir(), 'bvs-test-' + format);
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(pathToFileURL(path.join(__dirname, '..', 'src', 'graphics.html')).href);
  const graphics = (fn, opts) => page.evaluate(([f, o]) => window.G[f](o), [fn, opts]);

  const s = generateFromBible({ topic: 'Давид і Голіат', reference: '1 Самуїла 17', format,
    bibleText: 'І вийшов з филистимського табору велетень, на ім’я Голіят. Зріст його шість ліктів і п’ядь. А Давид сказав филистимлянинові: Ти йдеш на мене з мечем, і з списом, і з ратищем, а я йду на тебе в Ім’я Господа Саваота. І витяг Давид з торби камінь, і кинув із пращі. І влучив филистимлянина в чоло, і той упав на обличчя своє на землю.' });
  const scenes = [];
  for (let i = 0; i < s.scenes.length; i++) {
    const audio = path.join(dir, `a${i}.wav`);
    await ff.run(['-f', 'lavfi', '-i', `sine=frequency=${300 + i * 50}:duration=${3 + i}`, '-af', 'volume=0.2', audio]);
    scenes.push({ id: 's' + i, narration: s.scenes[i].narration, audio, image: process.env.TEST_IMG || null });
  }
  const t0 = Date.now();
  const res = await renderProject({
    project: { title: s.title, reference: '1 Самуїла 17', format, scenes, thumbnailText: s.thumbnailText },
    dir, settings: { channelName: 'Церква Прага', keepTemp: false },
    graphics, toImageUrl: require('../lib/dataurl').imageDataUrl,
    onProgress: (p, m) => process.stdout.write(`\r${p.toFixed(0)}% ${m}          `),
  });
  console.log('\n', res, ((Date.now() - t0) / 1000).toFixed(1) + 's', 'real duration', await ff.duration(res.video));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
