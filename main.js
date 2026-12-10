// main.js - Same Game Parlay Builder (Multi-Sport)
// Supports NBA, WNBA, NHL, MLB, NFL and NCAAF with sport tab switching and visibility controls.
// Each sport has its own adapter (config, data, engine, name resolution).

import { injectStyles } from './styles/styles.js';
import { CONFIG, SPORT_VISIBILITY, SPORT_ORDER, SPORT_LABELS } from './config.js';
// [NBA 2026-27] card-format tables (BasketMatchupsPlayers / BasketGameLogs) — same shape as WNBA
import { NBA_TEAM_FULL_NAMES, NBA_ALL_PROPS, NBA_NUMERIC_PROPS, NBA_BINARY_PROPS, NBA_NONE_PROP, NBA_INJURED_PROP, NBA_SCOPE_OPTIONS, NBA_MAX_STAT_VALUE, NBA_ROLE_STARTER, NBA_ROLE_BENCH, NBA_ROLE_NOT_PLAYING, NBA_DNP_TAGS, nbaCode } from './nba/config.js';
import { fetchNBAMatchupPlayers } from './nba/dataService.js';
import { runNBAParlayCheck } from './nba/parlayEngine.js';

import { WNBA_TEAM_FULL_NAMES, WNBA_ALL_PROPS, WNBA_NUMERIC_PROPS, WNBA_BINARY_PROPS, WNBA_NONE_PROP, WNBA_INJURED_PROP, WNBA_SCOPE_OPTIONS, WNBA_MAX_STAT_VALUE, WNBA_ROLE_STARTER, WNBA_ROLE_BENCH, WNBA_ROLE_NOT_PLAYING, WNBA_DNP_TAGS } from './wnba/config.js';
import { fetchWNBAMatchupPlayers } from './wnba/dataService.js';
import { runWNBAParlayCheck } from './wnba/parlayEngine.js';

import { HOCKEY_TEAM_FULL_NAMES, HOCKEY_ALL_PROPS, HOCKEY_NUMERIC_PROPS, HOCKEY_NONE_PROP, HOCKEY_INJURED_PROP, HOCKEY_SCOPE_OPTIONS, HOCKEY_DNP_INJURIES, HOCKEY_MINOR_INJURIES, HOCKEY_MAX_STAT_VALUE, HOCKEY_ROLE_NOT_PLAYING } from './hockey/config.js';
import { fetchHockeyGames, fetchHockeyRoster, fetchHockeyGameLogs } from './hockey/dataService.js';
import { loadHockeyNameTable, buildHockeyReverseNameMap } from './hockey/nameResolver.js';
import { runHockeyParlayCheck } from './hockey/parlayEngine.js';

import { MLB_TEAM_FULL_NAMES, MLB_NAME_TO_CODE, MLB_ALL_PROPS, MLB_NUMERIC_PROPS, MLB_NONE_PROP, MLB_INJURED_PROP, MLB_SCOPE_OPTIONS, MLB_MAX_STAT_VALUE } from './mlb/config.js';
import { fetchMLBGames, fetchMLBLineups, fetchMLBRoster, fetchMLBGameLogs } from './mlb/dataService.js';
import { runMLBParlayCheck } from './mlb/parlayEngine.js';

// [FOOTBALL EDIT 1/6] one factory serves NFL + NCAAF
import { makeFootballAdapter } from './football/adapter.js';

// [PARLAY ODDS] per-book leg prices from the live <Sport>PlayerPropOdds tables
import { priceGroup, summarizeLegs, targetLabel, fmtAmerican, BOOK_ORDER } from './services/oddsService.js';

// ============================================================
// STATE
// ============================================================
const state = {
    activeSport: null, // 'nba' | 'wnba' | 'nhl' | 'mlb' | 'nfl' | 'ncaaf'
    games: [],
    // [MULTI-TEAM SLIP] the slip is a list of team groups; each is checked as its own SGP.
    // selectedTeam / roster / conditions / results / odds below are accessors onto the
    // ACTIVE group (see defineProperty after this object), so the single-team code paths
    // read and write the group being edited without change.
    groups: [],
    activeGroup: 0,
    nameMap: null,       // alias/name map (sport-specific)
    reverseNameMap: null, // reverse lookup
    mlbLineups: [],      // MLB: cached lineups (sliced per team + game leg in fetchRoster)
    wnbaMatchupPlayers: [], // WNBA: slate + rosters in one table, cached once per load
    nbaMatchupPlayers: [],  // NBA: same pattern (BasketMatchupsPlayers)
    footballPlayers: [], // NFL/NCAAF: matchups-player rows, cached once per load  [FOOTBALL EDIT 2/6]
    openGroups: null,    // [COLLAPSIBLE DATES] Set of expanded date-section labels (null = default: first open)
};

// [MULTI-TEAM SLIP] limits: 10 team groups and 20 legs per slip (raised from 4 / 15 for cross-sport slips, Dec 10); 10 per group as before.
const MAX_GROUPS = 10;
const MAX_SLIP_LEGS = 20;
function newGroup(sport) { return { id: Date.now() + Math.random(), sport: sport || state.activeSport, label: '', selectedTeam: null, roster: [], conditions: [], results: null, odds: null, oddsError: false }; }
['selectedTeam', 'roster', 'conditions', 'results', 'odds'].forEach(k => Object.defineProperty(state, k, {
    get() { const g = state.groups[state.activeGroup]; return g ? g[k] : (k === 'roster' || k === 'conditions' ? [] : null); },
    set(v) { const g = state.groups[state.activeGroup]; if (g) g[k] = v; },
    enumerable: true,
}));
function resetSlip() { state.groups = [newGroup()]; state.activeGroup = 0; }
resetSlip();
function slipLegCount() { return state.groups.reduce((n, g) => n + g.conditions.length, 0); }

const HOCKEY_INJURY_REGEX = /\s*\((DTD|Out|IR|LTIR)\)\s*$/;

function stripHockeyInjury(name) { return (name || '').replace(HOCKEY_INJURY_REGEX, '').trim(); }
function parseHockeyInjury(name) {
    const match = (name || '').match(HOCKEY_INJURY_REGEX);
    return match ? match[1] : null;
}

function getVisibleSports() {
    return SPORT_ORDER.filter(id => SPORT_VISIBILITY[id]);
}

// ============================================================
// [STARTED-GAME HIDING] shared ET clock helpers
// ============================================================
// Client-side started-game filter, shared convention across MLB / WNBA /
// NFL / NCAAF: a team whose game has started drops out of the selector, so the
// board empties after the last game of the day rather than showing a stale
// last matchup. WNBA reads the "|..." half of Matchup ID ("DAL@POR|10:00 PM
// ET"); MLB reads BaseballMatchupsGame."Gametime"; football parses full
// ET stamps in its own adapter. NBA/NHL get the same treatment when ported.
// Unreadable/missing times fail OPEN (team stays listed).
function etNowMinutes() {
    const now = new Date();
    const y = now.getUTCFullYear();
    const mar = new Date(Date.UTC(y, 2, 1)), nov = new Date(Date.UTC(y, 10, 1));
    const dstStart = Date.UTC(y, 2, 1 + ((7 - mar.getUTCDay()) % 7) + 7, 7);
    const dstEnd = Date.UTC(y, 10, 1 + ((7 - nov.getUTCDay()) % 7), 6);
    const off = now.getTime() >= dstStart && now.getTime() < dstEnd ? 4 : 5;
    const et = new Date(now.getTime() - off * 3600 * 1000);
    return et.getUTCHours() * 60 + et.getUTCMinutes();
}
function clockToMinutes(str) {
    const m = String(str || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!m) return null;
    let h = parseInt(m[1], 10) % 12; if (m[3].toUpperCase() === 'PM') h += 12;
    return h * 60 + parseInt(m[2], 10);
}
function hasStarted(clockStr) {
    const mins = clockToMinutes(clockStr);
    return mins != null && mins <= etNowMinutes();
}
// Full ET stamp ("7:00 PM ET 10/12/2026") -> ms, DST-aware. Used where the stamp carries a date
// (NHL): a stale prior-day board then drops out entirely instead of comparing clock-to-clock.
function stampToMs(stamp) {
    const m = String(stamp || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)\s*E[DS]?T\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    if (!m) return null;
    let h = parseInt(m[1], 10) % 12; if (m[3].toUpperCase() === 'PM') h += 12;
    const y = +m[6], mo = +m[4] - 1, d = +m[5];
    const mar = new Date(Date.UTC(y, 2, 1)), nov = new Date(Date.UTC(y, 10, 1));
    const dstStart = 1 + ((7 - mar.getUTCDay()) % 7) + 7, dstEnd = 1 + ((7 - nov.getUTCDay()) % 7);
    const off = ((mo > 2) || (mo === 2 && d >= dstStart)) && ((mo < 10) || (mo === 10 && d < dstEnd)) ? 4 : 5;
    return Date.UTC(y, mo, d, h + off, +m[2]);
}


// ============================================================
// SPORT ADAPTERS
// ============================================================
// [FOOTBALL EDIT 3/6] football adapters are built from the shared factory
// (they need `state`, so they're constructed here rather than imported ready-made)
const NFL_ADAPTER = makeFootballAdapter('nfl', state);
const NCAAF_ADAPTER = makeFootballAdapter('ncaaf', state);

function getAdapter() { return adapterFor(state.activeSport); }
// [CROSS-SPORT SLIP] a slip's groups can come from different sports; each renders with its own adapter.
function adapterFor(sport) {
    return sport === 'nhl' ? NHL_ADAPTER
         : sport === 'mlb' ? MLB_ADAPTER
         : sport === 'wnba' ? WNBA_ADAPTER
         : sport === 'nfl' ? NFL_ADAPTER
         : sport === 'ncaaf' ? NCAAF_ADAPTER
         : NBA_ADAPTER;
}

