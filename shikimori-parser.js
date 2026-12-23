
(async () => {
  'use strict';

  const VERSION = '2.1';
  const REQUEST_INTERVAL_MS = 1100;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  const normalize = value => String(value || '')
    .toLocaleLowerCase('ru')
    .replace(/ё/g, 'е')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');

  let lastRequestAt = 0;

  function firstText(value) {
    if (Array.isArray(value)) {
      return value.find(x => typeof x === 'string' && x.trim()) || '';
    }
    return typeof value === 'string' ? value : '';
  }

  async function requestJson(path, retry = 0) {
    const wait = REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt);
    if (wait > 0) await sleep(wait);

    lastRequestAt = Date.now();

    const response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });

    if (response.status === 429 && retry < 5) {
      const delay = Math.min(30000, 5000 * (retry + 1));
      console.warn(`Ограничение Shikimori. Пауза ${delay / 1000} сек.`);
      await sleep(delay);
      return requestJson(path, retry + 1);
    }

    if (response.status >= 500 && retry < 3) {
      await sleep(3000 * (retry + 1));
      return requestJson(path, retry + 1);
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return response.json();
  }

  const apiSearch = query =>
    requestJson(`/api/mangas?search=${encodeURIComponent(query)}&limit=10`);

  const apiById = id => requestJson(`/api/mangas/${id}`);
  function parseShikimoriId(input) {
  const value = String(input || '').trim();

  const match =
    value.match(/^(?:id\s*:\s*|#)?(\d+)$/i) ||
    value.match(
      /^https?:\/\/(?:www\.)?shikimori\.(?:one|me)\/mangas\/(\d+)(?:[-/?#]|$)/i
    );

  return match ? match[1] : null;
}

  function uniqueCandidates(list) {
    const map = new Map();

    for (const c of list) {
      if (!c || !c.id) continue;

      const id = String(c.id);

      if (!map.has(id)) {
        map.set(id, {
          id: Number(c.id),
          name: firstText(c.name),
          russian: firstText(c.russian),
          english: firstText(c.english),
          japanese: firstText(c.japanese),
          synonyms: Array.isArray(c.synonyms)
            ? c.synonyms
            : (typeof c.synonyms === 'string' ? [c.synonyms] : [])
        });
      }
    }

    return [...map.values()];
  }

  function aliases(candidate) {
    return [
      candidate.name,
      candidate.russian,
      candidate.english,
      candidate.japanese,
      ...(candidate.synonyms || [])
    ].filter(Boolean);
  }

  function exactMatches(candidates, item) {
    const wanted = new Set(
      [item.title, item.title_ru].map(normalize).filter(Boolean)
    );

    return candidates.filter(candidate =>
      aliases(candidate).some(alias => wanted.has(normalize(alias)))
    );
  }

  async function autoMatch(item) {
    const queries = [
      ...new Set(
        [item.title_ru, item.title]
          .map(x => String(x || '').trim())
          .filter(Boolean)
      )
    ];

    let found = [];
    const errors = [];

    for (const query of queries) {
      try {
        const data = await apiSearch(query);
        found = uniqueCandidates([
          ...found,
          ...(Array.isArray(data) ? data : [])
        ]);

        const exact = exactMatches(found, item);

        if (exact.length === 1) {
          return {
            matched: exact[0],
            candidates: found,
            needsReview: false,
            error: ''
          };
        }

        if (exact.length > 1) {
          return {
            matched: null,
            candidates: exact,
            needsReview: true,
            error: ''
          };
        }
      } catch (error) {
        errors.push(`${query}: ${error.message}`);
      }
    }

    return {
      matched: null,
      candidates: found,
      needsReview: true,
      error: errors.join(' | ')
    };
  }

  function itemKey(item) {
    return String(
      item.source_url ||
      item.source_id ||
      item.title ||
      JSON.stringify(item)
    );
  }

  let state;
  let profileId = 'import';
  let storageKey = '';

  function saveState() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (error) {
      console.warn('Не удалось сохранить прогресс:', error);
    }
  }

  function resultFor(item, match) {
    const score = Number(item.score) || 0;

    return {
      target_title: match?.name || item.title || item.title_ru || '',
      target_title_ru:
        match?.russian ||
        item.title_ru ||
        item.title ||
        match?.name ||
        '',
      target_id: match?.id ?? null,
      target_type: 'Manga',
      score: Math.max(0, Math.min(10, Math.round(score))),
      status: item.status || 'planned',
      rewatches: 0,
      volumes: 0,
      chapters: 0
    };
  }

  function downloadJson(records, id) {
    const filename =
      `shikimori_manga_import_${id}_${new Date().toISOString().slice(0, 10)}.json`;

    const blob = new Blob(
      [JSON.stringify(records, null, 2)],
      { type: 'application/json;charset=utf-8' }
    );

    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 10000);
    console.log(`📁 Скачан файл: ${filename}`);
  }

  function pickJsonFile() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.style.display = 'none';

      input.onchange = async () => {
        try {
          if (!input.files?.[0]) {
            resolve(null);
          } else {
            resolve(JSON.parse(await input.files[0].text()));
          }
        } catch (error) {
          reject(error);
        } finally {
          input.remove();
        }
      };

      document.body.appendChild(input);
      input.click();
    });
  }

  // Окно ручной проверки
  function showReviewWindow(item, index, total, candidates, onCandidates) {
    return new Promise(resolve => {
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'open' });

      shadow.innerHTML = `
        <style>
          * { box-sizing: border-box; }
          :host {
            font-family: Arial, sans-serif;
            color: #e8e8e8;
          }
          .backdrop {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            background: rgba(0,0,0,.72);
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 16px;
          }
          .panel {
            width: min(780px, 100%);
            max-height: 92vh;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            background: #202127;
            border: 1px solid #444650;
            border-radius: 14px;
            box-shadow: 0 15px 60px rgba(0,0,0,.6);
          }
          header {
            padding: 18px 20px 14px;
            border-bottom: 1px solid #3b3d46;
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
          }
          .eyebrow {
            color: #aaaeba;
            font-size: 11px;
            letter-spacing: 1px;
            margin-bottom: 5px;
          }
          .progress {
            font-size: 14px;
            font-weight: bold;
          }
          button, a {
            font: inherit;
          }
          button {
            border: 0;
            border-radius: 7px;
            padding: 9px 13px;
            cursor: pointer;
            background: #414450;
            color: #fff;
          }
          button:hover { filter: brightness(1.18); }
          button:disabled { opacity: .5; cursor: wait; }
          .close {
            padding: 5px 10px;
            font-size: 22px;
            background: transparent;
            color: #bbb;
          }
          main {
            padding: 18px 20px;
            overflow-y: auto;
          }
          .source {
            background: #292c35;
            border: 1px solid #414450;
            border-radius: 9px;
            padding: 14px;
            margin-bottom: 15px;
          }
          .label {
            font-size: 11px;
            color: #aeb3c0;
            text-transform: uppercase;
            letter-spacing: .5px;
          }
          .source-title {
            font-size: 19px;
            font-weight: bold;
            line-height: 1.35;
            margin: 7px 0;
            overflow-wrap: anywhere;
          }
          .source-meta {
            color: #aeb3c0;
            font-size: 12px;
            margin-bottom: 12px;
          }
          .link {
            display: inline-block;
            text-decoration: none;
            color: #9fc5ff;
            border: 1px solid #4b6588;
            border-radius: 6px;
            padding: 7px 10px;
            font-size: 13px;
          }
          .search {
            display: flex;
            gap: 8px;
            margin-bottom: 10px;
          }
          input {
            flex: 1;
            min-width: 0;
            border: 1px solid #50535e;
            background: #17191f;
            color: #fff;
            border-radius: 7px;
            padding: 10px 12px;
            font-size: 14px;
          }
          .search-status {
            min-height: 18px;
            color: #b7bac5;
            font-size: 12px;
            margin: 5px 0 12px;
          }
          .candidate {
            display: grid;
            grid-template-columns: 28px minmax(0,1fr) auto;
            gap: 10px;
            align-items: center;
            padding: 12px;
            border: 1px solid #41444e;
            border-radius: 9px;
            margin-bottom: 9px;
            background: #292c34;
          }
          .rank {
            color: #aab0bd;
            font-weight: bold;
            font-size: 13px;
          }
          .ru {
            font-size: 15px;
            font-weight: bold;
            line-height: 1.35;
            overflow-wrap: anywhere;
          }
          .original {
            margin-top: 5px;
            color: #c6c9d1;
            font-size: 13px;
            line-height: 1.4;
            overflow-wrap: anywhere;
          }
          .english {
            margin-top: 3px;
            color: #9da3b1;
            font-size: 12px;
            overflow-wrap: anywhere;
          }
          .meta {
            margin-top: 5px;
            color: #858b99;
            font-size: 11px;
          }
          .actions {
            display: flex;
            flex-direction: column;
            gap: 6px;
            min-width: 88px;
          }
          .choose {
            background: #315c85;
            font-weight: bold;
          }
          .open {
            text-align: center;
            text-decoration: none;
            color: #b8d5fa;
            background: #363b47;
            border-radius: 7px;
            padding: 8px 10px;
            font-size: 12px;
          }
          .empty {
            color: #b6bac4;
            text-align: center;
            padding: 25px 10px;
            border: 1px dashed #50535e;
            border-radius: 8px;
          }
          footer {
            border-top: 1px solid #3b3d46;
            padding: 13px 20px;
            display: flex;
            justify-content: space-between;
            gap: 10px;
          }
          .skip { background: #55515a; }
          .stop { background: #873d43; }
          @media(max-width: 560px) {
            .backdrop { padding: 5px; }
            .panel { max-height: 98vh; }
            header, main { padding-left: 12px; padding-right: 12px; }
            .candidate {
              grid-template-columns: 20px minmax(0,1fr);
            }
            .actions {
              grid-column: 2;
              flex-direction: row;
            }
            footer { padding: 10px 12px; }
            button { padding: 9px 10px; }
          }
        </style>

        <div class="backdrop">
          <section class="panel" role="dialog" aria-modal="true">
            <header>
              <div>
                <div class="eyebrow">GROUPLE → SHIKIMORI</div>
                <div class="progress" id="progress"></div>
              </div>
              <button class="close" id="close" title="Остановить">×</button>
            </header>

            <main>
              <div class="source">
                <div class="label">Тайтл из GroupLe</div>
                <div class="source-title" id="sourceTitle"></div>
                <div class="source-meta" id="sourceMeta"></div>
                <a class="link" id="sourceLink" target="_blank"
                  rel="noopener noreferrer">Оригинал на GroupLe ↗</a>
                <a class="link" id="searchLink" target="_blank"
                  rel="noopener noreferrer">Открыть поиск на Shikimori ↗</a>
              </div>

              <div class="label">Поиск по другому названию</div>
              <div class="search">
                <input id="query" type="text"
                  placeholder="Название, id:12345 или ссылка Shikimori...">
                <button id="searchButton">Искать</button>
              </div>

              <div style="margin-bottom:12px">
                <button id="mangaBakaButton">
                  Найти на MangaBaka ↗
                </button>
              </div>

              <div class="search-status" id="searchStatus"></div>

              <div class="label" style="margin-bottom:10px">
                Кандидаты на совпадение
              </div>
              <div id="candidates"></div>
            </main>

            <footer>
              <button class="skip" id="back">← Назад</button>
              <button class="skip" id="skip">Пропустить без ID</button>
              <button class="stop" id="stop">Остановить и сохранить</button>
            </footer>
          </section>
        </div>
      `;

      document.body.appendChild(host);

      const $ = selector => shadow.querySelector(selector);

      const progress = $('#progress');
      const sourceTitle = $('#sourceTitle');
      const sourceMeta = $('#sourceMeta');
      const searchLink = $('#searchLink');
      const sourceLink = $('#sourceLink');
      const queryInput = $('#query');
      const searchButton = $('#searchButton');
      const mangaBakaButton = $('#mangaBakaButton');
      const searchStatus = $('#searchStatus');
      const candidateBox = $('#candidates');

      let finished = false;

      function finish(action) {
        if (finished) return;
        finished = true;
        host.remove();
        resolve(action);
      }

      function makeSearchUrl(query) {
        return `https://shikimori.one/mangas?search=${encodeURIComponent(query)}`;
      }

      function getSafeGroupLeUrl(raw) {
        try {
          const url = new URL(raw);
          const host = url.hostname.toLowerCase();
        
          const allowed =
            host === 'grouple.co' ||
            host.endsWith('.grouple.co') ||
            host === 'zazaza.me' ||
            host.endsWith('.zazaza.me');
        
          return url.protocol === 'https:' && allowed
            ? url.href
            : '';
        } catch {
          return '';
        }
      }

      function renderCandidates(list) {
        candidateBox.replaceChildren();

        if (!list.length) {
          const empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent =
            'Кандидаты не найдены. Попробуйте изменить поисковый запрос.';
          candidateBox.appendChild(empty);
          return;
        }

        list.slice(0, 10).forEach((candidate, i) => {
          const card = document.createElement('div');
          card.className = 'candidate';

          const rank = document.createElement('div');
          rank.className = 'rank';
          rank.textContent = `${i + 1}.`;

          const details = document.createElement('div');

          const russian = document.createElement('div');
          russian.className = 'ru';
          russian.textContent =
            candidate.russian || candidate.name || 'Нет русского названия';

          const original = document.createElement('div');
          original.className = 'original';

          const originalName =
            candidate.japanese ||
            candidate.name ||
            candidate.english ||
            '';

          original.textContent = originalName
            ? `Оригинал / название в базе: ${originalName}`
            : 'Оригинальное название не указано';

          details.append(russian, original);

          if (
            candidate.english &&
            normalize(candidate.english) !== normalize(originalName) &&
            normalize(candidate.english) !== normalize(candidate.russian)
          ) {
            const english = document.createElement('div');
            english.className = 'english';
            english.textContent = `English: ${candidate.english}`;
            details.appendChild(english);
          }

          const meta = document.createElement('div');
          meta.className = 'meta';
          meta.textContent = `ID: ${candidate.id}`;
          details.appendChild(meta);

          const actions = document.createElement('div');
          actions.className = 'actions';

          const choose = document.createElement('button');
          choose.className = 'choose';
          choose.textContent = 'Выбрать';
          choose.addEventListener('click', () => {
            finish({ type: 'choose', candidate });
          });

          const open = document.createElement('a');
          open.className = 'open';
          open.textContent = 'Открыть ↗';
          open.href = `https://shikimori.one/mangas/${candidate.id}`;
          open.target = '_blank';
          open.rel = 'noopener noreferrer';

          actions.append(choose, open);
          card.append(rank, details, actions);
          candidateBox.appendChild(card);
        });
      }

      async function searchAgain() {
        const query = queryInput.value.trim();
        if (!query || finished) return;

        const mangaId = parseShikimoriId(query);

        searchButton.disabled = true;
        searchStatus.textContent = mangaId
          ? `Ищу мангу по ID ${mangaId}...`
          : 'Ищу на Shikimori...';

        searchLink.href = mangaId
          ? `https://shikimori.one/mangas/${mangaId}`
          : makeSearchUrl(query);

        try {
          let found = [];
        
          if (mangaId) {
            // Прямой запрос конкретной записи, а не поиск по названию
            const manga = await apiById(mangaId);
          
            found = uniqueCandidates([manga]);
          
            if (!found.length || String(found[0].id) !== mangaId) {
              throw new Error(`Манга с ID ${mangaId} не найдена.`);
            }
          
            searchStatus.textContent =
              `✅ Найдена запись по ID ${mangaId}`;
          } else {
            const data = await apiSearch(query);
            found = uniqueCandidates(Array.isArray(data) ? data : []);
          
            searchStatus.textContent = found.length
              ? `Найдено результатов: ${found.length}`
              : 'По этому запросу ничего не найдено.';
          }
        
          onCandidates(found);
          renderCandidates(found);
        
        } catch (error) {
            onCandidates([]);
            renderCandidates([]);
            searchStatus.textContent = `Ошибка: ${error.message}`;
        } finally {
            searchButton.disabled = false;
        }
      }

      progress.textContent = `Ручная проверка: ${index} / ${total}`;

      sourceTitle.textContent = item.title_ru || item.title || '';
      sourceMeta.textContent =
        `Оценка: ${item.score || 0} · Статус: ${item.status || 'planned'}`;

      queryInput.value = item.title_ru || item.title || '';
      searchLink.href = makeSearchUrl(queryInput.value);

      const originalUrl = getSafeGroupLeUrl(item.source_url);

      sourceLink.href = originalUrl || '#';
      sourceLink.style.display = originalUrl
        ? 'inline-block'
        : 'none';

      renderCandidates(candidates);

      searchButton.addEventListener('click', searchAgain);

      mangaBakaButton.addEventListener('click', () => {
        const typed = queryInput.value.trim();
            
        const title = parseShikimoriId(typed)
          ? (item.title_ru || item.title || '')
          : typed;
            
        // Открываем поиск MangaBaka в отдельной вкладке
        window.open(
          'https://mangabaka.org/search',
          '_blank',
          'noopener,noreferrer'
        );
      
        // Копируем название, чтобы его можно было сразу вставить
        if (title && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(title)
            .then(() => {
              searchStatus.textContent =
                'Название скопировано. Вставь его в поиск MangaBaka.';
            })
            .catch(() => {
              searchStatus.textContent =
                `Название для поиска: ${title}`;
            });
        } else {
          searchStatus.textContent =
            `Название для поиска: ${title}`;
        }
      });

      queryInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') searchAgain();
      });

      $('#skip').addEventListener('click', () => {
        finish({ type: 'skip' });
      });

      $('#back').disabled = index <= 1;

      $('#back').addEventListener('click', () => {
        if (index > 1) finish({ type: 'back' });
      });

      $('#stop').addEventListener('click', () => {
        finish({ type: 'stop' });
      });

      $('#close').addEventListener('click', () => {
        finish({ type: 'stop' });
      });
    });
  }

  if (!/shikimori\./i.test(location.hostname)) {
    console.error('❌ Запускайте этот этап на сайте Shikimori.');
    return;
  }

  console.log('=== GroupLe → Shikimori v2.1 ===');

  // Восстановление сохранённого прогресса
  const possibleKeys = Object.keys(localStorage).filter(key =>
    key.startsWith('grouple_to_shikimori_v2_')
  );

  let resumed = false;

  if (possibleKeys.length) {
    const candidateKey = possibleKeys[possibleKeys.length - 1];

    try {
      const saved = JSON.parse(localStorage.getItem(candidateKey));

      if (
        saved?.items?.length &&
        confirm(
          `Найден сохранённый прогресс для ${saved.items.length} тайтлов.\n\n` +
          'ОК — продолжить его.\nОтмена — выбрать новый JSON.'
        )
      ) {
        state = saved;
        profileId = saved.profileId || 'import';
        storageKey = candidateKey;
        resumed = true;
      }
    } catch (error) {
      console.warn('Сохранённый прогресс прочитать не удалось.');
    }
  }

  if (!resumed) {
    let payload;

    try {
      payload = await pickJsonFile();
    } catch (error) {
      console.error('❌ Ошибка чтения JSON:', error);
      return;
    }

    if (!payload) {
      console.log('Файл не выбран.');
      return;
    }

    const items = Array.isArray(payload) ? payload : payload.items;

    if (!Array.isArray(items) || !items.length) {
      console.error('❌ В файле отсутствует массив items или он пуст.');
      return;
    }

    profileId = String(payload.meta?.profileId || 'import');
    storageKey = `grouple_to_shikimori_v2_${profileId}`;

    state = {
      version: VERSION,
      profileId,
      items,
      results: {}
    };

    saveState();
  }

  if (!state.results) state.results = {};

  if (!state.items?.length) {
    console.error('❌ В сохранении нет списка тайтлов.');
    return;
  }

  // Даём возможность повторно проверить ручные решения из старой версии
  const previouslyReviewed = state.items.filter(item =>
    state.results[itemKey(item)]?.reviewed
  );

  if (
    previouslyReviewed.length &&
    confirm(
      `В сохранении есть ${previouslyReviewed.length} тайтлов, ` +
      'которые уже проверялись вручную.\n\n' +
      'ОК — добавить их в повторную проверку.\n' +
      'Отмена — оставить предыдущие решения.'
    )
  ) {
    for (const item of previouslyReviewed) {
      const entry = state.results[itemKey(item)];
      entry.matched = null;
      entry.needsReview = true;
      entry.reviewed = false;
    }

    saveState();
  }

  console.log(`📚 Загружено тайтлов: ${state.items.length}`);
  console.log('🔍 Начинаю автоматический поиск...');

  for (let i = 0; i < state.items.length; i++) {
    const item = state.items[i];
    const key = itemKey(item);

    if (state.results[key]?.doneAuto) continue;

    console.log(
      `[${i + 1}/${state.items.length}] Ищу: ${item.title_ru || item.title}`
    );

    try {
      const result = await autoMatch(item);

      state.results[key] = {
        ...result,
        doneAuto: true,
        reviewed: false
      };

      if (result.matched) {
        console.log(
          `   ✅ ${result.matched.russian || result.matched.name} [${result.matched.id}]`
        );
      } else {
        console.log(
          `   🕓 Ручная проверка. Кандидатов: ${result.candidates.length}`
        );
      }
    } catch (error) {
      state.results[key] = {
        matched: null,
        candidates: [],
        needsReview: true,
        error: error.message,
        doneAuto: true,
        reviewed: false
      };

      console.warn(`   ⚠️ ${error.message}`);
    }

    saveState();
  }

  const pending = state.items.filter(item => {
    const entry = state.results[itemKey(item)];
    return entry?.needsReview && !entry.reviewed;
  });

  console.log(
    `✅ Автоматический поиск завершён. ` +
    `Требуют проверки: ${pending.length}.`
  );

  let interrupted = false;

  for (let i = 0; i < pending.length; i++) {
    const item = pending[i];
    const key = itemKey(item);
    const entry = state.results[key];

    const action = await showReviewWindow(
      item,
      i + 1,
      pending.length,
      entry.candidates || [],
      candidates => {
        entry.candidates = candidates;
        entry.error = '';
        saveState();
      }
    );

    if (action.type === 'stop') {
      interrupted = true;
      break;
    }

    if (action.type === 'back') {
      const previousItem = pending[i - 1];
      const previousEntry = state.results[itemKey(previousItem)];
        
      // Отменяем предыдущий выбор
      previousEntry.matched = null;
      previousEntry.reviewed = false;
      previousEntry.needsReview = true;
        
      saveState();
        
      // Возвращаемся на предыдущую карточку
      i -= 2;
      continue;
    }

    if (action.type === 'skip') {
      entry.matched = null;
      entry.reviewed = true;
      entry.needsReview = false;
      saveState();
      continue;
    }

    if (action.type === 'choose') {
      entry.matched = action.candidate;
      entry.reviewed = true;
      entry.needsReview = false;
      saveState();

      console.log(
        `✅ Выбрано: ${action.candidate.russian || action.candidate.name} ` +
        `[${action.candidate.id}]`
      );
    }
  }

  const records = state.items.map(item => {
    const entry = state.results[itemKey(item)] || {};
    return resultFor(item, entry.matched || null);
  });

  saveState();
  downloadJson(records, profileId);

  const linked = records.filter(record => record.target_id !== null).length;
  const stillPending = state.items.filter(item => {
    const entry = state.results[itemKey(item)];
    return entry?.needsReview && !entry.reviewed;
  }).length;

  console.log('='.repeat(50));
  console.log(`Всего тайтлов: ${records.length}`);
  console.log(`С Shikimori ID: ${linked}`);
  console.log(`Без ID: ${records.length - linked}`);
  console.log(`Осталось проверить: ${stillPending}`);

  if (interrupted) {
    console.warn(
      '⏸ Проверка остановлена. Остальные тайтлы сохранены в очереди. ' +
      'При следующем запуске можно продолжить.'
    );
  }

  console.log('✅ Готово');
  console.log('='.repeat(50));
})();
