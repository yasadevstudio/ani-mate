// YASA PRESENTS
// ani-mate-api.js - ANI-MATE Client-Side API Module (Android)
// Ported from server-side ani-mate-server.js for Capacitor with CapacitorHttp

const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/121.0';
const ALLANIME_REFR = 'https://allanime.to';
const ALLANIME_API = 'https://api.allanime.day/api';

// Title corrections for AllAnime names that don't match AniList/MAL
const TITLE_MAP = {
    '1P': 'One Piece',
    'OP': 'One Piece',
    'AOT': 'Attack on Titan',
    'SNK': 'Shingeki no Kyojin',
    'JJK': 'Jujutsu Kaisen',
    'MHA': 'My Hero Academia',
    'KNY': 'Kimetsu no Yaiba',
    'SAO': 'Sword Art Online',
    'HXH': 'Hunter x Hunter',
    'FMA': 'Fullmetal Alchemist',
    'FMAB': 'Fullmetal Alchemist Brotherhood',
    'DS': 'Demon Slayer',
    'CSM': 'Chainsaw Man',
    'MP100': 'Mob Psycho 100',
    'OPM': 'One Punch Man',
    'DBS': 'Dragon Ball Super',
    'DBZ': 'Dragon Ball Z',
    'BC': 'Black Clover',
    'TOG': 'Tower of God',
    'SOL': 'Solo Leveling',
    'SxF': 'Spy x Family',
};

// Caches (memory-only, cleared on app restart)

const airingCache = {};
const AIRING_CACHE_TTL = 5 * 60 * 1000;

const infoCache = {};
const INFO_CACHE_TTL = 60 * 60 * 1000;

// === NATIVE HTTP HELPERS ===
// Use Capacitor's native HTTP plugin directly for AllAnime requests.
// The patched fetch may not properly forward headers or may trigger
// Cloudflare challenges due to TLS fingerprint differences.
const CapHttp = window.Capacitor?.Plugins?.CapacitorHttp;

const ALLANIME_TIMEOUT = 12000;

const ALLANIME_HEADERS = {
    'User-Agent': AGENT,
    'Referer': ALLANIME_REFR,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
};

// ⛔ ALLANIME MUST BE POST. GET IS CLOUDFLARE-BLOCKED AND ALWAYS HAS BEEN.
// Measured 2026-10-05 against the live API, same machine, same minute:
//     GET  https://api.allanime.day/api?variables=...&query=...  -> 403, "Just a moment..."
//     POST https://api.allanime.day/api  {variables, query}       -> 200
// The desktop server has used POST since v0.4.4 (server/ani-mate-server.js lines 187, 240),
// which is the entire reason desktop worked and mobile did not. DEVELOPMENT.md line 19 has
// said "POST ... GET is Cloudflare-blocked" since April.
//
// The 2026-08-25 note in this file concluded the challenge was "unsolvable" and shipped the
// source disabled. It was never a challenge. It was the wrong verb.
//
// Mobile builds its URLs as `${ALLANIME_API}?${params}`, so this splits the query string
// back out and sends it as a JSON body. Call sites keep passing a URL and do not change.
function allanimeSplit(url) {
    const u = new URL(url);
    const variables = u.searchParams.get('variables');
    const query = u.searchParams.get('query');
    return {
        endpoint: u.origin + u.pathname,
        body: JSON.stringify({
            variables: variables ? JSON.parse(variables) : undefined,
            query: query || undefined,
        }),
    };
}

// AllAnime GET request returning parsed JSON.
// THROWS on failure — see allanimeGetSafe below, which is what callers must use.
async function allanimeGet(url) {
    if (CapHttp) {
        const { endpoint, body } = allanimeSplit(url);
        const resp = await CapHttp.post({
            url: endpoint,
            headers: { ...ALLANIME_HEADERS, 'Content-Type': 'application/json' },
            data: JSON.parse(body),
            /* Without these a request to a host that accepts the connection and then
             * says nothing waits for as long as the system allows. */
            connectTimeout: ALLANIME_TIMEOUT,
            readTimeout: ALLANIME_TIMEOUT,
        });
        if (resp.status !== 200) throw new Error(`AllAnime HTTP ${resp.status}`);
        // CapHttp auto-parses JSON if content-type is application/json
        if (typeof resp.data === 'string') {
            if (resp.data.trimStart().startsWith('<')) throw new Error('AllAnime returned HTML (Cloudflare challenge)');
            return JSON.parse(resp.data);
        }
        return resp.data;
    }
    const { endpoint, body } = allanimeSplit(url);
    const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { ...ALLANIME_HEADERS, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(ALLANIME_TIMEOUT),
    });
    if (!resp.ok) throw new Error(`AllAnime HTTP ${resp.status}`);
    return resp.json();
}

// Non-throwing form, and it is worth keeping for its own sake: a throwing call aborted its
// caller before any fallback could run, so one dead source made the whole app look dead
// rather than merely sourceless. The redundancy chain existed and was unreachable.
//
// THE 403 IT WAS WRITTEN FOR WAS NOT A CHALLENGE. It was a GET against an endpoint that
// only accepts POST — fixed above, measured 2026-10-05. The wrapper stays because sources
// will keep dying for real reasons; the diagnosis in the old note was simply wrong.
// Returns null instead of throwing.
async function allanimeGetSafe(url) {
    try { return await allanimeGet(url); }
    catch (e) { return null; }
}

/* ── ALLANIME KEEPS A COUNT, SO THIS DOES TOO ───────────────────────────────────────
 * Ten searches and six episode lists in ten seconds, measured 2026-11-12. The eleventh
 * is answered HTTP 200 with {"errors":[{"message":"Too many requests, ..."}]}, which
 * parses, carries no result list, and used to read as "nothing found". The count and the
 * rules for who waits and who is skipped are in ani-mate-budget.js, the same file the
 * desktop server uses. A search and an episode list go through allanimeAsk(). */
const AA_BUDGET = window.AniMateBudget
    ? window.AniMateBudget.create(window.AniMateBudget.ALLANIME) : null;
const AA_SEARCHES = window.AniMateBudget
    ? window.AniMateBudget.memo({ ttlMs: 5 * 60 * 1000, emptyTtlMs: 2 * 60 * 1000, keep: 200 }) : null;

/**
 * One counted question to AllAnime.
 * @param {string} kind   'shows' (a search) or 'show' (an episode list)
 * @param {string} url    as allanimeGet takes it
 * @param {string} [need] 'user' waits for room. 'spare' is asked only while there is room
 *                        to spare, and resolves null when it was not asked.
 * @returns {Promise<any>} the parsed answer. Throws when there was none.
 */
function allanimeAsk(kind, url, need) {
    if (!AA_BUDGET) return allanimeGet(url);
    return AA_BUDGET.ask(kind, () => allanimeGet(url), { need: need || 'user' });
}

/* ── ANILIST: ONE DOOR ──────────────────────────────────────────────────────────────
 * Thirty requests a minute for everything this address sends (AniList's own
 * x-ratelimit-limit header, read 2026-11-12), and the desktop app on the same network
 * spends from the same thirty. Eight places in the phone's code asked AniList on their
 * own; most did not look at the status, so a refusal read as "no data", and for covers
 * was remembered that way for five minutes.
 *
 *   need 'user'    what someone is waiting on: a search, a show's description, a tab
 *   need 'spare'   covers and details for cards, the airing crawl, the content index.
 *                  Asked only while there is room to spare. Resolves NULL when it was
 *                  not asked: write nothing down for it, and ask on a later call.
 *
 * Resolves the parsed body. Throws when AniList refused or did not answer; a caller that
 * catches must not remember the throw as an empty answer.
 *
 * `cost`: what AniList charges for this request: the number of aliased root fields in
 * the query (measured 2026-12-15: one request with 12 `qN: Page(search:)` fields was
 * charged 12). A plain query, a page of a list and an `id_in` of any size are 1. */
/* series, short or movie: the ONE rule, shared with the desktop (ani-mate-franchise.js).
 * It was written out five times in this file, by episode count alone, so a TV show with
 * one episode out was a "MOVIE". retypeRow() is for a row whose AniList details have
 * just been put on it. */
const showTypeOf = (count, format) => ((window.AniMateFranchise && window.AniMateFranchise.showType)
    ? window.AniMateFranchise.showType(count, format) : '');
const retypeRow = (row) => ((window.AniMateFranchise && window.AniMateFranchise.retype)
    ? window.AniMateFranchise.retype(row) : row);

const AL_BUDGET = window.AniMateBudget
    ? window.AniMateBudget.create(window.AniMateBudget.ANILIST, { patienceMs: 5000 }) : null;

async function anilistPost(query, variables, timeoutMs = 8000, need = 'user', cost = 1) {
    const send = async () => {
        const resp = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ query, variables }),
            signal: AbortSignal.timeout(timeoutMs)
        });
        if (AL_BUDGET && resp.headers) {
            const left = resp.headers.get('x-ratelimit-remaining');
            AL_BUDGET.note('anilist', {
                limit: parseInt(resp.headers.get('x-ratelimit-limit')) || 0,
                remaining: left === null ? undefined : parseInt(left),
            });
        }
        if (resp.status === 429) {
            const named = resp.headers ? parseInt(resp.headers.get('retry-after') || '60') : 60;
            const wait = Math.min(300, Math.max(5, named || 60));
            return { errors: [{ message: 'Too many requests, please try again in ' + wait + ' seconds.' }] };
        }
        if (!resp.ok) throw new Error('AniList answered HTTP ' + resp.status);
        return resp.json();
    };
    if (AL_BUDGET) return AL_BUDGET.ask('anilist', send, { need, cost });
    const json = await send();
    if (json && json.errors && !json.data) throw new Error('AniList refused');
    return json;
}