const NBA_ADAPTER = {
    id: 'nba',
    label: 'NBA',
    teamNames: NBA_TEAM_FULL_NAMES,
    allProps: NBA_ALL_PROPS,
    numericProps: NBA_NUMERIC_PROPS,
    binaryProps: NBA_BINARY_PROPS,
    noneProp: NBA_NONE_PROP,
    injuredProp: NBA_INJURED_PROP,
    scopeOptions: NBA_SCOPE_OPTIONS,
    maxStatValue: NBA_MAX_STAT_VALUE,
    hasBinaryProps: true,
    hidesNonPlaying: true,   // [STARTED-GAME HIDING] + [FULL NAMES]: only teams whose game hasn't started, labelled by full name

    // Slate + rosters come from one table (BasketMatchupsPlayers); fetched once, sliced per team.
    async loadInitialData() {
        const rows = await fetchNBAMatchupPlayers();
        state.nbaMatchupPlayers = rows;
        state.games = rows;
        state.nameMap = null;        // name joins happen in the engine (normalized + alias groups)
        state.reverseNameMap = null;
    },

    // Matchup ID = "AWAY@HOME|7:30 PM ET 10/21/2026" — a dated stamp, so compare real instants:
    // a started game drops out, and a stale prior-day board drops out entirely. Unreadable -> stays listed.
    extractTeamsPlaying(games) {
        const t = new Set();
        (games || []).forEach(r => {
            const team = nbaCode(r['Team']);
            if (!NBA_TEAM_FULL_NAMES[team]) return;
            const stamp = String(r['Matchup ID'] || '').split('|')[1] || '';
            const ms = stampToMs(stamp);
            if (ms != null ? ms <= Date.now() : hasStarted(stamp)) return;   // [STARTED-GAME HIDING]
            t.add(team);
        });
        return [...t].sort();
    },

    // "MEM@BKN|7:30 PM ET 10/21/2026" -> "Memphis Grizzlies — MEM @ BKN · 7:30 PM ET 10/21/2026"
    matchupLabel(team) {
        const row = (state.nbaMatchupPlayers || []).find(r => nbaCode(r['Team']) === team);
        const raw = row ? String(row['Matchup ID'] || '').trim() : '';
        if (!raw) return NBA_TEAM_FULL_NAMES[team] || team;
        const [teams, time] = raw.split('|');
        const pretty = (teams || '').replace('@', ' @ ');
        return `${NBA_TEAM_FULL_NAMES[team] || team} — ${pretty}${time ? ` · ${time.trim()}` : ''}`;
    },

    async fetchRoster(team) {
        const rows = (state.nbaMatchupPlayers || []).filter(r => nbaCode(r['Team']) === team);
        return processNBARoster(rows, team);
    },

    getRosterGroups(roster) {
        const groups = { 'Starters': [], 'Bench': [], 'Injured / Out': [] };
        roster.forEach(p => { groups[p.isStarter ? 'Starters' : p.isInjured ? 'Injured / Out' : 'Bench'].push(p); });
        return groups;
    },

    getScopeOptionsForPlayer(p) {
        if (!p) return [];
        if (p.isInjured) return NBA_SCOPE_OPTIONS.filter(s => s.id === 'dnp');
        if (p.isStarter) return NBA_SCOPE_OPTIONS.filter(s => s.id !== 'off_bench');
        if (p.isBench) return NBA_SCOPE_OPTIONS.filter(s => s.id !== 'starts');
        return NBA_SCOPE_OPTIONS;
    },

    findPropDef(propId) {
        if (propId === 'none') return NBA_NONE_PROP;
        return [...NBA_NUMERIC_PROPS, ...NBA_BINARY_PROPS].find(p => p.id === propId) || null;
    },

    isBinaryProp(propDef) {
        return propDef && (propDef.column === 'DD' || propDef.column === 'TD');
    },

    getDefaultDirection(propDef) {
        return this.isBinaryProp(propDef) ? 'yes' : 'gte';
    },

    async runCheck(conditions, team) {
        return runNBAParlayCheck(conditions, team);
    },
};

// ============================================================
// WNBA ADAPTER
// ============================================================
// The slate and the rosters live in one table (WBasketMatchupsPlayers), so
// loadInitialData fetches it once and fetchRoster just slices the cache —
// no per-team roster request at all.
const WNBA_ADAPTER = {
    id: 'wnba',
    label: 'WNBA',
    teamNames: WNBA_TEAM_FULL_NAMES,
    allProps: WNBA_ALL_PROPS,
    numericProps: WNBA_NUMERIC_PROPS,
    binaryProps: WNBA_BINARY_PROPS,
    noneProp: WNBA_NONE_PROP,
    injuredProp: WNBA_INJURED_PROP,
    scopeOptions: WNBA_SCOPE_OPTIONS,
    maxStatValue: WNBA_MAX_STAT_VALUE,
    hasBinaryProps: true,
    hidesNonPlaying: true,   // [STARTED-GAME HIDING] selector shows only not-yet-started teams

    async loadInitialData() {
        const rows = await fetchWNBAMatchupPlayers();
        state.wnbaMatchupPlayers = rows;
        state.games = rows;          // the slate is derived from these same rows
        state.nameMap = null;        // names match the game logs exactly
        state.reverseNameMap = null;
    },

    extractTeamsPlaying(games) {
        const t = new Set();
        (games || []).forEach(r => {
            const team = (r['Team'] || '').trim();
            if (!WNBA_TEAM_FULL_NAMES[team]) return;
            const time = String(r['Matchup ID'] || '').split('|')[1] || '';
            if (hasStarted(time)) return;   // [STARTED-GAME HIDING]
            t.add(team);
        });
        return [...t].sort();
    },

    // "DAL@POR|10:00 PM ET" -> "DAL @ POR · 10:00 PM ET", for the button tooltip.
    matchupLabel(team) {
        const row = (state.wnbaMatchupPlayers || []).find(r => (r['Team'] || '').trim() === team);
        const raw = row ? String(row['Matchup ID'] || '').trim() : '';
        if (!raw) return WNBA_TEAM_FULL_NAMES[team] || team;
        const [teams, time] = raw.split('|');
        const pretty = (teams || '').replace('@', ' @ ');
        return `${WNBA_TEAM_FULL_NAMES[team] || team} — ${pretty}${time ? ` · ${time.trim()}` : ''}`;
    },

    async fetchRoster(team) {
        const rows = (state.wnbaMatchupPlayers || []).filter(r => (r['Team'] || '').trim() === team);
        return processWNBARoster(rows, team);
    },

    getRosterGroups(roster) {
        const groups = { 'Starters': [], 'Bench': [], 'Injured / Out': [] };
        roster.forEach(p => { groups[p.isStarter ? 'Starters' : p.isInjured ? 'Injured / Out' : 'Bench'].push(p); });
        return groups;
    },

    getScopeOptionsForPlayer(p) {
        if (!p) return [];
        if (p.isInjured) return WNBA_SCOPE_OPTIONS.filter(s => s.id === 'dnp');
        if (p.isStarter) return WNBA_SCOPE_OPTIONS.filter(s => s.id !== 'off_bench');
        if (p.isBench) return WNBA_SCOPE_OPTIONS.filter(s => s.id !== 'starts');
        return WNBA_SCOPE_OPTIONS;
    },

    findPropDef(propId) {
        if (propId === 'none') return WNBA_NONE_PROP;
        return [...WNBA_NUMERIC_PROPS, ...WNBA_BINARY_PROPS].find(p => p.id === propId) || null;
    },

    isBinaryProp(propDef) {
        return propDef && (propDef.column === 'DD' || propDef.column === 'TD');
    },

    getDefaultDirection(propDef) {
        return this.isBinaryProp(propDef) ? 'yes' : 'gte';
    },

    async runCheck(conditions, team) {
        return runWNBAParlayCheck(conditions, team);
    },
};

const NHL_ADAPTER = {
    id: 'nhl',
    label: 'NHL',
    teamNames: HOCKEY_TEAM_FULL_NAMES,
    allProps: HOCKEY_ALL_PROPS,
    numericProps: HOCKEY_NUMERIC_PROPS,
    binaryProps: [],
    noneProp: HOCKEY_NONE_PROP,
    injuredProp: HOCKEY_INJURED_PROP,
    scopeOptions: HOCKEY_SCOPE_OPTIONS,
    maxStatValue: HOCKEY_MAX_STAT_VALUE,
    hasBinaryProps: false,
    hidesNonPlaying: true,   // [STARTED-GAME HIDING] + [FULL NAMES]: only teams whose game hasn't started, labelled by full name

    async loadInitialData() {
        const [nameMap, games] = await Promise.all([loadHockeyNameTable(), fetchHockeyGames()]);
        state.nameMap = nameMap;
        state.reverseNameMap = buildHockeyReverseNameMap(nameMap);
        state.games = games;
    },

    // HockeyMatchupsGame (2026-27 card format) is one row per team-card:
    //   Team (abbr), Opponent, Home/Away, Game Time ("7:00 PM ET 10/12/2026"), Matchup ID ("AWAY@HOME|stamp").
    // A team is listed only while its game hasn't started (full date+time compare, so a
    // stale prior-day board drops out). Unreadable stamps fail OPEN.
    extractTeamsPlaying(games) {
        const now = Date.now();
        const t = new Set();
        (games || []).forEach(g => {
            const team = String(g['Team'] || '').trim();
            if (!HOCKEY_TEAM_FULL_NAMES[team]) return;
            const start = stampToMs(g['Game Time']);
            if (start != null && start <= now) return;
            t.add(team);
        });
        return [...t].sort();
    },

    // "Toronto Maple Leafs — MTL @ TOR · 7:00 PM ET" for the button tooltip
    matchupLabel(team) {
        const row = (state.games || []).find(g => String(g['Team'] || '').trim() === team);
        const full = HOCKEY_TEAM_FULL_NAMES[team] || team;
        if (!row) return full;
        const isHome = String(row['Home/Away'] || '') === 'Home';
        const opp = String(row['Opponent'] || '').trim();
        const pair = isHome ? `${opp} @ ${team}` : `${team} @ ${opp}`;
        const tm = String(row['Game Time'] || '').match(/^(\d{1,2}:\d{2}\s*[AP]M)/i);
        return `${full} — ${pair}${tm ? ` · ${tm[1]} ET` : ''}`;
    },

    async fetchRoster(team) {
        return processHockeyRoster(await fetchHockeyRoster(team), team);
    },

    getRosterGroups(roster) {
        const groups = { 'Skaters': [], 'Injured / Out': [] };
        roster.forEach(p => { groups[p.isInjured ? 'Injured / Out' : 'Skaters'].push(p); });
        return groups;
    },

    getScopeOptionsForPlayer(p) {
        if (!p) return [];
        if (p.isInjured) return HOCKEY_SCOPE_OPTIONS.filter(s => s.id === 'dnp');
        return HOCKEY_SCOPE_OPTIONS;
    },

    findPropDef(propId) {
        if (propId === 'none') return HOCKEY_NONE_PROP;
        return HOCKEY_NUMERIC_PROPS.find(p => p.id === propId) || null;
    },

    isBinaryProp() { return false; },

    getDefaultDirection() { return 'gte'; },

    async runCheck(conditions, team) {
        return runHockeyParlayCheck(conditions, team);
    },
};

