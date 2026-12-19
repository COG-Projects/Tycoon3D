import { describe, expect, test } from 'bun:test';
import { BOARD_PAGE_HTML } from '../../packages/board/board-page-view';

describe('live board: Recently finished upgrades', () => {
  test('lane chips open a card list and remember the open lane', () => {
    expect(BOARD_PAGE_HTML).toContain('function recentChipsEl(');
    expect(BOARD_PAGE_HTML).toContain('recent-chips');
    expect(BOARD_PAGE_HTML).toContain('recent-chip');
    expect(BOARD_PAGE_HTML).toContain('recent-chip-count');
    expect(BOARD_PAGE_HTML).toContain('aria-expanded');
    expect(BOARD_PAGE_HTML).toContain('tycoon3d.board.recentLane');
    expect(BOARD_PAGE_HTML).toContain('recentOpenLane');
  });

  test('default recent view shows category chips', () => {
    expect(BOARD_PAGE_HTML).toContain("recentMode = 'category'");
  });

  test('finish celebration styles and markers exist', () => {
    for (const marker of [
      '@keyframes finishDrop',
      '@keyframes finishGlow',
      '@keyframes confettiBurst',
      '@keyframes chipPulse',
      'recent-row.party',
      'recent-new',
      'confetti',
      'chip-fresh'
    ]) {
      expect(BOARD_PAGE_HTML).toContain(marker);
    }
  });

  test('just-finished label exists in both languages', () => {
    expect(BOARD_PAGE_HTML).toContain("justFinished: 'Just finished!'");
    expect(BOARD_PAGE_HTML).toContain("justFinished: 'Gerade fertig!'");
  });

  test('existing recent-finished markers stay', () => {
    for (const marker of [
      'function recentPanel(',
      'LANE_COLORS',
      'function laneColor(lane)',
      '--cat-color',
      'color-mix(',
      "together: 'Together'",
      "byCategory: 'By category'"
    ]) {
      expect(BOARD_PAGE_HTML).toContain(marker);
    }
  });

  test('page stays free of HTML injection sinks', () => {
    expect(BOARD_PAGE_HTML).not.toContain('innerHTML');
    expect(BOARD_PAGE_HTML).not.toContain('insertAdjacentHTML');
    expect(BOARD_PAGE_HTML).not.toContain('document.write');
  });

  test('inline script parses', () => {
    const script = BOARD_PAGE_HTML.match(/<script>([\s\S]*)<\/script>/);
    expect(script).not.toBeNull();
    expect(() => new Function(script![1])).not.toThrow();
  });
});
