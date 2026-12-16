// YASA PRESENTS
/* What the desktop server's search does in front of sources that count, refuse and fail.
 *
 *     node tests/server-search.test.js
 *
 * No request leaves this machine. AllAnime, AniList and HiAnime are each played by a
 * stand-in in this file, and the server is pointed at them through its test addresses
 * (ANI_MATE_TEST_ALLANIME, ANI_MATE_TEST_ANILIST) and ANI_MATE_HIANIME.
 *
 * ⛔ THE ALLANIME STAND-IN COUNTS THE WAY ALLANIME WAS MEASURED TO COUNT on 2026-11-12:
 * ten searches in a window, six episode lists in a window, and after that HTTP 200 with
 * {"errors":[{"message":"Too many requests, please try again in N seconds."}]}. The
 * window here is two seconds instead of ten so the suite does not take a minute; the
 * server reads the wait out of the message, so it follows whatever the source says.
 *
 * WHAT IT CHECKS, each one seen on 2026-11-12:
 *   - three searches back to back are all answered, and the server never makes the
 *     source refuse (one search used to spend nine of the ten; the third came back empty)
 *   - a lookup for a title AllAnime does not carry brings nothing in from another source
 *     (it brought the same season back a second time, under another id and name)
 *   - a search already answered is not asked again
 *   - when someone else has used the budget, the search waits it out; it does not come
 *     back empty and it does not switch source
 *   - when AllAnime gives no answer at all, the search falls through to HiAnime
 *     (audit row 19), and the lookups do not each wait for a dead source
 *   - a refused episode list is waited out too
 *   - favorites past the 25th get their details, and they are written down (row 18)
 *   - a search with 22 rows asks AniList twice, not six times (it allows 30 a minute,
 *     and six ordinary searches in a row were measured spending 28)
 *   - a refusal from AniList is not an empty answer, and quiets every caller
 *   - POST /favorites/refresh asks about the library in two requests, not thirty, and
 *     does not ask again about a name AniList has no English title for
 */
'use strict';
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const env = require(path.join(__dirname, '..', 'scripts', 'test-env.js'));

let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) { passes++; console.log('  ok    ' + msg); }
                            else { fails++; console.log('  FAIL  ' + msg); } };
const section = (t) => console.log('\n' + t + ':');

// ── what the stand-ins know ──────────────────────────────────────────────────────────
const AA = {
    'apothecary diaries': [['aaApothecaryS1xxxx', 'Kusuriya no Hitorigoto', 24],
                           ['aaApothecaryS2xxxx', 'Kusuriya no Hitorigoto 2nd Season', 24],
                           ['aaApothecaryS3xxxx', 'Kusuriya no Hitorigoto 3rd Season', 6]],
    'beastars': [['aaBeastarsS1xxxxxx', 'Beastars', 12], ['aaBeastarsS2xxxxxx', 'Beastars Season 2', 12],
                 ['aaBeastarsFinal1xx', 'BEASTARS FINAL SEASON Part 1', 12],
                 ['aaBeastarsFinal2xx', 'BEASTARS FINAL SEASON Part 2', 12]],
    'frieren': [['aaFrierenS1xxxxxxx', 'Sousou no Frieren', 28]],
    /* The first week of a season: one episode out of each. A TV show of twelve, a TV show
     * whose length is not announced, a film, and a row AniList does not know. */
    'premiere': [['aaPremiereTwelvexx', 'Premiere Twelve', 1], ['aaPremiereOpenxxxx', 'Premiere Open', 1],
                 ['aaPremiereFilmxxxx', 'Premiere Film', 1], ['aaPremiereOddxxxxx', 'Premiere Oddity', 1],
                 ['aaPremiereLongxxxx', 'Premiere Long', 3]],
    /* 22 rows AniList's search knows nothing about: each needs its details looked up. */
    'many shows': Array.from({ length: 22 }, (_, i) =>
        ['manyShow' + String(i + 1).padStart(2, '0') + 'abcd', 'Many Show ' + String(i + 1).padStart(2, '0'), 12 + i]),
};
const media = (id, romaji, english, extra) => Object.assign({
    id, title: { romaji, english }, coverImage: { large: 'http://127.0.0.1/c/' + id + '.jpg', color: '#334455' },
    description: 'about ' + romaji, format: 'TV', episodes: 12, status: 'FINISHED', genres: ['Drama', 'Mystery'],
    isAdult: false, popularity: 1000 + id, startDate: { year: 2020, month: 1, day: 1 }, seasonYear: 2020,
    synonyms: [], tags: [], relations: { edges: [] },
}, extra || {});
/* Nine titles AniList lists for the search that AllAnime's own answer did not name. Each
 * one costs the old code a lookup. */
const EXTRAS = ['Maomao no Hitorigoto', 'Maomao no Hitorigoto 2nd Season', 'Kusuriya Gaiden A', 'Kusuriya Gaiden B',
                'Kusuriya Gaiden C', 'Kusuriya Gaiden D', 'Kusuriya Gaiden E', 'Kusuriya Gaiden F', 'Kusuriya Gaiden G'];