// ============================================================
// MLB ADAPTER
// ============================================================
// Strip a trailing "(Game N)" tag from a team/lineup string.
function mlbStripGameTag(s) { return String(s || '').replace(/\s*\(Game\s*\d+\)\s*$/i, '').trim(); }
function mlbGameNumOf(s) { const m = String(s || '').match(/\(Game\s*(\d+)\)/i); return m ? parseInt(m[1]) : null; }

// A selection key encodes team + optional game leg: "MIL" or "MIL|2".
function mlbKey(code, gameNum) { return gameNum ? `${code}|${gameNum}` : code; }
function mlbParseKey(key) { const [code, gn] = String(key).split('|'); return { code, gameNum: gn ? parseInt(gn) : null }; }

const MLB_ADAPTER = {
  id: 'mlb',
  label: 'MLB',
  teamNames: MLB_TEAM_FULL_NAMES,
  allProps: MLB_ALL_PROPS,
  numericProps: MLB_NUMERIC_PROPS,
  binaryProps: [],
  noneProp: MLB_NONE_PROP,
  injuredProp: MLB_INJURED_PROP,
  scopeOptions: MLB_SCOPE_OPTIONS,
  maxStatValue: MLB_MAX_STAT_VALUE,
  hasBinaryProps: false,
  usesGameEntries: true,   // tells renderTeamSelector to render team-game buttons (doubleheaders twice)

  async loadInitialData() {
    const [games, lineups] = await Promise.all([fetchMLBGames(), fetchMLBLineups()]);
    state.games = games;
    state.mlbLineups = lineups;   // cached; fetchRoster slices by team + game leg
    state.nameMap = null;
    state.reverseNameMap = null;
  },

  // Returns team-game entries from the slate: a doubleheader team appears twice.
  // Each: { key, code, gameNum, label }.
  gameEntries(games) {
    const seen = new Map();  // code -> Set(gameNum)
    (games || []).forEach(g => {
      if (hasStarted(g['Gametime'])) return;   // [STARTED-GAME HIDING] same convention as WNBA/football
      const matchup = g['Matchup'] || '';
      const gameNum = mlbGameNumOf(matchup);
      Object.entries(MLB_TEAM_FULL_NAMES).forEach(([code, full]) => {
        if (matchup.includes(full)) {
          if (!seen.has(code)) seen.set(code, new Set());
          seen.get(code).add(gameNum || 1);
        }
      });
    });
    const entries = [];
    // [FULL NAMES] labels are full team names, sorted by name
    [...seen.keys()].sort((a, b) => (MLB_TEAM_FULL_NAMES[a] || a).localeCompare(MLB_TEAM_FULL_NAMES[b] || b)).forEach(code => {
      const nums = [...seen.get(code)].sort((a, b) => a - b);
      const isDh = nums.length > 1;
      const full = MLB_TEAM_FULL_NAMES[code] || code;
      nums.forEach(n => entries.push({
        key: mlbKey(code, isDh ? n : null),
        code, gameNum: isDh ? n : null,
        label: isDh ? `${full} (Game ${n})` : full,
      }));
    });
    return entries;
  },

  // Kept for compatibility with the shared disable-logic path (unused when usesGameEntries).
  extractTeamsPlaying(games) {
    return [...new Set(this.gameEntries(games).map(e => e.code))].sort();
  },

  async fetchRoster(key) {
    const { code, gameNum } = mlbParseKey(key);
    const fullName = MLB_TEAM_FULL_NAMES[code] || code;
    const rosterRows = await fetchMLBRoster(fullName);
    return processMLBRoster(state.mlbLineups || [], rosterRows, fullName, gameNum);
  },

  getRosterGroups(roster) {
    const inLineup = roster.filter(p => p.inLineup);
    const others = roster.filter(p => !p.inLineup);
    const lineupLabel = roster.status === 'Confirmed' ? 'Confirmed Lineup' : 'Projected Lineup';
    // Other batters are always shown. On a Confirmed lineup they're flagged isInjured
    // (see processMLBRoster), which forces them to Does Not Play and locks the scope.
    return { [lineupLabel]: inLineup, 'Other Batters': others };
  },

  getScopeOptionsForPlayer(p) {
    if (!p) return [];
    if (p.isInjured) return MLB_SCOPE_OPTIONS.filter(s => s.id === 'dnp');   // Confirmed-lineup bench: DNP only, locked
    return MLB_SCOPE_OPTIONS;
  },

  findPropDef(propId) {
    if (propId === 'none') return MLB_NONE_PROP;
    if (propId === 'dnp') return MLB_INJURED_PROP;
    return MLB_NUMERIC_PROPS.find(p => p.id === propId) || null;
  },

  isBinaryProp() { return false; },
  getDefaultDirection() { return 'gte'; },

  // Friendly label for a selection key (e.g. "MIL|2" -> "Milwaukee Brewers (Game 2)").
  displayLabel(key) { const { code, gameNum } = mlbParseKey(key); return (MLB_TEAM_FULL_NAMES[code] || code) + (gameNum ? ` (Game ${gameNum})` : ''); },

  async runCheck(conditions, key) {
    return runMLBParlayCheck(conditions, mlbParseKey(key).code);
  },
};

// ============================================================
// WNBA ROSTER PROCESSING
// ============================================================
// Role is 'Starter' | 'Bench' | 'Not Playing'. A 'Not Playing' role (or an
// OUT/OFS tag) locks the player to Does Not Play, exactly like an NBA
// 'Injury' lineup value. Any other tag (e.g. a game-time-decision flag) is
// shown next to her name but still allows the full prop menu.
// Names need no alias table: WBasketMatchupsPlayers.Player and
// WNBAGameLogs."Player Name" use identical spellings.
function processWNBARoster(rows, team) {
    const map = new Map();

    (rows || []).forEach(row => {
        const name = String(row['Player'] || '').trim();
        if (!name || map.has(name)) return;

        const role = String(row['Role'] || '').trim();
        const tag = String(row['Tag'] || '').trim();
        const status = String(row['Status'] || '').trim();
        const injury = String(row['Injury'] || '').trim();
        const position = String(row['Position'] || '').trim();

        const isNotPlaying = role === WNBA_ROLE_NOT_PLAYING;
        const isDnpTag = !!tag && WNBA_DNP_TAGS.includes(tag.toUpperCase());
        const isInjured = isNotPlaying || isDnpTag;

        map.set(name, {
            displayName: tag ? `${name} (${tag})` : name,
            cleanName: name,
            gameLogName: name,
            team,
            position,
            role,
            injury,
            status,
            tag,
            isInjured,
            isStarter: !isInjured && role === WNBA_ROLE_STARTER,
            isBench: !isInjured && role === WNBA_ROLE_BENCH,
            isMinorTag: !isInjured && !!tag,
        });
    });

    return [...map.values()].sort((a, b) => {
        const order = p => (p.isStarter ? 0 : p.isInjured ? 2 : 1);
        const ao = order(a), bo = order(b);
        return ao !== bo ? ao - bo : a.displayName.localeCompare(b.displayName);
    });
}

// ============================================================
// MLB ROSTER PROCESSING
// ============================================================
// Builds the player list for a team's game leg: the posted lineup (in batting order),
// then all other roster batters (Position 'B'). Joined entirely by FanGraphs Player ID.
// Returns an array (with a .status property: 'Confirmed' | 'Projected' | '').
function processMLBRoster(allLineups, rosterRows, fullName, gameNum) {
  // Lineup rows for this exact leg: Team is "Full Name" (single) or "Full Name (Game N)".
  const legRows = (allLineups || []).filter(r => {
    const t = String(r['Team'] || '').trim();
    if (mlbStripGameTag(t) !== fullName) return false;
    const rn = mlbGameNumOf(t);
    return gameNum ? rn === gameNum : true;
  });

  let status = '';
  const players = [];
  const inLineupIds = new Set();

  legRows
    .slice()
    .sort((a, b) => (parseInt(a['Order']) || 99) - (parseInt(b['Order']) || 99))
    .forEach(r => {
      const pid = String(r['Player ID'] || '').trim();
      const name = String(r['Player'] || '').trim();
      if (!pid || !name) return;
      if (!status) status = String(r['Lineup Status'] || '').trim();
      inLineupIds.add(pid);
      players.push({
        displayName: name, playerId: pid,
        bats: String(r['Bats'] || '').trim(),
        battingOrder: parseInt(r['Order']) || null,
        inLineup: true, isInjured: false, team: fullName,
      });
    });

  (rosterRows || []).forEach(r => {
    if (String(r['Position'] || '').trim().toUpperCase() !== 'B') return;   // batters only
    const pid = String(r['Player ID'] || '').trim();
    const name = String(r['Player'] || '').trim();
    if (!pid || !name || inLineupIds.has(pid)) return;
    players.push({
      displayName: name, playerId: pid,
      bats: String(r['Batting Hand'] || '').trim(),
      battingOrder: null, inLineup: false,
      isInjured: status === 'Confirmed',   // confirmed lineup => bench can only be "Does Not Play"
      team: fullName,
    });
  });

  // Other batters sorted alphabetically; lineup batters keep batting order (already sorted).
  const lineup = players.filter(p => p.inLineup);
  const others = players.filter(p => !p.inLineup).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const result = [...lineup, ...others];
  result.status = status;
  return result;
}

// ============================================================
// ROSTER PROCESSING
// ============================================================
// NBA roster rows (BasketMatchupsPlayers): Player | Position | Role (Starter | Bench | Not Playing) |
// Injury | Status | Tag. Same shape as the WNBA table, same rules: Not Playing / OUT / OFS / INACTIVE
// lock the player to Does Not Play; any other tag is shown next to the name with the full prop menu.
function processNBARoster(rows, team) {
    const map = new Map();
    (rows || []).forEach(row => {
        const name = String(row['Player'] || '').trim();
        if (!name || map.has(name)) return;
        const role = String(row['Role'] || '').trim();
        const tag = String(row['Tag'] || '').trim();
        const status = String(row['Status'] || '').trim();
        const injury = String(row['Injury'] || '').trim();
        const position = String(row['Position'] || '').trim();
        const isNotPlaying = role === NBA_ROLE_NOT_PLAYING;
        const isDnpTag = !!tag && NBA_DNP_TAGS.includes(tag.toUpperCase());
        const isInjured = isNotPlaying || isDnpTag;
        map.set(name, {
            displayName: tag ? `${name} (${tag})` : name,
            cleanName: name,
            gameLogName: name,
            team, position, role, injury, status, tag,
            isInjured,
            isStarter: !isInjured && role === NBA_ROLE_STARTER,
            isBench: !isInjured && role === NBA_ROLE_BENCH,
            isMinorTag: !isInjured && !!tag,
        });
    });
    return [...map.values()].sort((a, b) => {
        const order = p => (p.isStarter ? 0 : p.isInjured ? 2 : 1);
        const ao = order(a), bo = order(b);
        return ao !== bo ? ao - bo : a.displayName.localeCompare(b.displayName);
    });
}

