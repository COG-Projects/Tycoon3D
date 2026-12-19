import { describe, expect, test } from 'bun:test';
import { DEFAULT_BOARD_PAGE_HEARTBEAT_MS, pageServerIdleTimeoutSeconds } from '../../packages/board/board-page';
import { BOARD_PAGE_HTML } from '../../packages/board/board-page-view';

describe('live board HTML (account model redesign)', () => {
  const html = BOARD_PAGE_HTML;

  test('is a single self-contained dark-glass document with no external assets or unsafe HTML', () => {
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
  });

  test('has account zones, 7 slots with meter, taskmaster and agent groups', () => {
    expect(html).toContain('Accounts &amp; Slots');
    expect(html).toContain('id="accounts"');
    expect(html).toContain('slot-meter');
    expect(html).toContain('meter-dots');
    expect(html).toContain('taskmasters');
    expect(html).toContain('renderSlot(slot, account)');
    expect(html).toContain('account.taskmasters.forEach');
    expect(html).toContain('account.agents.forEach');
    expect(html).toContain('maxActiveChats');
  });

  test('has the flow board, taskmaster queue, activity, stalled alerts and detail drawer', () => {
    for (const marker of [
      'id="board"', 'Card Flow', 'blocked', 'readyCol', 'claimedCol', 'acceptedCol',
      'id="queue-panel"', 'Taskmaster Queue', 'id="activity-panel"', 'Live Activity', 'id="notes-panel"',
      'id="stalled-panel"', 'id="drawer"', 'aria-modal="true"', 'role="dialog"', 'id="drawer-close"',
      'id="drawer-backdrop"', 'slotDetails', 'cardDetails', 'openPr', 'd-section', 'd-kv',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('has search, lane chips, hide-old-accepted toggle and show-more pagination', () => {
    for (const marker of [
      'id="search"', 'id="lane-chips"', 'id="hide-accepted"', 'aria-pressed', 'aria-label="Search cards"',
      'showMore', 'columnLimits', 'state.filterLane', 'state.search', 'cardMatches',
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

  test('supports EN and DE with a language toggle and saved preference', () => {
    expect(html).toContain('en: {');
    expect(html).toContain('de: {');
    expect(html).toContain("appTitle: 'Tycoon 3D · Live Board'");
    expect(html).toContain("appTitle: 'Tycoon 3D · Live-Board'");
    expect(html).toContain('Taskmaster-Warteschlange');
    expect(html).toContain('Aktive Chats');
    expect(html).toContain('tycoon-board-lang');
    expect(html).toContain('id="lang-btn"');
    expect(html).toContain('document.documentElement.lang');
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
    expect(html).toContain("ev.key === 'l' || ev.key === 'L'");
    expect(html).toContain('state.lastFocus');
  });

  test('renders polished motion and interaction styles', () => {
    for (const marker of [
      '@keyframes soft-pulse', '@keyframes pulse-ring', '@keyframes shimmer', '@keyframes flash-in',
      'backdrop-filter', '--panel:', 'rgba(91, 157, 255', 'linear-gradient',
      'transform: translateX(102%)', 'drawer.on', '.slot.is-open', '.slot.stalled', '.card.new-flash',
    ]) {
      expect(html).toContain(marker);
    }
  });

  test('writes all dynamic data with textContent, never as HTML strings', () => {
    expect(html).toContain('function el(tag, cls, text)');
    expect(html).toContain('node.textContent = String(text)');
    expect((html.match(/\.textContent/g) ?? []).length).toBeGreaterThan(20);
    expect(html).not.toContain('insertAdjacentHTML');
    expect(html).not.toContain('createContextualFragment');
  });

  test('shows old names only as history labels and never mentions old lead/worker slots in the UI', () => {
    expect(html).not.toContain('worker-1');
    expect(html).not.toContain('taskmaster-1');
    expect(html).not.toContain('lead-1');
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
