// Інтерфейс Біблійної Відеостудії. Без фреймворків: h() будує DOM, текст — завжди через textContent.
(function () {
  const api = window.api;
  const S = {
    page: 'home', tab: 'story', settings: null, projects: [], current: null, bibles: [], voices: null, vsVoices: null,
    running: new Set(), progress: {}, busyScenes: new Set(), channel: undefined,
  };
  const $main = document.getElementById('main');

  // ---------- утиліти ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  function fileUrl(p) {
    if (!p) return '';
    let s = p.replace(/\\/g, '/');
    if (!s.startsWith('/')) s = '/' + s;
    return 'file://' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F');
  }
  let toastTimer;
  function toast(msg, err) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast' + (err ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), err ? 9000 : 3500);
  }
  async function call(ch, ...args) {
    try { return await api.call(ch, ...args); } catch (e) { toast(e.message, true); throw e; }
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  const LABELS = {
    claude: 'Claude', bible: 'текст Біблії', openai: 'OpenAI', elevenlabs: 'ElevenLabs', system: 'системний голос',
    voicestudio: 'VoiceStudio (локально)', piper: 'Piper', none: 'без', pexels: 'Pexels (фото)',
  };
  const FREE = ['bible', 'system', 'voicestudio', 'piper', 'none', 'pexels'];

  // ---------- навігація ----------
  document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));
  document.getElementById('newLong').addEventListener('click', () => newProject('long'));
  document.getElementById('newShort').addEventListener('click', () => newProject('short'));

  function go(page) {
    if (page !== 'project') S.current = null;
    S.page = page;
    document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    draw();
    drawList();
    if (page === 'trends' && !S.trends) call('trends:state').then((t) => { S.trends = t; if (S.page === 'trends') draw(); }).catch(() => {});
  }

  async function newProject(format) {
    await flushSave();
    const p = await call('project:create', { format, length: format === 'short' ? 'short' : 'medium' });
    await refreshList();
    openProject(p.id, 'story');
  }

  async function openProject(id, tab) {
    await flushSave();
    S.current = await call('project:get', id);
    S.page = 'project';
    S.tab = tab || (S.current.scenes.length ? 'scenes' : 'story');
    document.querySelectorAll('.nav').forEach((b) => b.classList.remove('active'));
    draw();
    drawList();
  }

  async function refreshList() {
    S.projects = await call('project:list');
    drawList();
  }

  function drawList() {
    const el = document.getElementById('projectList');
    el.replaceChildren(...S.projects.map((p) => h('div', {
      class: 'pitem' + (S.current && S.current.id === p.id ? ' active' : ''), onclick: () => openProject(p.id),
    },
    h('div', { class: 't', text: p.title || 'Без назви' }),
    h('div', { class: 'm' }, h('span', { text: p.format === 'short' ? 'Shorts' : '16:9' }), p.reference ? h('span', { text: '· ' + p.reference }) : null,
      p.uploaded ? h('span', { text: '· ✅ YouTube' }) : p.rendered ? h('span', { text: '· 🎬 готове' }) : null,
      S.running.has(p.id) ? h('span', { text: '· ⏳' }) : null))));
  }

  function drawEngines() {
    const pr = S.settings.providers;
    const chip = (name, v) => h('span', { class: 'chip' + (FREE.includes(v) ? '' : ' ai') }, name + ': ', h('b', { text: LABELS[v] || v }));
    document.getElementById('engines').replaceChildren(chip('Сценарій', pr.script), chip('Голос', pr.tts), chip('Картинки', pr.images === 'none' ? 'none' : pr.images));
  }

  // ---------- збереження проєкту ----------
  let pendingSave = null;
  const saveSoon = debounce(() => flushSave(), 700);
  function touch() { pendingSave = true; saveSoon(); }
  async function flushSave() {
    if (!pendingSave || !S.current) return;
    pendingSave = null;
    try {
      const saved = await api.call('project:save', S.current);
      if (S.current && saved.id === S.current.id) {
        // оновлюємо лише службові поля, щоб не збити курсор у полях вводу
        S.current.updated = saved.updated;
      }
      const li = S.projects.find((x) => x.id === saved.id);
      if (li && (li.title !== saved.title || li.reference !== saved.reference)) { li.title = saved.title; li.reference = saved.reference; drawList(); }
    } catch (e) { toast('Не вдалося зберегти: ' + e.message, true); }
  }
  function bind(obj, key, after) {
    return (e) => {
      obj[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      touch();
      if (after) after(e);
    };
  }

  // ---------- задачі (довгі операції) ----------
  api.onProgress((p) => {
    S.progress[p.projectId] = p;
    if (S.current && S.current.id === p.projectId) drawJobBar();
  });

  async function runJob(ch, ...args) {
    const p = S.current;
    await flushSave();
    S.running.add(p.id);
    S.progress[p.id] = { pct: 0, msg: 'Починаю…' };
    draw(); drawList();
    try {
      const res = await api.call(ch, p.id, ...args);
      if (res && res.id) mergeProject(res);
      return res;
    } catch (e) {
      if (!/Скасовано/.test(e.message)) toast(e.message, true);
      await reload(p.id);
      return null;
    } finally {
      S.running.delete(p.id);
      delete S.progress[p.id];
      await refreshList();
      if (S.current && S.current.id === p.id) draw();
    }
  }

  async function reload(id) {
    if (S.current && S.current.id === id) S.current = await api.call('project:get', id);
  }
  function mergeProject(res) {
    if (S.current && S.current.id === res.id) S.current = res;
  }

  function drawJobBar() {
    const bar = document.getElementById('jobbar');
    if (!bar || !S.current) return;
    const fill = bar.querySelector('.bar > div');
    if (!fill) return; // зараз нічого не виконується
    const pr = S.progress[S.current.id];
    fill.style.width = (pr ? pr.pct : 0) + '%';
    bar.querySelector('.jobmsg').textContent = pr ? pr.msg : '';
  }

  // ---------- головна ----------
  function drawHome() {
    const pr = S.settings.providers;
    const needSetup = !S.bibles.length && pr.script === 'bible';
    return h('div', { class: 'empty' },
      h('h1', { text: 'Відео з біблійними історіями для YouTube' }),
      h('p', { text: 'Оберіть історію — програма напише сценарій, підбере картинки, озвучить, змонтує й опублікує відео.' }),
      h('div', { class: 'steps' },
        h('div', { class: 'step' }, h('b', { text: '1. Історія' }), 'Назва або посилання на уривок (наприклад, «Луки 15:11-32»).'),
        h('div', { class: 'step' }, h('b', { text: '2. Сцени' }), 'Перевірте текст диктора й картинки. Будь-що можна змінити.'),
        h('div', { class: 'step' }, h('b', { text: '3. Відео' }), 'Рендер 16:9 або Shorts 9:16: рух камери, субтитри, музика.'),
        h('div', { class: 'step' }, h('b', { text: '4. YouTube' }), 'Назва, опис, теги й обкладинка — і завантаження одним кліком.')),
      h('div', { class: 'row', style: 'justify-content:center' },
        h('button', { class: 'btn primary', onclick: () => newProject('long'), text: '＋ Нове відео 16:9' }),
        h('button', { class: 'btn', onclick: () => newProject('short'), text: '＋ Новий Shorts' }),
        h('button', { class: 'btn', onclick: () => go('settings'), text: '⚙ Налаштування' })),
      needSetup ? h('p', { class: 'hint', style: 'margin-top:24px' },
        'Порада: без ключа Claude сценарій складається з тексту Біблії. Імпортуйте переклад у налаштуваннях або вставляйте текст уривку вручну.') : null);
  }

  // ---------- проєкт ----------
  function drawProject() {
    const p = S.current;
    const running = S.running.has(p.id);
    const tabs = [
      ['story', 'Історія', !!p.scenes.length],
      ['scenes', 'Сцени', p.scenes.length && p.scenes.every((s) => s.audio && s.audioText === s.narration.trim())],
      ['video', 'Відео', !!(p.render && p.render.video)],
      ['review', 'Оцінка', !!(p.reviews && (p.reviews.script || p.reviews.video))],
      ['youtube', 'YouTube', !!(p.upload && p.upload.url)],
    ];
    const body = { story: drawStory, scenes: drawScenes, video: drawVideo, review: drawReview, youtube: drawYoutube }[S.tab](p, running);
    return h('div', {},
      h('div', { class: 'phead' },
        h('div', { class: 'grow' },
          h('input', { type: 'text', class: 'titleInput', value: p.title, placeholder: 'Назва історії', oninput: bind(p, 'title') }),
          h('div', { class: 'hint', text: (p.format === 'short' ? 'YouTube Shorts · 9:16 · до 60 с' : 'Відео 16:9') + (p.reference ? ' · ' + p.reference : '') })),
        h('button', { class: 'btn', onclick: () => call('project:openFolder', p.id), text: '📁 Папка' }),
        p.format === 'long' ? h('button', { class: 'btn', disabled: running, onclick: makeShort, text: '📱 Зробити Shorts' }) : null,
        h('button', { class: 'btn danger', disabled: running, onclick: deleteProject, text: 'Видалити' })),
      h('div', { class: 'tabs' }, tabs.map(([id, name, done], i) => h('button', {
        class: 'tab' + (S.tab === id ? ' active' : '') + (done ? ' done' : ''), onclick: async () => { await flushSave(); S.tab = id; draw(); },
      }, h('span', { class: 'n', text: done ? '✓' : String(i + 1) }), name))),
      body,
      h('div', { class: 'jobbar', id: 'jobbar' },
        running
          ? [h('div', { class: 'jobmsg' }), h('div', { class: 'bar' }, h('div')), h('button', { class: 'btn', onclick: () => api.call('job:cancel', p.id), text: 'Скасувати' })]
          : [
            h('div', { class: 'jobmsg', text: nextHint(p) }),
            h('div', { style: 'flex:1' }),
            h('button', { class: 'btn primary', onclick: () => doAll(false), title: 'Сценарій (якщо немає) → картинки → озвучка → рендер', text: '⚡ Зробити відео' }),
          ]));
  }

  function nextHint(p) {
    if (!p.scenes.length) return 'Заповніть історію і натисніть «Зробити відео» — або пройдіть кроки по черзі.';
    if (!(p.render && p.render.video)) return 'Сцени готові до перевірки. «Зробити відео» додасть відсутні картинки й озвучку та змонтує відео.';
    if (!(p.upload && p.upload.url)) return 'Відео готове. Перевірте його і завантажте на YouTube.';
    return 'Опубліковано: ' + p.upload.url;
  }

  async function doAll(upload) {
    const p = S.current;
    if (!p.scenes.length && !p.title && !p.topic && !p.reference && !p.bibleText) { S.tab = 'story'; draw(); toast('Спершу вкажіть історію: назву або посилання на уривок.', true); return; }
    const res = await runJob('job:all', { upload });
    if (res) { S.tab = 'video'; draw(); toast('Відео готове!'); }
  }

  async function makeShort() {
    await flushSave();
    const p = await call('project:makeShort', S.current.id);
    await refreshList();
    await openProject(p.id, 'story');
    toast('Створено Shorts-проєкт. Натисніть «Згенерувати сценарій» або «Зробити відео».');
  }

  async function deleteProject() {
    if (!confirm('Видалити проєкт «' + (S.current.title || 'Без назви') + '» разом з усіма файлами?')) return;
    await call('project:delete', S.current.id);
    S.current = null;
    await refreshList();
    go('home');
  }

  // ----- крок 1: історія -----
  function drawStory(p, running) {
    const pr = S.settings.providers;
    const bibleSel = h('select', { onchange: bind(p, 'bibleId') },
      h('option', { value: '', text: S.bibles.length ? '— не використовувати —' : '— немає імпортованих перекладів —' }),
      S.bibles.map((b) => h('option', { value: b.id, text: b.name, selected: b.id === p.bibleId })));
    const ta = h('textarea', { rows: 8, value: p.bibleText, placeholder: 'Необов’язково: вставте текст уривку. Якщо обрано переклад і посилання — можна підтягнути автоматично.', oninput: bind(p, 'bibleText') });
    const lenSel = p.format === 'short'
      ? h('select', { disabled: true }, h('option', { text: 'Shorts: до 60 секунд' }))
      : h('select', { onchange: bind(p, 'length') },
        [['medium', '3–5 хвилин'], ['long', '6–9 хвилин'], ['xl', '10–14 хвилин']].map(([v, t]) => h('option', { value: v, text: t, selected: p.length === v })));
    return h('div', {},
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('label', { class: 'f' }, 'Історія (про що відео)', h('input', { type: 'text', value: p.topic, placeholder: 'Напр.: Давид і Голіат; Притча про блудного сина', oninput: (e) => {
            // Назва повторює тему, доки користувач не змінив її сам
            if (!p.title || p.title === p.topic) { p.title = e.target.value; const ti = document.querySelector('.titleInput'); if (ti) ti.value = p.title; }
            p.topic = e.target.value; touch();
          } })),
          h('label', { class: 'f' }, 'Посилання на уривок', h('input', { type: 'text', value: p.reference, placeholder: 'Напр.: 1 Самуїла 17:1-50', oninput: bind(p, 'reference') }))),
        h('div', { class: 'row', style: 'margin-top:12px' },
          h('label', { class: 'f' }, 'Переклад Біблії', bibleSel),
          h('button', { class: 'btn', onclick: () => fetchPassage(ta), text: '📖 Підтягнути текст' }),
          h('button', { class: 'btn ghost', onclick: () => go('settings'), text: 'Імпортувати переклад…' })),
        h('label', { class: 'f', style: 'margin-top:12px' }, 'Текст уривку', ta)),
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('label', { class: 'f' }, 'Для кого', h('select', { onchange: bind(p, 'audience') },
            [['family', 'Сімейний перегляд'], ['adults', 'Дорослі'], ['kids', 'Діти 6–10 років']].map(([v, t]) => h('option', { value: v, text: t, selected: p.audience === v })))),
          h('label', { class: 'f' }, 'Тривалість', lenSel),
          h('label', { class: 'f' }, 'Формат', h('select', { onchange: (e) => { p.format = e.target.value; if (p.format === 'short') p.length = 'short'; else if (p.length === 'short') p.length = 'medium'; touch(); draw(); } },
            h('option', { value: 'long', text: 'Відео 16:9', selected: p.format !== 'short' }), h('option', { value: 'short', text: 'Shorts 9:16', selected: p.format === 'short' })))),
        pr.script === 'claude' ? h('label', { class: 'f', style: 'margin-top:12px' }, 'Побажання до сценарію (необов’язково)',
          h('textarea', { rows: 2, value: p.extra, placeholder: 'Напр.: наприкінці коротко застосування для сучасного життя; більше уваги до віри Давида', oninput: bind(p, 'extra') })) : null),
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('label', { class: 'f' }, 'Ведучий серії', h('select', { onchange: bind(p, 'hostId') },
            h('option', { value: '', text: 'Без ведучого (лише оповідач)' }),
            (S.settings.hosts || []).map((x) => h('option', { value: x.id, text: x.name, selected: p.hostId === x.id })))),
          h('label', { class: 'f' }, 'Стиль картинок', h('select', { onchange: bind(p, 'imageStyle') },
            h('option', { value: '', text: 'Стиль каналу (з налаштувань)' }),
            Object.entries(S.info.imageStyles).map(([k, v]) => h('option', { value: k, text: v.name, selected: p.imageStyle === k })))),
          h('label', { class: 'f' }, 'Тон оповіді', h('select', { onchange: bind(p, 'tone') },
            Object.entries(S.info.tones).map(([k, v]) => h('option', { value: k, text: v, selected: (p.tone || 'classic') === k })))),
          h('label', { class: 'f' }, 'Джерело пояснень (для цікавинок 💡)', h('input', { type: 'text', value: p.commentaryName, placeholder: 'Напр.: Кейль-Деліч, Т1, «Створення світу»', oninput: bind(p, 'commentaryName') }))),
        pr.script === 'claude' ? h('label', { class: 'f', style: 'margin-top:12px' }, 'Текст коментаря (вставте свій переклад; Claude візьме з нього цікавинки і не вигадуватиме інших)',
          h('textarea', { rows: 5, value: p.commentary, placeholder: 'Необов’язково', oninput: bind(p, 'commentary') })) : null),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', disabled: running, onclick: genScript, text: p.scenes.length ? '↻ Згенерувати сценарій заново' : '✍ Згенерувати сценарій' }),
        h('span', { class: 'hint', text: pr.script === 'claude' ? 'Сценарій напише Claude на основі уривку.' : 'Без ключа Claude: сцени складаються з самого тексту Біблії (диктор читає Писання).' })),
      h('h2', { text: 'Або вставте готовий сценарій' }),
      drawImport(p, running));
  }

  function drawImport(p, running) {
    const ta = h('textarea', { rows: 8, placeholder: 'Скопіюйте сценарій з документа, напр.:\n\nСцена 1 · 0:00–0:12 🎭\nКадр: повна темрява. Ведучий запалює ліхтарик.\nВедучий: «Уяви: немає ні неба, ні землі…»\n\nСцена 2 🎬 💡\nКадр: на темряві проступає напис «На початку».\nОповідач: «…»' });
    return h('div', { class: 'card' }, ta,
      h('div', { class: 'row', style: 'margin-top:10px;align-items:center' },
        h('button', { class: 'btn', disabled: running, onclick: async () => {
          if (!ta.value.trim()) { toast('Вставте текст сценарію.', true); return; }
          if (p.scenes.length && !confirm('Поточні сцени буде замінено. Продовжити?')) return;
          await flushSave();
          S.current = await call('project:importScript', p.id, ta.value);
          await refreshList();
          S.tab = 'scenes'; draw();
          toast(`Імпортовано сцен: ${S.current.scenes.length}`);
        }, text: '📋 Імпортувати сценарій' }),
        h('span', { class: 'hint', text: 'Розпізнає «Сцена N», «Кадр:», репліки «Оповідач:», «Ведучий:», «Бог:», позначки 🎭 🎬 💡 і написи «…» з опису кадру. Слова Бога в репліках оповідача («І сказав Бог: «…»») озвучуються окремим голосом.' })));
  }

  async function fetchPassage(ta) {
    const p = S.current;
    if (!p.bibleId) { toast('Оберіть переклад (або імпортуйте його в налаштуваннях).', true); return; }
    if (!p.reference) { toast('Вкажіть посилання, напр. «Луки 15:11-32».', true); return; }
    const r = await call('bible:passage', p.bibleId, p.reference);
    p.bibleText = r.text;
    ta.value = r.text;
    touch();
    toast(`Підтягнуто ${r.verses.length} віршів: ${r.label}`);
  }

  async function genScript() {
    const p = S.current;
    if (!p.topic && !p.reference && !p.bibleText && !p.title) { toast('Вкажіть історію або посилання на уривок.', true); return; }
    if (p.scenes.length && !confirm('Поточні сцени, картинки й озвучку буде замінено. Продовжити?')) return;
    const res = await runJob('job:script');
    if (res) { S.tab = 'scenes'; draw(); }
  }

  // ----- крок 2: сцени -----
  function drawScenes(p, running) {
    if (!p.scenes.length) {
      return h('div', { class: 'card' }, h('p', { text: 'Сцен ще немає.' }),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => { S.tab = 'story'; draw(); }, text: '← До історії' }),
          h('button', { class: 'btn', onclick: addScene, text: '＋ Додати сцену вручну' })));
    }
    const pr = S.settings.providers;
    const words = p.scenes.reduce((a, s) => a + plain(s.narration).split(/\s+/).filter(Boolean).length, 0);
    const mins = words / 130;
    return h('div', {},
      h('div', { class: 'row', style: 'margin-bottom:14px' },
        h('button', { class: 'btn', disabled: running || pr.images === 'none', onclick: () => runJob('job:images', false), text: '🎨 Картинки для всіх без картинки' }),
        h('button', { class: 'btn', disabled: running, onclick: () => runJob('job:voice', false), text: '🔊 Озвучити нові й змінені' }),
        h('div', { style: 'flex:1' }),
        h('span', { class: 'hint', text: `${p.scenes.length} сцен · ~${words} слів · ≈ ${mins < 1 ? Math.round(mins * 60) + ' с' : mins.toFixed(1) + ' хв'}` })),
      pr.images === 'none' ? h('p', { class: 'hint', text: 'Картинки: ключів OpenAI/Pexels немає — додайте власні картинки або залиште фон за замовчуванням.' }) : null,
      h('div', { class: 'scenes' }, p.scenes.map((s, i) => drawScene(p, s, i, running))),
      h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'btn', disabled: running, onclick: addScene, text: '＋ Додати сцену' })));
  }

  function plain(t) { return String(t || '').replace(/^[ \t]*(?:💡\s*)?(Оповідач|Ведучий|Ведуча|Бог|Диктор)[^:\n]{0,20}:/gim, ''); }

  function drawScene(p, s, i, running) {
    const busy = S.busyScenes.has(s.id);
    const audioOk = s.audio && s.audioText === s.narration.trim();
    const status = h('span', { class: 'status ' + (audioOk ? 'ok' : s.audio ? 'warn' : ''), text: audioOk ? '✓ озвучено' : s.audio ? 'текст змінено — переозвучте' : 'не озвучено' });
    const pr = S.settings.providers;
    const lock = running || busy;
    return h('div', { class: 'scene' + (p.format === 'short' ? ' short' : '') },
      h('div', { class: 'scol' },
        h('div', { class: 'thumb' },
          s.video ? h('video', { src: fileUrl(s.video), muted: true, loop: true, preload: 'metadata', onmouseenter: (e) => e.target.play(), onmouseleave: (e) => e.target.pause(), style: 'width:100%;height:100%;object-fit:cover' })
            : s.image ? h('img', { src: fileUrl(s.image), alt: '' }) : h('span', { text: s.animation === 'ai_video' ? '🎬 Тут має бути AI-відео (додайте кліп з Canva) або картинка' : 'Без картинки — буде фон' }),
          h('span', { class: 'num', text: String(i + 1) }),
          busy ? h('div', { class: 'busy', text: '⏳' }) : null),
        h('div', { class: 'imgbtns' },
          h('button', { class: 'btn small', disabled: lock || pr.images === 'none', onclick: () => sceneOp('scene:image', s), text: s.image ? '↻ Інша' : '🎨 Згенерувати' }),
          h('button', { class: 'btn small', disabled: lock, onclick: () => pickImage(s), text: '📁 Своя' }),
          s.image ? h('button', { class: 'btn small ghost', disabled: lock, onclick: () => clearImage(s), title: 'Прибрати картинку', text: '✕' }) : null),
        h('div', { class: 'imgbtns' },
          h('button', { class: 'btn small' + (s.animation === 'ai_video' && !s.video ? ' primary' : ''), disabled: lock, onclick: () => pickVideo(s), title: 'Кліп замість картинки (напр. AI-відео з Canva)', text: s.video ? '🎞 Інший кліп' : '🎞 Своє відео' }),
          S.settings && S.settings.has_pexelsKey ? h('button', { class: 'btn small', disabled: lock, onclick: () => sceneOp('scene:pexelsVideo', s), title: 'Безкоштовний відеокліп з Pexels за ключовими словами сцени', text: s.videoSource === 'pexels' ? '↻ Pexels' : '🔎 Кліп Pexels' }) : null,
          s.video ? h('button', { class: 'btn small ghost', disabled: lock, onclick: () => clearVideo(s), title: 'Прибрати кліп', text: '✕' }) : null),
        (s.video ? s.videoCredit : s.imageCredit) ? h('div', { class: 'hint', text: s.video ? s.videoCredit : s.imageCredit }) : null),
      h('div', { class: 'sbody' },
        h('div', { class: 'row', style: 'gap:8px;align-items:center' },
          h('select', { class: 'small', disabled: running, onchange: bind(s, 'animation', () => draw()), style: 'width:auto' },
            h('option', { value: 'puppet', text: '🎭 Лялькова 2D', selected: s.animation !== 'ai_video' }),
            h('option', { value: 'ai_video', text: '🎬 AI-відео', selected: s.animation === 'ai_video' })),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.fact, disabled: running, onchange: bind(s, 'fact') }), '💡 цікавинка'),
          p.hostId ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.hostInFrame, disabled: running, onchange: bind(s, 'hostInFrame') }), 'ведучий у кадрі') : null,
          h('input', { type: 'text', value: s.caption || '', disabled: running, placeholder: 'Напис на екрані (необов’язково)', oninput: bind(s, 'caption'), style: 'flex:1;min-width:160px' })),
        h('label', { class: 'f' }, 'Кадр', h('textarea', { rows: 2, value: s.frame || '', disabled: running, placeholder: 'Що бачить глядач: місце, дія, світло, що робить ведучий', oninput: bind(s, 'frame'), style: 'min-height:48px' })),
        h('textarea', { class: 'narr', value: s.narration, disabled: running, placeholder: 'Оповідач: …\nВедучий: …\nБог: …', oninput: bind(s, 'narration', () => { status.className = 'status warn'; status.textContent = s.audio ? 'текст змінено — переозвучте' : 'не озвучено'; }) }),
        h('details', {}, h('summary', { text: 'Опис картинки для генерації (якщо порожньо — береться «Кадр»)' }),
          h('textarea', { value: s.imagePrompt, disabled: running, placeholder: 'Що на картинці (краще англійською). Стиль каналу додається автоматично.', oninput: bind(s, 'imagePrompt') }),
          h('input', { type: 'text', value: s.imageQuery || '', disabled: running, placeholder: 'Ключові слова для пошуку фото/відео на Pexels (англійською)', oninput: bind(s, 'imageQuery'), style: 'margin-top:6px' })),
        h('div', { class: 'sactions' },
          h('button', { class: 'btn small', disabled: lock || !s.narration.trim(), onclick: () => sceneOp('scene:voice', s), text: '🔊 Озвучити' }),
          s.audio ? h('audio', { controls: true, preload: 'none', src: fileUrl(s.audio) }) : null,
          status,
          h('span', { class: 'sp' }),
          h('button', { class: 'btn small ghost', disabled: lock || i === 0, onclick: () => moveScene(i, -1), title: 'Вище', text: '↑' }),
          h('button', { class: 'btn small ghost', disabled: lock || i === p.scenes.length - 1, onclick: () => moveScene(i, 1), title: 'Нижче', text: '↓' }),
          h('button', { class: 'btn small ghost', disabled: lock, onclick: () => insertScene(i + 1), title: 'Нова сцена після цієї', text: '＋' }),
          h('button', { class: 'btn small ghost danger', disabled: lock, onclick: () => removeScene(i), title: 'Видалити сцену', text: '🗑' }))));
  }

  async function sceneOp(ch, s) {
    const p = S.current;
    await flushSave();
    S.busyScenes.add(s.id);
    draw();
    try { mergeProject(await api.call(ch, p.id, s.id)); } catch (e) { toast(e.message, true); } finally { S.busyScenes.delete(s.id); if (S.current && S.current.id === p.id) draw(); }
  }
  async function pickImage(s) { await flushSave(); mergeProject(await call('scene:pickImage', S.current.id, s.id)); draw(); }
  async function pickVideo(s) { await flushSave(); mergeProject(await call('scene:pickVideo', S.current.id, s.id)); draw(); }
  async function clearVideo(s) { await flushSave(); mergeProject(await call('scene:clearVideo', S.current.id, s.id)); draw(); }
  async function clearImage(s) { await flushSave(); mergeProject(await call('scene:clearImage', S.current.id, s.id)); draw(); }
  async function addScene() { insertScene(S.current.scenes.length); }
  async function insertScene(at) {
    const s = await call('scene:new');
    S.current.scenes.splice(at, 0, s);
    touch(); await flushSave(); S.tab = 'scenes'; draw();
  }
  async function moveScene(i, d) {
    const a = S.current.scenes;
    [a[i], a[i + d]] = [a[i + d], a[i]];
    touch(); await flushSave(); draw();
  }
  async function removeScene(i) {
    if (!confirm('Видалити сцену ' + (i + 1) + '?')) return;
    S.current.scenes.splice(i, 1);
    touch(); await flushSave(); draw();
  }

  // ----- крок 3: відео -----
  function drawVideo(p, running) {
    const r = p.render;
    const has = r && r.video;
    const st = S.settings;
    return h('div', {},
      h('div', { class: 'row', style: 'margin-bottom:14px' },
        h('button', { class: 'btn primary', disabled: running || !p.scenes.length, onclick: async () => { const x = await runJob('job:render'); if (x) toast('Відео готове!'); }, text: has ? '↻ Перерендерити' : '🎬 Зібрати відео' }),
        has ? h('button', { class: 'btn', onclick: () => call('file:show', p.id, r.video), text: 'Показати файл' }) : null,
        h('div', { style: 'flex:1' }),
        h('span', { class: 'hint', text: `Музика: ${st.musicPath ? st.musicPath.split(/[\\/]/).pop() : 'немає'} · Субтитри: ${st.subtitles ? 'так' : 'ні'} · Заставки: ${st.intro ? 'так' : 'ні'}` }),
        h('button', { class: 'btn small ghost', onclick: () => go('settings'), text: 'змінити' })),
      has ? h('div', { class: 'preview' + (p.format === 'short' ? ' short' : '') },
        h('video', { controls: true, src: fileUrl(r.video) + '?t=' + (r.at || 0), poster: r.thumbnail ? fileUrl(r.thumbnail) + '?t=' + (r.thumbAt || r.at || 0) : null }),
        h('div', {},
          h('div', { class: 'card' },
            h('div', { class: 'hint', text: `Тривалість: ${fmtDur(r.duration)}` }),
            h('div', { class: 'hint', text: 'Субтитри також збережено окремим файлом .srt — їх можна додати на YouTube.' })),
          r.thumbnail ? h('div', { class: 'card' },
            h('div', { class: 'hint', style: 'margin-bottom:8px', text: 'Обкладинка' }),
            h('img', { class: 'thumbImg', src: fileUrl(r.thumbnail) + '?t=' + (r.thumbAt || r.at || 0) }),
            h('label', { class: 'f', style: 'margin-top:10px' }, 'Текст на обкладинці', h('input', { type: 'text', value: p.thumbnailText, oninput: bind(p, 'thumbnailText') })),
            p.scenes.some((s) => s.image) ? h('label', { class: 'f', style: 'margin-top:8px' }, 'Картинка з сцени', h('select', { onchange: bind(p, 'thumbnailSceneId') },
              p.scenes.map((s, i) => (s.image ? h('option', { value: s.id, text: 'Сцена ' + (i + 1), selected: p.thumbnailSceneId === s.id }) : null)))) : null,
            h('button', { class: 'btn small', style: 'margin-top:8px', disabled: running, onclick: () => runJob('job:thumbnail'), text: '↻ Оновити обкладинку' })) : null))
        : h('div', { class: 'card' }, h('p', { text: 'Відео ще не зібране.' }),
          h('p', { class: 'hint', text: 'Сцени без озвучки буде озвучено автоматично. Рендер займає приблизно стільки ж часу, скільки триває відео.' })));
  }
  // ----- Оцінка агентами -----
  function scoreBars(scores) {
    return h('div', { class: 'scores' }, (scores || []).map((x) => h('div', { class: 'score' },
      h('div', { class: 'sname', text: x.criterion }),
      h('div', { class: 'sbar' }, h('div', { style: `width:${Math.max(0, Math.min(10, x.score)) * 10}%`, class: x.score >= 8 ? 'good' : x.score >= 5 ? 'mid' : 'bad' })),
      h('div', { class: 'snum', text: String(x.score) }),
      h('div', { class: 'hint scomm', text: x.comment }))));
  }
  function reviewHead(r, title) {
    return h('div', { class: 'rhead' }, h('div', { class: 'big' + (r.overall >= 8 ? ' good' : r.overall >= 5 ? ' mid' : ' bad'), text: `${r.overall}/10` }),
      h('div', {}, h('b', { text: title }), h('div', { text: r.verdict }), h('div', { class: 'hint', text: 'Оцінено ' + new Date(r.at).toLocaleString('uk') })));
  }
  function drawReview(p, running) {
    const st = S.settings;
    const rs = p.reviews && p.reviews.script;
    const rv = p.reviews && p.reviews.video;
    const hasVideo = !!(p.render && p.render.video);
    const noKey = !st.has_anthropicKey;
    return h('div', {},
      noKey ? h('div', { class: 'card warn', text: 'Агентам потрібен ключ Claude (Налаштування → Ключі AI-сервісів).' }) : null,
      h('div', { class: 'row', style: 'margin-bottom:14px' },
        h('button', { class: 'btn primary', disabled: running || noKey || !p.scenes.length, onclick: async () => { if (await runJob('agent:script')) toast('Сценарій оцінено'); }, text: rs ? '↻ Оцінити сценарій ще раз' : '📝 Оцінити сценарій' }),
        h('button', { class: 'btn primary', disabled: running || noKey || !hasVideo, title: hasVideo ? '' : 'Спершу змонтуйте відео', onclick: async () => { if (await runJob('agent:video')) toast('Відео оцінено'); }, text: rv ? '↻ Оцінити відео ще раз' : '🎬 Оцінити відео' }),
        h('span', { class: 'hint', text: 'Агенти на Claude: критик сценарію (хук, вірність Писанню, утримання, упаковка) і режисер, що дивиться кадри готового відео.' })),
      rs ? h('div', { class: 'card' },
        reviewHead(rs, 'Сценарій'),
        scoreBars(rs.scores),
        rs.strengths.length ? h('div', {}, h('h3', { text: 'Що вже добре' }), h('ul', {}, rs.strengths.map((x) => h('li', { text: x })))) : null,
        rs.scene_fixes.length ? h('h3', { text: 'Правки по сценах' }) : null,
        rs.scene_fixes.map((f, i) => {
          const done = (rs.applied || []).includes(i);
          const can = (f.new_narration && f.new_narration.trim()) || (f.new_frame && f.new_frame.trim());
          return h('div', { class: 'fix' + (done ? ' done' : '') },
            h('div', { class: 'row', style: 'align-items:center;gap:8px' }, h('b', { text: `Сцена ${f.scene}` }), h('span', { text: f.problem }), h('div', { style: 'flex:1' }),
              can ? h('button', { class: 'btn small' + (done ? ' ghost' : ''), disabled: running || done, onclick: async () => { await flushSave(); mergeProject(await call('agent:applyFix', p.id, i)); draw(); toast(`Сцену ${f.scene} оновлено — переозвучте її`); }, text: done ? '✓ застосовано' : 'Застосувати' }) : null),
            h('div', { class: 'hint', text: f.suggestion }),
            f.new_narration ? h('pre', { class: 'newtext', text: f.new_narration }) : null,
            f.new_frame ? h('div', { class: 'hint', text: 'Новий кадр: ' + f.new_frame }) : null);
        }),
        rs.title_ideas.length ? h('div', {}, h('h3', { text: 'Ідеї назви' }), h('ul', {}, rs.title_ideas.map((x) => h('li', {}, x, ' ', h('button', { class: 'btn small ghost', onclick: () => { p.youtube.title = x; saveSoon(); toast('Назву для YouTube змінено'); }, text: 'взяти' }))))) : null,
        rs.thumbnail_ideas.length ? h('div', {}, h('h3', { text: 'Ідеї обкладинки' }), h('ul', {}, rs.thumbnail_ideas.map((x) => h('li', { text: x })))) : null) : null,
      rv ? h('div', { class: 'card' },
        reviewHead(rv, 'Готове відео'),
        scoreBars(rv.scores),
        rv.issues.length ? h('h3', { text: 'Що виправити' }) : null,
        h('ul', {}, rv.issues.map((x) => h('li', {}, h('b', { text: (x.scene ? `Сцена ${x.scene}` : x.frame === 0 ? 'Обкладинка' : `Кадр ${x.frame}`) + ': ' }), x.problem, h('div', { class: 'hint', text: '→ ' + x.fix })))),
        h('h3', { text: 'Стиль каналу' }),
        h('div', { text: rv.style.reason }),
        rv.style.change_recommended && rv.style.new_style_prompt ? h('div', {},
          h('pre', { class: 'newtext', text: rv.style.new_style_prompt }),
          h('button', { class: 'btn small', onclick: () => applyStyle({ prompt: rv.style.new_style_prompt }), text: 'Зробити це стилем каналу' })) : null) : null,
      !rs && !rv ? h('div', { class: 'card hint', text: 'Тут з’являться оцінки. Сценарій можна оцінити ще до картинок і озвучки — так дешевше виправляти.' }) : null);
  }
  async function applyStyle(x) {
    if (!confirm('Замінити стиль каналу (паспорт стилю в налаштуваннях)? Нові картинки генеруватимуться в новому стилі.')) return;
    S.settings = await call('style:apply', x);
    drawEngines();
    toast('Стиль каналу оновлено');
  }

  // ----- Аналітика YouTube -----
  function drawTrends() {
    const st = S.settings;
    const T = S.trends || {};
    const q = T.query || { query: 'біблійні історії', days: 90, language: 'uk', duration: 'any', max: 30 };
    const busy = S.trendsBusy;
    const canYt = st.has_youtubeTokens || st.has_youtubeApiKey;
    const run = async (ch, arg, okMsg) => {
      S.trendsBusy = ch; draw();
      try { S.trends = await call(ch, arg); if (okMsg) toast(okMsg); } catch (e) { /* toast вже показано */ } finally { S.trendsBusy = null; draw(); }
    };
    const inp = (k, ph) => h('input', { type: 'text', value: q[k], placeholder: ph, oninput: (e) => { q[k] = e.target.value; T.query = q; S.trends = T; } });
    const sel = (k, opts) => h('select', { onchange: (e) => { q[k] = e.target.value; T.query = q; S.trends = T; } }, opts.map(([v, t]) => h('option', { value: v, text: t, selected: String(q[k]) === String(v) })));
    const vrow = (v, i, mine) => h('tr', {},
      h('td', { text: String(i + 1) }),
      h('td', {}, v.thumbnail ? h('img', { src: v.thumbnail, class: 'vthumb', loading: 'lazy' }) : null),
      h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('open:external', v.url); }, text: v.title }), h('div', { class: 'hint', text: `${v.channel} · ${fmtDur(v.durationSec)} · ${v.ageDays} дн. тому` })),
      h('td', { class: 'num', text: v.views.toLocaleString('uk') }),
      h('td', { class: 'num', text: v.viewsPerDay.toLocaleString('uk') }),
      h('td', { class: 'num', text: mine ? '' : v.subs.toLocaleString('uk') }),
      h('td', { class: 'num' }, h('b', { class: (mine ? v.vsMedian : v.outlier) >= 3 ? 'hot' : '', text: 'x' + (mine ? v.vsMedian : v.outlier) })),
      h('td', { class: 'num', text: v.engagement + '%' }));
    const table = (list, mine) => h('table', { class: 'vids' },
      h('tr', {}, ['#', '', 'Відео', 'Перегляди', 'За день', mine ? '' : 'Підписники', mine ? 'x медіани' : 'x підписників', 'Лайки+коментарі'].map((t) => h('th', { text: t }))),
      list.map((v, i) => vrow(v, i, mine)));
    const R = T.report;
    return h('div', {},
      h('h1', { text: 'Аналітика YouTube' }),
      h('p', { class: 'sub', text: 'Знаходить відео, що «залітають» у ніші (переглядів у рази більше, ніж підписників у каналу), порівнює з вашим каналом, а агент Claude пояснює чому і що змінити — аж до стилю анімації.' }),
      !canYt ? h('div', { class: 'card warn' }, 'Підключіть канал YouTube або додайте API-ключ YouTube у ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); go('settings'); }, text: 'налаштуваннях' }), '.') : null,
      h('div', { class: 'card' }, h('div', { class: 'row' },
        h('label', { class: 'f', style: 'flex:2' }, 'Що шукати', inp('query', 'біблійні історії, Давид і Голіаф, bible stories animation…')),
        h('label', { class: 'f' }, 'За період', sel('days', [[30, '30 днів'], [90, '3 місяці'], [365, 'рік'], [1825, '5 років']])),
        h('label', { class: 'f' }, 'Тривалість', sel('duration', [['any', 'будь-яка'], ['short', 'Shorts / до 4 хв'], ['medium', '4–20 хв'], ['long', 'понад 20 хв']])),
        h('label', { class: 'f' }, 'Мова', sel('language', [['uk', 'українська'], ['ru', 'російська'], ['en', 'англійська'], ['cs', 'чеська']]))),
        h('div', { class: 'row', style: 'margin-top:10px' },
          h('button', { class: 'btn primary', disabled: !!busy || !canYt, onclick: () => run('trends:search', { ...q, days: +q.days }), text: busy === 'trends:search' ? '⏳ Шукаю…' : '🔎 Знайти відео' }),
          h('button', { class: 'btn', disabled: !!busy || !st.has_youtubeTokens, title: st.has_youtubeTokens ? '' : 'Потрібен підключений канал', onclick: () => run('trends:mine', null), text: busy === 'trends:mine' ? '⏳…' : '📺 Мій канал' }),
          h('button', { class: 'btn primary', disabled: !!busy || !st.has_anthropicKey || !(T.videos && T.videos.length), onclick: () => run('trends:analyze', null, 'Аналіз готовий'), text: busy === 'trends:analyze' ? '⏳ Агент аналізує…' : '🤖 Аналіз агентом' }),
          h('span', { class: 'hint', text: 'Один пошук ≈ 100 з 10 000 безкоштовних денних одиниць YouTube API.' }))),
      R ? h('div', { class: 'card report' },
        h('h2', { text: 'Що працює зараз' }), h('p', { text: R.summary }),
        h('h3', { text: 'Закономірності' }), h('ul', {}, R.patterns.map((x) => h('li', {}, h('b', { text: x.pattern }), h('div', { class: 'hint', text: x.evidence })))),
        h('div', { class: 'grid2' },
          h('div', {}, h('h3', { text: 'Формули назв' }), h('ul', {}, R.title_formulas.map((x) => h('li', { text: x })))),
          h('div', {}, h('h3', { text: 'Обкладинки' }), h('p', { text: R.thumbnail_style }), h('h3', { text: 'Тривалість' }), h('p', { text: R.ideal_length }))),
        h('h3', { text: 'Стиль анімації' }), h('p', { text: R.animation_style.recommendation }),
        R.animation_style.preset !== 'keep' ? h('div', {},
          R.animation_style.preset === 'custom' ? h('pre', { class: 'newtext', text: R.animation_style.custom_prompt }) : h('p', { class: 'hint', text: 'Рекомендований готовий стиль: ' + ((S.info.imageStyles[R.animation_style.preset] || {}).name || R.animation_style.preset) }),
          h('button', { class: 'btn small', onclick: () => applyStyle(R.animation_style.preset === 'custom' ? { prompt: R.animation_style.custom_prompt } : { preset: R.animation_style.preset }), text: 'Зробити це стилем каналу' })) : h('p', { class: 'hint', text: 'Агент радить лишити поточний стиль.' }),
        h('h3', { text: 'Для вашого каналу' }), h('p', { text: R.for_my_channel }),
        h('h3', { text: 'Ідеї відео' }),
        h('div', { class: 'ideas' }, R.video_ideas.map((x) => h('div', { class: 'idea' },
          h('b', { text: x.title }), h('div', { class: 'hint', text: `${x.bible_reference} · ${x.format === 'short' ? 'Shorts' : '16:9'}` }),
          h('div', { text: 'Хук: ' + x.hook }), h('div', { class: 'hint', text: x.why }),
          h('button', { class: 'btn small', style: 'margin-top:6px', onclick: () => ideaProject(x), text: '＋ Створити проєкт' })))),
        h('div', { class: 'hint', text: 'Аналіз від ' + new Date(R.at).toLocaleString('uk') })) : null,
      T.mine ? h('div', { class: 'card' }, h('h2', { text: `Мій канал: ${T.mine.channel.title}` }),
        h('p', { class: 'hint', text: `${T.mine.channel.subs.toLocaleString('uk')} підписників · медіана ${Math.round(T.mine.channel.medianViews).toLocaleString('uk')} переглядів · x — у скільки разів відео краще за вашу медіану` }),
        table(T.mine.videos.slice(0, 20), true)) : null,
      T.videos && T.videos.length ? h('div', { class: 'card' }, h('h2', { text: `Ніша: «${(T.query || {}).query}» — ${T.videos.length} відео` }),
        h('p', { class: 'hint', text: 'Відсортовано за «залітанням»: x — переглядів на одного підписника каналу. x3 і більше — відео вийшло далеко за межі своєї аудиторії.' }),
        table(T.videos, false)) : null);
  }
  async function ideaProject(x) {
    const p = await call('project:create', { format: x.format === 'short' ? 'short' : 'long', length: x.format === 'short' ? 'short' : 'medium', title: x.title, topic: x.title + '. Хук: ' + x.hook, reference: x.bible_reference });
    await refreshList();
    await openProject(p.id, 'story');
    toast('Проєкт створено — перевірте історію і натисніть «Зробити відео»');
  }

  function fmtDur(s) { s = Math.round(s || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  // ----- крок 4: YouTube -----
  function drawYoutube(p, running) {
    const y = p.youtube;
    const st = S.settings;
    const ready = p.render && p.render.video;
    const tagsStr = (y.tags || []).join(', ');
    const titleCount = h('div', { class: 'counter' });
    const updCount = () => { titleCount.textContent = (y.title || '').length + '/100'; titleCount.className = 'counter' + ((y.title || '').length > 100 ? ' bad' : ''); };
    updCount();
    const connected = st.has_youtubeTokens;
    return h('div', {},
      !connected ? h('div', { class: 'card' }, h('b', { text: 'YouTube не підключено. ' }), 'Підключіть канал у ',
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); go('settings'); }, text: 'налаштуваннях' }), ' (одноразово).') : null,
      p.upload && p.upload.url ? h('div', { class: 'card' }, '✅ Завантажено: ',
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('open:external', p.upload.url); }, text: p.upload.url }),
        p.upload.note ? h('div', { class: 'hint', text: p.upload.note }) : null) : null,
      h('div', { class: 'card' },
        h('label', { class: 'f' }, 'Назва відео', h('input', { type: 'text', value: y.title, oninput: bind(y, 'title', updCount) }), titleCount),
        h('label', { class: 'f', style: 'margin-top:10px' }, 'Опис', h('textarea', { rows: 9, value: y.description, oninput: bind(y, 'description') })),
        h('div', { class: 'hint', text: 'До опису автоматично додаються: автори фото (Pexels), назва перекладу Біблії, ваш підпис з налаштувань' + (p.format === 'short' ? ' і #Shorts.' : '.') }),
        h('label', { class: 'f', style: 'margin-top:10px' }, 'Теги (через кому)', h('input', { type: 'text', value: tagsStr, oninput: (e) => { y.tags = e.target.value.split(',').map((t) => t.trim()).filter(Boolean); touch(); } }))),
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('label', { class: 'f' }, 'Доступ', h('select', { onchange: bind(y, 'privacy') },
            [['', `Як у налаштуваннях (${privName(st.youtubePrivacy)})`], ['private', 'Приватне'], ['unlisted', 'За посиланням'], ['public', 'Публічне']].map(([v, t]) => h('option', { value: v, text: t, selected: (y.privacy || '') === v })))),
          h('label', { class: 'f' }, 'Запланувати публікацію (необов’язково)', h('input', { type: 'datetime-local', value: y.publishAt || '', oninput: bind(y, 'publishAt') }))),
        h('label', { class: 'check', style: 'margin-top:12px' }, h('input', { type: 'checkbox', checked: y.madeForKids, onchange: bind(y, 'madeForKids') }), 'Відео створене для дітей (вимога YouTube / COPPA)')),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', disabled: running || !ready || !connected, onclick: upload, text: p.upload && p.upload.url ? '⬆ Завантажити ще раз (нове відео)' : '⬆ Завантажити на YouTube' }),
        !ready ? h('span', { class: 'hint', text: 'Спершу зберіть відео на кроці 3.' }) : null));
  }
  function privName(v) { return { private: 'приватне', unlisted: 'за посиланням', public: 'публічне' }[v] || v; }

  async function upload() {
    const p = S.current;
    if (p.upload && p.upload.url && !confirm('Це відео вже завантажено. Завантажити ще одну копію?')) return;
    const r = await runJob('job:upload');
    if (r && r.upload) toast('Завантажено на YouTube: ' + r.upload.url + (r.upload.note ? '\n' + r.upload.note : ''));
  }

  // ---------- налаштування ----------
  function drawSettings() {
    const st = S.settings;
    const set = (patch) => saveSettings(patch);
    const sel = (key, opts) => h('select', { onchange: (e) => set({ [key]: e.target.value }) }, opts.map(([v, t]) => h('option', { value: v, text: t, selected: String(st[key]) === String(v) })));
    const txt = (key, ph, type) => h('input', { type: type || 'text', value: st[key] == null ? '' : st[key], placeholder: ph || '', onchange: (e) => set({ [key]: type === 'number' ? +e.target.value : e.target.value }) });
    const chk = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st[key], onchange: (e) => set({ [key]: e.target.checked }) }), label);
    const secret = (key, label, ph, link) => {
      const inp = h('input', { type: 'password', placeholder: st['has_' + key] ? '•••••••• (збережено)' : ph });
      return h('label', { class: 'f' }, label,
        h('div', { class: 'keyrow' }, inp,
          h('button', { class: 'btn small', onclick: async () => { if (!inp.value.trim()) return; await set({ [key]: inp.value.trim() }); toast('Збережено'); }, text: 'Зберегти' }),
          st['has_' + key] ? h('button', { class: 'btn small ghost danger', onclick: () => set({ [key]: '' }), text: 'Видалити' }) : null),
        link ? h('span', { class: 'hint' }, st['has_' + key] ? h('span', { class: 'ok', text: '✓ ключ є · ' }) : null,
          h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('open:external', link[1]); }, text: link[0] })) : null);
    };
    const pr = st.providers;
    const voices = S.voices;
    const vsVoices = S.vsVoices;
    const loadVs = async () => { S.vsVoices = await call('voicestudio:voices'); draw(); toast(`VoiceStudio підключено ✓ Голосів: ${S.vsVoices.length}`); };
    return h('div', {},
      h('h1', { text: 'Налаштування' }),
      h('p', { class: 'sub', text: 'Режим «Авто»: якщо є ключ AI-сервісу — використовується він, інакше безкоштовний варіант. Ключі зберігаються зашифровано на цьому комп’ютері.' }),

      h('h2', { text: 'Що чим генерувати' }),
      h('div', { class: 'card' }, h('div', { class: 'grid2' },
        h('label', { class: 'f' }, `Сценарій (зараз: ${LABELS[pr.script]})`, sel('scriptProvider', [['auto', 'Авто'], ['claude', 'Claude (AI-переказ)'], ['bible', 'Текст Біблії (безкоштовно)']])),
        h('label', { class: 'f' }, `Голос (зараз: ${LABELS[pr.tts]})`, sel('ttsProvider', [['auto', 'Авто'], ['openai', 'OpenAI TTS'], ['elevenlabs', 'ElevenLabs'], ['voicestudio', 'VoiceStudio (безкоштовно, локально, клон голосу)'], ['system', 'Системний голос (безкоштовно)'], ['piper', 'Piper (безкоштовно, офлайн)'], ['none', 'Без голосу (лише субтитри й музика)']])),
        h('label', { class: 'f' }, `Картинки (зараз: ${LABELS[pr.images]})`, sel('imageProvider', [['auto', 'Авто'], ['openai', 'OpenAI Images (AI-ілюстрації)'], ['pexels', 'Pexels (безкоштовні фото)'], ['none', 'Лише власні / фон']])),
        h('label', { class: 'f' }, 'Мова озвучки й тексту', sel('language', [['uk', 'Українська'], ['cs', 'Čeština'], ['en', 'English'], ['ru', 'Русский']])))),

      h('h2', { text: 'Ключі AI-сервісів' }),
      h('div', { class: 'card' }, h('div', { class: 'grid2' },
        h('div', {}, secret('anthropicKey', 'Claude (Anthropic) — сценарії', 'sk-ant-…', ['Отримати ключ: platform.claude.com', 'https://platform.claude.com/settings/keys']),
          st.has_anthropicKey ? h('button', { class: 'btn small', style: 'margin-top:6px', onclick: async () => { await call('claude:test'); toast('Ключ Claude працює ✓'); }, text: 'Перевірити ключ' }) : null),
        secret('openaiKey', 'OpenAI — голос і картинки', 'sk-…', ['Отримати ключ: platform.openai.com', 'https://platform.openai.com/api-keys']),
        secret('elevenlabsKey', 'ElevenLabs — найкращий голос (необов’язково)', 'xi-…', ['elevenlabs.io → API keys', 'https://elevenlabs.io/app/settings/api-keys']),
        secret('youtubeApiKey', 'YouTube API-ключ — для аналітики без підключення каналу (необов’язково)', 'AIza…', ['Google Cloud → APIs & Services → Credentials', 'https://console.cloud.google.com/apis/credentials']),
        h('div', {}, secret('pexelsKey', 'Pexels — безкоштовні фото й відеокліпи', 'ключ Pexels', ['Безкоштовний ключ: pexels.com/api', 'https://www.pexels.com/api/']),
          h('div', { style: 'margin-top:6px' }, chk('pexelsVideos', 'Брати з Pexels відеокліпи замість фото (рух у кадрі)')))),
      h('p', { class: 'hint', text: 'Орієнтовна вартість 5-хвилинного відео з AI: сценарій ~$0.05–0.15, голос OpenAI ~$0.05, 8–10 картинок ~$0.35–0.5.' })),

      h('h2', { text: 'Голоси за ролями' }),
      h('div', { class: 'card' },
        h('p', { class: 'hint', style: 'margin-top:0', text: 'У сценарії три ролі: Оповідач, Ведучий і Бог. Порожнє поле ведучого чи Бога = той самий голос, що в оповідача.' }),
        h('table', { class: 'roles' },
          h('tr', {}, h('th'), h('th', { text: 'Оповідач' }), h('th', { text: 'Ведучий' }), h('th', { text: 'Бог' })),
          h('tr', {}, h('td', { text: 'OpenAI: голос' }), ...['', 'Host', 'God'].map((sf) => h('td', {}, sel('openaiVoice' + sf, (sf ? [['', 'як оповідач']] : []).concat(['sage', 'onyx', 'ash', 'ballad', 'verse', 'coral', 'alloy', 'echo', 'fable', 'nova', 'shimmer'].map((v) => [v, v])))))),
          h('tr', {}, h('td', { text: 'OpenAI: як говорити' }), ...['', 'Host', 'God'].map((sf) => h('td', {}, h('textarea', { rows: 3, value: st['ttsInstructions' + sf] || '', onchange: (e) => set({ ['ttsInstructions' + sf]: e.target.value }) })))),
          h('tr', {}, h('td', { text: 'ElevenLabs Voice ID' }), ...['', 'Host', 'God'].map((sf) => h('td', {}, txt('elevenVoice' + (sf || 'Id'), sf ? 'як оповідач' : 'напр. pNInz6obpgDQGcFmaJgB')))),
          h('tr', {}, h('td', { text: 'VoiceStudio: голос' }), ...['', 'Host', 'God'].map((sf) => h('td', {}, vsVoices
            ? h('select', { onchange: (e) => set({ ['vsVoice' + sf]: e.target.value }) },
              h('option', { value: '', text: sf ? 'як оповідач' : '— не обрано —' }),
              (st['vsVoice' + sf] && !vsVoices.some((v) => v.id === st['vsVoice' + sf]) ? [{ id: st['vsVoice' + sf], name: st['vsVoice' + sf] + ' (не знайдено)' }] : []).concat(vsVoices)
                .map((v) => h('option', { value: v.id, text: v.name, selected: st['vsVoice' + sf] === v.id })))
            : h('div', { class: 'keyrow' }, txt('vsVoice' + sf, sf ? 'як оповідач' : 'voice_id'), sf ? null : h('button', { class: 'btn small', onclick: loadVs, text: 'Голоси' }))))),
          h('tr', {}, h('td', { text: 'Системний голос' }), ...['', 'Host', 'God'].map((sf) => h('td', {}, voices
            ? h('select', { onchange: (e) => set({ ['systemVoice' + sf]: e.target.value }) }, h('option', { value: '', text: sf ? 'як оповідач' : 'за замовчуванням' }),
              voices.map((v) => h('option', { value: v.id, text: `${v.name} (${v.lang})`, selected: st['systemVoice' + sf] === v.id })))
            : h('button', { class: 'btn small', onclick: async () => { S.voices = await call('voices:list'); draw(); }, text: 'Показати голоси' })))),
          h('tr', {}, h('td', { text: 'Piper: модель .onnx' }), ...['', 'Host', 'God'].map((sf) => h('td', {}, h('div', { class: 'keyrow' }, txt('piperModel' + sf, sf ? 'як оповідач' : 'uk_UA-…onnx'),
            h('button', { class: 'btn small', onclick: async () => { const f = await call('settings:pickFile', 'piperModel'); if (f) set({ ['piperModel' + sf]: f }); }, text: '…' })))))),
        h('div', { class: 'grid2', style: 'margin-top:12px' },
          h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
            chk('godEcho', 'Голос Бога: нижчий тон і глибоке відлуння'),
            h('label', { class: 'f' }, 'Швидкість мовлення (системний голос)', txt('speechRate', '1', 'number'))),
          h('label', { class: 'f' }, 'Piper: програма', h('div', { class: 'keyrow' }, txt('piperPath', 'шлях до piper'), h('button', { class: 'btn small', onclick: async () => { const f = await call('settings:pickFile', 'piper'); if (f) set({ piperPath: f }); }, text: '…' })))),
        h('h3', { text: 'VoiceStudio — безкоштовний локальний клон голосу' }),
        h('p', { class: 'hint', style: 'margin-top:0' }, 'VoiceStudio — окремий безкоштовний застосунок (аналог ElevenLabs, працює на вашому комп’ютері, сотні мов, зокрема українська). Встановіть його, у ньому додайте голос (запис 10–30 с чистого мовлення) для оповідача, ведучого й Бога, залиште VoiceStudio відкритим і натисніть «Підключити». ',
          h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('open:external', 'https://github.com/debpalash/VoiceStudio/releases/latest'); }, text: 'Завантажити VoiceStudio' })),
        h('div', { class: 'grid2' },
          h('label', { class: 'f' }, 'Адреса VoiceStudio', h('div', { class: 'keyrow' }, txt('voicestudioUrl', 'http://127.0.0.1:3900'), h('button', { class: 'btn small', onclick: loadVs, text: 'Підключити' }))),
          secret('voicestudioKey', 'API-ключ (лише якщо VoiceStudio на іншому комп’ютері)', 'необов’язково')),
        h('p', { class: 'hint', text: 'Безкоштовні голоси: на macOS є український голос «Lesya» (Системні параметри → Доступність → Озвучений вміст → Керування голосами). На Windows український голос додається через Параметри → Час і мова → Мовлення. Piper — безкоштовний офлайн-синтезатор з українськими моделями (github.com/rhasspy/piper).' })),

      h('h2', { text: 'Стиль каналу (паспорт стилю)' }),
      h('div', { class: 'card' },
        h('div', { class: 'row', style: 'margin-bottom:8px;align-items:center' }, h('span', { class: 'hint', text: 'Підставити готовий:' }),
          Object.entries(S.info.imageStyles).map(([k, v]) => h('button', { class: 'btn small', onclick: () => set({ imageStyle: v.prompt }), text: v.name }))),
        h('label', { class: 'f' }, 'Цей блок іде на початку кожного запиту на картинку (у проєкті можна обрати інший стиль)', h('textarea', { rows: 5, value: st.imageStyle, onchange: (e) => set({ imageStyle: e.target.value }) })),
        h('p', { class: 'hint', text: 'Програма також додає: «без тексту в картинці» (написи накладаються під час монтажу) і композицію під формат (Shorts — головне в центрі кадру). Правило «Бог Отець — лише світло, сяйво, голос» вбудоване в сценарист.' })),

      h('h2', { text: 'Ведучі' }),
      h('div', { class: 'card' },
        h('p', { class: 'hint', style: 'margin-top:0', text: 'Незмінні риси персонажа додаються до запиту, коли ведучий у кадрі. Ескізи-референси (наприклад, експорт з Canva) тримають обличчя й одяг однаковими — для цього потрібні картинки OpenAI.' }),
        (st.hosts || []).map((x, hi) => h('div', { class: 'host' },
          h('div', { class: 'row' },
            h('label', { class: 'f', style: 'max-width:240px' }, 'Ім’я', h('input', { type: 'text', value: x.name, onchange: (e) => updateHost(hi, { name: e.target.value }) })),
            h('label', { class: 'f' }, 'Незмінні риси (англійською — для генератора)', h('textarea', { rows: 2, value: x.traits, onchange: (e) => updateHost(hi, { traits: e.target.value }) }))),
          h('div', { class: 'refs' },
            (x.refs || []).map((f) => h('div', { class: 'ref' }, h('img', { src: fileUrl(f) }), h('button', { class: 'btn small ghost danger', onclick: async () => { S.settings = await call('hosts:removeRef', x.id, f); draw(); }, text: '✕' }))),
            h('button', { class: 'btn small', onclick: async () => { S.settings = await call('hosts:addRef', x.id); draw(); }, text: '＋ Ескіз-референс' }),
            h('span', { style: 'flex:1' }),
            h('button', { class: 'btn small ghost danger', onclick: () => { if (confirm('Видалити ведучого «' + x.name + '»?')) set({ hosts: st.hosts.filter((_, j) => j !== hi) }); }, text: 'Видалити ведучого' })))),
        h('button', { class: 'btn small', onclick: () => set({ hosts: [...(st.hosts || []), { id: 'h' + Date.now().toString(36), name: 'Новий ведучий', traits: '', refs: [] }] }), text: '＋ Додати ведучого' })),

      h('h2', { text: 'Монтаж' }),
      h('div', { class: 'card' }, h('div', { class: 'grid2' },
        h('label', { class: 'f' }, 'Фонова музика', h('div', { class: 'keyrow' }, h('input', { type: 'text', value: st.musicPath, readonly: true, placeholder: 'не обрано' }),
          h('button', { class: 'btn small', onclick: async () => { const f = await call('settings:pickFile', 'music'); if (f) set({ musicPath: f }); }, text: 'Обрати…' }),
          st.musicPath ? h('button', { class: 'btn small ghost', onclick: () => set({ musicPath: '' }), text: '✕' }) : null)),
        h('label', { class: 'f' }, `Гучність музики: ${Math.round(st.musicVolume * 100)}%`, h('input', { type: 'range', min: 0, max: 0.6, step: 0.01, value: st.musicVolume, onchange: (e) => set({ musicVolume: +e.target.value }) })),
        h('label', { class: 'f' }, 'Назва каналу (заставка й водяний знак)', txt('channelName', 'напр. Церква Прага')),
        h('label', { class: 'f' }, 'Текст фінальної заставки', txt('outroText')),
        h('label', { class: 'f' }, 'Стиль субтитрів', sel('subtitleStyle', [['', 'Авто (плашка для 16:9, жирний для Shorts)'], ['clean', 'Тонкий білий з тінню (як у рілсах)'], ['box', 'Біла на темній плашці'], ['outline', 'Біла з обведенням'], ['bold', 'Жирна з обведенням']])),
        h('div', { style: 'display:flex;flex-direction:column;gap:8px;justify-content:flex-end' },
          chk('subtitles', 'Субтитри у відео'), chk('watermark', 'Водяний знак з назвою каналу'), chk('intro', 'Заставка з назвою на початку'), chk('outro', 'Фінальна заставка'))),
      h('p', { class: 'hint', text: 'Музика автоматично стишується, коли говорить диктор. Використовуйте лише музику, на яку маєте права (напр., YouTube Audio Library).' })),

      h('h2', { text: 'Переклади Біблії' }),
      h('div', { class: 'card' },
        S.bibles.length ? S.bibles.map((b) => h('div', { class: 'row', style: 'align-items:center;margin-bottom:6px' }, h('span', { style: 'flex:1', text: `${b.name} · ${b.count} віршів` }),
          h('button', { class: 'btn small ghost danger', onclick: async () => { await call('bible:remove', b.id); S.bibles = await call('bible:list'); draw(); }, text: 'Видалити' })))
          : h('p', { class: 'hint', text: 'Ще немає перекладів.' }),
        h('button', { class: 'btn', onclick: importBible, text: '📖 Імпортувати переклад…' }),
        h('p', { class: 'hint', text: 'Формати: JSON, Zefania XML, OSIS, USFM, TXT, CSV — ті ж, що й у Церква Проектор. Перевіряйте ліцензію перекладу: деякі переклади заборонено використовувати в публічних відео без дозволу.' })),

      h('h2', { text: 'YouTube' }),
      h('div', { class: 'card' },
        h('div', { class: 'grid2' },
          h('label', { class: 'f' }, 'OAuth Client ID', txt('youtubeClientId', '…apps.googleusercontent.com')),
          secret('youtubeClientSecret', 'OAuth Client Secret', 'GOCSPX-…')),
        h('div', { class: 'row', style: 'margin-top:12px;align-items:center' },
          st.has_youtubeTokens
            ? [h('span', { text: S.channel ? `✅ Підключено: ${S.channel.title}` : '✅ Підключено' }), h('button', { class: 'btn small ghost danger', onclick: async () => { await call('youtube:disconnect'); S.channel = null; await loadSettings(); draw(); }, text: 'Відключити' })]
            : h('button', { class: 'btn primary', disabled: !st.youtubeClientId || !st.has_youtubeClientSecret, onclick: connectYoutube, text: 'Підключити YouTube' })),
        h('div', { class: 'grid2', style: 'margin-top:12px' },
          h('label', { class: 'f' }, 'Доступ за замовчуванням', sel('youtubePrivacy', [['private', 'Приватне (рекомендовано: перевірити й опублікувати вручну)'], ['unlisted', 'За посиланням'], ['public', 'Публічне']])),
          h('label', { class: 'f' }, 'Категорія', sel('youtubeCategory', [['22', 'Люди та блоги'], ['27', 'Освіта'], ['29', 'Некомерційні організації'], ['24', 'Розваги'], ['1', 'Фільми й анімація']])),
          h('label', { class: 'f' }, 'Підпис під кожним описом', h('textarea', { rows: 3, value: st.descriptionFooter, placeholder: 'Напр.: Наша церква: … · Пожертви: …', onchange: (e) => set({ descriptionFooter: e.target.value }) })),
          h('div', { style: 'display:flex;align-items:flex-end' }, chk('youtubeSynthetic', 'Позначати відео з AI-картинками/голосом як «змінений або синтетичний вміст»'))),
        h('details', { style: 'margin-top:12px' }, h('summary', { class: 'hint', text: 'Як отримати Client ID і Secret (одноразово, ~10 хвилин)' }),
          h('ol', { class: 'hint' },
            h('li', {}, 'Відкрийте console.cloud.google.com і створіть проєкт.'),
            h('li', {}, 'APIs & Services → Library → увімкніть «YouTube Data API v3».'),
            h('li', {}, 'OAuth consent screen: тип External, додайте свою пошту в Test users (або опублікуйте застосунок).'),
            h('li', {}, 'Credentials → Create credentials → OAuth client ID → тип «Desktop app».'),
            h('li', {}, 'Скопіюйте Client ID і Client Secret сюди й натисніть «Підключити YouTube».'),
            h('li', {}, 'Обкладинки встановлюються лише на підтвердженому каналі (youtube.com/verify).')))),
      h('p', { class: 'hint', style: 'margin-top:30px', text: `Версія ${S.info.version} · сценарії: ${S.info.models.script}` }));
  }

  function updateHost(i, patch) {
    const hosts = S.settings.hosts.map((x, j) => (j === i ? { ...x, ...patch } : x));
    saveSettings({ hosts });
  }
  async function saveSettings(patch) {
    S.settings = await call('settings:set', patch);
    drawEngines();
    draw();
  }
  async function importBible() {
    const r = await call('bible:import');
    if (!r) return;
    S.bibles = await call('bible:list');
    toast('Імпортовано: ' + r.map((b) => `${b.name} (${b.count} віршів)`).join(', '));
    draw();
  }
  async function connectYoutube() {
    toast('Відкрито браузер — увійдіть у Google і дозвольте доступ.');
    try {
      S.channel = await api.call('youtube:connect');
      toast('YouTube підключено' + (S.channel ? ': ' + S.channel.title : ''));
    } catch (e) { toast(e.message, true); }
    await loadSettings();
    draw();
  }

  // ---------- малювання ----------
  function draw() {
    const scroll = $main.scrollTop;
    let view;
    if (S.page === 'settings') view = drawSettings();
    else if (S.page === 'trends') view = drawTrends();
    else if (S.page === 'project' && S.current) view = drawProject();
    else view = drawHome();
    $main.replaceChildren(view);
    $main.scrollTop = scroll;
    drawJobBar();
  }

  async function loadSettings() {
    S.settings = await call('settings:get');
    drawEngines();
  }

  (async function init() {
    S.info = await call('app:info');
    await loadSettings();
    S.bibles = await call('bible:list');
    for (const id of await call('job:running')) S.running.add(id);
    await refreshList();
    go('home');
    if (S.settings.has_youtubeTokens) api.call('youtube:channel').then((c) => { S.channel = c; if (S.page === 'settings') draw(); }).catch(() => {});
  })();
})();