function processHockeyRoster(data, team) {
    const map = new Map();

    // Debug: log first row keys and sample
    if (data.length > 0) {
        console.log('🏒 Roster sample keys:', Object.keys(data[0]));
        console.log('🏒 Roster sample row:', JSON.stringify(data[0]).substring(0, 300));
        console.log('🏒 Name map size:', state.nameMap?.size || 0);
    }

    data.forEach(row => {
        // HockeyMatchupsPlayers: Player (canonical, untagged), Player ID, Position (C/W/D/G),
        // Role (Skater | Starter | Backup | Not Playing), Injury, Status, Tag.
        const cleanName = stripHockeyInjury((row['Player'] || row['Skater Name'] || '').trim());
        if (!cleanName || map.has(cleanName)) return;
        const position = String(row['Position'] || '').trim().toUpperCase();
        const role = String(row['Role'] || '').trim();
        if (position === 'G' || role === 'Starter' || role === 'Backup') return;   // skaters only — goalie stats aren't in the skater logs

        const tag = String(row['Tag'] || '').trim().toUpperCase();
        const injuryStatus = tag || parseHockeyInjury((row['Player'] || row['Skater Name'] || '').trim());
        // Out / IR / LTIR / Suspended / Non-Roster / OFS -> locked to Does Not Play
        const isDNPInjury = role === HOCKEY_ROLE_NOT_PLAYING || (!!injuryStatus && HOCKEY_DNP_INJURIES.includes(injuryStatus));
        const isMinorInjury = !isDNPInjury && !!injuryStatus && HOCKEY_MINOR_INJURIES.includes(injuryStatus);

        // Player ID comes with the row (NormalNames -> logs share NHL IDs); the name table is
        // the fallback and supplies the logs' abbreviated "F. Last" spelling.
        let playerId = row['Player ID'] != null && String(row['Player ID']).trim() !== '' ? String(row['Player ID']).trim() : null;
        let gameLogName = cleanName;
        const nameInfo = state.nameMap?.get(cleanName);
        if (nameInfo) {
            gameLogName = nameInfo.gameLogName || cleanName;
            if (!playerId && nameInfo.playerId) playerId = String(nameInfo.playerId);
        } else if (!playerId) {
            console.warn(`🏒 No NormalNames entry or Player ID for "${cleanName}"`);
        }

        // Display name: show injury status if present
        const displayName = injuryStatus ? `${cleanName} (${injuryStatus})` : cleanName;

        map.set(cleanName, {
            displayName,
            cleanName,
            gameLogName,
            playerId,
            team,
            position,
            injuryStatus,
            isInjured: isDNPInjury,       // Out/IR/LTIR → forced DNP
            isMinorInjury,                 // DTD → main group but flagged
            isStarter: false,
            isBench: false,
        });
    });

    // Debug: log a few resolved players
    const sample = [...map.values()].slice(0, 3);
    sample.forEach(p => console.log(`🏒 Roster: "${p.cleanName}" → gameLog="${p.gameLogName}", PID=${p.playerId}`));

    return [...map.values()].sort((a, b) => {
        // Healthy first, then DTD, then injured
        const ao = a.isInjured ? 2 : a.isMinorInjury ? 1 : 0;
        const bo = b.isInjured ? 2 : b.isMinorInjury ? 1 : 0;
        return ao !== bo ? ao - bo : a.cleanName.localeCompare(b.cleanName);
    });
}

// ============================================================
// INIT
// ============================================================
// Boot once the DOM is ready — or right away if the script lands after DOMContentLoaded
// (the bundled build is a classic deferred script, and Webflow injects custom code late).
async function bootSGP() {
    injectStyles();
    const root = document.getElementById('stc-root'); if (!root) return;

    const visibleSports = getVisibleSports();

    if (visibleSports.length === 0) {
        root.innerHTML = '<div class="stc-error">No sports are currently enabled.</div>';
        return;
    }

    // Default to first visible sport
    state.activeSport = visibleSports[0];

    root.innerHTML = `<div class="stc-header"><h1 class="stc-title">Same Game Parlay <span class="stc-title-accent">Builder</span></h1>
        <p class="stc-subtitle">Backtest your SGP legs against real game logs and see how often they actually hit together</p></div>
        <div class="stc-loading"><div class="stc-spinner"></div><div style="margin-top:10px;">Loading...</div></div>`;

    try {
        await getAdapter().loadInitialData();
        renderApp(root);
    } catch (e) {
        console.error('Init error:', e);
        root.innerHTML = `<div class="stc-header"><h1 class="stc-title">Same Game Parlay <span class="stc-title-accent">Builder</span></h1></div><div class="stc-error">Failed to load. Please refresh.</div>`;
    }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootSGP);
else bootSGP();

function renderApp(root) {
    root.innerHTML = '';

    // Header
    const h = document.createElement('div'); h.className = 'stc-header';
    h.innerHTML = `<h1 class="stc-title">Same Game Parlay <span class="stc-title-accent">Builder</span></h1><p class="stc-subtitle">Backtest your SGP legs against real game logs and see how often they actually hit together</p>`;
    root.appendChild(h);

    // Sport tabs (only if multiple sports visible)
    const visibleSports = getVisibleSports().map(id => ({ id, label: SPORT_LABELS[id] || id.toUpperCase() }));

    if (visibleSports.length > 1) {
        const tabContainer = document.createElement('div'); tabContainer.className = 'stc-sport-tabs'; tabContainer.id = 'stc-sport-tabs';
        visibleSports.forEach(sport => {
            const tab = document.createElement('button');
            tab.className = `stc-sport-tab${state.activeSport === sport.id ? ' active' : ''}`;
            tab.textContent = sport.label;
            tab.dataset.sport = sport.id;
            tab.addEventListener('click', () => onSportTabClicked(sport.id));
            tabContainer.appendChild(tab);
        });
        root.appendChild(tabContainer);
    }

    // Content sections
    const ts = document.createElement('div'); ts.id = 'stc-team-section'; root.appendChild(ts); renderTeamSelector(ts);
    // [MULTI-TEAM SLIP] one block per team group (the active one holds #stc-conditions-section
    // and #stc-results-section, as before), then the slip summary once there are 2+ groups.
    root.appendChild(Object.assign(document.createElement('div'), { id: 'stc-groups-section' }));
    root.appendChild(Object.assign(document.createElement('div'), { id: 'stc-slip-section' }));
}

// ============================================================
// SPORT TAB SWITCHING
// ============================================================
async function onSportTabClicked(sportId) {
    if (state.activeSport === sportId) return;
    // [CROSS-SPORT SLIP] switching sport keeps the slip. Team-less groups are dropped, and a new
    // group for this sport is opened; when the slip is already full the tab only shows the board.
    state.groups = state.groups.filter(g => g.selectedTeam);
    if (state.groups.length < MAX_GROUPS && slipLegCount() < MAX_SLIP_LEGS) {
        state.groups.push(newGroup(sportId));
        state.activeGroup = state.groups.length - 1;
    } else {
        state.activeGroup = -1;   // full slip: browsing only
    }
    if (!state.groups.length) resetSlip();
    await switchSport(sportId);
}

// Loads a sport's board and re-renders, leaving the slip alone.
async function switchSport(sportId) {
    state.activeSport = sportId;
    state.groups.forEach(g => { if (!g.selectedTeam) g.sport = sportId; });
    state.games = [];
    state.nameMap = null;
    state.reverseNameMap = null;
    state.mlbLineups = [];
    state.wnbaMatchupPlayers = [];
    state.nbaMatchupPlayers = [];
    state.footballPlayers = [];   // [FOOTBALL EDIT 4/6]
    state.openGroups = null;      // [COLLAPSIBLE DATES]

    const root = document.getElementById('stc-root');

    // Update tab active states
    const tabs = root.querySelectorAll('.stc-sport-tab');
    tabs.forEach(t => t.classList.toggle('active', t.dataset.sport === sportId));

    // Show loading in content area
    const ts = document.getElementById('stc-team-section');
    document.getElementById('stc-groups-section').innerHTML = '';
    ts.innerHTML = `<div class="stc-loading"><div class="stc-spinner"></div><div style="margin-top:10px;">Loading ${getAdapter().label}...</div></div>`;

    try {
        await getAdapter().loadInitialData();
        renderTeamSelector(ts);
        renderGroups(); renderSlipSummary();
    } catch (e) {
        console.error('Sport switch error:', e);
        ts.innerHTML = '<div class="stc-error">Failed to load. Please try again.</div>';
    }
}

