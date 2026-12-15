// oddsOnly/adapter.js — price-only sports for the parlay builder (2026-12-15): Soccer, NCAAM, NCAAW.
//
// These sports have no game logs in Supabase, so there is nothing to backtest: legs get prices and EV % only.
// Everything comes from the odds tables themselves:
//   games   — distinct "Game Matchup" ("Away @ Home", full names) + "Game Time" from <Sport>GameOdds
//   players — distinct "Player Name" in <Sport>PlayerPropOdds for one game (the tables carry no player team,
//             so a game's players are listed together; the leg is filed under the home side internally)
//   props   — only the prop types actually posted for that player; a prop posted as Yes/No is a Yes/No leg
// NCAAW has no player-prop table, so it is game lines only.
//
// Soccer has game logs since 2026-12-15 (hasLogs): each player is matched to his side and his ESPN identity from
// SoccerPlayerClearances, the slip files his legs under that side, and soccerEngine.js backtests them.

import { CONFIG } from '../config.js';
import { fetchIdentities, runSoccerCheck, SOCCER_RECENT_GAMES } from './soccerEngine.js';

export const ODDS_ONLY_SPORTS = {
    soccer: { label: 'Soccer', gameTable: 'SoccerGameOdds', propTable: 'SoccerPlayerPropOdds', league: true, hasLogs: true,
        propOrder: ['Anytime Goal Scorer', 'Shots on Target', 'Shots', 'Assists', 'To Receive a Card'] },
    ncaam: { label: 'NCAAM', gameTable: 'CBBallGameOdds', propTable: 'CBBallPlayerPropOdds', league: false,
        propOrder: ['Points', 'Rebounds', 'Assists', '3-Pointers', 'Pts + Rebs + Asts', 'Pts + Rebs', 'Pts + Asts', 'Rebs + Asts', 'Blocks', 'Steals', 'Blocks + Steals', 'Turnovers', 'Double Double', 'Triple Double'] },
    ncaaw: { label: 'NCAAW', gameTable: 'CBBallWGameOdds', propTable: null, league: false, propOrder: [] },
};

const PAGE = 1000;
const enc = encodeURIComponent;
async function getAll(url) {
    const out = [];
    for (let from = 0; ; from += PAGE) {
        const r = await fetch(url, { headers: { ...CONFIG.API_HEADERS, Accept: 'application/json', 'Range-Unit': 'items', Range: `${from}-${from + PAGE - 1}` } });
        if (!r.ok) throw new Error(`odds ${r.status}`);
        const rows = await r.json();
        out.push(...rows);
        if (!Array.isArray(rows) || rows.length < PAGE) break;
    }
    return out;
}
const cols = list => list.map(c => enc(`"${c}"`)).join(',');
function teamPattern(name) {
    const p = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '_').trim();
    return p.length >= 3 ? p : null;
}

const propRegistry = new Map();   // `${sport}|${propType}` -> propDef (shared by every roster of the sport)
function propDef(sport, type, binary) {
    const k = `${sport}|${type}`;
    let d = propRegistry.get(k);
    if (!d) { d = { id: type, label: type, oddsProp: type, binary: !!binary, column: null }; propRegistry.set(k, d); }
    else if (binary) d.binary = true;
    return d;
}

