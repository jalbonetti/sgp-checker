// main.js - Same Game Parlay Builder (Multi-Sport)
// Supports NBA, WNBA, NHL, MLB, NFL and NCAAF with backtests, plus Soccer, NCAAM and NCAAW priced only.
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
// [ODDS-ONLY 2026-12-15] Soccer / NCAAM / NCAAW: prices + EV only (no game logs to backtest)
import { makeOddsOnlyAdapter } from './oddsOnly/adapter.js';

// [PARLAY BUILDER] prices from the live <Sport>PlayerPropOdds / <Sport>GameOdds tables
import { BOOK_ORDER, NO_LINK_BOOKS, fetchPropOdds, fetchGameOdds, pricePropLeg, priceLineLeg, gameLineOptions,
    summarizePricings, targetLabel, lineLabel, fmtAmerican } from './services/oddsService.js';

// ============================================================
// STATE
// ============================================================
// Sport-specific working state. The builder keeps several sports loaded at once: each sport's
// fields are snapshotted into sportCtx after loading, and swapped back in (useSport) before any
// adapter call. Adapter calls run one at a time through a queue (inSport), so an adapter that
// awaits mid-call never reads another sport's fields.
const state = {
    activeSport: null,   // the sport whose fields are currently swapped in
    games: [],
    nameMap: null,       // alias/name map (sport-specific)
    reverseNameMap: null, // reverse lookup
    mlbLineups: [],      // MLB: cached lineups (sliced per team + game leg in fetchRoster)
    wnbaMatchupPlayers: [], // WNBA: slate + rosters in one table, cached once per load
    nbaMatchupPlayers: [],  // NBA: same pattern (BasketMatchupsPlayers)
    footballPlayers: [], // NFL/NCAAF: matchups-player rows, cached once per load  [FOOTBALL EDIT 2/6]
    roster: [],          // football runCheck reads the team's roster names from here
    oddsGames: [],       // odds-only sports: distinct { matchup, stamp, league } from <Sport>GameOdds
    openGroups: null,
};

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
const SOCCER_ADAPTER = makeOddsOnlyAdapter('soccer', state);
const NCAAM_ADAPTER = makeOddsOnlyAdapter('ncaam', state);
const NCAAW_ADAPTER = makeOddsOnlyAdapter('ncaaw', state);

