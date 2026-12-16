// YASA PRESENTS
/* dom-rail.test.js: the filter rail on every tab, the RELEASES tab when AniList will not
 * answer, and cards that arrive without a cover. The real page, in a real browser.
 *
 *   npm run test:dom            (scripts/test-dom.js starts the server and the browser)
 *   node scripts/test-dom.js rail
 *
 * ⛔ WHY THIS EXISTS. His report, 2026-12-15: "cards are not showing for RELEASES". Two
 * things each did that, and no suite could see either:
 *
 *   - the TYPE filter hid every card it had no type for, and a RELEASES card, a favorite
 *     and a history row had none. With any type chosen those three tabs drew nothing.
 *   - AniList, which is the only source of the schedule, refuses after thirty questions a
 *     minute, and a search had begun to cost twenty-six of them. The tab then said
 *     "Error: Failed to fetch airing schedule" and stayed that way.
 *
 * NO NETWORK. The server here talks to no source. What the page asks its own server for
 * (/releases, /favorites, /continue, /daily, /meta) is answered by this file through the
 * browser's request interception, so every row and every refusal is the test's to set.
 */
'use strict';
const cdp = require('./cdp');

const CDP = process.env.ANIMATE_CDP || '';
const UI = process.env.ANIMATE_UI_URL || '';

let fails = 0, passes = 0;
const ok = (c, m) => { if (c) { passes++; console.log('  ok    ' + m); }
                       else { fails++; console.log('  FAIL  ' + m); } };
const section = (t) => console.log('\n' + t + ':');
const json = (obj, status) => ({ status: status || 200,
    headers: [{ name: 'Content-Type', value: 'application/json' }], body: JSON.stringify(obj) });

if (!CDP || !UI) {
    console.log('\n  SKIP: no browser or server given (ANIMATE_CDP, ANIMATE_UI_URL). Run `npm run test:dom`.\n');
    process.exit(2);
}

// ── what the stand-in server knows ───────────────────────────────────────────────────
const NOW = Math.floor(Date.now() / 1000);
/* A picture that loads with no network: one pixel. The part after # tells them apart. */
const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==#';
/* And one that cannot: nothing listens on port 9. */
const BROKEN = 'http://127.0.0.1:9/c/broken.jpg';
const rel = (id, title, extra) => Object.assign({
    anilist_id: id, title, title_romaji: title + ' (romaji)', episode: 3, airingAt: NOW - 3600 * (id % 5 + 1),
    cover: PIC + id, genres: ['Action', 'Drama'], popularity: 1000 - id,
    start_key: 20261001, format: 'TV', anilist_format: 'TV', totalEpisodes: 24, type: 'series',
}, extra || {});
/* Six rows. Three series, two short series, and one the server knows nothing about. */
const RELEASES = [
    rel(1, 'Long Runner'),
    rel(2, 'Length Unknown', { totalEpisodes: null, type: undefined, genres: ['Comedy'] }),       // TV, no count: the page works it out
    rel(3, 'One Cour', { totalEpisodes: 12, type: 'short', popularity: 5000, format: 'TV_SHORT', anilist_format: 'TV_SHORT', episode: 12 }),
    rel(4, 'Net Short', { totalEpisodes: 8, type: undefined, format: 'ONA', anilist_format: 'ONA' }),
    rel(5, 'Two Cour', { totalEpisodes: 25, genres: ['Fantasy'] }),
    rel(6, 'No Art Yet', { cover: null, type: undefined, format: null, anilist_format: null, totalEpisodes: null, genres: [] }),
];
const fav = (id, name, extra) => Object.assign({
    id, name, episodes: 24, added: new Date().toISOString(), title_english: name, cover: PIC + id,
    genres: ['Drama'], start_key: 20200101, anilist_format: 'TV', popularity: 50, anilist_id: 9000 + Number(String(id).replace(/\D/g, '') || 0),
}, extra || {});
const FAVS = [
    /* a stored favorite has NO `type`: that is the row the filter used to hide */
    fav('favSeries01aaaaaa', 'Stored Series'),
    fav('favGroupS1aaaaaaa', 'Grouped Show', { franchise_id: 'g1' }),
    fav('favGroupS2aaaaaaa', 'Grouped Show Season 2', { franchise_id: 'g1', start_key: 20210101 }),
    fav('favMovie01aaaaaaa', 'Stored Film', { episodes: 1, anilist_format: 'MOVIE' }),
    fav('favShort01aaaaaaa', 'Stored Short', { episodes: 10 }),
];
const cont = (id, title, total, extra) => Object.assign({
    anime_id: id, title, episode: '2', episodes_watched: ['1', '2'], total_episodes: total, next_episode: 3,
    resume_episode: '3', resume_time: 0, mode: 'sub', timestamp: new Date().toISOString(),
    cover: PIC + id, genres: ['Mystery'],
}, extra || {});
const CONTINUE = [
    cont('favSeries01aaaaaa', 'Stored Series', 99),            // also a favorite, whose own count is 24
    cont('histShort01aaaaaa', 'History Short', 12, { type: 'short' }),
    cont('histOnly01aaaaaaa', 'History Series', 50),
    cont('histNoArt01aaaaaa', 'History No Art', 26, { cover: undefined, anilist_id: 4242 }),
    cont('histBroken1aaaaaa', 'History Broken Art', 30, { cover: BROKEN }),
];