// ============================================================
// TEAM SELECTOR
// ============================================================
function renderTeamSelector(c) {
    c.innerHTML = '';
    const adapter = getAdapter();
    const lbl = document.createElement('div'); lbl.className = 'stc-section-label';
    const browsing = !state.groups[state.activeGroup];
    lbl.textContent = browsing ? 'Slip is full' : state.groups.length > 1 ? `Select a Team — Team ${state.activeGroup + 1} of the slip` : 'Select a Team';
    c.appendChild(lbl);
    if (browsing) {
        c.insertAdjacentHTML('beforeend', `<div class="stc-odds-partial">The slip already has ${state.groups.length} teams and ${slipLegCount()} legs (limit ${MAX_GROUPS} teams, ${MAX_SLIP_LEGS} legs). Remove a team below to add one from ${escHtml(adapter.label)}.</div>`);
        return;
    }
    // [MULTI-TEAM SLIP] a team already in another group of the slip (same sport) can't be picked again
    const usedElsewhere = new Set(state.groups.filter((g, i) => i !== state.activeGroup && g.selectedTeam && g.sport === state.activeSport).map(g => g.selectedTeam));

    // MLB-style: one button per team-game entry (a doubleheader team appears twice, G1 / G2).
    // [FOOTBALL EDIT 5/6] Entries may carry an optional `group` (football: game
    // date) — grouped entries render under a date header; ungrouped entries
    // (MLB) render exactly as before in a single grid. Entries may also carry
    // their own `title` (football: "Away @ Home · time ET" tooltip).
    if (adapter.usesGameEntries) {
        const entries = adapter.gameEntries(state.games);
        if (!entries.length) { c.innerHTML += '<div class="stc-no-games">No games scheduled for today.</div>'; return; }
        const groups = new Map();
        entries.forEach(e => { const g = e.group || ''; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); });
        // [COLLAPSIBLE DATES] date sections are expandables: the earliest is open by
        // default, the rest collapsed; selecting a team collapses everything so the
        // conditions panel lands right under the headers (see onTeamSelected).
        const hasGroups = [...groups.keys()].some(g => g);
        if (hasGroups && state.openGroups === null) state.openGroups = new Set([[...groups.keys()].find(g => g)]);
        groups.forEach((list, g) => {
            const open = !g || (state.openGroups && state.openGroups.has(g));
            if (g) {
                const hd = document.createElement('div'); hd.className = 'stc-section-label stc-day-label stc-day-toggle';
                const sel = list.find(e => e.key === state.selectedTeam);
                hd.innerHTML = `<span class="stc-chevron${open ? ' open' : ''}">&#9654;</span> ${g} <span class="stc-day-count">${list.length} teams${sel ? ' · ' + sel.label + ' selected' : ''}</span>`;
                hd.addEventListener('click', () => {
                    if (!state.openGroups) state.openGroups = new Set();
                    if (state.openGroups.has(g)) state.openGroups.delete(g); else state.openGroups.add(g);
                    renderTeamSelector(c);
                });
                c.appendChild(hd);
            }
            if (!open) return;
            const dhGrid = document.createElement('div'); dhGrid.className = 'stc-team-grid';
            list.forEach(e => {
                const b = document.createElement('button'); b.className = 'stc-team-btn';
                b.textContent = e.label;
                b.title = e.title || (adapter.teamNames[e.code] + (e.gameNum ? ` (Game ${e.gameNum})` : ''));
                if (state.selectedTeam === e.key) b.classList.add('active');
                if (usedElsewhere.has(e.key)) { b.classList.add('disabled', 'in-slip'); b.title += ' (already in the slip)'; }
                else b.addEventListener('click', () => onTeamSelected(e.key));
                dhGrid.appendChild(b);
            });
            c.appendChild(dhGrid);
        });
        return;
    }

    const tp = adapter.extractTeamsPlaying(state.games);
    if (!tp.length) { c.innerHTML += '<div class="stc-no-games">No games scheduled for today.</div>'; return; }
    // [FULL NAMES] labels are full team names (keys stay abbreviations), sorted by name.
    // [STARTED-GAME HIDING] adapters with hidesNonPlaying render ONLY teams playing
    // today whose game hasn't started (WNBA, like MLB/football); the others keep
    // the full list with non-playing teams greyed out until they're ported.
    const grid = document.createElement('div'); grid.className = 'stc-team-grid';
    const codes = adapter.hidesNonPlaying ? tp.slice() : Object.keys(adapter.teamNames);
    codes.sort((x, y) => String(adapter.teamNames[x] || x).localeCompare(String(adapter.teamNames[y] || y))).forEach(a => {
        const btn = document.createElement('button'); btn.className = 'stc-team-btn'; btn.textContent = adapter.teamNames[a] || a;
        btn.title = adapter.matchupLabel ? adapter.matchupLabel(a) : adapter.teamNames[a];
        if (!tp.includes(a)) btn.classList.add('disabled');
        else if (usedElsewhere.has(a)) { btn.classList.add('disabled', 'in-slip'); btn.title += ' (already in the slip)'; }
        else { if (state.selectedTeam === a) btn.classList.add('active'); btn.addEventListener('click', () => onTeamSelected(a)); }
        grid.appendChild(btn);
    });
    c.appendChild(grid);
}

// ============================================================
// TEAM SELECTED
// ============================================================
async function onTeamSelected(team) {
    const adapter = getAdapter();
    state.selectedTeam = team; state.conditions = []; state.roster = []; state.results = null; state.odds = null;
    const g0 = state.groups[state.activeGroup];
    g0.sport = adapter.id; g0.label = adapter.displayLabel ? adapter.displayLabel(team) : (adapter.teamNames[team] || team);
    if (state.openGroups) state.openGroups = new Set();   // [COLLAPSIBLE DATES] collapse all on select
    renderTeamSelector(document.getElementById('stc-team-section'));
    renderGroups();                                        // [MULTI-TEAM SLIP]
    const cs = document.getElementById('stc-conditions-section');
    if (adapter.usesGameEntries && cs.scrollIntoView) cs.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const teamLabel = adapter.displayLabel ? adapter.displayLabel(team) : adapter.teamNames[team];
    cs.innerHTML = `<div class="stc-loading"><div class="stc-spinner"></div><div style="margin-top:10px;">Loading ${teamLabel} roster...</div></div>`;
    document.getElementById('stc-results-section').innerHTML = '';
    try {
        state.roster = await adapter.fetchRoster(team);
        addCondition(); renderConditionsPanel(cs);
    } catch (e) { cs.innerHTML = '<div class="stc-error">Failed to load roster.</div>'; }
    renderSlipSummary();
}

// ============================================================
// CONDITION STATE
// ============================================================
function addCondition() {
    if (state.conditions.length >= CONFIG.MAX_CONDITIONS || slipLegCount() >= MAX_SLIP_LEGS) return;
    state.conditions.push({ id: Date.now() + Math.random(), player: null, scope: 'all', propId: null, propDef: null, direction: null, value: null });
}
function removeCondition(id) { state.conditions = state.conditions.filter(c => c.id !== id); renderConditionsPanel(document.getElementById('stc-conditions-section')); renderSlipSummary(); }

function getExistingScopeForPlayer(displayName, excludeId) {
    for (const c of state.conditions) {
        if (c.id !== excludeId && c.player?.displayName === displayName) return c.scope;
    }
    return null;
}

function syncScopeForPlayer(displayName, newScope) {
    const adapter = getAdapter();
    state.conditions.forEach(c => {
        if (c.player?.displayName === displayName) {
            c.scope = newScope;
            if (newScope === 'dnp') {
                c.propId = 'does_not_play'; c.propDef = adapter.injuredProp;
                c.direction = null; c.value = null;
            }
            if (newScope !== 'dnp' && c.propId === 'does_not_play') {
                c.propId = null; c.propDef = null; c.direction = null; c.value = null;
            }
        }
    });
}

function isPropUsed(excludeId, playerName, propId) {
    return state.conditions.some(c => c.id !== excludeId && c.player?.displayName === playerName && c.propId === propId);
}

function isPlayerLocked(displayName, excludeId) {
    return state.conditions.some(c => c.id !== excludeId && c.player?.displayName === displayName &&
        (c.propId === 'none' || c.scope === 'dnp'));
}

function validateConditions() {
    const adapter = getAdapter();
    if (!state.conditions.length) return false;
    return state.conditions.every(c => {
        if (!c.player) return false;
        if (c.scope === 'dnp') return true;
        if (c.propId === 'none') return true;
        if (!c.propDef) return false;
        if (adapter.isBinaryProp(c.propDef)) return c.direction === 'yes' || c.direction === 'no';
        return (c.value !== null && c.value !== undefined && c.value !== '') && (c.direction === 'gte' || c.direction === 'lt');
    });
}

// ============================================================
// RENDER CONDITIONS
// ============================================================
function renderConditionsPanel(container) {
    const adapter = getAdapter();
    container.innerHTML = '';
    const panel = document.createElement('div'); panel.className = 'stc-conditions-panel';
    const hdr = document.createElement('div'); hdr.className = 'stc-conditions-header';
    const selLabel = adapter.displayLabel ? adapter.displayLabel(state.selectedTeam) : adapter.teamNames[state.selectedTeam];
    const multi = state.groups.length > 1;
    hdr.innerHTML = `<div class="stc-conditions-title">${multi ? `Team ${state.activeGroup + 1}: ` : ''}${selLabel} — Conditions</div><div class="stc-conditions-count">${state.conditions.length} / ${CONFIG.MAX_CONDITIONS}${multi ? ` · slip ${slipLegCount()} / ${MAX_SLIP_LEGS}` : ''}</div>`;
    panel.appendChild(hdr);
    state.conditions.forEach((c, i) => panel.appendChild(renderConditionRow(c, i)));
    if (state.conditions.length < CONFIG.MAX_CONDITIONS && slipLegCount() < MAX_SLIP_LEGS) {
        const addBtn = document.createElement('button'); addBtn.className = 'stc-btn stc-btn-add'; addBtn.textContent = '+ Add Condition';
        addBtn.addEventListener('click', () => { addCondition(); renderConditionsPanel(container); });
        panel.appendChild(addBtn);
    }
    const actions = document.createElement('div'); actions.className = 'stc-actions';
    const checkBtn = document.createElement('button'); checkBtn.className = 'stc-btn stc-btn-primary'; checkBtn.textContent = 'Check'; checkBtn.id = 'stc-check-btn';
    checkBtn.disabled = !validateConditions(); checkBtn.addEventListener('click', onCheckClicked); actions.appendChild(checkBtn);
    const resetBtn = document.createElement('button'); resetBtn.className = 'stc-btn stc-btn-secondary'; resetBtn.textContent = 'Reset All';
    resetBtn.addEventListener('click', () => { state.conditions = []; state.results = null; state.odds = null; addCondition(); renderConditionsPanel(container); document.getElementById('stc-results-section').innerHTML = ''; renderSlipSummary(); });
    actions.appendChild(resetBtn);
    // [MULTI-TEAM SLIP] start another team group (each group keeps its own SGP hit rate)
    if (state.groups.length < MAX_GROUPS && slipLegCount() < MAX_SLIP_LEGS) {
        const addTeam = document.createElement('button'); addTeam.className = 'stc-btn stc-btn-secondary stc-btn-addteam';
        addTeam.textContent = '+ Add Another Team';
        addTeam.title = `Build a multi-team slip: up to ${MAX_GROUPS} teams and ${MAX_SLIP_LEGS} legs. Switch the sport tab to add a team from another sport.`;
        addTeam.addEventListener('click', onAddTeamClicked);
        actions.appendChild(addTeam);
    }
    panel.appendChild(actions); container.appendChild(panel);
}

