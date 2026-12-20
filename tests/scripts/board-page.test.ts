import { describe, expect, test } from 'bun:test';
import { DEFAULT_BOARD_PAGE_HEARTBEAT_MS, pageServerIdleTimeoutSeconds } from '../../packages/board/board-page';
import { BOARD_PAGE_HTML } from '../../packages/board/board-page-view';

describe('live board HTML (mission control redesign)', () => {
  const html = BOARD_PAGE_HTML;

  test('is a single self-contained document with no external assets or unsafe HTML', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('name="color-scheme"');
    expect(html).not.toContain('innerHTML');
    expect(html).not.toContain('outerHTML');
    expect(html).not.toContain('document.write');
    expect(html).not.toContain('eval(');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toContain('<script src=');
    expect(html).not.toContain('<link rel="stylesheet"');
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toContain('onclick=');
  });

  test('has three tabs with a sliding pill and separate views', () => {
    for (const marker of [
      'id="tabs"', 'role="tablist"', 'data-tab="live"', 'data-tab="library"', 'data-tab="activity"',
      'id="tab-pill"', 'id="view-live"', 'id="view-library"', 'id="view-activity"',
      'role="tabpanel"', 'aria-controls="view-live"', 'id="tab-live"', 'id="tab-library"', 'id="tab-activity"',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('has a progress ring, a full team band with every slot and a four-column pipeline', () => {
    for (const marker of [
      'id="progress-card"', 'ring-fill', 'stroke-dashoffset', 'id="accounts"', 'slot-meter', 'meter-dots',
      'maxActiveChats', 'slotPresence', 'slot-cat', 'has-lane', 'slot-sep', 'lastLane', 'isLastLane', 'acc.agents.forEach', 'id="board"', 'id="columns"', 'id="flow-count"',
      'cardTile', 'queueTile', 'In review', 'Completed', 'In work', 'Ready', 'Blocked', 'lane-dot', 'data-flip',
    ]) {
      expect(html).toContain(marker);
    }
    expect(html).not.toContain("'account reveal");
    expect(html).not.toContain('reserve-toggle');
  });

  test('shows a color-coded category overview on the Live view', () => {
    for (const marker of [
      'id="lane-overview"', 'id="lane-overview-grid"', 'renderLaneOverview', 'laneTileNode(lane, true)',
      'lane-overview reveal reveal-1', "switchTab('library')", 'Completed cards per category, color coded',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('shows timestamps on cards, queue items, slots, library rows and activity', () => {
    for (const marker of [
      'function fmtStamp(iso)', 'function fmtShort(iso)', 'dayClock(iso)', 'slot-time', 'card-time',
      "'Claimed '", "'Submitted '", 'slot-handoff', "'Landed by '", "'Completed before v4'", 'fmtStamp(ev.at)', 'fmtStamp(n.at)',
      'Latest done: ', 'd-tl-meta', 'minuteBucket', 'sigAccounts', 'sigPipeline', 'cards completed',
      'Completed by this slot', 'No completed cards from this slot yet', 'eventLabel', "'accepted' ? 'completed'",
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('stacks full-width account panels and aligns slot rows into table columns', () => {
    for (const marker of [
      '.accounts { display: flex; flex-direction: column; gap: 14px; }',
      '.slot-head, .slot-row { display: grid; grid-template-columns: 10px 96px minmax(0, 1fr) 164px 88px 132px;',
      '.slot-row > .slot-main { display: contents; }', '.slot-row > .slot-side { display: contents; }',
      '.slot-row > .slot-side > .slot-tag { grid-column: 5;', '.slot-row > .slot-side > .slot-time { grid-column: 6;',
      'slotHeadNode', "'Current work'", "'Category'", "'Status'", "'Updated'",
      "'Taskmasters · '", "'Agents · '", 'task.title = taskText',
    ]) {
      expect(html).toContain(marker);
    }
    expect(html).not.toContain('.accounts { display: grid');
    expect(html).not.toContain('grid-template-columns: 340px minmax(0, 1fr)');
  });

  test('shows a slim CPU meter per account (PC) fed by the board server and the PC 2 reporter', () => {
    for (const marker of [
      'cpu-meter', 'cpu-label', 'cpu-bar', 'cpu-val', 'cpuMeterNode', 'updateCpuMeter', 'renderCpuMeters',
      'cpuSig', 'sigCpu', 'acc.cpu', 'account-head-right', 'cpu-watch --account',
    ]) {
      expect(html).toContain(marker);
    }
    expect(html).not.toContain('innerHTML');
  });

  test('labels quiet slots calmly instead of alarming stalled panels', () => {
    expect(html).toContain("tag: 'Quiet'");
    expect(html).toContain('does not mean the agent stopped');
    expect(html).toContain('no board update for a while');
    expect(html).toContain('.slot-row.quiet');
    expect(html).not.toContain('stalled-panel');
    expect(html).not.toContain('.slot.stalled');
    expect(html).not.toContain('STALLED');
  });

  test('has a searchable, filterable library with lane progress', () => {
    for (const marker of [
      'id="search"', 'aria-label="Search cards"', 'id="status-filter"', 'id="lane-filter"', 'id="lane-progress"',
      'id="library-list"', 'renderLaneProgress', 'renderLibrary', 'state.filterLane', 'state.search',
      'state.filterStatus', 'libLimit', 'Show more', 'lib-group-head', 'lib-row',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('has an activity view with filters and check-ins', () => {
    for (const marker of [
      'id="activity-feed"', 'id="notes-feed"', 'id="event-filter"', 'Submitted', 'Live lines', 'Check-ins',
      "e.kind !== 'check-in'", 'renderActivity', 'state.eventFilter', 'fresh',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('has a detail drawer with nested card and slot details, GitHub links and history', () => {
    for (const marker of [
      'id="drawer"', 'aria-modal="true"', 'role="dialog"', 'id="drawer-close"', 'id="drawer-backdrop"',
      'openCardDrawer', 'openSlotDrawer', 'renderCardDrawer', 'renderSlotDrawer', 'd-section', 'd-kv',
      'Dependencies', 'Unlocks', 'Acceptance checks', 'Write paths', 'History', 'Pull request',
      'GitHub issue', 'issueUrl', 'repoUrl', 'd-timeline', 'cardChip', 'agentLabelFor',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('connects with SSE and has a slower polling fallback with refresh button', () => {
    expect(html).toContain("new EventSource('/api/events')");
    expect(html).toContain("addEventListener('update'");
    expect(html).toContain("addEventListener('hello'");
    expect(html).toContain('setInterval(function () { refresh(); }, 5000)');
    expect(html).toContain("fetch('/api/board', { cache: 'no-store' })");
    expect(html).toContain('id="refresh-btn"');
    expect(html).toContain('id="conn"');
  });

  test('announces finished cards and started agents with toasts', () => {
    for (const marker of [
      'id="toasts"', 'aria-live="polite"', 'function toast(kind, title, text)', 'Card finished',
      "' started '", 'flash-done', 'flash-start', 'flash-stop', 'flash-quiet', 'bumpCols',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('respects reduced motion, keeps keyboard access and uses semantic landmarks', () => {
    expect(html).toContain('@media (prefers-reduced-motion: reduce)');
    expect(html).toContain('animation-duration: 0.001ms');
    expect(html).toContain('transition-duration: 0.001ms');
    expect(html).toContain(':focus-visible');
    expect(html).toContain('skip-link');
    expect(html).toContain('<header');
    expect(html).toContain('<main');
    expect(html).toContain('<aside');
    expect(html).toContain('aria-live');
    expect(html).toContain("ev.key === 'Escape'");
    expect(html).toContain("ev.key === '/'");
    expect(html).toContain("ev.key === '1'");
    expect(html).toContain("ev.key === '2'");
    expect(html).toContain("ev.key === '3'");
    expect(html).toContain('state.lastFocus');
    expect(html).toContain('isTyping(ev)');
  });

  test('renders polished motion and interaction styles', () => {
    for (const marker of [
      '@keyframes fadeUp', '@keyframes popIn', '@keyframes livePulse', '@keyframes flashDone',
      '@keyframes flashStart', '@keyframes flashStop', '@keyframes freshRow', '@keyframes toastIn',
      '@keyframes toastOut', '@keyframes bump', 'backdrop-filter', '--surface:', '--ease:',
      'linear-gradient', 'transform: translateX(102%)', 'drawer.on', '.slot-row.working',
      '.slot-row.quiet', '.card.flash-done', '.card.enter', '.t-item.fresh', '.view-enter',
      'captureRects', 'animateRects', 'prefers-reduced-motion: reduce',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('writes all dynamic data with textContent, never as HTML strings', () => {
    expect(html).toContain('function el(tag, cls, text)');
    expect(html).toContain('node.textContent = String(text)');
    expect((html.match(/\.textContent/g) ?? []).length).toBeGreaterThan(15);
    expect(html).not.toContain('insertAdjacentHTML');
    expect(html).not.toContain('createContextualFragment');
  });

  test('shows pending proposals separately and lists suggestions in the card drawer', () => {
    for (const marker of [
      'id="proposed-panel"', 'id="proposed-list"', 'id="proposed-count"', 'renderProposed', 'proposedSig',
      'd.proposed', 'proposed-why', 'st-proposed', 'st-declined', 'card.proposed', 'card.declined',
      'card.proposal', 'Suggestions · ', 'suggest-author', 'suggest-time', 'suggest-note', 'suggest-hint',
      'bun run board dismiss', 'No suggestions on this card',
    ]) {
      expect(html).toContain(marker);
    }
    expect(html).not.toContain('innerHTML');
  });

  test('is single-language and never shows old lead/worker slot names', () => {
    expect(html).not.toContain('worker-1');
    expect(html).not.toContain('taskmaster-1');
    expect(html).not.toContain('lead-1');
    expect(html).not.toContain('lang-btn');
    expect(html).not.toContain('tycoon-board-lang');
    expect(html).toContain('agentLabels');
    expect(html).toContain('shortLabel');
  });
});

describe('board page server SSE idle timeout', () => {
  test('keeps the idle timeout above the keepalive interval and inside Bun limits', () => {
    expect(DEFAULT_BOARD_PAGE_HEARTBEAT_MS).toBe(25_000);
    expect(pageServerIdleTimeoutSeconds(DEFAULT_BOARD_PAGE_HEARTBEAT_MS)).toBe(50);
    expect(pageServerIdleTimeoutSeconds(25_000)).toBeGreaterThan(25_000 / 1000);
    expect(pageServerIdleTimeoutSeconds(50)).toBe(30);
    expect(pageServerIdleTimeoutSeconds(600_000)).toBe(255);
  });
});