/* ── WHAT ANILIST HAS SAID ABOUT A SHOW, KEPT ON THE PHONE ──────────────────────────
 * ⛔ ADDED 2026-12-15. The phone asked AniList about every row of a search BY NAME, 25
 * names to a request, and AniList charges that request 25 of the 30 a minute the whole
 * network gets (see "WHAT A QUESTION COSTS" in ani-mate-budget.js). One search spent the
 * minute; RELEASES then said "Error: rate limited, 42s to go". What AniList said was
 * also forgotten after an hour, and at every start.
 *
 * The store and the two ways of asking are in ani-mate-kept.js, the file the desktop
 * server uses. Here: where the phone keeps it. It is a cache: clearing it costs
 * lookups, never data. A phone keeps fewer rows, with shorter descriptions. */
const KEPT = window.AniMateKept ? window.AniMateKept.create({
    load: () => { try { return JSON.parse(localStorage.getItem('animate_meta_v1') || 'null'); } catch (e) { return null; } },
    save: (o) => { localStorage.setItem('animate_meta_v1', JSON.stringify(o)); },
    post: (query, variables, need, cost) => anilistPost(query, variables, 8000, need, cost),
    room: (need) => (AL_BUDGET ? AL_BUDGET.room('anilist', need) : 3),
    keepIds: 1200, keepNames: 3000, descriptionMax: 500,
}) : null;
/* What was learned in the last seconds is written when the page goes away. The store
 * gathers its writes for three seconds, and a phone app is put away without notice:
 * what it had just been told about a cover was asked for again at the next start. */
if (KEPT) {
    const keepNow = () => { try { KEPT.flush(); } catch (e) { /* asked again another day */ } };
    document.addEventListener('visibilitychange', () => { if (document.hidden) keepNow(); });
    window.addEventListener('pagehide', keepNow);
}

/** What is kept for a show right now, with no request: by AniList id, then by name.
 *  Returns the answer shape (cover, cover_color, genres, ...) or null. */
function keptFor(anilistId, name) {
    if (!KEPT) return null;
    const row = anilistId ? KEPT.byId(anilistId) : null;
    if (row && !row.gone) return KEPT.answer(row);
    const hit = name ? KEPT.byName(name) : null;
    return hit && hit.row ? KEPT.answer(hit.row) : null;
}
window.anilistPost = anilistPost;

/* The last seven days of airings, for the new-episode dots on FAVS, kept on the phone.
 * A check asks AniList only for what aired since the last one (createWeek in
 * ani-mate-kept.js): one spare question for most of a day, where every start of the app
 * used to page through the whole week, about ten of the thirty a minute. */
const WEEK_GQL = `query ($page: Int, $gt: Int, $lt: Int) {
    Page(page: $page, perPage: 50) {
        pageInfo { hasNextPage }
        airingSchedules(airingAt_greater: $gt, airingAt_lesser: $lt, sort: [TIME]) {
            episode airingAt media { id title { romaji english } }
        }
    }
}`;
const WEEK = (window.AniMateKept && window.AniMateKept.createWeek) ? window.AniMateKept.createWeek({
    load: () => { try { return JSON.parse(localStorage.getItem('animate_week_v1') || 'null'); } catch (e) { return null; } },
    save: (o) => { localStorage.setItem('animate_week_v1', JSON.stringify(o)); },
    ask: async (gt, lt, page) => {
        const json = await anilistPost(WEEK_GQL, { page, gt, lt }, 8000, 'spare');
        if (json === null) return null;                 // no room to spare: not asked
        const pg = json && json.data && json.data.Page;
        if (!pg) throw new Error('AniList answered without data');
        return { rows: pg.airingSchedules || [], more: !!(pg.pageInfo && pg.pageInfo.hasNextPage) };
    },
}) : null;
/** Every episode that aired in the last seven days, as far as it is known. Never throws. */
const weekAirings = () => (WEEK ? WEEK.rows() : Promise.resolve([]));

// AllAnime GET request returning raw text
async function allanimeGetText(url) {
    if (CapHttp) {
        const { endpoint, body } = allanimeSplit(url);
        const resp = await CapHttp.post({
            url: endpoint,
            headers: { ...ALLANIME_HEADERS, 'Content-Type': 'application/json' },
            data: JSON.parse(body),
            responseType: 'text',
            connectTimeout: ALLANIME_TIMEOUT,
            readTimeout: ALLANIME_TIMEOUT,
        });
        if (resp.status !== 200) throw new Error(`AllAnime HTTP ${resp.status}`);
        return typeof resp.data === 'object' ? JSON.stringify(resp.data) : String(resp.data);
    }
    const { endpoint, body } = allanimeSplit(url);
    const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { ...ALLANIME_HEADERS, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(ALLANIME_TIMEOUT),
    });
    return resp.text();
}

// Provider link fetch (with timeout, may be different domains)
async function providerFetch(url) {
    try {
        if (CapHttp) {
            const resp = await CapHttp.get({
                url,
                headers: ALLANIME_HEADERS,
                responseType: 'text',
                connectTimeout: 8000,
                readTimeout: 8000
            });
            if (resp.status && resp.status >= 400) return '';
            const data = typeof resp.data === 'object' ? JSON.stringify(resp.data) : String(resp.data);
            // Reject if response looks like HTML (error page) or is too large (binary)
            if (data.trimStart().startsWith('<') || data.length > 50000) return '';
            return data;
        }
        const resp = await fetch(url, {
            headers: { 'User-Agent': AGENT, 'Referer': ALLANIME_REFR },
            signal: AbortSignal.timeout(8000)
        });
        if (!resp.ok) return '';
        return resp.text();
    } catch {
        return '';
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// SEARCH RANKING — keyword and content, blended, over the merged result set.
//
// Two signals:
//   KEYWORD  how well the query matches a TITLE (name, English title, synonyms).
//            exact > prefix > substring > all-tokens > partial > edit distance.
//   CONTENT  how well the query matches what the show IS — description, genres
//            and AniList tags — scored with BM25 across the candidate set.
//
// Honest about what this is: lexical-semantic, not embedding-semantic. It matches
// meaning-bearing TEXT, so "pharmacist in the palace" now finds Apothecary Diaries
// because the description says exactly that. It will NOT infer that "medicine girl
// royal court" means the same thing. That needs an embedding model and an index,
// which is a separate build.
// ─────────────────────────────────────────────────────────────────────────────

const SEARCH_STOP = new Set(['the','a','an','of','and','in','on','to','is','it','for',
    'with','his','her','its','that','this','be','are','as','at','by','from','or','was',
    'were','who','what','about','anime','show','series','season']);

function searchTok(s) {
    return (s || '').toLowerCase()
        .replace(/<[^>]*>/g, ' ')
        .replace(/&[a-z]+;/g, ' ')
        .replace(/[^a-z0-9぀-ヿ一-鿿]+/g, ' ')
        .split(' ')
        .filter(w => w.length > 1 && !SEARCH_STOP.has(w));
}

// Levenshtein, capped — anything past the cap is "not close" and the exact
// distance stops mattering.
function editDist(a, b, cap = 8) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > cap) return cap + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        let best = i;
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
                              prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (cur[j] < best) best = cur[j];
        }
        if (best > cap) return cap + 1;
        prev = cur;
    }
    return prev[b.length];
}

function keywordScore(q, r, norm) {
    const qn = norm(q);
    if (!qn) return 0;
    const qt = searchTok(q);
    const titles = [r.name, r.title_english, ...(r.synonyms || [])]
        .filter(Boolean).map(norm).filter(Boolean);
    /* ⚠ A TITLE IS ALSO TRIED WITHOUT ITS LEADING ARTICLE, and so is the query. "The
     * Apothecary Diaries" IS what "apothecary diaries" names. Scored as only CONTAINING
     * it (62) it tied with "The Apothecary Diaries Season 2", the longer synopsis broke
     * the tie, and the card for the show opened its second season. Found 2026-12-16 by
     * the live case v051-apothecary-card, on the released 0.7.4. The better of the two
     * readings counts, so this never lowers a score. A query that is an article and
     * one or two letters is left as typed: "the a" must not match every title with an
     * "a" in it. */
    const bare = (s) => s.replace(/^(?:the|an|a) (?=\S)/, '');
    const direct = (t, k) => (t === k ? 100
        : t.startsWith(k) ? 80 - Math.min(16, (t.length - k.length) / 3)
        : t.includes(k) ? 62 : -1);
    const qb = bare(qn).length >= 3 ? bare(qn) : qn;
    let best = 0;
    for (const t of titles) {
        let sc = direct(t, qn);
        const tb = bare(t);
        if (qb && (tb !== t || qb !== qn)) sc = Math.max(sc, direct(tb, qb));
        if (sc < 0) {
            const tt = new Set(searchTok(t));
            const hit = qt.filter(w => tt.has(w)).length;
            if (qt.length && hit === qt.length) sc = 55;
            else if (hit) sc = 18 + 26 * (hit / qt.length);
            else {
                const d = editDist(qn, t);
                const sim = 1 - d / Math.max(qn.length, t.length, 1);
                sc = sim > 0.72 ? 32 * sim : 0;
            }
        }
        if (sc > best) best = sc;
    }
    return best;
}