function renderConditionRow(cond, index) {
    const adapter = getAdapter();
    const row = document.createElement('div'); row.className = 'stc-condition-row';
    const isDNP = cond.scope === 'dnp';

    // Row number
    row.appendChild(Object.assign(document.createElement('span'), { className: 'stc-row-number', textContent: `${index + 1}` }));

    // Player dropdown
    const playerSel = document.createElement('select'); playerSel.className = 'stc-select stc-select-player';
    playerSel.innerHTML = '<option value="">Player</option>';
    const groups = adapter.getRosterGroups(state.roster);
    Object.entries(groups).forEach(([gName, players]) => {
        if (!players.length) return;
        const og = document.createElement('optgroup'); og.label = gName;
        players.forEach(p => {
            const opt = document.createElement('option'); opt.value = p.displayName;
            const locked = isPlayerLocked(p.displayName, cond.id);
            if (locked) { opt.disabled = true; opt.textContent = `${p.displayName} (locked)`; }
            else { opt.textContent = p.displayName; }
            if (cond.player?.displayName === p.displayName) opt.selected = true;
            og.appendChild(opt);
        });
        playerSel.appendChild(og);
    });
    playerSel.addEventListener('change', e => {
        const p = state.roster.find(r => r.displayName === e.target.value);
        cond.player = p || null;
        if (p?.isInjured) {
            cond.scope = 'dnp'; cond.propId = 'does_not_play'; cond.propDef = adapter.injuredProp; cond.direction = null; cond.value = null;
        } else if (p) {
            if (cond.scope === 'dnp') { cond.scope = 'all'; cond.propId = null; cond.propDef = null; cond.direction = null; cond.value = null; }
            const es = getExistingScopeForPlayer(p.displayName, cond.id);
            if (es) {
                cond.scope = es;
                if (es === 'dnp') { cond.propId = 'does_not_play'; cond.propDef = adapter.injuredProp; cond.direction = null; cond.value = null; }
            } else {
                const allowed = adapter.getScopeOptionsForPlayer(p);
                if (!allowed.some(s => s.id === cond.scope)) cond.scope = allowed[0]?.id || 'all';
            }
        }
        renderConditionsPanel(document.getElementById('stc-conditions-section'));
    });
    row.appendChild(playerSel);

    if (cond.player) {
        // Scope dropdown
        const scopeOpts = adapter.getScopeOptionsForPlayer(cond.player);
        if (scopeOpts.length > 0) {
            const scopeSel = document.createElement('select'); scopeSel.className = 'stc-select stc-select-scope';
            scopeOpts.forEach(s => {
                const o = document.createElement('option'); o.value = s.id; o.textContent = s.label;
                if (cond.scope === s.id) o.selected = true;
                scopeSel.appendChild(o);
            });
            scopeSel.addEventListener('change', e => {
                syncScopeForPlayer(cond.player.displayName, e.target.value);
                renderConditionsPanel(document.getElementById('stc-conditions-section'));
            });
            row.appendChild(scopeSel);
        }

        // If NOT DNP scope, show prop/direction/value
        if (!isDNP) {
            // Prop dropdown
            const propSel = document.createElement('select'); propSel.className = 'stc-select stc-select-condition';
            propSel.innerHTML = '<option value="">Prop</option>';
            adapter.allProps.forEach(p => {
                const opt = document.createElement('option');
                if (p.type === 'separator') { opt.disabled = true; opt.textContent = p.label; }
                else {
                    opt.value = p.id; opt.textContent = p.label;
                    if (cond.propId === p.id) opt.selected = true;
                    if (isPropUsed(cond.id, cond.player?.displayName, p.id)) { opt.disabled = true; opt.textContent = `${p.label} (used)`; }
                }
                propSel.appendChild(opt);
            });
            propSel.addEventListener('change', e => {
                cond.propId = e.target.value; cond.propDef = adapter.findPropDef(e.target.value);
                if (cond.propId === 'none') { cond.direction = null; cond.value = null; }
                else if (cond.propDef) {
                    cond.direction = adapter.getDefaultDirection(cond.propDef);
                    cond.value = null;
                } else { cond.direction = null; cond.value = null; }
                renderConditionsPanel(document.getElementById('stc-conditions-section'));
            });
            row.appendChild(propSel);

            // Direction + value (not for None)
            if (cond.propDef && cond.propId !== 'none') {
                const isBin = adapter.isBinaryProp(cond.propDef);
                if (!isBin) {
                    // Numeric: ≥ / < direction + value input
                    const dirSel = document.createElement('select'); dirSel.className = 'stc-select stc-select-direction';
                    dirSel.innerHTML = `<option value="gte" ${cond.direction === 'gte' ? 'selected' : ''}>≥</option><option value="lt" ${cond.direction === 'lt' ? 'selected' : ''}>&lt;</option>`;
                    dirSel.addEventListener('change', e => { cond.direction = e.target.value; }); row.appendChild(dirSel);

                    const valIn = document.createElement('input'); valIn.type = 'number'; valIn.className = 'stc-input stc-input-value';
                    valIn.min = 0; valIn.max = adapter.maxStatValue; valIn.placeholder = '0';
                    if (cond.value !== null && cond.value !== undefined) valIn.value = cond.value;
                    valIn.addEventListener('input', e => {
                        let v = parseInt(e.target.value);
                        if (isNaN(v) || v < 0) v = 0;
                        if (v > adapter.maxStatValue) v = adapter.maxStatValue;
                        cond.value = v; e.target.value = v || '';
                    });
                    valIn.addEventListener('change', () => { const b = document.getElementById('stc-check-btn'); if (b) b.disabled = !validateConditions(); });
                    row.appendChild(valIn);
                } else {
                    // Binary: Yes / No
                    const dirSel = document.createElement('select'); dirSel.className = 'stc-select stc-select-direction';
                    dirSel.innerHTML = `<option value="yes" ${cond.direction === 'yes' ? 'selected' : ''}>Yes</option><option value="no" ${cond.direction === 'no' ? 'selected' : ''}>No</option>`;
                    dirSel.addEventListener('change', e => { cond.direction = e.target.value; }); row.appendChild(dirSel);
                }
            }
        }
    }

    const rmBtn = document.createElement('button'); rmBtn.className = 'stc-btn-remove'; rmBtn.innerHTML = '&#x2715;'; rmBtn.title = 'Remove';
    rmBtn.addEventListener('click', () => removeCondition(cond.id)); row.appendChild(rmBtn);
    return row;
}

// ============================================================
// CHECK
// ============================================================
async function onCheckClicked() {
    if (!validateConditions()) return;
    const adapter = getAdapter();
    const rs = document.getElementById('stc-results-section');
    const btn = document.getElementById('stc-check-btn');
    btn.disabled = true; btn.textContent = 'Checking...';
    rs.innerHTML = `<div class="stc-loading"><div class="stc-spinner"></div><div style="margin-top:10px;">Analyzing game logs...</div></div>`;
    const group = state.groups[state.activeGroup];
    try {
        // [PARLAY ODDS] prices load alongside the backtest; an odds failure never blocks the hit rate
        const [results, odds] = await Promise.all([
            adapter.runCheck(state.conditions, state.selectedTeam),
            priceActiveGroup(adapter).catch(e => { console.warn('Odds unavailable:', e); return null; }),
        ]);
        group.results = results; group.odds = odds; group.oddsError = !odds;
        if (state.groups[state.activeGroup] !== group) return;   // user moved to another group mid-check
        if (results.error) rs.innerHTML = `<div class="stc-error">${results.error}</div>`;
        else renderResults(rs, results, group, true);
    } catch (e) { console.error('Check error:', e); rs.innerHTML = '<div class="stc-error">An error occurred. Please try again.</div>'; }
    finally { btn.disabled = false; btn.textContent = 'Check'; renderSlipSummary(); }
}

// [PARLAY ODDS] hints that pick the group's team out of the odds rows (code + full name)
function teamHintsFor(adapter, key) {
    const code = adapter.id === 'mlb' ? String(key).split('|')[0] : key;
    return [code, adapter.teamNames[code]].filter(Boolean);
}
function priceActiveGroup(adapter) {
    return priceGroup(adapter.id, state.conditions, pd => !!pd && adapter.isBinaryProp(pd), teamHintsFor(adapter, state.selectedTeam));
}

// ============================================================
// RESULTS (shared rendering for all sports)
// ============================================================
function renderResults(container, results, group, editable) {
    container.innerHTML = '';
    // [FOOTBALL EDIT 6/6] the "recent" window label comes from the adapter
    // (football = "Last 5 Games"); every other sport keeps "Last 30 Days".
    const recentLabel = adapterFor(group?.sport || state.activeSport).recentLabel || 'Last 30 Days';
    const w = document.createElement('div'); w.className = 'stc-results';
    const combined = document.createElement('div'); combined.className = 'stc-results-combined';
    combined.innerHTML = `
        <div class="stc-results-combined-title">Combined Result &mdash; All ${results.conditionCount} Condition${results.conditionCount > 1 ? 's' : ''} Met</div>
        <div class="stc-result-stats">
            <div class="stc-result-stat"><div class="stc-result-stat-label">Eligible Games</div><div class="stc-result-stat-value">${results.combined.rate}%</div><div class="stc-result-stat-detail">${results.combined.hits} of ${results.combined.eligible} games</div></div>
            <div class="stc-result-stat"><div class="stc-result-stat-label">${recentLabel}</div><div class="stc-result-stat-value">${results.combined.last30Rate}%</div><div class="stc-result-stat-detail">${results.combined.last30Hits} of ${results.combined.last30Eligible} games</div></div>
            <div class="stc-result-stat stc-result-stat-muted"><div class="stc-result-stat-label">Team Games</div><div class="stc-result-stat-value">${results.teamGames.season}</div><div class="stc-result-stat-detail">${results.teamGames.last30} in ${recentLabel.toLowerCase()}</div></div>
        </div>`;
    if (results.combined.dates?.length > 0) {
        const toggle = document.createElement('div'); toggle.className = 'stc-dates-toggle';
        toggle.innerHTML = `<span class="stc-chevron">&#9654;</span> Show ${results.combined.dates.length} qualifying game date${results.combined.dates.length !== 1 ? 's' : ''}`;
        const dl = document.createElement('div'); dl.className = 'stc-dates-list';
        dl.innerHTML = results.combined.dates.map(d => `<span>${d}</span>`).join('');
        toggle.addEventListener('click', () => { const o = dl.classList.toggle('open'); toggle.querySelector('.stc-chevron').classList.toggle('open', o); });
        combined.appendChild(toggle); combined.appendChild(dl);
    }
    w.appendChild(combined);

    if (results.individual?.length > 1) {
        const indiv = document.createElement('div'); indiv.className = 'stc-results-individual';
        const title = document.createElement('div'); title.className = 'stc-results-individual-title';
        title.innerHTML = '<span class="stc-chevron open">&#9654;</span> Individual Condition Breakdowns';
        const body = document.createElement('div'); body.className = 'stc-individual-body';
        const hRow = document.createElement('div'); hRow.className = 'stc-individual-row'; hRow.style.borderBottom = '2px solid var(--stc-border)';
        hRow.innerHTML = `<div class="stc-individual-label" style="font-weight:600;color:var(--stc-text-muted);font-size:11px;">CONDITION</div>
            <div class="stc-individual-values"><div class="stc-individual-season" style="font-weight:600;color:var(--stc-text-muted);font-size:11px;">SEASON</div>
            <div class="stc-individual-last30" style="font-weight:600;color:var(--stc-text-muted);font-size:11px;">${recentLabel.toUpperCase()}</div></div>`;
        body.appendChild(hRow);
        results.individual.forEach(r => {
            const row = document.createElement('div'); row.className = 'stc-individual-row';
            row.innerHTML = `<div class="stc-individual-label"><strong>${r.playerName}</strong> &mdash; ${r.description}</div>
                <div class="stc-individual-values">
                    <div class="stc-individual-season"><div class="stc-rate">${r.seasonRate}%</div><div class="stc-detail">${r.seasonHits} / ${r.seasonEligible}</div></div>
                    <div class="stc-individual-last30"><div class="stc-rate">${r.last30Rate}%</div><div class="stc-detail">${r.last30Hits} / ${r.last30Eligible}</div></div></div>`;
            body.appendChild(row);
        });
        title.addEventListener('click', () => { const v = body.style.display !== 'none'; body.style.display = v ? 'none' : 'block'; title.querySelector('.stc-chevron').classList.toggle('open', !v); });
        indiv.appendChild(title); indiv.appendChild(body); w.appendChild(indiv);
    }
    // [PARLAY ODDS]
    if (group) w.appendChild(renderOddsPanel(group, editable));
    container.appendChild(w);
}

