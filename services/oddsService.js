// services/oddsService.js — prices slip legs against the live odds tables.
//
// Player props: <Sport>PlayerPropOdds BASE tables (not the _ev views — a view drops lines below
// −15% EV and a leg can be one of those). Game lines: <Sport>GameOdds. One filtered read per
// sport per Build (props by the players' last names, lines by the games' home teams), limited to
// the books the user ticked, explicit column lists, 3-minute cache like the slip builder.
//
// Prop rows:  "<P> Name" · "<P> Matchup" · "<P> Team" · "<P> Prop Type" · "<P> Over/Under" ·
//             "<P> Prop Line" · "<P> Book" · "<P> Prop Odds" · "EV %" · Link · "Game Time"
//             (<P> = Player, or Batter for MLB), one row per book × line, alternate lines included.
// Line rows:  "Game Matchup" ("Away Full @ Home Full") · "Game Prop Type" (Moneyline/Spread/Total) ·
//             "Game Label" (team full name, or Over/Under) · "Game Line" · "Game Book" · "Game Odds" ·
//             "EV %" · Link · "Game Time"
//
// Prop leg -> row:  ≥ N -> Over N − 0.5 · < N -> Under N − 0.5 · Yes/No props -> Yes/No
//   Starts / Off Bench scope priced on the prop alone (noted) · Does Not Play unpriced (partial)
//   "None" prop = a condition, nothing to bet · missing line -> nearest posted half-point lines
//
// The multiplied price is NOT a book's parlay/SGP price: books reprice same-game legs for
// correlation, and the feed returns single-market prices only. The renderer labels every
// multiplied price that way.

import { CONFIG } from '../config.js';

export const PROP_SOURCES = {
    nba:   { table: 'BasketPlayerPropOdds',   prefix: 'Player' },
    wnba:  { table: 'WBasketPlayerPropOdds',  prefix: 'Player' },
    nhl:   { table: 'HockeyPlayerPropOdds',   prefix: 'Player' },
    mlb:   { table: 'BaseballBatterPropOdds', prefix: 'Batter' },
    nfl:   { table: 'FootballPlayerPropOdds', prefix: 'Player' },
    ncaaf: { table: 'CFBallPlayerPropOdds',   prefix: 'Player' },
    // price-only sports (2026-12-15): these pivots write no "Player Team" column
    ncaam:  { table: 'CBBallPlayerPropOdds',  prefix: 'Player', noTeam: true },
    soccer: { table: 'SoccerPlayerPropOdds',  prefix: 'Player', noTeam: true },
};
export const GAME_SOURCES = {
    nba: 'BasketGameOdds', wnba: 'WBasketGameOdds', nhl: 'HockeyGameOdds',
    mlb: 'BaseballGameOdds', nfl: 'FootballGameOdds', ncaaf: 'CFBallGameOdds',
    ncaam: 'CBBallGameOdds', ncaaw: 'CBBallWGameOdds', soccer: 'SoccerGameOdds',
};

// Same books + order + no-link rule as the slip builder.
export const BOOK_ORDER = ['DraftKings', 'FanDuel', 'BetMGM', 'BetRivers', 'Caesars', 'Fliff', 'Pinnacle', 'Fanatics'];
export const NO_LINK_BOOKS = ['Fanatics'];

const CACHE_TTL = 3 * 60 * 1000;
const cache = new Map();   // url -> { t, promise }

