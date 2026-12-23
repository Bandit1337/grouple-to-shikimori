(async () => {
  'use strict';
  const VERSION = '2.0';
  const PAGE_SIZE = 50;
  const profileMatch = location.pathname.match(/\/user\/(\d+)/);

  if (!profileMatch || !location.pathname.includes('/bookmarks')) {
    console.error('Откройте страницу закладок GroupLe: /user/ВАШ_ID/bookmarks');
    return;
  }

  const profileId = profileMatch[1];
  const sections = [
    { name: 'Все', statusParam: '', mappedStatus: 'planned' },
    { name: 'В процессе', statusParam: 'WATCHING', mappedStatus: 'watching' },
    { name: 'Любимое', statusParam: 'FAVORITE', mappedStatus: 'watching' }
  ];

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();

  function parseScore(row) {
    if (!row) return 0;

    const el = row.querySelector(
      '.star-rate .rating[title], .star-rate .rating, .rating[title]'
    );
    if (!el) return 0;

    const raw = [
      el.getAttribute('title'),
      el.getAttribute('data-rating'),
      el.getAttribute('data-score'),
      el.textContent
    ].filter(Boolean).join(' ');

    const match = raw.match(/\b(10|[1-9])(?:[.,]\d+)?\b/);
    if (!match) return 0;

    const value = Number(match[0].replace(',', '.'));
    return Number.isFinite(value)
      ? Math.max(0, Math.min(10, Math.round(value)))
      : 0;
  }

  function extractItems(doc, mappedStatus) {
    const links = [
      ...doc.querySelectorAll('table.table-hover a.site-element[href]')
    ];

    return links.map(link => {
      const screenshot = link.parentElement?.querySelector(
        'a.screenshot[data-title]'
      );
      
      const cleanLink = link.cloneNode(true);
      
      cleanLink.querySelectorAll(
        'sup, .manga-updated, .mangaCompleted, .mangaTranslationCompleted'
      ).forEach(el => el.remove());
      
      const title =
        clean(screenshot?.getAttribute('data-title')) ||
        clean(cleanLink.textContent);
      const url = new URL(link.getAttribute('href'), location.origin);
      const row = link.closest('tr') || link.parentElement;

      const idMatch =
        url.pathname.match(/(?:^|\/)(\d+)(?:\/|$)/) ||
        url.pathname.match(/[-.](\d+)$/);

      const sourceId = idMatch ? idMatch[1] : url.pathname;

      return {
        source_id: sourceId,
        source_url: url.href,
        title,
        title_ru: title,
        score: parseScore(row),
        status: mappedStatus
      };
    }).filter(item => item.title && item.source_id);
  }

  async function collectSection(section) {
    console.log(`\n📚 ${section.name}: начинаю сбор...`);
    const items = new Map();

    for (let offset = 0; offset < 100000; offset += PAGE_SIZE) {
      const url = new URL(
        `/user/${profileId}/bookmarks`,
        location.origin
      );

      url.searchParams.set('status', section.statusParam);
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('max', String(PAGE_SIZE));

      const response = await fetch(url.href, {
        credentials: 'same-origin'
      });

      if (!response.ok) {
        throw new Error(
          `${section.name}: HTTP ${response.status} на offset=${offset}`
        );
      }

      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const pageItems = extractItems(doc, section.mappedStatus);

      if (!pageItems.length) {
        if (offset === 0) {
          throw new Error(
            `${section.name}: не найдены карточки. Возможно, изменились селекторы GroupLe.`
          );
        }
        break;
      }

      for (const item of pageItems) {
        const key = item.source_url;
        const old = items.get(key);

        if (!old) {
          items.set(key, item);
        } else {
          if (item.score) old.score = item.score;
          old.status = item.status;
        }
      }

      console.log(
        `   ${section.name}: страница ${offset / PAGE_SIZE + 1}, тайтлов ${items.size}`
      );

      if (pageItems.length < PAGE_SIZE) break;
      await sleep(250);
    }

    return [...items.values()];
  }

  try {
    console.log('=== GroupLe → Shikimori: этап 1/2 — сбор закладок ===');

    const merged = new Map();
    const counts = {};

    for (const section of sections) {
      const sectionItems = await collectSection(section);
      counts[section.name] = sectionItems.length;

      for (const item of sectionItems) {
        const old = merged.get(item.source_url);

        if (!old) {
          merged.set(item.source_url, { ...item });
        } else {
          if (item.score) old.score = item.score;
          if (item.status === 'watching') old.status = 'watching';
        }
      }
    }

    const items = [...merged.values()];
    if (!items.length) throw new Error('Не найдено ни одной закладки.');

    const payload = {
      meta: {
        source: 'GroupLe',
        profileId,
        exportedAt: new Date().toISOString(),
        parserVersion: VERSION,
        count: items.length,
        sections: counts
      },
      items
    };

    const filename =
      `grouple_bookmarks_${profileId}_${new Date().toISOString().slice(0, 10)}.json`;

    const blob = new Blob(
      [JSON.stringify(payload, null, 2)],
      { type: 'application/json;charset=utf-8' }
    );

    const link = document.createElement('a');
    const objectUrl = URL.createObjectURL(blob);

    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);

    console.log('\n✅ Сбор завершён.');
    console.table(counts);
    console.log(
      `Уникальных тайтлов: ${items.length}; с оценкой: ${items.filter(x => x.score > 0).length}`
    );
    console.log(`📁 Скачан файл: ${filename}`);
    console.log('Следующий шаг: откройте Shikimori и выполните там скрипт этапа 2/2.');
  } catch (error) {
    console.error('❌ Ошибка сбора:', error);
  }
})();