// ============================================================
// [PARLAY ODDS] PRICES PANEL
// ============================================================
// Per leg: the matched line and the best price with its book. Per book: legs covered and the
// legs-multiplied American price; only books posting every priced leg are ranked, best highlighted.
// The multiplied price is never the book's SGP price (books reprice for correlation) and is
// labelled that way everywhere it appears.
const MULTIPLIED_NOTE = "Legs multiplied: the book's SGP price will differ";
function escHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }

function legDescription(cond, adapter) {
    const name = cond.player?.cleanName || cond.player?.displayName || '';
    if (cond.scope === 'dnp') return `<strong>${escHtml(name)}</strong> &mdash; Does Not Play`;
    if (cond.propId === 'none' || !cond.propDef) return `<strong>${escHtml(name)}</strong> &mdash; plays`;
    const scope = cond.scope === 'starts' ? 'Starts · ' : cond.scope === 'off_bench' ? 'Off Bench · ' : '';
    const val = adapter.isBinaryProp(cond.propDef) ? (cond.direction === 'no' ? 'No' : 'Yes') : `${cond.direction === 'lt' ? '&lt;' : '≥'} ${cond.value}`;
    return `<strong>${escHtml(name)}</strong> &mdash; ${scope}${escHtml(cond.propDef.label)} ${val}`;
}

function renderOddsPanel(group, editable) {
    const box = document.createElement('div'); box.className = 'stc-odds';
    const title = document.createElement('div'); title.className = 'stc-odds-title'; title.textContent = 'Prices';
    box.appendChild(title);
    if (group.oddsError || !group.odds) {
        box.insertAdjacentHTML('beforeend', '<div class="stc-odds-empty">Odds are unavailable right now. The hit rate above is unaffected.</div>');
        return box;
    }
    const o = group.odds;

    // Per leg
    const legsEl = document.createElement('div'); legsEl.className = 'stc-odds-legs';
    o.legs.forEach(leg => {
        const row = document.createElement('div'); row.className = `stc-odds-leg stc-odds-${leg.status}`;
        let right = '';
        if (leg.status === 'priced') {
            right = `<div class="stc-odds-line">${escHtml(targetLabel(leg.target))}</div><div class="stc-odds-best">${fmtAmerican(leg.best.odds)} <span>${escHtml(leg.best.book)}</span></div>`;
        } else if (leg.status === 'noline') {
            right = `<div class="stc-odds-line">${escHtml(targetLabel(leg.target))}</div><div class="stc-odds-status">${escHtml(leg.note)}</div>`;
        } else {
            right = `<div class="stc-odds-status">${escHtml(leg.status === 'condition' ? leg.note : leg.status === 'dnp' ? 'Not priced' : 'No market')}</div>`;
        }
        row.innerHTML = `<div class="stc-odds-leg-label">${legDescription(leg.cond, adapterFor(group.sport))}${leg.status === 'priced' && leg.note ? `<div class="stc-odds-note">${escHtml(leg.note)}</div>` : ''}${leg.status === 'dnp' ? `<div class="stc-odds-note">${escHtml(leg.note)}</div>` : ''}</div><div class="stc-odds-leg-right">${right}</div>`;
        if (leg.status === 'noline' && leg.nearest.length) {
            const sw = document.createElement('div'); sw.className = 'stc-odds-swap';
            sw.appendChild(Object.assign(document.createElement('span'), { textContent: 'Posted nearby:' }));
            leg.nearest.forEach(n => {
                const b = document.createElement('button'); b.className = 'stc-odds-swap-btn'; b.textContent = n.label;
                if (editable) {
                    b.title = `Change this leg to ${leg.cond.direction === 'lt' ? '<' : '≥'} ${n.value} and check again`;
                    b.addEventListener('click', () => { leg.cond.value = n.value; renderConditionsPanel(document.getElementById('stc-conditions-section')); onCheckClicked(); });
                } else { b.disabled = true; }
                sw.appendChild(b);
            });
            row.querySelector('.stc-odds-leg-label').appendChild(sw);
        }
        legsEl.appendChild(row);
    });
    box.appendChild(legsEl);

    if (!o.pricedCount) {
        box.insertAdjacentHTML('beforeend', '<div class="stc-odds-empty">No leg has a posted price at any book yet.</div>');
        return box;
    }
    if (o.pricedCount < o.legCount) {
        box.insertAdjacentHTML('beforeend', `<div class="stc-odds-partial">Partial price: ${o.pricedCount} of ${o.legCount} legs priced. Unpriced legs are left out of every price below.</div>`);
    }

    // Per book
    box.appendChild(renderBookTable(o.books, o.pricedCount));
    if (o.mixed != null && o.books.length > 1) {
        box.insertAdjacentHTML('beforeend', `<div class="stc-odds-mixed">Each leg at its best book: <strong>${fmtAmerican(o.mixed)}</strong> <span>(reference only: an SGP has to be placed at one book)</span></div>`);
    }
    box.insertAdjacentHTML('beforeend', `<div class="stc-odds-disclaimer">${escHtml(MULTIPLIED_NOTE)}.</div>`);
    return box;
}

function renderBookTable(books, pricedCount) {
    const t = document.createElement('div'); t.className = 'stc-book-table';
    t.innerHTML = `<div class="stc-book-row stc-book-head"><div>Book</div><div>Legs</div><div>Legs multiplied</div><div></div></div>`;
    const best = books.find(b => b.full);
    books.forEach(b => {
        const r = document.createElement('div'); r.className = `stc-book-row${b === best ? ' best' : ''}${b.full ? '' : ' short'}`;
        const link = b.full && b.link ? `<a class="stc-book-go" href="${escHtml(b.link)}" target="_blank" rel="noopener">Open →</a>` : '';
        r.innerHTML = `<div>${escHtml(b.book)}${b === best ? ' <span class="stc-book-badge">Best</span>' : ''}</div><div>${b.covered}/${pricedCount}</div><div>${b.full ? fmtAmerican(b.price) : '—'}</div><div>${link}</div>`;
        t.appendChild(r);
    });
    if (!best) t.insertAdjacentHTML('beforeend', '<div class="stc-odds-empty">No single book posts every priced leg.</div>');
    return t;
}

// ============================================================
// [MULTI-TEAM SLIP] GROUP BLOCKS
// ============================================================
// The active group renders exactly like the single-team tool (conditions panel + results).
// Every other group collapses to a one-line summary with Edit / Remove, and can expand to
// show its last results read-only.
function slipIsMixed() { return new Set(state.groups.filter(g => g.selectedTeam).map(g => g.sport)).size > 1; }
function groupLabel(g) {
    if (!g.selectedTeam) return 'No team yet';
    const a = adapterFor(g.sport);
    const name = g.label || (a.displayLabel ? a.displayLabel(g.selectedTeam) : (a.teamNames[g.selectedTeam] || g.selectedTeam));
    return slipIsMixed() ? `${a.label} · ${name}` : name;
}
function liveTeamKeys() {
    const adapter = getAdapter();
    return new Set(adapter.usesGameEntries ? adapter.gameEntries(state.games).map(e => e.key) : adapter.extractTeamsPlaying(state.games));
}
// Active sport: the board's own started-game hiding. Other sports: the game time on the group's odds rows.
function groupStarted(g, live) {
    if (!g.selectedTeam) return false;
    if (g.odds?.gameMs && g.odds.gameMs <= Date.now()) return true;
    if (g.sport !== state.activeSport) return false;
    return !(live || liveTeamKeys()).has(g.selectedTeam);
}

function renderGroups() {
    const sec = document.getElementById('stc-groups-section'); if (!sec) return;
    sec.innerHTML = '';
    const multi = state.groups.length > 1;
    const live = liveTeamKeys();
    state.groups.forEach((g, i) => {
        if (i === state.activeGroup) {
            const block = document.createElement('div'); block.className = multi ? 'stc-group stc-group-active' : '';
            const cs = document.createElement('div'); cs.id = 'stc-conditions-section';
            const rs = document.createElement('div'); rs.id = 'stc-results-section';
            block.appendChild(cs); block.appendChild(rs); sec.appendChild(block);
            if (!g.selectedTeam) {
                if (multi) {
                    cs.innerHTML = `<div class="stc-group-pick">Pick a team above for Team ${i + 1} of the slip.</div>`;
                    const cancel = document.createElement('button'); cancel.className = 'stc-btn stc-btn-secondary'; cancel.textContent = 'Cancel';
                    cancel.addEventListener('click', () => removeGroup(i));
                    cs.firstChild.appendChild(cancel);
                }
            } else if (g.roster.length) {
                renderConditionsPanel(cs);
                if (g.results && !g.results.error) renderResults(rs, g.results, g, true);
            }
            return;
        }
        sec.appendChild(renderCollapsedGroup(g, i, groupStarted(g, live)));
    });
}