// ---------------------------------------------------------------------------
// Odds math
// ---------------------------------------------------------------------------
export function americanToDecimal(a) {
    const n = typeof a === 'number' ? a : parseFloat(String(a || '').replace('+', ''));
    if (!isFinite(n) || n === 0) return null;
    return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
}
export function decimalToAmerican(d) {
    if (!isFinite(d) || d <= 1) return null;
    return d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1));
}
export function fmtAmerican(a) {
    if (a == null || !isFinite(a)) return '—';
    return a > 0 ? `+${a}` : `${a}`;
}
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace('%', '').replace('+', '')); return isFinite(n) ? n : null; };
const sameNum = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-6;
function bookRank(b) { const i = BOOK_ORDER.indexOf(b); return i < 0 ? 99 : i; }

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);
export function stripTag(name) { return String(name || '').replace(/\s*\([^)]*\)\s*$/, '').trim(); }
function nameTokens(name) {
    return stripTag(name).normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[.'’`-]/g, '').replace(/[^a-z0-9 ]+/g, ' ')
        .split(/\s+/).filter(t => t && !SUFFIXES.has(t));
}
export function normName(name) { return nameTokens(name).join(' '); }
function lastNamePattern(name) {
    const parts = stripTag(name).split(/\s+/).filter(Boolean);
    let last = parts[parts.length - 1] || '';
    while (parts.length > 1 && SUFFIXES.has(last.toLowerCase().replace(/\./g, ''))) { parts.pop(); last = parts[parts.length - 1]; }
    const pat = last.replace(/[^A-Za-z]/g, '_');
    return pat.replace(/_/g, '').length >= 2 ? pat : null;
}
function teamPattern(name) {
    const p = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '_').trim();
    return p.length >= 3 ? p : null;
}
function rowsForPlayer(rows, nameCol, playerName) {
    const target = normName(playerName);
    const exact = rows.filter(r => normName(r[nameCol]) === target);
    if (exact.length) return exact;
    const tt = nameTokens(playerName);
    if (tt.length < 2) return [];
    const key = tt[0][0] + ' ' + tt[tt.length - 1];
    const loose = rows.filter(r => { const t = nameTokens(r[nameCol]); return t.length >= 2 && (t[0][0] + ' ' + t[t.length - 1]) === key; });
    return new Set(loose.map(r => normName(r[nameCol]))).size === 1 ? loose : [];
}

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------
function q(col) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(col) ? col : `"${col}"`; }
function propCols(prefix, noTeam) {
    const c = {
        name: `${prefix} Name`, matchup: `${prefix} Matchup`, team: `${prefix} Team`,
        prop: `${prefix} Prop Type`, side: `${prefix} Over/Under`, line: `${prefix} Prop Line`,
        book: `${prefix} Book`, odds: `${prefix} Prop Odds`, ev: 'EV %', link: 'Link', gameTime: 'Game Time',
    };
    if (noTeam) delete c.team;   // a column the table lacks would fail the whole select
    return c;
}
const LINE_COLS = {
    matchup: 'Game Matchup', prop: 'Game Prop Type', side: 'Game Label', line: 'Game Line',
    book: 'Game Book', odds: 'Game Odds', ev: 'EV %', link: 'Link', gameTime: 'Game Time',
};

function cachedGet(url) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.t < CACHE_TTL) return hit.promise;
    const promise = fetch(url, { headers: { ...CONFIG.API_HEADERS, Accept: 'application/json' } }).then(async r => {
        if (!r.ok) throw new Error(`odds ${r.status}`);
        return r.json();
    });
    cache.set(url, { t: Date.now(), promise });
    promise.catch(() => cache.delete(url));
    return promise;
}
function buildUrl(table, C, orParts, books) {
    const select = Object.values(C).map(c => encodeURIComponent(q(c))).join(',');
    let url = `${CONFIG.SUPABASE_URL}/rest/v1/${table}?select=${select}&or=${encodeURIComponent(`(${orParts.join(',')})`)}`;
    if (books && books.length && books.length < BOOK_ORDER.length) {
        url += `&${encodeURIComponent(q(C.book))}=in.${encodeURIComponent(`(${books.map(b => `"${b}"`).join(',')})`)}`;
    }
    return url + '&limit=10000';
}

