// YASA PRESENTS
/* dom-phone-lists.test.js: the phone's lists at phone width. The tab bar, RELEASES when
 * AniList will not answer, rows that arrive without art, covers on CONTINUE and FAVS.
 *
 *     npm run test:phone          (scripts/test-phone.js starts what this needs)
 *
 * ⛔ WHY THIS EXISTS. His report, 2026-12-15: "cards are not showing for RELEASES". On the
 * phone the schedule comes straight from AniList, which answers thirty questions a minute
 * for the whole network and had begun to charge a lookup of 25 names as 25 of them. One
 * search spent the minute, and the tab then drew "Error: rate limited, 42s to go" over no
 * rows, and stayed that way. Found beside it, the same night, at 360 px:
 *
 *   - the tab bar was six equal boxes of 64 px, CONTINUE and RELEASES are wider than
 *     that, so they ran into their neighbors and the sync button was pushed off screen
 *   - FAVS drew its covers in a box no rule styled: as big as the picture file
 *   - CONTINUE drew no cover at all, and a row with no art had no box, so its text
 *     started where its neighbors' covers were
 *
 * Every outside address the page asks for is answered here, and the AniList stand-in
 * writes down each request and what it costs. No request leaves this machine.
 * ⛔ NOT ANDROID. See scripts/test-phone.js.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const cdp = require('./cdp');

const CDP = process.env.ANIMATE_CDP || '';
const PHONE = (process.env.ANIMATE_PHONE || '').replace(/\/+$/, '');

let fails = 0, passes = 0;
const ok = (c, m) => { if (c) { passes++; console.log('  ok    ' + m); }
                       else { fails++; console.log('  FAIL  ' + m); } };
const section = (t) => console.log('\n' + t + ':');

if (!CDP || !PHONE) {
    console.log('\n  SKIP: no browser or phone page given (ANIMATE_CDP, ANIMATE_PHONE). Run `npm run test:phone`.\n');
    process.exit(2);
}

const APP_VERSION = (/const APP_VERSION = '([^']+)'/.exec(
    fs.readFileSync(path.join(__dirname, '..', 'mobile', 'www', 'js', 'ani-mate-ui.js'), 'utf8')) || [])[1] || '';

// ── pictures that need no network ────────────────────────────────────────────────────
/* A picture of a given size: what makes a cover box matter is a file bigger than the box. */
const pic = (w, h, tag) => 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><rect width="100%" height="100%" fill="#234"/></svg>') + '#' + tag;
/* And one that cannot load: the stand-in answers it 404. */
const BROKEN = 'http://127.0.0.1:9/c/broken.jpg';

// ── what the page finds in its storage ───────────────────────────────────────────────
const iso = (minsAgo) => new Date(Date.now() - minsAgo * 60000).toISOString();
const FAVS = [
    { id: 'favBigArtAAAAAAAA', name: 'Fav Big Art', episodes: 24, added: iso(10), cover: pic(230, 326, 'fav-big') },
    { id: 'favSmallArtAAAAAA', name: 'Fav Small Art', episodes: 12, added: iso(20), cover: pic(100, 141, 'fav-small') },
    { id: 'favNoArtAAAAAAAAA', name: 'Fav No Art', episodes: 3, added: iso(30) },
];
const hist = (id, title, mins, extra) => Object.assign({
    anime_id: id, title, episode: '2', quality: 'best', mode: 'sub', timestamp: iso(mins),
    episodes_watched: ['1', '2'], total_episodes: 24, playback_time: 0, playback_episode: '2' }, extra || {});
const HISTORY = [
    hist('favBigArtAAAAAAAA', 'Fav Big Art', 5),
    hist('histOwnArtAAAAAAA', 'History Own Art', 6, { cover: pic(230, 326, 'hist-own') }),
    hist('histNoArtAAAAAAAA', 'History No Art', 7),
];