const ANI = {
    /* The second season's synopsis names the show again and again, as AniList's does. */
    'apothecary diaries': [media(161645, 'Kusuriya no Hitorigoto', 'The Apothecary Diaries', { description: 'Maomao, the daughter of an apothecary, is sold to the rear palace and solves what puzzles its court.' }),
                           media(176301, 'Kusuriya no Hitorigoto 2nd Season', 'The Apothecary Diaries Season 2', {
                               description: 'The second season of The Apothecary Diaries. The apothecary diaries continue: an apothecary, her diaries, and more of the apothecary diaries the court whispers about. Apothecary diaries, again.' }),
                           media(185660, 'Kusuriya no Hitorigoto 3rd Season', 'The Apothecary Diaries Season 3')]
        .concat(EXTRAS.map((t, i) => media(900 + i, t, null, { format: 'ONA' }))),
    'beastars': [media(107660, 'BEASTARS', 'BEASTARS'), media(114194, 'BEASTARS 2nd Season', 'BEASTARS Season 2'),
                 media(155783, 'BEASTARS FINAL SEASON', 'BEASTARS Final Season'),
                 media(155784, 'Beastars Gaiden A', null), media(155785, 'Beastars Gaiden B', null)],
    'frieren': [media(154587, 'Sousou no Frieren', 'Frieren: Beyond Journey\'s End')],
    'premiere': [media(3001, 'Premiere Twelve', null, { status: 'RELEASING' }), media(3002, 'Premiere Open', null, { episodes: null, status: 'RELEASING' }),
                 media(3003, 'Premiere Film', null, { format: 'MOVIE', episodes: 1 }),
                 media(3005, 'Premiere Long', null, { episodes: 24, status: 'RELEASING' })],
};
/* The same show asked for with its season named: both sources answer with the same rows. */
AA['apothecary diaries season 2'] = AA['apothecary diaries'];
ANI['apothecary diaries season 2'] = ANI['apothecary diaries'];
const HI = { beastars: [['beastars-5001', 'Beastars'], ['beastars-season-2-5002', 'Beastars Season 2']] };

