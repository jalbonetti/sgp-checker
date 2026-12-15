// oddsOnly/soccerEngine.js — soccer backtests on the ESPN box scores (2026-12-15)
//
// Soccer stays a price-first sport (games and players come from the odds tables, see adapter.js), but it now has
// game logs: SoccerPlayerLogs, one row per player per match, written by the cloud results job. Two lookups make the
// backtest possible:
//   - who the player is: SoccerPlayerClearances carries, for every player with a prop posted today, the odds name,
//     the side he plays for ("Team", the odds table's club name), his ESPN "Player ID" and his ESPN club ("Log Team").
//     The cloud matches names once; the builder just reads the result.
//   - the team's season: every log row of that ESPN club since its season start (Jul 1; MLS Jan 1).
//
// Same four-phase engine as the other sports: per-condition scoped / qualifying match dates, intersect the scoped
// dates (shared denominator), intersect the hits, per-condition rates against the combined pool. A match counts for
// a player only when he got on the pitch (starter or sub). "Recent" = the team's last 5 matches, like football.

import { CONFIG } from '../config.js';

export const SOCCER_RECENT_GAMES = 5;
const enc = encodeURIComponent;
const PAGE = 1000;

// prop type (as the odds tables name it) -> stat from one log row
const STAT = {
    'Anytime Goal Scorer': r => num(r['Goals']),
    'Shots on Target': r => num(r['Shots on Target']),
    'Shots': r => num(r['Shots']),
    'Assists': r => num(r['Assists']),
    'To Receive a Card': r => num(r['Yellow Cards']) + num(r['Red Cards']),
};
function num(v) { const x = parseFloat(v); return isNaN(x) ? 0 : x; }
const truthy = v => v === true || v === 'true';

export function seasonStart(league, today) {
    const y = +today.slice(0, 4);
    if (/mls/i.test(String(league || ''))) return `${y}-01-01`;
    return today >= `${y}-07-01` ? `${y}-07-01` : `${y - 1}-07-01`;
}
function todayET() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); }

async function getAll(url) {
    const out = [];
    for (let from = 0; ; from += PAGE) {
        const r = await fetch(url, { headers: { ...CONFIG.API_HEADERS, Accept: 'application/json', 'Range-Unit': 'items', Range: `${from}-${from + PAGE - 1}` } });
        if (!r.ok) throw new Error(`logs ${r.status}`);
        const rows = await r.json();
        out.push(...rows);
        if (!Array.isArray(rows) || rows.length < PAGE) break;
    }
    return out;
}
const cols = list => list.map(c => enc(`"${c}"`)).join(',');

/** today's identities for one game: Map(odds player name -> { side team (odds name), playerId, logTeam }) */
export async function fetchIdentities(matchup) {
    const c = ['Player', 'Team', 'Player ID', 'Log Team'];
    const rows = await getAll(`${CONFIG.SUPABASE_URL}/rest/v1/SoccerPlayerClearances?select=${cols(c)}&${enc('"Matchup"')}=eq.${enc(matchup)}&${enc('"Time Period"')}=eq.${enc('Full Season')}&${enc('"Location"')}=eq.All`);
    const m = new Map();
    rows.forEach(r => { const n = String(r['Player'] || '').trim(); if (n && r['Player ID'] && !m.has(n)) m.set(n, { team: String(r['Team'] || '').trim(), playerId: String(r['Player ID']), logTeam: String(r['Log Team'] || '').trim() }); });
    return m;
}

const teamLogCache = new Map();
function fetchTeamLogs(logTeam, from) {
    const k = `${logTeam}|${from}`;
    if (!teamLogCache.has(k)) {
        const c = ['Event ID', 'Date', 'Player ID', 'Player', 'Appeared', 'Goals', 'Assists', 'Shots', 'Shots on Target', 'Yellow Cards', 'Red Cards'];
        const p = getAll(`${CONFIG.SUPABASE_URL}/rest/v1/SoccerPlayerLogs?select=${cols(c)}&${enc('"Team"')}=eq.${enc(logTeam)}&${enc('"Date"')}=gte.${from}&order=${enc('"Date"')}.asc`);
        p.catch(() => teamLogCache.delete(k));
        teamLogCache.set(k, p);
    }
    return teamLogCache.get(k);
}