// BM25 over description + genres + tags, across just this result set. A small
// corpus is fine: the job is to order these candidates, not to search the world.
function contentScores(q, items) {
    const qt = [...new Set(searchTok(q))];
    const docs = items.map(r => searchTok(
        [r.description, (r.genres || []).join(' '), (r.tags || []).join(' ')].join(' ')));
    const N = docs.length || 1;
    const avgdl = docs.reduce((a, d) => a + d.length, 0) / N || 1;
    const df = Object.create(null);
    for (const d of docs) for (const w of new Set(d)) df[w] = (df[w] || 0) + 1;
    const k1 = 1.5, b = 0.75;
    return docs.map(d => {
        if (!d.length) return 0;
        const tf = Object.create(null);
        for (const w of d) tf[w] = (tf[w] || 0) + 1;
        let s = 0;
        for (const w of qt) {
            const f = tf[w];
            if (!f) continue;
            const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5));
            s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.length / avgdl));
        }
        return s;
    });
}

// Blend and sort in place.
//
// The weighting is ADAPTIVE, and it has to be. A fixed split ranked "Cowboy Bebop"
// below "Cowboy Bebop: Tengoku no Tobira", because the movie's synopsis repeats the
// franchise name and the 26-episode series carried no description at all. Two rules
// come out of that:
//
//   1. Content only earns real weight when NO title matched well. If someone typed
//      a title, titles decide. Content is for queries that describe a show.
//   2. A missing description is missing DATA, not a zero match. Scoring it 0 punishes
//      an entry for a gap in the upstream metadata, so it inherits the set's median.
function rankResults(q, items, norm) {
    if (!items.length) return items;
    const content = contentScores(q, items);
    const hasText = items.map(r =>
        !!((r.description && r.description.length > 40) || (r.tags || []).length));
    const maxC = Math.max(1e-9, ...content);

    const kws = items.map(r => keywordScore(q, r, norm));
    const bestKw = Math.max(0, ...kws);
    const wC = bestKw >= 70 ? 0.10 : bestKw >= 45 ? 0.30 : 0.60;
    const wK = 1 - wC;

    const present = content.filter((_, i) => hasText[i]).sort((a, b) => a - b);
    const medC = present.length ? present[Math.floor(present.length / 2)] : 0;

    items.forEach((r, i) => {
        const kw = kws[i];
        const raw = hasText[i] ? content[i] : medC;
        const cn = 100 * (raw / maxC);
        // Popularity is a real signal for "which of these did they mean", not just
        // a tiebreak: the main series is always far more popular than its recap.
        const pop = Math.log10(1 + (r.popularity || 0)) * 3;
        r.kw_score = Math.round(kw);
        r.content_score = Math.round(cn);
        r.search_score = Math.round(kw * wK + cn * wC + pop);
    });
    items.sort((a, b) => b.search_score - a.search_score
                      || (b.popularity || 0) - (a.popularity || 0));
    return items;
}

// Raw AllAnime title search. Split out of searchAnime() so the content-index
// fallback can resolve a concept hit back to a playable entry without recursing
// through the whole merge.
async function allAnimeSearchRaw(query, mode = 'sub', allowAdult = false, need = 'user') {
    const searchGql = `query($search: SearchInput $limit: Int $page: Int $translationType: VaildTranslationTypeEnumType $countryOrigin: VaildCountryOriginEnumType) { shows( search: $search limit: $limit page: $page translationType: $translationType countryOrigin: $countryOrigin ) { edges { _id name availableEpisodes __typename } } }`;

    const variables = JSON.stringify({
        search: { allowAdult, allowUnknown: false, query },
        limit: 40,
        page: 1,
        translationType: mode,
        countryOrigin: 'ALL'
    });

    const params = new URLSearchParams({ variables, query: searchGql });
    const apiUrl = `${ALLANIME_API}?${params.toString()}`;

    const key = mode + '|' + (allowAdult ? 1 : 0) + '|' + String(query).trim().toLowerCase();
    const kept = AA_SEARCHES ? AA_SEARCHES.recall(key) : null;
    if (kept) return kept;

    /* No answer and a refusal both leave `data` empty and neither is remembered: only an
     * answer that carries a result list is an answer. This does not throw either way;
     * the caller has other sources to ask. */
    let data = null;
    try { data = await allanimeAsk('shows', apiUrl, need); } catch (e) { data = null; }

    const out = [];
    const edges = data && data.data && data.data.shows && data.data.shows.edges;
    if (Array.isArray(edges)) {
        for (const show of edges) {
            const epCount = show.availableEpisodes?.[mode] || 0;
            if (epCount > 0) {
                const type = showTypeOf(epCount) || 'short';
                out.push({ id: show._id, name: show.name, episodes: epCount, type });
            }
        }
        if (AA_SEARCHES) AA_SEARCHES.remember(key, out);
    }
    return out;
}

