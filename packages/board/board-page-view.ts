// Self-contained live board HTML (Mission Control redesign: calm surfaces,
// status colors, FLIP motion, toasts, inspector drawer, SSE updates, keyboard
// access, reduced motion). Every dynamic value is written with textContent.
// No external assets, no inline event handlers, no HTML strings from data.

export const BOARD_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Tycoon 3D · Live Board</title>
<style>
:root {
  --bg: #070a10;
  --bg-2: #0a0f18;
  --surface: #0f1520;
  --surface-2: #141c2a;
  --surface-3: #1b2536;
  --line: rgba(148, 163, 184, 0.12);
  --line-2: rgba(148, 163, 184, 0.22);
  --text: #e7edf8;
  --muted: #93a1b8;
  --dim: #64748b;
  --blue: #5b9dff;
  --cyan: #38bdf8;
  --green: #34d399;
  --amber: #f6b73c;
  --violet: #a78bfa;
  --pink: #f472b6;
  --red: #fb7185;
  --radius: 14px;
  --radius-sm: 10px;
  --shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  --ease: cubic-bezier(0.22, 0.8, 0.3, 1);
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body {
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--text);
  background:
    radial-gradient(1100px 460px at 50% -18%, rgba(91, 157, 255, 0.10), transparent 70%),
    var(--bg);
  background-attachment: fixed;
  min-height: 100vh;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
button { font: inherit; color: inherit; }
a { color: var(--blue); text-decoration: none; }
a:hover { text-decoration: underline; }
h1, h2, h3, h4 { margin: 0; letter-spacing: -0.01em; }
:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; border-radius: 6px; }
.skip-link { position: absolute; left: -9999px; top: 8px; background: #111827; padding: 8px 12px; border-radius: 8px; z-index: 100; }
.skip-link:focus { left: 12px; }
.mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }

/* Top bar */
.topbar {
  position: sticky; top: 0; z-index: 40;
  display: flex; align-items: center; gap: 18px;
  height: 58px; padding: 0 24px;
  background: rgba(8, 12, 19, 0.86);
  border-bottom: 1px solid var(--line);
  backdrop-filter: blur(14px) saturate(130%);
}
.brand { display: flex; align-items: center; gap: 10px; min-width: 190px; }
.brand-mark {
  width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center;
  background: linear-gradient(135deg, rgba(91, 157, 255, 0.95), rgba(56, 189, 248, 0.78));
  color: #06101f; font-weight: 900; letter-spacing: -0.04em; font-size: 12.5px;
  box-shadow: 0 6px 18px rgba(91, 157, 255, 0.28);
}
.brand-text { display: flex; align-items: baseline; gap: 8px; }
.brand-text h1 { font-size: 15px; font-weight: 800; }
.brand-sub { font-size: 11.5px; font-weight: 650; color: var(--muted); letter-spacing: 0.04em; text-transform: uppercase; }
.tabs { position: relative; display: flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 11px; background: rgba(15, 21, 32, 0.7); }
.tab {
  position: relative; z-index: 1; border: 0; background: transparent; cursor: pointer;
  padding: 6px 14px; border-radius: 8px; font-size: 12.5px; font-weight: 700; color: var(--muted);
  display: inline-flex; align-items: center; gap: 7px; transition: color .18s ease;
}
.tab:hover { color: var(--text); }
.tab.on { color: #0a1220; }
.tab .tab-n { font-size: 10.5px; font-weight: 800; padding: 1px 5px; border-radius: 999px; background: rgba(148, 163, 184, 0.16); color: var(--muted); font-variant-numeric: tabular-nums; }
.tab.on .tab-n { background: rgba(7, 10, 16, 0.18); color: #0a1220; }
.tab-pill {
  position: absolute; left: 0; top: 3px; bottom: 3px; width: 60px; border-radius: 8px;
  background: linear-gradient(180deg, #e8f0ff, #c9dcff);
  transition: transform .28s var(--ease), width .28s var(--ease);
  box-shadow: 0 2px 10px rgba(91, 157, 255, 0.25);
}
.top-right { margin-left: auto; display: flex; align-items: center; gap: 10px; }
.gh-link { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 650; color: var(--muted); padding: 6px 10px; border-radius: 9px; border: 1px solid var(--line); transition: color .15s ease, border-color .15s ease, background .15s ease; }
.gh-link:hover { color: var(--text); border-color: var(--line-2); background: rgba(148, 163, 184, 0.08); text-decoration: none; }
.gh-link[hidden] { display: none; }
.conn { position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 7px; font-size: 11.5px; font-weight: 700; padding: 5px 10px; border-radius: 999px; border: 1px solid var(--line); background: rgba(15, 23, 42, 0.6); color: var(--muted); transition: color .2s ease, border-color .2s ease, background .2s ease; }
.conn .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dim); flex: none; transition: background .2s ease; }
.conn.live { color: #b9f7df; border-color: rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.08); }
.conn.live .dot { background: var(--green); animation: livePulse 2.2s infinite; }
.conn.updating { color: #d9e8ff; border-color: rgba(91, 157, 255, 0.42); background: rgba(91, 157, 255, 0.11); }
.conn.updating .dot { width: 10px; height: 10px; background: transparent; border: 2px solid rgba(125, 211, 252, 0.26); border-top-color: var(--cyan); border-right-color: var(--blue); animation: connSpin .8s linear infinite; }
.conn.updating::after { content: ""; position: absolute; inset: 0; background: linear-gradient(105deg, transparent 25%, rgba(125, 211, 252, 0.26) 50%, transparent 75%); transform: translateX(-110%); animation: connSweep 1.5s ease-in-out infinite; pointer-events: none; }
.conn.polling { color: #f9e2b3; border-color: rgba(246, 183, 60, 0.34); background: rgba(246, 183, 60, 0.08); }
.conn.polling .dot { background: var(--amber); animation: connBlink 2s ease-in-out infinite; }
.conn.offline { color: #d8c3a5; border-color: rgba(246, 183, 60, 0.24); background: rgba(148, 163, 184, 0.08); }
.conn.offline .dot { background: var(--amber); animation: connBlink 2.4s ease-in-out infinite; }
.updated { font-size: 11.5px; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; min-width: 112px; text-align: right; }
.icon-btn { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 9px; border: 1px solid var(--line); background: rgba(148, 163, 184, 0.06); cursor: pointer; color: var(--muted); font-size: 15px; transition: color .15s ease, border-color .15s ease, transform .2s var(--ease), background .15s ease; }
.icon-btn:hover { color: var(--text); border-color: var(--line-2); background: rgba(148, 163, 184, 0.12); }
.icon-btn:active { transform: rotate(40deg) scale(0.94); }
.icon-btn.spin { animation: spin .6s var(--ease); }

/* Layout */
.app { max-width: 1560px; margin: 0 auto; padding: 0 24px 40px; }
main { padding-top: 20px; }
.view[hidden] { display: none; }
.view-enter { animation: fadeUp .28s var(--ease) both; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); }
.section-head { display: flex; align-items: center; gap: 10px; margin: 0 2px 10px; }
.section-head h2 { font-size: 12px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.count { font-size: 11.5px; color: var(--dim); font-variant-numeric: tabular-nums; }
.count.bump { animation: bump .45s var(--ease); }
.foot { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 26px; padding-top: 14px; border-top: 1px solid var(--line); font-size: 11.5px; color: var(--dim); }

/* Live: top stack (progress banner + stacked, full-width team panels) */
.live-top { display: flex; flex-direction: column; gap: 14px; margin-bottom: 18px; }
.progress-card { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 20px; padding: 16px 22px; position: relative; overflow: hidden; }
.progress-card::after { content: ""; position: absolute; inset: 0; background: radial-gradient(520px 180px at 6% 0%, rgba(52, 211, 153, 0.12), transparent 70%); pointer-events: none; }
.ring-wrap { position: relative; width: 84px; height: 84px; flex: none; }
.ring { width: 84px; height: 84px; transform: rotate(-90deg); }
.ring-track { fill: none; stroke: rgba(148, 163, 184, 0.14); stroke-width: 8; }
.ring-fill { fill: none; stroke: var(--green); stroke-width: 8; stroke-linecap: round; transition: stroke-dashoffset 1s var(--ease); filter: drop-shadow(0 0 6px rgba(52, 211, 153, 0.35)); }
.ring-center { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; }
.ring-value { font-size: 20px; font-weight: 800; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; line-height: 1.1; }
.ring-label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.09em; color: var(--dim); font-weight: 700; }
.progress-copy { min-width: 0; position: relative; display: grid; grid-template-columns: minmax(0, auto) minmax(0, 1fr); column-gap: 26px; align-items: center; }
.progress-title { grid-column: 1; grid-row: 1; font-size: 17px; font-weight: 800; letter-spacing: -0.015em; }
.progress-sub { grid-column: 1; grid-row: 2; font-size: 12.5px; color: var(--muted); margin-top: 3px; font-variant-numeric: tabular-nums; }
.progress-note { grid-column: 2; grid-row: 1 / 3; font-size: 12px; color: var(--muted); padding-left: 24px; border-left: 1px solid var(--line); line-height: 1.5; overflow-wrap: anywhere; }

/* Team: stacked full-width account panels with aligned slot table columns */
.accounts { display: flex; flex-direction: column; gap: 14px; }
.account { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 18px 12px; position: relative; overflow: hidden; min-width: 0; }
.account::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--accent, var(--blue)); opacity: .85; }
.account-head { display: flex; align-items: center; gap: 12px; padding: 0 2px 12px; margin-bottom: 2px; border-bottom: 1px solid var(--line); }
.account-badge { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; font-weight: 900; font-size: 13.5px; color: #081120; background: var(--accent, var(--blue)); flex: none; }
.account-name { font-size: 14px; font-weight: 800; }
.account-meta { font-size: 11.5px; color: var(--muted); margin-top: 1px; }
.account-head-right { margin-left: auto; display: flex; align-items: center; gap: 12px; min-width: 0; }
.slot-meter { display: flex; align-items: center; gap: 8px; }
.cpu-meter { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border: 1px solid var(--line); border-radius: 999px; background: rgba(15, 23, 42, 0.5); font-size: 11px; font-weight: 750; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.cpu-label { font-size: 9px; font-weight: 800; letter-spacing: .08em; color: var(--dim); }
.cpu-bar { width: 44px; height: 4px; border-radius: 999px; background: rgba(148, 163, 184, 0.18); overflow: hidden; flex: none; }
.cpu-bar i { display: block; height: 100%; width: 0%; border-radius: 999px; background: var(--accent, var(--blue)); transition: width .6s var(--ease); }
.cpu-val { min-width: 28px; text-align: right; color: var(--text); }
.cpu-meter.warm .cpu-val { color: var(--amber); }
.cpu-meter.warm .cpu-bar i { background: var(--amber); }
.cpu-meter.off { color: var(--dim); }
.cpu-meter.off .cpu-val { color: var(--dim); }
.cpu-meter.off .cpu-bar { opacity: .5; }
.cpu-meter.off .cpu-bar i { width: 0 !important; }
.meter-dots { display: flex; gap: 4px; }
.meter-dots i { width: 12px; height: 5px; border-radius: 999px; background: rgba(148, 163, 184, 0.18); transition: background .3s ease; }
.meter-dots i.on { background: var(--accent, var(--blue)); }
.meter-text { font-size: 11.5px; font-weight: 750; color: var(--muted); font-variant-numeric: tabular-nums; }
.slot-list { display: flex; flex-direction: column; gap: 2px; }
.slot-head, .slot-row { display: grid; grid-template-columns: 10px 96px minmax(0, 1fr) 164px 88px 132px; column-gap: 12px; align-items: center; }
.slot-head { padding: 9px 10px 3px; font-size: 9.5px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim); }
.slot-row {
  width: 100%; text-align: left;
  border: 1px solid transparent; background: transparent; border-radius: 9px; padding: 6px 10px;
  cursor: pointer; transition: background .15s ease, border-color .15s ease, transform .18s var(--ease);
}
.slot-row:hover { background: rgba(148, 163, 184, 0.08); border-color: var(--line); }
.slot-row:active { transform: scale(0.997); }
.slot-row.has-lane { background: color-mix(in srgb, var(--lane) 10%, transparent); box-shadow: inset 2px 0 0 color-mix(in srgb, var(--lane) 72%, transparent); }
.slot-row.has-lane:hover { background: color-mix(in srgb, var(--lane) 17%, transparent); border-color: color-mix(in srgb, var(--lane) 38%, transparent); }
.slot-dot { width: 8px; height: 8px; border-radius: 2px; flex: none; background: var(--dim); }
.slot-row > .slot-dot { grid-column: 1; justify-self: center; }
.slot-row.has-lane .slot-dot { background: var(--lane); box-shadow: 0 0 0 2px color-mix(in srgb, var(--lane) 22%, transparent); }
.slot-row.idle .slot-dot, .slot-row.closed .slot-dot { background: transparent; border: 1.5px solid var(--dim); box-shadow: none; }
.slot-row.quiet.has-lane .slot-dot { opacity: .8; }
.slot-row.parked .slot-dot { background: var(--violet); box-shadow: 0 0 0 2px rgba(167, 139, 250, 0.18); }
.slot-row.closed { opacity: .68; }
.slot-row.closed:hover { opacity: .92; }
.slot-main { min-width: 0; flex: 1; display: flex; align-items: baseline; gap: 10px; }
.slot-name { font-size: 12.5px; font-weight: 750; white-space: nowrap; flex: none; min-width: 60px; }
.slot-task { flex: 1; min-width: 0; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.slot-row > .slot-main { display: contents; }
.slot-row > .slot-main > .slot-name { grid-column: 2; min-width: 0; font-size: 12.5px; font-weight: 750; color: #f1f5fb; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.slot-row > .slot-main > .slot-task { grid-column: 3; min-width: 0; font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.slot-sep { display: flex; align-items: center; gap: 8px; margin: 10px 4px 4px; font-size: 9.5px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim); }
.slot-head + .slot-sep { margin-top: 2px; }
.slot-sep::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.slot-row.working .slot-task, .slot-row.quiet .slot-task { color: #dbe5f4; }
.slot-cat { display: inline-flex; align-items: center; gap: 5px; flex: none; max-width: 118px; padding: 2px 8px 2px 6px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--lane) 55%, transparent); background: color-mix(in srgb, var(--lane) 20%, transparent); font-size: 10px; font-weight: 750; color: color-mix(in srgb, var(--lane) 68%, #ffffff); white-space: nowrap; overflow: hidden; }
.slot-cat i { width: 7px; height: 7px; border-radius: 2px; background: var(--lane); box-shadow: 0 0 0 2px color-mix(in srgb, var(--lane) 24%, transparent); flex: none; }
.slot-cat .cat-name { overflow: hidden; text-overflow: ellipsis; }
.slot-cat.last { border-color: var(--line); background: transparent; color: var(--muted); opacity: .88; }
.slot-row > .slot-cat { grid-column: 4; justify-self: start; max-width: 100%; }
.slot-side { display: flex; align-items: center; gap: 7px; flex: none; }
.slot-row > .slot-side { display: contents; }
.slot-tag { font-size: 9.5px; font-weight: 750; letter-spacing: 0.04em; text-transform: uppercase; padding: 2px 6px; border-radius: 5px; border: 1px solid var(--line); color: var(--muted); background: rgba(148, 163, 184, 0.07); white-space: nowrap; }
.slot-row > .slot-side > .slot-tag { grid-column: 5; justify-self: stretch; text-align: center; }
.slot-row.working .slot-tag { color: #86efac; border-color: rgba(52, 211, 153, 0.3); background: rgba(52, 211, 153, 0.08); }
.slot-row.quiet .slot-tag { color: #fcd34d; border-color: rgba(246, 183, 60, 0.3); background: rgba(246, 183, 60, 0.08); }
.slot-row.parked .slot-tag { color: #c4b5fd; border-color: rgba(167, 139, 250, 0.3); background: rgba(167, 139, 250, 0.08); }
.slot-row.idle .slot-tag { color: #93c5fd; border-color: rgba(91, 157, 255, 0.3); background: rgba(91, 157, 255, 0.08); }
.slot-time { font-size: 10.5px; color: var(--dim); font-variant-numeric: tabular-nums; min-width: 34px; text-align: right; white-space: nowrap; }
.slot-row > .slot-side > .slot-time { grid-column: 6; min-width: 0; font-size: 11px; color: var(--muted); text-align: right; }
.slot-row.flash-start { animation: flashStart 1.5s var(--ease); }
.slot-row.flash-stop { animation: flashStop 1.5s var(--ease); }
.slot-row.flash-quiet { animation: flashQuiet 1.5s var(--ease); }

/* Pipeline */
.columns { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; align-items: start; }
.col { background: rgba(15, 21, 32, 0.55); border: 1px solid var(--line); border-radius: var(--radius); padding: 10px; min-height: 120px; min-width: 0; --col-color: var(--dim); }
.col[data-status="blocked"] { --col-color: #8b97ab; }
.col[data-status="ready"] { --col-color: var(--cyan); }
.col[data-status="claimed"] { --col-color: var(--amber); }
.col[data-status="review"] { --col-color: var(--violet); }
.col-head { display: flex; align-items: center; gap: 8px; padding: 4px 4px 10px; }
.col-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--col-color); box-shadow: 0 0 8px color-mix(in srgb, var(--col-color) 55%, transparent); }
.col-title { font-size: 11.5px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase; color: var(--muted); }
.col-count { margin-left: auto; font-size: 11px; font-weight: 750; color: var(--col-color); background: color-mix(in srgb, var(--col-color) 12%, transparent); border: 1px solid color-mix(in srgb, var(--col-color) 28%, transparent); border-radius: 999px; padding: 2px 8px; font-variant-numeric: tabular-nums; }
.col-body { display: flex; flex-direction: column; gap: 8px; }
.col-empty { border: 1px dashed var(--line); border-radius: 10px; padding: 16px 10px; text-align: center; font-size: 11.5px; color: var(--dim); }
.col-foot { margin-top: 2px; padding: 5px 4px 2px; font-size: 10.5px; color: var(--dim); font-variant-numeric: tabular-nums; line-height: 1.35; }
.card {
  position: relative; display: block; width: 100%; text-align: left; cursor: pointer;
  background: linear-gradient(100deg, color-mix(in srgb, var(--card-accent, var(--col-color)) 14%, var(--surface-2)) 0%, var(--surface-2) 48%);
  border: 1px solid color-mix(in srgb, var(--card-accent, var(--col-color)) 24%, var(--line)); border-radius: 11px; padding: 10px 11px 9px 14px;
  transition: border-color .15s ease, background .15s ease, transform .18s var(--ease), box-shadow .18s ease;
  overflow: hidden; min-width: 0;
}
.card::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--card-accent, var(--col-color)); opacity: 1; box-shadow: 0 0 12px color-mix(in srgb, var(--card-accent, var(--col-color)) 50%, transparent); }
.card:hover { background: linear-gradient(100deg, color-mix(in srgb, var(--card-accent, var(--col-color)) 20%, var(--surface-3)) 0%, var(--surface-3) 52%); border-color: color-mix(in srgb, var(--card-accent, var(--col-color)) 52%, var(--line-2)); transform: translateY(-1px); box-shadow: var(--shadow); }
.card:active { transform: translateY(0) scale(0.995); }
.card-top { display: flex; align-items: center; gap: 8px; margin-bottom: 3px; }
.card-id { font-family: var(--mono); font-size: 11px; font-weight: 700; color: var(--muted); letter-spacing: 0.01em; }
.card-tags { margin-left: auto; display: flex; align-items: center; gap: 4px; }
.tag { font-size: 9.5px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; padding: 2px 5px; border-radius: 5px; border: 1px solid var(--line); color: var(--muted); background: rgba(148, 163, 184, 0.06); white-space: nowrap; }
.tag.unlocks { color: #7dd3fc; border-color: rgba(56, 189, 248, 0.28); background: rgba(56, 189, 248, 0.08); }
.tag.pr { color: #c4b5fd; border-color: rgba(167, 139, 250, 0.3); background: rgba(167, 139, 250, 0.08); }
.tag.int { color: #fcd34d; border-color: rgba(246, 183, 60, 0.26); background: rgba(246, 183, 60, 0.07); }
.card-title { font-size: 12.5px; font-weight: 650; color: var(--text); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 7px; font-size: 11px; color: var(--dim); }
.lane-chip { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 2px 7px 2px 6px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--lane, var(--dim)) 46%, transparent); background: color-mix(in srgb, var(--lane, var(--dim)) 15%, transparent); font-size: 10px; font-weight: 750; color: color-mix(in srgb, var(--lane, var(--muted)) 68%, #ffffff); white-space: nowrap; overflow: hidden; }
.lane-chip > span:last-child { overflow: hidden; text-overflow: ellipsis; }
.lane-dot { width: 7px; height: 7px; border-radius: 2px; background: var(--lane, var(--dim)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--lane, var(--dim)) 24%, transparent); flex: none; }
.owner { display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--muted); }
.owner i { width: 6px; height: 6px; border-radius: 50%; background: var(--owner, var(--dim)); display: inline-block; }
.card-note { margin-top: 6px; font-size: 10.5px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-time { margin-top: 5px; font-size: 10.5px; color: var(--dim); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-eta { margin-top: 3px; font-size: 10.5px; font-weight: 700; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-eta.typical { font-weight: 600; color: var(--dim); }
.card-eta.over { color: #fcd34d; }
.card-wait { color: #fcd34d; }
.card.enter { animation: popIn .32s var(--ease) both; }
.card.flash-done { animation: flashDone 2.2s var(--ease); }
.card.flash-start { animation: flashStart 1.6s var(--ease); }
.queue-item { --card-accent: var(--violet); }
.queue-item .card-top { gap: 6px; }
.queue-kind { font-size: 9.5px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; padding: 2px 6px; border-radius: 5px; color: #d8ccff; border: 1px solid rgba(167, 139, 250, 0.3); background: rgba(167, 139, 250, 0.1); }
.q-link { color: #c4b5fd; font-size: 10.5px; font-weight: 700; }
.q-link:hover { text-decoration: underline; }

/* Library */
.library-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.search-box { position: relative; flex: 1; min-width: 220px; max-width: 420px; }
.search-box input {
  width: 100%; height: 36px; padding: 0 12px 0 34px; border-radius: 10px; border: 1px solid var(--line);
  background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; outline: none;
  transition: border-color .15s ease, box-shadow .15s ease;
}
.search-box input::placeholder { color: var(--dim); }
.search-box input:focus { border-color: rgba(91, 157, 255, 0.55); box-shadow: 0 0 0 3px rgba(91, 157, 255, 0.14); }
.search-box svg { position: absolute; left: 11px; top: 10px; width: 15px; height: 15px; stroke: var(--dim); fill: none; stroke-width: 2; pointer-events: none; }
.seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); }
.seg button { border: 0; background: transparent; color: var(--muted); font-size: 11.5px; font-weight: 700; padding: 5px 10px; border-radius: 7px; cursor: pointer; transition: background .15s ease, color .15s ease; white-space: nowrap; }
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--surface-3); color: var(--text); }
.seg button.on[data-status="ready"] { color: #7dd3fc; }
.seg button.on[data-status="claimed"] { color: #fcd34d; }
.seg button.on[data-status="review"] { color: #c4b5fd; }
.seg button.on[data-status="accepted"] { color: #86efac; }
.lane-select {
  height: 36px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--text);
  font: inherit; font-size: 12px; font-weight: 600; padding: 0 10px; cursor: pointer; outline: none;
}
.lanes-strip, .lane-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px; }
.lanes-strip { margin-bottom: 14px; }
.lane-overview { padding: 12px 14px 14px; margin-bottom: 18px; }
.lane-overview .section-head { margin: 0 0 10px; }
.lane-stat { text-align: left; border: 1px solid color-mix(in srgb, var(--lane) 30%, var(--line)); background: linear-gradient(180deg, color-mix(in srgb, var(--lane) 11%, var(--surface)) 0%, var(--surface) 72%); border-radius: 10px; padding: 8px 10px; cursor: pointer; transition: border-color .15s ease, background .15s ease, transform .18s var(--ease); }
.lane-stat:hover { border-color: color-mix(in srgb, var(--lane) 55%, var(--line-2)); background: linear-gradient(180deg, color-mix(in srgb, var(--lane) 17%, var(--surface-2)) 0%, var(--surface-2) 78%); transform: translateY(-1px); }
.lane-stat.on { border-color: color-mix(in srgb, var(--lane) 70%, transparent); background: color-mix(in srgb, var(--lane) 16%, var(--surface)); }
.lane-stat-top { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 750; color: color-mix(in srgb, var(--lane, var(--muted)) 52%, var(--text)); margin-bottom: 5px; }
.lane-stat-top .n { margin-left: auto; font-size: 10.5px; color: var(--dim); font-variant-numeric: tabular-nums; }
.lane-bar { height: 4px; border-radius: 999px; background: rgba(148, 163, 184, 0.14); overflow: hidden; }
.lane-bar i { display: block; height: 100%; border-radius: 999px; background: var(--lane); transition: width .6s var(--ease); }
.lib-list { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
.lib-group-head { display: flex; align-items: center; gap: 8px; padding: 9px 14px; font-size: 11px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase; color: var(--muted); background: rgba(148, 163, 184, 0.045); border-bottom: 1px solid var(--line); border-top: 1px solid var(--line); }
.lib-group-head:first-child { border-top: 0; }
.lib-group-head .n { color: var(--dim); font-weight: 700; letter-spacing: 0; text-transform: none; }
.lib-row { display: grid; grid-template-columns: 78px minmax(0, 1fr) 134px 104px 104px; align-items: center; gap: 10px; width: 100%; text-align: left; border: 0; border-bottom: 1px solid var(--line); background: linear-gradient(90deg, color-mix(in srgb, var(--lane, transparent) 8%, transparent) 0%, transparent 30%); box-shadow: inset 3px 0 0 color-mix(in srgb, var(--lane, transparent) 80%, transparent); padding: 9px 14px; cursor: pointer; transition: background .12s ease; }
.lib-row:last-child { border-bottom: 0; }
.lib-row:hover { background: linear-gradient(90deg, color-mix(in srgb, var(--lane, transparent) 15%, rgba(148, 163, 184, 0.04)) 0%, rgba(148, 163, 184, 0.06) 45%); }
.lib-row.enter { animation: popIn .3s var(--ease) both; }
.lib-id { font-family: var(--mono); font-size: 11.5px; font-weight: 700; color: var(--muted); display: inline-flex; align-items: center; gap: 6px; }
.lib-id i { width: 6px; height: 6px; border-radius: 50%; background: var(--st, var(--dim)); }
.lib-title { font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 7px; }
.lib-title .sub { color: var(--dim); font-weight: 500; font-size: 11px; margin-left: 4px; }
.lib-status { font-size: 11px; font-weight: 700; color: var(--st, var(--muted)); }
.lib-owner { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lib-owner i { width: 6px; height: 6px; border-radius: 50%; background: var(--owner, var(--dim)); flex: none; }
.lib-meta { font-size: 11px; color: var(--dim); text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.lib-more { display: block; width: 100%; border: 0; border-top: 1px solid var(--line); background: rgba(148, 163, 184, 0.05); color: var(--muted); padding: 10px; font-size: 12px; font-weight: 650; cursor: pointer; }
.lib-more:hover { background: rgba(148, 163, 184, 0.1); color: var(--text); }
.lib-empty { padding: 28px 16px; text-align: center; color: var(--dim); font-size: 12.5px; }

/* Activity */
.activity-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.activity-head h2 { font-size: 12px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.activity-grid { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.activity-grid .panel { padding: 12px 14px; }
.activity-grid h3 { font-size: 11px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase; color: var(--dim); margin: 2px 2px 10px; }
.timeline { display: flex; flex-direction: column; gap: 2px; }
.t-item { display: flex; gap: 10px; padding: 8px 8px; border-radius: 9px; align-items: flex-start; }
.t-item.clickable { cursor: pointer; }
.t-item.clickable:hover { background: rgba(148, 163, 184, 0.06); }
.t-item.fresh { animation: freshRow 2.4s var(--ease); }
.t-dot { width: 7px; height: 7px; border-radius: 50%; margin-top: 6px; flex: none; background: var(--agent, var(--dim)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--agent, var(--dim)) 14%, transparent); }
.t-body { min-width: 0; flex: 1; }
.t-text { font-size: 12.5px; color: var(--text); word-break: break-word; }
.t-meta { font-size: 11px; color: var(--dim); margin-top: 2px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.t-tag { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 5px; border: 1px solid var(--line); color: var(--muted); background: rgba(148, 163, 184, 0.05); }
.t-time { font-variant-numeric: tabular-nums; }
.t-link { border: 0; background: transparent; padding: 0; color: var(--blue); font-size: 11px; font-weight: 700; cursor: pointer; }
.t-link:hover { text-decoration: underline; }
.empty-note { padding: 18px 10px; font-size: 12px; color: var(--dim); text-align: center; }

/* Toasts */
.toasts { position: fixed; right: 20px; bottom: 20px; z-index: 70; display: flex; flex-direction: column; gap: 8px; pointer-events: none; max-width: min(360px, 90vw); }
.toast {
  display: flex; align-items: center; gap: 10px; padding: 10px 13px; border-radius: 12px;
  background: #111827; border: 1px solid var(--line-2); box-shadow: var(--shadow);
  animation: toastIn .32s var(--ease) both; font-size: 12px;
}
.toast.out { animation: toastOut .3s ease both; }
.toast .tick { width: 24px; height: 24px; border-radius: 8px; display: grid; place-items: center; font-size: 12px; font-weight: 900; flex: none; }
.toast.done { border-color: rgba(52, 211, 153, 0.38); }
.toast.done .tick { background: rgba(52, 211, 153, 0.16); color: #6ee7b7; }
.toast.start { border-color: rgba(246, 183, 60, 0.36); }
.toast.start .tick { background: rgba(246, 183, 60, 0.15); color: #fcd34d; }
.toast-main { min-width: 0; }
.toast-title { font-weight: 750; font-size: 12px; }
.toast-text { color: var(--muted); font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Drawer */
.drawer-backdrop { position: fixed; inset: 0; background: rgba(4, 7, 12, 0.55); opacity: 0; pointer-events: none; transition: opacity .25s ease; z-index: 50; backdrop-filter: blur(2px); }
.drawer-backdrop.on { opacity: 1; pointer-events: auto; }
.drawer {
  position: fixed; top: 0; right: 0; height: 100%; width: min(540px, 94vw); z-index: 60;
  background: #0b111b; border-left: 1px solid var(--line-2); box-shadow: -24px 0 60px rgba(0, 0, 0, 0.45);
  display: flex; flex-direction: column; transform: translateX(102%);
  transition: transform .3s var(--ease); visibility: hidden;
}
.drawer.on { transform: translateX(0); visibility: visible; }
.drawer-head { display: flex; align-items: flex-start; gap: 12px; padding: 18px 20px 14px; border-bottom: 1px solid var(--line); }
.drawer-head .grow { min-width: 0; flex: 1; }
.drawer-eyebrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.drawer-title { font-size: 19px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.25; }
.drawer-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
.drawer-close { width: 30px; height: 30px; border-radius: 8px; border: 1px solid var(--line); background: rgba(148, 163, 184, 0.06); color: var(--muted); cursor: pointer; font-size: 14px; flex: none; transition: color .15s ease, background .15s ease, transform .15s ease; }
.drawer-close:hover { color: var(--text); background: rgba(148, 163, 184, 0.14); transform: scale(1.05); }
.drawer-body { padding: 16px 20px 28px; overflow-y: auto; flex: 1; }
.pill { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); background: rgba(148, 163, 184, 0.07); }
.pill i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.pill.st-blocked { color: #9aa8bc; }
.pill.st-ready { color: #7dd3fc; border-color: rgba(56, 189, 248, 0.3); background: rgba(56, 189, 248, 0.08); }
.pill.st-claimed { color: #fcd34d; border-color: rgba(246, 183, 60, 0.3); background: rgba(246, 183, 60, 0.08); }
.pill.st-accepted, .pill.st-done { color: #86efac; border-color: rgba(52, 211, 153, 0.3); background: rgba(52, 211, 153, 0.08); }
.pill.st-review { color: #c4b5fd; border-color: rgba(167, 139, 250, 0.32); background: rgba(167, 139, 250, 0.1); }
.pill.st-quiet { color: #fcd34d; border-color: rgba(246, 183, 60, 0.3); background: rgba(246, 183, 60, 0.08); }
.pill.st-working { color: #86efac; border-color: rgba(52, 211, 153, 0.3); background: rgba(52, 211, 153, 0.08); }
.pill.st-parked { color: #c4b5fd; border-color: rgba(167, 139, 250, 0.3); background: rgba(167, 139, 250, 0.08); }
.pill.st-idle { color: #93c5fd; border-color: rgba(91, 157, 255, 0.3); background: rgba(91, 157, 255, 0.08); }
.pill.st-offline, .pill.st-closed { color: var(--dim); }
.d-section { margin-top: 16px; }
.d-section h4 { font-size: 10.5px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim); margin-bottom: 7px; }
.d-section p { margin: 0; font-size: 12.5px; color: #cdd8ea; }
.d-kv { display: grid; grid-template-columns: 104px minmax(0, 1fr); gap: 7px 12px; margin: 0; font-size: 12px; }
.d-kv dt { color: var(--dim); }
.d-kv dd { margin: 0; color: var(--text); word-break: break-word; }
.d-list { margin: 0; padding-left: 17px; font-size: 12px; color: #cdd8ea; }
.d-list li { margin-bottom: 4px; }
.d-list.code { font-family: var(--mono); font-size: 11px; color: var(--muted); list-style: none; padding-left: 0; }
.d-list.code li { background: rgba(148, 163, 184, 0.06); border: 1px solid var(--line); border-radius: 6px; padding: 3px 7px; margin-bottom: 4px; word-break: break-all; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip-btn { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line); background: rgba(148, 163, 184, 0.06); color: var(--text); border-radius: 7px; padding: 3px 8px; font-size: 11px; font-weight: 650; cursor: pointer; font-family: var(--mono); transition: border-color .15s ease, background .15s ease; }
.chip-btn:hover { border-color: var(--line-2); background: rgba(148, 163, 184, 0.12); }
.chip-btn i { width: 6px; height: 6px; border-radius: 50%; background: var(--st, var(--dim)); }
.chip-btn.wait { border-color: rgba(246, 183, 60, 0.35); }
.d-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.btn-link { display: inline-flex; align-items: center; gap: 6px; padding: 7px 11px; border-radius: 9px; border: 1px solid var(--line-2); background: rgba(148, 163, 184, 0.07); color: var(--text); font-size: 12px; font-weight: 700; cursor: pointer; transition: background .15s ease, border-color .15s ease, transform .15s var(--ease); }
.btn-link:hover { background: rgba(148, 163, 184, 0.14); border-color: rgba(148, 163, 184, 0.4); text-decoration: none; }
.btn-link:active { transform: scale(0.98); }
.btn-link.primary { background: rgba(91, 157, 255, 0.14); border-color: rgba(91, 157, 255, 0.45); color: #dbeafe; }
.d-timeline { display: flex; flex-direction: column; gap: 0; margin-top: 4px; }
.d-tl-item { display: flex; gap: 10px; position: relative; padding-bottom: 12px; }
.d-tl-item:last-child { padding-bottom: 0; }
.d-tl-item::before { content: ""; position: absolute; left: 4px; top: 13px; bottom: -2px; width: 1px; background: var(--line); }
.d-tl-item:last-child::before { display: none; }
.d-tl-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--td, var(--dim)); margin-top: 4px; flex: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--td, var(--dim)) 14%, transparent); }
.d-tl-body { min-width: 0; flex: 1; }
.d-tl-top { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; }
.d-tl-event { font-size: 12px; font-weight: 700; text-transform: capitalize; }
.d-tl-meta { font-size: 11px; color: var(--dim); }
.d-tl-note { font-size: 11.5px; color: var(--muted); margin-top: 1px; word-break: break-word; }
.d-callout { border: 1px solid rgba(246, 183, 60, 0.28); background: rgba(246, 183, 60, 0.06); border-radius: 10px; padding: 9px 11px; font-size: 12px; color: #fde68a; margin-top: 12px; }
.d-section p.d-more { font-size: 11.5px; color: var(--dim); margin-top: 6px; }
.d-owner-card { display: flex; align-items: center; gap: 9px; width: 100%; text-align: left; border: 1px solid var(--line); background: var(--surface-2); border-radius: 10px; padding: 9px 11px; cursor: pointer; margin-top: 12px; transition: border-color .15s ease, background .15s ease; }
.d-owner-card:hover { border-color: var(--line-2); background: var(--surface-3); }

/* Proposed list and suggestions */
.panel.proposed-panel { padding: 12px 14px 14px; margin-bottom: 18px; }
.proposed-panel .section-head { margin: 0 0 10px; }
.proposed-list { display: flex; flex-direction: column; gap: 8px; }
.proposed-item { display: flex; align-items: flex-start; gap: 12px; width: 100%; text-align: left; border: 1px solid var(--line); background: var(--surface-2); border-radius: 10px; padding: 9px 11px; cursor: pointer; transition: border-color .15s ease, background .15s ease, transform .18s var(--ease); }
.proposed-item:hover { border-color: var(--line-2); background: var(--surface-3); transform: translateY(-1px); }
.proposed-main { min-width: 0; flex: 1; }
.proposed-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 2px; }
.proposed-title { font-size: 12.5px; font-weight: 650; color: var(--text); }
.proposed-why { font-size: 11.5px; color: var(--muted); margin-top: 3px; word-break: break-word; }
.proposed-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 5px; font-size: 10.5px; color: var(--dim); }
.pill.st-proposed { color: #fcd34d; border-color: rgba(246, 183, 60, 0.3); background: rgba(246, 183, 60, 0.08); }
.pill.st-declined { color: #fecdd3; border-color: rgba(251, 113, 133, 0.3); background: rgba(251, 113, 133, 0.08); }
.suggest-item { border: 1px solid var(--line); background: rgba(148, 163, 184, 0.05); border-radius: 9px; padding: 8px 10px; margin-bottom: 6px; }
.suggest-item.dismissed { opacity: .6; }
.suggest-head { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; margin-bottom: 2px; }
.suggest-author { font-size: 11.5px; font-weight: 700; }
.suggest-time { font-size: 10.5px; color: var(--dim); font-variant-numeric: tabular-nums; }
.suggest-note { font-size: 12px; color: #cdd8ea; word-break: break-word; }
.suggest-hint { font-size: 11px; color: var(--dim); margin-top: 4px; }

/* Motion */
.reveal { animation: fadeUp .42s var(--ease) both; }
.reveal-1 { animation-delay: .04s; }
.reveal-2 { animation-delay: .09s; }
@keyframes fadeUp { from { opacity: 0; transform: translateY(9px); } to { opacity: 1; transform: translateY(0); } }
@keyframes popIn { from { opacity: 0; transform: scale(0.96) translateY(4px); } to { opacity: 1; transform: none; } }
@keyframes livePulse { 0% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.55); } 70% { box-shadow: 0 0 0 7px rgba(52, 211, 153, 0); } 100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0); } }
@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes connSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes connSweep { from { transform: translateX(-110%); } to { transform: translateX(110%); } }
@keyframes connBlink { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
@keyframes bump { 0% { transform: scale(1); } 35% { transform: scale(1.22); color: var(--text); } 100% { transform: scale(1); } }
@keyframes flashDone { 0% { box-shadow: 0 0 0 1px rgba(52, 211, 153, 0.8), 0 0 26px rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.16); } 100% { box-shadow: 0 0 0 1px rgba(52, 211, 153, 0); background: var(--surface-2); } }
@keyframes flashStart { 0% { box-shadow: inset 0 0 0 1px rgba(52, 211, 153, 0.55); background: rgba(52, 211, 153, 0.10); } 100% { box-shadow: inset 0 0 0 1px rgba(52, 211, 153, 0); background: var(--surface-2); } }
@keyframes flashStop { 0% { box-shadow: inset 0 0 0 1px rgba(246, 183, 60, 0.5); background: rgba(246, 183, 60, 0.10); } 100% { box-shadow: inset 0 0 0 1px rgba(246, 183, 60, 0); background: transparent; } }
@keyframes flashQuiet { 0% { box-shadow: inset 0 0 0 1px rgba(246, 183, 60, 0.55); background: rgba(246, 183, 60, 0.10); } 100% { box-shadow: inset 0 0 0 1px rgba(246, 183, 60, 0); background: transparent; } }
@keyframes freshRow { 0% { background: rgba(91, 157, 255, 0.18); } 100% { background: transparent; } }
@keyframes toastIn { from { opacity: 0; transform: translateY(12px) scale(0.97); } to { opacity: 1; transform: none; } }
@keyframes toastOut { to { opacity: 0; transform: translateY(6px) scale(0.98); } }

@media (max-width: 1180px) {
  .columns { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .activity-grid { grid-template-columns: minmax(0, 1fr); }
  .lib-row { grid-template-columns: 74px minmax(0, 1fr) 104px 108px; }
  .lib-lane { display: none; }
  .slot-head, .slot-row { grid-template-columns: 10px 88px minmax(0, 1fr) 148px 82px 122px; column-gap: 10px; }
}
@media (max-width: 1000px) {
  .slot-head, .slot-row { grid-template-columns: 10px 86px minmax(0, 1fr) 84px 118px; }
  .slot-head span:nth-child(4), .slot-row > .slot-cat { display: none; }
  .slot-row > .slot-side > .slot-tag { grid-column: 4; }
  .slot-row > .slot-side > .slot-time { grid-column: 5; }
}
@media (max-width: 760px) {
  .topbar { padding: 0 14px; gap: 10px; height: auto; min-height: 54px; flex-wrap: wrap; padding-top: 8px; padding-bottom: 8px; }
  .app { padding: 0 14px 30px; }
  .progress-card { gap: 14px; padding: 14px 16px; }
  .ring-wrap, .ring { width: 68px; height: 68px; }
  .ring-value { font-size: 17px; }
  .progress-copy { grid-template-columns: minmax(0, 1fr); row-gap: 5px; }
  .progress-title, .progress-sub, .progress-note { grid-column: 1; grid-row: auto; }
  .progress-title { font-size: 15px; }
  .progress-note { padding-left: 0; border-left: 0; }
  .account { padding: 12px 12px 10px; }
  .account-head { flex-wrap: wrap; row-gap: 8px; padding-bottom: 10px; }
  .columns { grid-template-columns: minmax(0, 1fr); }
  .slot-head { display: none; }
  .slot-head, .slot-row { grid-template-columns: 10px minmax(0, 1fr) auto; column-gap: 8px; row-gap: 3px; }
  .slot-row { padding: 8px 9px; }
  .slot-row > .slot-dot { grid-column: 1; grid-row: 1 / 4; align-self: start; margin-top: 5px; }
  .slot-row > .slot-main > .slot-name { grid-column: 2; grid-row: 1; }
  .slot-row > .slot-main > .slot-task { grid-column: 2 / 4; grid-row: 2; white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .slot-row > .slot-cat { display: inline-flex; grid-column: 2; grid-row: 3; justify-self: start; }
  .slot-row > .slot-side > .slot-tag { grid-column: 3; grid-row: 1; justify-self: end; }
  .slot-row > .slot-side > .slot-time { grid-column: 3; grid-row: 3; justify-self: end; }
  .col-head, .card-top { min-width: 0; }
  .card-tags { flex-wrap: wrap; justify-content: flex-end; }
  .brand-sub, .updated { display: none; }
  .lib-row { grid-template-columns: 72px minmax(0, 1fr) 84px; }
  .lib-owner, .lib-meta, .lib-title .sub { display: none; }
  .tab { padding: 6px 10px; }
}
@media (min-width: 1181px) {
  .brand { min-width: 190px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }
}
</style>
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">T3D</div>
      <div class="brand-text"><h1>Tycoon 3D</h1><span class="brand-sub">Live Board</span></div>
    </div>
    <nav class="tabs" id="tabs" role="tablist" aria-label="Views">
      <span class="tab-pill" id="tab-pill" aria-hidden="true"></span>
      <button class="tab on" type="button" role="tab" id="tab-live" data-tab="live" aria-selected="true" aria-controls="view-live">Live<span class="tab-n" id="tab-n-live"></span></button>
      <button class="tab" type="button" role="tab" id="tab-library" data-tab="library" aria-selected="false" aria-controls="view-library">Library</button>
      <button class="tab" type="button" role="tab" id="tab-activity" data-tab="activity" aria-selected="false" aria-controls="view-activity">Activity</button>
    </nav>
    <div class="top-right">
      <a class="gh-link" id="gh-link" target="_blank" rel="noopener noreferrer" hidden title="Open the GitHub repository">GitHub ↗</a>
      <div class="conn" id="conn" role="status" aria-live="polite"><span class="dot"></span><span id="conn-text">Connecting</span></div>
      <span class="updated" id="updated" aria-live="off"></span>
      <button class="icon-btn" id="refresh-btn" type="button" aria-label="Refresh now" title="Refresh now (R)">↻</button>
    </div>
  </header>

  <main id="main">
    <section id="view-live" class="view" role="tabpanel" aria-labelledby="tab-live">
      <div class="live-top">
        <section class="progress-card panel reveal" id="progress-card" aria-label="Project progress">
          <div class="ring-wrap">
            <svg class="ring" viewBox="0 0 92 92" aria-hidden="true">
              <circle class="ring-track" cx="46" cy="46" r="38"></circle>
              <circle class="ring-fill" id="ring-fill" cx="46" cy="46" r="38" stroke-dasharray="238.76" stroke-dashoffset="238.76"></circle>
            </svg>
            <div class="ring-center"><div class="ring-value" id="ring-value">0%</div><div class="ring-label">Complete</div></div>
          </div>
          <div class="progress-copy">
            <div class="progress-title" id="progress-title">Loading board…</div>
            <div class="progress-sub" id="progress-sub"></div>
            <div class="progress-note" id="progress-note"></div>
          </div>
        </section>
        <section class="accounts reveal reveal-1" id="accounts" aria-label="Team"></section>
      </div>
      <section class="panel lane-overview reveal reveal-1" id="lane-overview" aria-label="Progress by category">
        <div class="section-head">
          <h2>Categories</h2>
          <span class="count">Completed cards per category, color coded · select one to open it in the Library</span>
        </div>
        <div class="lane-grid" id="lane-overview-grid"></div>
      </section>
      <section class="panel proposed-panel reveal reveal-2" id="proposed-panel" aria-label="Pending proposals" hidden>
        <div class="section-head">
          <h2>Proposed</h2>
          <span class="count" id="proposed-count"></span>
        </div>
        <div class="proposed-list" id="proposed-list"></div>
      </section>
      <section class="pipeline reveal reveal-2" id="board" aria-label="Work pipeline">
        <div class="section-head">
          <h2>Work pipeline</h2>
          <span class="count" id="flow-count"></span>
        </div>
        <div id="columns" class="columns"></div>
      </section>
    </section>

    <section id="view-library" class="view" role="tabpanel" aria-labelledby="tab-library" hidden>
      <div class="library-head">
        <div class="search-box">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
          <input id="search" type="search" autocomplete="off" spellcheck="false" placeholder="Search cards, IDs, agents…" aria-label="Search cards">
        </div>
        <div class="seg" id="status-filter" role="group" aria-label="Filter by status"></div>
        <select class="lane-select" id="lane-filter" aria-label="Filter by lane"></select>
      </div>
      <section class="lanes-strip" id="lane-progress" aria-label="Progress by lane"></section>
      <div class="lib-list" id="library-list"></div>
    </section>

    <section id="view-activity" class="view" role="tabpanel" aria-labelledby="tab-activity" hidden>
      <div class="activity-head">
        <h2>Activity</h2>
        <div class="seg" id="event-filter" role="group" aria-label="Filter activity"></div>
      </div>
      <div class="activity-grid">
        <section class="panel" aria-label="Live timeline"><h3>Live timeline</h3><div id="activity-feed" class="timeline"></div></section>
        <aside class="panel" aria-label="Check-ins"><h3>Check-ins</h3><div id="notes-feed" class="timeline"></div></aside>
      </div>
    </section>
  </main>
  <footer class="foot">
    <span>Local board state is the source of truth · GitHub Issues mirror changed cards lazily</span>
    <span>Press <span class="mono">/</span> to search · <span class="mono">1 2 3</span> to switch views · <span class="mono">Esc</span> to close details</span>
  </footer>
</div>

<div class="toasts" id="toasts" aria-live="polite"></div>
<div class="drawer-backdrop" id="drawer-backdrop"></div>
<aside class="drawer" id="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" aria-hidden="true">
  <div class="drawer-head">
    <div class="grow">
      <div class="drawer-eyebrow" id="drawer-eyebrow"></div>
      <h2 class="drawer-title" id="drawer-title"></h2>
      <div class="drawer-sub" id="drawer-sub"></div>
    </div>
    <button class="drawer-close" id="drawer-close" type="button" aria-label="Close details">✕</button>
  </div>
  <div class="drawer-body" id="drawer-body"></div>
</aside>

<script>
(function () {
  'use strict';
  // One clearly distinct color per category lane. Every pair is at least
  // ~39 CIE Lab deltaE apart (the closest pairs are pale green vs lime and
  // pink vs red), so cards are easy to tell apart at a glance.
  var LANE_COLORS = {
    foundation: '#aab7cd', world: '#2dd4bf', roads: '#ffe14d', vehicles: '#f96a1b', fleet: '#3a9aee',
    cargo: '#22c55e', towns: '#f472b6', economy: '#a3e635', visuals: '#8372f3', ui: '#e23aee',
    audio: '#fbb688', rivals: '#f94d64', qa: '#c5ee96'
  };
  var COLUMNS = [
    { id: 'blocked', label: 'Blocked', color: '#8b97ab' },
    { id: 'ready', label: 'Ready', color: '#38bdf8' },
    { id: 'claimed', label: 'In work', color: '#f6b73c' },
    { id: 'review', label: 'In review', color: '#a78bfa' },
    { id: 'accepted', label: 'Completed', color: '#34d399' }
  ];
  var STATUS_LABEL = { blocked: 'Blocked', ready: 'Ready', claimed: 'In work', in_review: 'In review', accepted: 'Completed' };
  var EVENT_COLORS = {
    claimed: '#f6b73c', added: '#64748b', submitted: '#a78bfa', accepted: '#34d399', parked: '#a78bfa',
    released: '#94a3b8', reopened: '#fb7185', note: '#5b9dff', 'check-in': '#5b9dff', activity: '#38bdf8',
    now: '#38bdf8', heartbeat: '#475569', live: '#38bdf8', handoff: '#a78bfa'
  };
  var state = {
    data: null,
    tab: 'live',
    filterStatus: 'active',
    filterLane: 'all',
    search: '',
    eventFilter: 'all',
    libLimit: 80,
    drawer: null,
    lastFocus: null,
    firstRender: true,
    prevCardStatus: {},
    prevSlotStatus: {},
    prevColCounts: {},
    prevEventKeys: {},
    seenEvents: {},
    lastColCounts: {},
    seenCards: {},
    freshCards: {},
    flashCards: {},
    flashSlots: {},
    freshEvents: {},
    enterCards: {},
    lastProgress: -1,
    lastUpdatedAt: 0,
    connected: false,
    connMode: '',
    connTimer: null,
    lastDataAt: 0,
    lastFingerprint: '',
    fetchInFlight: null,
    refreshQueued: false,
    refreshTimer: null,
    eventSource: null,
    pollTimer: null,
    clockTimer: null,
    tabPillReady: false,
    sigProgress: '',
    sigAccounts: '',
    sigCpu: '',
    sigLaneOverview: '',
    sigPipeline: '',
    sigProposed: '',
    sigLanes: '',
    sigStatusFilter: '',
    sigLibrary: '',
    sigActivity: ''
  };
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  /* Focus and text selection survive targeted DOM updates. */
  var FOCUS_KEY_ATTRS = ['data-focus-key', 'data-flip', 'data-card', 'data-slot', 'data-tab', 'data-lane', 'data-event-filter', 'data-status'];
  function focusKeyOf(node) {
    if (!node || node.nodeType !== 1) return null;
    if (node.id) return { id: node.id };
    for (var i = 0; i < FOCUS_KEY_ATTRS.length; i++) {
      var attr = FOCUS_KEY_ATTRS[i];
      if (node.hasAttribute(attr)) return { attr: attr, value: node.getAttribute(attr) };
    }
    return null;
  }
  function findByFocusKey(key) {
    if (!key) return null;
    if (key.id) return document.getElementById(key.id);
    var nodes = document.querySelectorAll('[' + key.attr + ']');
    for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute(key.attr) === key.value) return nodes[i];
    return null;
  }
  function nodeStep(node) {
    var idx = 0;
    var prev = node.previousSibling;
    while (prev) {
      if (prev.nodeType === node.nodeType && prev.nodeName === node.nodeName) idx++;
      prev = prev.previousSibling;
    }
    return (node.nodeType === 1 ? node.nodeName : '#text') + ':' + idx;
  }
  function describeNode(node) {
    var steps = [];
    var cur = node;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.nodeType === 1) {
        var key = focusKeyOf(cur);
        if (key) return { key: key, steps: steps };
      }
      steps.unshift(nodeStep(cur));
      cur = cur.parentNode;
    }
    return { key: null, steps: steps };
  }
  function resolveNode(desc) {
    if (!desc) return null;
    var cur = desc.key ? findByFocusKey(desc.key) : document.body;
    if (!cur) return null;
    for (var i = 0; i < desc.steps.length; i++) {
      var parts = desc.steps[i].split(':');
      var want = parts[0];
      var idx = parseInt(parts[1], 10) || 0;
      var found = null;
      var walk = cur.firstChild;
      while (walk) {
        var matches = walk.nodeType === 1 ? walk.nodeName === want : (walk.nodeType === 3 && want === '#text');
        if (matches) {
          if (idx === 0) { found = walk; break; }
          idx--;
        }
        walk = walk.nextSibling;
      }
      if (!found) return null;
      cur = found;
    }
    return cur;
  }
  function clampOffset(node, offset) {
    if (!node) return 0;
    if (node.nodeType === 3) return Math.max(0, Math.min(node.nodeValue.length, offset));
    return Math.max(0, Math.min(node.childNodes ? node.childNodes.length : 0, offset));
  }
  function isInTextField(node) {
    var cur = node;
    while (cur && cur !== document.body) {
      if (cur.nodeType === 1) {
        var tag = String(cur.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea') return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }
  function isInHiddenView(node) {
    var cur = node && node.nodeType === 1 ? node : node && node.parentNode;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  function captureViewState() {
    var snap = { active: null, inputStart: null, inputEnd: null, inputDir: null, selection: null };
    var active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) {
      snap.active = describeNode(active);
      if (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') {
        try {
          snap.inputStart = active.selectionStart;
          snap.inputEnd = active.selectionEnd;
          snap.inputDir = active.selectionDirection || null;
        } catch (e) {}
      }
    }
    var sel = window.getSelection ? window.getSelection() : null;
    if (sel && sel.rangeCount && !sel.isCollapsed && !isInTextField(sel.anchorNode) && !isInTextField(sel.focusNode)) {
      snap.selection = {
        anchor: describeNode(sel.anchorNode),
        anchorOffset: sel.anchorOffset,
        focus: describeNode(sel.focusNode),
        focusOffset: sel.focusOffset
      };
    }
    return snap;
  }
  function restoreViewState(snap) {
    if (!snap) return;
    if (snap.active) {
      var node = resolveNode(snap.active);
      if (node && node.nodeType === 1 && !isInHiddenView(node) && typeof node.focus === 'function') {
        if (document.activeElement !== node) {
          try { node.focus({ preventScroll: true }); } catch (e) { try { node.focus(); } catch (e2) {} }
        }
        if (snap.inputStart !== null && snap.inputEnd !== null && typeof node.setSelectionRange === 'function') {
          try { node.setSelectionRange(snap.inputStart, snap.inputEnd, snap.inputDir || undefined); }
          catch (e) { try { node.setSelectionRange(snap.inputStart, snap.inputEnd); } catch (e2) {} }
        }
      }
    }
    if (snap.selection) {
      var sel = window.getSelection ? window.getSelection() : null;
      var anchor = resolveNode(snap.selection.anchor);
      var focus = resolveNode(snap.selection.focus);
      if (sel && anchor && focus && !isInHiddenView(anchor) && !isInHiddenView(focus)) {
        var ao = clampOffset(anchor, snap.selection.anchorOffset);
        var fo = clampOffset(focus, snap.selection.focusOffset);
        try {
          if (typeof sel.setBaseAndExtent === 'function') sel.setBaseAndExtent(anchor, ao, focus, fo);
          else {
            var range = document.createRange();
            range.setStart(anchor, ao);
            range.setEnd(focus, fo);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch (e) {}
      }
    }
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function formatAge(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return '';
    if (ms < 45000) return 'just now';
    var m = Math.floor(ms / 60000);
    if (m < 60) return m + 'm';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + (m % 60) + 'm';
    var d = Math.floor(h / 24);
    return d + 'd ' + (h % 24) + 'h';
  }
  function ago(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    return isFinite(t) ? formatAge(Math.max(0, Date.now() - t)) : '';
  }
  function clockOf(iso) {
    var t = new Date(iso);
    if (isNaN(t.getTime())) return '';
    return pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ':' + pad2(t.getSeconds());
  }
  function dayClock(iso) {
    if (!iso) return '';
    var t = new Date(iso);
    if (isNaN(t.getTime())) return '';
    var clock = pad2(t.getHours()) + ':' + pad2(t.getMinutes());
    var now = new Date();
    if (t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate()) return clock;
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return t.getDate() + ' ' + months[t.getMonth()] + ' ' + clock;
  }
  function fmtStamp(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    if (!isFinite(t)) return '';
    var base = dayClock(iso);
    if (!base) return '';
    var rel = formatAge(Math.max(0, Date.now() - t));
    return base + (rel ? ' · ' + rel : '');
  }
  function fmtShort(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    if (!isFinite(t)) return '';
    var now = new Date();
    var d = new Date(t);
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      var rel = formatAge(Math.max(0, Date.now() - t));
      if (rel === 'just now') rel = 'now';
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + (rel ? ' · ' + rel : '');
    }
    return dayClock(iso);
  }
  function fmtElapsedMinutes(iso) {
    if (!iso) return null;
    var t = Date.parse(iso);
    if (!isFinite(t)) return null;
    return Math.max(0, Math.floor((Date.now() - t) / 60000));
  }
  function etaLine(card, colId) {
    var fallback = state.data && typeof state.data.etaFallbackMinutes === 'number' && isFinite(state.data.etaFallbackMinutes) ? state.data.etaFallbackMinutes : null;
    if (colId === 'claimed' && card.claimedAt) {
      var elapsed = fmtElapsedMinutes(card.claimedAt);
      if (elapsed === null) return null;
      var eta = typeof card.etaMinutes === 'number' && isFinite(card.etaMinutes) ? card.etaMinutes : null;
      if (eta !== null) {
        if (elapsed > eta) return { text: elapsed + 'm elapsed · ' + eta + 'm ETA · running long', cls: 'over' };
        return { text: 'ETA ' + eta + 'm · ' + elapsed + 'm elapsed', cls: '' };
      }
      if (fallback !== null) return { text: '~' + fallback + 'm typical · ' + elapsed + 'm elapsed', cls: 'typical' };
      return null;
    }
    if (colId === 'ready' && fallback !== null) return { text: '~' + fallback + 'm typical', cls: 'typical' };
    return null;
  }
  function shortAgent(id) {
    if (!id) return '';
    var tm = /^taskmaster-([ab])(\\d)$/.exec(id);
    if (tm) return 'TM ' + tm[1].toUpperCase() + tm[2];
    var ag = /^agent-([ab])(\\d)$/.exec(id);
    if (ag) return ag[1].toUpperCase() + ag[2];
    return id;
  }
  function agentColor(id) {
    var map = state.data && state.data.agentColors ? state.data.agentColors : {};
    return map[id] || '#5b9dff';
  }
  function laneColor(id) { return LANE_COLORS[id] || '#64748b'; }
  function laneLabel(id) {
    if (!state.data) return id;
    for (var i = 0; i < state.data.lanes.length; i++) if (state.data.lanes[i].id === id) return state.data.lanes[i].label;
    return id;
  }
  function eventLabel(kind) {
    var k = String(kind || 'update').replace(/-/g, ' ');
    return k === 'accepted' ? 'completed' : k;
  }
  function cardById(id) {
    if (!state.data) return null;
    for (var i = 0; i < state.data.cards.length; i++) if (state.data.cards[i].id === id) return state.data.cards[i];
    return null;
  }
  function slotById(id) {
    if (!state.data) return null;
    for (var i = 0; i < state.data.accounts.length; i++) {
      var slots = state.data.accounts[i].slots;
      for (var j = 0; j < slots.length; j++) if (slots[j].id === id) return { slot: slots[j], account: state.data.accounts[i] };
    }
    return null;
  }
  function queueMap() {
    var map = {};
    if (state.data) state.data.taskmasterQueue.forEach(function (item) { map[item.id] = item; });
    return map;
  }
  function tag(text, cls) { return el('span', 'tag' + (cls ? ' ' + cls : ''), text); }

  /* Tabs */
  function positionTabPill(instant) {
    var active = document.querySelector('.tab.on');
    var pill = $('tab-pill');
    if (!active || !pill) return;
    if (instant) pill.style.transition = 'none';
    pill.style.width = active.offsetWidth + 'px';
    pill.style.transform = 'translateX(' + active.offsetLeft + 'px)';
    if (instant) {
      pill.getBoundingClientRect();
      pill.style.transition = '';
    }
  }
  function renderTabs() {
    var buttons = document.querySelectorAll('.tab');
    Array.prototype.forEach.call(buttons, function (b) {
      var on = b.getAttribute('data-tab') === state.tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('tabindex', on ? '0' : '-1');
    });
    positionTabPill(!state.tabPillReady);
    state.tabPillReady = true;
  }

  /* Header, connection, clock */
  function updateClockText() {
    var up = $('updated');
    if (!up) return;
    if (!state.lastUpdatedAt) { up.textContent = ''; return; }
    var s = Math.floor((Date.now() - state.lastUpdatedAt) / 1000);
    up.textContent = s < 3 ? 'Updated just now' : (s < 60 ? 'Updated ' + s + 's ago' : 'Updated ' + Math.floor(s / 60) + 'm ago');
  }
  function setConn(mode) {
    var conn = $('conn');
    var txt = $('conn-text');
    if (!conn || !txt) return;
    state.connMode = mode;
    conn.className = 'conn' + (mode === 'live' ? ' live' : mode === 'updating' ? ' updating' : mode === 'polling' ? ' polling' : mode === 'offline' ? ' offline' : '');
    txt.textContent = mode === 'live' ? 'Live' : mode === 'updating' ? 'Updating…' : mode === 'polling' ? 'Polling' : mode === 'offline' ? 'Offline' : 'Connecting';
    conn.title = mode === 'live'
      ? 'Receiving live updates from the board server'
      : mode === 'updating'
        ? 'Syncing with the board server. Updates resume on their own.'
        : mode === 'polling'
          ? 'Live stream is paused. The page refreshes every 5 seconds.'
          : mode === 'offline'
            ? 'Cannot reach the board server. The page keeps trying every 5 seconds.'
            : 'Connecting to the board server';
    conn.setAttribute('aria-busy', mode === 'updating' ? 'true' : 'false');
  }
  function markConnLive() {
    state.connected = true;
    if (state.connTimer) { window.clearTimeout(state.connTimer); state.connTimer = null; }
    if (state.connMode !== 'live') setConn('live');
  }
  function markConnUpdating() {
    if (state.connected || state.connMode === 'updating' || state.connMode === 'polling' || state.connMode === 'offline') return;
    setConn('updating');
    if (state.connTimer) window.clearTimeout(state.connTimer);
    state.connTimer = window.setTimeout(function () {
      state.connTimer = null;
      if (state.connected) return;
      setConn(Date.now() - state.lastDataAt < 15000 ? 'polling' : 'offline');
    }, 20000);
  }
  function renderHeader() {
    var d = state.data;
    var gh = $('gh-link');
    if (d.github && d.github.repoUrl) { gh.href = d.github.repoUrl; gh.hidden = false; } else { gh.hidden = true; }
    var n = $('tab-n-live');
    if (n) n.textContent = d.counts.claimed + d.taskmasterQueue.length;
    state.lastUpdatedAt = Date.now();
    updateClockText();
  }

  /* Progress ring */
  function renderProgress() {
    var p = state.data.progress.total;
    var pct = Math.max(0, Math.min(100, p.percent || 0));
    var c = 2 * Math.PI * 38;
    var fill = $('ring-fill');
    var fromPct = state.lastProgress < 0 ? 0 : state.lastProgress;
    fill.setAttribute('stroke-dasharray', c.toFixed(2));
    fill.style.transition = 'none';
    fill.setAttribute('stroke-dashoffset', (c * (1 - fromPct / 100)).toFixed(2));
    fill.getBoundingClientRect();
    fill.style.transition = '';
    fill.setAttribute('stroke-dashoffset', (c * (1 - pct / 100)).toFixed(2));
    state.lastProgress = pct;
    $('ring-value').textContent = pct + '%';
    $('progress-title').textContent = p.accepted + ' of ' + p.total + ' cards completed';
    $('progress-sub').textContent = (p.total - p.accepted) + ' cards still open across ' + state.data.progress.byCategory.length + ' lanes';
    var latest = null;
    state.data.cards.forEach(function (card) {
      if (card.status !== 'accepted' || !card.acceptedAt) return;
      if (!latest || String(card.acceptedAt) > String(latest.acceptedAt)) latest = card;
    });
    var note = $('progress-note');
    if (latest) note.textContent = 'Latest done: ' + latest.id + ' · ' + latest.title + (latest.acceptedAt ? ' · ' + fmtStamp(latest.acceptedAt) : '');
    else note.textContent = 'No cards completed yet';
  }

  /* Team band: every slot of both accounts, color coded by card category */
  function slotPresence(slot) {
    if (slot.status === 'working') {
      if (slot.quiet || slot.stalled) return { cls: 'quiet', tag: 'Quiet', pill: 'st-quiet', age: slot.ageMs };
      return { cls: 'working', tag: 'Working', pill: 'st-working', age: slot.ageMs };
    }
    if (slot.status === 'parked') return { cls: 'parked', tag: 'Parked', pill: 'st-parked', age: slot.ageMs };
    if (slot.open) return { cls: 'idle', tag: 'Open', pill: 'st-idle', age: null };
    return { cls: 'closed', tag: 'Closed', pill: 'st-closed', age: null };
  }
  function slotTaskText(slot) {
    if (slot.cardId) return slot.cardId + (slot.cardTitle ? ' · ' + slot.cardTitle : '');
    if (slot.plainDoing) return slot.plainDoing;
    if (slot.lastActionText) return slot.lastActionText;
    if (slot.open) return 'Open · waiting for a card';
    return 'No recent activity';
  }
  function slotStampIso(slot, pres) {
    if (pres.cls === 'closed') return slot.lastSeenAt || (slot.recentNotes[0] && slot.recentNotes[0].at) || slot.updatedAt || null;
    if (pres.cls === 'idle') return slot.openedAt || slot.lastSeenAt || null;
    return slot.updatedAt || slot.lastSeenAt || null;
  }
  function slotHeadNode() {
    var head = el('div', 'slot-head');
    head.setAttribute('aria-hidden', 'true');
    ['', 'Slot', 'Current work', 'Category', 'Status', 'Updated'].forEach(function (t) {
      head.appendChild(el('span', '', t));
    });
    return head;
  }
  function slotRowNode(slot) {
    var pres = slotPresence(slot);
    var card = slot.cardId ? cardById(slot.cardId) : null;
    var cardLane = card && card.lane ? card.lane : null;
    var laneId = cardLane || slot.lastLane || null;
    var isLastLane = !!laneId && !cardLane;
    var row = el('button', 'slot-row ' + pres.cls + (laneId ? ' has-lane' : ''));
    row.type = 'button';
    row.setAttribute('data-flip', 'slot-' + slot.id);
    row.setAttribute('data-slot', slot.id);
    if (laneId) row.style.setProperty('--lane', laneColor(laneId));
    row.title = pres.cls === 'quiet'
      ? 'Quiet: no board update for a while. This does not mean the agent stopped.'
      : (slot.label || slot.id) + (slot.open ? '' : ' (closed)');
    if (state.flashSlots[slot.id]) row.classList.add(state.flashSlots[slot.id]);
    row.appendChild(el('span', 'slot-dot'));
    var main = el('span', 'slot-main');
    main.appendChild(el('span', 'slot-name', slot.shortLabel || slot.id));
    var taskText = slotTaskText(slot);
    var task = el('span', 'slot-task', taskText);
    task.title = taskText;
    main.appendChild(task);
    if (slot.handoff) {
      var handoffText = 'Handoff: ' + slot.handoff.note + ' · ' + fmtStamp(slot.handoff.at);
      var handoffNode = el('span', 'slot-task slot-handoff', handoffText);
      handoffNode.title = handoffText;
      main.appendChild(handoffNode);
    }
    row.appendChild(main);
    if (laneId) {
      var laneText = cardLane ? (card.laneLabel || laneLabel(laneId)) : laneLabel(laneId);
      var cat = el('span', 'slot-cat' + (isLastLane ? ' last' : ''));
      cat.title = (isLastLane ? 'Last category: ' : 'Category: ') + laneText;
      cat.appendChild(el('i'));
      cat.appendChild(el('span', 'cat-name', laneText));
      row.appendChild(cat);
    }
    var side = el('span', 'slot-side');
    side.appendChild(el('span', 'slot-tag', pres.tag));
    var iso = slotStampIso(slot, pres);
    var timeText = iso ? fmtShort(iso) : (slot.ageMs !== null && slot.ageMs !== undefined ? formatAge(slot.ageMs) : '');
    var timeNode = el('span', 'slot-time', timeText);
    if (iso) timeNode.title = dateTime(iso) + (ago(iso) ? ' · ' + ago(iso) : '');
    side.appendChild(timeNode);
    row.appendChild(side);
    row.addEventListener('click', function () { openSlotDrawer(slot.id); });
    return row;
  }
  /* CPU meter per account (PC): one number from the broker or the PC 2 reporter */
  function updateCpuMeter(node, acc) {
    var cpu = acc.cpu || null;
    var fresh = !!(cpu && cpu.fresh && typeof cpu.percent === 'number');
    var pct = fresh ? Math.max(0, Math.min(100, cpu.percent)) : 0;
    var local = !!(cpu && cpu.source === 'local') || acc.account === (state.data.accounts[0] && state.data.accounts[0].account);
    node.className = 'cpu-meter' + (fresh ? (pct >= 85 ? ' warm' : '') : ' off');
    var fill = node.querySelector('.cpu-bar i');
    var val = node.querySelector('.cpu-val');
    if (fill) fill.style.width = (fresh ? pct : 0) + '%';
    if (val) val.textContent = fresh ? Math.round(pct) + '%' : '—';
    var name = acc.label || acc.account || 'Account';
    node.setAttribute('aria-label', name + ' CPU usage');
    var hint = local
      ? 'This PC is sampled by the board server.'
      : 'On PC 2, keep this running: bun run board cpu-watch --account ' + (acc.account || 'b') + '.';
    if (fresh) {
      var ageSec = cpu.ageMs !== null && cpu.ageMs !== undefined ? Math.max(0, Math.round(cpu.ageMs / 1000)) : 0;
      node.title = name + ' CPU ' + pct + '% of ' + cpu.cores + ' cores' + (cpu.host ? ' on ' + cpu.host : '') + ' · updated ' + ageSec + ' s ago';
    } else if (cpu && cpu.updatedAt) {
      node.title = name + ' CPU data is stale. ' + hint;
    } else {
      node.title = 'No CPU data yet for ' + name + '. ' + hint;
    }
  }
  function cpuMeterNode(acc) {
    var node = el('div', 'cpu-meter');
    node.setAttribute('role', 'status');
    node.appendChild(el('span', 'cpu-label', 'CPU'));
    var bar = el('span', 'cpu-bar');
    bar.appendChild(el('i'));
    node.appendChild(bar);
    node.appendChild(el('span', 'cpu-val', '—'));
    updateCpuMeter(node, acc);
    return node;
  }
  function renderCpuMeters() {
    var boxes = $('accounts').children;
    state.data.accounts.forEach(function (acc, ai) {
      var box = boxes[ai];
      var node = box ? box.querySelector('.cpu-meter') : null;
      if (node) updateCpuMeter(node, acc);
    });
  }
  function renderAccounts() {
    var host = $('accounts');
    clear(host);
    state.data.accounts.forEach(function (acc, ai) {
      var box = el('section', 'account');
      box.style.setProperty('--accent', acc.color || (ai === 0 ? '#5b9dff' : '#f6b73c'));
      var head = el('div', 'account-head');
      var letter = String(acc.account || 'a').toUpperCase().slice(0, 1);
      head.appendChild(el('div', 'account-badge', letter));
      var nameWrap = el('div');
      nameWrap.appendChild(el('div', 'account-name', acc.label || acc.account));
      nameWrap.appendChild(el('div', 'account-meta', acc.openCount + ' of ' + acc.maxActiveChats + ' chat slots open · ' + acc.slots.length + ' slots'));
      head.appendChild(nameWrap);
      var right = el('div', 'account-head-right');
      right.appendChild(cpuMeterNode(acc));
      var meter = el('div', 'slot-meter');
      meter.title = acc.openCount + ' open of ' + acc.maxActiveChats + ' chat slots';
      var dots = el('div', 'meter-dots');
      for (var i = 0; i < acc.maxActiveChats; i++) dots.appendChild(el('i', i < acc.openCount ? 'on' : ''));
      meter.appendChild(dots);
      right.appendChild(meter);
      head.appendChild(right);
      box.appendChild(head);
      var list = el('div', 'slot-list');
      list.appendChild(slotHeadNode());
      if (acc.taskmasters.length) {
        var sepTm = el('div', 'slot-sep');
        sepTm.appendChild(el('span', '', 'Taskmasters · ' + acc.taskmasters.length));
        list.appendChild(sepTm);
      }
      acc.taskmasters.forEach(function (s) { list.appendChild(slotRowNode(s)); });
      if (acc.agents.length) {
        var sep = el('div', 'slot-sep');
        sep.appendChild(el('span', '', 'Agents · ' + acc.agents.length));
        list.appendChild(sep);
      }
      acc.agents.forEach(function (s) { list.appendChild(slotRowNode(s)); });
      box.appendChild(list);
      host.appendChild(box);
    });
  }

  /* Pipeline */
  function makeClickable(node, fn, label) {
    node.setAttribute('role', 'button');
    node.tabIndex = 0;
    if (label) node.setAttribute('aria-label', label);
    node.addEventListener('click', fn);
    node.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fn(ev); }
    });
    return node;
  }
  function laneChip(card) {
    var lane = el('span', 'lane-chip');
    lane.style.setProperty('--lane', laneColor(card.lane));
    var dot = el('span', 'lane-dot');
    dot.style.setProperty('--lane', laneColor(card.lane));
    lane.appendChild(dot);
    lane.appendChild(el('span', '', card.laneLabel || laneLabel(card.lane)));
    return lane;
  }
  function ownerChip(agentId, extra) {
    var owner = el('span', 'owner');
    var dot = el('i');
    dot.style.setProperty('--owner', agentColor(agentId));
    owner.appendChild(dot);
    owner.appendChild(el('span', '', shortAgent(agentId) + (extra ? ' · ' + extra : '')));
    return owner;
  }
  function cardTile(card, colId, index) {
    var tile = el('div', 'card');
    tile.setAttribute('data-flip', 'card-' + card.id);
    tile.setAttribute('data-card', card.id);
    tile.style.setProperty('--card-accent', laneColor(card.lane));
    tile.style.setProperty('--st', laneColor(card.lane));
    if (state.enterCards[card.id]) {
      tile.classList.add('enter');
      if (state.firstRender) tile.style.animationDelay = Math.min(index * 22, 260) + 'ms';
    }
    if (state.flashCards[card.id]) tile.classList.add(state.flashCards[card.id]);
    makeClickable(tile, function () { openCardDrawer(card.id); }, card.id + ' ' + card.title);
    var top = el('div', 'card-top');
    top.appendChild(el('span', 'card-id', card.id));
    var tags = el('div', 'card-tags');
    if (colId !== 'blocked' && card.unlocks > 0) tags.appendChild(tag('+' + card.unlocks + ' unlock' + (card.unlocks === 1 ? '' : 's'), 'unlocks'));
    if (card.prUrl) tags.appendChild(tag('PR', 'pr'));
    if (card.integration) tags.appendChild(tag('INT', 'int'));
    top.appendChild(tags);
    tile.appendChild(top);
    tile.appendChild(el('div', 'card-title', card.title));
    var meta = el('div', 'card-meta');
    meta.appendChild(laneChip(card));
    if (card.claimAgent) meta.appendChild(ownerChip(card.claimAgent));
    tile.appendChild(meta);
    if (colId === 'blocked' && card.blockedBy && card.blockedBy.length) {
      tile.appendChild(el('div', 'card-note card-wait', 'Waiting on ' + card.blockedBy.join(', ')));
    } else if (colId === 'blocked' && card.needsRefinement) {
      tile.appendChild(el('div', 'card-note card-wait', 'Needs refinement'));
    } else if ((colId === 'claimed' || colId === 'accepted') && card.latestNote) {
      tile.appendChild(el('div', 'card-note', card.latestNote));
    }
    if (colId === 'accepted') {
      var landed = card.legacyAccepted
        ? 'Completed before v4'
        : 'Landed by ' + shortAgent(card.acceptedBy) + (card.mergeCommit ? ' · ' + String(card.mergeCommit).slice(0, 7) : '');
      tile.appendChild(el('div', 'card-note card-landed', landed));
      if (card.mergedAt && !card.legacyAccepted) tile.appendChild(el('div', 'card-time', 'Merged ' + fmtStamp(card.mergedAt)));
    }
    var timeText = '';
    if (colId === 'claimed' && card.claimedAt) timeText = 'Claimed ' + fmtStamp(card.claimedAt);
    else if (colId === 'ready' || colId === 'blocked') {
      if (card.lastEventAt) {
        var evLabel = String(card.lastEvent || 'updated').replace(/-/g, ' ');
        evLabel = evLabel.charAt(0).toUpperCase() + evLabel.slice(1);
        timeText = evLabel + ' ' + fmtStamp(card.lastEventAt);
      } else if (card.acceptedAt) {
        timeText = 'Completed ' + fmtStamp(card.acceptedAt);
      }
    }
    if (timeText) tile.appendChild(el('div', 'card-time', timeText));
    var eta = etaLine(card, colId);
    if (eta) tile.appendChild(el('div', 'card-eta' + (eta.cls ? ' ' + eta.cls : ''), eta.text));
    return tile;
  }
  function queueTile(item, index) {
    var card = cardById(item.id);
    var tile = el('div', 'card queue-item');
    tile.setAttribute('data-flip', 'card-' + item.id);
    tile.setAttribute('data-card', item.id);
    if (state.enterCards[item.id]) {
      tile.classList.add('enter');
      if (state.firstRender) tile.style.animationDelay = Math.min(index * 22, 260) + 'ms';
    }
    if (state.flashCards[item.id]) tile.classList.add(state.flashCards[item.id]);
    makeClickable(tile, function () { openCardDrawer(item.id); }, item.id + ' ' + item.title);
    var top = el('div', 'card-top');
    top.appendChild(el('span', 'queue-kind', item.reviewRound > 0 ? 'Round ' + item.reviewRound : 'In review'));
    top.appendChild(el('span', 'card-id', item.id));
    var tags = el('div', 'card-tags');
    if (item.prUrl) {
      var link = el('a', 'q-link', 'PR ↗');
      link.href = item.prUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = 'Open pull request on GitHub';
      link.addEventListener('click', function (ev) { ev.stopPropagation(); });
      link.addEventListener('keydown', function (ev) { ev.stopPropagation(); });
      tags.appendChild(link);
    }
    top.appendChild(tags);
    tile.appendChild(top);
    tile.appendChild(el('div', 'card-title', item.title));
    var meta = el('div', 'card-meta');
    if (card) meta.appendChild(laneChip(card));
    meta.appendChild(ownerChip(item.agent));
    tile.appendChild(meta);
    if (card && card.latestNote) tile.appendChild(el('div', 'card-note', card.latestNote));
    var reviewLine = item.reviewState === 'fresh' && item.reviewingBy
      ? 'Review: ' + shortAgent(item.reviewingBy)
      : (item.reviewState === 'stale' || item.reviewState === 'closed') ? 'Review claim expired' : 'Waiting for a taskmaster';
    if (item.reviewRound > 0) reviewLine += ' · Round ' + item.reviewRound;
    tile.appendChild(el('div', 'card-note queue-review', reviewLine));
    if (item.submittedAt) {
      var submitted = 'Submitted ' + fmtStamp(item.submittedAt) + (item.headSha ? ' · head ' + String(item.headSha).slice(0, 7) : '');
      tile.appendChild(el('div', 'card-time', submitted));
    }
    return tile;
  }
  function proposedSig() {
    var d = state.data;
    return (d.proposed || []).map(function (p) { return [p.id, p.by, p.at, p.why, p.title].join('~'); }).join(';');
  }
  function renderProposed() {
    var d = state.data;
    var panel = $('proposed-panel');
    var host = $('proposed-list');
    if (!panel || !host) return;
    var items = d.proposed || [];
    panel.hidden = items.length === 0;
    clear(host);
    $('proposed-count').textContent = items.length ? items.length + ' waiting for a taskmaster decision · separate from claimable work and counts' : '';
    items.forEach(function (p) {
      var row = el('button', 'proposed-item');
      row.type = 'button';
      row.setAttribute('data-flip', 'proposed-' + p.id);
      row.title = 'Open ' + p.id + ' proposal';
      row.addEventListener('click', function () { openCardDrawer(p.id); });
      var main = el('div', 'proposed-main');
      var top = el('div', 'proposed-top');
      var pill = el('span', 'pill st-proposed');
      pill.appendChild(el('i'));
      pill.appendChild(el('span', '', 'Proposed'));
      top.appendChild(pill);
      top.appendChild(el('span', 'card-id', p.id));
      top.appendChild(el('span', 'proposed-title', p.title));
      main.appendChild(top);
      if (p.why) main.appendChild(el('div', 'proposed-why', 'Why: ' + p.why));
      var meta = el('div', 'proposed-meta');
      meta.appendChild(ownerChip(p.by));
      meta.appendChild(el('span', '', 'Proposed ' + fmtStamp(p.at)));
      if (p.laneLabel || p.lane) meta.appendChild(laneChip({ lane: p.lane, laneLabel: p.laneLabel }));
      main.appendChild(meta);
      row.appendChild(main);
      host.appendChild(row);
    });
  }
  function renderPipeline() {
    var d = state.data;
    var host = $('columns');
    clear(host);
    var byCol = { blocked: [], ready: [], claimed: [], review: [], accepted: [] };
    d.cards.forEach(function (c) {
      if (c.proposed || c.declined) return;
      if (c.status === 'blocked') byCol.blocked.push(c);
      else if (c.status === 'ready') byCol.ready.push(c);
      else if (c.status === 'claimed') byCol.claimed.push(c);
      else if (c.status === 'accepted') byCol.accepted.push(c);
    });
    d.taskmasterQueue.forEach(function (item) { byCol.review.push(item); });
    byCol.claimed.sort(function (a, b) { return String(b.claimedAt || '').localeCompare(String(a.claimedAt || '')); });
    byCol.blocked.sort(function (a, b) { return a.id.localeCompare(b.id); });
    byCol.accepted.sort(function (a, b) { return String(b.mergedAt || b.acceptedAt || '').localeCompare(String(a.mergedAt || a.acceptedAt || '')); });
    $('flow-count').textContent = 'Select a card for dependencies, history and GitHub links';
    COLUMNS.forEach(function (col) {
      var list = byCol[col.id];
      var c = el('section', 'col');
      c.setAttribute('data-status', col.id);
      c.setAttribute('aria-label', col.label + ', ' + list.length);
      var head = el('div', 'col-head');
      head.appendChild(el('span', 'col-dot'));
      head.appendChild(el('span', 'col-title', col.label));
      var cnt = el('span', 'count col-count', list.length);
      if (state.bumpCols && state.bumpCols[col.id]) cnt.classList.add('bump');
      head.appendChild(cnt);
      c.appendChild(head);
      var body = el('div', 'col-body');
      if (list.length === 0) {
        var emptyText = col.id === 'blocked' ? 'Nothing blocked' : col.id === 'ready' ? 'Shared queue is empty' : col.id === 'claimed' ? 'No one is working right now' : col.id === 'review' ? 'Nothing waiting for a taskmaster' : 'No cards completed yet';
        body.appendChild(el('div', 'col-empty', emptyText));
      }
      list.forEach(function (item, i) {
        body.appendChild(col.id === 'review' ? queueTile(item, i) : cardTile(item, col.id, i));
      });
      c.appendChild(body);
      host.appendChild(c);
    });
  }

  /* FLIP motion */
  function captureRects() {
    var map = {};
    var view = $('view-' + state.tab);
    if (!view || view.hidden) return map;
    var nodes = view.querySelectorAll('[data-flip]');
    Array.prototype.forEach.call(nodes, function (n) {
      var r = n.getBoundingClientRect();
      map[n.getAttribute('data-flip')] = { left: r.left, top: r.top };
    });
    return map;
  }
  function animateRects(first) {
    if (!first || typeof window.matchMedia !== 'function') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var view = $('view-' + state.tab);
    if (!view) return;
    var nodes = view.querySelectorAll('[data-flip]');
    Array.prototype.forEach.call(nodes, function (n) {
      var key = n.getAttribute('data-flip');
      var a = first[key];
      if (!a) return;
      var b = n.getBoundingClientRect();
      var dx = a.left - b.left;
      var dy = a.top - b.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      n.style.transition = 'none';
      n.style.transform = 'translate(' + Math.round(dx) + 'px,' + Math.round(dy) + 'px)';
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          n.style.transition = 'transform .32s cubic-bezier(.22,.8,.3,1)';
          n.style.transform = '';
          window.setTimeout(function () { n.style.transition = ''; }, 400);
        });
      });
    });
  }

  /* Toasts */
  function toast(kind, title, text) {
    var host = $('toasts');
    if (!host) return;
    while (host.children.length >= 3) host.removeChild(host.firstChild);
    var t = el('div', 'toast ' + kind);
    t.appendChild(el('span', 'tick', kind === 'done' ? '✓' : '▶'));
    var main = el('div', 'toast-main');
    main.appendChild(el('div', 'toast-title', title));
    if (text) main.appendChild(el('div', 'toast-text', text));
    t.appendChild(main);
    host.appendChild(t);
    window.setTimeout(function () {
      t.classList.add('out');
      window.setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 320);
    }, 5200);
  }

  /* Library */
  var STATUS_FILTERS = [
    { id: 'active', label: 'Active' }, { id: 'ready', label: 'Ready' }, { id: 'blocked', label: 'Blocked' },
    { id: 'review', label: 'In review' }, { id: 'done', label: 'Done' }, { id: 'all', label: 'All' }
  ];
  var GROUP_ORDER = ['claimed', 'review', 'ready', 'blocked', 'done'];
  var GROUP_LABEL = { claimed: 'In work', review: 'In review', ready: 'Ready queue', blocked: 'Blocked', done: 'Completed' };
  function statusColor(st) {
    if (st === 'ready') return '#38bdf8';
    if (st === 'claimed') return '#f6b73c';
    if (st === 'review') return '#a78bfa';
    if (st === 'done' || st === 'accepted') return '#34d399';
    return '#8b97ab';
  }
  function statusText(st) {
    if (st === 'claimed') return 'In work';
    if (st === 'review') return 'In review';
    if (st === 'done' || st === 'accepted') return 'Completed';
    if (st === 'blocked') return 'Blocked';
    return 'Ready';
  }
  function populateLaneFilter() {
    var sel = $('lane-filter');
    if (sel.options.length > 1) { sel.value = state.filterLane; return; }
    var all = el('option', '', 'All lanes');
    all.value = 'all';
    sel.appendChild(all);
    state.data.lanes.forEach(function (l) {
      var o = el('option', '', l.label);
      o.value = l.id;
      sel.appendChild(o);
    });
    sel.value = state.filterLane;
  }
  function updateLaneTile(b, lane, fromLive) {
    b.className = 'lane-stat' + (state.filterLane === lane.id ? ' on' : '');
    b.style.setProperty('--lane', laneColor(lane.id));
    b.title = fromLive ? 'Open ' + lane.label + ' cards in the Library' : 'Show only ' + lane.label + ' cards';
    b.setAttribute('aria-pressed', state.filterLane === lane.id ? 'true' : 'false');
    var n = b.querySelector('.n');
    if (n) n.textContent = lane.accepted + '/' + lane.total;
    var fill = b.querySelector('.lane-bar i');
    if (fill) fill.style.width = (lane.total > 0 ? Math.max(2, lane.percent) : 0) + '%';
  }
  function laneTileNode(lane, fromLive) {
    var b = el('button', 'lane-stat');
    b.type = 'button';
    b.setAttribute('data-lane', lane.id);
    b.setAttribute('data-focus-key', (fromLive ? 'lane-live-' : 'lane-lib-') + lane.id);
    var top = el('div', 'lane-stat-top');
    top.appendChild(el('span', 'lane-dot'));
    top.appendChild(el('span', '', lane.label));
    top.appendChild(el('span', 'n', lane.accepted + '/' + lane.total));
    b.appendChild(top);
    var bar = el('div', 'lane-bar');
    var fill = el('i');
    bar.appendChild(fill);
    b.appendChild(bar);
    updateLaneTile(b, lane, fromLive);
    b.addEventListener('click', function () {
      if (fromLive) {
        state.filterLane = lane.id;
        state.libLimit = 80;
        $('lane-filter').value = state.filterLane;
        switchTab('library');
        return;
      }
      state.filterLane = state.filterLane === lane.id ? 'all' : lane.id;
      $('lane-filter').value = state.filterLane;
      state.libLimit = 80;
      render();
    });
    return b;
  }
  function reusableLaneTiles(host, fromLive) {
    if (!host) return false;
    var lanes = state.data.progress.byCategory;
    var nodes = host.children;
    if (nodes.length !== lanes.length) return false;
    for (var i = 0; i < lanes.length; i++) {
      if (!nodes[i] || nodes[i].getAttribute('data-lane') !== lanes[i].id || nodes[i].getAttribute('data-focus-key') !== (fromLive ? 'lane-live-' : 'lane-lib-') + lanes[i].id) return false;
    }
    return true;
  }
  function renderLaneOverview() {
    var host = $('lane-overview-grid');
    if (!host) return;
    if (reusableLaneTiles(host, true)) {
      state.data.progress.byCategory.forEach(function (lane, i) { updateLaneTile(host.children[i], lane, true); });
      return;
    }
    clear(host);
    state.data.progress.byCategory.forEach(function (lane) { host.appendChild(laneTileNode(lane, true)); });
  }
  function renderLaneProgress() {
    var host = $('lane-progress');
    if (reusableLaneTiles(host, false)) {
      state.data.progress.byCategory.forEach(function (lane, i) { updateLaneTile(host.children[i], lane, false); });
      return;
    }
    clear(host);
    state.data.progress.byCategory.forEach(function (lane) { host.appendChild(laneTileNode(lane, false)); });
  }
  function renderStatusFilter() {
    var host = $('status-filter');
    var nodes = host.children;
    var reusable = nodes.length === STATUS_FILTERS.length;
    if (reusable) {
      for (var i = 0; i < STATUS_FILTERS.length; i++) {
        if (!nodes[i] || nodes[i].getAttribute('data-status') !== STATUS_FILTERS[i].id) { reusable = false; break; }
      }
    }
    if (reusable) {
      STATUS_FILTERS.forEach(function (f, i) {
        var b = nodes[i];
        b.className = state.filterStatus === f.id ? 'on' : '';
        b.setAttribute('aria-pressed', state.filterStatus === f.id ? 'true' : 'false');
      });
      return;
    }
    clear(host);
    STATUS_FILTERS.forEach(function (f) {
      var b = el('button', state.filterStatus === f.id ? 'on' : '', f.label);
      b.type = 'button';
      b.setAttribute('data-status', f.id);
      b.setAttribute('data-focus-key', 'status-filter-' + f.id);
      b.setAttribute('aria-pressed', state.filterStatus === f.id ? 'true' : 'false');
      b.addEventListener('click', function () {
        state.filterStatus = f.id;
        state.libLimit = 80;
        render();
      });
      host.appendChild(b);
    });
  }
  function libRowNode(it, index) {
    var card = it.card;
    var st = it.st;
    var row = el('button', 'lib-row');
    row.type = 'button';
    row.style.setProperty('--st', statusColor(st));
    row.style.setProperty('--lane', laneColor(card.lane));
    row.title = card.id + ' · ' + card.title;
    row.setAttribute('data-focus-key', 'lib-row-' + card.id);
    if (state.enterCards[card.id]) {
      row.classList.add('enter');
      if (state.firstRender) row.style.animationDelay = Math.min(index * 10, 200) + 'ms';
    }
    row.addEventListener('click', function () { openCardDrawer(card.id); });
    var id = el('span', 'lib-id');
    id.appendChild(el('i'));
    id.appendChild(el('span', '', card.id));
    row.appendChild(id);
    var title = el('span', 'lib-title');
    title.appendChild(el('span', '', card.title));
    var ownerId = card.claimAgent || card.acceptedBy || (it.q ? it.q.agent : null);
    if (ownerId) title.appendChild(el('span', 'sub', shortAgent(ownerId)));
    row.appendChild(title);
    var lane = el('span', 'lib-lane lane-chip');
    lane.style.setProperty('--lane', laneColor(card.lane));
    var ld = el('span', 'lane-dot');
    ld.style.setProperty('--lane', laneColor(card.lane));
    lane.appendChild(ld);
    lane.appendChild(el('span', '', card.laneLabel || laneLabel(card.lane)));
    row.appendChild(lane);
    row.appendChild(el('span', 'lib-status', statusText(st)));
    var meta = '';
    if (st === 'review') meta = fmtShort(card.submittedAt);
    else if (st === 'done') meta = fmtShort(card.acceptedAt);
    else if (st === 'claimed') meta = fmtShort(card.claimedAt);
    else if (st === 'ready') meta = card.unlocks > 0 ? '+' + card.unlocks + ' unlock' + (card.unlocks === 1 ? '' : 's') : (card.lastEventAt ? fmtShort(card.lastEventAt) : '');
    else if (st === 'blocked' && card.lastEventAt) meta = fmtShort(card.lastEventAt);
    row.appendChild(el('span', 'lib-meta', meta));
    return row;
  }
  function renderLibrary() {
    var d = state.data;
    var q = queueMap();
    var host = $('library-list');
    clear(host);
    populateLaneFilter();
    var query = (state.search || '').trim().toLowerCase();
    var readyRank = {};
    (d.ready || []).forEach(function (id, i) { readyRank[id] = i; });
    var items = [];
    d.cards.forEach(function (card) {
      if (state.filterLane !== 'all' && card.lane !== state.filterLane) return;
      if (query) {
        var hay = [card.id, card.title, card.summary, card.claimAgent || '', card.acceptedBy || '', card.laneLabel || '', card.latestNote || ''].join(' ').toLowerCase();
        if (hay.indexOf(query) === -1) return;
      }
      var st = card.status === 'accepted' ? 'done' : card.status === 'in_review' ? 'review' : card.status;
      items.push({ card: card, st: st, q: q[card.id] || null });
    });
    var f = state.filterStatus;
    var wanted = f === 'active' ? ['claimed', 'review', 'ready', 'blocked'] : f === 'all' ? GROUP_ORDER.slice() : [f];
    var buckets = {};
    GROUP_ORDER.forEach(function (g) { buckets[g] = []; });
    items.forEach(function (it) { if (buckets[it.st]) buckets[it.st].push(it); });
    buckets.claimed.sort(function (a, b) { return String(b.card.claimedAt || '').localeCompare(String(a.card.claimedAt || '')); });
    buckets.review.sort(function (a, b) { return String(a.card.submittedAt || '').localeCompare(String(b.card.submittedAt || '')); });
    buckets.ready.sort(function (a, b) {
      var ra = readyRank[a.card.id];
      var rb = readyRank[b.card.id];
      return (ra === undefined ? 9999 : ra) - (rb === undefined ? 9999 : rb);
    });
    buckets.blocked.sort(function (a, b) { return a.card.id.localeCompare(b.card.id); });
    buckets.done.sort(function (a, b) { return String(b.card.acceptedAt || '').localeCompare(String(a.card.acceptedAt || '')); });
    var total = 0;
    wanted.forEach(function (g) { total += buckets[g].length; });
    if (total === 0) {
      host.appendChild(el('div', 'lib-empty', query ? 'No cards match "' + state.search.trim() + '".' : 'No cards match these filters.'));
      return;
    }
    var shown = 0;
    wanted.forEach(function (g) {
      var list = buckets[g];
      if (!list.length || shown >= state.libLimit) return;
      var head = el('div', 'lib-group-head');
      head.appendChild(el('span', '', GROUP_LABEL[g] || g));
      head.appendChild(el('span', 'n', list.length + (list.length === 1 ? ' card' : ' cards')));
      host.appendChild(head);
      list.forEach(function (it) {
        if (shown >= state.libLimit) return;
        host.appendChild(libRowNode(it, shown));
        shown++;
      });
    });
    if (total > shown) {
      var more = el('button', 'lib-more', 'Show more · ' + (total - shown) + ' remaining');
      more.type = 'button';
      more.addEventListener('click', function () {
        state.libLimit += 100;
        render();
      });
      host.appendChild(more);
    }
  }

  /* Activity */
  var EVENT_FILTERS = [
    { id: 'all', label: 'All' }, { id: 'submitted', label: 'Submitted' }, { id: 'live', label: 'Live lines' }
  ];
  function renderEventFilter() {
    var host = $('event-filter');
    var nodes = host.children;
    var reusable = nodes.length === EVENT_FILTERS.length;
    if (reusable) {
      for (var i = 0; i < EVENT_FILTERS.length; i++) {
        if (!nodes[i] || nodes[i].getAttribute('data-event-filter') !== EVENT_FILTERS[i].id) { reusable = false; break; }
      }
    }
    if (reusable) {
      EVENT_FILTERS.forEach(function (f, i) {
        var b = nodes[i];
        b.className = state.eventFilter === f.id ? 'on' : '';
        b.setAttribute('aria-pressed', state.eventFilter === f.id ? 'true' : 'false');
      });
      return;
    }
    clear(host);
    EVENT_FILTERS.forEach(function (f) {
      var b = el('button', state.eventFilter === f.id ? 'on' : '', f.label);
      b.type = 'button';
      b.setAttribute('data-event-filter', f.id);
      b.setAttribute('data-focus-key', 'event-filter-' + f.id);
      b.setAttribute('aria-pressed', state.eventFilter === f.id ? 'true' : 'false');
      b.addEventListener('click', function () {
        state.eventFilter = f.id;
        render();
      });
      host.appendChild(b);
    });
  }
  function renderActivity() {
    var d = state.data;
    renderEventFilter();
    var feed = $('activity-feed');
    clear(feed);
    // Check-ins live in their own panel, so the timeline never repeats them.
    var events = (d.events || []).filter(function (e) { return e.kind !== 'check-in'; });
    if (state.eventFilter === 'submitted') events = events.filter(function (e) { return e.kind === 'submitted'; });
    if (state.eventFilter === 'live') events = events.filter(function (e) { return e.kind === 'live' || e.kind === 'note'; });
    if (!events.length) feed.appendChild(el('div', 'empty-note', 'No activity to show yet.'));
    events.forEach(function (ev) {
      var key = ev.at + '|' + ev.agent + '|' + ev.kind + '|' + ev.text;
      var item = el('div', 't-item' + (ev.cardId ? ' clickable' : '') + (state.freshEvents[key] ? ' fresh' : ''));
      item.setAttribute('data-flip', 'ev-' + key);
      if (ev.cardId) makeClickable(item, function () { openCardDrawer(ev.cardId); }, 'Open ' + ev.cardId);
      var dot = el('span', 't-dot');
      dot.style.setProperty('--agent', agentColor(ev.agent));
      item.appendChild(dot);
      var body = el('div', 't-body');
      body.appendChild(el('div', 't-text', ev.text || ev.kind));
      var meta = el('div', 't-meta');
      meta.appendChild(el('span', '', ev.agentLabel || shortAgent(ev.agent)));
      if (ev.kind && ev.kind !== 'activity') meta.appendChild(el('span', 't-tag', eventLabel(ev.kind)));
      var tm = el('span', 't-time', fmtStamp(ev.at));
      tm.title = dateTime(ev.at) + (ago(ev.at) ? ' · ' + ago(ev.at) : '');
      meta.appendChild(tm);
      if (ev.cardId) {
        var link = el('button', 't-link', ev.cardId + ' →');
        link.type = 'button';
        link.addEventListener('click', function (e) { e.stopPropagation(); openCardDrawer(ev.cardId); });
        meta.appendChild(link);
      }
      body.appendChild(meta);
      item.appendChild(body);
      feed.appendChild(item);
    });
    var notesHost = $('notes-feed');
    clear(notesHost);
    var notes = d.notes || [];
    if (!notes.length) notesHost.appendChild(el('div', 'empty-note', 'No check-ins posted yet.'));
    notes.forEach(function (n) {
      var item = el('div', 't-item');
      item.setAttribute('data-flip', 'note-' + n.at + '-' + n.agent);
      var dot = el('span', 't-dot');
      dot.style.setProperty('--agent', agentColor(n.agent));
      item.appendChild(dot);
      var body = el('div', 't-body');
      body.appendChild(el('div', 't-text', n.note));
      var meta = el('div', 't-meta');
      meta.appendChild(el('span', '', n.agentLabel || shortAgent(n.agent)));
      var tm = el('span', 't-time', fmtStamp(n.at));
      tm.title = dateTime(n.at) + (ago(n.at) ? ' · ' + ago(n.at) : '');
      meta.appendChild(tm);
      body.appendChild(meta);
      item.appendChild(body);
      notesHost.appendChild(item);
    });
  }

  /* Drawer */
  function dateTime(iso) {
    if (!iso) return '';
    var t = new Date(iso);
    if (isNaN(t.getTime())) return '';
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return t.getDate() + ' ' + months[t.getMonth()] + ' · ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes());
  }
  function drawerHead(pillText, pillCls, idText, tagsArr) {
    var eb = $('drawer-eyebrow');
    clear(eb);
    var pill = el('span', 'pill ' + pillCls);
    pill.appendChild(el('i'));
    pill.appendChild(el('span', '', pillText));
    eb.appendChild(pill);
    if (idText) eb.appendChild(el('span', 'card-id mono', idText));
    (tagsArr || []).forEach(function (t) { eb.appendChild(tag(t.text, t.cls)); });
  }
  function dSection(title) {
    var s = el('section', 'd-section');
    s.appendChild(el('h4', '', title));
    return s;
  }
  function kvList(rows) {
    var dl = el('dl', 'd-kv');
    rows.forEach(function (r) {
      if (r[1] === null || r[1] === undefined || r[1] === '') return;
      dl.appendChild(el('dt', '', r[0]));
      if (typeof r[1] === 'string') {
        dl.appendChild(el('dd', '', r[1]));
      } else {
        var dd = el('dd');
        dd.appendChild(r[1]);
        dl.appendChild(dd);
      }
    });
    return dl;
  }
  function cardChip(id, wait) {
    var c = cardById(id);
    var b = el('button', 'chip-btn' + (wait ? ' wait' : ''));
    b.type = 'button';
    b.title = c ? statusText(c.status === 'accepted' ? 'done' : c.status) + ' · ' + c.title : 'Not in the current backlog';
    var dot = el('i');
    dot.style.setProperty('--st', c ? statusColor(c.status === 'accepted' ? 'done' : c.status) : '#64748b');
    b.appendChild(dot);
    b.appendChild(el('span', '', id));
    b.setAttribute('data-focus-key', 'card-chip-' + id + (wait ? '-wait' : ''));
    b.addEventListener('click', function () { if (c) openCardDrawer(id); });
    return b;
  }
  function renderCardDrawer(id) {
    var d = state.data;
    var card = cardById(id);
    var body = $('drawer-body');
    clear(body);
    if (!card) {
      clear($('drawer-eyebrow'));
      $('drawer-title').textContent = 'Card not found';
      $('drawer-sub').textContent = id || '';
      return;
    }
    var q = queueMap()[card.id] || null;
    var st = card.status === 'accepted' ? 'done' : card.status === 'in_review' ? 'review' : card.status;
    var stText = card.declined ? 'Declined' : card.proposed ? 'Proposed' : st === 'review' ? 'In review' : (STATUS_LABEL[card.status] || card.status);
    var pillCls = card.declined ? 'st-declined' : card.proposed ? 'st-proposed' : 'st-' + st;
    var headTags = [];
    if (card.integration) headTags.push({ text: 'Integration', cls: 'int' });
    if (card.planned) headTags.push({ text: 'Planned', cls: '' });
    drawerHead(stText, pillCls, card.id, headTags);
    $('drawer-title').textContent = card.title;
    var stage = d.stages.filter(function (s) { return s.id === card.stage; })[0];
    var subBits = [];
    if (card.laneLabel || card.lane) subBits.push(card.laneLabel || laneLabel(card.lane));
    if (stage) subBits.push(stage.label);
    if (card.size) subBits.push('Size ' + card.size);
    $('drawer-sub').textContent = subBits.join(' · ');

    if (card.summary) {
      var sum = dSection('Summary');
      sum.appendChild(el('p', '', card.summary));
      body.appendChild(sum);
    }
    if (card.proposal) {
      var prop = dSection(card.declined ? 'Proposal (declined)' : 'Proposal');
      prop.appendChild(kvList([
        ['Proposed by', (card.proposal.byLabel || shortAgent(card.proposal.by)) + ' · ' + dateTime(card.proposal.at) + (ago(card.proposal.at) ? ' · ' + ago(card.proposal.at) : '')],
        ['Why', card.proposal.why],
        ['Decision', card.declined ? 'Declined' : 'Waiting for a taskmaster']
      ]));
      body.appendChild(prop);
    }
    if (card.declined) {
      var dec = dSection('Declined');
      dec.appendChild(kvList([
        ['Declined by', (card.declined.byLabel || shortAgent(card.declined.by)) + ' · ' + dateTime(card.declined.at) + (ago(card.declined.at) ? ' · ' + ago(card.declined.at) : '')],
        ['Note', card.declined.note]
      ]));
      body.appendChild(dec);
    }
    var actions = el('div', 'd-actions');
    if (card.prUrl) {
      var pr = el('a', 'btn-link primary', 'Pull request ↗');
      pr.href = card.prUrl;
      pr.target = '_blank';
      pr.rel = 'noopener noreferrer';
      pr.title = 'Open the pull request on GitHub';
      actions.appendChild(pr);
    }
    if (card.issueUrl) {
      var is = el('a', 'btn-link', 'GitHub issue ↗');
      is.href = card.issueUrl;
      is.target = '_blank';
      is.rel = 'noopener noreferrer';
      is.title = 'Open the linked issue on GitHub';
      actions.appendChild(is);
    }
    if (actions.children.length) body.appendChild(actions);

    var ownerId = card.claimAgent || card.acceptedBy || (q ? q.agent : null);
    if (ownerId) {
      var oc = el('button', 'd-owner-card');
      oc.type = 'button';
      oc.setAttribute('data-focus-key', 'owner-slot-' + ownerId);
      oc.addEventListener('click', function () { openSlotDrawer(ownerId); });
      var od = el('span', 'slot-dot');
      od.style.background = agentColor(ownerId);
      oc.appendChild(od);
      var om = el('span', 'slot-main');
      om.appendChild(el('span', 'slot-name', shortAgent(ownerId) + ' · ' + (d.agentLabels[ownerId] || agentLabelFor(ownerId))));
      var os = card.claimAgent
        ? 'In work' + (card.claimedAt ? ' · claimed ' + ago(card.claimedAt) : '')
        : q
          ? 'Submitted for review' + (q.acceptedAt ? ' · ' + ago(q.acceptedAt) : '')
          : 'Completed' + (card.acceptedAt ? ' · ' + ago(card.acceptedAt) : '');
      om.appendChild(el('span', 'slot-task', os));
      oc.appendChild(om);
      oc.appendChild(el('span', 'slot-tag', 'View slot'));
      body.appendChild(oc);
    }

    if ((card.status === 'blocked' || st === 'claimed') && card.blockedBy && card.blockedBy.length) {
      var co = el('div', 'd-callout');
      co.appendChild(el('div', '', 'Waiting on these cards to be completed:'));
      var wchips = el('div', 'chips');
      wchips.style.marginTop = '7px';
      card.blockedBy.forEach(function (depId) { wchips.appendChild(cardChip(depId, true)); });
      co.appendChild(wchips);
      body.appendChild(co);
    }

    var deps = dSection('Dependencies');
    if (card.deps && card.deps.length) {
      var dc = el('div', 'chips');
      card.deps.forEach(function (depId) { dc.appendChild(cardChip(depId, (card.blockedBy || []).indexOf(depId) !== -1)); });
      deps.appendChild(dc);
    } else {
      deps.appendChild(el('p', '', 'None. This card has no prerequisites.'));
    }
    body.appendChild(deps);

    var dependents = d.cards.filter(function (c) { return (c.deps || []).indexOf(card.id) !== -1; });
    var unlocks = dSection('Unlocks · ' + dependents.length);
    if (dependents.length) {
      var uc = el('div', 'chips');
      dependents.forEach(function (c) { uc.appendChild(cardChip(c.id, false)); });
      unlocks.appendChild(uc);
    } else {
      unlocks.appendChild(el('p', '', 'No other cards depend on this one.'));
    }
    body.appendChild(unlocks);

    var meta = dSection('Details');
    meta.appendChild(kvList([
      ['Lane', (card.laneLabel || laneLabel(card.lane)) + (card.lane ? ' (' + card.lane + ')' : '')],
      ['Stage', stage ? stage.label : String(card.stage)],
      ['Size', card.size || ''],
      ['Claimed', card.claimedAt ? dateTime(card.claimedAt) + ' · ' + ago(card.claimedAt) : ''],
      ['Completed', card.acceptedAt ? dateTime(card.acceptedAt) + ' · ' + ago(card.acceptedAt) : ''],
      ['File', card.file]
    ]));
    body.appendChild(meta);

    if (card.writePaths && card.writePaths.length) {
      var wp = dSection('Write paths');
      var ul = el('ul', 'd-list code');
      card.writePaths.forEach(function (p) { ul.appendChild(el('li', '', p)); });
      wp.appendChild(ul);
      body.appendChild(wp);
    }
    if (card.acceptance && card.acceptance.length) {
      var ac = dSection('Acceptance checks');
      var al = el('ul', 'd-list');
      card.acceptance.forEach(function (a) { al.appendChild(el('li', '', a)); });
      ac.appendChild(al);
      body.appendChild(ac);
    }

    var sug = card.suggestions || [];
    var sugOpen = sug.filter(function (s) { return !s.dismissed; });
    var sugSec = dSection('Suggestions · ' + sugOpen.length);
    if (sug.length) {
      sug.forEach(function (s) {
        var it = el('div', 'suggest-item' + (s.dismissed ? ' dismissed' : ''));
        var sh = el('div', 'suggest-head');
        sh.appendChild(el('span', 'suggest-author', s.agentLabel || shortAgent(s.agent)));
        var stm = el('span', 'suggest-time', dateTime(s.at) + (ago(s.at) ? ' · ' + ago(s.at) : ''));
        stm.title = s.at;
        sh.appendChild(stm);
        if (s.dismissed) {
          sh.appendChild(tag('Dismissed', ''));
          if (s.dismissedByLabel || s.dismissedBy) sh.appendChild(el('span', 'suggest-time', 'by ' + (s.dismissedByLabel || shortAgent(s.dismissedBy)) + (s.dismissedAt ? ' · ' + dateTime(s.dismissedAt) : '')));
        }
        it.appendChild(sh);
        it.appendChild(el('div', 'suggest-note', s.note));
        sugSec.appendChild(it);
      });
      sugSec.appendChild(el('p', 'suggest-hint', 'Taskmasters can dismiss a suggestion: bun run board dismiss ' + card.id + ' --agent <taskmaster> --note "<why>"'));
    } else {
      sugSec.appendChild(el('p', '', 'No suggestions on this card. Any roster slot can add one with bun run board suggest ' + card.id + ' --agent <slot> --note "<change>".'));
    }
    body.appendChild(sugSec);

    var hist = dSection('History');
    if (card.history && card.history.length) {
      var tl = el('div', 'd-timeline');
      card.history.forEach(function (h) {
        var it = el('div', 'd-tl-item');
        var hd = el('span', 'd-tl-dot');
        hd.style.setProperty('--td', EVENT_COLORS[h.event] || '#64748b');
        it.appendChild(hd);
        var hb = el('div', 'd-tl-body');
        var top = el('div', 'd-tl-top');
        top.appendChild(el('span', 'd-tl-event', String(h.event || 'event').replace(/-/g, ' ')));
        if (h.agentLabel || h.agent) top.appendChild(el('span', 'd-tl-meta', h.agentLabel || shortAgent(h.agent)));
        var tm = el('span', 'd-tl-meta', dateTime(h.at) + (ago(h.at) ? ' · ' + ago(h.at) : ''));
        tm.title = h.at;
        top.appendChild(tm);
        hb.appendChild(top);
        if (h.note) hb.appendChild(el('div', 'd-tl-note', h.note));
        it.appendChild(hb);
        tl.appendChild(it);
      });
      hist.appendChild(tl);
    } else {
      hist.appendChild(el('p', '', 'No history recorded yet.'));
    }
    body.appendChild(hist);
  }
  function agentLabelFor(id) {
    if (!state.data) return id || '';
    return state.data.agentLabels[id] || shortAgent(id);
  }
  function renderSlotDrawer(id) {
    var info = slotById(id);
    var body = $('drawer-body');
    clear(body);
    if (!info) {
      clear($('drawer-eyebrow'));
      $('drawer-title').textContent = 'Slot not found';
      $('drawer-sub').textContent = id || '';
      return;
    }
    var slot = info.slot;
    var acc = info.account;
    var d = state.data;
    var pres = slotPresence(slot);
    var ageBit = pres.age !== null && pres.age !== undefined ? ' · ' + formatAge(pres.age) : '';
    drawerHead(pres.tag + ageBit, 'st-' + pres.cls, slot.id, []);
    $('drawer-title').textContent = slot.label || slot.shortLabel || slot.id;
    $('drawer-sub').textContent = (acc.label || acc.account) + ' · ' + (slot.role === 'taskmaster' ? 'Taskmaster' : slot.role === 'agent' ? 'Agent' : String(slot.role || 'Slot'));
    if (pres.cls === 'quiet') {
      body.appendChild(el('div', 'd-callout', 'Quiet means this slot has not updated the board for a while. It does not mean the agent stopped working.'));
    }
    var card = slot.cardId ? cardById(slot.cardId) : null;
    if (card) {
      var oc = el('button', 'd-owner-card');
      oc.type = 'button';
      oc.setAttribute('data-focus-key', 'owner-card-' + card.id);
      oc.addEventListener('click', function () { openCardDrawer(card.id); });
      var dot = el('span', 'slot-dot');
      dot.style.background = statusColor(card.status === 'accepted' ? 'done' : card.status);
      oc.appendChild(dot);
      var m = el('span', 'slot-main');
      m.appendChild(el('span', 'slot-name mono', card.id));
      m.appendChild(el('span', 'slot-task', card.title));
      oc.appendChild(m);
      oc.appendChild(el('span', 'slot-tag', 'View card'));
      body.appendChild(oc);
    }
    var cur = dSection('Current state');
    cur.appendChild(kvList([
      ['Status', pres.tag + (pres.age !== null && pres.age !== undefined ? ' · last update ' + formatAge(pres.age) + ' ago' : '')],
      ['Open', slot.open ? 'Yes' : 'No'],
      ['Open since', slot.openedAt ? dateTime(slot.openedAt) + (ago(slot.openedAt) ? ' · ' + ago(slot.openedAt) : '') : ''],
      ['Live line', slot.live || ''],
      ['Activity', slot.plainDoing || ''],
      ['Last seen', slot.lastSeenAt ? dateTime(slot.lastSeenAt) + ' · ' + ago(slot.lastSeenAt) : '']
    ]));
    body.appendChild(cur);
    var notes = slot.recentNotes || [];
    if (notes.length) {
      var ns = dSection('Recent updates');
      var tl = el('div', 'd-timeline');
      notes.forEach(function (n) {
        var it = el('div', 'd-tl-item');
        var nd = el('span', 'd-tl-dot');
        nd.style.setProperty('--td', EVENT_COLORS[n.kind] || '#5b9dff');
        it.appendChild(nd);
        var b = el('div', 'd-tl-body');
        var top = el('div', 'd-tl-top');
        top.appendChild(el('span', 'd-tl-event', eventLabel(n.kind || 'update')));
        top.appendChild(el('span', 'd-tl-meta', dateTime(n.at) + (ago(n.at) ? ' · ' + ago(n.at) : '')));
        b.appendChild(top);
        b.appendChild(el('div', 'd-tl-note', n.text));
        it.appendChild(b);
        tl.appendChild(it);
      });
      ns.appendChild(tl);
      body.appendChild(ns);
    }
    var done = d.cards.filter(function (c) { return c.acceptedBy === slot.id; }).sort(function (a, b) { return String(b.acceptedAt || '').localeCompare(String(a.acceptedAt || '')); });
    var doneSec = dSection('Completed by this slot · ' + done.length);
    if (done.length) {
      var chips = el('div', 'chips');
      done.slice(0, 12).forEach(function (c) { chips.appendChild(cardChip(c.id, false)); });
      doneSec.appendChild(chips);
      if (done.length > 12) doneSec.appendChild(el('p', 'd-more', '… and ' + (done.length - 12) + ' more'));
    } else {
      doneSec.appendChild(el('p', '', 'No completed cards from this slot yet.'));
    }
    body.appendChild(doneSec);
  }
  function drawerSig() {
    var d = state.data;
    if (!state.drawer || !d) return '';
    var type = state.drawer.type;
    var id = state.drawer.id;
    if (type === 'card') {
      var card = cardById(id);
      if (!card) return 'card|' + id + '|missing';
      var q = queueMap()[card.id] || null;
      var deps = (card.deps || []).map(function (depId) {
        var dep = cardById(depId);
        return depId + '~' + (dep ? dep.status + '~' + dep.title : '');
      }).join(';');
      var dependents = [];
      d.cards.forEach(function (c) {
        if ((c.deps || []).indexOf(card.id) !== -1) dependents.push(c.id + '~' + c.status + '~' + c.title);
      });
      var ownerId = card.claimAgent || card.acceptedBy || (q ? q.agent : null);
      var ownerMeta = ownerId ? (d.agentLabels[ownerId] || '') + '~' + (d.agentColors[ownerId] || '') : '';
      return 'card|' + card.id + '|' + JSON.stringify(card) + '|' + JSON.stringify(q) + '|' + deps + '|' + dependents.join(';') + '|' + ownerMeta + '|' + JSON.stringify(d.stages);
    }
    if (type === 'slot') {
      var info = slotById(id);
      if (!info) return 'slot|' + id + '|missing';
      var slot = info.slot;
      var acc = info.account;
      var cards = [];
      if (slot.cardId) {
        var current = cardById(slot.cardId);
        if (current) cards.push('cur|' + current.id + '|' + current.status + '|' + current.title);
      }
      d.cards.forEach(function (c) {
        if (c.acceptedBy === slot.id) cards.push('done|' + c.id + '|' + c.status + '|' + c.title + '|' + (c.acceptedAt || ''));
      });
      cards.sort();
      return 'slot|' + slot.id + '|' + stableStringify(slot) + '|' + (acc.account || '') + '|' + (acc.label || '') + '|' + cards.join(';');
    }
    return type + '|' + id;
  }
  function renderDrawer() {
    if (!state.drawer || !state.data) return;
    var sig = drawerSig();
    if (state.drawer.shown && state.drawer.sig === sig) return;
    var viewState = captureViewState();
    var body = $('drawer-body');
    var keep = state.drawer.shown ? body.scrollTop : 0;
    if (state.drawer.type === 'card') renderCardDrawer(state.drawer.id);
    else if (state.drawer.type === 'slot') renderSlotDrawer(state.drawer.id);
    body.scrollTop = keep;
    state.drawer.shown = true;
    state.drawer.sig = sig;
    restoreViewState(viewState);
  }
  function openCardDrawer(id) { openDrawer({ type: 'card', id: id, shown: false }); }
  function openSlotDrawer(id) { openDrawer({ type: 'slot', id: id, shown: false }); }
  function openDrawer(spec) {
    if (state.drawer) {
      state.drawer = spec;
      renderDrawer();
      return;
    }
    state.lastFocus = document.activeElement;
    state.drawer = spec;
    renderDrawer();
    var drawer = $('drawer');
    drawer.classList.add('on');
    drawer.setAttribute('aria-hidden', 'false');
    $('drawer-backdrop').classList.add('on');
    document.body.style.overflow = 'hidden';
    window.setTimeout(function () {
      if (state.drawer) { var btn = $('drawer-close'); if (btn) btn.focus(); }
    }, 40);
  }
  function closeDrawer() {
    if (!state.drawer) return;
    state.drawer = null;
    var drawer = $('drawer');
    drawer.classList.remove('on');
    drawer.setAttribute('aria-hidden', 'true');
    $('drawer-backdrop').classList.remove('on');
    document.body.style.overflow = '';
    if (state.lastFocus && typeof state.lastFocus.focus === 'function') state.lastFocus.focus();
    state.lastFocus = null;
  }

  /* Data flow: change detection, render, toasts */
  function detectChanges(prev, next, first) {
    var ch = { done: {}, claimedCards: {}, newCards: {}, startedSlots: {}, stoppedSlots: {}, quietSlots: {}, newEvents: {}, bumpCols: {} };
    (next.events || []).forEach(function (ev) {
      var key = ev.at + '|' + ev.agent + '|' + ev.kind + '|' + ev.text;
      if (!first && !state.seenEvents[key]) ch.newEvents[key] = true;
      state.seenEvents[key] = true;
    });
    if (first || !prev) return ch;
    var prevCards = {};
    prev.cards.forEach(function (c) { prevCards[c.id] = c; });
    next.cards.forEach(function (c) {
      var p = prevCards[c.id];
      if (!p) { ch.newCards[c.id] = true; return; }
      if (p.status !== 'accepted' && c.status === 'accepted') ch.done[c.id] = c;
      if (p.status !== 'claimed' && c.status === 'claimed') ch.claimedCards[c.id] = c;
    });
    var prevSlots = {};
    prev.accounts.forEach(function (a) { a.slots.forEach(function (s) { prevSlots[s.id] = s; }); });
    next.accounts.forEach(function (a) {
      a.slots.forEach(function (s) {
        var p = prevSlots[s.id];
        if (!p) return;
        if (p.status !== 'working' && s.status === 'working') ch.startedSlots[s.id] = s;
        if (p.status === 'working' && s.status !== 'working') ch.stoppedSlots[s.id] = true;
        if (p.status === 'working' && s.status === 'working' && !p.quiet && !p.stalled && (s.quiet || s.stalled)) ch.quietSlots[s.id] = true;
      });
    });
    var nc = { blocked: 0, ready: 0, claimed: 0, review: (next.taskmasterQueue || []).length, accepted: 0 };
    next.cards.forEach(function (c) { if (c.proposed || c.declined) return; if (nc[c.status] !== undefined) nc[c.status]++; });
    var pc = state.lastColCounts || {};
    Object.keys(nc).forEach(function (k) { if (pc[k] !== undefined && pc[k] !== nc[k]) ch.bumpCols[k] = true; });
    return ch;
  }
  function applyData(next) {
    if (!next || !next.cards) return;
    var first = state.firstRender || !state.data;
    var ch = detectChanges(state.data, next, first);
    state.data = next;
    state.enterCards = {};
    state.flashCards = {};
    state.flashSlots = {};
    state.freshEvents = {};
    state.bumpCols = {};
    if (!first) {
      Object.keys(ch.newCards).forEach(function (id) { state.enterCards[id] = true; });
      Object.keys(ch.done).forEach(function (id) { state.flashCards[id] = 'flash-done'; });
      Object.keys(ch.claimedCards).forEach(function (id) { state.flashCards[id] = 'flash-start'; });
      Object.keys(ch.startedSlots).forEach(function (id) { state.flashSlots[id] = 'flash-start'; });
      Object.keys(ch.stoppedSlots).forEach(function (id) { state.flashSlots[id] = 'flash-stop'; });
      Object.keys(ch.quietSlots).forEach(function (id) { state.flashSlots[id] = 'flash-quiet'; });
      state.freshEvents = ch.newEvents;
      state.bumpCols = ch.bumpCols;
      Object.keys(ch.done).slice(0, 3).forEach(function (id) {
        var c = ch.done[id];
        toast('done', 'Card finished', id + ' · ' + c.title);
      });
      Object.keys(ch.claimedCards).slice(0, 2).forEach(function (id) {
        var c = ch.claimedCards[id];
        toast('start', shortAgent(c.claimAgent) + ' started ' + id, c.title);
      });
      var startedCount = 0;
      Object.keys(ch.startedSlots).forEach(function (id) {
        var s = ch.startedSlots[id];
        if (s.cardId && !ch.claimedCards[s.cardId] && startedCount < 2) {
          toast('start', (s.shortLabel || shortAgent(id)) + ' started ' + s.cardId, s.cardTitle || '');
          startedCount++;
        }
      });
    }
    renderHeader();
    render();
    window.setTimeout(function () {
      state.bumpCols = {};
      state.enterCards = {};
      state.flashCards = {};
      state.flashSlots = {};
      state.freshEvents = {};
    }, 3000);
  }
  /* Render signatures: rebuild a section only when its data or filter changes. */
  function minuteBucket() { return Math.floor(Date.now() / 60000); }
  function stableClone(value) {
    if (Array.isArray(value)) return value.map(stableClone);
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        if (k === 'generatedAt' || k === 'boardUpdatedAt' || k === 'ageMs') return;
        out[k] = stableClone(value[k]);
      });
      return out;
    }
    return value;
  }
  function stableStringify(value) { return JSON.stringify(stableClone(value)); }
  function payloadFingerprint(data) {
    if (!data || typeof data !== 'object') return '';
    return stableStringify(data) || '';
  }
  function progressSig() {
    var d = state.data;
    var latest = null;
    d.cards.forEach(function (card) {
      if (card.status !== 'accepted' || !card.acceptedAt) return;
      if (!latest || String(card.acceptedAt) > String(latest.acceptedAt)) latest = card;
    });
    return d.progress.total.percent + '|' + d.progress.total.accepted + '|' + d.progress.total.total + '|' + d.progress.byCategory.length + '|' + (latest ? latest.id + latest.acceptedAt : '');
  }
  function lanesSig(prefix) {
    return prefix + '|' + state.filterLane + '|' + state.data.progress.byCategory.map(function (l) { return l.id + ':' + l.accepted + '/' + l.total; }).join(',');
  }
  function accountsSig() {
    var d = state.data;
    return d.accounts.map(function (a) {
      return a.account + ':' + a.openCount + ':' + a.taskmasters.concat(a.agents).map(function (s) {
        var note = s.recentNotes && s.recentNotes[0] ? s.recentNotes[0].at + s.recentNotes[0].text : '';
        var ho = s.handoff ? s.handoff.at + '~' + s.handoff.note + '~' + (s.handoff.cardId || '') : '';
        return [s.id, s.open ? 1 : 0, s.status, s.quiet ? 1 : 0, s.stalled ? 1 : 0, s.cardId || '', s.cardTitle || '', s.lastLane || '', s.plainDoing || '', s.lastActionText || '', s.updatedAt || '', s.lastSeenAt || '', s.openedAt || '', note, ho].join('~');
      }).join(';');
    }).join('|');
  }
  function cpuSig() {
    return state.data.accounts.map(function (a) {
      var c = a.cpu || {};
      return a.account + ':' + (c.fresh ? 1 : 0) + ':' + (typeof c.percent === 'number' ? Math.round(c.percent) : '-') + ':' + (c.updatedAt || '');
    }).join('|');
  }
  function pipelineSig() {
    var d = state.data;
    return d.cards.map(function (c) {
      return [c.id, c.status, c.claimedAt || '', c.etaMinutes === null || c.etaMinutes === undefined ? '' : c.etaMinutes, c.acceptedAt || '', c.submittedAt || '', c.headSha || '', c.mergedAt || '', c.mergeCommit || '', c.reviewRound || 0, c.reviewingBy || '', c.reviewState || 'none', c.legacyAccepted ? 1 : 0, c.needsRefinement ? 1 : 0, c.latestNote || '', c.unlocks, (c.blockedBy || []).join('+'), c.lastEventAt || '', c.lastEvent || '', c.prUrl ? 1 : 0, c.claimAgent || '', c.title, c.proposed ? 1 : 0, c.declined ? 1 : 0, (c.suggestions || []).length, (c.proposal && c.proposal.why) || '', (c.decline && c.decline.note) || ''].join('~');
    }).join(';') + '|' + (d.etaFallbackMinutes === null || d.etaFallbackMinutes === undefined ? '' : d.etaFallbackMinutes) + '|' + d.taskmasterQueue.map(function (q) { return [q.id, q.submittedAt, q.headSha || '', q.reviewRound || 0, q.reviewingBy || '', q.reviewState || 'none', q.prUrl ? 1 : 0].join(':'); }).join(';');
  }
  function librarySig() {
    var d = state.data;
    return state.filterStatus + '|' + state.filterLane + '|' + state.search + '|' + state.libLimit + '|' + d.cards.map(function (c) {
      return [c.id, c.status, c.lane, c.title, c.claimedAt || '', c.acceptedAt || '', c.submittedAt || '', c.unlocks, c.claimAgent || '', c.acceptedBy || '', c.lastEventAt || '', c.latestNote || '', c.needsRefinement ? 1 : 0].join('~');
    }).join(';') + '|' + d.taskmasterQueue.map(function (q) { return q.id; }).join(',');
  }
  function activitySig() {
    var d = state.data;
    return state.eventFilter + '|' + (d.events || []).map(function (e) { return e.at + e.agent + e.kind + e.text; }).join(';') + '|' + (d.notes || []).map(function (n) { return n.at + n.agent + n.note; }).join(';');
  }
  function render() {
    if (!state.data) return;
    var viewState = captureViewState();
    var flip = captureRects();
    $('view-live').hidden = state.tab !== 'live';
    $('view-library').hidden = state.tab !== 'library';
    $('view-activity').hidden = state.tab !== 'activity';
    renderTabs();
    if (state.tab === 'live') {
      var pSig = progressSig();
      if (pSig !== state.sigProgress) { renderProgress(); state.sigProgress = pSig; }
      var aSig = accountsSig();
      if (aSig !== state.sigAccounts) { renderAccounts(); state.sigAccounts = aSig; }
      var cSig = cpuSig();
      if (cSig !== state.sigCpu) { renderCpuMeters(); state.sigCpu = cSig; }
      var loSig = lanesSig('live');
      if (loSig !== state.sigLaneOverview) { renderLaneOverview(); state.sigLaneOverview = loSig; }
      var prSig = proposedSig();
      if (prSig !== state.sigProposed) { renderProposed(); state.sigProposed = prSig; }
      var piSig = pipelineSig();
      if (piSig !== state.sigPipeline) { renderPipeline(); state.sigPipeline = piSig; }
      var counts = { blocked: 0, ready: 0, claimed: 0, review: state.data.taskmasterQueue.length, accepted: 0 };
      state.data.cards.forEach(function (c) {
        if (c.proposed || c.declined) return;
        if (c.status === 'blocked') counts.blocked++;
        else if (c.status === 'ready') counts.ready++;
        else if (c.status === 'claimed') counts.claimed++;
        else if (c.status === 'accepted') counts.accepted++;
      });
      state.lastColCounts = counts;
    } else if (state.tab === 'library') {
      populateLaneFilter();
      var lSig = lanesSig('lib');
      if (lSig !== state.sigLanes) { renderLaneProgress(); state.sigLanes = lSig; }
      if (state.filterStatus !== state.sigStatusFilter) { renderStatusFilter(); state.sigStatusFilter = state.filterStatus; }
      var lbSig = librarySig();
      if (lbSig !== state.sigLibrary) { renderLibrary(); state.sigLibrary = lbSig; }
    } else {
      var acSig = activitySig();
      if (acSig !== state.sigActivity) { renderActivity(); state.sigActivity = acSig; }
    }
    animateRects(flip);
    if (state.drawer) renderDrawer();
    state.firstRender = false;
    restoreViewState(viewState);
  }
  function switchTab(tab, focusSearch) {
    if (state.tab === tab) {
      if (focusSearch) { var inp = $('search'); if (inp) { inp.focus(); inp.select(); } }
      return;
    }
    state.tab = tab;
    render();
    var view = $('view-' + tab);
    if (view) {
      view.classList.remove('view-enter');
      view.getBoundingClientRect();
      view.classList.add('view-enter');
    }
    if (focusSearch) {
      var search = $('search');
      if (search) { search.focus(); search.select(); }
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* Data fetch, SSE, init */
  function refresh() {
    if (state.fetchInFlight) {
      state.refreshQueued = true;
      return state.fetchInFlight;
    }
    var run = fetch('/api/board', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('Board request failed: ' + res.status);
        return res.json();
      })
      .then(function (data) {
        state.lastDataAt = Date.now();
        if (!state.connected && state.connMode === 'offline') setConn('polling');
        var fp = payloadFingerprint(data);
        if (fp && fp === state.lastFingerprint) return;
        state.lastFingerprint = fp;
        applyData(data);
      })
      .catch(function (err) {
        if (typeof console !== 'undefined' && console.error) console.error('Board refresh failed:', err && err.message ? err.message : String(err));
        if (!state.connected) {
          if (state.connMode === 'polling' && Date.now() - state.lastDataAt > 15000) setConn('offline');
          else markConnUpdating();
        }
      });
    state.fetchInFlight = run.then(function () {
      state.fetchInFlight = null;
      if (state.refreshQueued) {
        state.refreshQueued = false;
        return refresh();
      }
    });
    return state.fetchInFlight;
  }
  function scheduleRefresh() {
    if (state.refreshTimer) return;
    state.refreshTimer = window.setTimeout(function () {
      state.refreshTimer = null;
      refresh();
    }, 60);
  }
  function triggerRefresh() {
    var btn = $('refresh-btn');
    if (btn) {
      btn.classList.remove('spin');
      btn.getBoundingClientRect();
      btn.classList.add('spin');
    }
    refresh();
  }
  function connectEvents() {
    if (typeof EventSource !== 'function') { markConnUpdating(); return; }
    var es = new EventSource('/api/events');
    state.eventSource = es;
    es.addEventListener('open', function () { markConnLive(); });
    es.addEventListener('hello', function () { markConnLive(); scheduleRefresh(); });
    es.addEventListener('update', function () { markConnLive(); scheduleRefresh(); });
    es.onerror = function () {
      state.connected = false;
      markConnUpdating();
      if (es.readyState === 2) window.setTimeout(function () {
        if (state.eventSource === es) { try { es.close(); } catch (e) {} connectEvents(); }
      }, 5000);
    };
  }
  function isTyping(ev) {
    var t = ev.target;
    if (!t) return false;
    var tag = String(t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable === true;
  }
  function bindStatic() {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
    });
    $('refresh-btn').addEventListener('click', triggerRefresh);
    $('drawer-close').addEventListener('click', closeDrawer);
    $('drawer-backdrop').addEventListener('click', closeDrawer);
    $('lane-filter').addEventListener('change', function (ev) {
      state.filterLane = ev.target.value;
      state.libLimit = 80;
      render();
    });
    $('search').addEventListener('input', function (ev) {
      state.search = ev.target.value || '';
      state.libLimit = 80;
      render();
    });
    window.addEventListener('resize', function () { positionTabPill(true); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (state.drawer) { ev.preventDefault(); closeDrawer(); }
        return;
      }
      if (isTyping(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ev.key === '/') { ev.preventDefault(); switchTab('library', true); return; }
      if (ev.key === '1') { switchTab('live'); return; }
      if (ev.key === '2') { switchTab('library'); return; }
      if (ev.key === '3') { switchTab('activity'); return; }
      if (ev.key === 'r' || ev.key === 'R') { triggerRefresh(); }
    });
  }
  function init() {
    bindStatic();
    positionTabPill(true);
    setConn('');
    refresh();
    connectEvents();
    setInterval(function () { refresh(); }, 5000);
    setInterval(updateClockText, 1000);
  }
  init();
})();
</script>
</body>
</html>`;