export function makeOddsOnlyAdapter(sport, state) {
    const S = ODDS_ONLY_SPORTS[sport];
    const NONE = { id: 'none', label: 'None', column: null, type: 'none' };
    const INJ = { id: 'does_not_play', label: 'Does Not Play', column: null, type: 'injured_filter' };
    return {
        id: sport,
        label: S.label,
        oddsOnly: true,
        noProps: !S.propTable,
        hasLogs: !!S.hasLogs,
        ...(S.hasLogs ? { recentLabel: `Last ${SOCCER_RECENT_GAMES} Games` } : {}),
        teamNames: {},
        allProps: [],
        numericProps: [],
        binaryProps: [],
        noneProp: NONE,
        injuredProp: INJ,
        scopeOptions: [],
        maxStatValue: 50,

        // One lean read of the game-lines table: matchup + time (+ league) per row, deduped in gamesFor.
        async loadInitialData() {
            const c = ['Game Matchup', 'Game Time'].concat(S.league ? ['League'] : []);
            const rows = await getAll(`${CONFIG.SUPABASE_URL}/rest/v1/${S.gameTable}?select=${cols(c)}`);
            const seen = new Set(), games = [];
            rows.forEach(r => {
                const k = `${r['Game Matchup']}|${r['Game Time']}`;
                if (!r['Game Matchup'] || seen.has(k)) return;
                seen.add(k); games.push({ matchup: String(r['Game Matchup']).trim(), stamp: String(r['Game Time'] || '').trim(), league: r['League'] || '' });
            });
            state.oddsGames = games;
            state.games = games;
        },

        // teamKey = "<Away> @ <Home>" (both sides of a game share one player list).
        async fetchRoster(gameKey) {
            if (!S.propTable) return [];
            const home = String(gameKey).split(' @ ').pop();
            const pat = teamPattern(home);
            if (!pat) return [];
            const c = ['Player Name', 'Player Matchup', 'Player Prop Type', 'Player Over/Under'];
            const rows = await getAll(`${CONFIG.SUPABASE_URL}/rest/v1/${S.propTable}?select=${cols(c)}&${enc('"Player Matchup"')}=ilike.${enc(`*${pat}*`)}`);
            const players = new Map();
            rows.forEach(r => {
                const pm0 = String(r['Player Matchup'] || '').trim();
                if (pm0 !== gameKey && pm0.split(' @ ').pop().trim() !== home) return;   // same game (home side is enough: a team plays once a day)
                const name = String(r['Player Name'] || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
                const type = String(r['Player Prop Type'] || '').trim();
                if (!name || !type) return;
                const yesNo = /^(yes|no)$/i.test(String(r['Player Over/Under'] || '').trim());
                if (!players.has(name)) players.set(name, new Map());
                const pm = players.get(name);
                pm.set(type, propDef(sport, type, yesNo || (pm.get(type) || {}).binary));
            });
            const order = t => { const i = S.propOrder.indexOf(t); return i < 0 ? 99 : i; };
            let ids = new Map();
            if (S.hasLogs) { try { ids = await fetchIdentities(gameKey); } catch (e) { console.warn('Soccer identities unavailable', e); } }
            const [awayName, homeName] = String(gameKey).split(' @ ').map(x => x.trim());
            return [...players.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, pm]) => {
                const id = ids.get(name);
                const side = id ? (id.team === awayName ? 'away' : id.team === homeName ? 'home' : null) : null;
                return {
                    displayName: name, cleanName: name, isStarter: false, isBench: false, isInjured: false,
                    props: [...pm.values()].sort((a, b) => order(a.id) - order(b.id) || a.id.localeCompare(b.id)),
                    ...(id ? { side, teamName: id.team, playerId: id.playerId, logTeam: id.logTeam } : {}),
                };
            });
        },

        // soccer: one list per side once the players are matched; the rest (no match history yet) after them
        getRosterGroups(roster) {
            if (!S.hasLogs || !roster.some(p => p.side)) return { 'Players with props posted': roster };
            const g = {};
            roster.filter(p => p.side).forEach(p => { (g[p.teamName] = g[p.teamName] || []).push(p); });
            const rest = roster.filter(p => !p.side);
            if (rest.length) g['No match history yet'] = rest;
            return g;
        },
        sideForPlayer(p) { return S.hasLogs && p && p.side ? p.side : null; },
        getScopeOptionsForPlayer() { return []; },
        propsForPlayer(p) { return p && p.props ? p.props : []; },
        findPropDef(propId) { if (propId === 'none') return NONE; return propRegistry.get(`${sport}|${propId}`) || null; },
        isBinaryProp(def) { return !!(def && def.binary); },
        getDefaultDirection(def) { return def && def.binary ? 'yes' : 'gte'; },
        async runCheck(conditions) {
            if (!S.hasLogs) return { error: 'No game logs for this sport.' };
            return runSoccerCheck(conditions, (conditions[0] && conditions[0].game && conditions[0].game.tag) || '');
        },
    };
}