// Search anime via AllAnime GraphQL, then merge, group and rank.
async function searchAnime(query, mode = 'sub', allowAdult = false) {
    const results = await allAnimeSearchRaw(query, mode, allowAdult);
    results.sort((a, b) => b.episodes - a.episodes);

    // Dual-source search: AllAnime (primary/streams) + AniList (fuzzy/romaji)
    /* Fifty, not fifteen: the request is charged the same (one), and every row it names
     * is a row that needs no lookup of its own. */
    const aniListResults = await searchAniList(query, 50).catch(() => []);

    const existingNames = new Set(results.map(r => r.name.toLowerCase()));

    // Normalize name for fuzzy matching (strip punctuation, collapse whitespace)
    const normName = (s) => (s || '').toLowerCase()
        // Fold unicode punctuation to ASCII FIRST. AniList writes "Journey’s End" with
        // U+2019 and AllAnime writes "Journey's End" with an ASCII quote; stripping only
        // the ASCII one left the two titles unequal, so the same show came back twice,
        // one copy grouped into its franchise and one orphaned next to it.
        .replace(/[\u2018\u2019\u201B\u02BC\u2032]/g, "'")
        .replace(/[\u201C\u201D\u2033]/g, '"')
        .replace(/[:\-\u2010\u2011\u2012\u2013\u2014\u2015.,'"!?()\uFF08\uFF09\u300C\u300D\u300E\u300F\/\\~\uFF5E\u30FB]/g, ' ')
        .replace(/\s+/g, ' ').trim();

    // Strip season/part suffixes for base-title matching
    const stripSeason = (s) => s.replace(/\b(season|part|cour|s)\s*\d+/gi, '').replace(/\b\d+(st|nd|rd|th)\s*(season|part|cour)/gi, '').replace(/\s+(ii|iii|iv|v|vi)$/i, '').replace(/\s+/g, ' ').trim();

    // Season number from a title. Absent means season 1.
    const seasonNum = (s) => {
        const m = s.match(/\b(\d+)\s*(?:st|nd|rd|th)\s+season\b/)
               || s.match(/\bseason\s*(\d+)\b/)
               || s.match(/\bpart\s*(\d+)\b/)
               || s.match(/\bcour\s*(\d+)\b/);
        if (m) return parseInt(m[1], 10);
        const rom = s.match(/\s+(ii|iii|iv|v|vi)$/);
        if (rom) return { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 }[rom[1]];
        return 1;
    };

    // Multi-pass AniList matching: exact -> base title -> prefix.
    // Mobile previously did EXACT ONLY, so most entries got no AniList data at all
    // and therefore no date, no franchise and no content text to search on.
    // Passes 2 and 3 require the SEASON NUMBERS TO AGREE, otherwise "... Season 3"
    // matches the season 1 entry and inherits its date, cover and description.
        // A prefix match is only safe if what remains after the shared prefix is
        // nothing, or a season marker. Without this, normName('Dragon Ball') is
        // 'dragonball' — ten characters, so it clears the length floor — and every
        // title in the franchise starts with it. 'dragonballsuperbroly' leaves
        // 'superbroly', and a 2018 film inherited the 1986 series' date, format,
        // cover and description. 27 of 40 Dragon Ball results were affected.
        //
        // The v0.5.1 season guard does not catch this: none of those titles carry a
        // season number, so seasonNum() returns 1 for all of them and they "agree".
        // Measured 2026-10-12.
        const SEASON_TAIL = /^(?:season|part|cour|s)?(?:\d+|i{1,3}|iv|vi?)$/;
        const prefixSafe = (long, short) => {
            if (!long.startsWith(short)) return false;
            const rest = long.slice(short.length);
            return rest === '' || SEASON_TAIL.test(rest);
        };
        const containsSafe = (a, b) =>
            a.length >= b.length ? prefixSafe(a, b) : prefixSafe(b, a);

    function findAniMatch(name, aniResults) {
        const n = normName(name);
        const nBase = stripSeason(n);
        const nSeason = seasonNum(n);
        let m = aniResults.find(a =>
            (a.title_romaji && normName(a.title_romaji) === n) ||
            (a.title_english && normName(a.title_english) === n));
        if (m) return m;
        m = aniResults.find(a => {
            const rN = normName(a.title_romaji || ''), eN = normName(a.title_english || '');
            const rB = stripSeason(rN), eB = stripSeason(eN);
            if (rB && rB === nBase && seasonNum(rN) === nSeason) return true;
            if (eB && eB === nBase && seasonNum(eN) === nSeason) return true;
            return false;
        });
        if (m) return m;
        if (n.length >= 8) {
            m = aniResults.find(a => {
                const r = normName(a.title_romaji || ''), e = normName(a.title_english || '');
                const okR = r.length >= 8 && containsSafe(r, n) && seasonNum(r) === nSeason;
                const okE = e.length >= 8 && containsSafe(e, n) && seasonNum(e) === nSeason;
                return okR || okE;
            });
        }
        return m || null;
    }

    // Everything AniList returned goes into the local content index, so the
    // corpus grows from ordinary use.
    try { window.CONTENT_INDEX?.upsert(aniListResults); } catch { /* never block a search */ }

    // Enrich AllAnime results with AniList data
    for (const r of results) {
        const rNorm = normName(r.name);
        let aniMatch = findAniMatch(r.name, aniListResults);
        // Fallback: check TITLE_MAP alias (e.g. "1P" → "One Piece"), case-insensitive
        const aliasKey = Object.keys(TITLE_MAP).find(k => k.toLowerCase() === r.name.toLowerCase());
        if (!aniMatch && aliasKey) {
            const aliasNorm = normName(TITLE_MAP[aliasKey]);
            aniMatch = aniListResults.find(a =>
                !a.isAdult &&
                ((a.title_romaji && normName(a.title_romaji) === aliasNorm) ||
                (a.title_english && normName(a.title_english) === aliasNorm))
            ) || aniListResults.find(a =>
                (a.title_romaji && normName(a.title_romaji) === aliasNorm) ||
                (a.title_english && normName(a.title_english) === aliasNorm)
            );
        }
        // If TITLE_MAP matched, fix the display name (abbreviation → real title)
        if (aliasKey) {
            r.name = (aniMatch?.title_romaji) || TITLE_MAP[aliasKey];
            if (!r.title_english) r.title_english = aniMatch?.title_english || null;
        }
        // If aniMatch is adult but AllAnime source isn't marked adult, skip the match
        if (aniMatch && aniMatch.isAdult) {
            const nameMatch = normName(aniMatch.title_romaji) === rNorm || normName(aniMatch.title_english) === rNorm;
            if (!nameMatch && !aliasKey) aniMatch = null;
        }
        if (aniMatch) {
            if (!r.title_english) r.title_english = aniMatch.title_english;
            r.cover = r.cover || aniMatch.cover;
            r.description = r.description || aniMatch.description;
            r.anilist_format = aniMatch.format;
            r.genres = (aniMatch.genres || []).filter(g => aniMatch.isAdult || g !== 'Hentai');
            r.anilist_id = aniMatch.anilist_id;
            // Ordering and scoring signals. start_key is what seasons sort on.
            r.start_key = aniMatch.start_key || 0;
            r.popularity = aniMatch.popularity || 0;
            r.tags = aniMatch.tags || [];
            r.synonyms = aniMatch.synonyms || [];
        }
    }

    // Find AniList results NOT already in AllAnime results
    const aniListOnly = aniListResults.filter(a => {
        if (!allowAdult && a.isAdult) return false; // Skip adult AniList results when NSFW off
        const names = [a.title_english, a.title_romaji].filter(Boolean).map(n => n.toLowerCase());
        return !names.some(n => existingNames.has(n));
    });

    // Search AllAnime for AniList-only titles (parallel, max 3)
    const secondarySearches = aniListOnly.slice(0, 3).map(async (aniResult) => {
        const searchName = aniResult.title_romaji || aniResult.title_english;
        if (!searchName) return null;
        try {
            const subGql = `query($search: SearchInput $limit: Int $page: Int $translationType: VaildTranslationTypeEnumType $countryOrigin: VaildCountryOriginEnumType) { shows( search: $search limit: $limit page: $page translationType: $translationType countryOrigin: $countryOrigin ) { edges { _id name availableEpisodes __typename } } }`;
            const subVars = JSON.stringify({
                search: { allowAdult, allowUnknown: false, query: searchName },
                limit: 5, page: 1, translationType: mode, countryOrigin: 'ALL'
            });
            const subParams = new URLSearchParams({ variables: subVars, query: subGql });
            /* A lookup, not the search: asked only while AllAnime has room to spare. */
            const subData = await allanimeAsk('shows', `${ALLANIME_API}?${subParams.toString()}`, 'spare');
            const subShows = subData?.data?.shows?.edges || [];
            for (const show of subShows) {
                const epCount = show.availableEpisodes?.[mode] || 0;
                if (epCount > 0 && !existingNames.has(show.name.toLowerCase())) {
                    const type = showTypeOf(epCount) || 'short';
                    return {
                        id: show._id, name: show.name, episodes: epCount, type,
                        cover: aniResult.cover, description: aniResult.description,
                        title_english: aniResult.title_english
                    };
                }
            }
        } catch { /* skip */ }
        return null;
    });

    const secondaryResults = (await Promise.all(secondarySearches)).filter(Boolean);
    for (const r of secondaryResults) {
        if (!existingNames.has(r.name.toLowerCase())) {
            results.push(r);
            existingNames.add(r.name.toLowerCase());
        }
    }

    // Franchise grouping via AniList relations (union-find)
    const ufParent = {};
    function ufFind(x) { return ufParent[x] === undefined ? x : (ufParent[x] = ufFind(ufParent[x])); }
    function ufUnion(a, b) { const ra = ufFind(a), rb = ufFind(b); if (ra !== rb) ufParent[Math.max(ra, rb)] = Math.min(ra, rb); }

    // Build comprehensive name→anilist_id map (search results + ALL relations)
    const nameToAniId = {};
    const aniIdFormat = {};
    const aniIdStart = {};   // anilist id -> release key, for season ordering
    const aniIdPop = {};     // anilist id -> popularity, for search ranking
    for (const a of aniListResults) {
        if (a.title_romaji) nameToAniId[normName(a.title_romaji)] = a.anilist_id;
        if (a.title_english) nameToAniId[normName(a.title_english)] = a.anilist_id;
        aniIdFormat[a.anilist_id] = a.format;
        aniIdStart[a.anilist_id] = a.start_key || 0;
        aniIdPop[a.anilist_id] = a.popularity || 0;
        // Synonyms catch alternate romanisations the two sources disagree
        // on, which is one way an entry sits ungrouped beside its own franchise.
        for (const syn of (a.synonyms || [])) {
            const k = normName(syn);
            if (k && !nameToAniId[k]) nameToAniId[k] = a.anilist_id;
        }
        if (a.relations) {
            for (const rel of a.relations) {
                if (rel.title_romaji) nameToAniId[normName(rel.title_romaji)] = rel.id;
                if (rel.title_english) nameToAniId[normName(rel.title_english)] = rel.id;
                aniIdFormat[rel.id] = rel.format;
                if (rel.start_key) aniIdStart[rel.id] = rel.start_key;
            }
        }
    }
    for (const a of aniListResults) {
        if (!a.relations) continue;
        for (const rel of a.relations) ufUnion(a.anilist_id, rel.id);
    }

    // Name-pattern franchise overrides (catches series AniList doesn't link).
    // The list lives in the shared module (ani-mate-franchise.js), the same file the
    // desktop server reads it from. It used to be written out here as well, under a
    // note that said KEEP IN STEP, and it had already fallen out of step once: this
    // file had 18 names while the server had 36.
    const FRANCHISE_PATTERNS = (window.AniMateFranchise && window.AniMateFranchise.PATTERNS) || [];
    // patternFid gives these franchises a STABLE id. ufFind() returns the smallest
    // AniList id in whatever union THIS query happened to build, so the same show came
    // back under different franchise ids from different searches and anything stored
    // against it went stale. A pattern name does not vary by query.
    const patternFid = {};
    for (const pattern of FRANCHISE_PATTERNS) {
        const pNorm = normName(pattern);
        const matchingIds = Object.entries(nameToAniId)
            .filter(([name]) => name.startsWith(pNorm) || name === pNorm)
            .map(([, id]) => id);
        for (let i = 1; i < matchingIds.length; i++) ufUnion(matchingIds[0], matchingIds[i]);
        // Longest pattern wins, so "jojo's bizarre adventure" beats "jojo".
        for (const id of matchingIds) {
            if (!patternFid[id] || pNorm.length > patternFid[id].length) patternFid[id] = pNorm;
        }
    }

    for (const r of results) {
        const rNorm = normName(r.name);
        const rEnNorm = r.title_english ? normName(r.title_english) : null;
        const aniId = nameToAniId[rNorm] || (rEnNorm && nameToAniId[rEnNorm]);
        if (aniId) {
            r.anilist_id = aniId;
            // Stable key where a pattern applies, union-find root otherwise. Read off
            // the ROOT so every member of a union agrees.
            const root = ufFind(aniId);
            r.franchise_id = patternFid[root] ? 'fp:' + patternFid[root]
                           : (patternFid[aniId] ? 'fp:' + patternFid[aniId]
                                                : String(root));
            if (!r.anilist_format) r.anilist_format = aniIdFormat[aniId] || null;
            // A result matched only by id here never went through the enrich loop
            // above, so it would otherwise carry no date and sort wrong.
            if (!r.start_key) r.start_key = aniIdStart[aniId] || 0;
            if (!r.popularity) r.popularity = aniIdPop[aniId] || 0;
        }
    }

    // Franchise by NAME PATTERN, independent of AniList. Membership is a property of
    // the TITLE; requiring a successful AniList lookup dropped films and specials out
    // of their own franchise entirely.
    for (const r of results) {
        if (r.franchise_id) continue;
        const nm = normName(r.name);
        const en = r.title_english ? normName(r.title_english) : '';
        let best = null;
        for (const pattern of FRANCHISE_PATTERNS) {
            const pNorm = normName(pattern);
            if (nm.startsWith(pNorm) || (en && en.startsWith(pNorm))) {
                if (!best || pNorm.length > best.length) best = pNorm;
            }
        }
        if (best) r.franchise_id = 'fp:' + best;
    }

    // Last-chance franchise grouping: anything still without a franchise_id whose
    // season-stripped title matches one that HAS a franchise joins it. Two AllAnime
    // entries for one show (romaji and English) otherwise sit side by side, one
    // grouped and one orphaned.
    const baseToFid = {};
    for (const r of results) {
        if (!r.franchise_id) continue;
        const k = stripSeason(normName(r.name));
        if (k && !baseToFid[k]) baseToFid[k] = r.franchise_id;
        const ke = r.title_english ? stripSeason(normName(r.title_english)) : null;
        if (ke && !baseToFid[ke]) baseToFid[ke] = r.franchise_id;
    }
    for (const r of results) {
        if (r.franchise_id) continue;
        const k = stripSeason(normName(r.name));
        const ke = r.title_english ? stripSeason(normName(r.title_english)) : null;
        const fid = baseToFid[k] || (ke && baseToFid[ke]);
        if (fid) r.franchise_id = fid;
    }

    /* ── COVERS AND DETAILS: BY ID FIRST, BY NAME LAST. 2026-12-15 ────────────────────
     * The step that was here asked about 15 rows by name in one request, charged 15.
     * The rows have their AniList ids by now, so: what is kept for the id (the search
     * answer and its related shows were just written down, covers included); then one
     * request by id for rows that still lack something (charged 1); then by name, at
     * most eight, only for rows AniList's search did not name at all. */
    try {
        if (KEPT) {
            for (const r of results) { if (r.anilist_id) KEPT.apply(r, KEPT.byId(r.anilist_id)); }
            const lacks = (r) => !r.cover || !r.description || !Array.isArray(r.genres) || !r.genres.length;
            const ids = results.filter((r) => r.anilist_id && lacks(r) && KEPT.lacks(r.anilist_id)).map((r) => r.anilist_id);
            if (ids.length) {
                await KEPT.askIds(ids, 'spare');
                for (const r of results) { if (r.anilist_id) KEPT.apply(r, KEPT.byId(r.anilist_id)); }
            }
        }
        const needy = results.filter(r => !r.cover).map(r => r.name);
        if (needy.length > 0) {
            const anilistData = await getAniListCovers(needy, 8);
            for (const r of results) {
                if (!r.cover) {
                    const info = anilistData[r.name];
                    r.cover = info?.cover || null;
                    r.description = r.description || info?.description || null;
                }
            }
        }
    } catch { /* non-critical */ }
    /* The type once more, now that the format and AniList's own episode total are on
     * the rows: a TV show with one episode out is not a film. */
    for (const r of results) retypeRow(r);

    // When NSFW is off, filter out results with Hentai genre
    const filtered = (!allowAdult)
        ? results.filter(r => !(r.genres && r.genres.includes('Hentai')))
        : results;

    // ── CONTENT RETRIEVAL FALLBACK ───────────────────────────────────────────
    // Both upstream sources match titles only, so a query describing a show rather
    // than naming it retrieves NOTHING and there is no result set to rank. Search
    // the local corpus and resolve hits back to playable AllAnime entries.
    // Fire ONLY when the title search genuinely failed: nothing at all, or nothing
    // that matches a title well. Triggering on a small-but-good result set pads a
    // correct answer with loose content matches.
    const bestTitleKw = filtered.length
        ? Math.max(...filtered.map(r => keywordScore(query, r, normName)))
        : 0;
    if ((filtered.length === 0 || bestTitleKw < 45) && window.CONTENT_INDEX) {
        try {
            const hits = window.CONTENT_INDEX.search(query, { limit: 6, nsfw: allowAdult });
            const have = new Set(filtered.map(r => normName(r.name)));
            for (const h of hits) {
                const nm = h.entry.romaji || h.entry.english;
                if (!nm || have.has(normName(nm))) continue;
                const sub = await allAnimeSearchRaw(nm, mode, allowAdult, 'spare').catch(() => []);
                if (!sub.length) continue;
                const match = sub[0];
                if (have.has(normName(match.name))) continue;
                match.description = h.entry.desc;
                match.title_english = match.title_english || h.entry.english;
                match.genres = h.entry.genres || [];
                match.tags = h.entry.tags || [];
                match.start_key = h.entry.start || 0;
                match.popularity = h.entry.pop || 0;
                match.anilist_id = h.entry.id;
                match.anilist_format = h.entry.fmt || null;
                match.from_content_index = true;
                filtered.push(match);
                have.add(normName(match.name));
            }
        } catch { /* the title results still stand */ }
    }

    // Rank the MERGED set. Until now AllAnime's order was kept as-is and AniList-only
    // titles were appended, with no scoring anywhere.
    try { rankResults(query, filtered, normName); } catch { /* order just stays as-is */ }

    // Nothing came back from the legacy path — every source it knows may be down.
    // Fall through to the redundant chain, which carries its own transports and its
    // own failover. Ids from there are provider-tagged ("anidb:3880") and the episode
    // and stream calls below route on that tag.
    if (!filtered.length && window.SOURCES) {
        try {
            const alt = await window.SOURCES.search(query, mode);
            if (alt.length) {
                return alt.map(a => {
                    const eps = Number(a.episodes) || 0;
                    return {
                        id: a.id,
                        name: a.name,
                        episodes: eps,
                        type: showTypeOf(eps) || 'series',
                        source: a.provider || 'fallback'
                    };
                });
            }
        } catch (e) { /* chain exhausted — return empty, the UI reports it */ }
    }
    return filtered;
}

// Provider-tagged ids come from window.SOURCES and must route back to their owner.
//
// ⛔ "al:<number>" IS NOT ONE OF THEM. It is a sync identity: the AniList id of a show
// that was added on another device and has no id from any source on this one yet. This
// test used to say yes to it, so the show was handed to a source named "al", which does
// not exist, and came back with no episodes and nothing to play. It is found by TITLE
// (see byTitle below), which is the only thing the two platforms have in common.
function isPlaceholder(id) {
    return typeof id === 'string' && /^al:\d+$/.test(id);
}
function isTagged(id) {
    return typeof id === 'string' && /^[a-z]+:/.test(id) && !isPlaceholder(id);
}

// The trending list is built from AniList, which knows titles but no streaming ids.
// Those entries carry "search:<title>" and are resolved to a real provider id the
// first time they are opened. Resolved ids are memoised for the session so opening
// the same show twice does not search twice.
const resolvedIds = new Map();
async function resolveSearchId(taggedId, mode = 'sub') {
    if (!taggedId.startsWith('search:')) return taggedId;
    if (resolvedIds.has(taggedId)) return resolvedIds.get(taggedId);
    const title = taggedId.slice(7);
    let real = null;
    try {
        const hits = await window.SOURCES.search(title, mode);
        if (hits.length) {
            const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const want = norm(title);
            const exact = hits.find(h => norm(h.name) === want);
            real = (exact || hits[0]).id;
        }
    } catch { /* leave null */ }
    resolvedIds.set(taggedId, real);
    return real;
}


// Release date as one sortable integer, 0 when the date is unknown. An undated
// entry sorts to the front rather than disappearing, so ordering stays stable.
function dateKey(d, seasonYear) {
    const y = d?.year || seasonYear || 0;
    if (!y) return 0;
    return y * 10000 + (d?.month || 0) * 100 + (d?.day || 0);
}

// AniList search — fuzzy matching, romaji/English, catches misspellings
async function searchAniList(query, limit = 15) {
    try {
        const gql = `query ($search: String, $perPage: Int) {
            Page(page: 1, perPage: $perPage) {
                media(search: $search, type: ANIME, sort: [SEARCH_MATCH]) {
                    id title { english romaji } coverImage { large color }
                    description(asHtml: false) format episodes status
                    genres isAdult popularity
                    startDate { year month day } seasonYear
                    synonyms
                    tags { name rank isGeneralSpoiler }
                    relations { edges { node { id title { romaji english } format episodes coverImage { large color }
                                               startDate { year month day } seasonYear } relationType } }
                }
            }
        }`;
        const json = await anilistPost(gql, { search: query, perPage: limit }, 6000);
        const media = json?.data?.Page?.media || [];
        /* Everything this one answer says is kept: the shows it found, whole, and the
         * shows they are related to, with their covers. */
        if (KEPT) {
            for (const m of media) {
                KEPT.put(m);
                for (const e of (m.relations?.edges || [])) { if (e && e.node) KEPT.put(e.node, null, true); }
            }
        }
        return media.map(m => ({
            anilist_id: m.id,
            title_english: m.title?.english || null,
            title_romaji: m.title?.romaji || null,
            cover: m.coverImage?.large || null,
            description: m.description || null,
            format: m.format,
            episodes: m.episodes,
            status: m.status,
            genres: m.genres || [],
            isAdult: m.isAdult || false,
            popularity: m.popularity || 0,
            synonyms: m.synonyms || [],
            // Sortable release key. Franchise ordering used to run on episode count,
            // which puts a currently-airing season LAST because it has the fewest
            // episodes. Date is the only field that orders seasons correctly.
            start_key: dateKey(m.startDate, m.seasonYear),
            // Tag names above the noise floor, spoilers excluded. Content signal for
            // the semantic half of search.
            tags: (m.tags || []).filter(t => !t.isGeneralSpoiler && (t.rank ?? 0) >= 40).map(t => t.name),
            relations: (m.relations?.edges || [])
                .filter(e => ['SEQUEL', 'PREQUEL', 'SIDE_STORY', 'SPIN_OFF', 'ALTERNATIVE', 'PARENT'].includes(e.relationType))
                .map(e => ({ id: e.node.id, title_romaji: e.node.title?.romaji, title_english: e.node.title?.english, format: e.node.format, episodes: e.node.episodes, start_key: dateKey(e.node.startDate, e.node.seasonYear), relationType: e.relationType }))
        }));
    } catch { return []; }
}

// Get episode list for a show
// Arc lookup for the episode grid. anilist_id is the stable key; falling back to
// an exact episode-count match covers the case where the caller does not have it,
// and a wrong count simply yields no arcs rather than wrong ones.
function arcsFor(anilistId, epCount) {
    const T = (typeof window !== 'undefined' && window.ANIMATE_ARCS) || {};
    const byId = anilistId && T[String(anilistId)];
    if (byId && byId.episodes === epCount) return byId.arcs;
    const k = Object.keys(T).find(x => T[x].episodes === epCount && epCount > 0);
    return k ? T[k].arcs : null;
}

/* The show's episodes on whichever source lists it under this NAME. Used for a show
 * that has no id here (a sync identity), and for one AllAnime has no row for. Both of
 * the show's names are tried, because a row that has been through sync can carry the
 * name the other platform knows it by. */
async function byTitle(opts, mode) {
    const o = opts || {};
    if (!window.SOURCES) return null;
    const seen = new Set();
    for (const name of [o.title, o.alt]) {
        const n = String(name || '').trim();
        if (!n || seen.has(n.toLowerCase())) continue;
        seen.add(n.toLowerCase());
        const real = await resolveSearchId('search:' + n, mode);
        if (!real) continue;
        const eps = await window.SOURCES.episodes(real, mode).catch(() => []);
        if (eps.length) return { real, eps };
    }
    return null;
}

/**
 * @param {{title?: string, alt?: string, nsfw?: boolean}} [opts] what the show is called. Optional, and needed for
 *             any show whose id did not come from AllAnime.
 */
async function getEpisodeList(showId, mode = 'sub', anilistId = null, opts) {
    if (isPlaceholder(showId)) {
        const found = await byTitle(opts, mode);
        const nums = found ? found.eps.map(e => String(e.number)) : [];
        return { episodes: nums, arcs: arcsFor(anilistId, nums.length) };
    }
    if (isTagged(showId) && window.SOURCES) {
        const real = await resolveSearchId(showId, mode);
        if (!real) return { episodes: [], arcs: null };
        const eps = await window.SOURCES.episodes(real, mode).catch(() => []);
        const nums = eps.map(e => String(e.number));
        return { episodes: nums, arcs: arcsFor(anilistId, nums.length) };
    }
    const gql = `query ($showId: String!) { show( _id: $showId ) { _id availableEpisodesDetail } }`;
    const variables = JSON.stringify({ showId });
    const params = new URLSearchParams({ variables, query: gql });
    const apiUrl = `${ALLANIME_API}?${params.toString()}`;

    /* Counted: AllAnime takes six of these in ten seconds, and a refusal used to read as
     * "this show has no episodes". No answer still falls through to the title lookup. */
    let data = null;
    try { data = await allanimeAsk('show', apiUrl, 'user'); } catch (e) { data = null; }

    let episodes = [];
    try {
        const detail = data?.data?.show?.availableEpisodesDetail;
        if (detail && detail[mode]) {
            episodes = detail[mode].sort((a, b) => parseFloat(a) - parseFloat(b)).map(String);
        }
    } catch { /* ignore */ }
    /* AllAnime has no row for a lot of what the other lists return. The desktop falls
     * through to the next source by name; so does this. */
    if (!episodes.length) {
        const found = await byTitle(opts, mode);
        if (found) episodes = found.eps.map(e => String(e.number));
    }
    return { episodes, arcs: arcsFor(anilistId, episodes.length) };
}

// Decode provider ID (hex mapping from ani-cli)
function decodeProviderId(encoded) {
    const hexMap = {
        '01': '9', '08': '0', '05': '=', '0a': '2', '0b': '3',
        '0c': '4', '07': '?', '00': '8', '5c': 'd', '0f': '7',
        '5e': 'f', '17': '/', '54': 'l', '09': '1', '48': 'p',
        '4f': 'w', '0e': '6', '5b': 'c', '5d': 'e', '0d': '5',
        '53': 'k', '1e': '&', '5a': 'b', '59': 'a', '4a': 'r',
        '4c': 't', '4e': 'v', '57': 'o', '51': 'i',
        '50': 'h', '4b': 's', '02': ':', '16': '.', '4d': 'u',
        '55': 'm', '56': 'n', '79': 'A', '7a': 'B', '7b': 'C',
        '7c': 'D', '7d': 'E', '7e': 'F', '7f': 'G', '70': 'H',
        '71': 'I', '72': 'J', '73': 'K', '74': 'L', '75': 'M',
        '76': 'N', '77': 'O', '68': 'P', '69': 'Q', '6a': 'R',
        '6b': 'S', '6c': 'T', '6d': 'U', '6e': 'V', '6f': 'W',
        '60': 'X', '61': 'Y', '62': 'Z', '52': 'j', '5f': 'g',
        '40': 'x', '41': 'y', '42': 'z', '15': '-', '67': '_',
        '46': '~', '1b': '#', '63': '[', '65': ']', '78': '@',
        '19': '!', '1c': '$', '10': '(', '11': ')', '12': '*',
        '13': '+', '14': ',', '03': ';', '1d': '%', '49': 'q'
    };
    let result = '';
    for (let i = 0; i < encoded.length; i += 2) {
        const hex = encoded.substring(i, i + 2);
        result += hexMap[hex] || hex;
    }
    return result.replace('/clock', '/clock.json');
}

// Get streaming URL for an episode
/* One episode's stream from a source-tagged show id. */
async function streamFromSource(real, eps, episodeString, mode) {
    const pid = real.slice(0, real.indexOf(':'));
    const hit = (eps || []).find(e => String(e.number) === String(episodeString)) || null;
    if (!hit) return null;
    const s = await window.SOURCES.stream(hit.id, mode).catch(() => null);
    // SUBTITLES MUST BE CARRIED THROUGH. This used to build a fresh object with only
    // url/referer/source, which silently dropped the subtitle array the provider had
    // just resolved, so even a source that returns tracks produced a player with none,
    // indistinguishable from a source that has none.
    return s ? { url: s.url, referer: s.referer, source: s.providerName || pid,
                 provider: s.providerName || pid,
                 subtitles: s.subtitles || [], malId: s.malId || null, all_links: [] }
             : null;
}

async function streamByTitle(opts, episodeString, mode) {
    const found = await byTitle(opts, mode);
    return found ? streamFromSource(found.real, found.eps, episodeString, mode) : null;
}

/** @param {{title?: string, alt?: string, nsfw?: boolean}} [opts] see getEpisodeList. */
async function getEpisodeUrl(showId, episodeString, mode = 'sub', quality = 'best', opts) {
    if (isPlaceholder(showId)) return streamByTitle(opts, episodeString, mode);
    if (isTagged(showId) && window.SOURCES) {
        // The provider owns the episode id; SOURCES built it during getEpisodeList.
        const real = await resolveSearchId(showId, mode);
        if (!real) return null;
        const eps = await window.SOURCES.episodes(real, mode).catch(() => []);
        return streamFromSource(real, eps, episodeString, mode);
    }
    const gql = `query ($showId: String!, $translationType: VaildTranslationTypeEnumType!, $episodeString: String!) { episode( showId: $showId translationType: $translationType episodeString: $episodeString ) { episodeString sourceUrls } }`;

    const variables = JSON.stringify({ showId, translationType: mode, episodeString });
    const params = new URLSearchParams({ variables, query: gql });
    const apiUrl = `${ALLANIME_API}?${params.toString()}`;

    /* AllAnime being down is not the end: the show may still be found by name below.
     * This call used to throw straight out of the function. */
    let text = '';
    try { text = await allanimeGetText(apiUrl); } catch { text = ''; }

    const sourceUrls = [];
    const sourceRegex = /"sourceUrl":"--([^"]*)"[^}]*"sourceName":"([^"]*)"/g;
    let match;
    while ((match = sourceRegex.exec(text)) !== null) {
        sourceUrls.push({ url: match[1], name: match[2] });
    }

    // Fetch all providers in parallel
    const allLinks = [];
    const providerResults = await Promise.allSettled(
        sourceUrls.map(async (source) => {
            const decodedPath = decodeProviderId(source.url);
            const linkUrl = decodedPath.startsWith('http') ? decodedPath : `https://allanime.day${decodedPath}`;

            // Direct video URL (not a clock.json endpoint) — use as-is
            if (!linkUrl.includes('clock.json') && !linkUrl.includes('/apivtwo/')) {
                const ext = linkUrl.split('?')[0].split('.').pop().toLowerCase();
                const res = ext === 'mp4' || source.name.toLowerCase().includes('mp4') ? 'Mp4' : 'auto';
                return [{ resolution: res, url: linkUrl, provider: source.name }];
            }

            // Clock.json endpoint — fetch small JSON and extract stream links
            const linkText = await providerFetch(linkUrl);
            if (!linkText || linkText.length < 10) return [];
            const links = [];

            const linkRegex = /"link":"([^"]*)"[^}]*"resolutionStr":"([^"]*)"/g;
            let linkMatch;
            while ((linkMatch = linkRegex.exec(linkText)) !== null) {
                const link = linkMatch[1].replace(/\\u002F/g, '/').replace(/\\/g, '');
                links.push({ resolution: linkMatch[2], url: link, provider: source.name });
            }

            const hlsRegex = /"hls"[^}]*"url":"([^"]*)"[^}]*"hardsub_lang":"en-US"/g;
            while ((linkMatch = hlsRegex.exec(linkText)) !== null) {
                const link = linkMatch[1].replace(/\\u002F/g, '/').replace(/\\/g, '');
                links.push({ resolution: 'hls', url: link, provider: source.name });
            }

            // Also handle plain hls without hardsub filter
            if (links.length === 0) {
                const hlsAny = /"hls"[^}]*"url":"([^"]*)"/g;
                while ((linkMatch = hlsAny.exec(linkText)) !== null) {
                    const link = linkMatch[1].replace(/\\u002F/g, '/').replace(/\\/g, '');
                    links.push({ resolution: 'hls', url: link, provider: source.name });
                }
            }

            return links;
        })
    );

    for (const result of providerResults) {
        if (result.status === 'fulfilled') {
            allLinks.push(...result.value);
        }
    }

    /* Nothing from AllAnime for this id: the same fall-through as the episode list. */
    if (allLinks.length === 0) return streamByTitle(opts, episodeString, mode);

    // Sort: prefer HLS (adaptive bitrate) over direct MP4
    allLinks.sort((a, b) => {
        const aHls = a.url.includes('.m3u8') || a.resolution.toLowerCase() === 'hls' ? 0 : 1;
        const bHls = b.url.includes('.m3u8') || b.resolution.toLowerCase() === 'hls' ? 0 : 1;
        return aHls - bHls;
    });

    let selected;
    if (quality === 'best') {
        selected = allLinks[0];
    } else if (quality === 'worst') {
        selected = allLinks[allLinks.length - 1];
    } else {
        selected = allLinks.find(l => l.resolution.includes(quality)) || allLinks[0];
    }

    return {
        url: selected.url,
        resolution: selected.resolution,
        provider: selected.provider,
        all_links: allLinks
    };
}