/** Prop rows for these players at these books (one request). */
export async function fetchPropOdds(sport, playerNames, books) {
    const src = PROP_SOURCES[sport]; if (!src) return [];
    const C = propCols(src.prefix, src.noTeam);
    const pats = [...new Set(playerNames.map(lastNamePattern).filter(Boolean))].sort();
    if (!pats.length) return [];
    return cachedGet(buildUrl(src.table, C, pats.map(p => `${q(C.name)}.ilike."*${p}*"`), books));
}

/** Game-line rows for these games (by home-team name) at these books (one request). */
export async function fetchGameOdds(sport, homeNames, books) {
    const table = GAME_SOURCES[sport]; if (!table) return [];
    const pats = [...new Set(homeNames.map(teamPattern).filter(Boolean))].sort();
    if (!pats.length) return [];
    return cachedGet(buildUrl(table, LINE_COLS, pats.map(p => `${q(LINE_COLS.matchup)}.ilike."*${p}*"`), books));
}

// ---------------------------------------------------------------------------
// Game-time helpers ("7:30 PM ET 12/10/2026")
// ---------------------------------------------------------------------------
export function stampMs(stamp) {
    const m = String(stamp || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)\s*E[DS]?T\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    if (!m) return null;
    let h = parseInt(m[1], 10) % 12; if (m[3].toUpperCase() === 'PM') h += 12;
    const y = +m[6], mo = +m[4] - 1, d = +m[5];
    const mar = new Date(Date.UTC(y, 2, 1)), nov = new Date(Date.UTC(y, 10, 1));
    const dstStart = 1 + ((7 - mar.getUTCDay()) % 7) + 7, dstEnd = 1 + ((7 - nov.getUTCDay()) % 7);
    const off = ((mo > 2) || (mo === 2 && d >= dstStart)) && ((mo < 10) || (mo === 10 && d < dstEnd)) ? 4 : 5;
    return Date.UTC(y, mo, d, h + off, +m[2]);
}

// Rows of one game: matchup must name both teams when it can (full names or codes).
function rowsForGame(rows, matchupCol, game) {
    const names = [game.away, game.home].map(t => [t.name, t.code].filter(Boolean).map(x => String(x).toLowerCase()));
    const m = r => String(r[matchupCol] || '').toLowerCase();
    const both = rows.filter(r => names.every(alts => alts.some(a => a.length >= 2 && m(r).includes(a))));
    if (both.length) return narrowTime(both, game);
    const home = rows.filter(r => names[1].some(a => a.length >= 3 && m(r).includes(a)));
    return narrowTime(home, game);
}
function narrowTime(rows, game) {
    if (!rows.length) return rows;
    if (game.startMs) {
        const near = rows.filter(r => { const t = stampMs(r['Game Time']); return t == null || Math.abs(t - game.startMs) < 6 * 3600 * 1000; });
        if (near.length) return near;
    }
    const now = Date.now();
    const times = [...new Set(rows.map(r => stampMs(r['Game Time'])).filter(t => t != null && t > now))].sort((a, b) => a - b);
    return times.length > 1 ? rows.filter(r => { const t = stampMs(r['Game Time']); return t == null || t === times[0]; }) : rows;
}