// ── the stand-ins ────────────────────────────────────────────────────────────────────
const CORS = [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' },
              { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
              { name: 'Access-Control-Expose-Headers', value: 'Retry-After' }];
const json = (obj, status) => ({ status: status || 200, headers: CORS.concat([{ name: 'Content-Type', value: 'application/json' }]), body: JSON.stringify(obj) });
/* AniList's refusal, as it sends it: HTTP 429, a Retry-After, an error body. */
const refusal = (secs) => ({ status: 429, headers: CORS.concat([{ name: 'Content-Type', value: 'application/json' }, { name: 'Retry-After', value: String(secs) }]),
                             body: '{"data":null,"errors":[{"message":"Too Many Requests.","status":429}]}' });

const world = { airing: 'ok', names: 'ok', al: [], edge: [], strays: [], brokenArt: new Set(['Edge Show 02']) };
const count = (kind) => world.al.filter((r) => r.kind === kind).length;

/* A day of the schedule: one show in each part of the day, one of them with no art. */
const DAY = [
    { id: 701, romaji: 'Asa no Hikari', english: 'Morning Light', hour: 7, art: true, eps: 24, format: 'TV' },
    { id: 702, romaji: 'Hiru no Kaze', english: null, hour: 13, art: true, eps: 12, format: 'TV' },
    { id: 703, romaji: 'Yoru no Uta', english: 'Night Song', hour: 19, art: false, eps: null, format: 'ONA' },
    { id: 704, romaji: 'Mayonaka', english: 'Midnight', hour: 2, art: true, eps: 1, format: 'MOVIE' },
];
const dayRows = (dayStart) => DAY.map((d) => ({ episode: 3, airingAt: dayStart + d.hour * 3600, media: {
    id: d.id, title: { romaji: d.romaji, english: d.english }, coverImage: { large: d.art ? pic(230, 326, 'rel-' + d.id) : null, color: '#223344' },
    format: d.format, episodes: d.eps, status: 'RELEASING', genres: ['Drama'], popularity: 10,
    startDate: { year: 2026, month: 10, day: 1 }, seasonYear: 2026, isAdult: false } }));
const idOf = (name) => 9000 + [...String(name)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 90000, 7);
const nameMedia = (name) => ({ id: idOf(name), title: { romaji: name, english: null },
    coverImage: { large: world.brokenArt.has(name) ? BROKEN : pic(230, 326, 'name-' + idOf(name)), color: '#334455' },
    description: 'about it', genres: ['Drama'], format: 'TV', episodes: 12,
    startDate: { year: 2020, month: 1, day: 1 }, seasonYear: 2020, popularity: 5, isAdult: false });

function answer(req) {
    let u;
    try { u = new URL(req.url); } catch (e) { return null; }
    if (req.url.startsWith(PHONE)) return null;                                   // the page itself
    if (req.method === 'OPTIONS') return { status: 204, headers: CORS, body: '' };
    if (req.url.startsWith(BROKEN)) return { status: 404, headers: CORS, body: 'no' };

    if (u.hostname === 'graphql.anilist.co') {
        let j = {};
        try { j = JSON.parse(req.postData || '{}'); } catch (e) { /* answered as empty */ }
        const v = j.variables || {}, q = j.query || '';
        const aliases = Object.keys(v).filter((k) => /^s\d+$/.test(k));
        if (/airingSchedules/.test(q) && /coverImage/.test(q)) {                  // one day, for RELEASES
            world.al.push({ kind: 'day', cost: 1, refused: world.airing === 'refused' });
            if (world.airing === 'refused') return refusal(6);
            return json({ data: { Page: { pageInfo: { hasNextPage: false }, airingSchedules: dayRows(v.gt) } } });
        }
        if (/airingSchedules/.test(q)) {                                          // the week, for the dots on FAVS
            world.al.push({ kind: 'week', cost: 1 });
            return json({ data: { Page: { pageInfo: { hasNextPage: false }, airingSchedules: [] } } });
        }
        if (Array.isArray(v.ids)) {
            world.al.push({ kind: 'ids', cost: 1, n: v.ids.length });
            return json({ data: { Page: { media: [] } } });
        }
        if (aliases.length) {                                                     // details by name: charged one a name
            world.al.push({ kind: 'names', cost: aliases.length, names: aliases.map((k) => v[k]), refused: world.names === 'refused' });
            if (world.names === 'refused') return refusal(5);
            const data = {};
            for (const k of aliases) data['q' + k.slice(1)] = { media: [nameMedia(v[k])] };
            return json({ data });
        }
        world.al.push({ kind: typeof v.search === 'string' ? 'search' : 'other', cost: 1 });
        return json({ data: { Page: { pageInfo: { hasNextPage: false }, media: [], airingSchedules: [] }, Media: null } });
    }
    if (u.hostname === 'ani-mate.yasadevstudio.workers.dev') {
        if (u.pathname === '/api/search') {
            world.edge.push(u.searchParams.get('q'));
            return json({ results: Array.from({ length: 12 }, (_, i) => ({ id: 'edgeShow' + String(i + 1).padStart(2, '0') + 'aaaaaaa',
                                                                         name: 'Edge Show ' + String(i + 1).padStart(2, '0') })) });
        }
        if (u.pathname === '/api/episodes') return json({ episodes: ['1', '2', '3'] });
        return json({ ok: true, service: 'stand-in edge' });
    }
    if (u.hostname === 'api.allanime.day') return json({ data: { shows: { edges: [] }, queryPopular: { recommendations: [] } } });
    if (u.hostname === 'api.github.com') return json({ tag_name: 'v0.0.1', name: 'v0.0.1', html_url: '', body: '', assets: [] });
    if (u.hostname === 'api.jikan.moe') return json({ data: [] });
    if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) return { status: 200, headers: CORS.concat([{ name: 'Content-Type', value: 'text/css' }]), body: '' };
    world.strays.push(u.hostname);
    return json({ error: 'stand-in: nothing here' }, 503);
}