// Trending, without a streaming source. AniList answered every request during the
// 2026-08-25 audit while every streaming host was walled, so it is the sturdier list.
// Titles resolve to a playable id through the normal search chain when tapped.
async function getTrendingFallback(mode = 'sub') {
    const gql = `query { Page(page:1, perPage:25) { media(sort:TRENDING_DESC, type:ANIME, isAdult:false) {
        id title{romaji english} episodes format coverImage{large} description(asHtml:false) } } }`;
    let j = null;
    try { j = await anilistPost(gql, undefined, 10000); } catch (e) { return []; }
    const media = j?.data?.Page?.media || [];
    return media.map(m => {
        const eps = Number(m.episodes) || 0;
        const name = m.title?.romaji || m.title?.english;
        if (!name) return null;
        return {
            id: 'search:' + name,
            name,
            title_english: m.title?.english || null,
            episodes: eps,
            type: showTypeOf(eps, m.format) || 'series',
            cover: m.coverImage?.large || null,
            description: (m.description || '').replace(/<[^>]+>/g, ''),
            source: 'anilist'
        };
    }).filter(Boolean);
}

// Daily popular/trending anime
async function getDailyPopular(mode = 'sub') {
    const gql = `query($type: VaildPopularTypeEnumType!, $size: Int!, $dateRange: Int, $page: Int) { queryPopular(type: $type, size: $size, dateRange: $dateRange, page: $page) { recommendations { anyCard { _id name availableEpisodes __typename } } } }`;
    const variables = JSON.stringify({ type: 'anime', size: 25, dateRange: 1, page: 1 });
    const params = new URLSearchParams({ variables, query: gql });
    const apiUrl = `${ALLANIME_API}?${params.toString()}`;

    const data = await allanimeGetSafe(apiUrl);

    const results = [];
    const recs = data?.data?.queryPopular?.recommendations || [];
    for (const rec of recs) {
        const show = rec.anyCard;
        if (!show) continue;
        const epCount = show.availableEpisodes?.[mode] || 0;
        if (epCount > 0) {
            const type = showTypeOf(epCount) || 'short';
            results.push({ id: show._id, name: show.name, episodes: epCount, type });
        }
    }

    // AllAnime is the only source that answers queryPopular, and when it is walled this
    // list comes back empty. Fall back to AniList's own trending query, which needs no
    // streaming source to build the list — the ids are resolved by search on click.
    if (!results.length) {
        try {
            const trending = await getTrendingFallback(mode);
            if (trending.length) results.push(...trending);
        } catch { /* leave empty; the UI reports it */ }
    }

    /* Covers and details. ⚠ ONE QUESTION FIRST: AniList's own trending list, fifty shows
     * with everything about them, charged 1. What is popular on AllAnime today is mostly
     * what is trending there, so most of this list is answered by it. It used to ask
     * about the first fifteen rows by name (eight of them a call now, each charged as a
     * request) and the last ten rows were never asked about at all. Names the trending
     * list does not hold are asked for, eight at most; the page asks for the rest later
     * (the cover fill in ani-mate-ui.js). */
    try {
        try { await primeTrending(); } catch (e) { /* the names below still get asked */ }
        const anilistData = await getAniListCovers(results.map(r => r.name), 8);
        for (const r of results) applyInfo(r, anilistData[r.name]);
    } catch { /* non-critical */ }

    return results;
}