/** One HTTP server playing all three sources. Its state is the test's to read and set. */
function makeSources() {
    const s = {
        windowMs: 2000,
        shows: { max: 10, start: 0, n: 0, asked: [], refused: 0 },
        show:  { max: 6,  start: 0, n: 0, asked: [], refused: 0 },
        allanimeDown: false,
        anilist: { requests: 0, searches: [], detailTitles: [], detailRequests: 0, nameRequests: 0, names: [],
                   idRequests: 0, ids: [], charged: 0, refused: 0, biggest: 0 },
        /* AniList's own count, as measured 2026-12-15: thirty a minute for the address,
         * ONE PER ALIASED ROOT FIELD of a request, and a request that does not fit what
         * is left is refused whole. */
        al: { max: 30, left: 30, start: 0, windowMs: 60000 },
        anilistRefuse: false,
        hianime: { searches: [], lists: 0 },
    };
    const counted = (b, what) => {
        const now = Date.now();
        if (!b.start || now - b.start >= s.windowMs) { b.start = now; b.n = 0; }
        b.asked.push(what);
        if (b.n >= b.max) {
            b.refused++;
            const left = Math.max(1, Math.ceil((b.start + s.windowMs - now) / 1000));
            return { errors: [{ message: 'Too many requests, please try again in ' + left + ' seconds.',
                                extensions: { code: 'INTERNAL_SERVER_ERROR' } }], data: null };
        }
        b.n++;
        return null;
    };
    s.fill = (kind) => { s[kind].start = Date.now(); s[kind].n = s[kind].max; };

    s.server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
            const send = (code, obj, type, headers) => {
                const out = typeof obj === 'string' ? obj : JSON.stringify(obj);
                res.writeHead(code, Object.assign({ 'Content-Type': type || 'application/json' }, headers || {}));
                res.end(out);
            };
            const u = new URL(req.url, 'http://x');
            if (u.pathname === '/allanime') {
                if (s.allanimeDown) { s.shows.asked.push('(down)'); return send(403, '<html><title>Just a moment...</title></html>', 'text/html'); }
                let j = {}; try { j = JSON.parse(body); } catch (e) { /* answered as empty */ }
                const v = j.variables || {};
                if (v.search) {
                    const q = String(v.search.query || '').toLowerCase();
                    const refusal = counted(s.shows, q);
                    if (refusal) return send(200, refusal);
                    const rows = AA[q] || [];
                    return send(200, { data: { shows: { edges: rows.map(([id, name, n]) =>
                        ({ _id: id, name, availableEpisodes: { sub: n, dub: 0 } })) } } });
                }
                if (v.showId && !v.episodeString) {
                    const refusal = counted(s.show, v.showId);
                    if (refusal) return send(200, refusal);
                    return send(200, { data: { show: { _id: v.showId, availableEpisodesDetail: { sub: ['3', '1', '2'], dub: [] } } } });
                }
                return send(200, { data: {} });
            }
            if (u.pathname === '/anilist') {
                s.anilist.requests++;
                let j = {}; try { j = JSON.parse(body); } catch (e) { /* answered as empty */ }
                const v = j.variables || {};
                const aliases = Object.keys(v).filter((k) => /^s\d+$/.test(k));
                /* The charge: one per aliased root field, one for anything else. */
                const cost = Math.max(1, aliases.length);
                const now = Date.now();
                if (!s.al.start || now - s.al.start >= s.al.windowMs) { s.al.start = now; s.al.left = s.al.max; }
                if (s.anilistRefuse || cost > s.al.left) {
                    s.anilist.refused++;
                    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '30',
                                         'X-RateLimit-Limit': '30', 'X-RateLimit-Remaining': '0' });
                    return res.end('{"data":null,"errors":[{"message":"Too Many Requests.","status":429}]}');
                }
                s.al.left -= cost;
                s.anilist.charged += cost;
                s.anilist.biggest = Math.max(s.anilist.biggest, cost);
                const H = { 'X-RateLimit-Limit': String(s.al.max), 'X-RateLimit-Remaining': String(s.al.left) };
                const favN = (name) => /^Favorite (\d+)$/.exec(String(name));
                /* Favorites 7 and 29 are shows AniList has never heard of. */
                const favKnown = (n) => n && n[1] !== '07' && n[1] !== '29';
                const favMedia = (n) => ({
                    id: 5000 + Number(n), title: { romaji: 'Favorite ' + n, english: null },
                    coverImage: { large: 'http://127.0.0.1/c/f' + n + '.jpg', color: '#112233' },
                    description: 'about Favorite ' + n, genres: ['Action', 'Fantasy'], format: 'TV', episodes: 12,
                    startDate: { year: 2001, month: 4, day: Number(n) }, seasonYear: 2001, popularity: 77, isAdult: false,
                });
                /* Details BY ID: any number of shows in one root field. */
                if (Array.isArray(v.ids)) {
                    s.anilist.idRequests++;
                    const all = Object.values(ANI).flat();
                    const out = [];
                    for (const id of v.ids) {
                        s.anilist.ids.push(id);
                        const m = all.find((x) => x.id === id);
                        if (m) { out.push(m); continue; }
                        const n = String(id - 5000).padStart(2, '0');
                        if (id > 5000 && id <= 5099 && favKnown([null, n])) {
                            /* Asked by id, AniList also says the English name. */
                            out.push(Object.assign(favMedia(n), { title: { romaji: 'Favorite ' + n, english: 'Favorite ' + n + ' (EN)' } }));
                        }
                    }
                    return send(200, { data: { Page: { media: out } } }, null, H);
                }
                /* English names for the library: three hits to a name, and the right one
                 * is the hit whose name matches, not the first. */
                if (aliases.length && /perPage:\s*3/.test(j.query || '')) {
                    s.anilist.nameRequests++;
                    const data = {};
                    for (const k of aliases) {
                        s.anilist.names.push(v[k]);
                        const n = favN(v[k]);
                        data['q' + k.slice(1)] = { media: favKnown(n) ? [
                            { id: 9000 + Number(n[1]), title: { romaji: 'Something Else', english: 'Wrong Show' }, coverImage: { large: 'http://127.0.0.1/c/wrong.jpg' } },
                            { id: 5000 + Number(n[1]), title: { romaji: v[k], english: v[k] + ' (EN)' }, coverImage: { large: 'http://127.0.0.1/c/n' + n[1] + '.jpg' } },
                        ] : [] };
                    }
                    return send(200, { data }, null, H);
                }
                /* The week of airings for the new-episode dots (the query that asks for
                 * names only): an episode every fifteen minutes, fifty to a page, oldest
                 * first. The show airing is "Favorite 01" to "Favorite 40", in turn. */
                if (s.week && /airingSchedules/.test(j.query || '') && !/coverImage/.test(j.query || '')) {
                    s.anilist.weekPages++;
                    s.anilist.weekFrom.push(v.gt);
                    const all = [];
                    for (let at = Math.ceil((v.gt + 1) / 900) * 900; at < v.lt; at += 900) {
                        const n = String((at / 900) % 40 + 1).padStart(2, '0');
                        all.push({ episode: 3, airingAt: at, media: { id: 5000 + Number(n), title: { romaji: 'Favorite ' + n, english: null } } });
                    }
                    const page = v.page || 1;
                    return send(200, { data: { Page: { pageInfo: { hasNextPage: all.length > page * 50 },
                                                       airingSchedules: all.slice((page - 1) * 50, page * 50) } } }, null, H);
                }
                if (typeof v.search === 'string') {
                    s.anilist.searches.push(v.search);
                    return send(200, { data: { Page: { media: ANI[v.search.toLowerCase()] || [] } } }, null, H);
                }
                /* Details BY NAME: one aliased root field a title. */
                if (aliases.length) {
                    s.anilist.detailRequests++;
                    const data = {};
                    for (const k of aliases) {
                        s.anilist.detailTitles.push(v[k]);
                        const n = favN(v[k]);
                        data['q' + k.slice(1)] = { media: favKnown(n) ? [favMedia(n[1])] : [] };
                    }
                    return send(200, { data }, null, H);
                }
                return send(200, { data: { Page: { pageInfo: { hasNextPage: false }, media: [], airingSchedules: [] } } }, null, H);
            }
            if (u.pathname === '/hianime/search') {
                const q = String(u.searchParams.get('keyword') || '').toLowerCase();
                s.hianime.searches.push(q);
                const rows = Object.keys(HI).filter((k) => q.includes(k)).flatMap((k) => HI[k]);
                return send(200, '<html><body>' + rows.map(([slug, name]) =>
                    '<div class="flw-item"><h3 class="film-name">\n<a href="/watch/' + slug + '" title="' + name + '">' + name + '</a></h3></div>').join('')
                    + '<div id="main-sidebar"></div></body></html>', 'text/html');
            }
            if (u.pathname.startsWith('/hianime/api/theme/episode/list/')) {
                s.hianime.lists++;
                return send(200, { html: '<a data-number="1" data-id="9001"></a><a data-number="2" data-id="9002"></a>' });
            }
            send(404, { error: 'the stand-in has no ' + u.pathname });
        });
    });
    return s;
}

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'animate-search-'));
    const servers = [];
    const src = makeSources();
    await new Promise((r) => src.server.listen(0, '127.0.0.1', r));
    const SRC = 'http://127.0.0.1:' + src.server.address().port;
    let seq = 0;
    /** A new server on an empty data folder: its request count starts clean. */
    async function boot(seed, again) {
        /* `again`: a data folder an earlier server of this run wrote, started on anew:
         * what that server learned and kept is on disk, its request count is not. */
        const dataDir = again || path.join(tmp, 'data-' + (++seq));
        if (!again) {
            fs.mkdirSync(dataDir, { recursive: true });
            fs.writeFileSync(path.join(dataDir, 'ani-mate-favorites.json'), JSON.stringify(seed || []));
            fs.writeFileSync(path.join(dataDir, 'ani-mate-history.json'), '[]');
        }
        const sv = await env.appServer(dataDir, {
            ANI_MATE_TEST_ALLANIME: SRC + '/allanime',
            ANI_MATE_TEST_ANILIST: SRC + '/anilist',
            ANI_MATE_HIANIME: SRC + '/hianime',
        });
        servers.push(sv);
        sv.dataDir = dataDir;
        sv.get = async (p) => {
            const t0 = Date.now();
            const r = await fetch(sv.url.replace(/\/+$/, '') + p, { signal: AbortSignal.timeout(40000) });
            const j = await r.json();
            return { status: r.status, body: j, ms: Date.now() - t0 };
        };
        sv.post = async (p, body) => {
            const r = await fetch(sv.url.replace(/\/+$/, '') + p, { method: 'POST', body: JSON.stringify(body || {}),
                headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(40000) });
            return { status: r.status, body: await r.json() };
        };
        /** Stop this server and wait for it to be gone (it writes what it kept on the way). */
        sv.stop = () => new Promise((res) => {
            if (sv.child.exitCode !== null) return res();
            sv.child.once('exit', () => res());
            setTimeout(() => { try { sv.child.kill('SIGTERM'); } catch (e) { /* gone */ } }, 3400);
        });
        return sv;
    }
    const reset = () => {
        for (const k of ['shows', 'show']) { src[k].start = 0; src[k].n = 0; src[k].asked = []; src[k].refused = 0; }
        src.allanimeDown = false;
        src.anilist = { requests: 0, searches: [], detailTitles: [], detailRequests: 0, nameRequests: 0, names: [],
                        idRequests: 0, ids: [], charged: 0, refused: 0, biggest: 0, weekPages: 0, weekFrom: [] };
        src.week = false;
        src.al.left = src.al.max; src.al.start = 0;
        src.anilistRefuse = false;
        src.hianime = { searches: [], lists: 0 };
    };
    const ids = (r) => (r.body.results || []).map((x) => x.id);
    const isAllAnimeId = (id) => /^[A-Za-z0-9]{8,32}$/.test(String(id));

    try {
        // ── three searches, back to back ───────────────────────────────────────────
        section('three searches back to back');
        {
            const sv = await boot();
            reset();
            const a = await sv.get('/search?q=' + encodeURIComponent('apothecary diaries'));
            const b = await sv.get('/search?q=beastars');
            const c = await sv.get('/search?q=frieren');
            ok(AA['apothecary diaries'].every(([id]) => ids(a).includes(id)), 'the first has AllAnime\'s three seasons (' + ids(a).length + ' rows)');
            ok(AA.beastars.every(([id]) => ids(b).includes(id)), 'the second, straight after, has all four of its rows (' + ids(b).length + ')');
            ok(AA.frieren.every(([id]) => ids(c).includes(id)), 'and the third has its row (' + ids(c).length + ')');
            ok(src.shows.refused === 0, 'AllAnime refused nothing: the server stayed inside the count (' + src.shows.asked.length + ' searches sent, ' + src.shows.refused + ' refused)');
            ok(src.shows.asked.length <= 10, 'ten or fewer searches were sent for all three (' + src.shows.asked.length + ')');
            const lookups = src.shows.asked.filter((q) => EXTRAS.some((t) => t.toLowerCase() === q));
            ok(lookups.length === 6, 'of the nine titles only AniList named, six were looked up and three left for later (' + lookups.length + ')');
            ok(a.ms < 4000 && b.ms < 4000 && c.ms < 4000, 'none of them waited (' + [a.ms, b.ms, c.ms].join(', ') + ' ms)');

            section('a title AllAnime does not carry');
            const all = ids(a).concat(ids(b), ids(c));
            ok(all.every(isAllAnimeId), 'every row of all three searches is an AllAnime row');
            ok(src.hianime.searches.length === 0, 'and HiAnime was not asked for anything (' + src.hianime.searches.length + ' requests)');
            const s3 = (a.body.results || []).filter((r) => /3rd season|season 3/i.test(r.name));
            ok(s3.length === 1, 'season 3 is listed once: ' + JSON.stringify(s3.map((r) => r.name)));

            section('the same search again');
            const sentBefore = src.shows.asked.filter((q) => q === 'apothecary diaries').length;
            const again = await sv.get('/search?q=' + encodeURIComponent('apothecary diaries'));
            ok(AA['apothecary diaries'].every(([id]) => ids(again).includes(id)), 'answers the same rows');
            ok(src.shows.asked.filter((q) => q === 'apothecary diaries').length === sentBefore && sentBefore === 1,
               'without asking AllAnime for it a second time (sent ' + sentBefore + ' time)');
            ok(src.shows.refused === 0, 'and still nothing refused');
        }

        // ── someone else spent the budget ──────────────────────────────────────────
        section('the budget was spent by someone else (a phone on the same network)');
        {
            const sv = await boot();
            reset();
            src.fill('shows');
            const r = await sv.get('/search?q=beastars');
            ok(AA.beastars.every(([id]) => ids(r).includes(id)), 'the search still comes back with AllAnime\'s rows (' + ids(r).length + ')');
            ok(src.shows.refused >= 1, 'after being refused (' + src.shows.refused + ')');
            ok(r.ms >= 1000, 'and waiting the time the refusal named (' + r.ms + ' ms)');
            ok(ids(r).every(isAllAnimeId) && src.hianime.searches.length === 0, 'it did not switch to another source');
        }

        // ── no answer at all ───────────────────────────────────────────────────────
        section('AllAnime gives no answer (audit row 19)');
        {
            const sv = await boot();
            reset();
            src.allanimeDown = true;
            const r = await sv.get('/search?q=beastars');
            const rows = r.body.results || [];
            ok(rows.length === 2 && rows.every((x) => x.provider === 'HiAnime'),
               'the search shows what HiAnime has, marked as HiAnime\'s: ' + JSON.stringify(rows.map((x) => x.id)));
            ok(src.shows.asked.length === 2, 'AllAnime was asked twice (the search and one retry), not once per lookup (' + src.shows.asked.length + ')');
            ok(src.hianime.searches.length === 1, 'and HiAnime once (' + src.hianime.searches.length + ')');
            ok(r.ms < 6000, 'in ' + r.ms + ' ms');
            const eps = await sv.get('/episodes?id=' + encodeURIComponent(rows[0] ? rows[0].id : 'x') + '&title=' + encodeURIComponent(rows[0] ? rows[0].name : 'x'));
            ok(Array.isArray(eps.body.episodes) && eps.body.episodes.length === 2,
               'a row found that way lists its episodes: ' + JSON.stringify(eps.body.episodes) + (eps.body.error ? ' (' + eps.body.error + ')' : ''));
            src.allanimeDown = false;
            const back = await sv.get('/search?q=frieren');
            ok(AA.frieren.every(([id]) => ids(back).includes(id)), 'and the next search is AllAnime\'s again as soon as it answers');
        }

        // ── a refused episode list ─────────────────────────────────────────────────
        section('a refused episode list');
        {
            const sv = await boot();
            reset();
            src.fill('show');
            const r = await sv.get('/episodes?id=aaBeastarsS1xxxxxx&title=Beastars');
            ok(JSON.stringify(r.body.episodes) === JSON.stringify(['1', '2', '3']),
               'is waited out and answered by AllAnime, in order: ' + JSON.stringify(r.body.episodes));
            ok(src.show.refused >= 1 && r.ms >= 1000, 'after ' + src.show.refused + ' refusal and ' + r.ms + ' ms');
            ok(src.hianime.searches.length === 0, 'without going to another source for the list');
            const refusedBefore = src.show.refused;
            const many = [];
            for (let i = 0; i < 8; i++) many.push(sv.get('/episodes?id=aaBeastarsS1xxxxxx&title=Beastars'));
            const got = await Promise.all(many);
            ok(got.every((g) => (g.body.episodes || []).length === 3), 'eight lists asked at once are all answered');
            ok(src.show.refused === refusedBefore, 'and the server did not make the source refuse again');
        }

        // ── what a search costs AniList ────────────────────────────────────────────
        section('what one search spends of AniList\'s thirty a minute (it charges one per name, measured 2026-12-15)');
        {
            const sv = await boot();
            reset();
            const r = await sv.get('/search?q=' + encodeURIComponent('many shows'));
            ok((r.body.results || []).length === 22, 'a search that returns 22 rows AniList\'s search did not name (' + (r.body.results || []).length + ')');
            ok(src.anilist.refused === 0, 'AniList refused nothing');
            ok(src.anilist.detailTitles.length === 8, 'eight of them are asked about by name, not all 22 (' + src.anilist.detailTitles.length + ')');
            ok(src.anilist.charged <= 9, 'which AniList charges 9 of its 30 for: the search and eight names (' + src.anilist.charged + '). The 25-name request was charged 25');
            ok(src.anilist.biggest <= 10, 'no request carries more than ten names (' + src.anilist.biggest + ')');
            const r2 = await sv.get('/search?q=beastars');
            const b1 = (r2.body.results || []).find((x) => x.name === 'Beastars');
            ok(b1 && b1.cover && b1.anilist_id === 107660, 'so the next search, a moment later, still gets its covers and ids from AniList');
            const r3 = await sv.get('/search?q=' + encodeURIComponent('many shows'));
            ok((r3.body.results || []).length === 22 && new Set(src.anilist.detailTitles).size === src.anilist.detailTitles.length,
               'the same search again asks about the NEXT names and about nobody twice (' + src.anilist.detailTitles.length + ' asked, '
               + new Set(src.anilist.detailTitles).size + ' different)');
            ok(src.anilist.refused === 0 && src.al.left >= 10,
               'three searches in a row leave ' + src.al.left + ' of the 30 for whatever is asked next (the RELEASES tab needs 1)');
            const rel = await sv.get('/releases?date=2026-12-15&tz=360');
            ok(rel.status === 200 && Array.isArray(rel.body.results), 'and the RELEASES tab is answered: HTTP ' + rel.status);
        }

        section('a row that has an AniList id gets its details by id: one request, charged 1, however many');
        {
            const sv = await boot();
            reset();
            const r = await sv.get('/search?q=' + encodeURIComponent('apothecary diaries'));
            const rows = r.body.results || [];
            const s3 = rows.find((x) => x.name === 'Kusuriya no Hitorigoto 3rd Season');
            ok(s3 && s3.cover && s3.title_english === 'The Apothecary Diaries Season 3' && s3.anilist_format === 'TV',
               'a search row carries its cover, English name and format: ' + JSON.stringify(s3 && [!!s3.cover, s3.title_english, s3.anilist_format]));
            ok(src.anilist.detailRequests === 0, 'without one lookup by name (' + src.anilist.detailRequests + ')');
            const m = await sv.post('/meta', { ids: [107660, 114194, 155783, 999999], names: [] });
            ok(m.status === 200 && m.body.byId['107660'] && m.body.byId['107660'].cover && m.body.byId['114194']
               && !m.body.byId['999999'], 'POST /meta answers for three ids AniList knows and not for one it does not');
            ok(src.anilist.idRequests === 1 && src.anilist.ids.length === 4, 'having asked AniList once, for all four (' + src.anilist.idRequests + ' request, ' + src.anilist.ids.length + ' ids)');
            const before = src.anilist.requests;
            const m2 = await sv.post('/meta', { ids: [107660, 114194, 155783, 999999], names: [] });
            ok(m2.body.pending === 0 && src.anilist.requests === before, 'asked again, it answers from what it kept and sends nothing (pending ' + m2.body.pending + ')');
        }

        section('AniList refuses');
        {
            const sv = await boot();
            reset();
            src.anilistRefuse = true;
            const r = await sv.get('/search?q=beastars');
            ok(AA.beastars.every(([id]) => ids(r).includes(id)), 'the search still shows AllAnime\'s four rows');
            ok(src.anilist.requests === 1, 'after one refused request, nothing else is sent (' + src.anilist.requests + ')');
            const rel = await sv.get('/releases?date=2026-12-15&tz=360');
            ok(rel.status === 503 && rel.body.retry_in >= 5 && /AniList/.test(rel.body.error || '') && src.anilist.requests === 1,
               'the RELEASES tab is told AniList is resting and for how long, and nothing is sent: HTTP ' + rel.status + ', retry_in ' + rel.body.retry_in);
            src.anilistRefuse = false;
            const r2 = await sv.get('/search?q=frieren');
            ok(AA.frieren.every(([id]) => ids(r2).includes(id)) && src.anilist.requests === 1,
               'and the next search leaves AniList alone for the time it named (' + src.anilist.requests + ' requests in all)');
        }

        section('the RELEASES tab when AniList will not answer: the copy kept from the last good answer');
        {
            const sv = await boot();
            reset();
            const day = '/releases?date=2026-12-15&tz=360';
            const first = await sv.get(day);
            ok(first.status === 200 && !first.body.stale, 'a day AniList answers for is not marked stale');
            /* Age the kept copy past its five minutes, the way a later visit finds it. */
            const kept = path.join(sv.dataDir, 'ani-mate-airing.json');
            ok(fs.existsSync(kept), 'the day is kept in a file beside the library');
            await sv.stop();
            const j = JSON.parse(fs.readFileSync(kept, 'utf8'));
            for (const k of Object.keys(j.days)) {
                j.days[k].at = Date.now() - 20 * 60 * 1000;
                j.days[k].data = [{ anilist_id: 1, title: 'Kept Show', title_romaji: 'Kept Show', episode: 3, airingAt: 1797337500,
                                    cover: 'http://127.0.0.1/c/kept.jpg', genres: ['Drama'], format: 'TV', anilist_format: 'TV', type: 'short', totalEpisodes: 12 }];
            }
            fs.writeFileSync(kept, JSON.stringify(j));
            const sv2 = await boot(null, sv.dataDir);
            reset();
            src.anilistRefuse = true;
            const stale = await sv2.get(day);
            ok(stale.status === 200 && stale.body.stale === true && (stale.body.results || []).length === 1 && stale.body.results[0].title === 'Kept Show',
               'after a restart, with AniList refusing, the tab gets the kept copy, marked stale: HTTP ' + stale.status + ', ' + (stale.body.results || []).length + ' row');
            ok(stale.body.retry_in >= 5 && stale.body.as_of > 0, 'with when it was read and when to ask again (retry_in ' + stale.body.retry_in + ')');
            const other = await sv2.get('/releases?date=2026-12-16&tz=360');
            ok(other.status === 503 && other.body.retry_in >= 5, 'a day with no kept copy says so, and when to ask again: HTTP ' + other.status);
        }

        // ── CONTINUE carries covers (2026-12-15) ───────────────────────────────────
        section('CONTINUE rows carry a cover, genres and a type');
        {
            const sv = await boot();
            fs.writeFileSync(path.join(sv.dataDir, 'ani-mate-history.json'), JSON.stringify([
                { anime_id: 'aaBeastarsS1xxxxxx', title: 'Beastars', episode: '3', mode: 'sub', timestamp: new Date().toISOString(),
                  episodes_watched: ['1', '2', '3'], total_episodes: 12, playback_time: 0, anilist_id: 107660 },
                { anime_id: 'aaBeastarsS2xxxxxx', title: 'Beastars Season 2', episode: '1', mode: 'sub', timestamp: new Date().toISOString(),
                  episodes_watched: ['1'], total_episodes: 12, playback_time: 0, anilist_id: 114194, cover: 'http://127.0.0.1/c/own.jpg' },
                { anime_id: 'aaNoIdAtAllxxxxxxx', title: 'Favorite 03', episode: '1', mode: 'sub', timestamp: new Date().toISOString(),
                  episodes_watched: ['1'], total_episodes: 24, playback_time: 0 },
            ]));
            reset();
            const c = await sv.get('/continue');
            const rows = c.body.continue_list || [];
            const by = (t) => rows.find((x) => x.title === t) || {};
            ok(rows.length === 3 && rows.every((x) => x.cover), 'all three rows have a cover (' + rows.filter((x) => x.cover).length + ' of ' + rows.length + ')');
            ok(by('Beastars Season 2').cover === 'http://127.0.0.1/c/own.jpg', 'the cover the history row already had is the one sent');
            ok(by('Beastars').cover === 'http://127.0.0.1/c/107660.jpg' && (by('Beastars').genres || []).includes('Drama'),
               'a row with an AniList id gets its cover and genres by that id');
            ok(by('Beastars').type === 'short' && by('Favorite 03').type === 'series', 'each row says series, short or movie: '
               + JSON.stringify(rows.map((x) => x.type)));
            ok(src.anilist.idRequests === 1 && src.anilist.detailTitles.length === 1 && src.anilist.charged === 2,
               'for one request by id and one name, charged ' + src.anilist.charged);
            const before = src.anilist.requests;
            await sv.get('/continue');
            ok(src.anilist.requests === before, 'and the second time nothing is asked');
        }

        // ── favorites past the 25th (audit row 18) ─────────────────────────────────
        section('favorites with AniList ids get their details in ONE request, charged 1');
        {
            const seed = [];
            for (let i = 1; i <= 30; i++) {
                seed.push({ id: 'favShow' + String(i).padStart(2, '0') + 'xx', name: 'Favorite ' + String(i).padStart(2, '0'),
                            episodes: 12, anilist_id: 5000 + i, added: new Date(Date.now() - i * 3600000).toISOString() });
            }
            const sv = await boot(seed);
            reset();
            const file = path.join(sv.dataDir, 'ani-mate-favorites.json');
            const first = await sv.get('/favorites');
            const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
            ok(first.status === 200 && rows.filter((f) => f.meta_at).length === 30, 'after one GET /favorites all 30 are looked up and written down ('
               + rows.filter((f) => f.meta_at).length + ')');
            ok(src.anilist.idRequests === 1 && src.anilist.ids.length === 30, 'by id, in one request for all 30 (' + src.anilist.idRequests + ')');
            ok(src.anilist.detailTitles.length === 2 && src.anilist.charged === 3,
               'and by name only for the two ids AniList does not know: charged ' + src.anilist.charged + ' in all, where 30 names were charged 30');
            const r30 = rows.find((f) => f.name === 'Favorite 30');
            ok(r30 && r30.genres.includes('Fantasy') && r30.start_key === 20010430 && r30.anilist_format === 'TV' && r30.cover,
               'the 30th has its genres, year, format and cover in the file');
            const sent = (first.body.favorites || []).find((f) => f.name === 'Favorite 30');
            ok(sent && sent.type === 'short', 'and the page is told its type (' + (sent && sent.type) + ')');
            const done = await sv.post('/favorites/refresh');
            const after = JSON.parse(fs.readFileSync(file, 'utf8'));
            ok(after.filter((f) => f.title_english).length === 28 && src.anilist.names.length === 2
               && src.anilist.names.every((n) => n === 'Favorite 07' || n === 'Favorite 29'),
               'POST /favorites/refresh takes 28 English names from what the ids already said, and asks by name only about the two AniList does not know by id ('
               + after.filter((f) => f.title_english).length + ' named, ' + src.anilist.names.length + ' names asked)');
            ok(done.status === 200, 'and answers');
        }

        section('a show searched for by its name without "The" (live case v051-apothecary-card, failing on the released 0.7.4)');
        {
            const sv = await boot();
            reset();
            const r = await sv.get('/search?q=apothecary%20diaries');
            const rows = (r.body.results || []).filter((x) => /^Kusuriya no Hitorigoto/.test(x.name));
            const by = (name) => rows.find((x) => x.name === name) || {};
            ok(rows.length === 3 && rows[0].name === 'Kusuriya no Hitorigoto',
               'the show itself ranks first, not its second season: ' + JSON.stringify(rows.map((x) => x.name + ' ' + x.search_score)));
            ok(by('Kusuriya no Hitorigoto').kw_score === 100 && by('Kusuriya no Hitorigoto 2nd Season').kw_score < 100,
               '"The Apothecary Diaries" is an exact match for "apothecary diaries" (' + by('Kusuriya no Hitorigoto').kw_score
               + '), "... Season 2" is not (' + by('Kusuriya no Hitorigoto 2nd Season').kw_score + '). They tied at 62, and the longer synopsis won');
            const exact = await sv.get('/search?q=apothecary%20diaries%20season%202');
            const first = ((exact.body.results || [])[0] || {}).name;
            ok(first === 'Kusuriya no Hitorigoto 2nd Season', 'and naming the season still opens that season: ' + first);
        }

        section('what kind of show a row is, in the first week of a season (one episode out)');
        {
            const sv = await boot();
            reset();
            const r = await sv.get('/search?q=premiere');
            const typeOf = (name) => ((r.body.results || []).find((x) => x.name === name) || {}).type;
            ok((r.body.results || []).length === 5, 'five rows (' + (r.body.results || []).length + ')');
            ok(typeOf('Premiere Twelve') === 'short', 'a TV show of twelve with one episode out is a short series (' + typeOf('Premiere Twelve') + '). It was a "MOVIE"');
            ok(typeOf('Premiere Open') === 'series', 'a TV show whose length is not announced is a series (' + typeOf('Premiere Open') + ')');
            ok(typeOf('Premiere Long') === 'series', 'three out of twenty-four is a series (' + typeOf('Premiere Long') + '). It was a "SHORT"');
            ok(typeOf('Premiere Film') === 'movie', 'a film is a movie (' + typeOf('Premiere Film') + ')');
            ok(typeOf('Premiere Oddity') === 'movie', 'and one episode of something AniList does not know is still a movie or special (' + typeOf('Premiere Oddity') + ')');
        }

        section('the new-episode dots: the week of airings is kept, and only what is new is asked for');
        {
            const seed = [
                { id: 'favShow03xx', name: 'Favorite 03', episodes: 12, anilist_id: 5003, cover: 'c', genres: ['Drama'], meta_at: Date.now(), added: new Date().toISOString() },
                { id: 'favShow77xx', name: 'Never Airing', episodes: 12, anilist_id: 5077, cover: 'c', genres: ['Drama'], meta_at: Date.now(), added: new Date().toISOString() },
            ];
            const sv = await boot(seed);
            reset();
            src.week = true;
            const first = await sv.get('/favorites/check');
            const upd = (r) => (r.body.updates || []).map((u) => u.id);
            ok(first.status === 200 && upd(first).join() === 'favShow03xx', 'the favorite that aired this week is named, the other is not: ' + JSON.stringify(upd(first)));
            ok(src.anilist.weekPages === 14, 'nothing kept yet: the week is read whole, 14 pages (' + src.anilist.weekPages + ')');
            const again = await sv.get('/favorites/check');
            ok(src.anilist.weekPages === 14 && upd(again).join() === 'favShow03xx', 'a second check a moment later asks AniList nothing');
            const file = path.join(sv.dataDir, 'ani-mate-week.json');
            ok(fs.existsSync(file), 'the week is in a file beside the library');
            await sv.stop();
            /* Two hours pass. */
            const j = JSON.parse(fs.readFileSync(file, 'utf8'));
            const twoHours = 2 * 3600;
            j.at -= twoHours * 1000; j.to -= twoHours;
            j.rows = j.rows.filter((r) => r.airingAt < j.to);
            fs.writeFileSync(file, JSON.stringify(j));
            const sv2 = await boot(null, sv.dataDir);
            reset();
            src.week = true;
            const later = await sv2.get('/favorites/check');
            ok(src.anilist.weekPages === 1 && src.anilist.charged === 1, 'after a restart two hours on: ONE request, charged 1, where every launch used to read the week again ('
               + src.anilist.weekPages + ' pages, charged ' + src.anilist.charged + ')');
            ok(src.anilist.weekFrom[0] === j.to - 1, 'asked from where the last answer ended');
            ok(upd(later).join() === 'favShow03xx', 'and the answer is the same: ' + JSON.stringify(upd(later)));
            const after = JSON.parse(fs.readFileSync(file, 'utf8'));
            ok(after.rows.length >= j.rows.length + 7 && new Set(after.rows.map((r) => r.airingAt)).size === after.rows.length,
               'the two hours that were missing are in the file, no episode twice (' + j.rows.length + ' -> ' + after.rows.length + ')');
            /* AniList refusing: the dots come from the kept week. */
            await sv2.stop();
            const k = JSON.parse(fs.readFileSync(file, 'utf8'));
            k.at -= 3600 * 1000; k.to -= 3600;
            fs.writeFileSync(file, JSON.stringify(k));
            const sv3 = await boot(null, sv.dataDir);
            reset();
            src.week = true; src.anilistRefuse = true;
            const refused = await sv3.get('/favorites/check');
            ok(refused.status === 200 && upd(refused).join() === 'favShow03xx', 'with AniList refusing, the dots still come from the kept week: ' + JSON.stringify(upd(refused)));
        }

        section('favorites with no AniList id: by name, ten a call, never more than fits, nobody twice (audit row 18)');
        {
            const seed = [];
            for (let i = 1; i <= 30; i++) {
                seed.push({ id: 'favShow' + String(i).padStart(2, '0') + 'xx', name: 'Favorite ' + String(i).padStart(2, '0'),
                            episodes: 12, added: new Date(Date.now() - i * 3600000).toISOString() });
            }
            let sv = await boot(seed);
            reset();
            const file = path.join(sv.dataDir, 'ani-mate-favorites.json');
            const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
            const first = await sv.get('/favorites');
            ok(first.status === 200, 'GET /favorites answers');
            let rows = stored();
            ok(rows.length === 30, 'all 30 favorites are still in the file');
            ok(rows.filter((f) => f.meta_at).length === 10, 'after one request, 10 have been looked up and it is written down (' + rows.filter((f) => f.meta_at).length + ')');
            ok(src.anilist.detailTitles.length === 10 && src.anilist.charged === 10, 'AniList was asked about 10 titles and charged 10 (' + src.anilist.charged + ')');
            await sv.get('/favorites');
            rows = stored();
            ok(rows.filter((f) => f.meta_at).length === 20, 'after a second request, 20 (' + rows.filter((f) => f.meta_at).length + ')');
            await sv.get('/favorites');
            ok(stored().filter((f) => f.meta_at).length === 20 && src.anilist.charged === 20 && src.anilist.refused === 0,
               'a third request in the same minute asks nothing: twenty is the spare line, and ten of the thirty stay for what someone is waiting on (charged '
               + src.anilist.charged + ', refused ' + src.anilist.refused + ')');
            /* The minute turns. A server started again on the same folder stands in for
             * that: its count is new, and what the first one learned is on disk. */
            await sv.stop();
            sv = await boot(null, sv.dataDir);
            src.al.left = src.al.max; src.al.start = 0;
            await sv.get('/favorites');
            rows = stored();
            ok(rows.filter((f) => f.meta_at).length === 30, 'when the minute has turned, all 30 (' + rows.filter((f) => f.meta_at).length + ')');
            ok(src.anilist.detailTitles.length === 30 && new Set(src.anilist.detailTitles).size === 30,
               'AniList was asked about the other ten and about nobody twice (' + src.anilist.detailTitles.length + ' asked, ' + new Set(src.anilist.detailTitles).size + ' different)');
            const r30 = rows.find((f) => f.name === 'Favorite 30');
            ok(r30 && Array.isArray(r30.genres) && r30.genres.includes('Fantasy') && r30.start_key === 20010430 && r30.anilist_format === 'TV',
               'the 30th has its genres, year and format in the file: ' + JSON.stringify(r30 && [r30.genres, r30.start_key, r30.anilist_format]));
            const r7 = rows.find((f) => f.name === 'Favorite 07');
            ok(r7 && r7.meta_at && Array.isArray(r7.genres) && r7.genres.length === 0,
               'a show AniList does not know is marked as asked, so it is not asked about forever');
            const again = await sv.get('/favorites');
            ok(src.anilist.detailTitles.length === 30, 'another request asks AniList nothing (' + src.anilist.detailTitles.length + ')');
            const list = Array.isArray(again.body) ? again.body : (again.body.favorites || again.body.results || []);
            const flat = [];
            (function walk(x) { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (x.name && x.id) flat.push(x); Object.values(x).forEach((v) => { if (Array.isArray(v)) walk(v); }); } })(list);
            const sent30 = flat.find((f) => f.name === 'Favorite 30');
            ok(sent30 && Array.isArray(sent30.genres) && sent30.genres.length === 2,
               'and the page is sent the 30th with its genres: ' + JSON.stringify(sent30 && sent30.genres));
            ok(src.anilist.requests === 3 && src.anilist.biggest === 10, 'all of that in three requests of ten names (' + src.anilist.requests + ' requests, the largest ' + src.anilist.biggest + ')');

            section('English names for the library (POST /favorites/refresh)');
            /* The details above gave these rows an AniList id only in what the server
             * keeps, not on the favorite: the rows are still asked about by name here,
             * and the kept ids make that free for the 28 AniList knows. */
            const before = src.anilist.requests;
            const done = await sv.post('/favorites/refresh');
            rows = stored();
            const named = rows.filter((f) => f.title_english);
            ok(done.status === 200, 'it answers');
            ok(src.anilist.biggest <= 10 && src.anilist.refused === 0, 'no request of more than ten names, nothing refused');
            ok(src.anilist.names.length <= 10, 'at most ten names are asked about in one call (' + src.anilist.names.length + ')');
            ok(named.length === src.anilist.names.filter((n) => n !== 'Favorite 07' && n !== 'Favorite 29').length,
               'each name AniList knows has its English name in the file (' + named.length + ')');
            ok(!named.length || rows.find((f) => f.title_english).title_english === rows.find((f) => f.title_english).name + ' (EN)',
               'taken from the hit whose name matches, not from the first hit');
            const mid = src.anilist.requests;
            await sv.post('/favorites/refresh');
            ok(new Set(src.anilist.names).size === src.anilist.names.length,
               'asking again asks about other names and about nobody twice (' + src.anilist.names.length + ' asked, ' + new Set(src.anilist.names).size + ' different; '
               + (src.anilist.requests - mid) + ' more request)');
            ok(src.anilist.requests - before <= 2, 'two requests for two calls, where it used to send one per name');
        }
    } catch (e) {
        fails++;
        console.log('  THREW ' + (e && e.stack || e));
    }

    console.log('\n  ' + passes + ' passing, ' + fails + ' failing\n');
    for (const sv of servers) { try { sv.child.kill('SIGTERM'); } catch (e) { /* already gone */ } }
    src.server.close();
    setTimeout(() => {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* a file still open */ }
        process.exit(fails ? 1 : 0);
    }, 600);
})();