// ---------------------------------------------------------------------------
// Leg targets
// ---------------------------------------------------------------------------
/** What a prop leg asks the book for. */
export function propTarget(leg, isBinary) {
    if (leg.scope === 'dnp' || leg.propId === 'does_not_play' || leg.propId === 'dnp') return { kind: 'dnp', note: 'Does Not Play has no market' };
    if (leg.propId === 'none' || !leg.propDef) return { kind: 'condition', note: 'Condition only, not a bet' };
    const oddsProp = leg.propDef.oddsProp;
    if (!oddsProp) return { kind: 'nomarket', note: 'No market for this prop' };
    const scopeNote = leg.scope === 'starts' ? 'Priced on the prop alone; "Starts" has no market'
                    : leg.scope === 'off_bench' ? 'Priced on the prop alone; "Off Bench" has no market' : '';
    if (isBinary) return { kind: 'priced', oddsProp, side: leg.direction === 'no' ? 'No' : 'Yes', line: null, note: scopeNote };
    const n = Number(leg.value);
    if (!isFinite(n)) return { kind: 'nomarket', note: 'No value' };
    if (leg.direction === 'gte' && n <= 0) return { kind: 'condition', note: '≥ 0 always hits; nothing to bet' };
    if (leg.direction === 'lt' && n <= 0) return { kind: 'nomarket', note: 'Can never hit' };
    return { kind: 'priced', oddsProp, side: leg.direction === 'lt' ? 'Under' : 'Over', line: n - 0.5, note: scopeNote };
}
export function targetLabel(t) { return t.line == null ? t.side : `${t.side} ${t.line}`; }
export function lineLabel(leg) {
    const l = num(leg.line);
    if (leg.market === 'Moneyline') return `${leg.side} ML`;
    if (leg.market === 'Spread') return `${leg.side} ${l != null && l > 0 ? '+' : ''}${l != null ? l : leg.line}`;
    return `${leg.side} ${leg.line}`;
}