/** AniList's trending list, kept: fifty shows for one question. Asked at most once in
 *  half an hour, and only while there is room to spare. */
let trendingPrimedAt = 0;
async function primeTrending() {
    if (!KEPT || !window.AniMateKept || Date.now() - trendingPrimedAt < 30 * 60 * 1000) return;
    const json = await anilistPost('query { Page(page: 1, perPage: 50) { media(type: ANIME, sort: [TRENDING_DESC]) { '
        + window.AniMateKept.FIELDS + ' } } }', {}, 8000, 'spare');
    if (!json || !json.data) return;                    // not asked, or no answer: ask again next time
    trendingPrimedAt = Date.now();
    for (const m of ((json.data.Page && json.data.Page.media) || [])) KEPT.put(m);
}

/** Put what AniList said about a name onto a row, where the row has nothing, and give
 *  the row its type again. One place for it: the daily list and the page's cover fill. */
function applyInfo(r, info) {
    if (!r || !info || !info.answered) return r;
    if (!r.cover) r.cover = info.cover || null;
    if (!r.cover_color) r.cover_color = info.cover_color || null;
    if (!r.description) r.description = info.description || null;
    if (!r.title_english) r.title_english = info.title_english || null;
    if ((!Array.isArray(r.genres) || !r.genres.length) && Array.isArray(info.genres) && info.genres.length) {
        r.genres = info.genres.filter((g) => info.adult || g !== 'Hentai');
    }
    if (!r.anilist_id && info.anilist_id) r.anilist_id = info.anilist_id;
    if (!r.anilist_format && info.format) r.anilist_format = info.format;
    if (!r.anilist_episodes && info.episodes) r.anilist_episodes = info.episodes;
    if (!r.start_key && info.start_key) r.start_key = info.start_key;
    if (!r.popularity && info.popularity) r.popularity = info.popularity;
    return retypeRow(r);
}