function renderCollapsedGroup(g, i, started) {
    const block = document.createElement('div'); block.className = `stc-group stc-group-collapsed${started ? ' started' : ''}`;
    const r = g.results && !g.results.error ? g.results : null;
    const price = g.odds?.bestBook ? `${fmtAmerican(g.odds.bestBook.price)} ${g.odds.bestBook.book}` : '';
    const head = document.createElement('div'); head.className = 'stc-group-head';
    head.innerHTML = `<span class="stc-chevron">&#9654;</span><div class="stc-group-name">Team ${i + 1}: ${escHtml(groupLabel(g))}${started ? ' <span class="stc-group-tag">Started</span>' : ''}</div>
        <div class="stc-group-meta">${g.conditions.length} leg${g.conditions.length !== 1 ? 's' : ''}${r ? ` · ${r.combined.rate}% hit` : ' · not checked'}${price ? ` · ${escHtml(price)}` : ''}</div>`;
    const btns = document.createElement('div'); btns.className = 'stc-group-btns';
    const edit = document.createElement('button'); edit.className = 'stc-btn stc-btn-secondary stc-btn-sm'; edit.textContent = 'Edit';
    edit.addEventListener('click', e => { e.stopPropagation(); activateGroup(i); });
    const rm = document.createElement('button'); rm.className = 'stc-btn stc-btn-secondary stc-btn-sm'; rm.textContent = 'Remove';
    rm.addEventListener('click', e => { e.stopPropagation(); removeGroup(i); });
    btns.appendChild(edit); btns.appendChild(rm); head.appendChild(btns);
    block.appendChild(head);
    const body = document.createElement('div'); body.className = 'stc-group-body';
    if (r) renderResults(body, r, g, false); else body.innerHTML = '<div class="stc-odds-empty">Not checked yet. Edit this team and press Check.</div>';
    head.addEventListener('click', () => { const o = body.classList.toggle('open'); head.querySelector('.stc-chevron').classList.toggle('open', o); });
    block.appendChild(body);
    return block;
}

function onAddTeamClicked() {
    if (state.groups.length >= MAX_GROUPS || slipLegCount() >= MAX_SLIP_LEGS) return;
    state.groups.push(newGroup(state.activeSport));
    state.activeGroup = state.groups.length - 1;
    const ts = document.getElementById('stc-team-section');
    renderTeamSelector(ts);
    renderGroups(); renderSlipSummary();
    if (ts.scrollIntoView) ts.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function activateGroup(i) {
    // Leaving an empty, team-less group drops it.
    const cur = state.groups[state.activeGroup];
    if (cur && !cur.selectedTeam && state.groups.length > 1 && i !== state.activeGroup) {
        state.groups.splice(state.activeGroup, 1);
        if (i > state.activeGroup) i--;
    }
    state.activeGroup = Math.max(0, Math.min(i, state.groups.length - 1));
    const target = state.groups[state.activeGroup];
    if (target && target.sport !== state.activeSport) {
        // [CROSS-SPORT SLIP] editing another sport's team loads that sport's board
        const root = document.getElementById('stc-root');
        root.querySelectorAll('.stc-sport-tab').forEach(t => t.classList.toggle('active', t.dataset.sport === target.sport));
        switchSport(target.sport);
        return;
    }
    renderTeamSelector(document.getElementById('stc-team-section'));
    renderGroups(); renderSlipSummary();
}

function removeGroup(i) {
    const wasBrowsing = !state.groups[state.activeGroup];
    state.groups.splice(i, 1);
    if (!state.groups.length) state.groups.push(newGroup());
    if (wasBrowsing) {
        // a full slip was being browsed on another sport: the freed slot opens for this sport
        state.groups.push(newGroup(state.activeSport));
        state.activeGroup = state.groups.length - 1;
    } else {
        if (i < state.activeGroup) state.activeGroup--;
        state.activeGroup = Math.max(0, Math.min(state.activeGroup, state.groups.length - 1));
        const g = state.groups[state.activeGroup];
        if (g && g.selectedTeam && g.sport !== state.activeSport) { activateGroup(state.activeGroup); return; }
    }
    renderTeamSelector(document.getElementById('stc-team-section'));
    renderGroups(); renderSlipSummary();
}

// ============================================================
// [MULTI-TEAM SLIP] SLIP SUMMARY
// ============================================================
// Per group: its own SGP hit rate (season + recent), best book and multiplied price.
// Slip, one book: multiplied price at the best book covering every live group's priced legs.
// Slip, historical estimate: product of the groups' hit rates — an estimate, never a measured rate
// (different teams play on different dates, so there is no shared pool of games to intersect).
// A group whose game has started is greyed out and left out of both slip numbers.
function renderSlipSummary() {
    const sec = document.getElementById('stc-slip-section'); if (!sec) return;
    sec.innerHTML = '';
    const groups = state.groups.filter(g => g.selectedTeam);
    if (groups.length < 2) return;
    const recents = [...new Set(groups.map(g => adapterFor(g.sport).recentLabel || 'Last 30 Days'))];
    const recentLabel = recents.length === 1 ? recents[0] : 'Recent';
    const live = liveTeamKeys();
    const sports = [...new Set(groups.map(g => adapterFor(g.sport).label))];

    const box = document.createElement('div'); box.className = 'stc-slip';
    box.innerHTML = `<div class="stc-slip-title">Slip &mdash; ${groups.length} Teams${sports.length > 1 ? ` · ${escHtml(sports.join(' + '))}` : ''}</div>`;
    const tbl = document.createElement('div'); tbl.className = 'stc-slip-table';
    tbl.innerHTML = `<div class="stc-slip-row stc-slip-head"><div>Team</div><div>Season</div><div>${escHtml(recentLabel)}</div><div>Best book</div></div>`;
    const included = [];
    groups.forEach(g => {
        const i = state.groups.indexOf(g);
        const started = groupStarted(g, live);
        const r = g.results && !g.results.error ? g.results : null;
        const bb = g.odds?.bestBook;
        if (!started && r) included.push(g);
        const row = document.createElement('div'); row.className = `stc-slip-row${started ? ' started' : ''}`;
        row.innerHTML = `<div>Team ${i + 1}: ${escHtml(groupLabel(g))}${started ? ' <span class="stc-group-tag">Started</span>' : ''}</div>
            <div>${r ? `${r.combined.rate}%<span>${r.combined.hits}/${r.combined.eligible}</span>` : '—'}</div>
            <div>${r ? `${r.combined.last30Rate}%<span>${r.combined.last30Hits}/${r.combined.last30Eligible}${recents.length > 1 ? ' · ' + escHtml((adapterFor(g.sport).recentLabel || 'Last 30 Days').toLowerCase()) : ''}</span>` : '—'}</div>
            <div>${bb ? `${fmtAmerican(bb.price)}<span>${escHtml(bb.book)}</span>` : (r ? '—' : 'Not checked')}</div>`;
        tbl.appendChild(row);
    });
    box.appendChild(tbl);

    const unchecked = groups.filter(g => !(g.results && !g.results.error) && !groupStarted(g, live)).length;
    if (unchecked) box.insertAdjacentHTML('beforeend', `<div class="stc-odds-partial">${unchecked} team${unchecked > 1 ? 's are' : ' is'} not checked yet and ${unchecked > 1 ? 'are' : 'is'} left out of the slip numbers.</div>`);

    if (included.length >= 1) {
        // Historical estimate (product of rates), never shown as a measured hit rate.
        const prod = key => included.reduce((p, g) => p * (Number(g.results.combined[key]) || 0) / 100, 1) * 100;
        const fmtPct = v => v >= 10 ? v.toFixed(1) + '%' : v >= 1 ? v.toFixed(2) + '%' : v >= 0.01 ? v.toFixed(3) + '%' : v > 0 ? `1 in ${Math.round(100 / v).toLocaleString()}` : '0%';
        const est = document.createElement('div'); est.className = 'stc-result-stats stc-slip-stats';
        est.innerHTML = `
            <div class="stc-result-stat"><div class="stc-result-stat-label">Historical estimate · season</div><div class="stc-result-stat-value">${fmtPct(prod('rate'))}</div><div class="stc-result-stat-detail">Product of ${included.length} team hit rates</div></div>
            <div class="stc-result-stat"><div class="stc-result-stat-label">Historical estimate · ${escHtml(recentLabel.toLowerCase())}</div><div class="stc-result-stat-value">${fmtPct(prod('last30Rate'))}</div><div class="stc-result-stat-detail">An estimate, not a measured rate</div></div>`;
        // Slip at one book: every included group's legs pooled, ranked like a single group.
        const legs = included.flatMap(g => (g.odds ? g.odds.legs : []));
        const slip = legs.length ? summarizeLegs(legs) : null;
        const bb = slip?.bestBook;
        est.insertAdjacentHTML('beforeend', `<div class="stc-result-stat"><div class="stc-result-stat-label">Slip at one book</div><div class="stc-result-stat-value">${bb ? fmtAmerican(bb.price) : '—'}</div><div class="stc-result-stat-detail">${bb ? escHtml(bb.book) + (slip.pricedCount < slip.legCount ? ` · ${slip.pricedCount} of ${slip.legCount} legs priced` : '') : 'No single book posts every priced leg'}</div></div>`);
        box.appendChild(est);
        if (slip && slip.books.length) {
            const det = document.createElement('div'); det.className = 'stc-dates-toggle';
            det.innerHTML = '<span class="stc-chevron">&#9654;</span> Every book for the whole slip';
            const tb = renderBookTable(slip.books, slip.pricedCount); tb.style.display = 'none';
            det.addEventListener('click', () => { const o = tb.style.display === 'none'; tb.style.display = o ? '' : 'none'; det.querySelector('.stc-chevron').classList.toggle('open', o); });
            box.appendChild(det); box.appendChild(tb);
        }
        // Two groups from the same game: books price those legs as one SGP.
        const seen = new Map(); let sameGame = false;
        included.forEach(g => (g.odds?.matchups || []).forEach(m => { if (seen.has(m) && seen.get(m) !== g) sameGame = true; seen.set(m, g); }));
        if (sameGame) box.insertAdjacentHTML('beforeend', '<div class="stc-odds-partial">Two teams in this slip play each other. Books will price their legs together as one same-game parlay, and their hit rates were measured separately.</div>');
    }
    box.insertAdjacentHTML('beforeend', `<div class="stc-odds-disclaimer">${escHtml(MULTIPLIED_NOTE)}. Hit rates are never merged across teams.</div>`);
    sec.appendChild(box);
}

// ============================================================
// DEBUG
// ============================================================
window.stcDebug = {
    getState: () => state,
    getRoster: () => state.roster,
    getConditions: () => state.conditions,
    getResults: () => state.results,
    getActiveSport: () => state.activeSport,
    getSportVisibility: () => SPORT_VISIBILITY,
};
