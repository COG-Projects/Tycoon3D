// Self-contained live board HTML (dark glass, account zones, flow board,
// detail drawer, SSE updates, EN/DE, reduced motion, keyboard access).
// Every dynamic value is written with textContent; no data goes into innerHTML.

export const BOARD_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Tycoon 3D · Live Board</title>
<style>
:root {
  --bg: #070b14;
  --bg2: #0b1220;
  --panel: rgba(19, 27, 45, 0.72);
  --panel2: rgba(15, 22, 38, 0.86);
  --line: rgba(148, 163, 184, 0.16);
  --line2: rgba(148, 163, 184, 0.28);
  --text: #e8eefc;
  --muted: #94a3b8;
  --dim: #64748b;
  --blue: #5b9dff;
  --amber: #f6b73c;
  --green: #34d399;
  --red: #fb7185;
  --purple: #a78bfa;
  --cyan: #22d3ee;
  --radius: 16px;
  --shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
  --glass: blur(14px) saturate(130%);
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body {
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--text);
  background:
    radial-gradient(1100px 600px at 8% -10%, rgba(91, 157, 255, 0.20), transparent 60%),
    radial-gradient(900px 520px at 96% 0%, rgba(246, 183, 60, 0.13), transparent 55%),
    radial-gradient(900px 700px at 50% 110%, rgba(52, 211, 153, 0.08), transparent 60%),
    var(--bg);
  background-attachment: fixed;
  min-height: 100vh;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
button { font: inherit; color: inherit; }
a { color: var(--blue); text-decoration: none; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; border-radius: 8px; }
.skip-link { position: absolute; left: -9999px; top: 8px; background: #111827; padding: 8px 12px; border-radius: 8px; z-index: 100; }
.skip-link:focus { left: 12px; }

.wrap { max-width: 1720px; margin: 0 auto; padding: 20px 24px 64px; }
header.top {
  display: flex; align-items: center; gap: 18px; flex-wrap: wrap;
  padding: 14px 18px; margin-bottom: 18px;
  background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); backdrop-filter: var(--glass); box-shadow: var(--shadow);
  position: sticky; top: 10px; z-index: 30;
}
.brand { display: flex; align-items: center; gap: 12px; min-width: 220px; }
.brand-mark {
  width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center;
  background: linear-gradient(135deg, rgba(91, 157, 255, 0.95), rgba(34, 211, 238, 0.75));
  color: #06101f; font-weight: 900; letter-spacing: -0.04em; font-size: 15px;
  box-shadow: 0 8px 24px rgba(91, 157, 255, 0.35);
}
.brand h1 { font-size: 18px; margin: 0; letter-spacing: -0.01em; }
.brand p { margin: 0; font-size: 12px; color: var(--muted); }
.top-spacer { flex: 1; }
.conn {
  display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 700;
  padding: 7px 12px; border-radius: 999px; border: 1px solid var(--line); background: rgba(15, 23, 42, 0.6);
  color: var(--muted); letter-spacing: 0.02em;
}
.conn .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dim); }
.conn.live { color: #b9f7df; border-color: rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.08); }
.conn.live .dot { background: var(--green); box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.6); animation: pulse-ring 2s infinite; }
.conn.offline { color: #fecdd3; border-color: rgba(251, 113, 133, 0.35); background: rgba(251, 113, 133, 0.08); }
.conn.offline .dot { background: var(--red); }
.updated { font-size: 12px; color: var(--dim); font-variant-numeric: tabular-nums; }
.toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.btn {
  border: 1px solid var(--line2); background: rgba(148, 163, 184, 0.08); color: var(--text);
  padding: 7px 12px; border-radius: 10px; cursor: pointer; font-size: 12.5px; font-weight: 650;
  transition: background .15s ease, border-color .15s ease, transform .15s ease;
}
.btn:hover { background: rgba(148, 163, 184, 0.16); border-color: rgba(148, 163, 184, 0.4); }
.btn:active { transform: translateY(1px); }
.btn.primary { background: rgba(91, 157, 255, 0.18); border-color: rgba(91, 157, 255, 0.5); color: #dbeafe; }
.kbd { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; border: 1px solid var(--line2); border-bottom-width: 2px; padding: 1px 5px; border-radius: 5px; color: var(--muted); background: rgba(15,23,42,.7); }

.kpis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
.kpi {
  background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 13px 15px;
  backdrop-filter: var(--glass); position: relative; overflow: hidden;
}
.kpi::after { content: ""; position: absolute; inset: 0 auto 0 0; width: 3px; background: var(--accent, var(--blue)); opacity: .9; }
.kpi .label { font-size: 11.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.07em; font-weight: 700; }
.kpi .value { font-size: 25px; font-weight: 800; letter-spacing: -0.03em; margin-top: 2px; font-variant-numeric: tabular-nums; }
.kpi .sub { font-size: 11.5px; color: var(--dim); margin-top: 1px; }
.kpi.green { --accent: var(--green); } .kpi.amber { --accent: var(--amber); } .kpi.blue { --accent: var(--blue); }
.kpi.purple { --accent: var(--purple); } .kpi.red { --accent: var(--red); } .kpi.cyan { --accent: var(--cyan); }
.kpi .value.green { color: #86efac; } .kpi .value.amber { color: #fcd34d; } .kpi .value.red { color: #fda4af; }

.section-title { display: flex; align-items: center; gap: 10px; margin: 22px 2px 10px; }
.section-title h2 { margin: 0; font-size: 13px; letter-spacing: 0.09em; text-transform: uppercase; color: var(--muted); font-weight: 800; }
.section-title .count { font-size: 11.5px; color: var(--dim); font-variant-numeric: tabular-nums; }

.accounts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.account {
  background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 16px; backdrop-filter: var(--glass); box-shadow: var(--shadow); position: relative; overflow: hidden;
}
.account::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: linear-gradient(90deg, var(--accent), transparent 80%); }
.account-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.account-title { display: flex; align-items: center; gap: 10px; }
.account-badge { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; font-weight: 900; color: #081120; background: var(--accent); font-size: 14px; }
.account-title h3 { margin: 0; font-size: 17px; letter-spacing: -0.01em; }
.account-title .acct-meta { font-size: 11.5px; color: var(--dim); }
.slot-meter { display: flex; align-items: center; gap: 9px; }
.meter-dots { display: flex; gap: 5px; }
.meter-dots i { width: 22px; height: 8px; border-radius: 4px; background: rgba(148, 163, 184, 0.16); display: block; transition: background .25s ease, box-shadow .25s ease; }
.meter-dots i.on { background: var(--accent); box-shadow: 0 0 12px color-mix(in srgb, var(--accent) 55%, transparent); }
.meter-text { font-size: 12px; font-weight: 750; color: var(--muted); font-variant-numeric: tabular-nums; }
.slot-group-label { font-size: 10.5px; letter-spacing: 0.09em; text-transform: uppercase; color: var(--dim); font-weight: 800; margin: 10px 2px 6px; display: flex; justify-content: space-between; }
.slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(185px, 1fr)); gap: 9px; }
.slot {
  text-align: left; position: relative; cursor: pointer; border-radius: 12px; padding: 10px 11px 10px 12px;
  background: rgba(9, 14, 26, 0.62); border: 1px solid var(--line); color: inherit; overflow: hidden;
  transition: border-color .15s ease, transform .15s ease, background .15s ease; min-height: 116px; display: flex; flex-direction: column; gap: 4px;
}
.slot:hover { border-color: rgba(148, 163, 184, 0.42); transform: translateY(-1px); background: rgba(15, 23, 42, 0.78); }
.slot.closed { opacity: 0.64; }
.slot.working { border-color: color-mix(in srgb, var(--accent) 42%, transparent); }
.slot.stalled { border-color: rgba(251, 113, 133, 0.55); }
.slot.is-open::after { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--accent); }
.slot-top { display: flex; align-items: center; gap: 7px; justify-content: space-between; }
.slot-id { display: flex; align-items: center; gap: 6px; font-weight: 800; font-size: 12.5px; letter-spacing: -0.01em; }
.status-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dim); flex: none; }
.slot.working .status-dot { background: var(--green); animation: soft-pulse 1.8s infinite; }
.slot.parked .status-dot { background: var(--amber); }
.slot.stalled .status-dot { background: var(--red); animation: soft-pulse 1s infinite; }
.slot-tags { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.tag { font-size: 9.5px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; padding: 2px 6px; border-radius: 6px; border: 1px solid var(--line); color: var(--muted); background: rgba(148, 163, 184, 0.08); white-space: nowrap; }
.tag.open { color: #a7f3d0; border-color: rgba(52, 211, 153, 0.4); background: rgba(52, 211, 153, 0.1); }
.tag.role { color: var(--muted); }
.tag.work { color: #bbf7d0; border-color: rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.08); }
.tag.park { color: #fde68a; border-color: rgba(246, 183, 60, 0.4); background: rgba(246, 183, 60, 0.1); }
.tag.stall { color: #fecdd3; border-color: rgba(251, 113, 133, 0.5); background: rgba(251, 113, 133, 0.12); }
.tag.pr { color: #bfdbfe; border-color: rgba(91, 157, 255, 0.45); background: rgba(91, 157, 255, 0.12); }
.slot-role { font-size: 11px; color: var(--dim); }
.slot-doing { font-size: 12.5px; color: var(--text); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; min-height: 18px; }
.slot.closed .slot-doing, .slot.idle .slot-doing { color: var(--muted); }
.slot-meta { margin-top: auto; display: flex; justify-content: space-between; gap: 6px; font-size: 10.5px; color: var(--dim); font-variant-numeric: tabular-nums; }
.slot-bar { height: 3px; border-radius: 3px; background: rgba(148, 163, 184, 0.12); overflow: hidden; margin-top: 2px; }
.slot-bar i { display: block; height: 100%; width: 38%; border-radius: 3px; background: linear-gradient(90deg, var(--accent), var(--cyan)); animation: shimmer 1.8s linear infinite; }
.slot.parked .slot-bar i { background: linear-gradient(90deg, var(--amber), #fde68a); animation: none; width: 100%; opacity: .65; }
.slot.stalled .slot-bar i { background: linear-gradient(90deg, var(--red), #fda4af); animation: none; width: 100%; opacity: .7; }

.lower { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 16px; align-items: start; margin-top: 6px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); backdrop-filter: var(--glass); box-shadow: var(--shadow); }
.board-panel { padding: 14px; min-width: 0; }
.rail { display: flex; flex-direction: column; gap: 14px; }
.rail-panel { padding: 13px 14px; }
.rail-panel h3 { margin: 0 0 9px; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-weight: 800; display: flex; justify-content: space-between; gap: 8px; }
.rail-panel h3 span { color: var(--dim); font-weight: 700; }

.filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.search {
  flex: 1; min-width: 190px; max-width: 360px; background: rgba(7, 11, 20, 0.7); border: 1px solid var(--line2);
  color: var(--text); border-radius: 10px; padding: 8px 11px; font-size: 13px; outline: none;
}
.search::placeholder { color: var(--dim); }
.search:focus { border-color: rgba(34, 211, 238, 0.55); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.12); }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { border: 1px solid var(--line); background: rgba(148, 163, 184, 0.06); color: var(--muted); border-radius: 999px; padding: 5px 10px; font-size: 11.5px; font-weight: 700; cursor: pointer; }
.chip:hover { color: var(--text); border-color: var(--line2); }
.chip.on { background: rgba(91, 157, 255, 0.16); border-color: rgba(91, 157, 255, 0.5); color: #dbeafe; }
.toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted); cursor: pointer; user-select: none; }
.toggle input { accent-color: var(--blue); }

.columns { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.col { background: rgba(7, 11, 20, 0.48); border: 1px solid var(--line); border-radius: 12px; padding: 8px; min-width: 0; display: flex; flex-direction: column; max-height: 760px; }
.col-head { display: flex; align-items: center; justify-content: space-between; padding: 3px 4px 8px; border-bottom: 1px solid var(--line); margin-bottom: 8px; }
.col-head h3 { margin: 0; font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 800; display: flex; align-items: center; gap: 6px; }
.col-head h3 i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; background: var(--col, var(--dim)); }
.col-head .num { font-size: 11.5px; color: var(--dim); font-weight: 700; font-variant-numeric: tabular-nums; }
.col[data-status="blocked"] { --col: #64748b; }
.col[data-status="ready"] { --col: var(--cyan); }
.col[data-status="claimed"] { --col: var(--amber); }
.col[data-status="accepted"] { --col: var(--green); }
.col-cards { display: flex; flex-direction: column; gap: 7px; overflow-y: auto; padding: 1px 2px 2px; scrollbar-width: thin; scrollbar-color: rgba(148,163,184,.3) transparent; }
.col-empty { font-size: 12px; color: var(--dim); padding: 14px 6px; text-align: center; border: 1px dashed var(--line); border-radius: 10px; }
.card {
  text-align: left; width: 100%; border: 1px solid var(--line); border-radius: 10px; padding: 9px 10px; cursor: pointer;
  background: rgba(15, 23, 42, 0.72); color: inherit; display: flex; flex-direction: column; gap: 5px;
  transition: border-color .15s ease, transform .15s ease, background .15s ease;
}
.card:hover { border-color: rgba(148, 163, 184, 0.45); background: rgba(23, 34, 56, 0.86); transform: translateY(-1px); }
.card-top { display: flex; align-items: center; gap: 6px; justify-content: space-between; }
.card-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; font-weight: 800; color: #cbd5e1; letter-spacing: 0.01em; }
.card-title { font-size: 12.5px; line-height: 1.35; font-weight: 600; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.card-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 10.5px; color: var(--dim); }
.card-owner { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); font-weight: 650; }
.card-owner i { width: 6px; height: 6px; border-radius: 50%; background: var(--owner, var(--blue)); display: inline-block; }
.card.new-flash { animation: flash-in 1.2s ease; }

.q-item { display: flex; flex-direction: column; gap: 4px; padding: 8px 0; border-top: 1px solid var(--line); }
.q-item:first-of-type { border-top: 0; padding-top: 0; }
.q-top { display: flex; align-items: center; gap: 6px; justify-content: space-between; }
.q-title { font-size: 12px; color: var(--text); line-height: 1.35; }
.q-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 10.5px; color: var(--dim); }
.q-link { font-size: 11px; font-weight: 750; }
.feed { display: flex; flex-direction: column; gap: 0; max-height: 330px; overflow-y: auto; scrollbar-width: thin; }
.feed-item { display: flex; gap: 8px; padding: 7px 0; border-top: 1px solid var(--line); font-size: 12px; }
.feed-item:first-child { border-top: 0; padding-top: 0; }
.feed-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); margin-top: 5px; flex: none; }
.feed-body { min-width: 0; }
.feed-text { color: var(--text); word-break: break-word; }
.feed-meta { font-size: 10.5px; color: var(--dim); margin-top: 1px; }
.alert-item { border-left: 3px solid var(--red); padding: 5px 0 5px 9px; margin-bottom: 8px; font-size: 12px; }
.alert-item:last-child { margin-bottom: 0; }
.empty { font-size: 12px; color: var(--dim); padding: 6px 0; }

.drawer-backdrop { position: fixed; inset: 0; background: rgba(2, 6, 14, 0.55); backdrop-filter: blur(3px); opacity: 0; pointer-events: none; transition: opacity .2s ease; z-index: 50; }
.drawer-backdrop.on { opacity: 1; pointer-events: auto; }
.drawer {
  position: fixed; top: 0; right: 0; bottom: 0; width: min(480px, 94vw); z-index: 60;
  background: var(--panel2); border-left: 1px solid var(--line2); backdrop-filter: var(--glass); box-shadow: -24px 0 60px rgba(0,0,0,.45);
  transform: translateX(102%); transition: transform .22s cubic-bezier(.2,.7,.2,1); display: flex; flex-direction: column;
}
.drawer.on { transform: translateX(0); }
.drawer-head { display: flex; align-items: flex-start; gap: 10px; padding: 16px 16px 12px; border-bottom: 1px solid var(--line); }
.drawer-head h2 { margin: 0; font-size: 17px; letter-spacing: -0.01em; }
.drawer-head .drawer-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
.drawer-head .grow { flex: 1; min-width: 0; }
.drawer-close { border: 1px solid var(--line2); background: rgba(148,163,184,.1); border-radius: 9px; width: 32px; height: 32px; cursor: pointer; font-size: 17px; line-height: 1; flex: none; }
.drawer-close:hover { background: rgba(148,163,184,.2); }
.drawer-body { padding: 14px 16px 30px; overflow-y: auto; scrollbar-width: thin; }
.d-section { margin-bottom: 16px; }
.d-section h4 { margin: 0 0 6px; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.09em; color: var(--dim); font-weight: 800; }
.d-section p { margin: 0; font-size: 13px; color: #dbe4f5; }
.d-kv { display: grid; grid-template-columns: 118px minmax(0, 1fr); gap: 5px 10px; font-size: 12.5px; }
.d-kv dt { color: var(--dim); }
.d-kv dd { margin: 0; word-break: break-word; }
.d-list { margin: 0; padding-left: 18px; font-size: 12.5px; color: #dbe4f5; }
.d-list li { margin-bottom: 3px; }
.d-pr { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 9px; background: rgba(91,157,255,.14); border: 1px solid rgba(91,157,255,.4); font-size: 12px; font-weight: 700; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.note-item { padding: 6px 0; border-top: 1px solid var(--line); font-size: 12px; }
.note-item:first-child { border-top: 0; }
.note-meta { font-size: 10.5px; color: var(--dim); margin-bottom: 1px; }

#toast { position: fixed; left: 50%; bottom: 22px; transform: translate(-50%, 12px); background: #111a2e; border: 1px solid var(--line2); padding: 8px 14px; border-radius: 10px; font-size: 12.5px; opacity: 0; pointer-events: none; transition: opacity .2s ease, transform .2s ease; z-index: 80; }
#toast.on { opacity: 1; transform: translate(-50%, 0); }
footer.foot { margin-top: 22px; font-size: 11.5px; color: var(--dim); display: flex; gap: 12px; flex-wrap: wrap; justify-content: space-between; }

@keyframes soft-pulse { 0%, 100% { opacity: 1; box-shadow: 0 0 0 0 currentColor; } 50% { opacity: .55; } }
@keyframes pulse-ring { 0% { box-shadow: 0 0 0 0 rgba(52,211,153,.55); } 70% { box-shadow: 0 0 0 8px rgba(52,211,153,0); } 100% { box-shadow: 0 0 0 0 rgba(52,211,153,0); } }
@keyframes shimmer { 0% { transform: translateX(-110%); } 100% { transform: translateX(280%); } }
@keyframes flash-in { 0% { background: rgba(91,157,255,.28); border-color: rgba(91,157,255,.7); } 100% { background: rgba(15,23,42,.72); } }

@media (max-width: 1320px) {
  .lower { grid-template-columns: minmax(0, 1fr); }
  .rail { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
}
@media (max-width: 1100px) {
  .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .columns { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .col { max-height: 520px; }
}
@media (max-width: 860px) {
  .accounts { grid-template-columns: minmax(0, 1fr); }
  .wrap { padding: 12px 12px 48px; }
  header.top { position: static; padding: 12px; }
  .rail { grid-template-columns: minmax(0, 1fr); }
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
}
@media (max-width: 560px) {
  .columns { grid-template-columns: minmax(0, 1fr); }
  .col { max-height: none; }
  .slots { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }
  .slot-bar i { animation: none; width: 60%; }
}
</style>
</head>
<body>
<a class="skip-link" href="#board" id="skip-link">Skip to board</a>
<div class="wrap">
  <header class="top">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">T3D</div>
      <div>
        <h1 id="app-title">Tycoon 3D · Live Board</h1>
        <p id="app-sub">2 accounts · 7 slots each · max 5 active chats per account</p>
      </div>
    </div>
    <div class="top-spacer"></div>
    <div class="conn" id="conn" role="status" aria-live="polite"><span class="dot"></span><span id="conn-text">Connecting</span></div>
    <div class="updated" id="updated" aria-live="off"></div>
    <div class="toolbar">
      <button class="btn" id="refresh-btn" type="button" title="Refresh now">↻ <span id="refresh-label">Refresh</span></button>
      <button class="btn" id="lang-btn" type="button" aria-label="Switch language" title="Language / Sprache"><span id="lang-label">DE</span></button>
    </div>
  </header>

  <main id="main">
    <section class="kpis" id="kpis" aria-label="Key numbers"></section>

    <div class="section-title">
      <h2 id="accounts-title">Accounts &amp; Slots</h2>
      <span class="count" id="accounts-count"></span>
      <span class="count" style="margin-left:auto"><span class="kbd">L</span> <span id="lang-hint">language</span> · <span class="kbd">/</span> <span id="search-hint">search</span> · <span class="kbd">Esc</span> <span id="close-hint">close</span></span>
    </div>
    <section class="accounts" id="accounts" aria-label="Accounts and slots"></section>

    <div class="lower">
      <section class="panel board-panel" id="board" aria-label="Card flow board">
        <div class="section-title" style="margin-top:0">
          <h2 id="flow-title">Card Flow</h2>
          <span class="count" id="flow-count"></span>
        </div>
        <div class="filters">
          <input class="search" id="search" type="search" autocomplete="off" spellcheck="false" placeholder="Search card ID or title" aria-label="Search cards">
          <div class="chips" id="lane-chips" role="group" aria-label="Filter by lane"></div>
          <label class="toggle"><input type="checkbox" id="hide-accepted"> <span id="hide-accepted-label">Hide old accepted</span></label>
        </div>
        <div class="columns" id="columns"></div>
      </section>

      <aside class="rail" aria-label="Board details">
        <section class="panel rail-panel" id="queue-panel">
          <h3><span id="queue-title">Taskmaster Queue</span><span id="queue-count"></span></h3>
          <div id="queue"></div>
        </section>
        <section class="panel rail-panel" id="stalled-panel" hidden>
          <h3><span id="stalled-title">Stalled</span><span id="stalled-count"></span></h3>
          <div id="stalled"></div>
        </section>
        <section class="panel rail-panel" id="activity-panel">
          <h3><span id="activity-title">Live Activity</span><span id="activity-count"></span></h3>
          <div class="feed" id="activity"></div>
        </section>
        <section class="panel rail-panel" id="notes-panel">
          <h3><span id="notes-title">Check-ins</span><span id="notes-count"></span></h3>
          <div class="feed" id="notes"></div>
        </section>
      </aside>
    </div>
  </main>
  <footer class="foot">
    <span id="foot-left">Local broker is the source of truth · GitHub Issues mirror changed cards lazily</span>
    <span id="foot-right"></span>
  </footer>
</div>

<div class="drawer-backdrop" id="drawer-backdrop"></div>
<aside class="drawer" id="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" aria-hidden="true">
  <div class="drawer-head">
    <div class="grow">
      <h2 id="drawer-title"></h2>
      <div class="drawer-sub" id="drawer-sub"></div>
    </div>
    <button class="drawer-close" id="drawer-close" type="button" aria-label="Close">✕</button>
  </div>
  <div class="drawer-body" id="drawer-body"></div>
</aside>
<div id="toast" role="status" aria-live="polite"></div>

<script>
(function () {
  'use strict';
  var I18N = {
    en: {
      appTitle: 'Tycoon 3D · Live Board',
      appSub: '2 accounts · 7 slots each · max 5 active chats per account',
      connecting: 'Connecting', live: 'Live', offline: 'Offline',
      refresh: 'Refresh', language: 'Language', langButton: 'DE',
      accountsTitle: 'Accounts & Slots', accountsCount: '{open} of {limit} chats active',
      langHint: 'language', searchHint: 'search', closeHint: 'close',
      flowTitle: 'Card Flow', flowCount: '{shown} of {total} cards shown',
      searchPlaceholder: 'Search card ID or title', searchLabel: 'Search cards',
      allLanes: 'All lanes', hideAccepted: 'Hide old accepted',
      activeChats: 'Active chats', working: 'Working', ready: 'Ready', claimed: 'Claimed', accepted: 'Accepted',
      stalled: 'Stalled', progress: 'Progress', queue: 'Taskmaster Queue', activity: 'Live Activity', notes: 'Check-ins',
      stalledTitle: 'Stalled', taskmasters: 'Taskmasters', agents: 'Agents',
      open: 'open', closed: 'closed', workingLower: 'working', parkedLower: 'parked', idleLower: 'idle', stalledLower: 'stalled',
      noCard: 'No card claimed', noLive: 'No live status',
      blocked: 'Blocked', readyCol: 'Ready', claimedCol: 'Claimed', acceptedCol: 'Accepted',
      emptyCol: 'Nothing here', showMore: 'Show {n} more',
      queueEmpty: 'No cards waiting for a taskmaster.',
      merge: 'merge PR', audit: 'audit', review: 'review', openPr: 'Open PR',
      activityEmpty: 'No activity yet.', notesEmpty: 'No check-ins yet.',
      stalledEmpty: 'Nothing is stalled.',
      cardDetails: 'Card', slotDetails: 'Slot',
      summary: 'Summary', status: 'Status', owner: 'Owner', account: 'Account', role: 'Role', slot: 'Slot',
      pr: 'Pull request', deps: 'Dependencies', blockedBy: 'Blocked by', unlocks: 'Unlocks', writePaths: 'Write paths',
      acceptance: 'Acceptance checks', latestNote: 'Latest note', file: 'Card file', since: 'Since', lastSeen: 'Last seen',
      recentNotes: 'Recent notes', liveNow: 'Live now', doing: 'Doing', stage: 'Stage', lane: 'Lane', size: 'Size',
      none: 'None', openChat: 'open', closedChat: 'closed', updated: 'Updated {time}', ago: '{age} ago',
      justNow: 'just now', minutesShort: 'm', hoursShort: 'h', daysShort: 'd', card: 'Card', noTitle: 'Untitled',
      laneFilter: 'Lane filter', copy: 'Copy', copied: 'Copied', error: 'Could not refresh the board', skip: 'Skip to board',
      footLeft: 'Local broker is the source of truth · GitHub Issues mirror changed cards lazily', footRight: 'Click any slot or card for details'
    },
    de: {
      appTitle: 'Tycoon 3D · Live-Board',
      appSub: '2 Konten · je 7 Plätze · max. 5 aktive Chats pro Konto',
      connecting: 'Verbinde', live: 'Live', offline: 'Offline',
      refresh: 'Aktualisieren', language: 'Sprache', langButton: 'EN',
      accountsTitle: 'Konten & Plätze', accountsCount: '{open} von {limit} Chats aktiv',
      langHint: 'Sprache', searchHint: 'Suchen', closeHint: 'Schließen',
      flowTitle: 'Kartenfluss', flowCount: '{shown} von {total} Karten sichtbar',
      searchPlaceholder: 'Karten-ID oder Titel suchen', searchLabel: 'Karten suchen',
      allLanes: 'Alle Bereiche', hideAccepted: 'Alte erledigte ausblenden',
      activeChats: 'Aktive Chats', working: 'Arbeiten', ready: 'Bereit', claimed: 'Belegt', accepted: 'Erledigt',
      stalled: 'Stockt', progress: 'Fortschritt', queue: 'Taskmaster-Warteschlange', activity: 'Live-Aktivität', notes: 'Check-ins',
      stalledTitle: 'Stockt', taskmasters: 'Taskmaster', agents: 'Agenten',
      open: 'offen', closed: 'zu', workingLower: 'arbeitet', parkedLower: 'geparkt', idleLower: 'leer', stalledLower: 'stockt',
      noCard: 'Keine Karte belegt', noLive: 'Kein Live-Status',
      blocked: 'Blockiert', readyCol: 'Bereit', claimedCol: 'Belegt', acceptedCol: 'Erledigt',
      emptyCol: 'Nichts hier', showMore: '{n} weitere anzeigen',
      queueEmpty: 'Keine Karten warten auf einen Taskmaster.',
      merge: 'PR mergen', audit: 'prüfen', review: 'reviewen', openPr: 'PR öffnen',
      activityEmpty: 'Noch keine Aktivität.', notesEmpty: 'Noch keine Check-ins.',
      stalledEmpty: 'Nichts stockt.',
      cardDetails: 'Karte', slotDetails: 'Platz',
      summary: 'Zusammenfassung', status: 'Status', owner: 'Verantwortlich', account: 'Konto', role: 'Rolle', slot: 'Platz',
      pr: 'Pull Request', deps: 'Abhängigkeiten', blockedBy: 'Blockiert durch', unlocks: 'Schaltet frei', writePaths: 'Schreibpfade',
      acceptance: 'Abnahmekriterien', latestNote: 'Letzte Notiz', file: 'Kartendatei', since: 'Seit', lastSeen: 'Zuletzt gesehen',
      recentNotes: 'Letzte Notizen', liveNow: 'Jetzt live', doing: 'Tut', stage: 'Stufe', lane: 'Bereich', size: 'Größe',
      none: 'Keine', openChat: 'offen', closedChat: 'geschlossen', updated: 'Aktualisiert {time}', ago: 'vor {age}',
      justNow: 'gerade eben', minutesShort: 'Min.', hoursShort: 'Std.', daysShort: 'T', card: 'Karte', noTitle: 'Ohne Titel',
      laneFilter: 'Bereichsfilter', copy: 'Kopieren', copied: 'Kopiert', error: 'Board konnte nicht aktualisiert werden', skip: 'Zum Board springen',
      footLeft: 'Lokaler Broker ist die Quelle der Wahrheit · GitHub Issues spiegeln geänderte Karten verzögert', footRight: 'Klick auf Platz oder Karte zeigt Details'
    }
  };
  var LANE_LABELS = { foundation: 'Foundation', simulation: 'Simulation', world: 'World', economy: 'Economy', graphics: 'Graphics', ui: 'UI', audio: 'Audio' };
  var state = {
    data: null,
    lang: 'en',
    filterLane: 'all',
    search: '',
    hideAccepted: true,
    drawer: null,
    columnLimits: {},
    seenCards: {},
    firstRender: true,
    eventSource: null,
    pollTimer: null,
    connected: false,
    lastUpdatedAt: 0
  };
  var $ = function (id) { return document.getElementById(id); };
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function t(key, vars) {
    var dict = I18N[state.lang] || I18N.en;
    var text = dict[key] || I18N.en[key] || key;
    if (vars) {
      Object.keys(vars).forEach(function (k) { text = text.replace('{' + k + '}', String(vars[k])); });
    }
    return text;
  }
  function applyStaticText() {
    document.documentElement.lang = state.lang;
    document.title = t('appTitle');
    $('app-title').textContent = t('appTitle');
    $('app-sub').textContent = t('appSub');
    $('refresh-label').textContent = t('refresh');
    $('lang-label').textContent = t('langButton');
    $('lang-hint').textContent = t('langHint');
    $('search-hint').textContent = t('searchHint');
    $('close-hint').textContent = t('closeHint');
    $('accounts-title').textContent = t('accountsTitle');
    $('flow-title').textContent = t('flowTitle');
    $('queue-title').textContent = t('queue');
    $('stalled-title').textContent = t('stalledTitle');
    $('activity-title').textContent = t('activity');
    $('notes-title').textContent = t('notes');
    $('hide-accepted-label').textContent = t('hideAccepted');
    $('search').placeholder = t('searchPlaceholder');
    $('search').setAttribute('aria-label', t('searchLabel'));
    $('skip-link').textContent = t('skip');
    $('foot-left').textContent = t('footLeft');
    $('foot-right').textContent = t('footRight');
    updateConnLabel();
  }
  function formatAge(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return '';
    var sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 45) return t('justNow');
    var min = Math.round(sec / 60);
    if (min < 60) return min + ' ' + t('minutesShort');
    var h = Math.floor(min / 60);
    if (h < 24) return h + ' ' + t('hoursShort') + ' ' + (min % 60) + ' ' + t('minutesShort');
    return Math.floor(h / 24) + ' ' + t('daysShort') + ' ' + (h % 24) + ' ' + t('hoursShort');
  }
  function timeText(iso) {
    if (!iso) return '';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return '';
    var diff = Date.now() - ms;
    if (Math.abs(diff) < 12 * 60 * 60 * 1000) {
      try { return new Date(ms).toLocaleTimeString(state.lang === 'de' ? 'de-DE' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
      catch (e) { return new Date(ms).toISOString().slice(11, 19); }
    }
    try { return new Date(ms).toLocaleDateString(state.lang === 'de' ? 'de-DE' : 'en-GB', { day: '2-digit', month: 'short' }); }
    catch (e) { return new Date(ms).toISOString().slice(0, 10); }
  }
  function agentColor(id) {
    var data = state.data;
    if (!data) return 'var(--blue)';
    return (data.agentColors && data.agentColors[id]) || 'var(--blue)';
  }
  function agentLabel(id) {
    var data = state.data;
    if (!id) return t('none');
    return (data && data.agentLabels && data.agentLabels[id]) || id;
  }
  function statusLabel(status) {
    if (status === 'working') return t('workingLower');
    if (status === 'parked') return t('parkedLower');
    if (status === 'stalled') return t('stalledLower');
    return t('idleLower');
  }
  function laneLabel(id) { return LANE_LABELS[id] || id; }
  function tag(text, cls) { return el('span', 'tag' + (cls ? ' ' + cls : ''), text); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function showToast(text) {
    var node = $('toast');
    node.textContent = text;
    node.classList.add('on');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { node.classList.remove('on'); }, 1800);
  }
  function updateConnLabel() {
    var conn = $('conn');
    var text = $('conn-text');
    conn.classList.remove('live', 'offline');
    if (state.connected) { conn.classList.add('live'); text.textContent = t('live'); }
    else if (state.data) { conn.classList.add('offline'); text.textContent = t('connecting'); }
    else { text.textContent = t('connecting'); }
  }

  function renderKpis() {
    var d = state.data;
    var root = $('kpis');
    clear(root);
    var working = 0, open = d.activeSlots.open, limit = d.activeSlots.limit;
    d.accounts.forEach(function (a) { a.slots.forEach(function (s) { if (s.status === 'working') working++; }); });
    var items = [
      { label: t('activeChats'), value: open + '/' + limit, sub: 'max ' + d.activeSlots.perAccount + ' ' + (state.lang === 'de' ? 'pro Konto' : 'per account'), cls: 'blue' },
      { label: t('working'), value: String(working), sub: (d.counts.parked ? d.counts.parked + ' ' + t('parkedLower') : '\u00a0'), cls: 'green' },
      { label: t('ready'), value: String(d.counts.ready), sub: d.ready.length ? d.ready.slice(0, 3).join(', ') : '\u00a0', cls: 'cyan' },
      { label: t('claimed'), value: String(d.counts.claimed), sub: (d.counts.parked || 0) + ' ' + t('parkedLower'), cls: 'amber' },
      { label: t('accepted'), value: d.progress.total.percent + '%', sub: d.counts.accepted + ' / ' + d.counts.total, cls: 'purple' },
      { label: t('stalled'), value: String(d.stalled.length), sub: d.stalled.length ? d.stalled[0].agent : '\u00a0', cls: d.stalled.length ? 'red' : '' }
    ];
    items.forEach(function (item) {
      var box = el('div', 'kpi ' + (item.cls || ''));
      box.appendChild(el('div', 'label', item.label));
      var value = el('div', 'value' + (item.cls ? ' ' + item.cls : ''), item.value);
      box.appendChild(value);
      box.appendChild(el('div', 'sub', item.sub));
      root.appendChild(box);
    });
  }

  function renderSlot(slot, account) {
    var cls = slot.status;
    if (slot.stalled) cls = 'stalled';
    var btn = el('button', 'slot ' + cls + (slot.open ? ' is-open' : ' closed'));
    btn.type = 'button';
    btn.style.setProperty('--accent', slot.color || account.color);
    btn.setAttribute('aria-label', slot.label + ' — ' + statusLabel(slot.status));
    var top = el('div', 'slot-top');
    var idBox = el('span', 'slot-id');
    idBox.appendChild(el('i', 'status-dot'));
    idBox.appendChild(document.createTextNode(slot.shortLabel || slot.id));
    top.appendChild(idBox);
    var tags = el('div', 'slot-tags');
    if (slot.open) tags.appendChild(tag(t('open'), 'open'));
    if (slot.stalled) tags.appendChild(tag(t('stalledLower'), 'stall'));
    else if (slot.status === 'parked') tags.appendChild(tag(t('parkedLower'), 'park'));
    else if (slot.status === 'working') tags.appendChild(tag(t('workingLower'), 'work'));
    top.appendChild(tags);
    btn.appendChild(top);
    btn.appendChild(el('div', 'slot-role', slot.id + (slot.role === 'taskmaster' ? ' · ' + t('taskmasters') : '')));
    var doing = slot.plainDoing || (slot.cardId ? (slot.cardId + ' · ' + (slot.cardTitle || '')) : (slot.open ? (state.lang === 'de' ? 'Bereit für Arbeit' : 'Ready for work') : t('noCard')));
    btn.appendChild(el('div', 'slot-doing', doing));
    if (slot.live && slot.cardId) btn.appendChild(el('div', 'slot-meta', t('liveNow') + ': ' + slot.live));
    var bar = el('div', 'slot-bar');
    bar.appendChild(el('i'));
    btn.appendChild(bar);
    var meta = el('div', 'slot-meta');
    meta.appendChild(el('span', '', slot.cardId ? slot.cardId : ''));
    meta.appendChild(el('span', '', slot.ageMs !== null && slot.ageMs !== undefined ? formatAge(slot.ageMs) : (slot.open ? t('open') : t('closed'))));
    btn.appendChild(meta);
    btn.addEventListener('click', function () { openSlotDrawer(slot.id); });
    return btn;
  }

  function renderAccounts() {
    var d = state.data;
    var root = $('accounts');
    clear(root);
    $('accounts-count').textContent = t('accountsCount', { open: d.activeSlots.open, limit: d.activeSlots.limit });
    d.accounts.forEach(function (account) {
      var panel = el('section', 'account');
      panel.style.setProperty('--accent', account.color);
      panel.setAttribute('aria-label', account.label);
      var head = el('div', 'account-head');
      var title = el('div', 'account-title');
      title.appendChild(el('div', 'account-badge', account.account.toUpperCase()));
      var titleText = el('div');
      titleText.appendChild(el('h3', '', account.label));
      titleText.appendChild(el('div', 'acct-meta', account.openCount + ' / ' + account.maxActiveChats + ' ' + (state.lang === 'de' ? 'aktive Chats' : 'active chats') + ' · ' + account.slots.length + ' ' + (state.lang === 'de' ? 'Plätze' : 'slots')));
      title.appendChild(titleText);
      head.appendChild(title);
      var meter = el('div', 'slot-meter');
      var dots = el('div', 'meter-dots');
      dots.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < account.maxActiveChats; i++) dots.appendChild(el('i', i < account.openCount ? 'on' : ''));
      meter.appendChild(dots);
      meter.appendChild(el('span', 'meter-text', account.openCount + '/' + account.maxActiveChats));
      head.appendChild(meter);
      panel.appendChild(head);
      var tmLabel = el('div', 'slot-group-label');
      tmLabel.appendChild(el('span', '', t('taskmasters')));
      tmLabel.appendChild(el('span', '', account.taskmasters.length + ''));
      panel.appendChild(tmLabel);
      var tmSlots = el('div', 'slots');
      account.taskmasters.forEach(function (slot) { tmSlots.appendChild(renderSlot(slot, account)); });
      panel.appendChild(tmSlots);
      var agLabel = el('div', 'slot-group-label');
      agLabel.appendChild(el('span', '', t('agents')));
      agLabel.appendChild(el('span', '', account.agents.length + ''));
      panel.appendChild(agLabel);
      var agSlots = el('div', 'slots');
      account.agents.forEach(function (slot) { agSlots.appendChild(renderSlot(slot, account)); });
      panel.appendChild(agSlots);
      root.appendChild(panel);
    });
  }

  function renderLaneChips() {
    var d = state.data;
    var root = $('lane-chips');
    clear(root);
    function addChip(id, label) {
      var b = el('button', 'chip' + (state.filterLane === id ? ' on' : ''), label);
      b.type = 'button';
      b.setAttribute('aria-pressed', state.filterLane === id ? 'true' : 'false');
      b.addEventListener('click', function () { state.filterLane = id; renderLaneChips(); renderColumns(); });
      root.appendChild(b);
    }
    addChip('all', t('allLanes'));
    (d.lanes || []).forEach(function (lane) { addChip(lane.id, lane.label); });
  }

  function cardMatches(card) {
    if (state.filterLane !== 'all' && card.lane !== state.filterLane) return false;
    var q = state.search.trim().toLowerCase();
    if (q && (card.id + ' ' + card.title + ' ' + (card.claimAgent || '') + ' ' + (card.summary || '')).toLowerCase().indexOf(q) === -1) return false;
    return true;
  }

  function renderCard(card) {
    var btn = el('button', 'card');
    btn.type = 'button';
    btn.dataset.cardId = card.id;
    if (!state.firstRender && !state.seenCards[card.id]) {
      state.seenCards[card.id] = true;
      btn.classList.add('new-flash');
    }
    btn.setAttribute('aria-label', card.id + ': ' + card.title + ' — ' + card.status);
    var top = el('div', 'card-top');
    top.appendChild(el('span', 'card-id', card.id));
    var tags = el('div', 'slot-tags');
    if (card.integration) tags.appendChild(tag('INT', 'role'));
    if (card.size) tags.appendChild(tag(card.size, 'role'));
    top.appendChild(tags);
    btn.appendChild(top);
    btn.appendChild(el('div', 'card-title', card.title));
    var meta = el('div', 'card-meta');
    meta.appendChild(tag(laneLabel(card.lane), 'role'));
    if (card.stage !== undefined) meta.appendChild(el('span', '', 'S' + card.stage));
    if (card.claimAgent) {
      var owner = el('span', 'card-owner');
      owner.style.setProperty('--owner', agentColor(card.claimAgent));
      owner.appendChild(el('i'));
      owner.appendChild(document.createTextNode(card.claimAgent));
      meta.appendChild(owner);
    } else if (card.acceptedBy) {
      meta.appendChild(el('span', 'card-owner', card.acceptedBy));
    }
    if (card.unlocks > 0 && card.status !== 'accepted') meta.appendChild(el('span', '', '+' + card.unlocks + ' \u21e8'));
    if (card.prUrl) meta.appendChild(tag('PR', 'pr'));
    btn.appendChild(meta);
    if (card.latestNote) {
      var note = el('div', 'card-meta');
      note.appendChild(el('span', '', String(card.latestNote).slice(0, 90)));
      btn.appendChild(note);
    }
    btn.addEventListener('click', function () { openCardDrawer(card.id); });
    return btn;
  }

  function renderColumns() {
    var d = state.data;
    if (!d) return;
    var root = $('columns');
    clear(root);
    var order = ['blocked', 'ready', 'claimed', 'accepted'];
    var labels = { blocked: t('blocked'), ready: t('readyCol'), claimed: t('claimedCol'), accepted: t('acceptedCol') };
    var filtered = d.cards.filter(cardMatches);
    var totalShown = 0;
    var group = { blocked: [], ready: [], claimed: [], accepted: [] };
    filtered.forEach(function (card) { if (group[card.status]) group[card.status].push(card); });
    group.ready.sort(function (a, b) { return (b.unlocks - a.unlocks) || (a.stage - b.stage) || a.id.localeCompare(b.id); });
    group.claimed.sort(function (a, b) { return (b.claimedAt || '').localeCompare(a.claimedAt || ''); });
    group.accepted.sort(function (a, b) { return (b.acceptedAt || '').localeCompare(a.acceptedAt || ''); });
    order.forEach(function (status) {
      var list = group[status];
      if (status === 'accepted' && state.hideAccepted) {
        var cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
        list = list.filter(function (card) { return !!card.prUrl || (card.acceptedAt && Date.parse(card.acceptedAt) >= cutoff); });
      }
      var limitKey = status + ':' + state.filterLane;
      var limit = state.columnLimits[limitKey] || 12;
      var shown = list.slice(0, limit);
      totalShown += shown.length;
      var col = el('section', 'col');
      col.dataset.status = status;
      col.setAttribute('aria-label', labels[status] + ' — ' + list.length);
      var head = el('div', 'col-head');
      var h3 = el('h3');
      h3.appendChild(el('i'));
      h3.appendChild(document.createTextNode(labels[status]));
      head.appendChild(h3);
      head.appendChild(el('span', 'num', Math.min(shown.length, list.length) + (list.length > limit ? ' / ' + list.length : ' / ' + list.length)));
      col.appendChild(head);
      var cardsBox = el('div', 'col-cards');
      if (shown.length === 0) cardsBox.appendChild(el('div', 'col-empty', t('emptyCol')));
      shown.forEach(function (card) { cardsBox.appendChild(renderCard(card)); });
      if (list.length > limit) {
        var more = el('button', 'card', t('showMore', { n: Math.min(24, list.length - limit) }));
        more.type = 'button';
        more.style.justifyContent = 'center';
        more.style.color = 'var(--muted)';
        more.addEventListener('click', function () { state.columnLimits[limitKey] = limit + 24; renderColumns(); });
        cardsBox.appendChild(more);
      }
      col.appendChild(cardsBox);
      root.appendChild(col);
    });
    $('flow-count').textContent = t('flowCount', { shown: totalShown, total: d.cards.length });
  }

  function renderQueue() {
    var d = state.data;
    var root = $('queue');
    clear(root);
    $('queue-count').textContent = d.taskmasterQueue.length ? String(d.taskmasterQueue.length) : '';
    if (!d.taskmasterQueue.length) { root.appendChild(el('div', 'empty', t('queueEmpty'))); return; }
    d.taskmasterQueue.forEach(function (item) {
      var box = el('div', 'q-item');
      var top = el('div', 'q-top');
      top.appendChild(el('span', 'card-id', item.id));
      top.appendChild(tag(item.kind === 'merge' ? t('merge') : item.kind === 'review' ? t('review') : t('audit'), item.kind === 'merge' ? 'pr' : 'role'));
      box.appendChild(top);
      box.appendChild(el('div', 'q-title', item.title));
      var meta = el('div', 'q-meta');
      meta.appendChild(el('span', '', item.agentLabel || item.agent));
      if (item.acceptedAt) meta.appendChild(el('span', '', timeText(item.acceptedAt)));
      if (item.prUrl) {
        var a = el('a', 'q-link', t('openPr'));
        a.href = item.prUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        meta.appendChild(a);
      }
      box.appendChild(meta);
      box.addEventListener('click', function (ev) {
        if (ev.target && ev.target.tagName === 'A') return;
        openCardDrawer(item.id);
      });
      root.appendChild(box);
    });
  }

  function renderStalled() {
    var d = state.data;
    var panel = $('stalled-panel');
    var root = $('stalled');
    clear(root);
    if (!d.stalled.length) { panel.hidden = true; return; }
    panel.hidden = false;
    $('stalled-count').textContent = String(d.stalled.length);
    d.stalled.forEach(function (item) {
      var box = el('div', 'alert-item');
      box.appendChild(el('div', '', item.agentLabel || item.agent));
      box.appendChild(el('div', 'feed-meta', (item.doing || '') + (item.ageMs ? ' · ' + t('ago', { age: formatAge(item.ageMs) }) : '')));
      box.addEventListener('click', function () { openSlotDrawer(item.agent); });
      root.appendChild(box);
    });
  }

  function renderFeed(containerId, list, renderer, emptyText) {
    var root = $(containerId);
    clear(root);
    if (!list.length) { root.appendChild(el('div', 'empty', emptyText)); return; }
    list.forEach(function (item) { root.appendChild(renderer(item)); });
  }

  function renderRail() {
    var d = state.data;
    renderQueue();
    renderStalled();
    $('activity-count').textContent = d.events.length ? String(d.events.length) : '';
    renderFeed('activity', d.events, function (ev) {
      var row = el('div', 'feed-item');
      row.appendChild(el('span', 'feed-dot'));
      var body = el('div', 'feed-body');
      body.appendChild(el('div', 'feed-text', ev.text || ev.kind));
      var meta = el('div', 'feed-meta');
      var name = el('span', '', ev.agentLabel || ev.agent);
      meta.appendChild(name);
      meta.appendChild(document.createTextNode(' · ' + timeText(ev.at) + (ev.cardId ? ' · ' + ev.cardId : '') + ' · ' + ev.kind));
      body.appendChild(meta);
      row.appendChild(body);
      if (ev.cardId) {
        row.style.cursor = 'pointer';
        row.addEventListener('click', function () { openCardDrawer(ev.cardId); });
      }
      return row;
    }, t('activityEmpty'));
    $('notes-count').textContent = d.notes.length ? String(d.notes.length) : '';
    renderFeed('notes', d.notes, function (note) {
      var row = el('div', 'note-item');
      row.appendChild(el('div', 'note-meta', (note.agentLabel || note.agent) + ' · ' + timeText(note.at)));
      row.appendChild(el('div', '', note.note));
      return row;
    }, t('notesEmpty'));
  }

  function renderFooter() {
    var d = state.data;
    if (!d) return;
    var stamp = timeText(d.generatedAt);
    $('updated').textContent = state.lastUpdatedAt ? t('updated', { time: stamp }) : '';
    $('foot-right').textContent = t('footRight');
    $('foot-left').textContent = t('footLeft') + (d.counts.total ? ' · ' + d.counts.accepted + '/' + d.counts.total + ' ' + t('accepted').toLowerCase() + ' (' + d.progress.total.percent + '%)' : '');
  }

  function render() {
    if (!state.data) return;
    renderKpis();
    renderAccounts();
    renderLaneChips();
    renderColumns();
    renderRail();
    renderFooter();
    state.firstRender = false;
    if (state.drawer) renderDrawer();
  }

  function closeDrawer() {
    state.drawer = null;
    $('drawer').classList.remove('on');
    $('drawer').setAttribute('aria-hidden', 'true');
    $('drawer-backdrop').classList.remove('on');
    if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
      try { state.lastFocus.focus(); } catch (e) { /* ignore */ }
    }
    state.lastFocus = null;
  }
  function openDrawer() {
    state.lastFocus = document.activeElement;
    $('drawer').classList.add('on');
    $('drawer').setAttribute('aria-hidden', 'false');
    $('drawer-backdrop').classList.add('on');
    var closeBtn = $('drawer-close');
    if (closeBtn) closeBtn.focus();
  }
  function openCardDrawer(id) { state.drawer = { type: 'card', id: id }; renderDrawer(); openDrawer(); }
  function openSlotDrawer(id) { state.drawer = { type: 'slot', id: id }; renderDrawer(); openDrawer(); }

  function section(title, text) {
    var box = el('div', 'd-section');
    box.appendChild(el('h4', '', title));
    var p = el('p', '', text);
    box.appendChild(p);
    return box;
  }
  function kv(rows) {
    var dl = el('dl', 'd-kv');
    rows.forEach(function (row) {
      if (row[1] === null || row[1] === undefined || row[1] === '') return;
      dl.appendChild(el('dt', '', row[0]));
      var dd = el('dd');
      if (row[2] instanceof Node) dd.appendChild(row[2]); else dd.textContent = String(row[1]);
      dl.appendChild(dd);
    });
    return dl;
  }
  function listSection(title, items) {
    var box = el('div', 'd-section');
    box.appendChild(el('h4', '', title));
    if (!items || !items.length) { box.appendChild(el('p', '', t('none'))); return box; }
    var ul = el('ul', 'd-list');
    items.forEach(function (item) { ul.appendChild(el('li', '', item)); });
    box.appendChild(ul);
    return box;
  }
  function prLink(url) {
    var a = el('a', 'd-pr', t('openPr') + ' \u2197');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  function renderDrawer() {
    if (!state.drawer || !state.data) return;
    var title = $('drawer-title'), sub = $('drawer-sub'), body = $('drawer-body');
    clear(body);
    title.textContent = ''; sub.textContent = '';
    if (state.drawer.type === 'card') {
      var card = null;
      state.data.cards.forEach(function (c) { if (c.id === state.drawer.id) card = c; });
      if (!card) { closeDrawer(); return; }
      title.textContent = card.id;
      sub.textContent = card.title;
      body.appendChild(section(t('summary'), card.summary || card.title));
      body.appendChild(kv([
        [t('status'), card.status === 'accepted' ? t('accepted') : card.status === 'claimed' ? t('claimed') : card.status === 'ready' ? t('ready') : t('blocked')],
        [t('owner'), card.claimAgent ? (agentLabel(card.claimAgent) + ' (' + card.claimAgent + ')') : (card.acceptedBy ? agentLabel(card.acceptedBy) : t('none'))],
        [t('lane'), card.laneLabel || laneLabel(card.lane)],
        [t('stage'), String(card.stage)],
        [t('size'), card.size],
        [t('unlocks'), card.unlocks ? String(card.unlocks) : ''],
        [t('pr'), card.prUrl ? prLink(card.prUrl) : ''],
        [t('deps'), card.deps.length ? card.deps.join(', ') : t('none')],
        [t('blockedBy'), card.blockedBy.length ? card.blockedBy.join(', ') : ''],
        [t('lastSeen') + ' / ' + t('accepted'), card.acceptedAt ? timeText(card.acceptedAt) : ''],
        [t('file'), card.file]
      ]));
      body.appendChild(listSection(t('writePaths'), card.writePaths));
      body.appendChild(listSection(t('acceptance'), card.acceptance));
      if (card.latestNote) body.appendChild(section(t('latestNote'), card.latestNote));
    } else {
      var slot = null, account = null;
      state.data.accounts.forEach(function (a) { a.slots.forEach(function (s) { if (s.id === state.drawer.id) { slot = s; account = a; } }); });
      if (!slot) { closeDrawer(); return; }
      title.textContent = slot.id;
      sub.textContent = slot.label;
      body.appendChild(kv([
        [t('account'), account ? account.label : slot.account],
        [t('role'), slot.role === 'taskmaster' ? t('taskmasters') : t('agents')],
        [t('slot'), slot.slot],
        [t('status'), statusLabel(slot.stalled ? 'stalled' : slot.status)],
        [t('openChat'), slot.open ? t('open') + (slot.openedAt ? ' · ' + timeText(slot.openedAt) : '') : t('closed')],
        [t('card'), slot.cardId ? (slot.cardId + (slot.cardTitle ? ' — ' + slot.cardTitle : '')) : t('none')],
        [t('liveNow'), slot.live || ''],
        [t('doing'), slot.plainDoing || ''],
        [t('lastSeen'), slot.lastSeenAt ? timeText(slot.lastSeenAt) + (slot.ageMs !== null && slot.ageMs !== undefined ? ' (' + formatAge(slot.ageMs) + ')' : '') : '']
      ]));
      if (slot.cardId) {
        var jump = el('button', 'btn primary', t('cardDetails') + ' ' + slot.cardId);
        jump.type = 'button';
        jump.addEventListener('click', function () { openCardDrawer(slot.cardId); });
        body.appendChild(jump);
      }
      var notesBox = el('div', 'd-section');
      notesBox.appendChild(el('h4', '', t('recentNotes')));
      if (!slot.recentNotes || !slot.recentNotes.length) notesBox.appendChild(el('p', '', t('none')));
      else slot.recentNotes.forEach(function (n) {
        var row = el('div', 'note-item');
        row.appendChild(el('div', 'note-meta', n.kind + ' · ' + timeText(n.at)));
        row.appendChild(el('div', '', n.text));
        notesBox.appendChild(row);
      });
      body.appendChild(notesBox);
    }
  }

  function markSeen() {
    if (!state.data) return;
    state.data.cards.forEach(function (c) { state.seenCards[c.id] = true; });
  }

  function setConnected(on) {
    state.connected = on;
    updateConnLabel();
    if (on) stopPolling(); else startPolling();
  }
  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(function () { refresh(); }, 5000);
  }
  function stopPolling() {
    if (!state.pollTimer) return;
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  function refresh() {
    return fetch('/api/board', { cache: 'no-store' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (data) {
        if (!data || !Array.isArray(data.cards) || !Array.isArray(data.accounts)) throw new Error('Bad board data');
        state.data = data;
        state.lastUpdatedAt = Date.now();
        render();
        markSeen();
      })
      .catch(function () {
        if (!state.connected) updateConnLabel();
        if (state.data) showToast(t('error'));
      });
  }

  function connectEvents() {
    if (typeof EventSource === 'undefined') { setConnected(false); return; }
    try {
      if (state.eventSource) state.eventSource.close();
      var es = new EventSource('/api/events');
      state.eventSource = es;
      es.addEventListener('hello', function () { setConnected(true); refresh(); });
      es.addEventListener('update', function () { refresh(); });
      es.onopen = function () { setConnected(true); };
      es.onerror = function () {
        setConnected(false);
        // EventSource reconnects by itself; polling covers the gap.
      };
    } catch (e) { setConnected(false); }
  }

  function setLanguage(lang) {
    state.lang = lang === 'de' ? 'de' : 'en';
    try { localStorage.setItem('tycoon-board-lang', state.lang); } catch (e) { /* ignore */ }
    applyStaticText();
    render();
  }

  function bindEvents() {
    $('refresh-btn').addEventListener('click', function () { refresh(); });
    $('lang-btn').addEventListener('click', function () { setLanguage(state.lang === 'en' ? 'de' : 'en'); });
    $('search').addEventListener('input', function (ev) { state.search = ev.target.value || ''; renderColumns(); });
    $('hide-accepted').addEventListener('change', function (ev) { state.hideAccepted = !!ev.target.checked; renderColumns(); });
    $('drawer-close').addEventListener('click', closeDrawer);
    $('drawer-backdrop').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (ev) {
      var tag = (ev.target && ev.target.tagName) || '';
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable);
      if (ev.key === 'Escape' && state.drawer) { closeDrawer(); return; }
      if (typing) return;
      if (ev.key === '/') { ev.preventDefault(); $('search').focus(); return; }
      if (ev.key === 'l' || ev.key === 'L') { if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) { setLanguage(state.lang === 'en' ? 'de' : 'en'); } }
    });
  }

  function init() {
    var saved = 'en';
    try { saved = localStorage.getItem('tycoon-board-lang') || 'en'; } catch (e) { /* ignore */ }
    state.lang = saved === 'de' ? 'de' : 'en';
    $('hide-accepted').checked = state.hideAccepted;
    applyStaticText();
    bindEvents();
    refresh().then(function () { markSeen(); });
    connectEvents();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
</script>
</body>
</html>`;