// AniList airing schedule
/* ── THE LAST GOOD COPY OF A DAY, KEPT. 2026-12-15 ─────────────────────────────────────
 * RELEASES is the one screen only AniList can fill. When AniList refused, the tab said
 * "Error: rate limited, 42s to go" over no rows. A day's schedule barely changes within
 * a day, so every complete answer is kept (the newest seven days, in localStorage) and a
 * day AniList will not answer for right now is answered from its kept copy: the same
 * array, with .stale, .asOf (when it was read) and .retryIn (seconds) set on it.
 * With no kept copy the error says how long AniList wants to be left alone (.retryIn). */
const AIRING_KEY = 'animate_airing_v1';
const AIRING_KEEP = 7;
let airingKeptLoaded = false;
function airingKeptLoad() {
    if (airingKeptLoaded) return;
    airingKeptLoaded = true;
    try {
        const j = JSON.parse(localStorage.getItem(AIRING_KEY) || 'null') || {};
        for (const [k, v] of Object.entries(j.days || {})) {
            if (v && Array.isArray(v.data) && !airingCache[k]) airingCache[k] = { data: v.data, at: Number(v.at) || 0 };
        }
    } catch (e) { /* nothing kept yet */ }
}
function airingKeptSave() {
    try {
        const keys = Object.keys(airingCache).sort((a, b) => airingCache[b].at - airingCache[a].at);
        for (const k of keys.slice(AIRING_KEEP)) delete airingCache[k];
        const days = {};
        for (const k of keys.slice(0, AIRING_KEEP)) days[k] = airingCache[k];
        localStorage.setItem(AIRING_KEY, JSON.stringify({ v: 1, days }));
    } catch (e) { /* no room: the copy in memory still serves this visit */ }
}

