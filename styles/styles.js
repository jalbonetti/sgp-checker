// styles/styles.js - Same Team Prop Checker Styles
//
// PALETTE REBUILD — cream site background
// ---------------------------------------
// The tool is now a self-contained dark "housing" card (same #1E1830 purple as
// the data tables, expanders, and blog reading cards), so it no longer depends
// on the page behind it being dark. Tokens are aligned to the brand system:
//   housing purple  #1E1830  (was #1a1028)
//   card tier       #2A2040  (was #231536) — one step lighter than the housing
//   teal accent     #6FD5DC  (was Tailwind cyan #06b6d4)
//   text primary    #F2EFF8, secondary #B9AED6, muted #8F86A6
// Text on teal fills is now dark ink (#0F2A2D) instead of white — white on
// #6FD5DC fails contrast; ink on teal is what the sport pages' active tabs use.

export function injectStyles() {
    if (document.getElementById('stc-styles')) return;
    const style = document.createElement('style');
    style.id = 'stc-styles';
    style.textContent = `
        #stc-root {
            --stc-accent: #6FD5DC; --stc-accent-hover: #57C6CE;
            --stc-accent-light: rgba(111,213,220,0.12); --stc-accent-glow: rgba(111,213,220,0.28);
            --stc-on-accent: #0F2A2D;
            --stc-bg-primary: #1E1830; --stc-bg-card: #2A2040;
            --stc-bg-input: #332852; --stc-bg-input-focus: #3B2F5E;
            --stc-bg-row-hover: #3A2D57;
            --stc-border: rgba(255,255,255,0.10); --stc-border-focus: rgba(111,213,220,0.55);
            --stc-housing-border: rgba(143,134,166,0.35);
            --stc-text-primary: #F2EFF8; --stc-text-secondary: #B9AED6;
            --stc-text-muted: #8F86A6; --stc-text-accent: #6FD5DC;
            --stc-danger: #f87171; --stc-danger-bg: rgba(248,113,113,0.1);
            --stc-warning: #fbbf24; --stc-warning-bg: rgba(251,191,36,0.1);
            --stc-radius: 8px; --stc-radius-lg: 12px;
            --stc-transition: 150ms ease;
        }
        /* The root is the housing: dark card on the cream page. */
        #stc-root {
            font-family: -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
            color: var(--stc-text-primary);
            background: var(--stc-bg-primary);
            border: 1px solid var(--stc-housing-border);
            border-radius: 16px;
            max-width: 900px; margin: 0 auto; padding: 28px 24px 32px;
        }
        #stc-root *, #stc-root *::before, #stc-root *::after { box-sizing: border-box; }

        .stc-header { text-align: center; margin-bottom: 24px; }
        .stc-title { font-size: 22px; font-weight: 700; color: var(--stc-text-primary); margin: 0 0 4px 0; letter-spacing: -0.3px; }
        .stc-title-accent { color: var(--stc-accent); }
        .stc-subtitle { font-size: 13px; color: var(--stc-text-muted); margin: 0; }
        .stc-section-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.8px; color: var(--stc-text-muted); margin-bottom: 8px; }

        /* ---- Sport Tabs ---- */
        .stc-sport-tabs { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; margin: 0 auto 20px; width: fit-content; max-width: 100%; background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius-lg); padding: 4px; }
        .stc-sport-tab { padding: 8px 20px; border: none; border-radius: var(--stc-radius); background: transparent; color: var(--stc-text-muted); font-size: 13px; font-weight: 600; font-family: inherit; cursor: pointer; transition: all var(--stc-transition); letter-spacing: 0.3px; flex: 0 0 auto; text-align: center; }
        .stc-sport-tab:hover { color: var(--stc-text-secondary); background: var(--stc-bg-row-hover); }
        .stc-sport-tab.active { background: var(--stc-accent); color: var(--stc-on-accent); box-shadow: 0 2px 8px var(--stc-accent-glow); }

        /* Every sport's selector shows FULL team names, so the grid auto-fills
           readable columns (the old 15-across abbreviation grid is retired). */
        .stc-team-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px; }
        .stc-team-btn { padding: 7px 8px; width: 100%; border: 1px solid var(--stc-border); border-radius: var(--stc-radius); background: var(--stc-bg-card); color: var(--stc-text-secondary); font-size: 12px; font-weight: 600; cursor: pointer; transition: all var(--stc-transition); text-align: center; white-space: normal; line-height: 1.2; }
        .stc-team-btn:hover { border-color: var(--stc-border-focus); background: var(--stc-bg-row-hover); color: var(--stc-text-primary); }
        .stc-team-btn.active { border-color: var(--stc-accent); background: var(--stc-accent-light); color: var(--stc-accent); box-shadow: 0 0 8px var(--stc-accent-glow); }
        .stc-team-btn.disabled { opacity: 0.35; cursor: not-allowed; pointer-events: none; }

        /* Football: collapsible date-section headers above each day's teams. */
        .stc-day-label { margin-top: 12px; }
        .stc-day-toggle { cursor: pointer; display: flex; align-items: center; gap: 6px; user-select: none; padding: 6px 0; }
        .stc-day-toggle:hover { color: var(--stc-text-secondary); }
        .stc-day-toggle .stc-chevron { font-size: 9px; transition: transform var(--stc-transition); }
        .stc-day-toggle .stc-chevron.open { transform: rotate(90deg); }
        .stc-day-count { font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--stc-text-muted); opacity: .8; }

        .stc-no-games { text-align: center; padding: 24px; color: var(--stc-text-muted); font-size: 14px; }

        .stc-conditions-panel { background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius-lg); padding: 16px; margin-bottom: 20px; }
        .stc-conditions-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
        .stc-conditions-title { font-size: 14px; font-weight: 600; }
        .stc-conditions-count { font-size: 12px; color: var(--stc-text-muted); }

        .stc-dup-warning { display: none; background: var(--stc-warning-bg); border: 1px solid rgba(251,191,36,0.3); border-radius: 6px; padding: 8px 12px; color: var(--stc-warning); font-size: 12px; margin-bottom: 10px; }

        .stc-condition-row { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--stc-border); flex-wrap: wrap; }
        .stc-condition-row:last-of-type { border-bottom: none; }
        .stc-row-number { font-size: 11px; font-weight: 700; color: var(--stc-text-muted); min-width: 20px; text-align: center; flex-shrink: 0; }

        .stc-select, .stc-input { padding: 7px 10px; border: 1px solid var(--stc-border); border-radius: 6px; background: var(--stc-bg-input); color: var(--stc-text-primary); font-size: 13px; font-family: inherit; transition: border-color var(--stc-transition), background var(--stc-transition); outline: none; }
        .stc-select:focus, .stc-input:focus { border-color: var(--stc-border-focus); background: var(--stc-bg-input-focus); }
        .stc-select { cursor: pointer; -webkit-appearance: none; appearance: none; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%23b9aed6' d='M2 4l4 4 4-4'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 8px center; padding-right: 26px; }
        .stc-select option { background: #332852; color: #F2EFF8; }
        .stc-select option:disabled { color: #8F86A6; }

        .stc-select-player { flex: 1; min-width: 140px; max-width: 200px; }
        .stc-select-scope { min-width: 100px; }
        .stc-select-condition { min-width: 120px; }
        .stc-select-direction { min-width: 55px; max-width: 65px; }
        .stc-input-value { width: 58px; text-align: center; }
        .stc-input-value::-webkit-inner-spin-button, .stc-input-value::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
        .stc-input-value { -moz-appearance: textfield; }

        .stc-btn-remove { width: 28px; height: 28px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--stc-text-muted); font-size: 16px; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--stc-transition); flex-shrink: 0; padding: 0; line-height: 1; }
        .stc-btn-remove:hover { background: var(--stc-danger-bg); border-color: rgba(248,113,113,0.3); color: var(--stc-danger); }

        .stc-actions { display: flex; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
        .stc-btn { padding: 9px 18px; border: none; border-radius: var(--stc-radius); font-size: 13px; font-weight: 600; font-family: inherit; cursor: pointer; transition: all var(--stc-transition); }
        .stc-btn-primary { background: var(--stc-accent); color: var(--stc-on-accent); }
        .stc-btn-primary:hover { background: var(--stc-accent-hover); box-shadow: 0 0 12px var(--stc-accent-glow); }
        .stc-btn-primary:disabled { opacity: 0.5; cursor: not-allowed; box-shadow: none; }
        .stc-btn-secondary { background: transparent; border: 1px solid var(--stc-border); color: var(--stc-text-secondary); }
        .stc-btn-secondary:hover { border-color: var(--stc-text-muted); color: var(--stc-text-primary); }
        .stc-btn-add { background: transparent; border: 1px dashed var(--stc-border); color: var(--stc-text-muted); width: 100%; padding: 10px; }
        .stc-btn-add:hover { border-color: var(--stc-accent); color: var(--stc-accent); background: var(--stc-accent-light); }

        .stc-loading { text-align: center; padding: 32px; color: var(--stc-text-muted); }
        .stc-spinner { display: inline-block; width: 24px; height: 24px; border: 3px solid var(--stc-border); border-top-color: var(--stc-accent); border-radius: 50%; animation: stc-spin 0.8s linear infinite; }
        @keyframes stc-spin { to { transform: rotate(360deg); } }

        .stc-results { margin-top: 20px; }
        .stc-results-combined { background: var(--stc-bg-card); border: 1px solid var(--stc-accent); border-radius: var(--stc-radius-lg); padding: 20px; margin-bottom: 16px; box-shadow: 0 0 16px var(--stc-accent-glow); }
        .stc-results-combined-title { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.6px; color: var(--stc-accent); margin-bottom: 10px; }
        .stc-result-stats { display: flex; gap: 24px; flex-wrap: wrap; }
        .stc-result-stat { flex: 1; min-width: 140px; }
        .stc-result-stat-label { font-size: 11px; color: var(--stc-text-muted); margin-bottom: 4px; }
        .stc-result-stat-value { font-size: 26px; font-weight: 700; color: var(--stc-text-primary); line-height: 1.1; }
        .stc-result-stat-detail { font-size: 12px; color: var(--stc-text-secondary); margin-top: 2px; }

        .stc-result-stat-muted .stc-result-stat-value { font-size: 20px; color: var(--stc-text-secondary); }
        .stc-result-stat-muted .stc-result-stat-label { color: var(--stc-text-muted); }

        .stc-results-individual { background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius-lg); padding: 16px; margin-bottom: 16px; }
        .stc-results-individual-title { font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 6px; margin-bottom: 12px; }
        .stc-results-individual-title .stc-chevron { transition: transform var(--stc-transition); font-size: 10px; }
        .stc-results-individual-title .stc-chevron.open { transform: rotate(90deg); }

        .stc-individual-row { display: flex; align-items: center; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid var(--stc-border); font-size: 13px; gap: 12px; }
        .stc-individual-row:last-child { border-bottom: none; }
        .stc-individual-label { color: var(--stc-text-secondary); flex: 1; }
        .stc-individual-label strong { color: var(--stc-text-primary); }
        .stc-individual-values { display: flex; gap: 16px; flex-shrink: 0; text-align: right; }
        .stc-individual-season, .stc-individual-last30 { min-width: 100px; }
        .stc-individual-season .stc-rate, .stc-individual-last30 .stc-rate { font-weight: 700; color: var(--stc-text-primary); }
        .stc-individual-season .stc-detail, .stc-individual-last30 .stc-detail { font-size: 11px; color: var(--stc-text-muted); }

        .stc-dates-toggle { font-size: 12px; color: var(--stc-accent); cursor: pointer; margin-top: 12px; display: inline-flex; align-items: center; gap: 4px; }
        .stc-dates-toggle:hover { text-decoration: underline; }
        .stc-dates-list { display: none; margin-top: 8px; padding: 10px; background: var(--stc-bg-input); border-radius: 6px; font-size: 12px; color: var(--stc-text-secondary); columns: 3; column-gap: 16px; max-height: 200px; overflow-y: auto; }
        .stc-dates-list.open { display: block; }
        .stc-dates-list span { display: block; padding: 2px 0; }

        .stc-error { background: var(--stc-danger-bg); border: 1px solid rgba(248,113,113,0.3); border-radius: var(--stc-radius); padding: 12px 16px; color: var(--stc-danger); font-size: 13px; margin-top: 12px; }

        /* ---- [PARLAY ODDS] prices panel ---- */
        .stc-odds { background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius-lg); padding: 16px; margin-bottom: 16px; }
        .stc-odds-title { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.6px; color: var(--stc-accent); margin-bottom: 8px; }
        .stc-odds-leg { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--stc-border); font-size: 13px; }
        .stc-odds-leg:last-child { border-bottom: none; }
        .stc-odds-leg-label { color: var(--stc-text-secondary); flex: 1; min-width: 0; }
        .stc-odds-leg-label strong { color: var(--stc-text-primary); }
        .stc-odds-leg-right { text-align: right; flex-shrink: 0; }
        .stc-odds-line { font-size: 11px; color: var(--stc-text-muted); }
        .stc-odds-best { font-weight: 700; color: var(--stc-text-primary); }
        .stc-odds-best span { font-weight: 500; font-size: 11px; color: var(--stc-text-secondary); margin-left: 4px; }
        .stc-odds-status { font-size: 12px; color: var(--stc-text-muted); }
        .stc-odds-noline .stc-odds-status { color: var(--stc-warning); }
        .stc-odds-note { font-size: 11px; color: var(--stc-text-muted); margin-top: 2px; }
        .stc-odds-swap { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; font-size: 11px; color: var(--stc-text-muted); }
        .stc-odds-swap-btn { padding: 3px 9px; border: 1px solid var(--stc-border-focus); border-radius: 999px; background: var(--stc-accent-light); color: var(--stc-accent); font-size: 11px; font-weight: 600; font-family: inherit; cursor: pointer; }
        .stc-odds-swap-btn:hover { background: var(--stc-accent); color: var(--stc-on-accent); }
        .stc-odds-swap-btn:disabled { opacity: .5; cursor: default; background: transparent; color: var(--stc-text-muted); }
        .stc-odds-partial { background: var(--stc-warning-bg); border: 1px solid rgba(251,191,36,0.3); border-radius: 6px; padding: 8px 12px; color: var(--stc-warning); font-size: 12px; margin: 10px 0; }
        .stc-odds-empty { font-size: 12px; color: var(--stc-text-muted); padding: 8px 0; }
        .stc-odds-mixed { font-size: 12px; color: var(--stc-text-secondary); margin-top: 10px; }
        .stc-odds-mixed span { color: var(--stc-text-muted); }
        .stc-odds-disclaimer { font-size: 11px; color: var(--stc-text-muted); margin-top: 10px; font-style: italic; }

        .stc-book-table { margin-top: 12px; border: 1px solid var(--stc-border); border-radius: var(--stc-radius); overflow: hidden; }
        .stc-book-row { display: grid; grid-template-columns: 1.4fr .6fr 1fr .7fr; gap: 8px; align-items: center; padding: 7px 12px; font-size: 13px; border-top: 1px solid var(--stc-border); }
        .stc-book-row:first-child { border-top: none; }
        .stc-book-head { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .5px; color: var(--stc-text-muted); background: var(--stc-bg-input); }
        .stc-book-row > div:nth-child(n+2) { text-align: right; }
        .stc-book-row > div:nth-child(3) { font-weight: 700; }
        .stc-book-row.best { background: var(--stc-accent-light); }
        .stc-book-row.best > div:nth-child(3) { color: var(--stc-accent); }
        .stc-book-row.short { color: var(--stc-text-muted); }
        .stc-book-badge { display: inline-block; font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: var(--stc-accent); color: var(--stc-on-accent); margin-left: 4px; vertical-align: 1px; }
        .stc-book-go { color: var(--stc-accent); font-size: 12px; white-space: nowrap; font-weight: 600; text-decoration: none; }
        .stc-book-go:hover { text-decoration: underline; }

        /* ---- [PARLAY BUILDER] toolbar, slip, picker, results ---- */
        .stc-btn-sm { padding: 5px 10px; font-size: 12px; }
        .stc-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 14px; }
        .stc-books-btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border: 1px solid var(--stc-border); border-radius: var(--stc-radius); background: var(--stc-bg-card); color: var(--stc-text-secondary); font: inherit; font-size: 12px; cursor: pointer; }
        .stc-books-btn strong { color: var(--stc-text-primary); }
        .stc-books-btn .stc-chevron { font-size: 9px; transition: transform var(--stc-transition); }
        .stc-books-btn .stc-chevron.open { transform: rotate(90deg); }
        .stc-books-summary { font-size: 12px; color: var(--stc-text-muted); }
        .stc-books-panel { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 6px; padding: 10px; background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius); }
        .stc-chip { padding: 6px 11px; border: 1px solid var(--stc-border); border-radius: 999px; background: transparent; color: var(--stc-text-muted); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
        .stc-chip.on { border-color: var(--stc-accent); background: var(--stc-accent-light); color: var(--stc-accent); }
        .stc-chip-s { font-size: 10px; font-weight: 500; margin-left: 5px; opacity: .75; }
        .stc-chip-all { border-style: dashed; }

        .stc-slipbox { background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius-lg); padding: 16px; margin-bottom: 16px; }
        .stc-slipbox-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
        .stc-empty { font-size: 13px; color: var(--stc-text-muted); padding: 14px 0; text-align: center; }
        .stc-game { border: 1px solid var(--stc-border); border-radius: var(--stc-radius); padding: 10px 12px; margin-bottom: 10px; background: rgba(0,0,0,0.08); }
        .stc-game.started { opacity: .55; }
        .stc-game-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 4px; }
        .stc-game-title { font-size: 13px; font-weight: 700; }
        .stc-game-when { font-size: 12px; color: var(--stc-text-muted); flex: 1; }
        .stc-badge { font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: var(--stc-accent); color: var(--stc-on-accent); text-transform: uppercase; letter-spacing: .4px; }
        .stc-badge-muted { background: var(--stc-bg-input); color: var(--stc-text-secondary); }
        .stc-group-tag { display: inline-block; font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: var(--stc-warning-bg); color: var(--stc-warning); margin-left: 4px; }
        .stc-leg { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; border-top: 1px solid var(--stc-border); font-size: 13px; }
        .stc-leg-text { color: var(--stc-text-secondary); flex: 1; min-width: 0; }
        .stc-leg-text strong { color: var(--stc-text-primary); }
        .stc-leg-team { display: inline-block; min-width: 34px; font-size: 10px; font-weight: 700; color: var(--stc-text-muted); background: var(--stc-bg-input); border-radius: 4px; padding: 1px 5px; margin-right: 6px; text-align: center; vertical-align: 1px; }
        .stc-leg-team-line { color: var(--stc-accent); }
        .stc-leg-market { font-size: 11px; color: var(--stc-text-muted); margin-left: 4px; }
        .stc-leg-acts { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
        .stc-btn-add-leg { background: var(--stc-accent-light); border: 1px dashed var(--stc-accent); color: var(--stc-accent); }
        .stc-btn-add-leg:hover { background: var(--stc-accent); color: var(--stc-on-accent); }
        .stc-btn-add-leg:disabled, .stc-btn-secondary:disabled { opacity: .45; cursor: not-allowed; }

        .stc-picker { background: var(--stc-bg-card); border: 1px solid var(--stc-border-focus); border-radius: var(--stc-radius-lg); padding: 16px; margin-bottom: 16px; box-shadow: 0 0 12px var(--stc-accent-glow); }
        .stc-picker-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
        .stc-back { background: none; border: none; color: var(--stc-accent); font: inherit; font-size: 12px; cursor: pointer; padding: 0; margin-bottom: 10px; }
        .stc-back:hover { text-decoration: underline; }
        .stc-sport-btn, .stc-game-btn { display: flex; flex-direction: column; gap: 2px; align-items: center; }
        .stc-sub { font-size: 10px; font-weight: 500; color: var(--stc-text-muted); }
        .stc-game-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 6px; }
        .stc-game-btn.in-slip-game { border-style: dashed; border-color: var(--stc-border-focus); }
        .stc-picker-game { font-size: 14px; font-weight: 700; margin-bottom: 10px; }
        .stc-picker-game span { font-size: 12px; font-weight: 500; color: var(--stc-text-muted); margin-left: 6px; }
        .stc-bet-tabs { margin: 0 0 12px; }
        .stc-team-toggle { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 8px; }
        .stc-leg-form { border-bottom: none; }
        .stc-hint { font-size: 11px; color: var(--stc-text-muted); align-self: center; }
        .stc-line-opt { display: grid; grid-template-columns: 1.4fr 1fr .8fr; gap: 8px; align-items: center; width: 100%; padding: 8px 12px; margin-bottom: 4px; border: 1px solid var(--stc-border); border-radius: var(--stc-radius); background: var(--stc-bg-input); color: var(--stc-text-primary); font: inherit; font-size: 13px; cursor: pointer; text-align: left; }
        .stc-line-opt:hover { border-color: var(--stc-border-focus); background: var(--stc-bg-input-focus); }
        .stc-line-opt.active { border-color: var(--stc-accent); background: var(--stc-accent-light); }
        .stc-line-opt:disabled { opacity: .45; cursor: not-allowed; }
        .stc-line-label { font-weight: 600; }
        .stc-line-price { font-weight: 700; text-align: right; }
        .stc-line-price span { font-weight: 500; font-size: 11px; color: var(--stc-text-secondary); }
        .stc-ev { font-size: 11px; color: var(--stc-text-muted); text-align: right; }
        .stc-ev.pos { color: #6ee7b7; font-weight: 700; }

        .stc-stale { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--stc-warning-bg); border: 1px solid rgba(251,191,36,0.3); border-radius: var(--stc-radius); padding: 8px 12px; color: var(--stc-warning); font-size: 12px; margin-bottom: 12px; }
        .stc-result-game { background: var(--stc-bg-card); border: 1px solid var(--stc-border); border-radius: var(--stc-radius-lg); padding: 14px 16px; margin-top: 12px; }
        .stc-hit { border-top: 1px solid var(--stc-border); padding: 8px 0; }
        .stc-hit-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
        .stc-hit-team { flex: 1; min-width: 160px; font-size: 13px; font-weight: 600; }
        .stc-hit-team span { display: block; font-size: 11px; font-weight: 500; color: var(--stc-text-muted); }
        .stc-hit-stat { min-width: 110px; text-align: right; }
        .stc-hit-stat .stc-rate { font-size: 18px; font-weight: 700; color: var(--stc-text-primary); }
        .stc-hit-stat .stc-detail, .stc-hit-details .stc-detail { font-size: 11px; color: var(--stc-text-muted); }
        .stc-hit-details .stc-rate { font-weight: 700; }
        .stc-hit .stc-dates-toggle { margin-top: 4px; }
        .stc-game-price { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--stc-text-secondary); margin-top: 8px; }
        .stc-game-price strong { color: var(--stc-accent); }
        .stc-game-price .stc-back { margin: 0 0 0 auto; }
        .stc-odds-legs { margin-top: 6px; }

        .stc-slip { background: var(--stc-bg-card); border: 1px solid var(--stc-accent); border-radius: var(--stc-radius-lg); padding: 18px; margin-top: 8px; box-shadow: 0 0 16px var(--stc-accent-glow); }
        .stc-slip-title { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.6px; color: var(--stc-accent); margin-bottom: 10px; }
        .stc-slip-table { border: 1px solid var(--stc-border); border-radius: var(--stc-radius); overflow: hidden; margin-bottom: 14px; }
        .stc-slip-row { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 8px; align-items: center; padding: 7px 12px; font-size: 13px; border-top: 1px solid var(--stc-border); }
        .stc-slip-row:first-child { border-top: none; }
        .stc-slip-row > div:nth-child(n+2) { text-align: right; font-weight: 700; }
        .stc-slip-row span { display: block; font-size: 11px; font-weight: 500; color: var(--stc-text-muted); }
        .stc-slip-row.started { opacity: .5; }
        .stc-slip-head { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .5px; color: var(--stc-text-muted); background: var(--stc-bg-input); }
        .stc-slip-head > div:nth-child(n+2) { font-weight: 600; }
        .stc-slip-stats { margin-bottom: 4px; }

        @media (max-width: 1024px) {
            .stc-team-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
        }
        @media (max-width: 768px) {
            #stc-root { padding: 20px 14px 24px; border-radius: 12px; } .stc-title { font-size: 18px; }
            .stc-team-grid { grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); }
            .stc-condition-row { gap: 6px; }
            .stc-select-player { min-width: 120px; max-width: 100%; flex: 1 1 100%; }
            .stc-select-scope { min-width: 90px; flex: 1; }
            .stc-select-condition { min-width: 100px; flex: 1; }
            .stc-select-direction { min-width: 50px; }
            .stc-input-value { width: 50px; }
            .stc-result-stat-value { font-size: 22px; }
            .stc-result-stat-muted .stc-result-stat-value { font-size: 18px; }
            .stc-individual-values { flex-direction: column; gap: 4px; }
            .stc-dates-list { columns: 2; }
            .stc-book-row { grid-template-columns: 1.3fr .5fr 1fr .6fr; padding: 7px 8px; font-size: 12px; }
            .stc-slip-row { grid-template-columns: 1.6fr 1fr 1fr 1fr; padding: 7px 8px; font-size: 12px; }
            .stc-line-opt { grid-template-columns: 1.2fr 1fr .8fr; padding: 8px; font-size: 12px; }
            .stc-hit-row { gap: 8px; }
            .stc-hit-team { flex-basis: 100%; }
            .stc-hit-stat { flex: 1; min-width: 0; text-align: left; }
            .stc-game-grid { grid-template-columns: 1fr; }
        }
        @media (max-width: 480px) {
            .stc-team-grid { grid-template-columns: repeat(2, 1fr); }
            .stc-team-btn { padding: 6px 6px; font-size: 11px; }
            .stc-dates-list { columns: 1; }
        }
    `;
    document.head.appendChild(style);
}
