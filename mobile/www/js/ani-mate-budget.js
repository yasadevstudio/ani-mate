// YASA PRESENTS
/**
 * ani-mate-budget.js: how many questions a source will take, kept in ONE place.
 *
 * ⛔ THIS FILE EXISTS BECAUSE THE APP WAS REFUSED BY ITS OWN CATALOG AND READ THE REFUSAL
 * AS "NOTHING FOUND". Measured 2026-11-12 from the developer's machine, with the request
 * the desktop server sends, back to back:
 *
 *     AllAnime  shows (search)          10 answered, the 11th refused: "try again in 8 seconds"
 *     AllAnime  show  (episode list)     6 answered, the 7th refused: "try again in 9 seconds"
 *
 * The two counts are separate: with search used up, an episode list still answered.
 * A refusal is not an HTTP error. It is HTTP 200 and
 *
 *     {"errors":[{"message":"Too many requests, please try again in 8 seconds."}],"data":...}
 *
 * One search in this app spent nine of the ten: the query itself and up to eight lookups
 * for titles AniList knew and AllAnime's list had not returned. So a second search inside
 * ten seconds was refused, the refusal parsed as JSON with no result list, and both apps
 * showed an empty page. Opening a show searches too. "Search came up empty, I tried again
 * and it worked" was this.
 *
 * WHAT IS HERE
 *
 *     create(limits)   a counter per kind of question. ask(kind, send, opts) runs `send`
 *                      when the source will take it:
 *                        need 'user'   someone is watching a spinner. Waits for room,
 *                                      and when the source refuses anyway (its count is
 *                                      per address; another device on the same network
 *                                      spends it too) waits the seconds it names and
 *                                      asks again. Gives up after `patienceMs`.
 *                        need 'spare'  the answer makes a result fuller and the result is
 *                                      whole without it. Asked only while the window has
 *                                      room to spare, never waited for. Resolves null
 *                                      when it was not asked.
 *                      ask(kind, send, { need, cost }): `cost` is what the source will
 *                      charge for this one request, 1 unless said. See "WHAT A QUESTION
 *                      COSTS" below. room(kind, need) says how much could be spent now.
 *     memo(opts)       what a source answered, for a few minutes. Searching for a show,
 *                      opening it and opening its next season ask for the same titles
 *                      again and again; this is what keeps that inside the count.
 *
 * ── HOW IT IS LOADED ──────────────────────────────────────────────────────────────────
 * The same arrangement as ani-mate-sync.js and ani-mate-franchise.js, and the same rule:
 *
 *     desktop   require()d by server/ani-mate-server.js
 *     phone     copied into mobile/www/js/ by `npm run sync:shared`, shipped in the APK,
 *               loaded before ani-mate-api.js
 *     node      require()d by tests/budget.test.js
 *
 * > RUN `npm run sync:shared` AFTER ANY EDIT, AND `npm run sync:verify` BEFORE A RELEASE.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.AniMateBudget = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* max: what the source was measured to take in one window. spare: how full the window
     * may be for a lookup nobody is waiting on, which leaves the rest for the next thing
     * the user asks. The window is half a second longer than the ten the source's own
     * message implies, so a clock that disagrees slightly errs toward asking late. */
    const ALLANIME = {
        shows: { max: 10, spare: 7, windowMs: 10500 },
        show:  { max: 6,  spare: 4, windowMs: 10500 },
    };

    /* AniList says its limit in a header on every answer: x-ratelimit-limit: 30 (a
     * minute), read 2026-11-12, with x-ratelimit-remaining beside it. A refusal is HTTP
     * 429 with retry-after. Spare lookups stop at 20, which leaves ten a minute for what
     * someone is waiting on.
     *
     * ⛔ WHAT A QUESTION COSTS. MEASURED 2026-12-15, AND IT IS NOT WHAT IT WAS.
     * On 2026-11-12 one request carrying 25 aliased `Page(search:)` sub-queries counted as
     * ONE. On 2026-12-15 the same shape is charged one PER SUB-QUERY:
     *
     *     a plain query                              left 29
     *     ONE request, 12 aliased Page searches      left 17      (12 charged)
     *     ONE request, Page { media(id_in: 38 ids) } charged 1
     *     ONE request, search perPage 50             charged 1
     *
     * The app asked about 25 titles in one request after every search and for every
     * favorite at start, so one search or one launch spent the minute, and everything
     * that only AniList can answer was refused until the minute turned: the RELEASES
     * tab showed an error and no cards, covers stayed blank, shows lost their English
     * names and their seasons. The counter here charged that request as 1 and learned
     * the truth from the answer's header, after the damage.
     *
     * So a caller now says what its request costs (the number of aliased root fields),
     * the counter spends that much BEFORE it sends, and a request that does not fit is
     * not sent at all. Ask by id (id_in, any number of shows for 1) wherever an id is
     * known; ask by name only for what has no id, a few at a time. */
    const ANILIST = {
        anilist: { max: 30, spare: 20, windowMs: 61000 },
    };

    /* After a question got no answer at all, how long the spare lookups leave the source
     * alone. A question someone is waiting on is still asked. */
    const QUIET_MS = 30000;

    class Refused extends Error {
        constructor(waitMs) {
            super('rate limited, ' + Math.ceil(waitMs / 1000) + 's to go');
            this.name = 'Refused';
            this.waitMs = waitMs;
        }
    }

    /**
     * The seconds a GraphQL answer asks us to wait, or 0 when it is not a refusal.
     * A refusal that names no number counts as ten.
     */
    function refusalSeconds(json) {
        const errors = json && Array.isArray(json.errors) ? json.errors : [];
        for (const e of errors) {
            const m = String((e && e.message) || '');
            if (!/too many requests/i.test(m)) continue;
            const n = /(\d+)\s*second/i.exec(m);
            return n ? Math.max(1, Number(n[1])) : 10;
        }
        return 0;
    }

    /**
     * @param {Object<string, {max:number, spare:number, windowMs:number}>} limits
     * @param {{ now?: () => number, sleep?: (ms:number) => Promise<void>, patienceMs?: number }} [env]
     *        `now` and `sleep` are the clock, replaceable so the tests do not wait.
     */
    function create(limits, env) {
        const now = (env && env.now) || Date.now;
        const sleep = (env && env.sleep) || ((ms) => new Promise((r) => setTimeout(r, ms)));
        const patienceMs = (env && env.patienceMs) || 12000;
        const state = {};
        for (const kind of Object.keys(limits)) {
            state[kind] = { max: limits[kind].max, spare: limits[kind].spare,
                            windowMs: limits[kind].windowMs, sent: [], restUntil: 0, quietUntil: 0 };
        }

        /** What one request may cost: a whole number from 1 to the window's size. */
        function costOf(kind, cost) {
            const n = Math.floor(Number(cost) || 1);
            return Math.max(1, Math.min(state[kind].max, n));
        }

        /** Milliseconds until the source will take a question of this kind that costs
         *  `cost` (1 unless said). */
        function wait(kind, cost) {
            const b = state[kind], t = now();
            while (b.sent.length && t - b.sent[0] >= b.windowMs) b.sent.shift();
            let w = Math.max(0, b.restUntil - t);
            /* How many of the oldest must leave the window before this one fits. */
            const over = b.sent.length + costOf(kind, cost) - b.max;
            if (over > 0) w = Math.max(w, b.sent[over - 1] + b.windowMs - t);
            return w;
        }

        /**
         * How much could be spent right now without waiting: for someone who is waiting
         * ('user', the default) up to the source's limit, for a spare lookup up to the
         * spare line. 0 while the source has asked for a rest or is not answering.
         * A caller sizes a batch of name lookups with this, so it never sends one the
         * source would refuse whole.
         */
        function room(kind, need) {
            const b = state[kind];
            if (!b) return 0;
            const t = now();
            while (b.sent.length && t - b.sent[0] >= b.windowMs) b.sent.shift();
            if (t < b.restUntil) return 0;
            if (need === 'spare') return t < b.quietUntil ? 0 : Math.max(0, b.spare - b.sent.length);
            return Math.max(0, b.max - b.sent.length);
        }

        /**
         * @param {string} kind    a key of `limits`
         * @param {() => Promise<any>} send   makes the request and resolves the parsed
         *        answer; rejects when there was no answer (a timeout, a challenge page)
         * @param {{ need?: string, cost?: number }} [opts]  `cost`: what the source
         *        charges for this one request (AniList: the number of aliased root
         *        fields in it). 1 when not said.
         * @returns {Promise<any>} the answer, or null for a spare question not asked
         */
        async function ask(kind, send, opts) {
            const b = state[kind];
            if (!b) throw new Error('no budget named ' + kind);
            const spare = !!opts && opts.need === 'spare';
            const cost = costOf(kind, opts && opts.cost);
            const deadline = now() + patienceMs;
            let failures = 0;
            for (;;) {
                const w = wait(kind, cost);
                if (spare) {
                    if (w > 0 || b.sent.length + cost > b.spare || now() < b.quietUntil) return null;
                } else if (w > 0) {
                    if (now() + w > deadline) throw new Refused(w);
                    await sleep(w + 50);
                    continue;
                }
                /* The whole cost is spent before the request leaves. */
                for (let i = 0, t = now(); i < cost; i++) b.sent.push(t);
                let json;
                try {
                    json = await send();
                } catch (e) {
                    /* No answer at all. Once more for someone who is waiting; never for
                     * a spare lookup. And while the source is not answering, the spare
                     * lookups stop asking it: eight of them each waiting out a timeout
                     * is the slow way to learn what the first one already said. */
                    b.quietUntil = now() + QUIET_MS;
                    if (spare || ++failures > 1 || now() + 1000 > deadline) throw e;
                    await sleep(1000);
                    continue;
                }
                const secs = refusalSeconds(json);
                if (!secs) return json;
                b.restUntil = now() + secs * 1000 + 250;
                if (spare) throw new Refused(secs * 1000);
                /* 'user': the loop waits restUntil out, or gives up past the deadline. */
            }
        }

        /**
         * What the source itself says about its count, when it says (AniList does, in
         * headers). Its number is the truth: it includes what the page, the phone and
         * anything else on this address has sent. If it has fewer left than this
         * counter thinks, the difference is written in as spent now.
         * @param {string} kind
         * @param {{ limit?: number, remaining?: number }} hint
         */
        function note(kind, hint) {
            const b = state[kind];
            if (!b || !hint) return;
            if (hint.limit > 0 && hint.limit !== b.max) {
                b.spare = Math.max(1, Math.round(b.spare * hint.limit / b.max));
                b.max = hint.limit;
            }
            if (typeof hint.remaining === 'number' && hint.remaining >= 0) {
                wait(kind);                                   // drops what has left the window
                const used = b.max - hint.remaining;
                const t = now();
                while (b.sent.length < used) b.sent.push(t);
            }
        }

        return { ask, wait, room, note, _state: state };
    }

    /**
     * A small memory of answers that are lists of rows.
     * Rows are copied in and out, because callers write on what they are given.
     * @param {{ ttlMs: number, emptyTtlMs: number, keep: number, now?: () => number }} opts
     */
    function memo(opts) {
        const now = opts.now || Date.now;
        const map = new Map();
        const copy = (rows) => rows.map((r) => Object.assign({}, r));
        return {
            /** The remembered rows, or null when there are none or they are too old. */
            recall(key) {
                const hit = map.get(key);
                if (!hit) return null;
                if (now() - hit.at > (hit.rows.length ? opts.ttlMs : opts.emptyTtlMs)) {
                    map.delete(key);
                    return null;
                }
                return copy(hit.rows);
            },
            remember(key, rows) {
                map.delete(key);
                map.set(key, { at: now(), rows: copy(rows) });
                while (map.size > opts.keep) map.delete(map.keys().next().value);
            },
            get size() { return map.size; },
        };
    }

    return { ALLANIME, ANILIST, Refused, refusalSeconds, create, memo };
});