(async () => {
    const page = await cdp.open(CDP, 'about:blank');
    try {
        await page.intercept('http', answer);
        const size = (w, h) => page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
        await size(360, 780);
        /* The lists, and the two start-up panels already answered, put where the page
         * keeps them in a browser. Once: a reload must find what the page itself wrote. */
        const seed = { 'ani-mate-last-version': APP_VERSION, 'animate.sync.choice': 'later',
                       'animate_favorites.json': JSON.stringify(FAVS), 'animate_history.json': JSON.stringify(HISTORY) };
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source:
            'try { if (location.origin === ' + JSON.stringify(PHONE) + ' && !localStorage.getItem("__lists_seeded")) { const s = ' + JSON.stringify(seed)
            + '; for (const k of Object.keys(s)) localStorage.setItem(k, s[k]); localStorage.setItem("__lists_seeded", "1"); } } catch (e) {}' });

        const dismiss = `let n = 0; for (const b of document.querySelectorAll('button')) { const t = (b.textContent || '').trim().toUpperCase();
            if ((t === 'GOT IT' || t === 'NOT NOW' || t === 'LATER') && b.offsetParent) { b.click(); n++; } } return n;`;
        const load = async () => {
            await page.send('Page.navigate', { url: PHONE + '/index.html' });
            await page.until(`return typeof window.API === 'object' && !!document.getElementById('search-input') && document.readyState === 'complete' && window.__animateStarted === true;`, 15000);
            await page.settle(500);
            for (let i = 0; i < 3; i++) { if (!(await page.evalJs(dismiss))) break; await page.settle(400); }
        };
        const press = (tab) => page.evalJs(`const b = document.querySelector('[data-tab="${tab}"]'); if (!b) return false; b.click(); return true;`);
        const cards = (sel) => page.until(`return document.querySelectorAll('#results-container ${sel || '.result-card'}').length;`, 15000);
        const stored = (name) => page.evalJs(`try { return JSON.parse(localStorage.getItem(${JSON.stringify(name)}) || 'null'); } catch (e) { return 'unreadable'; }`);
        /* Every cover box in the list: whose it is, how big, what is in it, where its text starts. */
        const boxes = () => page.evalJs(`
            return [...document.querySelectorAll('#results-container .result-card')].filter((c) => c.offsetParent).map((c) => {
                const b = c.querySelector('.cover-wrap, .release-cover-wrap');
                const i = b && b.querySelector('img');
                const info = c.querySelector('.result-info');
                const r = b ? b.getBoundingClientRect() : null, ir = i ? i.getBoundingClientRect() : null;
                return { title: c.dataset.title || c.dataset.releaseTitle || '', box: r ? [Math.round(r.width), Math.round(r.height)] : null,
                         none: !!(b && b.classList.contains('cover-none')), img: ir ? [Math.round(ir.width), Math.round(ir.height)] : null,
                         natural: i ? [i.naturalWidth, i.naturalHeight] : null, src: i ? i.getAttribute('src').slice(-14) : '',
                         textAt: info ? Math.round(info.getBoundingClientRect().left) : -1, rowHeight: Math.round(c.getBoundingClientRect().height),
                         failed: c.dataset.coverFailed || '' };
            });`);
        const releasesText = () => page.evalJs(`return (document.getElementById('results-container').innerText || '').replace(/\\s+/g, ' ').trim();`);

        // ── the tab bar ───────────────────────────────────────────────────────────
        const bar = () => page.evalJs(`
            await document.fonts.ready;
            const bar = document.getElementById('tab-bar');
            const kids = [...bar.children].map((b) => { const r = document.createRange(); r.selectNodeContents(b);
                const box = b.getBoundingClientRect(), text = r.getBoundingClientRect();
                return { name: (b.textContent || '').trim().slice(0, 9) || b.id, left: Math.round(box.left), right: Math.round(box.right),
                         spill: Math.round(Math.max(0, text.right - box.right, box.left - text.left)), overflows: b.scrollWidth > b.clientWidth }; });
            return { client: bar.clientWidth, scroll: bar.scrollWidth, wide: window.innerWidth, kids };`);
        section('the tab bar on a 360px phone');
        await load();
        let b = await bar();
        ok(b.scroll <= b.client, 'the bar does not scroll sideways (' + b.scroll + 'px of content in ' + b.client + 'px; it was 384 in 360)');
        ok(b.kids.every((k) => !k.overflows && k.spill === 0), 'every word is inside its own tab: ' + b.kids.map((k) => k.name + (k.spill ? ' SPILLS ' + k.spill : '')).join(', '));
        ok(b.kids.length === 6 && b.kids[5].right <= b.wide && b.kids[5].right - b.kids[5].left >= 34,
           'and the sync button is on screen (ends at ' + b.kids[5].right + ' of ' + b.wide + ')');
        section('and on a 320px phone');
        await size(320, 700);
        await page.settle(400);
        b = await bar();
        ok(b.scroll <= b.client && b.kids.every((k) => !k.overflows && k.spill === 0) && b.kids[5].right <= b.wide,
           'the six still fit: ' + b.scroll + 'px in ' + b.client + 'px, the sync button ends at ' + b.kids[5].right);
        await size(360, 780);
        await page.settle(300);

        // ── RELEASES ─────────────────────────────────────────────────────────────
        section('RELEASES when AniList has had its thirty for the minute, and nothing is kept');
        world.airing = 'refused';
        await press('releases');
        await page.until(`return !!document.getElementById('rel-retry');`, 12000);
        let text = await releasesText();
        ok(/thirty questions a minute/.test(text) && /Asking again in \d+ s/.test(text), 'the tab says what is happening and when it asks again: "' + text.slice(-150) + '"');
        ok(!/^Error|Error: /.test(text), 'and not "Error: rate limited"');
        ok(await page.evalJs(`return !!document.getElementById('date-prev') && !!document.getElementById('date-next');`), 'the date bar is still there, to move to another day');
        const c1 = await page.evalJs(`return Number(document.getElementById('rel-wait').textContent);`);
        await page.settle(1300);
        const c2 = await page.evalJs(`const e = document.getElementById('rel-wait'); return e ? Number(e.textContent) : -1;`);
        ok(c1 >= 5 && c1 <= 10 && c2 < c1 && c2 >= 0, 'it counts down (' + c1 + ', then ' + c2 + ')');
        world.airing = 'ok';
        let n = await page.until(`return document.querySelectorAll('#results-container .release-card').length;`, 14000);
        ok(n === 4 && count('day') === 2, 'and asks again by itself: the four shows of the day are drawn with nothing pressed (' + n + ' cards, asked ' + count('day') + ' times)');

        section('a row of the schedule that has no art');
        await page.until(`return [...document.querySelectorAll('#results-container .cover-wrap img')].every((i) => i.complete && i.naturalWidth > 0);`, 8000);
        let bx = await boxes();
        const withArt = bx.filter((x) => x.img), noArt = bx.filter((x) => x.none);
        ok(withArt.length === 3 && noArt.length === 1 && noArt[0].title === 'Night Song', 'three covers and one empty box (' + noArt.map((x) => x.title).join() + ')');
        ok(bx.every((x) => x.box && x.box[0] === 48 && x.box[1] === 64), 'every row has the same 48x64 box, art or not: ' + JSON.stringify(bx.map((x) => x.box)));
        ok(new Set(bx.map((x) => x.textAt)).size === 1, 'so every title starts at the same place (' + [...new Set(bx.map((x) => x.textAt))].join(', ') + 'px)');
        ok(withArt.every((x) => x.img[0] === 48 && x.img[1] === 64 && x.natural[0] === 230), 'and a 230x326 picture is drawn at the size of the box');

        section('another day, and TRY NOW');
        world.airing = 'refused';
        await page.evalJs(`document.getElementById('date-next').click(); return 1;`);
        await page.until(`return !!document.getElementById('rel-retry');`, 12000);
        ok((await cards('.release-card')) === 0, 'the day before\'s rows are not left under the new date');
        world.airing = 'ok';
        const before = count('day');
        await page.settle(1200);
        await page.evalJs(`document.getElementById('rel-retry').click(); return 1;`);
        n = await page.until(`return document.querySelectorAll('#results-container .release-card').length;`, 14000);
        ok(n === 4, 'TRY NOW gets the day as soon as AniList will answer (' + n + ' cards)');
        await page.settle(7500);
        ok(count('day') === before + 1, 'and the countdown it replaced does not ask a second time (' + (count('day') - before) + ' request)');
        await page.evalJs(`document.getElementById('date-prev').click(); return 1;`);
        n = await page.until(`return document.querySelectorAll('#results-container .release-card').length;`, 8000);
        ok(n === 4 && count('day') === before + 1, 'going back to a day read a moment ago asks nothing');

        section('RELEASES from the copy kept of the day');
        /* Twenty minutes pass, and the app is started again: the copy on the phone is
         * past its five minutes, and AniList is refusing. */
        const aged = await page.evalJs(`
            const j = JSON.parse(localStorage.getItem('animate_airing_v1') || 'null');
            if (!j || !j.days) return 0;
            let n = 0;
            for (const k of Object.keys(j.days)) { j.days[k].at = Date.now() - 20 * 60 * 1000; if (j.days[k].data[0]) j.days[k].data[0].title = 'Kept Copy Show'; n++; }
            localStorage.setItem('animate_airing_v1', JSON.stringify(j));
            return n;`);
        ok(aged >= 2, 'each day that was read is kept on the phone (' + aged + ' days)');
        world.airing = 'refused';
        await load();
        await press('releases');
        await page.until(`return !!document.querySelector('#results-container .releases-note');`, 12000);
        text = await releasesText();
        n = await cards('.release-card');
        ok(n === 4 && /Kept Copy Show/.test(text), 'the kept copy is drawn: four cards, where there used to be an error and none');
        ok(/AniList is busy right now/.test(text) && /as it was read at \d/.test(text) && /Asking again in \d+ s/.test(text),
           'and the tab says so, when it was read, and when it asks again: "' + text.slice(text.indexOf('AniList is busy'), text.indexOf('AniList is busy') + 110) + '"');
        world.airing = 'ok';
        const fresh = await page.until(`return !document.querySelector('#results-container .releases-note') && !/Kept Copy Show/.test(document.getElementById('results-container').innerText);`, 14000);
        ok(fresh && (await cards('.release-card')) === 4, 'when AniList answers again the fresh day replaces it and the note goes');

        // ── a search, and art that arrives later ───────────────────────────────────
        section('a search: what it asks AniList, and cards whose art arrives later');
        world.names = 'refused';
        const al0 = world.al.length;
        await press('search');
        await page.evalJs(`const i = document.getElementById('search-input'); i.value = 'edge';
            i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true;`);
        n = await cards();
        const spent = world.al.slice(al0);
        const nameAsks = () => world.al.slice(al0).filter((r) => r.kind === 'names');
        ok(n === 12, 'twelve rows from the edge draw twelve cards, with AniList refusing the details (' + n + ')');
        ok(nameAsks().length === 1 && nameAsks()[0].names.length <= 8 && spent.reduce((a, r) => a + r.cost, 0) <= 9,
           'the search asked AniList for 9 of its 30 at most: one search and ' + (nameAsks()[0] || { names: [] }).names.length + ' names (it was 25 names, charged 25)');
        bx = await boxes();
        ok(bx.length === 12 && bx.every((x) => x.none && x.box[0] === 48 && x.box[1] === 64), 'every card has its empty box');
        world.names = 'ok';
        await page.until(`return document.querySelectorAll('#results-container .cover-wrap img').length >= 5;`, 24000, 500);
        await page.settle(600);
        bx = await boxes();
        const got = bx.filter((x) => x.img);
        ok(got.length >= 5, 'the art arrives by itself once AniList will answer: ' + got.length + ' of 12 so far');
        ok(nameAsks().every((r) => r.names.length <= 8) && nameAsks().length === 2,
           'in one more request of a few names, and none while AniList wanted to be left alone (' + nameAsks().map((r) => r.names.length).join(' + ') + ' names)');
        const bad = bx.find((x) => x.title === 'Edge Show 02');
        ok(bad && !bad.img && bad.none && bad.failed === '1', 'a cover that will not load leaves the empty box, not a broken picture');
        ok(bx.every((x) => x.box[0] === 48 && x.box[1] === 64) && new Set(bx.map((x) => x.textAt)).size === 1, 'and no card moved when the art came in');

        // ── FAVS and CONTINUE ───────────────────────────────────────────────────────
        section('FAVS: the cover box');
        await load();
        const al1 = world.al.length;
        await press('favs');
        await cards();
        bx = await boxes();
        ok(bx.length === 3 && bx.every((x) => x.box && x.box[0] === 100 && x.box[1] === 141), 'every favorite has a 100x141 box: ' + JSON.stringify(bx.map((x) => x.box)));
        await page.until(`return [...document.querySelectorAll('#results-container .release-cover-wrap img')].every((i) => i.complete && i.naturalWidth > 0);`, 8000);
        bx = await boxes();
        const big = bx.find((x) => x.title === 'Fav Big Art');
        ok(big && big.img && big.img[0] === 100 && big.img[1] === 141 && big.natural[0] === 230,
           'a 230x326 picture is drawn 100x141 (it was drawn 230x326, most of the screen): ' + JSON.stringify(big && big.img));
        ok(bx.every((x) => x.rowHeight <= 175), 'so no row is taller than its neighbors (' + bx.map((x) => x.rowHeight).join(', ') + 'px)');
        const lone = () => page.until(`const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'Fav No Art');
            const i = c && c.querySelector('.release-cover-wrap img'); return i ? i.className + '|' + i.getAttribute('src').slice(-14) : '';`, 12000, 300);
        const late = await lone();
        ok(/^release-cover\|/.test(late), 'the favorite stored without art gets it (' + late + ')');
        /* ⛔ To sync, a favorite that changed is an edit, and an edit overrules a removal
         * made on another device. A cover learned in the background must not be one. */
        const favs = await stored('animate_favorites.json');
        ok(Array.isArray(favs) && favs.length === 3 && JSON.stringify(favs) === JSON.stringify(FAVS),
           'and the stored favorites are untouched: a cover learned in the background is not an edit for sync to send');

        section('CONTINUE: every row has a cover');
        await press('continue');
        await cards();
        bx = await boxes();
        ok(bx.length === 3 && bx.every((x) => x.box && x.box[0] === 48 && x.box[1] === 64), 'three rows, three boxes (CONTINUE drew no cover at all)');
        ok(!!(bx.find((x) => x.title === 'Fav Big Art') || {}).img, 'a show that is also a favorite uses the favorite\'s cover');
        ok(!!(bx.find((x) => x.title === 'History Own Art') || {}).img, 'a history row that has its own cover uses it');
        await page.until(`const c = [...document.querySelectorAll('#results-container .result-card')].find((x) => x.dataset.title === 'History No Art');
            return !!(c && c.querySelector('.cover-wrap img'));`, 12000, 300);
        bx = await boxes();
        ok(!!(bx.find((x) => x.title === 'History No Art') || {}).img, 'a row with neither gets its art a moment later');
        const history = await stored('animate_history.json');
        ok(Array.isArray(history) && JSON.stringify(history) === JSON.stringify(HISTORY), 'and the stored history is untouched too: the page writes nothing in the background');
        const asked = world.al.slice(al1).filter((r) => r.kind === 'names');
        ok(asked.length === 2 && asked.every((r) => r.names.length === 1), 'for one question a show: ' + JSON.stringify(asked.map((r) => r.names[0])));

        section('and the next time the app is opened');
        const al2 = world.al.length;
        await load();
        await press('continue');
        await cards();
        await page.settle(1500);
        bx = await boxes();
        ok(bx.length === 3 && bx.every((x) => x.img), 'all three covers are there at once');
        await press('favs');
        await cards();
        await page.settle(1500);
        bx = await boxes();
        ok(bx.length === 3 && bx.every((x) => x.img), 'and all three favorites');
        ok(world.al.slice(al2).filter((r) => r.kind === 'names').length === 0, 'with no question to AniList about any of them');
        const start = world.al.slice(al2);
        ok(start.reduce((a, r) => a + r.cost, 0) <= 2, 'opening the app and two tabs cost AniList ' + start.reduce((a, r) => a + r.cost, 0) + ' of its 30 ('
           + (start.map((r) => r.kind).join(', ') || 'nothing') + ')');

        section('all the way through');
        ok(page.thrown.length === 0, 'nothing was thrown' + (page.thrown.length ? ': ' + JSON.stringify(page.thrown.slice(0, 4)) : ''));
        const strays = [...new Set(world.strays)];
        ok(strays.length === 0, 'and the page asked no outside address this suite did not expect' + (strays.length ? ': ' + strays.join(', ') : ''));
    } catch (e) {
        fails++;
        console.log('  THREW ' + (e && e.stack || e));
    }
    console.log('\n  ' + passes + ' passing, ' + fails + ' failing\n');
    await page.close();
    process.exit(fails ? 1 : 0);
})();