function collectBooks(rows, C) {
    const books = {};
    let gameMs = null, matchup = '';
    rows.forEach(r => {
        const book = String(r[C.book] || '').trim();
        const odds = num(r[C.odds]);
        if (!book || odds == null) return;
        const cur = books[book];
        if (!cur || odds > cur.odds) {
            let link = String(r[C.link] || '').trim();
            if (!/^https?:\/\//i.test(link) || NO_LINK_BOOKS.includes(book)) link = '';
            books[book] = { odds, ev: num(r[C.ev]), link };
        }
        const t = stampMs(r[C.gameTime]); if (t != null && (gameMs == null || t < gameMs)) gameMs = t;
        if (!matchup && r[C.matchup]) matchup = String(r[C.matchup]);
    });
    return { books, gameMs, matchup };
}
function finish(p) {
    const entries = Object.entries(p.books);
    if (!entries.length) { p.status = 'nomarket'; p.note = p.note || 'No odds posted at the selected books'; return p; }
    entries.sort((a, b) => b[1].odds - a[1].odds || bookRank(a[0]) - bookRank(b[0]));
    p.best = { book: entries[0][0], odds: entries[0][1].odds, ev: entries[0][1].ev };
    const evs = entries.map(e => e[1].ev).filter(v => v != null);
    p.bestEv = evs.length ? Math.max(...evs) : null;
    p.status = 'priced';
    return p;
}

/** Price one prop leg from its sport's prop rows. */
export function pricePropLeg(sport, leg, rows, game, isBinary) {
    const C = propCols(PROP_SOURCES[sport].prefix, PROP_SOURCES[sport].noTeam);
    const target = propTarget(leg, isBinary);
    const p = { target, status: target.kind, note: target.note, books: {}, best: null, nearest: [], gameMs: null, matchup: '' };
    if (target.kind !== 'priced') return p;
    let pr = rowsForPlayer(rows, C.name, leg.player?.cleanName || leg.player?.displayName || '');
    if (pr.length) { const g = rowsForGame(pr, C.matchup, game); pr = g.length ? g : narrowTime(pr, game); }
    const propRows = pr.filter(r => String(r[C.prop] || '').trim() === target.oddsProp);
    if (!propRows.length) { p.status = 'nomarket'; p.note = pr.length ? 'No market for this prop' : 'No odds posted for this player'; return p; }
    const sideRows = propRows.filter(r => String(r[C.side] || '').trim() === target.side);
    const hits = sideRows.filter(r => target.line == null || sameNum(num(r[C.line]), target.line));
    if (!hits.length) {
        p.status = 'noline';
        if (target.line != null) {
            const lines = [...new Set(sideRows.map(r => num(r[C.line])).filter(l => l != null && Math.abs(l % 1) === 0.5))];
            lines.sort((a, b) => Math.abs(a - target.line) - Math.abs(b - target.line) || a - b);
            p.nearest = lines.slice(0, 2).sort((a, b) => a - b).map(l => ({ line: l, value: l + 0.5, label: `${target.side} ${l}` }));
        }
        p.note = p.nearest.length ? 'Line not posted' : 'Side not posted';
        return p;
    }
    Object.assign(p, collectBooks(hits, C));
    return finish(p);
}

/** Price one game-line leg from its sport's game-odds rows. */
export function priceLineLeg(leg, rows, game) {
    const p = { target: null, status: 'priced', note: '', books: {}, best: null, nearest: [], gameMs: null, matchup: '' };
    const gr = rowsForGame(rows, LINE_COLS.matchup, game);
    const hits = gr.filter(r => String(r[LINE_COLS.prop] || '').trim() === leg.market
        && String(r[LINE_COLS.side] || '').trim() === leg.side
        && (leg.market === 'Moneyline' || sameNum(num(r[LINE_COLS.line]), num(leg.line))));
    if (!hits.length) { p.status = 'nomarket'; p.note = gr.length ? 'Line no longer posted at the selected books' : 'No odds posted for this game'; return p; }
    Object.assign(p, collectBooks(hits, LINE_COLS));
    return finish(p);
}

/**
 * Every posted game line for one game, for the leg picker: one option per market × side × line,
 * with the best price, its book and the best EV % among the books.
 */
export function gameLineOptions(rows, game) {
    const gr = rowsForGame(rows, LINE_COLS.matchup, game);
    const map = new Map();
    gr.forEach(r => {
        const market = String(r[LINE_COLS.prop] || '').trim();
        const side = String(r[LINE_COLS.side] || '').trim();
        const line = market === 'Moneyline' ? '' : String(r[LINE_COLS.line] == null ? '' : r[LINE_COLS.line]).trim();
        const odds = num(r[LINE_COLS.odds]);
        if (!market || !side || odds == null) return;
        const key = `${market}|${side}|${num(line)}`;
        const o = map.get(key) || { market, side, line, bestOdds: null, bestBook: '', ev: null, books: 0 };
        o.books++;
        if (o.bestOdds == null || odds > o.bestOdds) { o.bestOdds = odds; o.bestBook = String(r[LINE_COLS.book] || ''); }
        const ev = num(r[LINE_COLS.ev]); if (ev != null && (o.ev == null || ev > o.ev)) o.ev = ev;
        map.set(key, o);
    });
    const order = { Moneyline: 0, Spread: 1, Total: 2 };
    return [...map.values()].sort((a, b) => (order[a.market] ?? 9) - (order[b.market] ?? 9)
        || a.side.localeCompare(b.side) || (num(a.line) ?? 0) - (num(b.line) ?? 0));
}

/**
 * Per-book multiplied prices over a set of pricings (one SGP, or the whole slip).
 * Only books covering every priced leg are ranked; the best one is bestBook.
 */
export function summarizePricings(pricings) {
    const priced = pricings.filter(p => p.status === 'priced');
    const betLegs = pricings.filter(p => p.status !== 'condition');
    const allBooks = new Set(); priced.forEach(p => Object.keys(p.books).forEach(b => allBooks.add(b)));
    const books = [...allBooks].map(book => {
        let dec = 1, covered = 0, link = '';
        priced.forEach(p => { const o = p.books[book]; if (o) { covered++; dec *= americanToDecimal(o.odds); if (!link && o.link) link = o.link; } });
        return { book, covered, total: priced.length, full: covered === priced.length, price: covered ? decimalToAmerican(dec) : null, dec, link };
    }).sort((a, b) => (b.full - a.full) || (b.full ? b.dec - a.dec : b.covered - a.covered) || bookRank(a.book) - bookRank(b.book));
    const bestBook = books.find(b => b.full) || null;
    const mixed = priced.length ? decimalToAmerican(priced.reduce((d, p) => d * americanToDecimal(p.best.odds), 1)) : null;
    return { books, bestBook, mixed, pricedCount: priced.length, legCount: betLegs.length };
}
