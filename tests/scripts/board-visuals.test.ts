import { describe, expect, test } from 'bun:test';
import { BOARD_PAGE_HTML } from '../../packages/board/board-page-view';

function hexToLab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

function deltaE(a: string, b: string): number {
  const A = hexToLab(a);
  const B = hexToLab(b);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

describe('live board HTML (calm updating state and distinct category colors)', () => {
  const html = BOARD_PAGE_HTML;

  test('shows a calm animated Updating state instead of Reconnecting', () => {
    for (const marker of [
      '.conn.updating {', '.conn.updating .dot {', '.conn.updating::after {',
      'animation: connSpin .8s linear infinite', 'animation: connSweep 1.5s ease-in-out infinite',
      '@keyframes connSpin', '@keyframes connSweep', '@keyframes connBlink',
      "'Updating…'", "mode === 'updating' ? ' updating'", 'aria-busy',
      'markConnUpdating', 'markConnLive', 'state.connTimer',
      '.conn.polling {', '.conn.offline {',
      "setConn(Date.now() - state.lastDataAt < 15000 ? 'polling' : 'offline')",
      "if (es.readyState === 2) window.setTimeout",
    ]) {
      expect(html).toContain(marker);
    }
    expect(html).not.toContain('Reconnecting');
    expect(html).not.toContain('Trying to reach the board server');
    expect(html).toMatch(/\.conn\.offline \{ color: #d8c3a5[^}]*\}/);
    expect(html).not.toMatch(/\.conn\.offline \{[^}]*var\(--red\)/);
    expect(html).toMatch(/\.conn\.updating \.dot \{[^}]*border-top-color: var\(--cyan\)[^}]*\}/);
  });

  test('gives every category lane a distinct color with strong visual separation', () => {
    const match = html.match(/var LANE_COLORS = \{([\s\S]*?)\};/);
    expect(match).not.toBeNull();
    const colors = Object.fromEntries(
      Array.from((match?.[1] ?? '').matchAll(/(\w+): '(#[0-9a-f]{6})'/g), (m) => [m[1], m[2]]),
    );
    const lanes = ['foundation', 'world', 'roads', 'vehicles', 'fleet', 'cargo', 'towns', 'economy', 'visuals', 'ui', 'audio', 'rivals', 'qa'];
    expect(Object.keys(colors).sort()).toEqual([...lanes].sort());
    expect(new Set(Object.values(colors)).size).toBe(lanes.length);
    let min = Infinity;
    let pair = '';
    for (let i = 0; i < lanes.length; i++) {
      for (let j = i + 1; j < lanes.length; j++) {
        const d = deltaE(colors[lanes[i]], colors[lanes[j]]);
        if (d < min) {
          min = d;
          pair = `${lanes[i]}/${lanes[j]}`;
        }
      }
    }
    expect(min, `closest pair ${pair}`).toBeGreaterThanOrEqual(35);
  });

  test('tints category pills, card accents, slot chips, lane tiles and library rows', () => {
    for (const marker of [
      '.card::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 4px;',
      'var(--card-accent, var(--col-color)) 14%, var(--surface-2)',
      '.lane-chip { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 2px 7px 2px 6px; border-radius: 999px;',
      '.lane-dot { width: 7px; height: 7px; border-radius: 2px; background: var(--lane, var(--dim)); box-shadow:',
      "lane.style.setProperty('--lane', laneColor(card.lane));",
      "row.style.setProperty('--lane', laneColor(card.lane));",
      '.slot-row.has-lane { background: color-mix(in srgb, var(--lane) 10%, transparent); box-shadow: inset 2px 0 0',
      '.slot-cat { display: inline-flex; align-items: center; gap: 5px; flex: none; max-width: 118px; padding: 2px 8px 2px 6px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--lane) 55%, transparent);',
      '.slot-cat.last { border-color: var(--line); background: transparent; color: var(--muted); opacity: .88; }',
      '.lane-stat { text-align: left; border: 1px solid color-mix(in srgb, var(--lane) 30%, var(--line));',
      'color: color-mix(in srgb, var(--lane, var(--muted)) 52%, var(--text));',
      'grid-template-columns: 78px minmax(0, 1fr) 134px 104px 104px;',
      'box-shadow: inset 3px 0 0 color-mix(in srgb, var(--lane, transparent) 80%, transparent);',
    ]) {
      expect(html).toContain(marker);
    }
  });
});
