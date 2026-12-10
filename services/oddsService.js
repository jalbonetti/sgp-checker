// services/oddsService.js — prices checker legs against the live player-prop odds tables.
//
// One small filtered read per team group: the <Sport>PlayerPropOdds BASE table (not the _ev
// view — the view drops lines below −15% EV and a leg can be one of those), filtered server-side
// by the selected players' last names, explicit column list, 3-minute cache like the slip builder.
//
// Pivot rows are one per book × player × prop × side × line, alternate lines included:
//   "<P> Name" · "<P> Matchup" · "<P> Team" · "<P> Prop Type" · "<P> Over/Under" · "<P> Prop Line" ·
//   "<P> Book" · "<P> Prop Odds" · Link · "Game Time"         (<P> = Player, or Batter for MLB)
//
// Leg -> row rules (see the plan doc):
//   ≥ N  -> Over  N − 0.5        < N -> Under N − 0.5        Yes/No props -> Yes/No (line 0.5)
//   Starts / Off Bench scope    -> priced on the prop line alone, with a note
//   Does Not Play               -> unpriced; the parlay is marked partial
//   None prop                   -> a condition only (nothing to bet)
//   no market for the prop      -> "no market"
//   line not posted             -> nearest posted half-point lines offered as a one-click swap
//
// The multiplied price is NOT a book's SGP price: books reprice same-game parlays for correlation,
// and the odds feed returns single-market prices only. Every price this module returns is labelled
// as "legs multiplied" by the renderer.

import { CONFIG } from '../config.js';

export const ODDS_SOURCES = {
    nba:   { table: 'BasketPlayerPropOdds',   prefix: 'Player' },
    wnba:  { table: 'WBasketPlayerPropOdds',  prefix: 'Player' },
    nhl:   { table: 'HockeyPlayerPropOdds',   prefix: 'Player' },
    mlb:   { table: 'BaseballBatterPropOdds', prefix: 'Batter' },
    nfl:   { table: 'FootballPlayerPropOdds', prefix: 'Player' },
    ncaaf: { table: 'CFBallPlayerPropOdds',   prefix: 'Player' },
};

// Same book order + no-link rule as the slip builder.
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

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

/** Strip a trailing "(TAG)" the rosters / pivots append for injuries. */
export function stripTag(name) { return String(name || '').replace(/\s*\([^)]*\)\s*$/, '').trim(); }

/** Lowercase, accent-free, punctuation-free, suffix-free token list. */
function nameTokens(name) {
    return stripTag(name).normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[.'’`-]/g, '').replace(/[^a-z0-9 ]+/g, ' ')
        .split(/\s+/).filter(t => t && !SUFFIXES.has(t));
}
export function normName(name) { return nameTokens(name).join(' '); }

/** ilike pattern on the last name: any non-ASCII-letter char becomes "_" so "Dončić" also hits "Doncic". */
function lastNamePattern(name) {
    const parts = stripTag(name).split(/\s+/).filter(Boolean);
    let last = parts[parts.length - 1] || '';
    while (parts.length > 1 && SUFFIXES.has(last.toLowerCase().replace(/\./g, ''))) { parts.pop(); last = parts[parts.length - 1]; }
    const pat = last.replace(/[^A-Za-z]/g, '_');
    return pat.replace(/_/g, '').length >= 2 ? pat : null;
}

/** Pick the rows that belong to one roster player (exact normalized name, then initial + last name if unique). */
function rowsForPlayer(rows, nameCol, playerName) {
    const target = normName(playerName);
    const exact = rows.filter(r => normName(r[nameCol]) === target);
    if (exact.length) return exact;
    const tt = nameTokens(playerName);
    if (tt.length < 2) return [];
    const key = tt[0][0] + ' ' + tt[tt.length - 1];
    const loose = rows.filter(r => { const t = nameTokens(r[nameCol]); return t.length >= 2 && (t[0][0] + ' ' + t[t.length - 1]) === key; });
    const distinct = new Set(loose.map(r => normName(r[nameCol])));
    return distinct.size === 1 ? loose : [];
}

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------
function q(col) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(col) ? col : `"${col}"`; }

function cols(prefix) {
    return {
        name: `${prefix} Name`, matchup: `${prefix} Matchup`, team: `${prefix} Team`,
        prop: `${prefix} Prop Type`, side: `${prefix} Over/Under`, line: `${prefix} Prop Line`,
        book: `${prefix} Book`, odds: `${prefix} Prop Odds`, link: 'Link', gameTime: 'Game Time',
    };
}

/**
 * Fetch every odds row for these players (one request). Returns [] for an unknown sport.
 * Throws on a network / PostgREST error so the caller can show "odds unavailable".
 */