function getAdapter() { return adapterFor(state.activeSport); }
function adapterFor(sport) {
    return sport === 'nhl' ? NHL_ADAPTER
         : sport === 'mlb' ? MLB_ADAPTER
         : sport === 'wnba' ? WNBA_ADAPTER
         : sport === 'nfl' ? NFL_ADAPTER
         : sport === 'ncaaf' ? NCAAF_ADAPTER
         : sport === 'soccer' ? SOCCER_ADAPTER
         : sport === 'ncaam' ? NCAAM_ADAPTER
         : sport === 'ncaaw' ? NCAAW_ADAPTER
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
// PARLAY BUILDER (2026-12-11 rebuild)
// ============================================================
// A slip holds up to 20 legs from any games in any visible sport. "Add Leg" walks
// sport -> game -> bet (a player prop with the checker's conditions, or a posted game line).
// Legs from the same game are grouped into an SGP automatically. "Build" then:
//   - backtests every SGP against the game logs, one hit rate per team (a game's two teams
//     are never merged: their logs only overlap on head-to-head dates);
//   - prices every leg at the ticked books (one filtered read per sport per table);
//   - shows each SGP's and the whole slip's legs-multiplied price per book, plus EV % per leg.
// Game lines get prices and EV but no hit rate. A sport with no games left is blanked out, and
// started games drop out of the picker and out of a Build.

const MAX_LEGS = 20;
const MAX_GAMES = 20;
const MAX_LEGS_PER_TEAM = CONFIG.MAX_CONDITIONS;   // the engines' per-team condition limit (10)
const BOOKS_KEY = 'sgpBuilder.books.v1';

const slip = {
    legs: [],          // see makePropLeg / makeLineLeg
    books: loadBooks(),
    build: null,       // last Build: { stale, games: [...], summary, errors }
    picker: null,      // open Add Leg panel: { step, sport, game, tab, teamSide, draft, editId, lineRows, lineState }
    building: false,
};

const sportCtx = {};            // sport -> { status: 'loading'|'ready'|'error', data, promise }
const rosterCache = new Map();  // sport|teamKey -> Promise<roster>
const SPORT_FIELDS = ['games', 'nameMap', 'reverseNameMap', 'mlbLineups', 'wnbaMatchupPlayers', 'nbaMatchupPlayers', 'footballPlayers', 'oddsGames'];
const FIELD_DEFAULTS = { games: [], nameMap: null, reverseNameMap: null, mlbLineups: [], wnbaMatchupPlayers: [], nbaMatchupPlayers: [], footballPlayers: [], oddsGames: [] };

function escHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
function fmtEv(v) { return v == null ? '' : `${v > 0 ? '+' : ''}${(+v).toFixed(1)}%`; }

function loadBooks() {
    try { const v = JSON.parse(localStorage.getItem(BOOKS_KEY) || 'null'); if (Array.isArray(v)) { const b = v.filter(x => BOOK_ORDER.includes(x)); if (b.length) return b; } } catch (e) { /* private mode */ }
    return BOOK_ORDER.slice();
}
function saveBooks() { try { localStorage.setItem(BOOKS_KEY, JSON.stringify(slip.books)); } catch (e) { /* ignore */ } }

// ------------------------------------------------------------
// Sport contexts + the adapter queue
// ------------------------------------------------------------
let adapterChain = Promise.resolve();
function useSport(sport) {
    state.activeSport = sport;
    const d = sportCtx[sport]?.data;
    SPORT_FIELDS.forEach(f => { state[f] = d ? d[f] : (Array.isArray(FIELD_DEFAULTS[f]) ? [] : FIELD_DEFAULTS[f]); });
}
/** Run fn(adapter) with this sport's fields swapped in, after every earlier adapter call finished. */
function inSport(sport, fn) {
    const p = adapterChain.then(() => { useSport(sport); return fn(adapterFor(sport)); });
    adapterChain = p.catch(() => {});
    return p;
}
function loadSport(sport) {
    if (sportCtx[sport]?.promise) return sportCtx[sport].promise;
    const ctx = sportCtx[sport] = { status: 'loading', data: null };
    ctx.promise = inSport(sport, async a => {
        await a.loadInitialData();
        const data = {}; SPORT_FIELDS.forEach(f => { data[f] = state[f]; });
        ctx.data = data; ctx.status = 'ready';
    }).catch(e => { console.error(`Load ${sport} failed:`, e); ctx.status = 'error'; });
    return ctx.promise;
}
function rosterFor(sport, teamKey) {
    const k = `${sport}|${teamKey}`;
    if (!rosterCache.has(k)) {
        const p = inSport(sport, a => a.fetchRoster(teamKey));
        p.catch(() => rosterCache.delete(k));
        rosterCache.set(k, p);
    }
    return rosterCache.get(k);
}

// ------------------------------------------------------------
// Games per sport (pure: reads the sport's snapshot, never the swapped-in state)
// ------------------------------------------------------------
function startedOf(stamp, ms) { return ms != null ? ms <= Date.now() : hasStarted(stamp); }
function dayOf(stamp) {
    const m = String(stamp || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!m) return '';
    const d = new Date(+m[3], +m[1] - 1, +m[2]);
    return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${+m[1]}/${+m[2]}`;
}
function clockOf(stamp) { const m = String(stamp || '').match(/(\d{1,2}:\d{2}\s*[AP]M)/i); return m ? `${m[1]} ET` : ''; }

function gamesFor(sport) {
    const d = sportCtx[sport]?.data; if (!d) return [];
    const a = adapterFor(sport);
    const out = new Map();
    const add = (awayKey, awayCode, awayName, homeKey, homeCode, homeName, stamp, extra) => {
        const ms = stampToMs(stamp);
        if (startedOf(stamp, ms)) return;
        const id = `${sport}|${awayKey}@${homeKey}|${String(stamp || '').trim()}`;
        if (out.has(id)) return;
        out.set(id, {
            id, sport, startMs: ms, stamp: String(stamp || '').trim(), time: clockOf(stamp), day: dayOf(stamp),
            away: { key: awayKey, code: awayCode, name: awayName || awayCode },
            home: { key: homeKey, code: homeCode, name: homeName || homeCode },
            ...(extra || {}),
        });
    };
    if (a.oddsOnly) {   // "Away @ Home" full names straight from the game-lines table; soccer tags the league
        (d.oddsGames || []).forEach(r => {
            const i = r.matchup.lastIndexOf(' @ ');
            if (i < 0) return;
            const aw = r.matchup.slice(0, i).trim(), hm = r.matchup.slice(i + 3).trim();
            if (!aw || !hm) return;
            add(aw, '', aw, hm, '', hm, r.stamp, { matchup: r.matchup, ...(r.league ? { tag: r.league } : {}) });
        });
    } else if (sport === 'nba' || sport === 'wnba') {
        const rows = sport === 'nba' ? d.nbaMatchupPlayers : d.wnbaMatchupPlayers;
        const code = sport === 'nba' ? nbaCode : (x => String(x || '').trim());
        (rows || []).forEach(r => {
            const [pair, stamp = ''] = String(r['Matchup ID'] || '').split('|');
            const [aw, hm] = String(pair || '').split('@').map(code);
            if (!a.teamNames[aw] || !a.teamNames[hm]) return;
            add(aw, aw, a.teamNames[aw], hm, hm, a.teamNames[hm], stamp);
        });
    } else if (sport === 'nhl') {
        (d.games || []).forEach(g => {
            const team = String(g['Team'] || '').trim(), opp = String(g['Opponent'] || '').trim();
            if (!a.teamNames[team] || !a.teamNames[opp]) return;
            const home = String(g['Home/Away'] || '') === 'Home';
            const [aw, hm] = home ? [opp, team] : [team, opp];
            add(aw, aw, a.teamNames[aw], hm, hm, a.teamNames[hm], g['Game Time']);
        });
    } else if (sport === 'mlb') {
        const entries = a.gameEntries(d.games || []);
        (d.games || []).forEach(g => {
            const matchup = String(g['Matchup'] || '');
            if (hasStarted(g['Gametime'])) return;
            const found = Object.entries(MLB_TEAM_FULL_NAMES).map(([c, full]) => ({ c, full, i: matchup.indexOf(full) }))
                .filter(x => x.i >= 0).sort((x, y) => x.i - y.i);
            if (found.length !== 2) return;
            const gn = mlbGameNumOf(matchup);
            const keyOf = c => (entries.find(e => e.code === c && e.gameNum === gn) || entries.find(e => e.code === c && e.gameNum == null) || entries.find(e => e.code === c) || {}).key || c;
            add(keyOf(found[0].c), found[0].c, found[0].full, keyOf(found[1].c), found[1].c, found[1].full, g['Gametime'], gn ? { tag: `Game ${gn}` } : null);
        });
    } else {   // nfl / ncaaf
        (d.games || []).forEach(g => {
            const codes = String(g['Matchup ID'] || '').split('|')[0].split('@').map(x => x.trim());
            if (codes.length !== 2 || !codes[0] || !codes[1]) return;
            add(codes[0], codes[0], a.teamNames[codes[0]], codes[1], codes[1], a.teamNames[codes[1]], g['Gametime']);
        });
    }
    return [...out.values()].sort((x, y) => (x.startMs ?? Infinity) - (y.startMs ?? Infinity) || (clockToMinutes(x.stamp) ?? 0) - (clockToMinutes(y.stamp) ?? 0) || x.home.name.localeCompare(y.home.name));
}
function gameStarted(g) { return startedOf(g.stamp, g.startMs); }
function gameTitle(g, withSport) {
    return `${withSport ? adapterFor(g.sport).label + ' · ' : ''}${g.away.name} @ ${g.home.name}${g.tag ? ` (${g.tag})` : ''}`;
}
function gameWhen(g) { return [g.day, g.time].filter(Boolean).join(' · '); }

// ------------------------------------------------------------
// Legs
// ------------------------------------------------------------
function newId() { return Date.now() + Math.random(); }
function makePropLeg(game, teamSide, d) {
    return { id: newId(), kind: 'prop', sport: game.sport, game, teamSide, teamKey: game[teamSide].key,
        player: d.player, scope: d.scope, propId: d.propId, propDef: d.propDef, direction: d.direction, value: d.value };
}
function makeLineLeg(game, o) {
    return { id: newId(), kind: 'line', sport: game.sport, game, market: o.market, side: o.side, line: o.line };
}
function slipGames() {
    const map = new Map();
    slip.legs.forEach(l => { if (!map.has(l.game.id)) map.set(l.game.id, { game: l.game, legs: [] }); map.get(l.game.id).legs.push(l); });
    return [...map.values()];
}
function teamLegs(game, teamSide, excludeId) { return slip.legs.filter(l => l.kind === 'prop' && l.game.id === game.id && l.teamSide === teamSide && l.id !== excludeId); }
function canAddLeg() { return slip.legs.length < MAX_LEGS; }
function canAddGame(game) { return slipGames().some(g => g.game.id === game.id) || slipGames().length < MAX_GAMES; }

function legText(l) {
    if (l.kind === 'line') return `<strong>${escHtml(lineLabel(l))}</strong> <span class="stc-leg-market">${escHtml(l.market)}</span>`;
    const a = adapterFor(l.sport);
    const name = escHtml(l.player?.cleanName || l.player?.displayName || '');
    if (l.scope === 'dnp') return `<strong>${name}</strong> &mdash; Does Not Play`;
    if (l.propId === 'none' || !l.propDef) return `<strong>${name}</strong> &mdash; plays`;
    const scope = l.scope === 'starts' ? 'Starts · ' : l.scope === 'off_bench' ? 'Off Bench · ' : '';
    const val = a.isBinaryProp(l.propDef) ? (l.direction === 'no' ? 'No' : 'Yes') : `${l.direction === 'lt' ? '&lt;' : '≥'} ${escHtml(l.value)}`;
    return `<strong>${name}</strong> &mdash; ${scope}${escHtml(l.propDef.label)} ${val}`;
}
function markStale() { if (slip.build) slip.build.stale = true; }

// ============================================================
// INIT
// ============================================================
async function bootSGP() {
    injectStyles();
    const root = document.getElementById('stc-root'); if (!root) return;
    const visible = getVisibleSports();
    if (!visible.length) { root.innerHTML = '<div class="stc-error">No sports are currently enabled.</div>'; return; }
    renderApp(root);
    // Load every visible sport's slate in the background (one at a time), so the picker can
    // blank out sports whose games have all started.
    visible.forEach(s => loadSport(s).then(() => { if (slip.picker && slip.picker.step === 'sport') renderPicker(); renderSlip(); }));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootSGP);
else bootSGP();

function renderApp(root) {
    root.innerHTML = '';
    root.appendChild(el('div', 'stc-header', `<h1 class="stc-title">Parlay <span class="stc-title-accent">Builder</span></h1>
        <p class="stc-subtitle">Build a parlay from any game, backtest every same-game group against real game logs, and compare the price at every book</p>`));
    root.appendChild(Object.assign(el('div', 'stc-toolbar'), { id: 'stc-toolbar' }));
    root.appendChild(Object.assign(el('div'), { id: 'stc-slip' }));
    root.appendChild(Object.assign(el('div'), { id: 'stc-picker' }));
    root.appendChild(Object.assign(el('div'), { id: 'stc-build' }));
    renderToolbar(); renderSlip(); renderPicker(); renderBuild();
}

// ============================================================
// TOOLBAR — book filter
// ============================================================
function renderToolbar() {
    const t = document.getElementById('stc-toolbar'); if (!t) return;
    const open = t.dataset.open === '1';
    t.innerHTML = '';
    const n = slip.books.length;
    const btn = el('button', 'stc-books-btn', `Books: <strong>${n === BOOK_ORDER.length ? 'All' : n}</strong> <span class="stc-chevron${open ? ' open' : ''}">&#9654;</span>`);
    btn.title = 'Only these books are searched for prices';
    btn.addEventListener('click', () => { t.dataset.open = open ? '0' : '1'; renderToolbar(); });
    t.appendChild(btn);
    if (n < BOOK_ORDER.length) t.appendChild(el('span', 'stc-books-summary', escHtml(slip.books.join(', '))));
    if (!open) return;
    const panel = el('div', 'stc-books-panel');
    BOOK_ORDER.forEach(b => {
        const on = slip.books.includes(b);
        const chip = el('button', `stc-chip${on ? ' on' : ''}`, `${escHtml(b)}${NO_LINK_BOOKS.includes(b) ? '<span class="stc-chip-s">no links</span>' : ''}`);
        chip.addEventListener('click', () => {
            if (on && slip.books.length === 1) return;   // keep at least one
            slip.books = on ? slip.books.filter(x => x !== b) : BOOK_ORDER.filter(x => x === b || slip.books.includes(x));
            saveBooks(); markStale(); renderToolbar(); renderBuild();
        });
        panel.appendChild(chip);
    });
    const all = el('button', 'stc-chip stc-chip-all', 'All');
    all.addEventListener('click', () => { slip.books = BOOK_ORDER.slice(); saveBooks(); markStale(); renderToolbar(); renderBuild(); });
    panel.appendChild(all);
    t.appendChild(panel);
}

// ============================================================
// SLIP
// ============================================================
function renderSlip() {
    const c = document.getElementById('stc-slip'); if (!c) return;
    c.innerHTML = '';
    const groups = slipGames();
    const box = el('div', 'stc-slipbox');
    const sports = [...new Set(slip.legs.map(l => adapterFor(l.sport).label))];
    box.appendChild(el('div', 'stc-slipbox-head', `<div class="stc-conditions-title">Your Slip</div>
        <div class="stc-conditions-count">${slip.legs.length} / ${MAX_LEGS} legs · ${groups.length} game${groups.length !== 1 ? 's' : ''}${sports.length ? ' · ' + escHtml(sports.join(' + ')) : ''}</div>`));
    if (!groups.length) box.appendChild(el('div', 'stc-empty', 'Your slip is empty. Add a leg to start: pick a sport, then a game, then a player prop or a game line.'));
    const mixed = sports.length > 1;
    groups.forEach(({ game, legs }) => {
        const started = gameStarted(game);
        const gb = el('div', `stc-game${started ? ' started' : ''}`);
        const bets = legs.filter(l => l.kind === 'line' || (l.propId !== 'none' && l.scope !== 'dnp')).length;
        const badge = legs.length > 1 ? `<span class="stc-badge">SGP · ${legs.length} legs</span>` : '<span class="stc-badge stc-badge-muted">Single</span>';
        gb.appendChild(el('div', 'stc-game-head', `<div class="stc-game-title">${escHtml(gameTitle(game, mixed))}</div><div class="stc-game-when">${escHtml(gameWhen(game))}${started ? ' <span class="stc-group-tag">Started</span>' : ''}</div>${badge}`));
        legs.forEach(l => {
            const row = el('div', 'stc-leg');
            const team = l.kind === 'prop' ? `<span class="stc-leg-team">${escHtml(adapterFor(l.sport).oddsOnly && !(adapterFor(l.sport).hasLogs && l.player && l.player.side) ? 'Prop' : (game[l.teamSide].code || game[l.teamSide].name))}</span>` : '<span class="stc-leg-team stc-leg-team-line">Line</span>';
            row.appendChild(el('div', 'stc-leg-text', `${team}${legText(l)}`));
            const acts = el('div', 'stc-leg-acts');
            if (!started) {
                const ed = el('button', 'stc-btn stc-btn-secondary stc-btn-sm', 'Edit');
                ed.addEventListener('click', () => openEdit(l));
                acts.appendChild(ed);
            }
            const rm = el('button', 'stc-btn-remove', '&#x2715;'); rm.title = 'Remove';
            rm.addEventListener('click', () => { slip.legs = slip.legs.filter(x => x.id !== l.id); markStale(); renderSlip(); renderBuild(); if (slip.picker) renderPicker(); });
            acts.appendChild(rm);
            row.appendChild(acts);
            gb.appendChild(row);
        });
        if (started) gb.appendChild(el('div', 'stc-odds-note', 'This game has started. Its legs are left out of a Build.'));
        else if (!bets) gb.appendChild(el('div', 'stc-odds-note', 'Conditions only: nothing here is a bet.'));
        box.appendChild(gb);
    });
    const actions = el('div', 'stc-actions');
    const add = el('button', 'stc-btn stc-btn-add-leg', '+ Add Leg');
    add.disabled = !canAddLeg();
    add.title = canAddLeg() ? 'Pick a sport, a game, then a bet' : `The slip holds ${MAX_LEGS} legs`;
    add.addEventListener('click', () => openPicker());
    actions.appendChild(add);
    const build = el('button', 'stc-btn stc-btn-primary', slip.building ? 'Building...' : 'Build');
    build.id = 'stc-build-btn';
    build.disabled = slip.building || !slip.legs.some(l => !gameStarted(l.game));
    build.addEventListener('click', onBuild);
    actions.appendChild(build);
    if (slip.legs.length) {
        const clr = el('button', 'stc-btn stc-btn-secondary', 'Clear');
        clr.addEventListener('click', () => { slip.legs = []; slip.build = null; renderSlip(); renderBuild(); if (slip.picker) renderPicker(); });
        actions.appendChild(clr);
    }
    box.appendChild(actions);
    c.appendChild(box);
}

// ============================================================
// ADD LEG PICKER: sport -> game -> bet
// ============================================================
function openPicker() {
    if (!canAddLeg()) return;
    slip.picker = { step: 'sport' };
    renderPicker();
    const p = document.getElementById('stc-picker'); if (p && p.scrollIntoView) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function closePicker() { slip.picker = null; renderPicker(); }
function openEdit(l) {
    slip.picker = { step: 'bet', sport: l.sport, game: l.game, tab: l.kind === 'line' ? 'line' : 'prop', teamSide: l.teamSide || 'away', editId: l.id,
        draft: l.kind === 'prop' ? { player: l.player, scope: l.scope, propId: l.propId, propDef: l.propDef, direction: l.direction, value: l.value } : null };
    renderPicker();
    const p = document.getElementById('stc-picker'); if (p && p.scrollIntoView) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderPicker() {
    const c = document.getElementById('stc-picker'); if (!c) return;
    c.innerHTML = '';
    const pk = slip.picker; if (!pk) return;
    const box = el('div', 'stc-picker');
    const head = el('div', 'stc-picker-head');
    const crumbs = [];
    if (pk.sport) crumbs.push(adapterFor(pk.sport).label);
    if (pk.game) crumbs.push(`${pk.game.away.name} @ ${pk.game.home.name}`);
    head.appendChild(el('div', 'stc-conditions-title', pk.editId ? 'Edit Leg' : `Add Leg${crumbs.length ? ' &mdash; ' + escHtml(crumbs.join(' · ')) : ''}`));
    const x = el('button', 'stc-btn-remove', '&#x2715;'); x.title = 'Close'; x.addEventListener('click', closePicker);
    head.appendChild(x);
    box.appendChild(head);
    const body = el('div', 'stc-picker-body');
    box.appendChild(body);
    c.appendChild(box);
    if (pk.step === 'sport') renderSportStep(body);
    else if (pk.step === 'game') renderGameStep(body);
    else renderBetStep(body);
}

function backLink(label, fn) { const b = el('button', 'stc-back', `&#8592; ${escHtml(label)}`); b.addEventListener('click', fn); return b; }

function renderSportStep(body) {
    body.appendChild(el('div', 'stc-section-label', 'Sport'));
    const grid = el('div', 'stc-team-grid stc-sport-grid');
    getVisibleSports().forEach(s => {
        const ctx = sportCtx[s];
        const games = ctx?.status === 'ready' ? gamesFor(s) : [];
        const b = el('button', 'stc-team-btn stc-sport-btn');
        const sub = !ctx || ctx.status === 'loading' ? 'Loading…' : ctx.status === 'error' ? 'Unavailable' : games.length ? `${games.length} game${games.length !== 1 ? 's' : ''}` : 'No games left';
        b.innerHTML = `${escHtml(SPORT_LABELS[s] || s.toUpperCase())}<span class="stc-sub">${sub}</span>`;
        if (!games.length) b.classList.add('disabled');
        else b.addEventListener('click', () => { slip.picker = { step: 'game', sport: s }; renderPicker(); });
        grid.appendChild(b);
    });
    body.appendChild(grid);
}

function renderGameStep(body) {
    const pk = slip.picker;
    body.appendChild(backLink('Sports', () => { slip.picker = { step: 'sport' }; renderPicker(); }));
    const games = gamesFor(pk.sport);
    if (!games.length) { body.appendChild(el('div', 'stc-no-games', 'No games left today.')); return; }
    const inSlip = new Set(slipGames().map(g => g.game.id));
    const days = new Map();
    games.forEach(g => { const d = g.day || ''; if (!days.has(d)) days.set(d, []); days.get(d).push(g); });
    const multiDay = [...days.keys()].filter(Boolean).length > 1;
    days.forEach((list, d) => {
        body.appendChild(el('div', 'stc-section-label stc-day-label', multiDay || d ? escHtml(d || 'Upcoming') : 'Game'));
        const grid = el('div', 'stc-game-grid');
        list.forEach(g => {
            const b = el('button', 'stc-team-btn stc-game-btn', `<span>${escHtml(g.away.name)} @ ${escHtml(g.home.name)}${g.tag ? ` (${escHtml(g.tag)})` : ''}</span><span class="stc-sub">${escHtml(g.time || '')}${inSlip.has(g.id) ? ' · in slip' : ''}</span>`);
            if (inSlip.has(g.id)) b.classList.add('in-slip-game');
            if (!canAddGame(g)) { b.classList.add('disabled'); b.title = `The slip holds ${MAX_GAMES} games`; }
            else b.addEventListener('click', () => { const oa = adapterFor(pk.sport); slip.picker = { step: 'bet', sport: pk.sport, game: g, tab: oa.noProps ? 'line' : 'prop', teamSide: oa.oddsOnly ? 'home' : 'away' }; renderPicker(); });
            grid.appendChild(b);
        });
        body.appendChild(grid);
    });
}

function renderBetStep(body) {
    const pk = slip.picker;
    if (!pk.editId) body.appendChild(backLink('Games', () => { slip.picker = { step: 'game', sport: pk.sport }; renderPicker(); }));
    body.appendChild(el('div', 'stc-picker-game', `${escHtml(gameTitle(pk.game))} <span>${escHtml(gameWhen(pk.game))}</span>`));
    if (adapterFor(pk.sport).noProps) pk.tab = 'line';   // NCAAW: no player-prop table
    if (!pk.editId && !adapterFor(pk.sport).noProps) {
        const tabs = el('div', 'stc-sport-tabs stc-bet-tabs');
        [['prop', 'Player Prop'], ['line', 'Game Line']].forEach(([id, label]) => {
            const t = el('button', `stc-sport-tab${pk.tab === id ? ' active' : ''}`, label);
            t.addEventListener('click', () => { pk.tab = id; renderPicker(); });
            tabs.appendChild(t);
        });
        body.appendChild(tabs);
    }
    if (pk.tab === 'line') renderLineForm(body); else renderPropForm(body);
}

// ---- Player prop form ----
function renderPropForm(body) {
    const pk = slip.picker, g = pk.game, a = adapterFor(pk.sport);
    if (a.oddsOnly) pk.teamSide = 'home';   // odds tables carry no player team: one player list per game
    if (!pk.editId && !a.oddsOnly) {
        const tt = el('div', 'stc-team-toggle');
        ['away', 'home'].forEach(side => {
            const b = el('button', `stc-team-btn${pk.teamSide === side ? ' active' : ''}`, escHtml(g[side].name));
            b.addEventListener('click', () => { if (pk.teamSide !== side) { pk.teamSide = side; pk.draft = null; renderPicker(); } });
            tt.appendChild(b);
        });
        body.appendChild(tt);
    }
    const holder = el('div', 'stc-leg-form-wrap');
    body.appendChild(holder);
    holder.innerHTML = '<div class="stc-loading"><div class="stc-spinner"></div></div>';
    const side = pk.teamSide, teamKey = a.oddsOnly ? g.matchup : g[side].key;
    rosterFor(pk.sport, teamKey).then(roster => {
        if (slip.picker !== pk || pk.teamSide !== side) return;
        holder.innerHTML = '';
        if (!roster || !roster.length) { holder.appendChild(el('div', 'stc-no-games', a.oddsOnly ? 'No player props posted for this game yet.' : 'No roster posted for this team yet.')); return; }
        if (!pk.draft) pk.draft = { player: null, scope: 'all', propId: null, propDef: null, direction: null, value: null };
        // price-only sports list one game's players together, so "others" is the whole game
        const others = a.oddsOnly ? slip.legs.filter(l => l.kind === 'prop' && l.game.id === g.id && l.id !== pk.editId) : teamLegs(g, side, pk.editId);
        if (!pk.editId && !a.oddsOnly && others.length >= MAX_LEGS_PER_TEAM) { holder.appendChild(el('div', 'stc-odds-partial', `This team already has ${MAX_LEGS_PER_TEAM} legs, the most the backtest takes for one team.`)); return; }
        holder.appendChild(renderLegForm(pk.draft, roster, a, others, () => renderPicker()));
        const acts = el('div', 'stc-actions');
        const ok = el('button', 'stc-btn stc-btn-primary', pk.editId ? 'Save Leg' : 'Add to Slip');
        ok.disabled = !draftValid(pk.draft, a);
        ok.id = 'stc-add-btn';
        ok.addEventListener('click', () => {
            if (!draftValid(pk.draft, a)) return;
            if (pk.editId) {
                const i = slip.legs.findIndex(l => l.id === pk.editId);
                if (i >= 0) { const nl = makePropLeg(g, legSide(a, pk.draft, side), pk.draft); nl.id = pk.editId; slip.legs[i] = nl; syncPlayerScope(nl); }
                slip.picker = null;
            } else {
                const nl = makePropLeg(g, legSide(a, pk.draft, side), pk.draft);
                slip.legs.push(nl); syncPlayerScope(nl);
                pk.draft = null;   // stay on this game for the next leg
                if (!canAddLeg()) slip.picker = null;
            }
            markStale(); renderSlip(); renderPicker(); renderBuild();
        });
        acts.appendChild(ok);
        if (!pk.editId) acts.appendChild(el('span', 'stc-hint', 'Legs from this game are grouped into one SGP.'));
        holder.appendChild(acts);
    }).catch(() => { if (slip.picker === pk) holder.innerHTML = '<div class="stc-error">Failed to load roster.</div>'; });
}

// Soccer: the player's own side (matched in the cloud), so each club's legs are backtested on its own matches.
function legSide(a, d, fallback) { return (a.sideForPlayer && a.sideForPlayer(d && d.player)) || fallback; }

// One player keeps one scope across his legs in a game (the engine scopes by player).
function syncPlayerScope(leg) {
    slip.legs.forEach(l => {
        if (l.id === leg.id || l.kind !== 'prop' || l.game.id !== leg.game.id || l.player?.displayName !== leg.player?.displayName) return;
        l.scope = leg.scope;
    });
}

function draftValid(d, a) {
    if (!d || !d.player) return false;
    if (d.scope === 'dnp' || d.propId === 'none') return true;
    if (!d.propDef) return false;
    if (a.isBinaryProp(d.propDef)) return d.direction === 'yes' || d.direction === 'no';
    return d.value !== null && d.value !== undefined && d.value !== '' && (d.direction === 'gte' || d.direction === 'lt');
}

function renderLegForm(d, roster, a, others, rerender) {
    const row = el('div', 'stc-condition-row stc-leg-form');
    const existing = name => others.find(l => l.player?.displayName === name);
    const locked = name => others.some(l => l.player?.displayName === name && (l.propId === 'none' || l.scope === 'dnp'));
    const used = (name, propId) => others.some(l => l.player?.displayName === name && l.propId === propId);

    const ps = el('select', 'stc-select stc-select-player');
    ps.innerHTML = '<option value="">Player</option>';
    Object.entries(a.getRosterGroups(roster)).forEach(([gName, players]) => {
        if (!players.length) return;
        const og = document.createElement('optgroup'); og.label = gName;
        players.forEach(p => {
            const o = document.createElement('option'); o.value = p.displayName;
            if (locked(p.displayName)) { o.disabled = true; o.textContent = `${p.displayName} (locked)`; } else o.textContent = p.displayName;
            if (d.player?.displayName === p.displayName) o.selected = true;
            og.appendChild(o);
        });
        ps.appendChild(og);
    });
    ps.addEventListener('change', e => {
        const p = roster.find(r => r.displayName === e.target.value) || null;
        d.player = p;
        if (p?.isInjured) { d.scope = 'dnp'; d.propId = 'does_not_play'; d.propDef = a.injuredProp; d.direction = null; d.value = null; }
        else if (p) {
            if (d.scope === 'dnp') { d.scope = 'all'; d.propId = null; d.propDef = null; d.direction = null; d.value = null; }
            const ex = existing(p.displayName);
            if (ex) d.scope = ex.scope;
            const allowed = a.getScopeOptionsForPlayer(p);
            if (!allowed.some(s => s.id === d.scope)) d.scope = allowed[0]?.id || 'all';
            if (d.scope === 'dnp') { d.propId = 'does_not_play'; d.propDef = a.injuredProp; d.direction = null; d.value = null; }
        }
        rerender();
    });
    row.appendChild(ps);
    if (d.player) {
        const scopes = a.getScopeOptionsForPlayer(d.player);
        if (scopes.length) {
            const ss = el('select', 'stc-select stc-select-scope');
            scopes.forEach(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = s.label; if (d.scope === s.id) o.selected = true; ss.appendChild(o); });
            ss.addEventListener('change', e => {
                d.scope = e.target.value;
                if (d.scope === 'dnp') { d.propId = 'does_not_play'; d.propDef = a.injuredProp; d.direction = null; d.value = null; }
                else if (d.propId === 'does_not_play' || d.propId === 'dnp') { d.propId = null; d.propDef = null; d.direction = null; d.value = null; }
                rerender();
            });
            row.appendChild(ss);
        }
        if (d.scope !== 'dnp') {
            const pr = el('select', 'stc-select stc-select-condition');
            pr.innerHTML = '<option value="">Prop</option>';
            (a.propsForPlayer ? a.propsForPlayer(d.player) : a.allProps).forEach(p => {
                const o = document.createElement('option');
                if (p.type === 'separator') { o.disabled = true; o.textContent = p.label; }
                else {
                    o.value = p.id; o.textContent = p.label + (p.oddsProp === null ? ' (no market)' : '');
                    if (d.propId === p.id) o.selected = true;
                    if (used(d.player.displayName, p.id)) { o.disabled = true; o.textContent = `${p.label} (in slip)`; }
                }
                pr.appendChild(o);
            });
            pr.addEventListener('change', e => {
                d.propId = e.target.value; d.propDef = a.findPropDef(e.target.value);
                if (d.propId === 'none' || !d.propDef) { d.direction = null; d.value = null; }
                else { d.direction = a.getDefaultDirection(d.propDef); d.value = null; }
                rerender();
            });
            row.appendChild(pr);
            if (d.propDef && d.propId !== 'none') {
                const refresh = () => { const b = document.getElementById('stc-add-btn'); if (b) b.disabled = !draftValid(d, a); };
                if (!a.isBinaryProp(d.propDef)) {
                    const ds = el('select', 'stc-select stc-select-direction');
                    ds.innerHTML = `<option value="gte" ${d.direction === 'gte' ? 'selected' : ''}>≥</option><option value="lt" ${d.direction === 'lt' ? 'selected' : ''}>&lt;</option>`;
                    ds.addEventListener('change', e => { d.direction = e.target.value; refresh(); });
                    row.appendChild(ds);
                    const vi = el('input', 'stc-input stc-input-value'); vi.type = 'number'; vi.min = 0; vi.max = a.maxStatValue; vi.placeholder = '0';
                    if (d.value !== null && d.value !== undefined) vi.value = d.value;
                    vi.addEventListener('input', e => {
                        let v = parseInt(e.target.value, 10);
                        if (isNaN(v) || v < 0) v = e.target.value === '' ? null : 0;
                        if (v != null && v > a.maxStatValue) v = a.maxStatValue;
                        d.value = v; refresh();
                    });
                    row.appendChild(vi);
                } else {
                    const ds = el('select', 'stc-select stc-select-direction');
                    ds.innerHTML = `<option value="yes" ${d.direction === 'yes' ? 'selected' : ''}>Yes</option><option value="no" ${d.direction === 'no' ? 'selected' : ''}>No</option>`;
                    ds.addEventListener('change', e => { d.direction = e.target.value; refresh(); });
                    row.appendChild(ds);
                }
            }
        }
    }
    return row;
}

// ---- Game line form: every posted line for the game, best price + EV at the ticked books ----
function renderLineForm(body) {
    const pk = slip.picker, g = pk.game;
    const holder = el('div', 'stc-lines');
    body.appendChild(holder);
    holder.innerHTML = '<div class="stc-loading"><div class="stc-spinner"></div></div>';
    fetchGameOdds(g.sport, [g.home.name], slip.books).then(rows => {
        if (slip.picker !== pk || pk.tab !== 'line') return;
        holder.innerHTML = '';
        const opts = gameLineOptions(rows || [], g);
        if (!opts.length) { holder.appendChild(el('div', 'stc-no-games', 'No game lines posted for this game at the selected books.')); return; }
        const editing = pk.editId ? slip.legs.find(l => l.id === pk.editId) : null;
        const inGame = slip.legs.filter(l => l.kind === 'line' && l.game.id === g.id && l.id !== pk.editId);
        let market = '';
        opts.forEach(o => {
            if (o.market !== market) { market = o.market; holder.appendChild(el('div', 'stc-section-label stc-day-label', escHtml(market))); }
            const taken = inGame.some(l => l.market === o.market);
            const isCur = editing && editing.market === o.market && editing.side === o.side && String(editing.line) === String(o.line);
            const b = el('button', `stc-line-opt${isCur ? ' active' : ''}`,
                `<span class="stc-line-label">${escHtml(lineLabel(o))}</span><span class="stc-line-price">${fmtAmerican(o.bestOdds)} <span>${escHtml(o.bestBook)}</span></span>${o.ev != null ? `<span class="stc-ev${o.ev > 0 ? ' pos' : ''}">EV ${fmtEv(o.ev)}</span>` : '<span class="stc-ev"></span>'}`);
            if (taken) { b.disabled = true; b.title = `The slip already has a ${o.market.toLowerCase()} for this game`; }
            else if (!editing && !canAddLeg()) b.disabled = true;
            else b.addEventListener('click', () => {
                const nl = makeLineLeg(g, o);
                if (editing) { nl.id = editing.id; slip.legs[slip.legs.findIndex(l => l.id === editing.id)] = nl; slip.picker = null; }
                else { slip.legs.push(nl); if (!canAddLeg()) slip.picker = null; }
                markStale(); renderSlip(); renderPicker(); renderBuild();
            });
            holder.appendChild(b);
        });
        holder.appendChild(el('div', 'stc-odds-note', 'Best price and best EV % across the selected books. One moneyline, one spread and one total per game.'));
    }).catch(() => { if (slip.picker === pk) holder.innerHTML = '<div class="stc-error">Game lines are unavailable right now.</div>'; });
}

// ============================================================
// BUILD
// ============================================================
async function onBuild() {
    const legs = slip.legs.filter(l => !gameStarted(l.game));
    if (!legs.length || slip.building) return;
    slip.building = true; renderSlip();
    const out = document.getElementById('stc-build');
    out.innerHTML = '<div class="stc-loading"><div class="stc-spinner"></div><div style="margin-top:10px;">Backtesting and pulling prices...</div></div>';
    const books = slip.books.slice();
    const errors = [];
    try {
        // Games in slip order; within a game, the prop legs split by team.
        const games = [];
        legs.forEach(l => { let g = games.find(x => x.game.id === l.game.id); if (!g) games.push(g = { game: l.game, legs: [], teams: {} }); g.legs.push(l); });

        // 1. Backtests (queued: one adapter at a time).
        const checks = [];
        games.forEach(G => ['away', 'home'].forEach(side => {
            const tl = G.legs.filter(l => l.kind === 'prop' && l.teamSide === side);
            const ad = adapterFor(G.game.sport);
            if (!tl.length || (ad.oddsOnly && !ad.hasLogs)) return;   // nothing to backtest: prices only
            const sport = G.game.sport, key = G.game[side].key;
            checks.push((ad.hasLogs ? Promise.resolve([]) : rosterFor(sport, key)).then(roster => inSport(sport, a => { state.roster = roster || []; return a.runCheck(tl, key); }))
                .then(r => { G.teams[side] = { legs: tl, results: r }; })
                .catch(e => { console.error('Check error:', e); G.teams[side] = { legs: tl, results: { error: 'Backtest failed.' } }; }));
        }));

        // 2. Odds: one prop read and one game-line read per sport.
        const bySport = new Map();
        legs.forEach(l => { if (!bySport.has(l.sport)) bySport.set(l.sport, []); bySport.get(l.sport).push(l); });
        const propRows = {}, lineRows = {};
        const reads = [];
        bySport.forEach((ls, sport) => {
            const names = ls.filter(l => l.kind === 'prop').map(l => l.player?.cleanName || l.player?.displayName || '');
            if (names.length) reads.push(fetchPropOdds(sport, names, books).then(r => { propRows[sport] = r; }).catch(e => { console.warn('Prop odds unavailable', e); propRows[sport] = null; errors.push(`${adapterFor(sport).label} player-prop odds are unavailable right now.`); }));
            const homes = [...new Set(ls.filter(l => l.kind === 'line').map(l => l.game.home.name))];
            if (homes.length) reads.push(fetchGameOdds(sport, homes, books).then(r => { lineRows[sport] = r; }).catch(e => { console.warn('Game odds unavailable', e); lineRows[sport] = null; errors.push(`${adapterFor(sport).label} game-line odds are unavailable right now.`); }));
        });
        await Promise.all([...checks, ...reads]);

        // 3. Price every leg.
        games.forEach(G => {
            G.legs.forEach(l => {
                if (l.kind === 'line') l.price = lineRows[l.sport] ? priceLineLeg(l, lineRows[l.sport], G.game) : { status: 'nomarket', note: 'Odds unavailable', books: {}, nearest: [] };
                else {
                    const a = adapterFor(l.sport);
                    l.price = propRows[l.sport] ? pricePropLeg(l.sport, l, propRows[l.sport], G.game, !!l.propDef && a.isBinaryProp(l.propDef))
                        : { status: 'nomarket', note: 'Odds unavailable', books: {}, nearest: [], target: null };
                }
            });
            G.summary = summarizePricings(G.legs.map(l => l.price));
        });
        const summary = summarizePricings(legs.map(l => l.price));
        slip.build = { stale: false, games, summary, errors, books, skipped: slip.legs.length - legs.length };
    } catch (e) {
        console.error('Build error:', e);
        slip.build = { stale: false, games: [], summary: null, errors: ['Something went wrong. Please try again.'], books };
    } finally {
        slip.building = false;
        renderSlip(); renderBuild();
    }
}

// ============================================================
// BUILD RESULTS
// ============================================================
function renderBuild() {
    const c = document.getElementById('stc-build'); if (!c) return;
    c.innerHTML = '';
    const b = slip.build; if (!b) return;
    if (b.stale) {
        const s = el('div', 'stc-stale', 'The slip or the books changed since this Build.');
        const re = el('button', 'stc-btn stc-btn-primary stc-btn-sm', 'Build again');
        re.disabled = slip.building || !slip.legs.length;
        re.addEventListener('click', onBuild); s.appendChild(re);
        c.appendChild(s);
    }
    b.errors.forEach(e => c.appendChild(el('div', 'stc-error', escHtml(e))));
    if (!b.summary) return;
    c.appendChild(renderSlipSummaryCard(b));
    const mixed = new Set(b.games.map(G => G.game.sport)).size > 1;
    b.games.forEach(G => c.appendChild(renderGameResult(G, mixed, !b.stale)));
}

function hitRateTeams(b) {
    const out = [];
    b.games.forEach(G => ['away', 'home'].forEach(side => { const T = G.teams[side]; if (T && T.results && !T.results.error && T.legs.length) out.push({ G, side, T }); }));
    return out;
}

function renderSlipSummaryCard(b) {
    const s = b.summary;
    const box = el('div', 'stc-slip');
    const nLegs = b.games.reduce((n, G) => n + G.legs.length, 0);
    const sports = [...new Set(b.games.map(G => adapterFor(G.game.sport).label))];
    box.appendChild(el('div', 'stc-slip-title', `Parlay &mdash; ${nLegs} leg${nLegs !== 1 ? 's' : ''} · ${b.games.length} game${b.games.length !== 1 ? 's' : ''}${sports.length > 1 ? ' · ' + escHtml(sports.join(' + ')) : ''}`));
    if (b.skipped) box.appendChild(el('div', 'stc-odds-partial', `${b.skipped} leg${b.skipped > 1 ? 's were' : ' was'} left out because ${b.skipped > 1 ? 'their games have' : 'its game has'} started.`));

    const stats = el('div', 'stc-result-stats');
    const bb = s.bestBook;
    stats.appendChild(el('div', 'stc-result-stat', `<div class="stc-result-stat-label">Best book</div><div class="stc-result-stat-value">${bb ? fmtAmerican(bb.price) : '—'}</div><div class="stc-result-stat-detail">${bb ? escHtml(bb.book) : (s.pricedCount ? 'No single book posts every leg' : 'No leg is priced')}${bb && bb.link ? ` · <a class="stc-book-go" href="${escHtml(bb.link)}" target="_blank" rel="noopener">Open →</a>` : ''}</div>`));
    if (s.mixed != null) stats.appendChild(el('div', 'stc-result-stat stc-result-stat-muted', `<div class="stc-result-stat-label">Each leg at its best book</div><div class="stc-result-stat-value">${fmtAmerican(s.mixed)}</div></div>`));
    // Historical estimate: product of every team's SGP hit rate (prop legs only).
    const teams = hitRateTeams(b);
    const noBT = [...new Set(b.games.filter(G => adapterFor(G.game.sport).oddsOnly && !adapterFor(G.game.sport).hasLogs && G.legs.some(l => l.kind === 'prop')).map(G => adapterFor(G.game.sport).label))];
    if (teams.length) {
        const prod = k => teams.reduce((p, t) => p * (Number(t.T.results.combined[k]) || 0) / 100, 1) * 100;
        const fmtPct = v => v >= 10 ? v.toFixed(1) + '%' : v >= 1 ? v.toFixed(2) + '%' : v >= 0.01 ? v.toFixed(3) + '%' : v > 0 ? `1 in ${Math.round(100 / v).toLocaleString()}` : '0%';
        const lines = b.games.reduce((n, G) => n + G.legs.filter(l => l.kind === 'line').length, 0);
        stats.appendChild(el('div', 'stc-result-stat', `<div class="stc-result-stat-label">Historical estimate · season</div><div class="stc-result-stat-value">${fmtPct(prod('rate'))}</div><div class="stc-result-stat-detail">Recent ${fmtPct(prod('last30Rate'))}${lines ? ` · ${lines} game line${lines > 1 ? 's' : ''} not included` : ''}${noBT.length ? ` · ${escHtml(noBT.join('/'))} legs not included` : ''}</div>`));
    } else if (noBT.length) {
        stats.appendChild(el('div', 'stc-result-stat stc-result-stat-muted', `<div class="stc-result-stat-label">Historical estimate</div><div class="stc-result-stat-value">&mdash;</div><div class="stc-result-stat-detail">No game-log backtesting for ${escHtml(noBT.join(', '))} yet; prices only</div></div>`));
    }
    box.appendChild(stats);
    if (s.pricedCount && s.pricedCount < s.legCount) box.appendChild(el('div', 'stc-odds-partial', `Partial price: ${s.pricedCount} of ${s.legCount} legs priced. Unpriced legs are left out of every price.`));
    if (s.books.length) {
        const det = el('div', 'stc-dates-toggle', `<span class="stc-chevron open">&#9654;</span> Every book for the whole parlay`);
        const tb = renderBookTable(s.books, s.pricedCount);
        det.addEventListener('click', () => { const o = tb.style.display === 'none'; tb.style.display = o ? '' : 'none'; det.querySelector('.stc-chevron').classList.toggle('open', o); });
        box.appendChild(det); box.appendChild(tb);
    }
    return box;
}

function renderBookTable(books, pricedCount) {
    const t = el('div', 'stc-book-table');
    t.appendChild(el('div', 'stc-book-row stc-book-head', '<div>Book</div><div>Legs</div><div>Legs multiplied</div><div></div>'));
    const best = books.find(b => b.full);
    books.forEach(b => {
        const link = b.full && b.link ? `<a class="stc-book-go" href="${escHtml(b.link)}" target="_blank" rel="noopener">Open →</a>` : '';
        t.appendChild(el('div', `stc-book-row${b === best ? ' best' : ''}${b.full ? '' : ' short'}`,
            `<div>${escHtml(b.book)}${b === best ? ' <span class="stc-book-badge">Best</span>' : ''}</div><div>${b.covered}/${pricedCount}</div><div>${b.full ? fmtAmerican(b.price) : '—'}</div><div>${link}</div>`));
    });
    if (!best) t.appendChild(el('div', 'stc-odds-empty', 'No single book posts every priced leg.'));
    return t;
}

function renderGameResult(G, mixed, editable) {
    const g = G.game;
    const box = el('div', 'stc-result-game');
    const isSgp = G.legs.length > 1;
    box.appendChild(el('div', 'stc-game-head', `<div class="stc-game-title">${escHtml(gameTitle(g, mixed))}</div><div class="stc-game-when">${escHtml(gameWhen(g))}</div><span class="stc-badge${isSgp ? '' : ' stc-badge-muted'}">${isSgp ? `SGP · ${G.legs.length} legs` : 'Single'}</span>`));

    // Hit rates per team
    const sides = ['away', 'home'].filter(s => G.teams[s]);
    const recentLabel = adapterFor(g.sport).recentLabel || 'Last 30 Days';
    sides.forEach(side => {
        const T = G.teams[side], r = T.results;
        const wrap = el('div', 'stc-hit');
        if (!r || r.error) { wrap.appendChild(el('div', 'stc-odds-empty', `${escHtml(g[side].name)}: ${escHtml(r?.error || 'No hit rate.')}`)); box.appendChild(wrap); return; }
        wrap.appendChild(el('div', 'stc-hit-row', `<div class="stc-hit-team">${escHtml(g[side].name)} <span>${T.legs.length === 1 ? '1 leg' : `${T.legs.length} legs together`}</span></div>
            <div class="stc-hit-stat"><div class="stc-rate">${r.combined.rate}%</div><div class="stc-detail">Season · ${r.combined.hits}/${r.combined.eligible}</div></div>
            <div class="stc-hit-stat"><div class="stc-rate">${r.combined.last30Rate}%</div><div class="stc-detail">${escHtml(recentLabel)} · ${r.combined.last30Hits}/${r.combined.last30Eligible}</div></div>`));
        const det = el('div', 'stc-dates-toggle', `<span class="stc-chevron">&#9654;</span> Details`);
        const body = el('div', 'stc-hit-details'); body.style.display = 'none';
        if (r.individual?.length) {
            r.individual.forEach(i => body.appendChild(el('div', 'stc-individual-row', `<div class="stc-individual-label"><strong>${escHtml(i.playerName)}</strong> &mdash; ${escHtml(i.description)}</div>
                <div class="stc-individual-values"><div class="stc-individual-season"><div class="stc-rate">${i.seasonRate}%</div><div class="stc-detail">${i.seasonHits} / ${i.seasonEligible}</div></div>
                <div class="stc-individual-last30"><div class="stc-rate">${i.last30Rate}%</div><div class="stc-detail">${i.last30Hits} / ${i.last30Eligible}</div></div></div>`)));
        }
        if (r.combined.dates?.length) body.appendChild(el('div', 'stc-dates-list open', r.combined.dates.map(d => `<span>${escHtml(d)}</span>`).join('')));
        body.appendChild(el('div', 'stc-odds-note', `Team games: ${r.teamGames.season} this season, ${r.teamGames.last30} in ${escHtml(recentLabel.toLowerCase())}.`));
        det.addEventListener('click', () => { const o = body.style.display === 'none'; body.style.display = o ? '' : 'none'; det.querySelector('.stc-chevron').classList.toggle('open', o); });
        wrap.appendChild(det); wrap.appendChild(body);
        box.appendChild(wrap);
    });
    if (sides.length === 2) box.appendChild(el('div', 'stc-odds-note', "Each team's legs are backtested on their own: the two teams' logs only overlap when they play each other."));
    if (G.legs.some(l => l.kind === 'line')) box.appendChild(el('div', 'stc-odds-note', 'Game lines have no hit rate here.'));

    // Legs with prices
    const legsEl = el('div', 'stc-odds-legs');
    G.legs.forEach(l => {
        const p = l.price || { status: 'nomarket', books: {}, nearest: [] };
        const row = el('div', `stc-odds-leg stc-odds-${p.status}`);
        let right;
        if (p.status === 'priced') {
            const lbl = l.kind === 'line' ? '' : targetLabel(p.target);
            right = `${lbl ? `<div class="stc-odds-line">${escHtml(lbl)}</div>` : ''}<div class="stc-odds-best">${fmtAmerican(p.best.odds)} <span>${escHtml(p.best.book)}</span></div>${p.best.ev != null ? `<div class="stc-ev${p.best.ev > 0 ? ' pos' : ''}">EV ${fmtEv(p.best.ev)}${p.bestEv != null && p.bestEv > p.best.ev + 0.05 ? ` · best ${fmtEv(p.bestEv)}` : ''}</div>` : ''}`;
        } else if (p.status === 'noline') {
            right = `<div class="stc-odds-line">${escHtml(targetLabel(p.target))}</div><div class="stc-odds-status">${escHtml(p.note)}</div>`;
        } else {
            right = `<div class="stc-odds-status">${escHtml(p.status === 'condition' ? p.note : p.status === 'dnp' ? 'Not priced' : (p.note || 'No market'))}</div>`;
        }
        const team = l.kind === 'prop' ? `<span class="stc-leg-team">${escHtml(adapterFor(l.sport).oddsOnly && !(adapterFor(l.sport).hasLogs && l.player && l.player.side) ? 'Prop' : (g[l.teamSide].code || g[l.teamSide].name))}</span>` : '<span class="stc-leg-team stc-leg-team-line">Line</span>';
        const note = (p.status === 'priced' && p.note) || p.status === 'dnp' ? `<div class="stc-odds-note">${escHtml(p.note)}</div>` : '';
        row.innerHTML = `<div class="stc-odds-leg-label">${team}${legText(l)}${note}</div><div class="stc-odds-leg-right">${right}</div>`;
        if (p.status === 'noline' && p.nearest?.length) {
            const sw = el('div', 'stc-odds-swap'); sw.appendChild(el('span', '', 'Posted nearby:'));
            p.nearest.forEach(n => {
                const b = el('button', 'stc-odds-swap-btn', escHtml(n.label));
                if (editable && !gameStarted(g)) {
                    b.title = `Change this leg to ${l.direction === 'lt' ? '<' : '≥'} ${n.value} and build again`;
                    b.addEventListener('click', () => { const leg = slip.legs.find(x => x.id === l.id); if (leg) { leg.value = n.value; renderSlip(); onBuild(); } });
                } else b.disabled = true;
                sw.appendChild(b);
            });
            row.querySelector('.stc-odds-leg-label').appendChild(sw);
        }
        legsEl.appendChild(row);
    });
    box.appendChild(legsEl);

    // This game's price
    const s = G.summary;
    if (s && s.pricedCount > 1) {
        const bb = s.bestBook;
        const line = el('div', 'stc-game-price', `${isSgp ? 'SGP' : 'Legs'} at the best book: <strong>${bb ? fmtAmerican(bb.price) : '—'}</strong> ${bb ? escHtml(bb.book) : '(no single book posts every leg)'}${s.pricedCount < s.legCount ? ` · ${s.pricedCount} of ${s.legCount} legs priced` : ''}`);
        const det = el('button', 'stc-back', 'All books');
        const tb = renderBookTable(s.books, s.pricedCount); tb.style.display = 'none';
        det.addEventListener('click', () => { tb.style.display = tb.style.display === 'none' ? '' : 'none'; });
        line.appendChild(det);
        box.appendChild(line); box.appendChild(tb);
    }
    return box;
}

// ============================================================
// DEBUG
// ============================================================
window.stcDebug = {
    getSlip: () => slip,
    getSportContexts: () => sportCtx,
    getGames: sport => gamesFor(sport),
    getSportVisibility: () => SPORT_VISIBILITY,
};
