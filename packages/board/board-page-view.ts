// Self-contained HTML page for the Tycoon 3D live board.
// The server in board-page.ts serves this string and /api/board. The page never writes state.
// Data comes from buildBoardPageData(): counts, cards, agents, chats, progress, events, requests.

export const BOARD_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tycoon 3D - Live board</title>
<style>
:root {
  --bg: #070b14;
  --panel: rgba(255, 255, 255, 0.045);
  --panel-2: rgba(255, 255, 255, 0.075);
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.16);
  --text: #eef3ff;
  --muted: #9aa8c2;
  --faint: #7f8ea9;
  --blue: #5b9dff;
  --blue-soft: #8bbcff;
  --green: #34d399;
  --amber: #fbbf24;
  --teal: #2dd4bf;
  --gray: #94a3b8;
  --rose: #fb7185;
  --gray-bg: rgba(148, 163, 184, 0.12);
  --blue-bg: rgba(91, 157, 255, 0.14);
  --green-bg: rgba(52, 211, 153, 0.13);
  --amber-bg: rgba(251, 191, 36, 0.13);
  --teal-bg: rgba(45, 212, 191, 0.12);
}
* { box-sizing: border-box; }
html { color-scheme: dark; }
body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(1000px 520px at 8% -12%, rgba(91, 157, 255, 0.16), transparent 62%),
    radial-gradient(900px 480px at 96% -8%, rgba(45, 212, 191, 0.10), transparent 58%),
    var(--bg);
  color: var(--text);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
}
::selection { background: rgba(91, 157, 255, 0.35); }
button { font: inherit; color: inherit; }
.top {
  position: relative;
  z-index: 20;
  background: rgba(7, 11, 20, 0.9);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.top-row {
  display: flex;
  align-items: center;
  gap: 8px 14px;
  padding: 8px 18px 6px;
  flex-wrap: wrap;
}
.brand { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
h1 { margin: 0; font-size: 15px; font-weight: 750; letter-spacing: -0.015em; line-height: 1.2; }
.brand-sub { margin: 0; color: var(--muted); font-size: 11px; white-space: nowrap; }
.tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  flex-wrap: wrap;
  min-width: 0;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.03);
}
.tab {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 11px;
  min-height: 32px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(255, 255, 255, 0.15);
  color: #cbd5e1;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.06) inset, 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}
.tab:hover { background: rgba(255, 255, 255, 0.11); border-color: rgba(255, 255, 255, 0.3); color: var(--text); }
.tab:active { transform: translateY(1px); }
.tab:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.tab.active { background: rgba(91, 157, 255, 0.18); border-color: rgba(91, 157, 255, 0.75); color: #fff; box-shadow: 0 0 0 1px rgba(91, 157, 255, 0.18), 0 2px 8px rgba(0, 0, 0, 0.28); }
.tab-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--gray); flex: 0 0 6px; }
.tab[data-tab="progress"] .tab-dot { background: var(--blue); }
.tab[data-tab="ready"] .tab-dot { background: var(--teal); }
.tab[data-tab="done"] .tab-dot { background: var(--green); }
.tab[data-tab="blocked"] .tab-dot { background: var(--gray); }
.tab.active[data-tab="progress"] { background: rgba(91, 157, 255, 0.18); border-color: rgba(91, 157, 255, 0.7); color: var(--blue-soft); }
.tab.active[data-tab="ready"] { background: rgba(45, 212, 191, 0.16); border-color: rgba(45, 212, 191, 0.65); color: var(--teal); }
.tab.active[data-tab="done"] { background: rgba(52, 211, 153, 0.16); border-color: rgba(52, 211, 153, 0.65); color: var(--green); }
.tab.active[data-tab="blocked"] { background: rgba(148, 163, 184, 0.16); border-color: rgba(148, 163, 184, 0.55); color: #e2e8f0; }
.tab-num { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--text); font-size: 11px; }
.top-right { display: flex; align-items: center; gap: 7px; margin-left: auto; flex-wrap: wrap; }
.lang {
  display: inline-flex;
  border-radius: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 1px;
}
.lang-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 700;
  padding: 4px 7px;
  min-height: 24px;
  border-radius: 6px;
  cursor: pointer;
}
.lang-btn[aria-pressed="true"] { background: rgba(255, 255, 255, 0.13); color: var(--text); }
.lang-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.live-dot { width: 7px; height: 7px; border-radius: 50%; background: #64748b; flex: 0 0 7px; }
.live-dot.live { background: var(--green); animation: pulse 2s ease-in-out infinite; }
.live-dot.offline { background: #f87171; box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.16); }
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.3); }
  50% { box-shadow: 0 0 0 4px rgba(52, 211, 153, 0); }
}
#live-text { color: var(--text); font-weight: 600; }
.sep { opacity: 0.4; }
.swarm-strip {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 6px;
  padding: 0 18px 8px;
}
.chat-chip {
  min-width: 0;
  padding: 5px 8px 6px;
  border: 1px solid color-mix(in srgb, var(--chat-color, #64748b) 26%, var(--border));
  border-left: 2px solid var(--chat-color, var(--border));
  border-radius: 8px;
  background: color-mix(in srgb, var(--chat-color, #64748b) 7%, rgba(255, 255, 255, 0.03));
}
.chat-chip-top { display: flex; align-items: baseline; gap: 6px; justify-content: space-between; min-width: 0; }
.chat-chip-name { font-size: 10.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: color-mix(in srgb, var(--chat-color, var(--text)) 45%, var(--text)); }
.chat-chip-count { font-size: 10px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.pips { display: flex; align-items: center; gap: 4px; margin-top: 4px; height: 8px; }
.pip {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--agent-color, #64748b);
  opacity: 0.28;
  flex: 0 0 8px;
}
.pip.working { opacity: 1; animation: pipPulse 1.8s ease-in-out infinite; }
.pip.paused { opacity: 0.8; }
.pip.lead { border-radius: 2px; opacity: 0.5; box-shadow: 0 0 0 1px color-mix(in srgb, var(--agent-color, #64748b) 55%, transparent); }
.pip.lead.working { opacity: 1; }
@keyframes pipPulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--agent-color, rgba(91, 157, 255, 0.5)); }
  50% { box-shadow: 0 0 0 3px transparent; }
}
.shell { width: 100%; max-width: none; margin: 0; padding: 12px 18px 28px; }
.offline {
  margin-bottom: 10px;
  padding: 7px 11px;
  border-radius: 8px;
  background: rgba(248, 113, 113, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.3);
  color: #fecaca;
  font-size: 12px;
}
.banners { display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
.banners[hidden] { display: none; }
.banner {
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 11.5px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
}
.banner b { font-weight: 700; }
.banner-sub { color: var(--muted); font-size: 11px; }
.banner.stall { background: rgba(251, 191, 36, 0.10); border-color: rgba(251, 191, 36, 0.4); color: #fde68a; }
.stats-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; align-items: stretch; }
.stat-card {
  flex: 0 1 auto;
  min-width: 96px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  min-width: 0;
}
.stat-total { flex: 1 1 300px; min-width: 220px; }
.stat-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
.stat-label { font-size: 10px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--faint); white-space: nowrap; }
.stat-value { font-size: 12.5px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.stat-big { font-size: 14px; font-weight: 750; font-variant-numeric: tabular-nums; color: var(--text); }
.bar {
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--blue), var(--teal));
  transition: width 0.3s ease;
}
.bar.green .bar-fill { background: linear-gradient(90deg, #22c55e, var(--green)); }
.overview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: stretch;
  margin-bottom: 12px;
}
.section-head { display: flex; align-items: baseline; gap: 8px; margin: 0 0 6px; flex-wrap: wrap; }
.section-title { margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.section-note { font-size: 11px; color: var(--faint); }
.panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.025));
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 12px;
}
.panel-scroll { min-height: 0; }
.overview-grid .panel-scroll {
  flex: 1 1 auto;
  max-height: 154px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
}
.overview-grid .panel > .more-btn { align-self: flex-start; margin-top: 7px; }
.panel-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 7px; flex-wrap: wrap; }
.panel-title { margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); }
.chat-card .panel-title { text-transform: none; letter-spacing: -0.01em; font-size: 12px; color: color-mix(in srgb, var(--chat-color, var(--text)) 45%, var(--text)); }
.chat-card .panel-title::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--chat-color, var(--gray)); margin-right: 6px; vertical-align: 1px; }
.chat-card { border-top: 2px solid color-mix(in srgb, var(--chat-color, var(--border)) 65%, transparent); }
.panel-note { margin-left: auto; font-size: 10.5px; color: var(--faint); white-space: nowrap; }
.controls { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.seg {
  display: inline-flex;
  gap: 1px;
  padding: 1px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid var(--border);
}
.seg-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 700;
  padding: 3px 7px;
  min-height: 22px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}