export async function fetchPlayerOdds(sport, playerNames) {
    const src = ODDS_SOURCES[sport];
    if (!src) return [];
    const C = cols(src.prefix);
    const pats = [...new Set(playerNames.map(lastNamePattern).filter(Boolean))].sort();
    if (!pats.length) return [];
    const select = Object.values(C).map(c => encodeURIComponent(q(c))).join(',');
    const or = pats.map(p => `${q(C.name)}.ilike."*${p}*"`).join(',');
    const url = `${CONFIG.SUPABASE_URL}/rest/v1/${src.table}?select=${select}&or=${encodeURIComponent(`(${or})`)}&limit=5000`;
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

// ---------------------------------------------------------------------------
// Game-time helpers (pivot "Game Time" = "7:30 PM ET 12/10/2026")
// ---------------------------------------------------------------------------
function stampMs(stamp) {
    const m = String(stamp || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)\s*E[DS]?T\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    if (!m) return null;
    let h = parseInt(m[1], 10) % 12; if (m[3].toUpperCase() === 'PM') h += 12;
    const y = +m[6], mo = +m[4] - 1, d = +m[5];
    const mar = new Date(Date.UTC(y, 2, 1)), nov = new Date(Date.UTC(y, 10, 1));
    const dstStart = 1 + ((7 - mar.getUTCDay()) % 7) + 7, dstEnd = 1 + ((7 - nov.getUTCDay()) % 7);
    const off = ((mo > 2) || (mo === 2 && d >= dstStart)) && ((mo < 10) || (mo === 10 && d < dstEnd)) ? 4 : 5;
    return Date.UTC(y, mo, d, h + off, +m[2]);
}

/**
 * Keep one game's rows: the selected team's matchup when the rows span several (a name shared
 * by two players), then the earliest game that hasn't started.
 */
function narrowToGame(rows, C, teamHints) {
    if (!rows.length) return rows;
    let out = rows;
    const matchups = new Set(out.map(r => String(r[C.matchup] || '')));
    if (matchups.size > 1 && teamHints.length) {
        const hints = teamHints.map(h => String(h || '').toLowerCase()).filter(h => h.length >= 2);
        const teamOf = r => String(r[C.team] || '').toLowerCase();
        const byTeam = out.filter(r => hints.includes(teamOf(r)));
        if (byTeam.length) out = byTeam;
        else {
            const byMatchup = out.filter(r => { const m = String(r[C.matchup] || '').toLowerCase(); return hints.some(h => m.includes(h)); });
            if (byMatchup.length) out = byMatchup;
        }
    }
    const now = Date.now();
    const times = [...new Set(out.map(r => stampMs(r[C.gameTime])).filter(t => t != null && t > now))].sort((a, b) => a - b);
    if (times.length > 1) out = out.filter(r => { const t = stampMs(r[C.gameTime]); return t == null || t === times[0]; });
    return out;
}

// ---------------------------------------------------------------------------
// Leg mapping
// ---------------------------------------------------------------------------
const lineNum = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };
const sameLine = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-6;

/**
 * What a checker condition asks the book for.
 * Returns { kind: 'priced', oddsProp, side, line, note } | { kind: 'condition'|'dnp'|'nomarket', note }.
 */
export function legTarget(cond, isBinary) {
    if (cond.scope === 'dnp' || cond.propId === 'does_not_play' || cond.propId === 'dnp') return { kind: 'dnp', note: 'Does Not Play has no market' };
    if (cond.propId === 'none' || !cond.propDef) return { kind: 'condition', note: 'Condition only, not a bet' };
    const oddsProp = cond.propDef.oddsProp;
    if (!oddsProp) return { kind: 'nomarket', note: 'No market for this prop' };
    const scopeNote = cond.scope === 'starts' ? 'Priced on the prop alone; "Starts" has no market'
                    : cond.scope === 'off_bench' ? 'Priced on the prop alone; "Off Bench" has no market' : '';
    if (isBinary) {
        const side = cond.direction === 'no' ? 'No' : 'Yes';
        return { kind: 'priced', oddsProp, side, line: null, note: scopeNote };
    }
    const n = Number(cond.value);
    if (!isFinite(n)) return { kind: 'nomarket', note: 'No value' };
    if (cond.direction === 'gte' && n <= 0) return { kind: 'condition', note: '≥ 0 always hits; nothing to bet' };
    if (cond.direction === 'lt' && n <= 0) return { kind: 'nomarket', note: 'Can never hit' };
    return { kind: 'priced', oddsProp, side: cond.direction === 'lt' ? 'Under' : 'Over', line: n - 0.5, note: scopeNote };
}

/** Human label for a priced target: "Over 19.5", "Yes". */
export function targetLabel(t) { return t.line == null ? t.side : `${t.side} ${t.line}`; }

/**
 * Price one group's conditions.
 *   sport       — adapter id
 *   conditions  — checker conditions (with propDef, scope, direction, value, player)
 *   isBinary    — adapter.isBinaryProp
 *   teamHints   — strings that identify the group's team in the odds rows (code, full name)
 * Returns { legs, books, bestBook, mixed, pricedCount, legCount, matchup, error? }
 */