(async () => {
    let page;
    try { page = await cdp.open(CDP, UI); }
    catch (e) { console.log('\n  SKIP: ' + e.message + '\n'); process.exit(2); }

    const world = { releases: 'ok', releasesAsked: 0, metaAsked: [], metaCover: false };
    await page.intercept('/releases?', () => {
        world.releasesAsked++;
        if (world.releases === 'refused') {
            return json({ error: 'AniList is taking no more questions for 3 seconds', retry_in: 3, refused: true }, 503);
        }
        if (world.releases === 'stale') {
            return json({ results: RELEASES.slice(0, 2), date: 'x', as_of: Date.now() - 20 * 60 * 1000, stale: true, retry_in: 3 });
        }
        return json({ results: RELEASES, date: 'x', as_of: Date.now() });
    });
    await page.intercept('/favorites/check', () => json({ updates: [] }));
    await page.intercept('/favorites/refresh', () => json({ favorites: FAVS, enriched: 0 }));
    await page.intercept('/favorites', (req) => (req.method === 'GET' ? json({ favorites: FAVS }) : null));
    await page.intercept('/continue', () => json({ continue_list: CONTINUE }));
    await page.intercept('/meta', (req) => {
        let body = {}; try { body = JSON.parse(req.postData || '{}'); } catch (e) { /* answered as empty */ }
        world.metaAsked.push(body);
        const byId = {}, byName = {};
        let pending = 0;
        for (const id of (body.ids || [])) {
            if (world.metaCover) byId[id] = { cover: PIC + 'late-' + id, cover_color: '#101010', anilist_id: id, answered: true };
            else pending++;
        }
        for (const n of (body.names || [])) pending++;
        return json({ byId, byName, pending });
    });
    /* The smallest window the app can have (main.js: minWidth 1024, minHeight 700). A
     * headless browser's own default is narrower than the app will ever be. */
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 700, deviceScaleFactor: 1, mobile: false });
    await page.send('Page.reload', { ignoreCache: true });
    await page.settle(2500);

    // ── helpers in the page ──────────────────────────────────────────────────────────
    const dismiss = `for (const b of document.querySelectorAll('button')) { const t = (b.textContent || '').trim().toUpperCase(); if ((t === 'GOT IT' || t === 'NOT NOW') && b.offsetParent) b.click(); } return 1;`;
    for (let i = 0; i < 8; i++) { await page.evalJs(dismiss); await page.settle(450); }
    const tab = async (name) => {
        await page.evalJs(`document.querySelector('[data-tab="${name}"]').click(); return 1;`);
        await page.until(`const c = document.getElementById('results-container'); return c && !c.querySelector('.loading-indicator') && c.querySelector('.result-card, .no-results');`, 15000);
        await page.settle(400);            // the rail's pass runs 60 ms after the last write
    };
    const setType = async (v) => {
        await page.evalJs(`const s = document.getElementById('rail-type'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return 1;`);
        await page.settle(250);
    };
    const setSort = async (v) => {
        await page.evalJs(`const s = document.getElementById('rail-sort'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return 1;`);
        await page.settle(250);
    };
    const look = () => page.evalJs(`
        const box = document.getElementById('results-container');
        const shown = (el) => el.offsetParent !== null && getComputedStyle(el).display !== 'none';
        const cards = [...box.querySelectorAll('.result-card')].filter((c) => !c.closest('.franchise-entries'));
        const title = (c) => c.dataset.title || c.dataset.releaseTitle || '';
        const note = box.querySelector('.rail-note');
        const nav = box.querySelector('.date-nav');
        const inner = box.clientWidth - parseFloat(getComputedStyle(box).paddingLeft) - parseFloat(getComputedStyle(box).paddingRight);
        return {
            cards: cards.length, visible: cards.filter(shown).map(title),
            labels: [...box.children].filter((e) => e.classList.contains('section-label')).length,
            labelsShown: [...box.children].filter((e) => e.classList.contains('section-label') && shown(e)).length,
            note: note ? (note.firstChild.textContent || '') : '',
            showAll: !!document.getElementById('rail-show-all'),
            chips: [...document.querySelectorAll('#rail-genres .genre-chip')].map((c) => c.dataset.genre),
            count: (document.getElementById('rail-count') || {}).textContent || '',
            typeLit: document.getElementById('rail-type').classList.contains('rail-on'),
            typeValue: document.getElementById('rail-type').value,
            navWidth: nav ? Math.round(nav.getBoundingClientRect().width) : 0, inner: Math.round(inner),
            emptyCells: [...box.children].filter((e) => e.classList.contains('franchise-group') && shown(e) && !shown(e.querySelector('.franchise-parent'))).length,
            text: (box.innerText || '').slice(0, 400),
        };`);

    // ── RELEASES ────────────────────────────────────────────────────────────────────
    section('RELEASES, no filter');
    await tab('releases');
    let v = await look();
    ok(v.cards === 6 && v.visible.length === 6, 'six rows in the schedule draw six cards (' + v.visible.length + ' of ' + v.cards + ')');
    ok(v.navWidth >= v.inner - 2, 'the date bar spans the row: ' + v.navWidth + 'px of ' + v.inner + 'px (it sat in one 190px cell)');
    ok(v.chips.includes('Action') && v.chips.includes('Fantasy'), 'the rail has genre chips for this tab: ' + v.chips.join(', '));
    ok(/6 of 6 shown/.test(v.count), 'the rail counts them: "' + v.count + '"');
    const metas = await page.evalJs(`
        await document.fonts.ready;
        return [...document.querySelectorAll('#results-container .release-card')].map((c) => {
            const meta = c.querySelector('.release-meta'), t = c.querySelector('.release-time'), e = c.querySelector('.release-ep'), f = c.querySelector('.result-type');
            return { title: c.dataset.releaseTitle, format: f.textContent.trim(), ep: e.textContent.trim(),
                     timeWhole: t.getBoundingClientRect().right <= meta.getBoundingClientRect().right + 0.5 && /\\d\\d:\\d\\d\\s[AP]M$/.test(t.textContent.trim()),
                     epWhole: e.scrollWidth <= e.clientWidth + 1, height: Math.round(c.getBoundingClientRect().height) };
        });`);
    ok(metas.length === 6 && metas.every((m) => m.timeWhole && m.epWhole),
       'every card shows its whole episode and air time (a long format word used to push the time off the card: "EP 9 - 06:5..")');
    const tvShort = metas.find((m) => m.title === 'One Cour') || {};
    ok(tvShort.format === 'TV SHORT' && tvShort.ep === 'EP 12/12', 'and a format reads as words, not as AniList\'s code: "' + tvShort.format + '", ' + tvShort.ep);
    ok(new Set(metas.map((m) => m.height)).size === 1, 'with every card the same height (' + [...new Set(metas.map((m) => m.height))].join(', ') + 'px)');

    section('RELEASES with a TYPE chosen (his report: "cards are not showing for RELEASES")');
    await setType('series');
    v = await look();
    ok(v.visible.includes('Long Runner') && v.visible.includes('Two Cour'), 'SERIES shows the series: ' + v.visible.join(', '));
    ok(v.visible.includes('Length Unknown'), 'a TV show with no episode count yet is a series (the page works the type out)');
    ok(!v.visible.includes('One Cour') && !v.visible.includes('Net Short'), 'and not the short ones');
    ok(v.visible.includes('No Art Yet'), 'a row nothing is known about is NOT hidden: a filter must not remove what it cannot judge');
    ok(v.typeLit, 'the TYPE control is lit while it filters');
    await setType('short');
    v = await look();
    ok(v.visible.includes('One Cour') && v.visible.includes('Net Short') && !v.visible.includes('Long Runner'),
       'SHORTS shows the two short ones: ' + v.visible.join(', '));
    await setType('movie');
    v = await look();
    ok(v.visible.length === 1 && v.visible[0] === 'No Art Yet', 'MOVIES, on a day with no film, leaves only the unknown row (' + v.visible.join(', ') + ')');

    section('a filter that hides everything says so');
    /* A day where every row has a known type, so MOVIES matches nothing at all. */
    const keep = RELEASES.splice(5, 1);
    await tab('releases');
    await setType('movie');
    v = await look();
    ok(v.cards === 5 && v.visible.length === 0, 'five rows, none a film: no card is shown');
    ok(/Nothing here matches the filter: TYPE MOVIES\. 5 cards are hidden\./.test(v.note), 'and the grid says why: "' + v.note + '"');
    ok(v.showAll, 'with a SHOW ALL button');
    ok(v.labelsShown === 0, 'the headings over nothing are gone (' + v.labelsShown + ' of ' + v.labels + ' shown)');
    ok(/0 of 5 shown/.test(v.count), 'the rail says "' + v.count + '"');
    await page.evalJs(`document.getElementById('rail-show-all').click(); return 1;`);
    await page.settle(300);
    v = await look();
    ok(v.visible.length === 5 && !v.note && v.typeValue === '' && !v.typeLit, 'SHOW ALL brings all five back, clears the note and the control');
    RELEASES.push(keep[0]);

    section('sorting on RELEASES');
    await tab('releases');
    await setSort('pop');
    const order = await page.evalJs(`
        const box = document.getElementById('results-container');
        return [...box.querySelectorAll('.result-card')].sort((a, b) => Number(a.style.order) - Number(b.style.order)).map((c) => c.dataset.releaseTitle);`);
    ok(order[0] === 'One Cour', 'MOST POPULAR puts the most popular first: ' + order.slice(0, 3).join(', '));
    v = await look();
    ok(v.labels >= 1 && (v.labels === 1 || v.labelsShown === 0), 'several time-of-day headings are hidden while a sort is on (' + v.labelsShown + ' of ' + v.labels + ' shown)');
    await setSort('default');

    // ── FAVS and CONTINUE ───────────────────────────────────────────────────────────
    section('FAVS with a TYPE chosen (stored favorites have no type)');
    await tab('favs');
    v = await look();
    ok(v.cards === 4 && v.visible.length === 4, 'five favorites draw four cards, two of them one group (' + v.visible.length + ')');
    ok(/2 SEASONS/.test(v.text), 'the group of two seasons says "2 SEASONS"');
    await setType('series');
    v = await look();
    ok(v.visible.includes('Stored Series') && v.visible.includes('Grouped Show'), 'SERIES shows the stored series and the group: ' + v.visible.join(', '));
    ok(!v.visible.includes('Stored Film') && !v.visible.includes('Stored Short'), 'and not the film or the short one');
    await setType('movie');
    v = await look();
    ok(v.visible.length === 1 && v.visible[0] === 'Stored Film', 'MOVIES shows the film: ' + v.visible.join(', '));
    ok(v.emptyCells === 0, 'the hidden group leaves no empty cell in the grid');
    await setType('');

    section('CONTINUE with a TYPE chosen (history rows have no type)');
    await tab('continue');
    await setType('series');
    v = await look();
    ok(v.visible.includes('History Series') && v.visible.includes('Stored Series') && v.visible.includes('History No Art')
       && v.visible.includes('History Broken Art'),
       'SERIES shows the series: ' + v.visible.join(', '));
    ok(!v.visible.includes('History Short'), 'and not the short one');
    await setType('');
    const eps = await page.evalJs(`
        const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'Stored Series');
        return c ? c.dataset.eps : null;`);
    ok(eps === '99', 'the count a card opens its show with is the card\'s own (99), not another list\'s copy of the show (' + eps + ')');

    // ── a card with no cover ────────────────────────────────────────────────────────
    section('a card that arrives without a cover');
    world.metaAsked = [];
    await tab('continue');
    const before = await page.evalJs(`
        const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'History No Art');
        const row = c.querySelector('.result-card-row');
        const s = getComputedStyle(row, '::before');
        return { ph: row.dataset.ph || '', img: !!c.querySelector('img'), content: s.content, height: Math.round(parseFloat(s.height) || 0) };`);
    ok(before.ph === 'History No Art' && !before.img, 'it shows its title where the cover goes, not an empty box (data-ph "' + before.ph + '")');
    ok(/History No Art/.test(before.content) && before.height > 100, 'the box is drawn with that title in it (' + before.height + 'px tall)');
    world.metaCover = true;
    const got = await page.until(`
        const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'History No Art');
        const i = c && c.querySelector('img.release-cover');
        return i ? i.getAttribute('src') : '';`, 20000, 400);
    ok(/#late-4242$/.test(got || ''), 'the page asks its server later and puts the cover in when it is known (' + String(got).slice(-12) + ')');
    ok(world.metaAsked.length >= 1 && world.metaAsked.every((b) => (b.ids || []).includes(4242)), 'by the show\'s AniList id, which costs one request for any number of shows');
    await tab('favs');
    await tab('continue');
    const kept = await page.evalJs(`
        const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'History No Art');
        const i = c && c.querySelector('img.release-cover'); return i ? i.getAttribute('src') : '';`);
    ok(/#late-4242$/.test(kept || ''), 'and it is still there when the tab is drawn again');
    const broken = await page.evalJs(`
        const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'History Broken Art');
        const row = c.querySelector('.result-card-row');
        return { img: !!c.querySelector('img'), ph: row.dataset.ph || '', failed: c.dataset.coverFailed || '' };`);
    ok(!broken.img && broken.ph === 'History Broken Art', 'a cover that will not load leaves the card with its title, not a broken picture');
    const n = world.metaAsked.length;
    await page.settle(1500);
    ok(world.metaAsked.length === n, 'and that card is not asked about over and over');

    // ── RELEASES when AniList will not answer ───────────────────────────────────────
    section('RELEASES when AniList has had its thirty for the minute');
    world.releases = 'refused';
    await page.evalJs(`document.querySelector('[data-tab="releases"]').click(); return 1;`);
    await page.until(`return !!document.getElementById('rel-retry');`, 8000);
    v = await look();
    ok(/thirty questions a minute/.test(v.text) && /Asking again in\s+\d+\s+s/.test(v.text.replace(/\n/g, ' ')),
       'the tab says what is happening and when it asks again: "' + v.text.replace(/\s+/g, ' ').slice(40, 190) + '"');
    ok(v.navWidth > 0, 'the date bar is still there, to move to another day');
    ok(!/Failed to fetch airing schedule/.test(v.text), 'and no longer "Failed to fetch airing schedule"');
    const asked = world.releasesAsked;
    world.releases = 'ok';
    const back = await page.until(`return document.querySelectorAll('#results-container .release-card').length;`, 9000, 300);
    ok(back === 6 && world.releasesAsked === asked + 1, 'it asks again by itself and draws the six cards, with nothing pressed (' + back + ' cards)');

    section('RELEASES drawn from the kept copy of the day');
    world.releases = 'stale';
    await page.evalJs(`document.querySelector('[data-tab="releases"]').click(); return 1;`);
    await page.until(`return !!document.querySelector('#results-container .releases-note');`, 8000);
    v = await look();
    ok(v.cards === 2 && /as it was read at/.test(v.text), 'the kept copy is drawn, and the tab says when it was read');
    world.releases = 'ok';
    const fresh = await page.until(`return document.querySelectorAll('#results-container .release-card').length === 6 && !document.querySelector('#results-container .releases-note');`, 9000, 300);
    ok(fresh, 'when AniList answers again the fresh schedule replaces it and the note goes');

    ok(page.thrown.length === 0, 'the page threw nothing (' + JSON.stringify(page.thrown).slice(0, 200) + ')');

    await page.close();
    console.log('\n  ' + passes + ' passing, ' + fails + ' failing\n');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('\n  THREW ' + (e && e.stack || e) + '\n'); process.exit(1); });