async function getAiringSchedule(dateStr) {
    const now = new Date();
    // Parse date as local midnight (dateStr should be YYYY-MM-DD in local time)
    let target;
    if (dateStr) {
        const [y, m, d] = dateStr.split('-').map(Number);
        target = new Date(y, m - 1, d); // local midnight
    } else {
        target = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    }
    const cacheKey = dateStr || target.toISOString().slice(0, 10);

    airingKeptLoad();
    const kept = airingCache[cacheKey] || null;
    if (kept && (Date.now() - kept.at) < AIRING_CACHE_TTL) {
        return kept.data;
    }
    const staleCopy = () => {
        const rows = kept.data.slice();
        rows.stale = true;
        rows.asOf = kept.at;
        rows.retryIn = Math.min(120, Math.max(5, Math.ceil((AL_BUDGET ? AL_BUDGET.wait('anilist') : 30000) / 1000)));
        return rows;
    };

    const dayStart = Math.floor(target.getTime() / 1000);
    const dayEnd = dayStart + 86400;
    const allSchedules = [];
    let page = 1;
    let hasNext = true;

    const gql = `query ($page: Int, $gt: Int, $lt: Int) {
        Page(page: $page, perPage: 50) {
            pageInfo { hasNextPage }
            airingSchedules(airingAt_greater: $gt, airingAt_lesser: $lt, sort: [TIME]) {
                episode airingAt media {
                    id title { romaji english } coverImage { large color } format episodes status genres popularity
                    startDate { year month day } seasonYear isAdult
                }
            }
        }
    }`;

    /* A page that was refused is not "no more pages". A day cut short that way used to
     * be remembered for five minutes as the whole day. */
    let complete = true;
    while (hasNext && page <= 10) {
        let json = null;
        try {
            json = await anilistPost(gql, { page, gt: dayStart, lt: dayEnd }, 8000);
            /* An error body with no data block is not an empty day either. */
            if (!json || !json.data) throw new Error('AniList answered without data');
        } catch (e) {
            if (!allSchedules.length) {
                /* Nothing at all: the kept copy of the day, or an error that says when
                 * to ask again. */
                if (kept) return staleCopy();
                const wait = e && e.name === 'Refused' ? Math.ceil(e.waitMs / 1000) : 0;
                const err = new Error(wait ? 'AniList is taking no more questions for ' + wait + ' seconds'
                                           : 'The airing schedule could not be reached');
                err.retryIn = Math.min(120, Math.max(5, wait || 15));
                err.refused = !!wait;
                throw err;
            }
            complete = false;
            break;
        }
        const pg = json?.data?.Page;
        if (pg?.airingSchedules) allSchedules.push(...pg.airingSchedules);
        hasNext = pg?.pageInfo?.hasNextPage || false;
        page++;
    }

    const typeOf = (window.AniMateFranchise && window.AniMateFranchise.showType) || (() => '');
    const results = allSchedules.map(s => {
        /* A schedule row names the show well enough to keep: titles, cover, format,
         * genres. Only its description is missing. */
        if (KEPT && s.media) KEPT.put(s.media, null, true);
        return {
            anilist_id: s.media?.id,
            title: s.media?.title?.english || s.media?.title?.romaji || 'Unknown',
            title_romaji: s.media?.title?.romaji,
            episode: s.episode,
            airingAt: s.airingAt,
            cover: s.media?.coverImage?.large,
            cover_color: s.media?.coverImage?.color || null,
            genres: (s.media?.genres || []).filter((g) => s.media?.isAdult || g !== 'Hentai'),
            popularity: s.media?.popularity || 0,
            anilist_format: s.media?.format || null,
            format: s.media?.format,
            type: typeOf(s.media?.episodes, s.media?.format),
            totalEpisodes: s.media?.episodes
        };
    });

    if (complete) {
        airingCache[cacheKey] = { data: results, at: Date.now() };
        airingKeptSave();
        return results;
    }
    /* Some pages and then a refusal: a longer kept copy of the day beats a short new one. */
    if (kept && kept.data.length > results.length) return staleCopy();
    results.stale = true;
    results.asOf = Date.now();
    results.retryIn = 30;
    return results;
}

// AniList cover image + description lookup, BY NAME
/* ⛔ THIS ASKED 25 TITLES IN ONE REQUEST, "COUNTED AS ONE" ON 2026-11-12. That request is
 * charged 25 of the 30 a minute now (measured 2026-12-15). It answers from what is kept
 * and asks AniList only about names it was never asked about, at most `maxLookups` of
 * them a call, in batches no larger than the room left (askNames in ani-mate-kept.js).
 * A title that was not asked comes back with `answered` unset; ask again later. */
async function getAniListCovers(titles, maxLookups = 8) {
    if (KEPT) return KEPT.askNames(titles, maxLookups);
    /* The shared store did not load (a build without ani-mate-kept.js). Nothing is asked:
     * the rows draw without art, which is better than spending the minute on them. */
    return (titles || []).reduce((acc, t) => { acc[t] = { cover: null, cover_color: null }; return acc; }, {});
}

// Anime info lookup (AniList primary, Jikan/MAL fallback)
async function getAnimeInfo(title) {
    title = String(title || '').trim();
    if (!title) return { description: null, cover: null, banner: null, genres: [], score: null, source: null, at: Date.now() };
    const titleMapKey = Object.keys(TITLE_MAP).find(k => k.toLowerCase() === title.toLowerCase());
    const searchTitle = (titleMapKey && TITLE_MAP[titleMapKey]) || title;
    if (infoCache[title] && (Date.now() - infoCache[title].at) < INFO_CACHE_TTL) {
        return infoCache[title];
    }

    // Try AniList first (fetch 3 results, prefer non-adult match)
    try {
        const gql = `query ($search: String) { Page(perPage: 3) { media(search: $search, type: ANIME) { description(asHtml: false) coverImage { large } bannerImage genres averageScore isAdult title { romaji english } } } }`;
        const json = await anilistPost(gql, { search: searchTitle }, 5000);
        const mediaList = json?.data?.Page?.media || [];
        const infoNorm = (s) => (s || '').toLowerCase()
        // Fold unicode punctuation to ASCII FIRST. AniList writes "Journey’s End" with
        // U+2019 and AllAnime writes "Journey's End" with an ASCII quote; stripping only
        // the ASCII one left the two titles unequal, so the same show came back twice,
        // one copy grouped into its franchise and one orphaned next to it.
        .replace(/[\u2018\u2019\u201B\u02BC\u2032]/g, "'")
        .replace(/[\u201C\u201D\u2033]/g, '"')
        .replace(/[:\-\u2010\u2011\u2012\u2013\u2014\u2015.,'"!?()\uFF08\uFF09\u300C\u300D\u300E\u300F\/\\~\uFF5E\u30FB]/g, ' ')
        .replace(/\s+/g, ' ').trim();
        const searchNorm = infoNorm(searchTitle);
        const media = mediaList.find(m => !m.isAdult && (infoNorm(m.title?.romaji) === searchNorm || infoNorm(m.title?.english) === searchNorm))
            || mediaList.find(m => !m.isAdult)
            || mediaList[0];
        if (media?.description) {
            const result = { description: media.description, cover: media.coverImage?.large || null, banner: media.bannerImage || null, genres: (media.genres || []).filter(g => media.isAdult || g !== 'Hentai'), score: media.averageScore, source: 'anilist', at: Date.now() };
            infoCache[title] = result;
            return result;
        }
    } catch { /* fall through to Jikan */ }

    // Jikan/MAL fallback
    try {
        const resp = await fetch(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(searchTitle)}&limit=1`, {
            signal: AbortSignal.timeout(5000)
        });
        const json = await resp.json();
        const anime = json?.data?.[0];
        if (anime) {
            const result = { description: anime.synopsis || null, cover: anime.images?.jpg?.large_image_url || null, banner: null, genres: (anime.genres || []).map(g => g.name), score: anime.score ? anime.score * 10 : null, source: 'mal', at: Date.now() };
            infoCache[title] = result;
            return result;
        }
    } catch { /* no fallback */ }

    const empty = { description: null, cover: null, banner: null, genres: [], score: null, source: null, at: Date.now() };
    infoCache[title] = empty;
    return empty;
}

// Export all API functions
window.API = {
    decodeProviderId,
    searchAnime,
    searchAniList,
    getEpisodeList,
    getEpisodeUrl,
    getDailyPopular,
    getAiringSchedule,
    getAniListCovers,
    keptFor,
    retypeRow,
    applyInfo,
    weekAirings,
    getAnimeInfo,
    anilistPost,
    arcsFor,
    isPlaceholder,
    TITLE_MAP
};