export async function priceGroup(sport, conditions, isBinary, teamHints) {
    const src = ODDS_SOURCES[sport];
    const C = src ? cols(src.prefix) : null;
    const targets = conditions.map(c => ({ cond: c, target: legTarget(c, isBinary(c.propDef)) }));
    const needNames = targets.filter(t => t.target.kind === 'priced').map(t => playerNameOf(t.cond.player));
    let rows = [];
    if (C && needNames.length) rows = await fetchPlayerOdds(sport, needNames);

    const byPlayer = new Map();
    const playerRows = name => {
        if (!byPlayer.has(name)) byPlayer.set(name, narrowToGame(rowsForPlayer(rows, C.name, name), C, teamHints));
        return byPlayer.get(name);
    };

    const matchups = new Set();
    let gameMs = null;   // kickoff/puck drop of the group's game, so a slip can grey it out once started
    const legs = targets.map(({ cond, target }) => {
        const leg = { cond, target, status: target.kind, note: target.note, books: {}, best: null, nearest: [] };
        if (target.kind !== 'priced') return leg;
        const pr = playerRows(playerNameOf(cond.player));
        const propRows = pr.filter(r => String(r[C.prop] || '').trim() === target.oddsProp);
        if (!propRows.length) { leg.status = 'nomarket'; leg.note = pr.length ? 'No market for this prop' : 'No odds posted for this player'; return leg; }
        const sideRows = propRows.filter(r => String(r[C.side] || '').trim() === target.side);
        const hits = sideRows.filter(r => target.line == null || sameLine(lineNum(r[C.line]), target.line));
        if (!hits.length) {
            leg.status = 'noline';
            if (target.line != null) {
                const lines = [...new Set(sideRows.map(r => lineNum(r[C.line])).filter(l => l != null && Math.abs(l % 1) === 0.5))];
                lines.sort((a, b) => Math.abs(a - target.line) - Math.abs(b - target.line) || a - b);
                leg.nearest = lines.slice(0, 2).sort((a, b) => a - b).map(l => ({ line: l, value: l + 0.5, label: `${target.side} ${l}` }));
            }
            leg.note = leg.nearest.length ? 'Line not posted' : 'Side not posted';
            return leg;
        }
        hits.forEach(r => {
            const book = String(r[C.book] || '').trim();
            const odds = parseFloat(String(r[C.odds] || '').replace('+', ''));
            if (!book || !isFinite(odds)) return;
            const cur = leg.books[book];
            if (!cur || odds > cur.odds) {
                let link = String(r[C.link] || '').trim();
                if (!/^https?:\/\//i.test(link) || NO_LINK_BOOKS.includes(book)) link = '';
                leg.books[book] = { odds, link };
            }
            if (r[C.matchup]) matchups.add(String(r[C.matchup]));
            const t = stampMs(r[C.gameTime]); if (t != null && (gameMs == null || t < gameMs)) gameMs = t;
        });
        const entries = Object.entries(leg.books);
        if (!entries.length) { leg.status = 'nomarket'; leg.note = 'No odds posted'; return leg; }
        entries.sort((a, b) => b[1].odds - a[1].odds || bookRank(a[0]) - bookRank(b[0]));
        leg.best = { book: entries[0][0], odds: entries[0][1].odds };
        leg.status = 'priced';
        return leg;
    });

    return { ...summarizeLegs(legs), matchups: [...matchups], gameMs };
}

function playerNameOf(p) { return stripTag(p?.cleanName || p?.displayName || ''); }
function bookRank(b) { const i = BOOK_ORDER.indexOf(b); return i < 0 ? 99 : i; }

/**
 * Per-book multiplied prices over a set of legs (one group, or every live group of a slip).
 * Only books covering every priced leg are ranked; the best one is bestBook.
 */
export function summarizeLegs(legs) {
    const priced = legs.filter(l => l.status === 'priced');
    const betLegs = legs.filter(l => l.status !== 'condition');
    const allBooks = new Set(); priced.forEach(l => Object.keys(l.books).forEach(b => allBooks.add(b)));
    const books = [...allBooks].map(book => {
        let dec = 1, covered = 0, link = '';
        priced.forEach(l => { const o = l.books[book]; if (o) { covered++; dec *= americanToDecimal(o.odds); if (!link && o.link) link = o.link; } });
        return { book, covered, total: priced.length, full: covered === priced.length, price: covered ? decimalToAmerican(dec) : null, dec, link };
    }).sort((a, b) => (b.full - a.full) || (b.full ? b.dec - a.dec : b.covered - a.covered) || bookRank(a.book) - bookRank(b.book));
    const bestBook = books.find(b => b.full) || null;
    let mixed = null;
    if (priced.length) mixed = decimalToAmerican(priced.reduce((d, l) => d * americanToDecimal(l.best.odds), 1));
    return { legs, books, bestBook, mixed, pricedCount: priced.length, legCount: betLegs.length };
}
