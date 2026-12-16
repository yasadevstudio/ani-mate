// YASA PRESENTS
/**
 * ani-mate-kept.js: what AniList has said about a show, KEPT, and how it is asked.
 *
 * ⛔ THIS FILE EXISTS BECAUSE ANILIST CHARGES A LOOKUP BY NAME AS A WHOLE REQUEST.
 * Measured 2026-12-15 (the numbers are in ani-mate-budget.js, "WHAT A QUESTION COSTS"):
 * one request carrying 12 aliased `Page(search:)` sub-queries took 12 of the 30 a minute
 * the address is allowed. On 2026-11-12 the same shape counted as one, and both apps were
 * built on that: 25 titles to a request after every search, for every favorite at start,
 * for the trending row. One search, or one launch, spent the minute. Everything only
 * AniList can answer was then refused until the minute turned: the RELEASES tab drew an
 * error and no cards, covers stayed blank, shows lost their English names and their
 * seasons. And what AniList had said was remembered for an hour, in memory, so the next
 * launch asked it all again.
 *
 * WHAT IS HERE
 *
 *     create(env)        a store of what AniList said, on whatever the platform keeps
 *                        things in (a file on the desktop, localStorage on the phone):
 *
 *         put(media, asked, partial)   keep one AniList media object
 *         byId(id)                     the kept row, or null
 *         byName(name)                 { row } when AniList has answered about the name
 *                                      (row null: it did not know it), null when it has
 *                                      never been asked
 *         answer(row)                  a kept row in the shape the apps' lookups use
 *         apply(result, row)           fill what a result row lacks from a kept row
 *         askIds(ids, need)            ask BY ID, 50 to a request, charged as ONE
 *         askNames(titles, max)        ask BY NAME only what is not kept, at most `max`
 *                                      new names, in batches no larger than the room
 *                                      left, as spare questions
 *
 * A cover, a format, a start date and a list of genres do not change from one day to the
 * next: a row is kept for a month. A name AniList did not know is remembered for a day.
 * The store is a cache and nothing else. Deleting it costs lookups, never data.
 *
 *     createWeek(env)    every episode that aired in the last seven days, kept the same
 *                        way, for the new-episode dots on FAVS:
 *
 *         rows()               the week, asking AniList only for the part since the
 *                              last answer
 *
 * ── HOW IT IS LOADED ──────────────────────────────────────────────────────────────────
 * The same arrangement as ani-mate-sync.js, ani-mate-franchise.js and ani-mate-budget.js:
 *
 *     desktop   require()d by server/ani-mate-server.js
 *     phone     copied into mobile/www/js/ by `npm run sync:shared`, shipped in the APK,
 *               loaded before ani-mate-api.js
 *     node      require()d by tests/kept.test.js
 *
 * > RUN `npm run sync:shared` AFTER ANY EDIT, AND `npm run sync:verify` BEFORE A RELEASE.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.AniMateKept = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const FRESH_MS = 30 * 24 * 60 * 60 * 1000;      // a kept row
    const MISS_MS = 24 * 60 * 60 * 1000;            // a name AniList did not know

    /* Names to one request. Each is charged as one, and a request that does not fit what
     * is left of the minute is refused WHOLE, so a batch is never larger than the room. */
    const NAME_BATCH = 10;

    /* What is asked about a show, by id or by name. One string, so both questions keep
     * the same row. */
    const FIELDS = 'id title { english romaji } coverImage { large color } description(asHtml: false) '
                 + 'format episodes startDate { year month day } seasonYear popularity genres isAdult';

    /** Release date as one sortable integer, 0 when the date is unknown. */
    function dateKey(d, seasonYear) {
        const y = (d && d.year) || seasonYear || 0;
        if (!y) return 0;
        return y * 10000 + ((d && d.month) || 0) * 100 + ((d && d.day) || 0);
    }

    /**
     * The key a title is kept under: case, punctuation and spacing folded away, so
     * "One Piece Film: Red" and "ONE PIECE FILM RED" are one name. Letters and digits of
     * every script are kept.
     */
    function key(name) {
        const s = String(name == null ? '' : name).normalize('NFKC').toLowerCase();
        let out;
        try { out = s.replace(new RegExp('[^\\p{L}\\p{N}]+', 'gu'), ' '); }
        catch (e) { out = s.replace(/[\s:;,.!?'"()\[\]{}<>\/\\~\-_+=*&^%$#@|`]+/g, ' '); }   // an engine without \p
        return out.replace(/\s+/g, ' ').trim();
    }

    /**
     * @param {object} env
     * @param {() => (object|null)} env.load   the stored object, or null
     * @param {(o: object) => void} env.save   store it (may throw; it is only a cache)
     * @param {(query: string, variables: object, need: string, cost: number) => Promise<object|null>} env.post
     *        ask AniList through the platform's counted door. Resolves the parsed body,
     *        null when a spare question was not asked, and throws when AniList refused
     *        or did not answer.
     * @param {(need: string) => number} env.room   what could be spent now (the budget's room())
     * @param {number} [env.keepIds]          shows kept (default 5000)
     * @param {number} [env.keepNames]        names kept (default 12000)
     * @param {number} [env.descriptionMax]   characters of a description kept (default 1500)
     * @param {number} [env.saveDelayMs]      how long writes are gathered before saving (default 3000)
     * @param {() => number} [env.now]
     */
    function create(env) {
        const now = env.now || Date.now;
        const keepIds = env.keepIds || 5000;
        const keepNames = env.keepNames || 12000;
        const descMax = env.descriptionMax || 1500;
        const saveDelay = env.saveDelayMs === undefined ? 3000 : env.saveDelayMs;
        const st = { byId: new Map(), byName: new Map(), loaded: false, timer: null, dirty: false };

        function load() {
            if (st.loaded) return;
            st.loaded = true;
            try {
                const j = env.load() || {};
                for (const r of (Array.isArray(j.shows) ? j.shows : [])) {
                    if (r && Number(r.id) > 0) st.byId.set(Number(r.id), r);
                }
                const names = j.names || {};
                for (const k of Object.keys(names)) {
                    const v = names[k];
                    if (Array.isArray(v)) st.byName.set(k, { id: Number(v[0]) || 0, at: Number(v[1]) || 0 });
                }
            } catch (e) { /* nothing stored yet, or something that will not parse: it is only a cache */ }
        }

        /** Write it out now. Newest first, so the cut keeps what was looked up last. */
        function flush() {
            if (st.timer) { clearTimeout(st.timer); st.timer = null; }
            if (!st.dirty) return;
            st.dirty = false;
            const shows = Array.from(st.byId.values()).sort(function (a, b) { return (b.at || 0) - (a.at || 0); }).slice(0, keepIds);
            const names = {};
            Array.from(st.byName.entries()).sort(function (a, b) { return b[1].at - a[1].at; }).slice(0, keepNames)
                .forEach(function (e) { names[e[0]] = [e[1].id, e[1].at]; });
            try { env.save({ v: 1, shows: shows, names: names }); }
            catch (e) {
                /* No room (a phone's localStorage): keep half, without descriptions. */
                try {
                    env.save({ v: 1, shows: shows.slice(0, Math.ceil(shows.length / 2)).map(function (r) {
                        return Object.assign({}, r, { description: null });
                    }), names: {} });
                } catch (e2) { /* it is a cache: the next launch asks again */ }
            }
        }

        function saveSoon() {
            st.dirty = true;
            if (st.timer) return;
            if (!saveDelay) { flush(); return; }
            st.timer = setTimeout(function () { st.timer = null; flush(); }, saveDelay);
            if (st.timer && st.timer.unref) st.timer.unref();
        }

        /**
         * Keep what AniList said about one show.
         * @param {object} m          an AniList media object
         * @param {string} [asked]    the name that was searched for, when it was a name lookup
         * @param {boolean} [partial] a relation node or a schedule row: titles, cover and
         *        format, and no description (and maybe no genres). A partial row never
         *        replaces a whole one, and a whole lookup later replaces it.
         * @returns {object|null} the kept row
         */
        function put(m, asked, partial) {
            if (!m || !(Number(m.id) > 0)) return null;
            load();
            const t = now();
            const had = st.byId.get(Number(m.id));
            const title = m.title || {}, img = m.coverImage || {};
            let row = {
                id: Number(m.id),
                romaji: title.romaji || null,
                english: title.english || null,
                cover: img.large || null,
                color: img.color || null,
                format: m.format || null,
                episodes: m.episodes || null,
                start_key: dateKey(m.startDate, m.seasonYear),
                popularity: m.popularity || 0,
                genres: Array.isArray(m.genres) ? m.genres : [],
                adult: !!m.isAdult,
                description: m.description ? String(m.description).slice(0, descMax) : null,
                at: t,
            };
            if (partial) {
                if (had && !had.partial && !had.gone) row = had;          // the whole row stays
                else {
                    row.partial = true;
                    if (had && !had.gone) {
                        if (!row.genres.length && Array.isArray(had.genres)) row.genres = had.genres;
                        if (!row.popularity) row.popularity = had.popularity || 0;
                        if (!row.description) row.description = had.description || null;
                        if (!row.start_key) row.start_key = had.start_key || 0;
                        if (!row.cover) { row.cover = had.cover || null; row.color = had.color || null; }
                    }
                }
            }
            st.byId.set(row.id, row);
            [asked, row.romaji, row.english].forEach(function (n) {
                const k = n ? key(n) : '';
                if (k) st.byName.set(k, { id: row.id, at: t });
            });
            saveSoon();
            return row;
        }

        /** AniList was asked about this name and had nothing. */
        function miss(asked) {
            load();
            const k = key(asked);
            if (!k) return;
            st.byName.set(k, { id: 0, at: now() });
            saveSoon();
        }

        /** The kept row for an id; null when there is none or it is over a month old.
         *  A row with `gone` set is an id AniList did not return. */
        function byId(id) {
            load();
            const r = st.byId.get(Number(String(id == null ? '' : id).replace(/^al:/, '')));
            return r && now() - (r.at || 0) < FRESH_MS ? r : null;
        }

        /** { row } when AniList has answered about this name (row null: it did not know
         *  it); null when the name was never asked about, or too long ago. */
        function byName(name) {
            load();
            const hit = st.byName.get(key(name));
            if (!hit) return null;
            if (!hit.id) return now() - hit.at < MISS_MS ? { row: null } : null;
            const row = byId(hit.id);
            return row && !row.gone ? { row: row } : null;
        }

        /** A kept row in the shape the apps' lookups have always answered with. */
        function answer(row) {
            if (!row || row.gone) {
                return { cover: null, cover_color: null, url: null, color: null, description: null, title_english: null,
                         title_romaji: null, answered: true, genres: [], anilist_id: null, format: null,
                         start_key: 0, popularity: 0 };
            }
            return { cover: row.cover || null, cover_color: row.color || null, url: row.cover || null, color: row.color || null,
                     description: row.description || null, title_english: row.english || null, title_romaji: row.romaji || null,
                     answered: true, genres: row.genres || [], anilist_id: row.id, format: row.format || null,
                     episodes: row.episodes || null, adult: !!row.adult, partial: !!row.partial,
                     start_key: row.start_key || 0, popularity: row.popularity || 0 };
        }

        /** Put what is kept about a show onto a result row, filling only what it lacks. */
        function apply(r, row) {
            if (!r || !row || row.gone) return r;
            if (!r.cover && row.cover) r.cover = row.cover;
            if (!r.cover_color && row.color) r.cover_color = row.color;
            if (!r.description && row.description) r.description = row.description;
            if (!r.title_english && row.english) r.title_english = row.english;
            if (!r.anilist_format && row.format) r.anilist_format = row.format;
            /* AniList's own episode total, beside the catalog's count of what is out. */
            if (!r.anilist_episodes && row.episodes) r.anilist_episodes = row.episodes;
            if (!r.start_key && row.start_key) r.start_key = row.start_key;
            if (!r.popularity && row.popularity) r.popularity = row.popularity;
            if ((!Array.isArray(r.genres) || !r.genres.length) && Array.isArray(row.genres) && row.genres.length) {
                r.genres = row.genres.filter(function (g) { return row.adult || g !== 'Hentai'; });
            }
            return r;
        }

        /** Is there nothing whole kept for this id? */
        function lacks(id) {
            const r = byId(id);
            return !r || !!r.partial;
        }

        /**
         * Ask AniList about shows BY ID, 50 to a request. A request of this shape is
         * charged as ONE however many ids it names (measured 2026-12-15: 38 ids, 1), so
         * this is the way to ask whenever an id is known. Ids with a whole kept row are
         * not asked again. Resolves when done or when it cannot go on; read the answers
         * with byId().
         * @param {Array<number|string>} ids   numbers, or "al:<n>"
         * @param {string} [need] 'spare' (default) or 'user'
         */
        async function askIds(ids, need) {
            load();
            const seen = {};
            const want = (ids || []).map(function (x) { return Number(String(x == null ? '' : x).replace(/^al:/, '')); })
                .filter(function (n) { if (!(n > 0) || Math.floor(n) !== n || seen[n]) return false; seen[n] = 1; return lacks(n); });
            for (let i = 0; i < want.length; i += 50) {
                const batch = want.slice(i, i + 50);
                let json = null;
                try {
                    json = await env.post(
                        'query ($ids: [Int]) { Page(page: 1, perPage: 50) { media(id_in: $ids, type: ANIME) { ' + FIELDS + ' } } }',
                        { ids: batch }, need || 'spare', 1);
                } catch (e) { break; }
                if (!json || !json.data) break;
                const got = {};
                (((json.data.Page || {}).media) || []).forEach(function (m) { if (put(m)) got[Number(m.id)] = 1; });
                /* An id AniList did not return is written down too, or it is asked on every call. */
                batch.forEach(function (id) {
                    if (!got[id] && !st.byId.has(id)) { st.byId.set(id, { id: id, gone: true, at: now() }); saveSoon(); }
                });
            }
        }

        /**
         * Cover, color, description, English name, format, start date, popularity and
         * genres for a list of titles, BY NAME. Answers from what is kept, and asks
         * AniList only about names it has never been asked about: at most `maxLookups`
         * of them per call, as spare questions, in batches the size of the room left.
         * The rest are answered on a later call. A title that was not asked comes back
         * with `answered` unset.
         * @returns {Promise<Object<string, object>>} title -> answer()
         */
        async function askNames(titles, maxLookups) {
            const out = {};
            const unknown = [];
            (titles || []).forEach(function (t) {
                if (typeof t !== 'string' || !t) return;
                const hit = byName(t);
                if (hit) out[t] = answer(hit.row);
                else if (unknown.indexOf(t) < 0) unknown.push(t);
            });
            const cap = maxLookups === undefined ? 8 : Math.max(0, Math.floor(maxLookups) || 0);
            let left = unknown.slice(0, cap);
            while (left.length) {
                const fit = Math.min(left.length, NAME_BATCH, env.room('spare'));
                if (fit < 1) break;                    // no room to spare this minute: a later call asks
                const batch = left.slice(0, fit);
                left = left.slice(fit);
                const varDefs = batch.map(function (_, i) { return '$s' + i + ': String'; }).join(', ');
                const fragments = batch.map(function (_, i) {
                    return 'q' + i + ': Page(perPage: 1) { media(search: $s' + i + ', type: ANIME) { ' + FIELDS + ' } }';
                }).join('\n');
                const variables = {};
                batch.forEach(function (title, i) { variables['s' + i] = title; });
                let json = null;
                try { json = await env.post('query (' + varDefs + ') { ' + fragments + ' }', variables, 'spare', batch.length); }
                catch (e) { break; }                   // refused or unreachable: the next batch would fail the same way
                /* Not asked (null), or an error body with no data: nothing is written
                 * down, so these titles are simply asked about on a later call. */
                if (!json || !json.data) break;
                batch.forEach(function (title, i) {
                    const media = ((json.data['q' + i] || {}).media || [])[0];
                    if (media) out[title] = answer(put(media, title));
                    else { miss(title); out[title] = answer(null); }
                });
            }
            (titles || []).forEach(function (t) { if (typeof t === 'string' && !out[t]) out[t] = { cover: null, cover_color: null }; });
            return out;
        }

        return { put: put, miss: miss, byId: byId, byName: byName, answer: answer, apply: apply, lacks: lacks,
                 askIds: askIds, askNames: askNames, flush: flush, _state: st };
    }

    /* ── THE WEEK'S AIRINGS, KEPT. Added 2026-12-15. ────────────────────────────────────
     * The new-episode dots on FAVS need every episode that aired in the last seven days.
     * Both apps asked AniList for the whole week whenever they started: about ten pages
     * of fifty, ten of the thirty questions a minute, to learn a few hours of news. And a
     * crawl that was cut short was thrown away, so the next one started from the top.
     *
     * The week is kept (the server's file, the phone's storage). A check asks only for
     * what aired since the last answer, one page for most of a day, and adds it. The
     * whole week is asked for only when nothing usable is kept: a first start, or a week
     * away. A crawl that is cut short keeps the pages that arrived (they come oldest
     * first) and goes on from there next time.
     *
     * @param {object} env
     *   load()               -> what save() was last given, or null
     *   save(obj)
     *   ask(gt, lt, page)    -> Promise<{ rows, more }> one page of the schedule between
     *                           two times (seconds), oldest first; null when it was not
     *                           asked (no room to spare); throws when refused
     *   now()                -> ms (tests)
     *   freshMs              how long an answer is good for with no question (30 min)
     *   retryMs              how long after a failure before asking again (5 min)
     */
    const WEEK_S = 7 * 86400;
    function createWeek(env) {
        const now = env.now || Date.now;
        const freshMs = env.freshMs || 30 * 60 * 1000;
        const retryMs = env.retryMs || 5 * 60 * 1000;
        const maxPages = env.maxPages || 20;
        let st = null, loading = null, failedAt = 0;

        function load() {
            if (st) return st;
            st = { rows: [], to: 0, at: 0 };
            try {
                const j = env.load ? env.load() : null;
                if (j && Array.isArray(j.rows)) {
                    st = { rows: j.rows.filter(function (r) { return r && Number(r.airingAt) > 0; }),
                           to: Number(j.to) || 0, at: Number(j.at) || 0 };
                }
            } catch (e) { /* an unreadable week is an empty one */ }
            return st;
        }
        const since = function (weekAgo) { return st.rows.filter(function (r) { return r.airingAt > weekAgo; }); };
        const keyOf = function (r) { return ((r.media && r.media.id) || 0) + ':' + r.episode + ':' + r.airingAt; };
        /* Only what the dots are worked out from: the time, the episode, the two names. */
        const slim = function (r) {
            const m = r.media || {}, t = m.title || {};
            return { episode: r.episode, airingAt: Number(r.airingAt) || 0,
                     media: { id: m.id || null, title: { romaji: t.romaji || null, english: t.english || null } } };
        };

        async function refresh() {
            const t = now(), nowSec = Math.floor(t / 1000), weekAgo = nowSec - WEEK_S;
            /* Usable: the kept week still reaches into the week that is wanted. */
            const usable = st.to > weekAgo;
            const keep = usable ? since(weekAgo) : [];
            /* One second of overlap: the last answer asked for "before `to`", this one
             * asks for "after `to` - 1", and a row is never kept twice. */
            const gt = usable ? st.to - 1 : weekAgo;
            const got = [];
            let complete = true, more = true;
            try {
                for (let page = 1; more && page <= maxPages; page++) {
                    const ans = await env.ask(gt, nowSec, page);
                    if (!ans) { complete = false; break; }
                    for (let i = 0; i < (ans.rows || []).length; i++) got.push(ans.rows[i]);
                    more = !!ans.more;
                }
                if (more) complete = false;
            } catch (e) { complete = false; }

            if (!complete) failedAt = now();
            if (!got.length && !complete) return since(weekAgo);

            const seen = {};
            keep.forEach(function (r) { seen[keyOf(r)] = true; });
            let last = 0;
            got.forEach(function (raw) {
                const r = slim(raw);
                if (!r.airingAt) return;
                if (r.airingAt > last) last = r.airingAt;
                const k = keyOf(r);
                if (!seen[k]) { seen[k] = true; keep.push(r); }
            });
            /* Cut short: the week is known up to the last row that arrived. */
            st = { rows: keep, to: complete ? nowSec : Math.max(last, usable ? st.to : 0), at: complete ? t : 0 };
            try { if (env.save) env.save(st); } catch (e) { /* kept in memory for this run */ }
            return since(weekAgo);
        }

        /** The last seven days of airings. Never throws: with AniList refusing, or no
         *  room to spare, it is the week as far as it is known. */
        function rows() {
            load();
            const t = now(), weekAgo = Math.floor(t / 1000) - WEEK_S;
            if (st.at && t - st.at < freshMs) return Promise.resolve(since(weekAgo));
            if (loading) return loading;
            if (failedAt && t - failedAt < retryMs) return Promise.resolve(since(weekAgo));
            loading = refresh().then(function (list) { loading = null; return list; },
                                     function () { loading = null; return since(weekAgo); });
            return loading;
        }

        return { rows: rows, _state: function () { return load(); } };
    }

    return { create: create, createWeek: createWeek, key: key, dateKey: dateKey, FIELDS: FIELDS,
             NAME_BATCH: NAME_BATCH, FRESH_MS: FRESH_MS, MISS_MS: MISS_MS, WEEK_S: WEEK_S };
});