function fmtDate(d) { const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${+m[2]}/${+m[3]}/${m[1]}` : String(d); }

/**
 * conditions: the slip's prop legs for one team (player carries .playerId / .logTeam from the roster).
 * league: the game's league tag (season start).
 */
export async function runSoccerCheck(conditions, league) {
    if (!conditions || !conditions.length) return { error: 'No conditions to check' };
    const logTeam = (conditions.find(c => c.player && c.player.logTeam) || {}).player?.logTeam;
    if (!logTeam) return { error: 'No match history found for these players yet.' };
    const today = todayET();
    const rows = (await fetchTeamLogs(logTeam, seasonStart(league, today))).filter(r => String(r['Date']) < today);
    if (!rows.length) return { error: `No match history this season yet for ${logTeam}.` };

    // one key per match (a club plays once a day; Event ID keeps two-legged ties apart)
    const keyOf = r => `${r['Date']}|${r['Event ID']}`;
    const teamKeys = [...new Set(rows.map(keyOf))].sort();
    const recent = new Set(teamKeys.slice(-SOCCER_RECENT_GAMES));
    const byPlayer = new Map();
    rows.forEach(r => { const id = String(r['Player ID'] || ''); if (!byPlayer.has(id)) byPlayer.set(id, new Map()); byPlayer.get(id).set(keyOf(r), r); });

    const rowData = [];
    for (const cond of conditions) {
        const pid = cond.player?.playerId ? String(cond.player.playerId) : '';
        const logs = byPlayer.get(pid) || new Map();
        const played = new Set([...logs.entries()].filter(([, r]) => truthy(r['Appeared'])).map(([k]) => k));
        if (cond.scope === 'dnp' || cond.propId === 'does_not_play') {
            const q = new Set(teamKeys.filter(k => !played.has(k)));
            rowData.push({ playerName: cond.player.displayName, description: 'Does Not Play', qualifyingDates: q, scopedDates: new Set(teamKeys) });
            continue;
        }
        const fn = STAT[cond.propId];
        const q = new Set();
        let description = 'Any Game';
        if (fn && cond.propId !== 'none') {
            const binary = cond.direction === 'yes' || cond.direction === 'no';
            const th = binary ? 1 : parseFloat(cond.value);
            played.forEach(k => {
                const v = fn(logs.get(k));
                const hit = binary ? (cond.direction === 'yes' ? v >= 1 : v < 1) : (cond.direction === 'lt' ? v < th : v >= th);
                if (hit) q.add(k);
            });
            description = binary ? `${cond.propDef?.label || cond.propId}: ${cond.direction === 'yes' ? 'Yes' : 'No'}` : `${cond.propDef?.label || cond.propId} ${cond.direction === 'lt' ? '<' : '≥'} ${cond.value}`;
        } else played.forEach(k => q.add(k));
        rowData.push({ playerName: cond.player.displayName, description, qualifyingDates: q, scopedDates: played });
    }

    const intersect = sets => { let acc = new Set(sets[0]); for (let i = 1; i < sets.length; i++) { const n = new Set(); acc.forEach(d => { if (sets[i].has(d)) n.add(d); }); acc = n; } return acc; };
    const inRecent = s => new Set([...s].filter(k => recent.has(k)));
    const pct = (h, e) => e > 0 ? (h / e * 100).toFixed(1) : '0.0';
    const elig = intersect(rowData.map(r => r.scopedDates)), qual = intersect(rowData.map(r => r.qualifyingDates));
    const eligR = inRecent(elig), qualR = inRecent(qual);
    const individual = rowData.map(r => {
        const hits = new Set([...r.qualifyingDates].filter(k => elig.has(k))), hitsR = inRecent(hits);
        return { playerName: r.playerName, description: r.description,
            seasonHits: hits.size, seasonEligible: elig.size, seasonRate: pct(hits.size, elig.size),
            last30Hits: hitsR.size, last30Eligible: eligR.size, last30Rate: pct(hitsR.size, eligR.size) };
    });
    return {
        combined: { hits: qual.size, eligible: elig.size, rate: pct(qual.size, elig.size), last30Hits: qualR.size, last30Eligible: eligR.size, last30Rate: pct(qualR.size, eligR.size),
            dates: [...qual].sort().reverse().map(k => fmtDate(k.split('|')[0])) },
        teamGames: { season: teamKeys.length, last30: recent.size },
        individual,
        conditionCount: conditions.length,
    };
}
