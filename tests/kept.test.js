// YASA PRESENTS
/* kept.test.js: what AniList said, kept, and the two ways of asking, in front of a stand-in
 * that charges the way AniList was measured to on 2026-12-15.
 *
 *     node tests/kept.test.js
 *
 * No network, no browser. The "AniList" here answers id_in and aliased name questions and
 * charges one per aliased root field; the budget is the real one on a clock the test owns.
 */
'use strict';
const path = require('path');
const K = require(path.join(__dirname, '..', 'server', 'ani-mate-kept.js'));
const B = require(path.join(__dirname, '..', 'server', 'ani-mate-budget.js'));

let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) { passes++; console.log('  ok    ' + msg); }
                            else { fails++; console.log('  FAIL  ' + msg); } };
const eq = (got, want, msg) => ok(JSON.stringify(got) === JSON.stringify(want),
    msg + (JSON.stringify(got) === JSON.stringify(want) ? '' : '  [got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want) + ']'));
const section = (t) => console.log('\n' + t + ':');

const media = (id, romaji, english, extra) => Object.assign({
    id, title: { romaji, english }, coverImage: { large: 'http://c/' + id + '.jpg', color: '#123456' },
    description: 'about ' + romaji, format: 'TV', episodes: 12, genres: ['Drama'], isAdult: false,
    popularity: 100 + id, startDate: { year: 2020, month: 4, day: 5 }, seasonYear: 2020,
}, extra || {});

/* One world: a clock, a disk, the budget, a stand-in AniList, and a store on top. */
function world(known, opts) {
    const w = { t: 1_000_000, disk: null, saves: 0, requests: [], charged: 0, refused: 0, down: false };
    w.now = () => w.t;
    w.budget = B.create(B.ANILIST, { now: w.now, sleep: async (ms) => { w.t += ms; }, patienceMs: 5000 });
    const byId = new Map(known.map((m) => [m.id, m]));
    const byName = new Map();
    for (const m of known) for (const n of [m.title.romaji, m.title.english]) if (n) byName.set(n.toLowerCase(), m);
    let left = 30, windowStart = w.t;
    w.post = (query, variables, need, cost) => w.budget.ask('anilist', async () => {
        if (w.down) throw new Error('no answer');
        if (w.t - windowStart >= 60000) { windowStart = w.t; left = 30; }
        const aliases = Object.keys(variables || {}).filter((k) => /^s\d+$/.test(k));
        const real = Math.max(1, aliases.length);
        w.requests.push({ need, cost, real, ids: variables.ids ? variables.ids.slice() : null, names: aliases.map((k) => variables[k]) });
        if (real > left) { w.refused++; return { errors: [{ message: 'Too many requests, please try again in 30 seconds.' }] }; }
        left -= real; w.charged += real; w.t += 150;
        if (variables.ids) return { data: { Page: { media: variables.ids.map((id) => byId.get(id)).filter(Boolean) } } };
        const data = {};
        aliases.forEach((k) => { const m = byName.get(String(variables[k]).toLowerCase()); data['q' + k.slice(1)] = { media: m ? [m] : [] }; });
        return { data };
    }, { need, cost });
    w.make = () => K.create(Object.assign({
        load: () => (w.disk ? JSON.parse(w.disk) : null),
        save: (o) => { w.saves++; w.disk = JSON.stringify(o); },
        post: w.post, room: (need) => w.budget.room('anilist', need), now: w.now, saveDelayMs: 0,
    }, opts || {}));
    w.kept = w.make();
    return w;
}

(async () => {
    section('the key a title is kept under');
    eq(K.key('One Piece Film: Red'), K.key('ONE PIECE FILM RED'), 'case and punctuation do not make two names');
    eq(K.key('  Frieren:  Beyond Journey’s End '), 'frieren beyond journey s end', 'curly quotes and spacing fold away');
    ok(K.key('進撃の巨人') === '進撃の巨人', 'a title in another script keeps its letters');
    eq([K.key(null), K.key(''), K.key('!!!')], ['', '', ''], 'nothing is an empty key');
    eq([K.dateKey({ year: 2020, month: 4, day: 5 }), K.dateKey(null, 2019), K.dateKey(null, null)], [20200405, 20190000, 0],
       'dateKey: one sortable number, 0 when there is no date');

    section('asking by id: fifty shows for one request');
    {
        const shows = Array.from({ length: 60 }, (_, i) => media(100 + i, 'Show ' + i, 'Show ' + i + ' (EN)'));
        const w = world(shows);
        await w.kept.askIds(shows.slice(0, 38).map((m) => m.id).concat([99999, 'al:105', 105, 0, 'x', null]));
        eq(w.requests.length, 1, '38 ids and one AniList does not know are asked in ONE request');
        eq([w.requests[0].cost, w.charged], [1, 1], 'charged 1');
        ok(w.requests[0].ids.length === 39 && new Set(w.requests[0].ids).size === 39, 'each id once; "al:105", 105 and junk are folded or dropped');
        const r = w.kept.byId(105);
        ok(r && r.english === 'Show 5 (EN)' && r.cover === 'http://c/105.jpg' && r.start_key === 20200405 && !r.partial,
           'a kept row has the names, the cover, the date');
        ok(w.kept.byId('al:105') === r, 'and is found by "al:<id>" too');
        ok(w.kept.byId(99999) && w.kept.byId(99999).gone, 'the id AniList did not return is written down as gone');
        await w.kept.askIds(shows.slice(0, 38).map((m) => m.id).concat([99999]));
        eq(w.requests.length, 1, 'asked again, nothing is sent: all of it is kept');
        await w.kept.askIds(shows.map((m) => m.id));
        eq([w.requests.length, w.requests[1].ids.length], [2, 22], 'sixty ids, 38 kept: one more request, for the other 22');
        ok(w.kept.byName('show 59 (en)') && w.kept.byName('show 59 (en)').row.id === 159, 'a show asked about by id is then found by its name');
    }

    section('asking by name: only what is not kept, a few at a time, never more than fits');
    {
        const shows = Array.from({ length: 40 }, (_, i) => media(200 + i, 'Named ' + String(i).padStart(2, '0'), null));
        const w = world(shows);
        const names = shows.map((m) => m.title.romaji).concat(['Nobody Knows This']);
        let got = await w.kept.askNames(names, 8);
        eq([w.requests.length, w.requests[0].names.length, w.requests[0].cost, w.charged], [1, 8, 8, 8],
           'forty-one names, eight asked: one request that says it costs 8, and is charged 8');
        ok(got['Named 00'].answered && got['Named 00'].cover === 'http://c/200.jpg' && got['Named 00'].anilist_id === 200,
           'an asked name comes back with its cover and id');
        ok(!got['Named 20'].answered && got['Named 20'].cover === null, 'a name that was not asked comes back unanswered, not as "no cover"');
        got = await w.kept.askNames(names, 8);
        ok(w.requests[1].names.every((n) => !w.requests[0].names.includes(n)), 'the next call asks the NEXT eight, nobody twice');
        got = await w.kept.askNames(names, 25);
        eq([w.requests[2].names.length, w.charged], [4, 20], 'a call allowed 25 asks only the 4 that still fit under the spare line of 20');
        eq(w.refused, 0, 'so AniList refused nothing');
        got = await w.kept.askNames(names, 25);
        eq(w.requests.length, 3, 'with the spare line reached, nothing is sent');
        w.t += 62000;
        got = await w.kept.askNames(names, 25);
        eq(w.requests.slice(3).map((r) => r.names.length), [10, 10], 'a minute later: ten names to a request, twice');
        w.t += 62000;
        got = await w.kept.askNames(names, 25);
        ok(names.every((n) => got[n].answered), 'and a minute after that every name has been answered for');
        ok(got['Nobody Knows This'].cover === null && got['Nobody Knows This'].anilist_id === null, 'the one AniList does not know says so');
        const before = w.requests.length;
        await w.kept.askNames(names, 25);
        eq(w.requests.length, before, 'asked again, nothing is sent');
        w.t += 25 * 3600 * 1000;
        await w.kept.askNames(['Nobody Knows This', 'Named 00'], 5);
        eq(w.requests.slice(before).map((r) => r.names), [['Nobody Knows This']], 'a day later only the unknown name is asked again; a kept show is kept a month');
        ok(new Set(w.requests.flatMap((r) => r.names)).size === 41, 'forty-one different names were ever asked about');
    }

    section('a refusal, and no answer');
    {
        const w = world([media(1, 'Alpha', null), media(2, 'Beta', null)]);
        w.down = true;
        const got = await w.kept.askNames(['Alpha', 'Beta'], 8);
        ok(!got.Alpha.answered && !got.Beta.answered, 'with no answer from AniList the names are unanswered');
        ok(w.kept.byName('Alpha') === null, 'and nothing is written down as "not known"');
        w.down = false; w.t += 31000;
        const again = await w.kept.askNames(['Alpha', 'Beta'], 8);
        ok(again.Alpha.answered && again.Alpha.anilist_id === 1, 'once AniList answers again they are asked and kept');
        w.down = true;
        await w.kept.askIds([1, 2, 777]);
        ok(w.kept.byId(777) === null, 'an id that got no answer is not marked gone');
    }

    section('a partial row: a relation node or a schedule row');
    {
        const w = world([media(5, 'Whole', 'Whole (EN)')]);
        w.kept.put({ id: 5, title: { romaji: 'Whole', english: null }, coverImage: { large: 'http://c/p.jpg' }, format: 'TV' }, null, true);
        let r = w.kept.byId(5);
        ok(r && r.partial && r.cover === 'http://c/p.jpg' && r.genres.length === 0, 'it is kept, marked partial, with what it has');
        ok(w.kept.lacks(5), 'and still counts as lacking');
        const res = { name: 'Whole' };
        w.kept.apply(res, r);
        ok(res.cover === 'http://c/p.jpg' && res.anilist_format === 'TV' && res.genres === undefined, 'a result row takes the cover and format from it, and no empty genres');
        await w.kept.askIds([5]);
        r = w.kept.byId(5);
        ok(!r.partial && r.genres.includes('Drama') && r.english === 'Whole (EN)', 'asking by id replaces it with the whole row');
        w.kept.put({ id: 5, title: { romaji: 'Whole' }, coverImage: {}, format: 'TV' }, null, true);
        ok(!w.kept.byId(5).partial && w.kept.byId(5).cover === 'http://c/5.jpg', 'a partial row that arrives later does not replace the whole one');
        const have = { name: 'x', cover: 'mine', genres: ['Mine'], title_english: 'Mine' };
        w.kept.apply(have, w.kept.byId(5));
        eq([have.cover, have.genres, have.title_english], ['mine', ['Mine'], 'Mine'], 'apply fills only what a row lacks');
        const adult = { name: 'a' };
        w.kept.apply(adult, { id: 9, genres: ['Hentai', 'Drama'], adult: false, at: w.t });
        eq(adult.genres, ['Drama'], 'the Hentai genre of a show AniList does not flag adult is not passed on');
    }

    section('what is kept survives a restart, and goes stale after a month');
    {
        const w = world([media(7, 'Seven', 'Seven (EN)'), media(8, 'Eight', null)]);
        await w.kept.askIds([7]);
        await w.kept.askNames(['Eight', 'Nothing Here'], 8);
        ok(w.saves > 0 && w.disk && JSON.parse(w.disk).shows.length === 2, 'it is written to the disk the platform gave it');
        const again = w.make();
        const n0 = w.requests.length;
        await again.askIds([7, 8]);
        const names = await again.askNames(['Eight', 'Nothing Here', 'seven (en)'], 8);
        eq(w.requests.length, n0, 'a new store on the same disk sends nothing for what the first one learned');
        ok(names.Eight.anilist_id === 8 && names['seven (en)'].anilist_id === 7 && names['Nothing Here'].answered, 'and answers from it');
        w.t += 31 * 24 * 3600 * 1000;
        ok(again.byId(7) === null && again.byName('Seven') === null, 'after a month a row is asked about again');
    }

    section('a disk with no room (a phone)');
    {
        const shows = Array.from({ length: 6 }, (_, i) => media(300 + i, 'Big ' + i, null, { description: 'x'.repeat(400) }));
        let tries = 0;
        const w = world(shows, { save: (o) => { tries++; if (JSON.stringify(o).length > 1500) throw new Error('QuotaExceededError'); w.disk = JSON.stringify(o); } });
        await w.kept.askIds(shows.map((m) => m.id));
        ok(tries >= 2 && w.disk && JSON.parse(w.disk).shows.length === 3 && JSON.parse(w.disk).shows.every((r) => r.description === null),
           'when the whole store does not fit, half of it is kept, without descriptions');
        ok(w.kept.byId(305) && w.kept.byId(305).cover, 'and this visit still has all of it in memory');
        const bad = K.create({ load: () => { throw new Error('unreadable'); }, save: () => {}, post: w.post, room: () => 5, saveDelayMs: 0 });
        ok(bad.byId(1) === null && bad.byName('x') === null, 'a disk that cannot be read is an empty store, not a crash');
    }

    section('the limits on what is kept');
    {
        const shows = Array.from({ length: 12 }, (_, i) => media(400 + i, 'Cap ' + i, null));
        const w = world(shows, { keepIds: 5, keepNames: 5, descriptionMax: 10 });
        for (const m of shows) { w.kept.put(m); w.t += 1000; }
        const disk = JSON.parse(w.disk);
        eq([disk.shows.length, Object.keys(disk.names).length], [5, 5], 'the newest five shows and five names are written');
        ok(disk.shows.every((r) => r.id >= 407), 'the newest ones');
        ok(disk.shows.every((r) => r.description.length <= 10), 'and a description is cut to its limit');
    }

    // ── the week's airings ───────────────────────────────────────────────────────────
    /* A schedule with an episode every fifteen minutes, a stand-in that pages it fifty
     * at a time oldest first, and a count of how many questions it may still take. */
    function weekWorld() {
        const w = { t: Date.UTC(2026, 11, 15, 12, 0, 7), disk: null, asks: [], room: 99, down: false };
        w.now = () => w.t;
        const BASE = Math.floor(w.t / 1000) - 20 * 86400 - 300;      // the schedule starts twenty days back
        const at = (i) => BASE + i * 900;
        w.ask = async (gt, lt, page) => {
            if (w.room <= 0) return null;
            w.room--;
            w.asks.push({ gt, lt, page });
            if (w.down) throw new Error('refused');
            const all = [];
            for (let i = Math.max(0, Math.ceil((gt - BASE) / 900)); at(i) < lt; i++) {
                if (at(i) > gt) all.push({ episode: (i % 12) + 1, airingAt: at(i), junk: 'dropped',
                                           media: { id: 1000 + (i % 40), title: { romaji: 'Show ' + (i % 40), english: null }, extra: 1 } });
            }
            return { rows: all.slice((page - 1) * 50, page * 50), more: all.length > page * 50 };
        };
        w.make = () => K.createWeek({ load: () => (w.disk ? JSON.parse(w.disk) : null), save: (o) => { w.disk = JSON.stringify(o); },
                                      ask: w.ask, now: w.now });
        w.week = w.make();
        w.inWeek = () => { const n = Math.floor(w.t / 1000); let c = 0; for (let i = 0; at(i) < n; i++) if (at(i) > n - K.WEEK_S) c++; return c; };
        return w;
    }
    const noDoubles = (rows) => new Set(rows.map((r) => r.media.id + ':' + r.episode + ':' + r.airingAt)).size === rows.length;

    section('the week\'s airings: asked for whole once, then only what is new');
    {
        const w = weekWorld();
        let rows = await w.week.rows();
        eq([rows.length, w.asks.length], [w.inWeek(), 14], 'nothing kept: the whole week is read, ' + w.inWeek() + ' episodes in 14 pages of fifty');
        ok(rows[0].media.title.romaji && rows[0].junk === undefined && rows[0].media.extra === undefined, 'a kept row is the time, the episode and the names, nothing else');
        rows = await w.week.rows();
        eq(w.asks.length, 14, 'asked again a moment later: no question at all');
        w.t += 2 * 3600 * 1000;
        rows = await w.week.rows();
        eq([w.asks.length, w.asks[14].page], [15, 1], 'two hours later: ONE question, for what aired since');
        ok(w.asks[14].gt > w.asks[0].gt + 6 * 86400, 'and it asks from where the last answer ended, not from a week ago');
        ok(rows.length === w.inWeek() && noDoubles(rows), 'the week is whole again (' + rows.length + ' episodes), no episode twice');
        ok(rows.every((r) => r.airingAt > Math.floor(w.t / 1000) - K.WEEK_S), 'and what is now older than seven days is gone');

        const again = w.make();
        w.t += 3 * 3600 * 1000;
        rows = await again.rows();
        eq(w.asks.length, 16, 'after a restart, three hours on: still ONE question (the week was on disk)');
        ok(rows.length === w.inWeek() && noDoubles(rows), 'and the week is whole');

        const both = await Promise.all([(w.t += 3600 * 1000, again.rows()), again.rows()]);
        eq([w.asks.length, both[0].length === both[1].length], [17, true], 'two checks at once share one question');

        w.t += 9 * 86400 * 1000;
        rows = await again.rows();
        ok(w.asks.length === 17 + 14 && rows.length === w.inWeek() && noDoubles(rows), 'after nine days away nothing kept is usable: the whole week is read again');
    }

    section('the week\'s airings: a crawl that is cut short');
    {
        const w = weekWorld();
        w.room = 5;
        let rows = await w.week.rows();
        eq([w.asks.length, rows.length], [5, 250], 'with room for five questions, five pages arrive and are kept (250 episodes)');
        rows = await w.week.rows();
        eq(w.asks.length, 5, 'it is not asked again straight away');
        w.t += 6 * 60 * 1000; w.room = 99;
        rows = await w.week.rows();
        ok(rows.length === w.inWeek() && noDoubles(rows), 'six minutes later it goes on from the last page, and the week is whole (' + rows.length + ')');
        ok(w.asks.length - 5 <= 10 && w.asks[5].gt > w.asks[0].gt + 2 * 86400, 'without reading the first five pages again (' + (w.asks.length - 5) + ' more questions)');

        w.t += 3600 * 1000; w.down = true;
        const kept = rows.length;
        rows = await w.week.rows();
        ok(Math.abs(rows.length - kept) <= 4, 'AniList refusing: the week as far as it is known comes back, and nothing is thrown (' + rows.length + ')');
        const n = w.asks.length;
        w.t += 60 * 1000;
        await w.week.rows();
        eq(w.asks.length, n, 'and it is left alone for five minutes');

        const bad = K.createWeek({ load: () => { throw new Error('unreadable'); }, save: () => { throw new Error('full'); },
                                   ask: async () => ({ rows: [{ episode: 1, airingAt: Math.floor(Date.now() / 1000) - 60, media: { id: 1, title: { romaji: 'x' } } }], more: false }) });
        rows = await bad.rows();
        eq(rows.length, 1, 'a disk that can be neither read nor written still answers');
    }

    console.log('\n  ' + passes + ' passing, ' + fails + ' failing\n');
    process.exit(fails ? 1 : 0);
})();