.seg-btn[aria-pressed="true"] { background: rgba(255, 255, 255, 0.13); color: var(--text); }
.seg-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.cat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px 14px; margin-top: 8px; }
.overview-grid .cat-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.cat-row { min-width: 0; }
.cat-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 3px; }
.cat-name { font-size: 11.5px; color: color-mix(in srgb, var(--cat-color, var(--muted)) 50%, var(--muted)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cat-name::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--cat-color, var(--gray)); margin-right: 5px; vertical-align: 1px; }
.cat-val { font-size: 11px; color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; }
.total-row { margin-bottom: 2px; }
.total-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.total-name { font-size: 11.5px; font-weight: 650; }
.total-val { font-size: 11px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.chat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; align-items: stretch; }
.chat-card .agent-list { flex: 1 1 auto; }
.agent-list { display: flex; flex-direction: column; gap: 3px; }
.agent {
  position: relative;
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  gap: 2px 7px;
  align-items: start;
  padding: 5px 6px 5px 8px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--agent-color, #64748b) 16%, transparent);
  background: color-mix(in srgb, var(--agent-color, #64748b) 7%, rgba(255, 255, 255, 0.025));
  cursor: pointer;
  text-align: left;
  overflow: hidden;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.agent:hover { background: color-mix(in srgb, var(--agent-color, #64748b) 13%, rgba(255, 255, 255, 0.05)); border-color: color-mix(in srgb, var(--agent-color, #64748b) 36%, transparent); }
.agent:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.agent:before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--agent-color, var(--gray));
  opacity: 0.9;
}
.agent.stalled { border-color: rgba(251, 191, 36, 0.45); }
.agent.quiet { border-color: rgba(251, 191, 36, 0.26); }
.agent.flash { border-color: var(--agent-color, var(--blue)); background: rgba(255, 255, 255, 0.06); }
.agent-dot {
  width: 8px;
  height: 8px;
  margin-top: 4px;
  border-radius: 50%;
  background: var(--agent-color, var(--gray));
  box-shadow: 0 0 8px var(--agent-color, transparent);
}
.agent-dot.working { animation: pipPulse 1.8s ease-in-out infinite; }
.agent-dot.stalled { background: var(--amber); animation: none; }
.agent-main { min-width: 0; }
.agent-name { font-size: 12px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: color-mix(in srgb, var(--agent-color, var(--text)) 50%, var(--text)); }
.agent-status {
  font-size: 11px;
  color: var(--muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  line-height: 1.3;
}
.agent-status.working { color: var(--blue-soft); }
.agent-status.paused { color: var(--amber); }
.agent-status.idle { color: var(--teal); }
.agent-status.finished { color: var(--faint); }
.agent-status strong { color: var(--text); font-weight: 600; }
.agent-status .since { color: var(--muted); font-weight: 500; }
.agent-status .since.quiet { color: var(--amber); }
.agent-status .since.stale { color: var(--amber); font-weight: 600; }
.lead-row { cursor: pointer; }
.lead-row:hover { background: color-mix(in srgb, var(--agent-color, #64748b) 7%, rgba(255, 255, 255, 0.025)); border-color: color-mix(in srgb, var(--agent-color, #64748b) 16%, transparent); }
.lead-badge { display: inline-block; margin-left: 5px; padding: 0 4px; border-radius: 4px; font-size: 8.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; vertical-align: 1px; color: var(--muted); border: 1px solid var(--border); background: rgba(255, 255, 255, 0.04); }
.agent-links { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 7px; margin-top: 1px; font-size: 10.5px; color: var(--faint); min-width: 0; }
.agent-last { font-size: 10.5px; color: var(--faint); line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-card-label { color: var(--faint); white-space: nowrap; }
.agent-no-card { color: var(--faint); font-style: italic; }
.agent-card-link { color: var(--blue-soft); }
.sheet-current-card { margin: 4px 0 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
.sheet-current-card b { color: var(--blue-soft); }
.sheet-current-card .card-link { display: inline; font-size: 12px; white-space: normal; }
.card-link {
  appearance: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--blue-soft);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
  text-align: left;
  text-decoration: underline;
  text-decoration-color: rgba(139, 188, 255, 0.35);
  text-underline-offset: 2px;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-link:hover { color: var(--text); }
.card-link:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.agent-more { color: var(--faint); font-size: 10.5px; }
.agent-counts { display: flex; flex-direction: column; align-items: flex-end; gap: 1px; font-size: 10px; color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; padding-top: 1px; }
.agent-counts b { color: var(--green); font-weight: 700; }
.recent-panel .panel-scroll { overflow-x: hidden; }
.recent-list { display: flex; flex-direction: column; gap: 1px; }
.recent-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
.recent-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 22px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--cat-color, var(--border)) 45%, var(--border));
  background: color-mix(in srgb, var(--cat-color, #94a3b8) 12%, transparent);
  color: color-mix(in srgb, var(--cat-color, var(--text)) 30%, var(--text));
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.recent-chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--cat-color, var(--gray)); flex: 0 0 auto; }
.recent-chip:hover { background: color-mix(in srgb, var(--cat-color, #94a3b8) 26%, transparent); }
.recent-chip:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.recent-chip.open, .recent-chip[aria-expanded="true"] {
  background: var(--cat-color, var(--teal));
  border-color: var(--cat-color, var(--teal));
  color: #071018;
  box-shadow: 0 2px 10px color-mix(in srgb, var(--cat-color, var(--teal)) 45%, transparent);
}
.recent-chip.open::before, .recent-chip[aria-expanded="true"]::before { background: #071018; opacity: 0.65; }
.recent-chip-count { font-weight: 600; opacity: 0.75; font-variant-numeric: tabular-nums; }
.recent-chip.chip-fresh { animation: chipPulse 1.2s ease-out 2; }
@keyframes chipPulse {
  0% { transform: scale(1); box-shadow: 0 0 0 0 color-mix(in srgb, var(--cat-color, var(--green)) 80%, transparent); }
  35% { transform: scale(1.18) rotate(-2deg); box-shadow: 0 0 0 6px color-mix(in srgb, var(--cat-color, var(--green)) 30%, transparent); }
  65% { transform: scale(0.96) rotate(1.5deg); box-shadow: 0 0 0 2px color-mix(in srgb, var(--cat-color, var(--green)) 55%, transparent); }
  100% { transform: scale(1); box-shadow: 0 0 0 0 transparent; }
}
.recent-lane-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0 2px 2px 4px; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: color-mix(in srgb, var(--cat-color, var(--faint)) 62%, var(--faint)); }
.recent-lane-list { position: relative; }
.recent-row {
  position: relative;
  display: grid;
  grid-template-columns: 6px minmax(0, 1fr) auto;
  gap: 6px;
  align-items: center;
  min-height: 21px;
  padding: 2px 5px 2px 6px;
  border-radius: 6px;
  border: 0;
  border-left: 3px solid var(--cat-color, transparent);
  cursor: pointer;
  text-align: left;
  width: 100%;
  background: color-mix(in srgb, var(--cat-color, #94a3b8) 9%, transparent);
}
.recent-row:hover { background: color-mix(in srgb, var(--cat-color, #94a3b8) 22%, rgba(255, 255, 255, 0.04)); }
.recent-row:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.recent-row.fresh { background: color-mix(in srgb, var(--cat-color, var(--green)) 24%, rgba(52, 211, 153, 0.10)); }
.recent-row.party {
  z-index: 1;
  animation: finishDrop 0.75s cubic-bezier(0.22, 0.9, 0.28, 1.3) both, finishGlow 3.6s ease-out both;
}
@keyframes finishDrop {
  0% { opacity: 0; transform: translateY(-22px) scale(0.9) rotate(-2deg); }
  50% { opacity: 1; transform: translateY(4px) scale(1.045) rotate(1deg); }
  70% { transform: translateY(-2px) scale(0.985) rotate(-0.6deg); }
  85% { transform: translateY(1px) scale(1.012) rotate(0.3deg); }
  100% { opacity: 1; transform: translateY(0) scale(1) rotate(0deg); }
}
@keyframes finishGlow {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--cat-color, var(--green)) 85%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 46%, transparent); }
  8% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--cat-color, var(--green)) 34%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 40%, transparent); }
  16% { box-shadow: 0 0 0 2px color-mix(in srgb, var(--cat-color, var(--green)) 70%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 18%, transparent); }
  26% { box-shadow: 0 0 0 9px color-mix(in srgb, var(--cat-color, var(--green)) 26%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 42%, transparent); }
  36% { box-shadow: 0 0 0 2px color-mix(in srgb, var(--cat-color, var(--green)) 60%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 16%, transparent); }
  48% { box-shadow: 0 0 0 8px color-mix(in srgb, var(--cat-color, var(--green)) 22%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 38%, transparent); }
  60% { box-shadow: 0 0 0 1px color-mix(in srgb, var(--cat-color, var(--green)) 45%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 16%, transparent); }
  74% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--cat-color, var(--green)) 18%, transparent); background-color: color-mix(in srgb, var(--cat-color, var(--green)) 30%, transparent); }
  100% { box-shadow: 0 0 0 0 transparent; background-color: color-mix(in srgb, var(--cat-color, #34d399) 14%, transparent); }
}
.recent-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--agent-color, var(--gray)); flex: 0 0 auto; }
.recent-main { min-width: 0; }
.recent-line { display: flex; align-items: center; gap: 5px; min-width: 0; }
.recent-id { flex: 0 0 auto; font-size: 9px; font-weight: 800; letter-spacing: 0.02em; color: color-mix(in srgb, var(--cat-color, var(--faint)) 72%, var(--text)); font-variant-numeric: tabular-nums; }
.recent-title-text { flex: 1 1 auto; min-width: 0; font-size: 11px; line-height: 1.25; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.recent-meta { font-size: 9.5px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.recent-new {
  position: absolute;
  top: 50%;
  right: 28px;
  z-index: 3;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--cat-color, var(--green));
  color: #071018;
  font-size: 8.5px;
  line-height: 1.3;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  animation: newBadgePop 3.6s ease-out both;
}
@keyframes newBadgePop {
  0% { opacity: 0; transform: translateY(-50%) scale(0.3) rotate(-12deg); }
  8% { opacity: 1; transform: translateY(-50%) scale(1.25) rotate(4deg); }
  14% { transform: translateY(-50%) scale(0.95) rotate(-2deg); }
  20% { transform: translateY(-50%) scale(1.08) rotate(1deg); }
  28% { transform: translateY(-50%) scale(1) rotate(0deg); }
  78% { opacity: 1; transform: translateY(-50%) scale(1); }
  100% { opacity: 0; transform: translateY(-62%) scale(0.9); }
}
.confetti {
  position: absolute;
  left: 12px;
  top: 50%;
  width: 5px;
  height: 7px;
  margin: -3px 0 0 -2px;
  border-radius: 1.5px;
  background: var(--confetti-color, var(--cat-color, var(--green)));
  opacity: 0;
  pointer-events: none;
  z-index: 2;
  animation: confettiBurst 2.6s cubic-bezier(0.15, 0.65, 0.3, 1) forwards;
  animation-delay: var(--delay, 0s);
}
@keyframes confettiBurst {
  0% { opacity: 0; transform: translate(0, 0) rotate(0deg) scale(0.4); }
  8% { opacity: 1; transform: translate(calc(var(--dx, 0px) * 0.25), calc(var(--dy, 0px) * 0.25 - 4px)) rotate(calc(var(--rot, 0deg) * 0.2)) scale(1.15); }
  55% { opacity: 1; transform: translate(var(--dx, 0px), var(--dy, 0px)) rotate(calc(var(--rot, 0deg) * 0.75)) scale(1); }
  100% { opacity: 0; transform: translate(calc(var(--dx, 0px) * 1.15), calc(var(--dy, 0px) + 14px)) rotate(var(--rot, 0deg)) scale(0.55); }
}
.recent-cat-head > span:first-child::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--cat-color, var(--gray)); margin-right: 5px; vertical-align: 1px; }
.recent-cat { margin-top: 7px; }
.recent-cat:first-child { margin-top: 0; }
.recent-cat-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 2px 4px; margin-bottom: 1px; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: color-mix(in srgb, var(--cat-color, var(--faint)) 55%, var(--faint)); }
.recent-cat-count { font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--faint); }
.more-btn {
  appearance: none;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  padding: 4px 9px;
  min-height: 26px;
  border-radius: 7px;
  cursor: pointer;
  margin-top: 6px;
}
.more-btn:hover { background: var(--panel-2); color: var(--text); }
.more-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.bottom-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: stretch;
  margin-top: 10px;
}
.bottom-grid > .panel:only-child { grid-column: 1 / -1; }
.bottom-grid .panel-scroll {
  max-height: 190px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.18) transparent;
}
.bottom-grid > .panel > .more-btn { align-self: flex-start; }
.ready-strip { margin-top: 10px; padding: 8px 12px; }
.ready-strip .panel-head { margin-bottom: 6px; }
.ready-strip .ready-list { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
.ready-strip > .more-btn { align-self: flex-start; }
.ready-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 4px; }
.ready-row {
  appearance: none;
  display: flex;
  align-items: baseline;
  gap: 7px;
  width: 100%;
  min-width: 0;
  text-align: left;
  background: color-mix(in srgb, var(--cat-color, #2dd4bf) 6%, rgba(255, 255, 255, 0.025));
  border: 1px solid color-mix(in srgb, var(--cat-color, #2dd4bf) 24%, transparent);
  border-left: 2px solid var(--cat-color, var(--teal));
  border-radius: 7px;
  padding: 5px 8px;
  color: var(--text);
  font-size: 11.5px;
  cursor: pointer;
}
.ready-row:hover { background: rgba(255, 255, 255, 0.06); }
.ready-row:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.ready-id { color: var(--faint); font-size: 10px; flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.ready-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ready-lane { flex: 0 0 auto; font-size: 10px; color: color-mix(in srgb, var(--cat-color, var(--faint)) 60%, var(--faint)); white-space: nowrap; }
.feed, .requests { display: flex; flex-direction: column; gap: 1px; }
.feed-row {
  display: grid;
  grid-template-columns: 6px minmax(0, 1fr) auto;
  gap: 7px;
  align-items: start;
  padding: 4px 4px;
  border-radius: 6px;
  font-size: 11.5px;
  line-height: 1.3;
}
.feed-row.clickable { cursor: pointer; }
.feed-row.clickable:hover { background: rgba(255, 255, 255, 0.05); }
.feed-row .dot { width: 6px; height: 6px; margin-top: 5px; border-radius: 50%; background: var(--agent-color, var(--gray)); }
.feed-text { min-width: 0; color: var(--muted); overflow-wrap: anywhere; }
.feed-text b { color: var(--agent-color, var(--text)); font-weight: 600; }
.feed-text strong { color: var(--text); font-weight: 600; }
.feed-meta { font-size: 10px; color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; padding-top: 1px; }
.request-row { display: flex; align-items: baseline; gap: 8px; padding: 4px 4px; font-size: 11.5px; }
.request-title { min-width: 0; flex: 1 1 auto; color: var(--text); }
.request-meta { flex: 0 0 auto; color: var(--faint); font-size: 10.5px; white-space: nowrap; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 7px; }
.card {
  position: relative;
  display: block;
  width: 100%;
  text-align: left;
  appearance: none;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.045), rgba(255, 255, 255, 0.02));
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 7px 9px 6px 11px;
  color: var(--text);
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.card:before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--cat-color, #64748b); }
.card:hover { background: rgba(255, 255, 255, 0.07); }
.card:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.card.done { border-color: color-mix(in srgb, var(--cat-color, #34d399) 22%, var(--border)); }
.card.progress { border-color: color-mix(in srgb, var(--cat-color, #5b9dff) 34%, var(--border)); }
.card.parked { border-color: color-mix(in srgb, var(--cat-color, #fbbf24) 28%, var(--border)); }
.card.ready { border-color: color-mix(in srgb, var(--cat-color, #2dd4bf) 24%, var(--border)); }
.card.blocked { background: rgba(255, 255, 255, 0.018); }
.card.blocked .card-title { color: #c9d4e8; }
.card-title {
  margin: 0 0 1px;
  font-size: 12px;
  line-height: 1.3;
  font-weight: 650;
  letter-spacing: -0.005em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-summary { margin: 0; font-size: 11px; line-height: 1.35; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-foot {
  margin-top: 5px;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.055);
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--faint);
  min-width: 0;
  white-space: nowrap;
}
.card-id { font-variant-numeric: tabular-nums; color: var(--faint); flex: 0 0 auto; }
.card-foot .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--agent-color, var(--gray)); flex: 0 0 6px; }
.card-foot .who { color: var(--agent-color, var(--muted)); font-weight: 600; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.card-lane { flex: 0 1 auto; font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 4px; color: color-mix(in srgb, var(--cat-color, var(--muted)) 65%, var(--text)); background: color-mix(in srgb, var(--cat-color, #64748b) 15%, transparent); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; max-width: 140px; }
.card-foot .state { margin-left: auto; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.card.progress .card-foot .state { color: var(--blue-soft); }
.card.parked .card-foot .state { color: var(--amber); }
.card.done .card-foot .state { color: #7dd3ae; }
.empty {
  padding: 14px 10px;
  border-radius: 9px;
  border: 1px dashed rgba(255, 255, 255, 0.12);
  color: var(--muted);
  font-size: 12px;
  text-align: center;
  background: rgba(255, 255, 255, 0.015);
}
.group-head { display: flex; align-items: baseline; gap: 7px; margin: 10px 0 5px; font-size: 11.5px; font-weight: 700; color: var(--text); }
.group-head:first-child { margin-top: 0; }
.group-head .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--agent-color, var(--gray)); align-self: center; }
.group-count { color: var(--faint); font-weight: 500; font-size: 10.5px; margin-left: auto; font-variant-numeric: tabular-nums; }
.done-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.done-block { margin-top: 12px; }
.done-block:first-of-type { margin-top: 0; }
.cat-block { margin-top: 9px; }
.cat-block:first-child { margin-top: 0; }
.cat-block-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 4px; }
.cat-block-name { font-size: 11px; font-weight: 700; color: color-mix(in srgb, var(--cat-color, var(--text)) 45%, var(--text)); }
.cat-block-name::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--cat-color, var(--gray)); margin-right: 6px; vertical-align: 1px; }
.cat-block-meta { margin-left: auto; font-size: 10px; color: var(--faint); font-variant-numeric: tabular-nums; white-space: nowrap; }
.cat-block .bar { margin-bottom: 5px; }
.foot { margin: 16px 0 0; text-align: center; color: var(--faint); font-size: 10.5px; }
.sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: rgba(3, 6, 12, 0.66);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.sheet-backdrop[hidden] { display: none; }
.sheet {
  width: min(620px, 100%);
  max-height: 84vh;
  overflow-y: auto;
  background: #0d1424;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 14px;
  padding: 14px 16px 16px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
}
.sheet-top { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.sheet-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 700; background: var(--gray-bg); color: #cbd5e1; }
.sheet-badge.done { background: var(--green-bg); color: var(--green); }
.sheet-badge.progress { background: var(--blue-bg); color: var(--blue-soft); }
.sheet-badge.parked { background: var(--amber-bg); color: var(--amber); }
.sheet-badge.ready { background: var(--teal-bg); color: var(--teal); }
.sheet-close {
  margin-left: auto;
  appearance: none;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text);
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}
.sheet-close:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.sheet-title { margin: 0 0 4px; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.3; }
.agent-title { color: color-mix(in srgb, var(--agent-color, var(--text)) 50%, var(--text)); }
.sheet-cat { color: color-mix(in srgb, var(--cat-color, var(--text)) 55%, var(--text)); font-weight: 600; }
.sheet-cat::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--cat-color, var(--gray)); margin-right: 5px; vertical-align: 1px; }
.sheet-summary { margin: 0 0 10px; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
.sheet-meta { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 12px; font-size: 12px; border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 8px; margin: 0; }
.sheet-meta dt { color: var(--faint); }
.sheet-meta dd { margin: 0; color: var(--text); min-width: 0; overflow-wrap: anywhere; }
.sheet-meta .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--agent-color, var(--gray)); margin-right: 5px; }
.sheet-now { margin: 4px 0 0; font-size: 12.5px; color: var(--text); line-height: 1.45; }
.sheet-now b { color: var(--blue-soft); }
.sheet-muted { color: var(--muted); font-size: 12px; margin: 4px 0 0; }
.sheet-section { margin-top: 11px; border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 8px; }
.sheet-section h3 { margin: 0 0 5px; font-size: 10.5px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--faint); }
.sheet-cards { display: flex; flex-direction: column; gap: 4px; }
.sheet-card { appearance: none; display: block; width: 100%; text-align: left; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; color: var(--text); font: inherit; cursor: pointer; }
.sheet-card:hover { background: var(--panel-2); }
.sheet-card:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.sheet-card-title { display: block; font-size: 12px; font-weight: 600; line-height: 1.3; }
.sheet-card-meta { display: block; margin-top: 1px; font-size: 10.5px; color: var(--faint); }
.sheet-note-row { display: flex; gap: 8px; font-size: 11.5px; line-height: 1.35; padding: 2px 0; color: var(--muted); }
.sheet-note-row b { flex: 0 0 auto; color: var(--faint); font-weight: 600; font-variant-numeric: tabular-nums; }
.sheet-note-row span { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
@media (max-width: 1200px) {
  .swarm-strip { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .chat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .overview-grid .cat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 1000px) {
  .overview-grid { grid-template-columns: 1fr; }
  .bottom-grid { grid-template-columns: 1fr; }
}
@media (max-width: 680px) {
  .top-row { padding: 7px 12px 5px; }
  .swarm-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 0 12px 7px; }
  .shell { padding: 10px 12px 24px; }
  .chat-grid { grid-template-columns: 1fr; }
  .overview-grid .cat-grid { grid-template-columns: 1fr; }
  .tabs { order: 3; flex-basis: 100%; }
  .cards { grid-template-columns: 1fr; }
  .agent-status { display: block; -webkit-line-clamp: none; overflow: visible; }
  .sheet-backdrop { padding: 0; align-items: flex-end; }
  .sheet { border-radius: 14px 14px 0 0; max-height: 88vh; }
  .tab { min-height: 36px; }
  .seg-btn { min-height: 28px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *:before, *:after { animation: none !important; transition: none !important; }
}
</style>
</head>
<body>
<header class="top">
  <div class="top-row">
    <div class="brand">
      <h1>Tycoon 3D</h1>
      <p class="brand-sub" id="brand-sub">Live board</p>
    </div>
    <nav id="tabs" class="tabs" aria-label="Board views"></nav>
    <div class="top-right">
      <div class="lang" role="group" aria-label="Language">
        <button type="button" class="lang-btn" id="lang-en" data-lang="en" aria-pressed="true">EN</button>
        <button type="button" class="lang-btn" id="lang-de" data-lang="de" aria-pressed="false">DE</button>
      </div>
      <div class="live-pill" id="live-pill">
        <span class="live-dot" id="live-dot" aria-hidden="true"></span>
        <span id="live-text" role="status" aria-live="polite">Connecting…</span>
        <span class="sep" aria-hidden="true">·</span>
        <span id="updated-at">loading board</span>
      </div>
    </div>
  </div>
  <div id="swarm-strip" class="swarm-strip" aria-label="Swarm chats"></div>
</header>
<main class="shell">
  <div id="offline" class="offline" hidden>Connection lost. Retrying automatically…</div>
  <div id="banners" class="banners"></div>
  <div id="stats" class="stats-row"></div>
  <div id="board"></div>
  <p class="foot" id="foot"></p>
</main>
<div class="sheet-backdrop" id="sheet-backdrop" hidden>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" id="sheet"></div>
</div>
<script>
(function () {
  var data = null;
  var lastKey = null;
  var activeTab = 'now';
  var lang = 'en';
  var winHours = 2;
  var recentMode = 'category';
  var recentOpenLane = '';
  var openCardId = null;
  var openAgentId = null;
  var prevStatus = {};
  var freshIds = {};
  var partyIds = {};
  var partyPlayed = {};
  var pulsePlayed = {};
  var freshTimer = null;
  var flashAgents = {};
  var flashAgentTimer = null;
  var pointerDown = false;
  var pointerTimer = null;
  var inFlight = false;
  var flashTimer = null;

  var tabsEl = document.getElementById('tabs');
  var swarmEl = document.getElementById('swarm-strip');
  var statsEl = document.getElementById('stats');
  var boardEl = document.getElementById('board');
  var bannersEl = document.getElementById('banners');
  var footEl = document.getElementById('foot');
  var livePill = document.getElementById('live-pill');
  var liveDot = document.getElementById('live-dot');
  var liveText = document.getElementById('live-text');
  var updatedEl = document.getElementById('updated-at');
  var offlineEl = document.getElementById('offline');
  var brandSub = document.getElementById('brand-sub');
  var langEn = document.getElementById('lang-en');
  var langDe = document.getElementById('lang-de');
  var sheetBackdrop = document.getElementById('sheet-backdrop');
  var sheetEl = document.getElementById('sheet');

  var I18N = {
    en: {
      brandSub: 'Live board',
      connecting: 'Connecting…',
      loading: 'loading board',
      live: 'Live',
      offline: 'Offline',
      offlineBanner: 'Connection lost. Retrying automatically…',
      foot: 'Updates automatically every 5 seconds.',
      footLang: 'Task text stays in English.',
      tabs: { now: 'Now', progress: 'In progress', ready: 'Ready', done: 'Completed', blocked: 'Not started' },
      roles: { taskmaster: 'Taskmaster', worker: 'Worker' },
      busy: function (w, n) { return w + '/' + n + ' active'; },
      statDone: 'Completed',
      statProgress: 'In progress',
      statReady: 'Ready',
      statParked: 'Parked',
      statBlocked: 'Not started',
      statWorking: 'Working now',
      statChats: 'Chats',
      totalLabel: 'Total',
      progressTitle: 'Progress',
      progressNote: 'Completed cards by category',
      progressValue: function (done, total, pct) { return done + '/' + total + ' · ' + pct + '%'; },
      swarmTitle: 'Swarm',
      swarmNote: function (w, n) { return w + ' of ' + n + ' agents working now'; },
      doingNow: 'Doing now:',
      workingOn: 'Working on:',
      startedAgo: function (t) { return 'started ' + t; },
      updatedAgo: function (t) { return 'updated ' + t; },
      stalledTag: 'stalled',
      pausedOn: 'Paused on:',
      pausedWait: 'waiting for another card',
      pausedReason: function (note) { return 'waiting: ' + note; },
      idle: 'Idle',
      leadBadge: 'Lead',
      idleReady: function (n) { return 'Idle · ' + n + ' ready'; },
      finishedForNow: 'Finished for now',
      cardLabel: 'Card:',
      noCard: 'No card · direct task',
      lastSeen: function (t) { return 'Last seen ' + t; },
      lastSeenDid: function (t, what) { return 'Last seen ' + t + ': ' + what; },
      noActivity: 'No activity yet',
      lastAction: 'Last action',
      currentCard: 'Current card:',
      doneWord: 'done',
      cardLinksMore: function (n) { return '+' + n + ' more'; },
      openAgentHint: 'Click for agent details',
      openCardHint: 'Click for card details',
      recentTitle: 'Recently finished',
      finishedH: function (h) { return h === 1 ? 'hour' : h + ' hours'; },
      recentWindow: function (h) { return 'Last ' + h; },
      finishedNone: function (h) { return 'Nothing finished in the last ' + h + '.'; },
      together: 'Together',
      byCategory: 'By category',
      justFinished: 'Just finished!',
      allCompleted: 'Completed cards',
      recentGroupMeta: function (n) { return n + ' done'; },
      cardsEmpty: 'No cards here.',
      viewAllDone: 'All completed',
      cardStarted: function (t) { return 'started ' + t; },
      cardReady: 'Ready to start',
      cardNotStarted: 'Not started',
      cardPaused: 'Paused',
      doneAt: function (t) { return 'done ' + t; },
      readyTitle: 'Ready now',
      readyNote: function (n) { return n + ' ready to claim'; },
      activityTitle: 'Recent activity',
      activityNote: 'Claims, finishes and pauses',
      feedEmpty: 'No activity yet.',
      feedClaimed: 'started',
      feedFinished: 'finished',
      feedPaused: 'paused',
      requestsTitle: 'Card requests for review',
      requestsNote: function (n) { return n + ' waiting for you'; },
      stalledTitle: 'Stall alert',
      stalledLine: function (who, task, age) { return who + ' on "' + task + '" — no update for ' + age; },
      emptyProgress: 'No cards are in progress right now.',
      emptyReady: 'No cards are ready to start right now.',
      emptyDone: 'No cards are completed yet.',
      emptyBlocked: 'No cards are waiting to start.',
      sheetClose: 'Close',
      sheetStatus: 'Status',
      sheetAgent: 'Agent',
      sheetTime: 'Time',
      sheetCategory: 'Category',
      sheetNote: 'Note',
      sheetWaits: 'Waits for',
      sheetId: 'Card ID',
      statusLabels: { progress: 'In progress', parked: 'Paused', ready: 'Ready', done: 'Completed', blocked: 'Not started' },
      agentBadges: { working: 'Working', paused: 'Paused', idle: 'Idle', finished: 'Finished' },
      workingCards: 'Working on',
      pausedCards: 'Paused cards',
      projectProgress: 'Project progress',
      lastNotes: 'Last notes',
      noNotes: 'No notes yet.',
      doneRecently: 'Done recently',
      noDone: 'Nothing finished yet.',
      projectTitle: function (done, total, pct) { return done + ' of ' + total + ' cards done (' + pct + '%)'; },
      justNow: 'just now',
      min: function (n) { return n + ' min'; },
      hour: function (n) { return n + ' h'; },
      day: function (n) { return n + ' d'; },
      ago: function (t) { return t + ' ago'; },
      today: 'Today'
    },
    de: {
      brandSub: 'Live-Board',
      connecting: 'Verbinde…',
      loading: 'Board wird geladen',
      live: 'Live',
      offline: 'Offline',
      offlineBanner: 'Verbindung verloren. Neuer Versuch läuft automatisch…',
      foot: 'Aktualisiert sich automatisch alle 5 Sekunden.',
      footLang: 'Aufgabentexte bleiben auf Englisch.',
      tabs: { now: 'Jetzt', progress: 'In Arbeit', ready: 'Bereit', done: 'Erledigt', blocked: 'Nicht gestartet' },
      roles: { taskmaster: 'Taskmaster', worker: 'Worker' },
      busy: function (w, n) { return w + '/' + n + ' aktiv'; },
      statDone: 'Erledigt',
      statProgress: 'In Arbeit',
      statReady: 'Bereit',
      statParked: 'Pausiert',
      statBlocked: 'Nicht gestartet',
      statWorking: 'Arbeiten gerade',
      statChats: 'Chats',
      totalLabel: 'Gesamt',
      progressTitle: 'Fortschritt',
      progressNote: 'Erledigte Karten nach Kategorie',
      progressValue: function (done, total, pct) { return done + '/' + total + ' · ' + pct + ' %'; },
      swarmTitle: 'Schwarm',
      swarmNote: function (w, n) { return w + ' von ' + n + ' Agenten arbeiten gerade'; },
      doingNow: 'Macht gerade:',
      workingOn: 'Arbeitet an:',
      startedAgo: function (t) { return 'gestartet ' + t; },
      updatedAgo: function (t) { return 'aktualisiert ' + t; },
      stalledTag: 'stockt',
      pausedOn: 'Pausiert bei:',
      pausedWait: 'wartet auf eine andere Karte',
      pausedReason: function (note) { return 'wartet: ' + note; },
      idle: 'Leerlauf',
      leadBadge: 'Leitung',
      idleReady: function (n) { return 'Leerlauf · ' + n + ' bereit'; },
      finishedForNow: 'Vorerst fertig',
      cardLabel: 'Karte:',
      noCard: 'Keine Karte · direkte Aufgabe',
      lastSeen: function (t) { return 'Zuletzt gesehen ' + t; },
      lastSeenDid: function (t, what) { return 'Zuletzt ' + t + ': ' + what; },
      noActivity: 'Noch keine Aktivität',
      lastAction: 'Letzte Aktion',
      currentCard: 'Aktuelle Karte:',
      doneWord: 'erledigt',
      cardLinksMore: function (n) { return '+' + n + ' mehr'; },
      openAgentHint: 'Klicke für Agentendetails',
      openCardHint: 'Klicke für Kartendetails',
      recentTitle: 'Kürzlich erledigt',
      finishedH: function (h) { return h === 1 ? 'Stunde' : h + ' Stunden'; },
      recentWindow: function (h) { return 'Letzte ' + h; },
      finishedNone: function (h) { return 'In den letzten ' + h + ' nichts erledigt.'; },
      together: 'Zusammen',
      byCategory: 'Nach Kategorie',
      justFinished: 'Gerade fertig!',
      allCompleted: 'Erledigte Karten',
      recentGroupMeta: function (n) { return n + ' erledigt'; },
      cardsEmpty: 'Hier sind keine Karten.',
      viewAllDone: 'Alle erledigten',
      cardStarted: function (t) { return 'gestartet ' + t; },
      cardReady: 'Bereit zum Start',
      cardNotStarted: 'Nicht gestartet',
      cardPaused: 'Pausiert',
      doneAt: function (t) { return 'erledigt ' + t; },
      readyTitle: 'Jetzt bereit',
      readyNote: function (n) { return n + ' bereit zur Übernahme'; },
      activityTitle: 'Letzte Aktivität',
      activityNote: 'Übernahmen, Abschlüsse und Pausen',
      feedEmpty: 'Noch keine Aktivität.',
      feedClaimed: 'gestartet',
      feedFinished: 'erledigt',
      feedPaused: 'pausiert',
      requestsTitle: 'Kartenwünsche zur Prüfung',
      requestsNote: function (n) { return n + ' warten auf dich'; },
      stalledTitle: 'Stockungs-Warnung',
      stalledLine: function (who, task, age) { return who + ' bei „' + task + '“ — keine Aktualisierung seit ' + age; },
      emptyProgress: 'Gerade sind keine Karten in Arbeit.',
      emptyReady: 'Gerade sind keine Karten bereit.',
      emptyDone: 'Noch keine Karten erledigt.',
      emptyBlocked: 'Keine Karten warten auf den Start.',
      sheetClose: 'Schließen',
      sheetStatus: 'Status',
      sheetAgent: 'Agent',
      sheetTime: 'Zeit',
      sheetCategory: 'Kategorie',
      sheetNote: 'Notiz',
      sheetWaits: 'Wartet auf',
      sheetId: 'Karten-ID',
      statusLabels: { progress: 'In Arbeit', parked: 'Pausiert', ready: 'Bereit', done: 'Erledigt', blocked: 'Nicht gestartet' },
      agentBadges: { working: 'Arbeitet', paused: 'Pausiert', idle: 'Leerlauf', finished: 'Vorerst fertig' },
      workingCards: 'Arbeitet an',
      pausedCards: 'Pausierte Karten',
      projectProgress: 'Projektfortschritt',
      lastNotes: 'Letzte Notizen',
      noNotes: 'Noch keine Notizen.',
      doneRecently: 'Kürzlich erledigt',
      noDone: 'Noch nichts erledigt.',
      projectTitle: function (done, total, pct) { return done + ' von ' + total + ' Karten erledigt (' + pct + ' %)'; },
      justNow: 'gerade eben',
      min: function (n) { return n + ' Min.'; },
      hour: function (n) { return n + ' Std.'; },
      day: function (n) { return n + ' T.'; },
      ago: function (t) { return 'vor ' + t; },
      today: 'Heute'
    }
  };

  function t(key) { return I18N[lang][key]; }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function parseDate(value) {
    if (!value) return null;
    var d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtClock(value) {
    var d = parseDate(value) || new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtWhen(value) {
    var d = parseDate(value);
    if (!d) return '';
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var time = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    if (sameDay) return t('today') + ' ' + time;
    var months = lang === 'de'
      ? ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.']
      : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return months[d.getMonth()] + ' ' + d.getDate() + ', ' + time;
  }

  function fmtAgo(value) {
    var d = parseDate(value);
    if (!d) return '';
    var sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (sec < 45) return t('justNow');
    var min = Math.max(1, Math.round(sec / 60));
    if (min < 60) return t('ago')(t('min')(min));
    var hours = Math.round(min / 60);
    if (hours < 24) return t('ago')(t('hour')(hours));
    return t('ago')(t('day')(Math.round(hours / 24)));
  }

  function agentRows() {
    return (data && Array.isArray(data.agents)) ? data.agents.slice() : [];
  }

  function agentInfo(id) {
    var agents = agentRows();
    for (var i = 0; i < agents.length; i++) {
      if (agents[i].id === id) return agents[i];
    }
    return null;
  }

  function leadInfo(id) {
    var chats = (data && Array.isArray(data.chats)) ? data.chats : [];
    for (var i = 0; i < chats.length; i++) {
      var info = chats[i].lead;
      if (info && info.id === id) return info;
    }
    return null;
  }

  function agentName(id) {
    if (data && data.agentLabels && data.agentLabels[id]) return data.agentLabels[id];
    var info = agentInfo(id);
    return info && info.name ? info.name : (id || '');
  }

  function agentColor(id) {
    if (data && data.agentColors && data.agentColors[id]) return data.agentColors[id];
    var info = agentInfo(id);
    return info && info.color ? info.color : '#94a3b8';
  }

  // 13 category colors with a minimum CIEDE2000 distance of 20.
  // The old set had two yellows only 5.1 apart. Keep this set separated.
  var LANE_COLORS = {
    foundation: '#2f8baf',
    world: '#a6cc88',
    roads: '#eeb318',
    vehicles: '#c55d41',
    fleet: '#66d2ce',
    cargo: '#778a2d',
    towns: '#b95f7d',
    economy: '#ac731a',
    visuals: '#7d76b9',
    ui: '#f3aa85',
    audio: '#369375',
    rivals: '#dca2ff',
    qa: '#e2e8f0'
  };

  function laneColor(lane) {
    return LANE_COLORS[lane] || '#94a3b8';
  }

  function chatColorFor(group) {
    var first = group && Array.isArray(group.agents) && group.agents.length ? group.agents[0] : null;
    return first && first.id ? agentColor(first.id) : '#94a3b8';
  }

  function fallbackChatName(chat, kind) {
    if (chat === 1) return 'Taskmaster 1';
    if (chat === 2) return 'Taskmaster 2';
    if (chat >= 3) return 'Worker Swarm ' + (chat - 2);
    return kind === 'taskmaster' ? 'Taskmaster' : 'Worker Swarm';
  }

  function chatNameForAgent(agent) {
    if (!agent) return '';
    if (agent.chatName) return agent.chatName;
    if (agent.chat && data && Array.isArray(data.chats)) {
      for (var i = 0; i < data.chats.length; i++) {
        if (data.chats[i].chat === agent.chat && data.chats[i].name) return data.chats[i].name;
      }
    }
    return fallbackChatName(agent.chat, agent.kind);
  }

  function chatGroups() {
    if (data && Array.isArray(data.chats) && data.chats.length) {
      return data.chats.map(function (group) {
        var agents = Array.isArray(group.agents) ? group.agents : agentRows().filter(function (a) { return a.chat === group.chat; });
        var working = typeof group.working === 'number' ? group.working : agents.filter(function (a) { return a.status === 'working'; }).length;
        return {
          chat: group.chat,
          name: group.name || fallbackChatName(group.chat, group.role),
          role: group.role || (group.chat <= 2 ? 'taskmaster' : 'worker'),
          agents: agents,
          lead: group.lead || null,
          working: working
        };
      });
    }
    var byChat = {};
    var order = [];
    agentRows().forEach(function (agent) {
      if (!byChat[agent.chat]) {
        byChat[agent.chat] = { chat: agent.chat, name: chatNameForAgent(agent), role: agent.kind, agents: [], working: 0 };
        order.push(agent.chat);
      }
      byChat[agent.chat].agents.push(agent);
      if (agent.status === 'working') byChat[agent.chat].working++;
    });
    order.sort(function (a, b) { return a - b; });
    return order.map(function (chat) { return byChat[chat]; });
  }

  function normText(value) {
    var text = String(value || '').toLowerCase();
    var out = '';
    var prevSpace = false;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code <= 32) {
        if (!prevSpace && out.length) out += ' ';
        prevSpace = true;
      } else {
        out += text.charAt(i);
        prevSpace = false;
      }
    }
    out = out.trim();
    while (out.length && '.!?:;'.indexOf(out.charAt(out.length - 1)) !== -1) out = out.slice(0, -1);
    return out.trim();
  }

  function shortNote(text) {
    var first = String(text || '').split(String.fromCharCode(10))[0].trim();
    var cut = first.indexOf('. ');
    if (cut > 12 && cut < 90) first = first.slice(0, cut);
    if (first.length > 96) first = first.slice(0, 95).trim() + '…';
    return first;
  }

  function statusInfo(card) {
    if (card.status === 'accepted') return { cls: 'done', label: t('statusLabels').done };
    if (card.status === 'ready') return { cls: 'ready', label: t('statusLabels').ready };
    if (card.status === 'claimed') {
      return card.parked ? { cls: 'parked', label: t('statusLabels').parked } : { cls: 'progress', label: t('statusLabels').progress };
    }
    return { cls: 'blocked', label: t('statusLabels').blocked };
  }

  function getBuckets() {
    var cards = data && Array.isArray(data.cards) ? data.cards : [];
    var progress = [];
    var parked = [];
    var ready = [];
    var done = [];
    var blocked = [];
    cards.forEach(function (card) {
      if (card.status === 'claimed') {
        if (card.parked) parked.push(card); else progress.push(card);
      } else if (card.status === 'ready') ready.push(card);
      else if (card.status === 'accepted') done.push(card);
      else blocked.push(card);
    });
    done.sort(function (a, b) {
      var ta = parseDate(a.acceptedAt);
      var tb = parseDate(b.acceptedAt);
      return (tb ? tb.getTime() : 0) - (ta ? ta.getTime() : 0);
    });
    return { progress: progress, parked: parked, ready: ready, done: done, blocked: blocked };
  }

  function emptyProgress() {
    return { total: 0, accepted: 0, claimed: 0, parked: 0, ready: 0, blocked: 0, percent: 0 };
  }

  function addToProgress(box, card) {
    box.total++;
    if (card.status === 'accepted') box.accepted++;
    else if (card.status === 'claimed') {
      if (card.parked) box.parked++; else box.claimed++;
    } else if (card.status === 'ready') box.ready++;
    else box.blocked++;
  }

  function finishProgress(box) {
    box.percent = box.total ? Math.round((box.accepted / box.total) * 100) : 0;
    return box;
  }

  function normalizedProgress(src, fallbackTotal) {
    var out = emptyProgress();
    if (src && typeof src === 'object') {
      out.total = typeof src.total === 'number' ? src.total : 0;
      out.accepted = typeof src.accepted === 'number' ? src.accepted : 0;
      out.claimed = typeof src.claimed === 'number' ? src.claimed : 0;
      out.parked = typeof src.parked === 'number' ? src.parked : 0;
      out.ready = typeof src.ready === 'number' ? src.ready : 0;
      out.blocked = typeof src.blocked === 'number' ? src.blocked : 0;
      out.percent = typeof src.percent === 'number' ? src.percent : (out.total ? Math.round((out.accepted / out.total) * 100) : 0);
      return out;
    }
    return fallbackTotal;
  }

  function progressData() {
    var cards = data && Array.isArray(data.cards) ? data.cards : [];
    if (data && data.progress && data.progress.total && Array.isArray(data.progress.byCategory)) {
      var total = normalizedProgress(data.progress.total, emptyProgress());
      var cats = data.progress.byCategory.map(function (cat) {
        var p = normalizedProgress(cat, emptyProgress());
        p.id = cat.id || '';
        p.label = cat.label || cat.id || '';
        return p;
      });
      return { total: total, byCategory: cats };
    }
    var totalBox = emptyProgress();
    var order = [];
    var byLane = {};
    cards.forEach(function (card) {
      addToProgress(totalBox, card);
      var lane = card.lane || 'other';
      if (!byLane[lane]) {
        byLane[lane] = { box: emptyProgress(), label: card.laneLabel || lane, id: lane };
        order.push(lane);
      }
      addToProgress(byLane[lane].box, card);
    });
    finishProgress(totalBox);
    return {
      total: totalBox,
      byCategory: order.map(function (lane) {
        var item = byLane[lane];
        finishProgress(item.box);
        item.box.id = item.id;
        item.box.label = item.label;
        return item.box;
      })
    };
  }

  function laneLabel(lane) {
    if (data && Array.isArray(data.lanes)) {
      for (var i = 0; i < data.lanes.length; i++) {
        if (data.lanes[i].id === lane) return data.lanes[i].label || lane;
      }
    }
    var cards = data && Array.isArray(data.cards) ? data.cards : [];
    for (var j = 0; j < cards.length; j++) {
      if (cards[j].lane === lane && cards[j].laneLabel) return cards[j].laneLabel;
    }
    return lane || '';
  }

  function progressBar(done, total, label, color) {
    var pct = total > 0 ? Math.round((done / total) * 100) : 0;
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    var bar = el('div', 'bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(pct));
    if (label) bar.setAttribute('aria-label', label);
    var fill = el('div', 'bar-fill');
    fill.style.width = pct + '%';
    if (color) fill.style.background = color;
    bar.appendChild(fill);
    return bar;
  }

  function findCardById(cardId) {
    var cards = data && Array.isArray(data.cards) ? data.cards : [];
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].id === cardId) return cards[i];
    }
    return null;
  }

  function workingCount() {
    var n = 0;
    agentRows().forEach(function (agent) { if (agent.status === 'working') n++; });
    chatGroups().forEach(function (group) { if (group.lead && group.lead.status === 'working') n++; });
    return n;
  }

  function agentTotal() {
    var total = agentRows().length;
    chatGroups().forEach(function (group) { if (group.lead) total += 1; });
    return total;
  }

  function renderSwarmStrip() {
    swarmEl.textContent = '';
    if (!data) return;
    chatGroups().forEach(function (group) {
      var lead = group.lead || null;
      var chipWorking = group.working + (lead && lead.status === 'working' ? 1 : 0);
      var chipTotal = group.agents.length + (lead ? 1 : 0);
      var chip = el('div', 'chat-chip');
      chip.style.setProperty('--chat-color', chatColorFor(group));
      chip.title = group.name + ' · ' + t('busy')(chipWorking, chipTotal);
      var top = el('div', 'chat-chip-top');
      top.appendChild(el('span', 'chat-chip-name', group.name));
      top.appendChild(el('span', 'chat-chip-count', t('busy')(chipWorking, chipTotal)));
      chip.appendChild(top);
      var pips = el('div', 'pips');
      if (lead) {
        var leadPip = el('span', 'pip lead ' + (lead.status || ''));
        leadPip.style.setProperty('--agent-color', lead.color || agentColor(lead.id));
        var leadState = (t('agentBadges') && t('agentBadges')[lead.status]) ? t('agentBadges')[lead.status] : lead.status;
        leadPip.title = (lead.name || agentName(lead.id)) + ' · ' + (lead.plainDoing || lead.doing || leadState || '');
        pips.appendChild(leadPip);
      }
      group.agents.forEach(function (agent) {
        var pip = el('span', 'pip ' + (agent.status || ''));
        pip.style.setProperty('--agent-color', agentColor(agent.id));
        var stateLabel = (t('agentBadges') && t('agentBadges')[agent.status]) ? t('agentBadges')[agent.status] : agent.status;
        pip.title = (agent.name || agentName(agent.id)) + ' · ' + (agent.doing || stateLabel || '');
        pips.appendChild(pip);
      });
      chip.appendChild(pips);
      swarmEl.appendChild(chip);
    });
  }

  function renderTabs() {
    tabsEl.textContent = '';
    if (!data) return;
    var counts = data.counts || {};
    var claimed = typeof counts.claimed === 'number' ? counts.claimed : 0;
    var parked = typeof counts.parked === 'number' ? counts.parked : 0;
    var tabs = [
      { id: 'now', label: t('tabs').now, num: '' },
      { id: 'progress', label: t('tabs').progress, num: String(claimed + parked) },
      { id: 'ready', label: t('tabs').ready, num: String(counts.ready || 0) },
      { id: 'done', label: t('tabs').done, num: String(counts.accepted || 0) },
      { id: 'blocked', label: t('tabs').blocked, num: String(counts.blocked || 0) }
    ];
    tabs.forEach(function (tab) {
      var btn = el('button', 'tab' + (activeTab === tab.id ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('data-tab', tab.id);
      btn.setAttribute('aria-pressed', activeTab === tab.id ? 'true' : 'false');
      if (activeTab === tab.id) btn.setAttribute('aria-current', 'page');
      btn.title = t('tabs')[tab.id];
      if (tab.id !== 'now') btn.appendChild(el('span', 'tab-dot'));
      btn.appendChild(el('span', '', tab.label));
      if (tab.num !== '') btn.appendChild(el('span', 'tab-num', tab.num));
      btn.addEventListener('click', function () { setTab(tab.id); });
      tabsEl.appendChild(btn);
    });
  }

  function renderStats() {
    statsEl.textContent = '';
    if (!data) return;
    var counts = data.counts || {};
    var pd = progressData();
    var totalBox = pd.total;
    var totalCards = totalBox.total || counts.total || 0;
    var accepted = totalBox.accepted || counts.accepted || 0;
    var pct = totalBox.percent;

    var totalCard = el('div', 'stat-card stat-total');
    var totalTop = el('div', 'stat-top');
    totalTop.appendChild(el('span', 'stat-label', t('statDone')));
    totalTop.appendChild(el('span', 'stat-value', accepted + ' / ' + totalCards + ' · ' + pct + '%'));
    totalCard.appendChild(totalTop);
    totalCard.appendChild(progressBar(accepted, totalCards, t('totalLabel')));
    statsEl.appendChild(totalCard);

    function smallStat(label, value) {
      var box = el('div', 'stat-card');
      var top = el('div', 'stat-top');
      top.appendChild(el('span', 'stat-label', label));
      box.appendChild(top);
      box.appendChild(el('div', 'stat-big', value));
      statsEl.appendChild(box);
    }
    var claimed = typeof counts.claimed === 'number' ? counts.claimed : totalBox.claimed;
    var parked = typeof counts.parked === 'number' ? counts.parked : totalBox.parked;
    smallStat(t('statProgress'), String(claimed));
    if (parked > 0) smallStat(t('statParked'), String(parked));
    smallStat(t('statReady'), String(typeof counts.ready === 'number' ? counts.ready : totalBox.ready));
    smallStat(t('statBlocked'), String(typeof counts.blocked === 'number' ? counts.blocked : totalBox.blocked));
    smallStat(t('statWorking'), String(workingCount()));
    smallStat(t('statChats'), String(chatGroups().length));
  }

  function cardLinkEl(card, includeId) {
    var text = includeId ? ((card.id || '') + (card.title ? ' · ' + card.title : '')) : (card.title || card.id);
    var btn = el('button', 'card-link' + (includeId ? ' agent-card-link' : ''), text);
    btn.type = 'button';
    btn.title = card.id + (card.title ? ' · ' + card.title : '');
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openSheet(card.id);
    });
    return btn;
  }

  function sameCardId(a, b) {
    return !!(a && b && a.id && b.id && a.id === b.id);
  }

  function cardLabelLine(card) {
    if (!card) return el('span', 'agent-no-card', t('noCard'));
    var wrap = el('span', 'agent-card-line');
    wrap.appendChild(el('span', 'agent-card-label', t('cardLabel') + ' '));
    wrap.appendChild(cardLinkEl(card, true));
    return wrap;
  }

  function agentRowEl(agent) {
    var row = el('div', 'agent' + (flashAgents[agent.id] ? ' flash' : '') + (agent.stalled ? ' stalled' : agent.quiet ? ' quiet' : ''));
    row.style.setProperty('--agent-color', agentColor(agent.id));
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.title = t('openAgentHint');
    row.addEventListener('click', function () { openAgent(agent.id); });
    row.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openAgent(agent.id); }
    });
    row.appendChild(el('span', 'agent-dot' + (agent.status === 'working' ? ' working' : '') + (agent.stalled ? ' stalled' : '')));

    var main = el('div', 'agent-main');
    main.appendChild(el('div', 'agent-name', agent.name || agentName(agent.id)));

    var statusLine = el('div', 'agent-status ' + (agent.status || ''));
    var working = Array.isArray(agent.working) ? agent.working : [];
    var paused = Array.isArray(agent.paused) ? agent.paused : [];
    var currentCard = agent.currentCard || null;
    if (!currentCard && working.length) currentCard = working[0];
    if (!currentCard && paused.length) currentCard = paused[0];
    if (agent.status === 'working') {
      var label = agent.special ? t('doingNow') : t('workingOn');
      statusLine.appendChild(el('span', '', label + ' '));
      var workText = agent.plainDoing || agent.doing || '';
      if (workText) statusLine.appendChild(el('strong', '', workText));
      var started = agent.startedAt || agent.since || agent.liveSince;
      if (started) statusLine.appendChild(el('span', 'since', ' · ' + t('startedAgo')(fmtAgo(started))));
      if (agent.updatedAt) statusLine.appendChild(el('span', 'since' + (agent.stalled ? ' stale' : agent.quiet ? ' quiet' : ''), ' · ' + t('updatedAgo')(fmtAgo(agent.updatedAt))));
      if (agent.stalled) statusLine.appendChild(el('span', 'since stale', ' · ' + t('stalledTag')));
    } else if (agent.status === 'paused') {
      statusLine.appendChild(el('span', '', t('pausedOn') + ' '));
      statusLine.appendChild(el('strong', '', agent.plainDoing || agent.doing || ''));
      var pausedNote = paused[0] && paused[0].note ? paused[0].note : null;
      statusLine.appendChild(el('span', '', ' · ' + (pausedNote ? t('pausedReason')(shortNote(pausedNote)) : t('pausedWait'))));
    } else if (agent.status === 'idle') {
      statusLine.textContent = agent.readyCount > 0 ? t('idleReady')(agent.readyCount) : t('idle');
    } else {
      statusLine.textContent = t('finishedForNow');
    }
    statusLine.title = statusLine.textContent;
    main.appendChild(statusLine);

    if (agent.status === 'working' || agent.status === 'paused') {
      if (agent.special) {
        // A live line is a direct task or side step. Show its card when there is one.
        var cardLine = el('div', 'agent-links');
        cardLine.appendChild(cardLabelLine(currentCard));
        main.appendChild(cardLine);
      } else {
        // Always show the card the agent works on, even when it holds only one.
        var links = el('div', 'agent-links');
        var shownCards = working.slice();
        if (currentCard && !shownCards.some(function (item) { return sameCardId(item, currentCard); })) shownCards.unshift(currentCard);
        if (shownCards.length) {
          links.appendChild(el('span', 'agent-card-label', t('cardLabel') + ' '));
          shownCards.slice(0, 2).forEach(function (card, index) {
            if (index > 0) links.appendChild(el('span', 'agent-more', '·'));
            links.appendChild(cardLinkEl(card, true));
          });
          if (shownCards.length > 2) links.appendChild(el('span', 'agent-more', t('cardLinksMore')(shownCards.length - 2)));
          main.appendChild(links);
        }
      }
    } else {
      // Idle or finished agents show their last known activity, not a fake working state.
      var lastText = '';
      if (agent.lastSeenAt) {
        var ago = fmtAgo(agent.lastSeenAt);
        lastText = agent.lastActionText ? t('lastSeenDid')(ago, shortNote(agent.lastActionText)) : t('lastSeen')(ago);
      } else {
        lastText = t('noActivity');
      }
      var lastLine = el('div', 'agent-last', lastText);
      lastLine.title = agent.lastActionText || lastText;
      main.appendChild(lastLine);
    }
    row.appendChild(main);

    var counts = el('div', 'agent-counts');
    if (agent.doneCount > 0) {
      var doneWrap = el('span');
      doneWrap.appendChild(el('b', '', String(agent.doneCount)));
      doneWrap.appendChild(document.createTextNode(' ' + t('doneWord')));
      doneWrap.title = (agent.name || agentName(agent.id)) + ': ' + agent.doneCount + ' ' + t('doneWord');
      counts.appendChild(doneWrap);
    }
    row.appendChild(counts);
    return row;
  }

  function leadRowEl(lead) {
    var row = el('div', 'agent lead-row' + (lead.stalled ? ' stalled' : lead.quiet ? ' quiet' : ''));
    row.setAttribute('data-lead', lead.id || '');
    row.style.setProperty('--agent-color', lead.color || agentColor(lead.id));
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.title = t('openAgentHint');
    row.addEventListener('click', function () { openAgent(lead.id); });
    row.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openAgent(lead.id); }
    });
    row.appendChild(el('span', 'agent-dot' + (lead.status === 'working' ? ' working' : '') + (lead.stalled ? ' stalled' : '')));
    var main = el('div', 'agent-main');
    var nameLine = el('div', 'agent-name');
    nameLine.appendChild(document.createTextNode(lead.name || agentName(lead.id)));
    nameLine.appendChild(el('span', 'lead-badge', t('leadBadge')));
    main.appendChild(nameLine);
    var statusLine = el('div', 'agent-status ' + (lead.status || ''));
    if (lead.status === 'working') {
      statusLine.appendChild(el('span', '', t('doingNow') + ' '));
      var workText = lead.plainDoing || lead.doing || '';
      if (workText) statusLine.appendChild(el('strong', '', workText));
      var started = lead.since || lead.liveSince;
      if (started) statusLine.appendChild(el('span', 'since', ' · ' + t('startedAgo')(fmtAgo(started))));
      if (lead.updatedAt) statusLine.appendChild(el('span', 'since' + (lead.stalled ? ' stale' : lead.quiet ? ' quiet' : ''), ' · ' + t('updatedAgo')(fmtAgo(lead.updatedAt))));
      if (lead.stalled) statusLine.appendChild(el('span', 'since stale', ' · ' + t('stalledTag')));
    } else {
      statusLine.textContent = t('idle');
    }
    statusLine.title = statusLine.textContent;
    main.appendChild(statusLine);
    if (lead.status === 'working') {
      if (lead.currentCard) {
        var cardLine = el('div', 'agent-links');
        cardLine.appendChild(cardLabelLine(lead.currentCard));
        main.appendChild(cardLine);
      }
    } else {
      var lastText = '';
      if (lead.lastSeenAt) {
        var ago = fmtAgo(lead.lastSeenAt);
        lastText = lead.lastActionText ? t('lastSeenDid')(ago, shortNote(lead.lastActionText)) : t('lastSeen')(ago);
      } else {
        lastText = t('noActivity');
      }
      var lastLine = el('div', 'agent-last', lastText);
      lastLine.title = lead.lastActionText || lastText;
      main.appendChild(lastLine);
    }
    row.appendChild(main);
    return row;
  }

  function chatCardEl(group) {
    var lead = group.lead || null;
    var active = group.working + (lead && lead.status === 'working' ? 1 : 0);
    var total = group.agents.length + (lead ? 1 : 0);
    var card = el('section', 'panel chat-card');
    card.style.setProperty('--chat-color', chatColorFor(group));
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', group.name));
    head.appendChild(el('span', 'panel-note', t('busy')(active, total)));
    card.appendChild(head);
    var list = el('div', 'agent-list');
    if (lead) list.appendChild(leadRowEl(lead));
    group.agents.forEach(function (agent) { list.appendChild(agentRowEl(agent)); });
    card.appendChild(list);
    return card;
  }

  function progressPanel(pd) {
    var panel = el('section', 'panel progress-panel');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('progressTitle')));
    head.appendChild(el('span', 'panel-note', t('progressNote')));
    panel.appendChild(head);
    var totalBox = pd.total;
    var totalRow = el('div', 'total-row');
    var totalTop = el('div', 'total-top');
    totalTop.appendChild(el('span', 'total-name', t('totalLabel')));
    totalTop.appendChild(el('span', 'total-val', t('progressValue')(totalBox.accepted, totalBox.total, totalBox.percent)));
    totalRow.appendChild(totalTop);
    totalRow.appendChild(progressBar(totalBox.accepted, totalBox.total, t('totalLabel')));
    panel.appendChild(totalRow);

    var cats = pd.byCategory.filter(function (cat) { return cat.total > 0; });
    if (!cats.length) {
      panel.appendChild(el('div', 'empty', t('emptyDone')));
      return panel;
    }
    var grid = el('div', 'cat-grid');
    cats.forEach(function (cat) {
      var color = laneColor(cat.id);
      var row = el('div', 'cat-row');
      row.style.setProperty('--cat-color', color);
      var top = el('div', 'cat-top');
      top.appendChild(el('span', 'cat-name', cat.label || laneLabel(cat.id)));
      top.appendChild(el('span', 'cat-val', t('progressValue')(cat.accepted, cat.total, cat.percent)));
      row.appendChild(top);
      row.appendChild(progressBar(cat.accepted, cat.total, cat.label || laneLabel(cat.id), color));
      grid.appendChild(row);
    });
    panel.appendChild(grid);
    return panel;
  }

  function layoutToggle() {
    var seg = el('div', 'seg');
    [['together', t('together')], ['category', t('byCategory')]].forEach(function (pair) {
      var btn = el('button', 'seg-btn', pair[1]);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', recentMode === pair[0] ? 'true' : 'false');
      btn.addEventListener('click', function () {
        recentMode = pair[0];
        savePrefs();
        renderBoard();
      });
      seg.appendChild(btn);
    });
    return seg;
  }

  function windowButtons() {
    var seg = el('div', 'seg');
    [1, 2, 24].forEach(function (h) {
      var btn = el('button', 'seg-btn', h + 'h');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', winHours === h ? 'true' : 'false');
      btn.addEventListener('click', function () {
        winHours = h;
        savePrefs();
        renderBoard();
      });
      seg.appendChild(btn);
    });
    return seg;
  }

  function recentRowEl(card) {
    var party = !!(partyIds[card.id] && !partyPlayed[card.id]);
    if (party) partyPlayed[card.id] = true;
    var row = el('button', 'recent-row' + (freshIds[card.id] ? ' fresh' : '') + (party ? ' party' : ''));
    var laneCol = laneColor(card.lane);
    row.style.setProperty('--cat-color', laneCol);
    row.type = 'button';
    var owner = card.acceptedBy || card.claimAgent || '';
    var lane = card.laneLabel || laneLabel(card.lane) || '';
    var when = fmtWhen(card.acceptedAt);
    var ago = fmtAgo(card.acceptedAt);
    var tip = card.title || card.id || '';
    if (owner) tip += ' · ' + agentName(owner);
    if (lane) tip += ' · ' + lane;
    tip += ' · ' + when + ' — ' + t('openCardHint');
    row.title = tip;
    var dot = el('span', 'recent-dot');
    dot.style.setProperty('--agent-color', agentColor(owner));
    row.appendChild(dot);
    var main = el('span', 'recent-main');
    var line = el('span', 'recent-line');
    if (card.id) line.appendChild(el('span', 'recent-id', card.id));
    line.appendChild(el('span', 'recent-title-text', card.title || card.id || ''));
    main.appendChild(line);
    row.appendChild(main);
    var meta = el('span', 'recent-meta', ago);
    meta.title = when + ' · ' + ago;
    row.appendChild(meta);
    if (party) {
      var badge = el('span', 'recent-new', t('justFinished'));
      badge.setAttribute('aria-hidden', 'true');
      row.appendChild(badge);
      var palette = [laneCol, agentColor(owner), '#ffffff', '#fbbf24', '#34d399', '#fb7185'];
      for (var i = 0; i < 10; i++) {
        var bit = el('span', 'confetti');
        var angle = (-70 + i * 15.5) * Math.PI / 180;
        var dist = 24 + (i % 4) * 10;
        bit.style.setProperty('--dx', Math.round(Math.cos(angle) * dist) + 'px');
        bit.style.setProperty('--dy', Math.round(Math.sin(angle) * dist) + 'px');
        bit.style.setProperty('--rot', ((i % 2 ? 1 : -1) * (160 + i * 37)) + 'deg');
        bit.style.setProperty('--delay', ((i % 5) * 60) + 'ms');
        bit.style.setProperty('--confetti-color', palette[i % palette.length]);
        row.appendChild(bit);
      }
    }
    row.addEventListener('click', function () { openSheet(card.id); });
    return row;
  }

  function recentListEl(cards) {
    var list = el('div', 'recent-list');
    cards.forEach(function (card) { list.appendChild(recentRowEl(card)); });
    return list;
  }

  function recentLaneGroups(cards, pd) {
    var groups = [];
    var seen = {};
    pd.byCategory.forEach(function (cat) {
      var groupCards = cards.filter(function (card) { return card.lane === cat.id || (!card.lane && cat.id === 'other'); });
      if (groupCards.length) {
        groups.push({ id: cat.id, label: cat.label || laneLabel(cat.id), cards: groupCards });
        seen[cat.id] = true;
      }
    });
    cards.forEach(function (card) {
      var lane = card.lane || 'other';
      if (seen[lane]) return;
      seen[lane] = true;
      var groupCards = cards.filter(function (other) { return (other.lane || 'other') === lane; });
      if (groupCards.length) groups.push({ id: lane, label: card.laneLabel || laneLabel(lane), cards: groupCards });
    });
    return groups;
  }

  function resolveOpenLane(cards, pd) {
    var open = '';
    recentLaneGroups(cards, pd).forEach(function (group) {
      if (group.id === recentOpenLane) open = group.id;
    });
    if (!open && cards.length) open = cards[0].lane || 'other';
    return open;
  }

  function recentChipsEl(cards, pd) {
    var wrap = el('div', 'recent-chips');
    var openLane = resolveOpenLane(cards, pd);
    recentLaneGroups(cards, pd).forEach(function (group) {
      var pulse = false;
      group.cards.forEach(function (card) {
        if (freshIds[card.id] && !pulsePlayed[group.id]) pulse = true;
      });
      if (pulse) pulsePlayed[group.id] = true;
      var isOpen = group.id === openLane;
      var chip = el('button', 'recent-chip' + (isOpen ? ' open' : '') + (pulse ? ' chip-fresh' : ''));
      chip.type = 'button';
      chip.style.setProperty('--cat-color', laneColor(group.id));
      chip.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      chip.title = group.label + ' · ' + t('recentGroupMeta')(group.cards.length);
      chip.appendChild(el('span', 'recent-chip-label', group.label));
      chip.appendChild(el('span', 'recent-chip-count', String(group.cards.length)));
      chip.addEventListener('click', function () {
        recentOpenLane = group.id;
        savePrefs();
        renderBoard();
      });
      wrap.appendChild(chip);
    });
    return wrap;
  }

  function recentByCategoryEl(cards, pd, perCategoryLimit) {
    var wrap = el('div');
    var groups = [];
    var seen = {};
    pd.byCategory.forEach(function (cat) {
      var groupCards = cards.filter(function (card) { return card.lane === cat.id || (!card.lane && cat.id === 'other'); });
      if (groupCards.length) {
        groups.push({ id: cat.id, label: cat.label || laneLabel(cat.id), cards: groupCards });
        seen[cat.id] = true;
      }
    });
    cards.forEach(function (card) {
      var lane = card.lane || 'other';
      if (seen[lane]) return;
      seen[lane] = true;
      var groupCards = cards.filter(function (other) { return (other.lane || 'other') === lane; });
      if (groupCards.length) groups.push({ id: lane, label: card.laneLabel || laneLabel(lane), cards: groupCards });
    });
    groups.forEach(function (group) {
      var box = el('div', 'recent-cat');
      box.style.setProperty('--cat-color', laneColor(group.id));
      var head = el('div', 'recent-cat-head');
      head.appendChild(el('span', '', group.label));
      head.appendChild(el('span', 'recent-cat-count', t('recentGroupMeta')(group.cards.length)));
      box.appendChild(head);
      var shown = perCategoryLimit > 0 ? group.cards.slice(0, perCategoryLimit) : group.cards;
      box.appendChild(recentListEl(shown));
      if (perCategoryLimit > 0 && group.cards.length > perCategoryLimit) {
        box.appendChild(el('div', 'recent-cat-count', t('cardLinksMore')(group.cards.length - perCategoryLimit)));
      }
      wrap.appendChild(box);
    });
    return wrap;
  }

  function recentPanel(doneCards, pd, compact) {
    var panel = el('section', 'panel recent-panel');
    var cutoff = Date.now() - winHours * 3600 * 1000;
    var recent = doneCards.filter(function (card) {
      var d = parseDate(card.acceptedAt);
      return d && d.getTime() >= cutoff;
    });
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('recentTitle')));
    head.appendChild(el('span', 'panel-note', t('recentWindow')(t('finishedH')(winHours)) + ' · ' + recent.length));
    if (compact) head.appendChild(layoutToggle());
    head.appendChild(windowButtons());
    panel.appendChild(head);

    if (!recent.length) {
      panel.appendChild(el('div', 'empty', t('finishedNone')(t('finishedH')(winHours))));
      return panel;
    }
    var body = el('div', 'panel-scroll');
    if (recentMode === 'category') {
      var openLane = resolveOpenLane(recent, pd);
      body.appendChild(recentChipsEl(recent, pd));
      var openGroup = null;
      recentLaneGroups(recent, pd).forEach(function (group) {
        if (group.id === openLane) openGroup = group;
      });
      if (openGroup) {
        var laneBox = el('div', 'recent-lane-list');
        laneBox.style.setProperty('--cat-color', laneColor(openGroup.id));
        var laneHead = el('div', 'recent-lane-head');
        laneHead.appendChild(el('span', '', openGroup.label));
        laneHead.appendChild(el('span', 'recent-cat-count', t('recentGroupMeta')(openGroup.cards.length)));
        laneBox.appendChild(laneHead);
        laneBox.appendChild(recentListEl(openGroup.cards));
        body.appendChild(laneBox);
      }
    } else {
      body.appendChild(recentListEl(recent));
    }
    panel.appendChild(body);
    if (compact) {
      var more = el('button', 'more-btn', t('viewAllDone'));
      more.type = 'button';
      more.addEventListener('click', function () { setTab('done'); });
      panel.appendChild(more);
    }
    return panel;
  }

  function allCompletedPanel(doneCards, pd) {
    var panel = el('section', 'panel done-block');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('allCompleted')));
    head.appendChild(el('span', 'panel-note', String(doneCards.length)));
    panel.appendChild(head);
    if (!doneCards.length) {
      panel.appendChild(el('div', 'empty', t('emptyDone')));
      return panel;
    }
    if (recentMode === 'together') {
      panel.appendChild(listEl(doneCards, t('emptyDone')));
      return panel;
    }
    var seen = {};
    var order = [];
    pd.byCategory.forEach(function (cat) {
      if (cat.total > 0) { order.push({ id: cat.id, label: cat.label || laneLabel(cat.id), box: cat }); seen[cat.id] = true; }
    });
    doneCards.forEach(function (card) {
      var lane = card.lane || 'other';
      if (!seen[lane]) {
        seen[lane] = true;
        order.push({ id: lane, label: card.laneLabel || laneLabel(lane), box: null });
      }
    });
    order.forEach(function (cat) {
      var cards = doneCards.filter(function (card) { return (card.lane || 'other') === cat.id; });
      if (!cards.length) return;
      var block = el('div', 'cat-block');
      block.style.setProperty('--cat-color', laneColor(cat.id));
      var catHead = el('div', 'cat-block-head');
      catHead.appendChild(el('span', 'cat-block-name', cat.label));
      var box = cat.box;
      var metaText = String(cards.length);
      if (box) metaText = t('progressValue')(box.accepted, box.total, box.percent) + ' · ' + cards.length;
      catHead.appendChild(el('span', 'cat-block-meta', metaText));
      block.appendChild(catHead);
      if (box) block.appendChild(progressBar(box.accepted, box.total, cat.label, laneColor(cat.id)));
      block.appendChild(listEl(cards, t('cardsEmpty')));
      panel.appendChild(block);
    });
    return panel;
  }

  function readyPanel(buckets, extraClass) {
    if (!buckets.ready.length) return null;
    var panel = el('section', 'panel' + (extraClass ? ' ' + extraClass : ''));
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('readyTitle')));
    head.appendChild(el('span', 'panel-note', t('readyNote')(buckets.ready.length)));
    panel.appendChild(head);
    var list = el('div', 'ready-list');
    buckets.ready.slice(0, 12).forEach(function (card) {
      var btn = el('button', 'ready-row');
      btn.style.setProperty('--cat-color', laneColor(card.lane));
      btn.type = 'button';
      btn.title = card.id + ' · ' + (card.title || '');
      btn.appendChild(el('span', 'ready-id', card.id));
      btn.appendChild(el('span', 'ready-title', card.title || card.id));
      btn.appendChild(el('span', 'ready-lane', card.laneLabel || laneLabel(card.lane)));
      btn.addEventListener('click', function () { openSheet(card.id); });
      list.appendChild(btn);
    });
    panel.appendChild(list);
    if (buckets.ready.length > 12) {
      var more = el('button', 'more-btn', t('cardLinksMore')(buckets.ready.length - 12));
      more.type = 'button';
      more.addEventListener('click', function () { setTab('ready'); });
      panel.appendChild(more);
    }
    return panel;
  }

  function activityFeedEl() {
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('activityTitle')));
    head.appendChild(el('span', 'panel-note', t('activityNote')));
    panel.appendChild(head);
    var events = (data && Array.isArray(data.events)) ? data.events : [];
    if (!events.length) {
      panel.appendChild(el('div', 'empty', t('feedEmpty')));
      return panel;
    }
    var list = el('div', 'feed');
    events.forEach(function (ev) {
      var eventCard = findCardById(ev.cardId);
      var row = el('div', 'feed-row' + (eventCard ? ' clickable' : ''));
      if (eventCard) {
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.title = t('openCardHint');
        row.addEventListener('click', function () { openSheet(ev.cardId); });
        row.addEventListener('keydown', function (keyEv) {
          if (keyEv.key === 'Enter' || keyEv.key === ' ') { keyEv.preventDefault(); openSheet(ev.cardId); }
        });
      }
      var dot = el('span', 'dot');
      dot.style.setProperty('--agent-color', agentColor(ev.agent));
      row.appendChild(dot);
      var text = el('span', 'feed-text');
      text.appendChild(el('b', '', agentName(ev.agent)));
      var verb = ev.kind === 'finished' ? t('feedFinished') : ev.kind === 'paused' ? t('feedPaused') : t('feedClaimed');
      text.appendChild(document.createTextNode(' ' + verb + ' '));
      text.appendChild(el('strong', '', ev.title || ''));
      row.appendChild(text);
      row.appendChild(el('span', 'feed-meta', fmtWhen(ev.at) + ' · ' + fmtAgo(ev.at)));
      list.appendChild(row);
    });
    var feedBody = el('div', 'panel-scroll');
    feedBody.appendChild(list);
    panel.appendChild(feedBody);
    return panel;
  }

  function requestsPanel() {
    var requests = (data && Array.isArray(data.requests)) ? data.requests : [];
    if (!requests.length) return null;
    var panel = el('section', 'panel');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('requestsTitle')));
    head.appendChild(el('span', 'panel-note', t('requestsNote')(requests.length)));
    panel.appendChild(head);
    var list = el('div', 'requests');
    requests.forEach(function (req) {
      var row = el('div', 'request-row');
      row.appendChild(el('span', 'request-title', req.title || ''));
      row.appendChild(el('span', 'request-meta', (req.boardLabel || req.board || '') + ' · ' + (req.type || '')));
      list.appendChild(row);
    });
    var reqBody = el('div', 'panel-scroll');
    reqBody.appendChild(list);
    panel.appendChild(reqBody);
    return panel;
  }

  function cardRowEl(card) {
    var info = statusInfo(card);
    var btn = el('button', 'card ' + info.cls);
    btn.style.setProperty('--cat-color', laneColor(card.lane));
    btn.type = 'button';
    btn.title = t('openCardHint');
    var cardTitle = el('h3', 'card-title', card.title || '');
    cardTitle.title = card.title || '';
    btn.appendChild(cardTitle);
    var summary = card.summary || '';
    if (summary && normText(summary) !== normText(card.title || '')) {
      btn.appendChild(el('p', 'card-summary', summary));
    }
    var foot = el('div', 'card-foot');
    foot.appendChild(el('span', 'card-id', card.id || ''));
    var owner = card.claimAgent || card.acceptedBy || '';
    if (owner) {
      var dot = el('span', 'dot');
      dot.style.setProperty('--agent-color', agentColor(owner));
      foot.appendChild(dot);
      var who = el('span', 'who', agentName(owner));
      who.style.setProperty('--agent-color', agentColor(owner));
      foot.appendChild(who);
    }
    var laneText = card.laneLabel || laneLabel(card.lane);
    if (laneText) foot.appendChild(el('span', 'card-lane', laneText));
    var state = '';
    var stateTitle = '';
    if (card.status === 'accepted') {
      stateTitle = t('doneAt')(fmtWhen(card.acceptedAt)) + ' · ' + fmtAgo(card.acceptedAt);
      state = fmtAgo(card.acceptedAt);
    } else if (card.status === 'claimed') {
      if (card.parked) state = card.parkedNote ? t('pausedReason')(shortNote(card.parkedNote)) : t('cardPaused');
      else state = t('cardStarted')(fmtAgo(card.claimAt));
    } else if (card.status === 'ready') {
      state = t('cardReady');
    } else {
      state = t('cardNotStarted');
    }
    var stateEl = el('span', 'state', state);
    if (stateTitle) stateEl.title = stateTitle;
    foot.appendChild(stateEl);
    btn.appendChild(foot);
    btn.addEventListener('click', function () { openSheet(card.id); });
    return btn;
  }

  function listEl(cards, emptyText) {
    if (!cards.length) return el('div', 'empty', emptyText || t('cardsEmpty'));
    var list = el('div', 'cards');
    cards.forEach(function (card) { list.appendChild(cardRowEl(card)); });
    return list;
  }

  function renderBanners() {
    bannersEl.textContent = '';
    if (!data) return;
    if (data.stalled && data.stalled.length) {
      var stall = el('div', 'banner stall');
      stall.appendChild(el('b', '', t('stalledTitle') + ': '));
      data.stalled.forEach(function (item, index) {
        if (index > 0) stall.appendChild(document.createTextNode(' · '));
        stall.appendChild(document.createTextNode(t('stalledLine')(agentName(item.agent), item.doing || '', fmtAgo(item.updatedAt || item.since))));
      });
      bannersEl.appendChild(stall);
    }
    bannersEl.hidden = !bannersEl.firstChild;
  }

  function renderBoard() {
    boardEl.textContent = '';
    if (!data) return;
    var buckets = getBuckets();
    var pd = progressData();

    if (activeTab === 'now') {
      var overview = el('div', 'overview-grid');
      overview.appendChild(progressPanel(pd));
      overview.appendChild(recentPanel(buckets.done, pd, true));
      boardEl.appendChild(overview);

      var groups = chatGroups();
      var head = el('div', 'section-head');
      head.appendChild(el('h2', 'section-title', t('swarmTitle')));
      head.appendChild(el('span', 'section-note', t('swarmNote')(workingCount(), agentTotal())));
      boardEl.appendChild(head);
      var grid = el('div', 'chat-grid');
      groups.forEach(function (group) { grid.appendChild(chatCardEl(group)); });
      boardEl.appendChild(grid);

      var ready = readyPanel(buckets, 'ready-strip');
      if (ready) boardEl.appendChild(ready);
      var bottom = el('div', 'bottom-grid');
      bottom.appendChild(activityFeedEl());
      var reqs = requestsPanel();
      if (reqs) bottom.appendChild(reqs);
      boardEl.appendChild(bottom);
      return;
    }

    if (activeTab === 'progress') {
      var all = buckets.progress.concat(buckets.parked);
      if (!all.length) {
        boardEl.appendChild(el('div', 'empty', t('emptyProgress')));
        return;
      }
      var order = [];
      agentRows().forEach(function (agent) { order.push(agent.id); });
      all.forEach(function (card) {
        if (card.claimAgent && order.indexOf(card.claimAgent) === -1) order.push(card.claimAgent);
      });
      order.forEach(function (id) {
        var groupCards = all.filter(function (card) { return card.claimAgent === id; });
        if (!groupCards.length) return;
        var groupHead = el('div', 'group-head');
        var dot = el('span', 'dot');
        dot.style.setProperty('--agent-color', agentColor(id));
        groupHead.appendChild(dot);
        groupHead.appendChild(el('span', '', agentName(id)));
        groupHead.appendChild(el('span', 'group-count', String(groupCards.length)));
        boardEl.appendChild(groupHead);
        boardEl.appendChild(listEl(groupCards, t('emptyProgress')));
      });
      return;
    }

    if (activeTab === 'ready') {
      boardEl.appendChild(listEl(buckets.ready, t('emptyReady')));
      return;
    }

    if (activeTab === 'done') {
      boardEl.appendChild(progressPanel(pd));
      var controls = el('div', 'done-controls');
      controls.appendChild(layoutToggle());
      boardEl.appendChild(controls);
      boardEl.appendChild(recentPanel(buckets.done, pd, false));
      boardEl.appendChild(allCompletedPanel(buckets.done, pd));
      return;
    }

    if (activeTab === 'blocked') {
      boardEl.appendChild(listEl(buckets.blocked, t('emptyBlocked')));
    }
  }

  function renderFoot() {
    footEl.textContent = t('foot') + (lang === 'de' ? ' ' + t('footLang') : '');
  }

  function renderAll() {
    brandSub.textContent = t('brandSub');
    document.title = 'Tycoon 3D - ' + t('brandSub');
    renderSwarmStrip();
    renderTabs();
    renderStats();
    renderBanners();
    renderBoard();
    renderFoot();
    if (openCardId || openAgentId) renderSheet();
  }

  function setTab(tabId) {
    if (activeTab === tabId) return;
    activeTab = tabId;
    renderTabs();
    renderBoard();
  }

  function openSheet(cardId) {
    openCardId = cardId;
    openAgentId = null;
    renderSheet();
    sheetBackdrop.hidden = false;
  }

  function openAgent(agentId) {
    openAgentId = agentId;
    openCardId = null;
    renderSheet();
    sheetBackdrop.hidden = false;
  }

  function closeSheet() {
    openCardId = null;
    openAgentId = null;
    sheetBackdrop.hidden = true;
    sheetEl.textContent = '';
    sheetEl.style.removeProperty('--cat-color');
    sheetEl.style.removeProperty('--agent-color');
  }

  function sheetTopBar(badgeCls, badgeText) {
    var top = el('div', 'sheet-top');
    top.appendChild(el('span', 'sheet-badge ' + badgeCls, badgeText));
    var close = el('button', 'sheet-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', t('sheetClose'));
    close.addEventListener('click', closeSheet);
    top.appendChild(close);
    return top;
  }

  function addSheetSection(heading, buildBody) {
    var section = el('section', 'sheet-section');
    section.appendChild(el('h3', '', heading));
    buildBody(section);
    sheetEl.appendChild(section);
  }

  function sheetCurrentCardLine(card, showWhenNone) {
    if (!card && !showWhenNone) return;
    var cardLine = el('p', 'sheet-current-card');
    cardLine.appendChild(el('b', '', t('currentCard') + ' '));
    if (card) {
      var cardTitle = card.id + (card.title ? ' · ' + card.title : '');
      var cardBtn = el('button', 'card-link', cardTitle);
      cardBtn.type = 'button';
      cardBtn.title = cardTitle;
      cardBtn.addEventListener('click', function () { openSheet(card.id); });
      cardLine.appendChild(cardBtn);
    } else {
      cardLine.appendChild(document.createTextNode(t('noCard')));
    }
    sheetEl.appendChild(cardLine);
  }

  function addSheetLastAction(at, kind, text) {
    addSheetSection(t('lastAction'), function (section) {
      if (!at) {
        section.appendChild(el('p', 'sheet-muted', t('noActivity')));
        return;
      }
      var seen = fmtAgo(at) + ' · ' + fmtWhen(at);
      var line = text ? t('lastSeenDid')(seen, shortNote(text)) : t('lastSeen')(seen);
      if (kind) line += ' (' + kind + ')';
      var actionEl = el('p', 'sheet-muted', line);
      actionEl.title = text || line;
      section.appendChild(actionEl);
    });
  }

  function addSheetNotes(recentNotes) {
    addSheetSection(t('lastNotes'), function (section) {
      if (!recentNotes.length) {
        section.appendChild(el('p', 'sheet-muted', t('noNotes')));
        return;
      }
      recentNotes.forEach(function (note) {
        var row = el('div', 'sheet-note-row');
        row.appendChild(el('b', '', fmtWhen(note.at)));
        row.appendChild(el('span', 'sheet-note-text', note.note));
        section.appendChild(row);
      });
    });
  }

  function renderSheet() {
    if (!data) return;
    if (openAgentId) { renderAgentSheet(openAgentId); return; }
    if (openCardId) renderCardSheet(openCardId);
  }

  function renderCardSheet(cardId) {
    var card = findCardById(cardId);
    if (!card) { closeSheet(); return; }
    var info = statusInfo(card);
    sheetEl.textContent = '';
    sheetEl.style.setProperty('--cat-color', laneColor(card.lane));
    sheetEl.appendChild(sheetTopBar(info.cls, info.label));
    var title = el('h2', 'sheet-title', card.title || '');
    title.id = 'sheet-title';
    sheetEl.appendChild(title);
    var summary = card.summary || '';
    if (summary && normText(summary) !== normText(card.title || '')) {
      sheetEl.appendChild(el('p', 'sheet-summary', summary));
    }
    var meta = el('dl', 'sheet-meta');
    function addRow(label, valueNode) {
      meta.appendChild(el('dt', '', label));
      var dd = el('dd');
      if (typeof valueNode === 'string') dd.textContent = valueNode;
      else dd.appendChild(valueNode);
      meta.appendChild(dd);
    }
    addRow(t('sheetStatus'), info.label);
    var owner = card.claimAgent || card.acceptedBy || '';
    if (owner) {
      var whoWrap = el('span');
      var dot = el('span', 'dot');
      dot.style.setProperty('--agent-color', agentColor(owner));
      whoWrap.appendChild(dot);
      whoWrap.appendChild(document.createTextNode(agentName(owner)));
      addRow(t('sheetAgent'), whoWrap);
    }
    addRow(t('sheetCategory'), el('span', 'sheet-cat', card.laneLabel || laneLabel(card.lane) || ''));
    var when = '';
    if (card.status === 'accepted') when = t('doneAt')(fmtWhen(card.acceptedAt)) + ' · ' + fmtAgo(card.acceptedAt);
    else if (card.status === 'claimed') when = card.parked ? t('cardPaused') : t('cardStarted')(fmtAgo(card.claimAt));
    if (when) addRow(t('sheetTime'), when);
    if (card.parkedNote) addRow(t('sheetNote'), card.parkedNote);
    else if (card.latestNote) addRow(t('sheetNote'), card.latestNote);
    if (card.blockingDeps && card.blockingDeps.length) {
      addRow(t('sheetWaits'), card.blockingDeps.map(function (depId) {
        var dep = findCardById(depId);
        return dep ? dep.id + ' · ' + dep.title : depId;
      }).join('; '));
    }
    addRow(t('sheetId'), card.id || '');
    sheetEl.appendChild(meta);
  }

  function renderLeadSheet(leadId) {
    var lead = leadInfo(leadId);
    if (!lead) { closeSheet(); return; }
    var badgeCls = lead.status === 'working' ? 'progress' : 'ready';
    var badgeText = (t('agentBadges') && t('agentBadges')[lead.status]) ? t('agentBadges')[lead.status] : lead.status;
    sheetEl.textContent = '';
    sheetEl.appendChild(sheetTopBar(badgeCls, badgeText));
    sheetEl.style.setProperty('--agent-color', lead.color || agentColor(lead.id));
    var title = el('h2', 'sheet-title agent-title', lead.name || agentName(lead.id));
    title.id = 'sheet-title';
    sheetEl.appendChild(title);
    sheetEl.appendChild(el('p', 'sheet-summary', t('leadBadge') + ' · ' + lead.chatName + ' · ' + lead.id));

    var nowLine = el('p', 'sheet-now');
    if (lead.status === 'working') {
      nowLine.appendChild(el('b', '', t('doingNow') + ' '));
      nowLine.appendChild(document.createTextNode((lead.plainDoing || lead.doing || '') + (lead.since ? ' · ' + t('startedAgo')(fmtAgo(lead.since)) : '') + (lead.updatedAt ? ' · ' + t('updatedAgo')(fmtAgo(lead.updatedAt)) : '') + (lead.stalled ? ' · ' + t('stalledTag') : '')));
    } else {
      nowLine.textContent = t('idle');
    }
    sheetEl.appendChild(nowLine);
    sheetCurrentCardLine(lead.currentCard, lead.status === 'working');
    addSheetLastAction(lead.lastSeenAt, lead.lastActionKind, lead.lastActionText);
    addSheetNotes(Array.isArray(lead.recentNotes) ? lead.recentNotes : []);
  }

  function renderAgentSheet(agentId) {
    var agent = agentInfo(agentId);
    if (!agent) {
      if (leadInfo(agentId)) { renderLeadSheet(agentId); return; }
      closeSheet();
      return;
    }
    var badgeCls = agent.status === 'working' ? 'progress' : agent.status === 'paused' ? 'parked' : agent.status === 'idle' ? 'ready' : 'done';
    sheetEl.textContent = '';
    sheetEl.appendChild(sheetTopBar(badgeCls, (t('agentBadges') && t('agentBadges')[agent.status]) ? t('agentBadges')[agent.status] : agent.status));
    sheetEl.style.setProperty('--agent-color', agentColor(agent.id));
    var title = el('h2', 'sheet-title agent-title', agent.name || agentName(agent.id));
    title.id = 'sheet-title';
    sheetEl.appendChild(title);
    sheetEl.appendChild(el('p', 'sheet-summary', chatNameForAgent(agent) + ' · ' + agent.id));

    var working = Array.isArray(agent.working) ? agent.working : [];
    var paused = Array.isArray(agent.paused) ? agent.paused : [];
    var currentCard = agent.currentCard || null;
    if (!currentCard && working.length) currentCard = working[0];
    if (!currentCard && paused.length) currentCard = paused[0];
    var nowLine = el('p', 'sheet-now');
    if (agent.status === 'working') {
      var liveLabel = agent.special ? t('doingNow') : t('workingOn');
      nowLine.appendChild(el('b', '', liveLabel + ' '));
      nowLine.appendChild(document.createTextNode((agent.plainDoing || agent.doing || '') + (agent.startedAt ? ' · ' + t('startedAgo')(fmtAgo(agent.startedAt)) : '') + (agent.updatedAt ? ' · ' + t('updatedAgo')(fmtAgo(agent.updatedAt)) : '') + (agent.stalled ? ' · ' + t('stalledTag') : '')));
    } else if (agent.status === 'paused') {
      nowLine.appendChild(el('b', '', t('pausedOn') + ' '));
      nowLine.appendChild(document.createTextNode(agent.plainDoing || agent.doing || ''));
    } else {
      nowLine.textContent = agent.status === 'idle' ? (agent.readyCount > 0 ? t('idleReady')(agent.readyCount) : t('idle')) : t('finishedForNow');
    }
    sheetEl.appendChild(nowLine);

    if (agent.status === 'working' || agent.status === 'paused') sheetCurrentCardLine(currentCard, true);

    function cardButton(card, metaText) {
      var btn = el('button', 'sheet-card');
      btn.type = 'button';
      btn.appendChild(el('span', 'sheet-card-title', card.title || card.id));
      btn.appendChild(el('span', 'sheet-card-meta', metaText));
      btn.addEventListener('click', function () { openSheet(card.id); });
      return btn;
    }

    addSheetLastAction(agent.lastSeenAt, agent.lastActionKind, agent.lastActionText);

    if (working.length) {
      addSheetSection(t('workingCards') + ' (' + working.length + ')', function (section) {
        var list = el('div', 'sheet-cards');
        working.forEach(function (item) {
          var card = findCardById(item.id);
          var metaText = item.id + (card && card.claimAt ? ' · ' + t('cardStarted')(fmtAgo(card.claimAt)) : '');
          list.appendChild(cardButton(item, metaText));
        });
        section.appendChild(list);
      });
    }
    if (paused.length) {
      addSheetSection(t('pausedCards') + ' (' + paused.length + ')', function (section) {
        var list = el('div', 'sheet-cards');
        paused.forEach(function (item) {
          var metaText = item.id + (item.note ? ' · ' + t('pausedReason')(shortNote(item.note)) : ' · ' + t('pausedWait'));
          list.appendChild(cardButton(item, metaText));
        });
        section.appendChild(list);
      });
    }
    var pd = progressData();
    if (pd.total.total > 0) {
      addSheetSection(t('projectProgress'), function (section) {
        section.appendChild(el('p', 'sheet-muted', t('projectTitle')(pd.total.accepted, pd.total.total, pd.total.percent)));
        section.appendChild(progressBar(pd.total.accepted, pd.total.total, t('totalLabel')));
      });
    }
    addSheetNotes(Array.isArray(agent.recentNotes) ? agent.recentNotes : []);
    var cards = data && Array.isArray(data.cards) ? data.cards : [];
    var doneCards = cards
      .filter(function (card) { return card.status === 'accepted' && card.acceptedBy === agent.id; })
      .sort(function (a, b) { return (Date.parse(b.acceptedAt) || 0) - (Date.parse(a.acceptedAt) || 0); })
      .slice(0, 5);
    addSheetSection(t('doneRecently'), function (section) {
      if (!doneCards.length) {
        section.appendChild(el('p', 'sheet-muted', t('noDone')));
        return;
      }
      var list = el('div', 'sheet-cards');
      doneCards.forEach(function (card) {
        list.appendChild(cardButton(card, card.id + ' · ' + fmtWhen(card.acceptedAt) + ' · ' + fmtAgo(card.acceptedAt)));
      });
      section.appendChild(list);
    });
  }

  function flashLive() {
    if (flashTimer) clearTimeout(flashTimer);
    livePill.classList.add('flash');
    flashTimer = setTimeout(function () {
      livePill.classList.remove('flash');
      flashTimer = null;
    }, 700);
  }

  function savePrefs() {
    try {
      window.localStorage.setItem('tycoon3d.board.lang', lang);
      window.localStorage.setItem('tycoon3d.board.window', String(winHours));
      window.localStorage.setItem('tycoon3d.board.recentMode', recentMode);
      window.localStorage.setItem('tycoon3d.board.recentLane', recentOpenLane);
    } catch (e) { /* storage may be blocked */ }
  }

  function loadPrefs() {
    try {
      var savedLang = window.localStorage.getItem('tycoon3d.board.lang');
      if (savedLang === 'de' || savedLang === 'en') lang = savedLang;
      var savedWin = Number(window.localStorage.getItem('tycoon3d.board.window'));
      if (savedWin === 1 || savedWin === 2 || savedWin === 24) winHours = savedWin;
      var savedMode = window.localStorage.getItem('tycoon3d.board.recentMode');
      if (savedMode === 'together' || savedMode === 'category') recentMode = savedMode;
      var savedLane = window.localStorage.getItem('tycoon3d.board.recentLane');
      if (savedLane && /^[a-z-]+$/.test(savedLane)) recentOpenLane = savedLane;
    } catch (e) { /* storage may be blocked */ }
    try {
      var params = new URLSearchParams(window.location.search);
      var q = params.get('lang');
      if (q === 'de' || q === 'en') lang = q;
    } catch (e) { /* no query support */ }
  }

  function setLang(next) {
    if (next !== 'de' && next !== 'en') return;
    lang = next;
    savePrefs();
    langEn.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
    langDe.setAttribute('aria-pressed', lang === 'de' ? 'true' : 'false');
    document.documentElement.lang = lang;
    renderAll();
  }

  langEn.addEventListener('click', function () { setLang('en'); });
  langDe.addEventListener('click', function () { setLang('de'); });
  sheetBackdrop.addEventListener('click', function (ev) {
    if (ev.target === sheetBackdrop) closeSheet();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && (openCardId || openAgentId)) closeSheet();
  });
  // A poll must not rebuild the page while a button is pressed, or the click is lost.
  document.addEventListener('pointerdown', function () {
    pointerDown = true;
    if (pointerTimer) clearTimeout(pointerTimer);
    pointerTimer = setTimeout(function () { pointerDown = false; pointerTimer = null; }, 1200);
  }, true);
  function pointerUp() {
    pointerDown = false;
    if (pointerTimer) { clearTimeout(pointerTimer); pointerTimer = null; }
  }
  document.addEventListener('pointerup', pointerUp, true);
  document.addEventListener('pointercancel', pointerUp, true);

  function detectChanges(next) {
    var nextStatus = {};
    var changedAgents = {};
    var newFresh = {};
    var cards = Array.isArray(next.cards) ? next.cards : [];
    cards.forEach(function (card) {
      nextStatus[card.id] = card.status + (card.parked ? ':parked' : '');
      var prev = prevStatus[card.id];
      if (prev !== undefined && prev !== nextStatus[card.id]) {
        var owner = card.claimAgent || card.acceptedBy || '';
        if (owner) changedAgents[owner] = true;
        if (nextStatus[card.id] === 'accepted') newFresh[card.id] = true;
      }
    });
    var hadPrev = Object.keys(prevStatus).length > 0;
    prevStatus = nextStatus;
    if (!hadPrev) return;
    freshIds = newFresh;
    partyIds = newFresh;
    partyPlayed = {};
    pulsePlayed = {};
    flashAgents = changedAgents;
    if (Object.keys(newFresh).length) {
      if (freshTimer) clearTimeout(freshTimer);
      freshTimer = setTimeout(function () { freshIds = {}; partyIds = {}; partyPlayed = {}; pulsePlayed = {}; freshTimer = null; }, 6000);
    }
    if (Object.keys(changedAgents).length) {
      if (flashAgentTimer) clearTimeout(flashAgentTimer);
      flashAgentTimer = setTimeout(function () { flashAgents = {}; flashAgentTimer = null; }, 1600);
    }
  }

  function validData(next) {
    if (!next || next.error || !Array.isArray(next.cards) || !next.counts || typeof next.counts !== 'object') return false;
    var keys = ['total', 'accepted', 'claimed', 'parked', 'ready', 'blocked'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof next.counts[keys[i]] !== 'number') return false;
    }
    return true;
  }

  function load() {
    if (inFlight) return;
    inFlight = true;
    fetch('/api/board', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (next) {
        if (!validData(next)) throw new Error('Bad board data');
        offlineEl.hidden = true;
        liveDot.className = 'live-dot live';
        liveText.textContent = t('live');
        updatedEl.textContent = fmtClock(next.generatedAt);
        var key = JSON.stringify({
          updated: next.boardUpdatedAt,
          counts: next.counts,
          cards: next.cards,
          agents: next.agents,
          chats: next.chats,
          progress: next.progress,
          taskmaster: next.taskmaster,
          events: next.events,
          stalled: next.stalled,
          requests: next.requests
        });
        if (key !== lastKey) {
          if (!pointerDown) {
            detectChanges(next);
            data = next;
            renderAll();
            lastKey = key;
            flashLive();
          }
        } else {
          data = next;
        }
      })
      .catch(function () {
        liveDot.className = 'live-dot offline';
        liveText.textContent = t('offline');
        offlineEl.hidden = false;
      })
      .then(function () {
        inFlight = false;
      });
  }

  loadPrefs();
  langEn.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
  langDe.setAttribute('aria-pressed', lang === 'de' ? 'true' : 'false');
  document.documentElement.lang = lang;
  brandSub.textContent = t('brandSub');
  liveText.textContent = t('connecting');
  updatedEl.textContent = t('loading');
  offlineEl.textContent = t('offlineBanner');
  renderFoot();
  load();
  setInterval(load, 5000);
})();
</script>
</body>
</html>
`;
