import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { COSTS } from '../../../src/data/costs';
import {
  ROAD_TOOL_INFO,
  ROAD_TOOL_MODES,
  applyRoadTool,
  cancelRoadTool,
  createRoadToolState,
  isRoadToolMode,
  pickRoadToolTile,
  previewRoadTool,
  roadToolLineTiles,
  setRoadToolMode,
  type RoadToolActions,
} from '../../../src/sim/roads/buildTools';
import type { GameState, TileCoord } from '../../../src/sim/types';
import { RoadToolsPanel, createRoadToolsPanel } from '../../../src/ui/panels/roadTools';

interface MapOptions {
  size?: number;
  fill?: number;
  heights?: ReadonlyArray<readonly [number, number, number]>;
  roads?: ReadonlyArray<readonly [number, number]>;
  money?: number;
}

function makeState(options: MapOptions = {}): GameState {
  const size = options.size ?? 9;
  const fill = options.fill ?? 1;
  const heights = new Array<number>(size * size).fill(fill);
  const roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y, height] of options.heights ?? []) heights[y * size + x] = height;
  for (const [x, y] of options.roads ?? []) roads[y * size + x] = true;
  return {
    mapSize: size,
    heights,
    roads,
    money: options.money ?? 10_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// 9 x 9 map: a water channel at x = 3..5 on row 4, road ends at (2,4) and (6,4).
function bridgeState(money = 10_000): GameState {
  return makeState({
    heights: [
      [3, 4, 0],
      [4, 4, 0],
      [5, 4, 0],
    ],
    roads: [
      [2, 4],
      [6, 4],
    ],
    money,
  });
}

// 9 x 9 map: a hill at x = 3..5 on row 4 (height 3), road portals at (2,4) and (6,4).
function tunnelState(money = 10_000): GameState {
  return makeState({
    heights: [
      [3, 4, 3],
      [4, 4, 3],
      [5, 4, 3],
    ],
    roads: [
      [2, 4],
      [6, 4],
    ],
    money,
  });
}

function tile(x: number, y: number): TileCoord {
  return { x, y };
}

function recorder() {
  const calls: Array<{ name: string; from: TileCoord; to: TileCoord }> = [];
  const actions: RoadToolActions = {
    buildRoadLine(from, to) {
      calls.push({ name: 'buildRoadLine', from, to });
      return { ok: true };
    },
    buildBridge(from, to) {
      calls.push({ name: 'buildBridge', from, to });
      return { ok: true };
    },
    buildTunnel(from, to) {
      calls.push({ name: 'buildTunnel', from, to });
      return { ok: true };
    },
  };
  return { calls, actions };
}

describe('RD-012 road build tools', () => {
  test('tool modes expose labels, hints and actions', () => {
    expect(ROAD_TOOL_MODES).toEqual(['road', 'ramp', 'bridge', 'tunnel']);
    for (const mode of ROAD_TOOL_MODES) {
      const info = ROAD_TOOL_INFO[mode];
      expect(info.mode).toBe(mode);
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.hint.length).toBeGreaterThan(0);
      expect(['buildRoadLine', 'buildBridge', 'buildTunnel']).toContain(info.action);
    }
    expect(ROAD_TOOL_INFO.road.action).toBe('buildRoadLine');
    expect(ROAD_TOOL_INFO.ramp.action).toBe('buildRoadLine');
    expect(ROAD_TOOL_INFO.bridge.action).toBe('buildBridge');
    expect(ROAD_TOOL_INFO.tunnel.action).toBe('buildTunnel');
    expect(isRoadToolMode('ramp')).toBe(true);
    expect(isRoadToolMode('flyover')).toBe(false);
    expect(isRoadToolMode(null)).toBe(false);
  });

  test('tool state picks a start tile, completes a span and cancels cleanly', () => {
    let state = createRoadToolState('bridge');
    expect(state).toEqual({ mode: 'bridge', from: null });

    const first = pickRoadToolTile(state, tile(2, 4));
    expect(first.complete).toBe(false);
    expect(first.from).toEqual({ x: 2, y: 4 });
    expect(first.to).toBeNull();
    state = first.state;

    const second = pickRoadToolTile(state, tile(6, 4));
    expect(second.complete).toBe(true);
    expect(second.from).toEqual({ x: 2, y: 4 });
    expect(second.to).toEqual({ x: 6, y: 4 });
    expect(second.state.from).toBeNull();
    state = second.state;

    // Invalid tile input leaves the state as is.
    const bad = pickRoadToolTile(state, { x: 1.5, y: 2 } as TileCoord);
    expect(bad.complete).toBe(false);
    expect(bad.state).toBe(state);

    // Mode change cancels a pending start tile.
    const pending = pickRoadToolTile(state, tile(1, 1)).state;
    const changed = setRoadToolMode(pending, 'tunnel');
    expect(changed).toEqual({ mode: 'tunnel', from: null });
    expect(setRoadToolMode(changed, 'nope' as never).mode).toBe('tunnel');
    expect(cancelRoadTool(pending).from).toBeNull();
    expect(cancelRoadTool(state)).toBe(state);
  });

  test('road preview gives ghost cost and clear reasons for invalid spans', () => {
    const state = makeState();
    const preview = previewRoadTool(state, 'road', tile(0, 4), tile(2, 4));
    expect(preview.ok).toBe(true);
    expect(preview.action).toBe('buildRoadLine');
    expect(preview.cost).toBe(3 * COSTS.roadPerTile);
    expect(preview.tiles).toEqual([tile(0, 4), tile(1, 4), tile(2, 4)]);
    expect(roadToolLineTiles(tile(0, 4), tile(2, 4))).toEqual(preview.tiles);

    // Axis lock: the stronger axis wins.
    expect(roadToolLineTiles(tile(0, 0), tile(3, 1))).toEqual([
      tile(0, 0),
      tile(1, 0),
      tile(2, 0),
      tile(3, 0),
    ]);

    const water = makeState({ heights: [[1, 4, 0]] });
    const onWater = previewRoadTool(water, 'road', tile(0, 4), tile(2, 4));
    expect(onWater.ok).toBe(false);
    expect(onWater.error).toBe('Cannot build on water.');

    const existing = makeState({ roads: [[1, 4]] });
    const onRoad = previewRoadTool(existing, 'road', tile(0, 4), tile(2, 4));
    expect(onRoad.ok).toBe(false);
    expect(onRoad.error).toBe('There is already a road here.');

    const outside = previewRoadTool(state, 'road', tile(-1, 4), tile(2, 4));
    expect(outside.ok).toBe(false);
    expect(outside.error).toBe('Road ends must be on the map.');

    const poor = makeState({ money: 100 });
    const noMoney = previewRoadTool(poor, 'road', tile(0, 4), tile(2, 4));
    expect(noMoney.ok).toBe(false);
    expect(noMoney.error).toBe('Not enough money for this road.');
  });

  test('ramp preview checks one height step per tile and needs a height change', () => {
    const slope = makeState({
      heights: [
        [4, 4, 2],
        [5, 4, 3],
      ],
    });
    const ok = previewRoadTool(slope, 'ramp', tile(3, 4), tile(5, 4));
    expect(ok.ok).toBe(true);
    expect(ok.action).toBe('buildRoadLine');
    expect(ok.cost).toBe(3 * COSTS.roadPerTile);
    expect(ok.tiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);

    const steep = makeState({ heights: [[4, 4, 3]] });
    const tooSteep = previewRoadTool(steep, 'ramp', tile(3, 4), tile(5, 4));
    expect(tooSteep.ok).toBe(false);
    expect(tooSteep.error).toBe('Ramp is too steep: one height step per tile is the limit.');

    const flat = makeState();
    const noChange = previewRoadTool(flat, 'ramp', tile(0, 4), tile(2, 4));
    expect(noChange.ok).toBe(false);
    expect(noChange.error).toBe('Ramp needs a height change. Use road mode for flat ground.');

    // A flat line is still valid in road mode.
    expect(previewRoadTool(flat, 'road', tile(0, 4), tile(2, 4)).ok).toBe(true);
  });

  test('bridge preview reuses bridge span, grade and cost rules', () => {
    const state = bridgeState();
    const preview = previewRoadTool(state, 'bridge', tile(2, 4), tile(6, 4));
    expect(preview.ok).toBe(true);
    expect(preview.action).toBe('buildBridge');
    expect(preview.cost).toBe(150 + 60 * 3);
    expect(preview.tiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);

    const noRoad = makeState({
      heights: [
        [3, 4, 0],
        [4, 4, 0],
        [5, 4, 0],
      ],
    });
    const missing = previewRoadTool(noRoad, 'bridge', tile(2, 4), tile(6, 4));
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe('Bridge ends need a road.');

    const diagonal = previewRoadTool(state, 'bridge', tile(2, 4), tile(6, 5));
    expect(diagonal.ok).toBe(false);
    expect(diagonal.error).toBe('Bridges must run in a straight line along one axis.');

    const poor = previewRoadTool(bridgeState(100), 'bridge', tile(2, 4), tile(6, 4));
    expect(poor.ok).toBe(false);
    expect(poor.error).toBe('Not enough money for this bridge.');
  });

  test('tunnel preview reuses tunnel grade, cover and cost rules', () => {
    const state = tunnelState();
    const preview = previewRoadTool(state, 'tunnel', tile(2, 4), tile(6, 4));
    expect(preview.ok).toBe(true);
    expect(preview.action).toBe('buildTunnel');
    expect(preview.cost).toBe(500 + 150 * 3 + 100 * 3);
    expect(preview.tiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);

    const flat = makeState({
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    const noHill = previewRoadTool(flat, 'tunnel', tile(2, 4), tile(6, 4));
    expect(noHill.ok).toBe(false);
    expect(noHill.error).toBe('Tunnel can only pass through a hill.');

    const poor = previewRoadTool(tunnelState(100), 'tunnel', tile(2, 4), tile(6, 4));
    expect(poor.ok).toBe(false);
    expect(poor.error).toBe('Not enough money for this tunnel.');
  });

  test('applyRoadTool calls the matching action only for valid spans', () => {
    const road = makeState();
    const roadRec = recorder();
    const built = applyRoadTool(road, 'road', tile(0, 4), tile(2, 4), roadRec.actions);
    expect(built).toEqual({ ok: true, mode: 'road', cost: 3 * COSTS.roadPerTile });
    expect(roadRec.calls).toEqual([
      { name: 'buildRoadLine', from: tile(0, 4), to: tile(2, 4) },
    ]);

    const ramp = makeState({ heights: [[4, 4, 2]] });
    const rampRec = recorder();
    const rampBuilt = applyRoadTool(ramp, 'ramp', tile(3, 4), tile(5, 4), rampRec.actions);
    expect(rampBuilt.ok).toBe(true);
    expect(rampRec.calls).toEqual([
      { name: 'buildRoadLine', from: tile(3, 4), to: tile(5, 4) },
    ]);

    const bridgeRec = recorder();
    const bridgeBuilt = applyRoadTool(
      bridgeState(),
      'bridge',
      tile(2, 4),
      tile(6, 4),
      bridgeRec.actions,
    );
    expect(bridgeBuilt.ok).toBe(true);
    expect(bridgeBuilt.cost).toBe(330);
    expect(bridgeRec.calls).toEqual([
      { name: 'buildBridge', from: tile(2, 4), to: tile(6, 4) },
    ]);

    const tunnelRec = recorder();
    const tunnelBuilt = applyRoadTool(
      tunnelState(),
      'tunnel',
      tile(2, 4),
      tile(6, 4),
      tunnelRec.actions,
    );
    expect(tunnelBuilt.ok).toBe(true);
    expect(tunnelBuilt.cost).toBe(1250);
    expect(tunnelRec.calls).toEqual([
      { name: 'buildTunnel', from: tile(2, 4), to: tile(6, 4) },
    ]);

    // Invalid span: the action is not called and the reason is returned.
    const invalidRec = recorder();
    const invalid = applyRoadTool(
      makeState({ heights: [[1, 4, 0]] }),
      'road',
      tile(0, 4),
      tile(2, 4),
      invalidRec.actions,
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toBe('Cannot build on water.');
    expect(invalidRec.calls).toEqual([]);

    // Missing action: a clear error, no throw.
    const noBridge = applyRoadTool(
      bridgeState(),
      'bridge',
      tile(2, 4),
      tile(6, 4),
      { buildRoadLine: () => ({ ok: true }) },
    );
    expect(noBridge.ok).toBe(false);
    expect(noBridge.error).toBe('Bridge building is not available.');

    const noTunnel = applyRoadTool(
      tunnelState(),
      'tunnel',
      tile(2, 4),
      tile(6, 4),
      { buildRoadLine: () => ({ ok: true }) },
    );
    expect(noTunnel.ok).toBe(false);
    expect(noTunnel.error).toBe('Tunnel building is not available.');

    // Action failure is passed through.
    const failed = applyRoadTool(road, 'road', tile(0, 4), tile(2, 4), {
      buildRoadLine: () => ({ ok: false, error: 'Not enough money.' }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe('Not enough money.');
  });
});

// --- Minimal fake DOM for the panel test ---

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.className = [...new Set(tokens)].join(' ');
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names: string[]): void {
    this.write(this.tokens().filter((name) => !names.includes(name)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  title = '';
  type = '';
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: () => void }> = [];
  readonly attributes = new Map<string, string>();
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: () => void): void {
    this.listeners.push({ type, fn });
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  click(): void {
    for (const listener of [...this.listeners]) {
      if (listener.type === 'click') listener.fn();
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function walk(node: FakeElement, out: FakeElement[] = []): FakeElement[] {
  out.push(node);
  for (const child of node.children) walk(child, out);
  return out;
}

describe('RD-012 road tools panel', () => {
  test('panel shows modes, ghost cost and invalid reasons, and calls callbacks', () => {
    const root = new FakeDocument().createElement('div') as unknown as HTMLElement;
    const modes: string[] = [];
    const previews: Array<unknown> = [];
    const panel = createRoadToolsPanel({
      onMode: (mode) => modes.push(mode),
      onPreview: (preview) => previews.push(preview),
    });
    expect(panel).toBeInstanceOf(RoadToolsPanel);
    panel.mount(root);

    const nodes = walk(root as unknown as FakeElement);
    const buttons = nodes.filter((node) => node.classList.contains('road-tool-btn'));
    expect(buttons.map((button) => button.dataset.mode)).toEqual([
      'road',
      'ramp',
      'bridge',
      'tunnel',
    ]);
    expect(buttons[0].classList.contains('active')).toBe(true);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(panel.getMode()).toBe('road');
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.road.hint);

    // Click the bridge button.
    buttons[2].click();
    expect(panel.getMode()).toBe('bridge');
    expect(modes).toEqual(['bridge']);
    expect(buttons[2].classList.contains('active')).toBe(true);
    expect(buttons[0].classList.contains('active')).toBe(false);
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.bridge.hint);

    // Valid ghost: cost shown, status marked valid.
    const status = nodes.find((node) => node.classList.contains('road-tool-status'))!;
    const valid = panel.setGhost(bridgeState(), tile(2, 4), tile(6, 4));
    expect(valid?.ok).toBe(true);
    expect(panel.getStatusText()).toBe('Bridge ready: $330');
    expect(status.classList.contains('valid')).toBe(true);
    expect(status.classList.contains('invalid')).toBe(false);
    expect(previews.at(-1)).toBe(valid);

    // Invalid ghost: clear reason shown before the player clicks.
    const invalid = panel.setGhost(bridgeState(100), tile(2, 4), tile(6, 4));
    expect(invalid?.ok).toBe(false);
    expect(panel.getStatusText()).toBe('Not enough money for this bridge.');
    expect(status.classList.contains('invalid')).toBe(true);
    expect(status.classList.contains('valid')).toBe(false);

    // Clearing the ghost returns to the mode hint.
    expect(panel.setGhost(null, null, null)).toBeNull();
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.bridge.hint);
    expect(status.classList.contains('invalid')).toBe(false);

    // Mode change clears the ghost and rejects unknown modes.
    panel.setGhost(bridgeState(), tile(2, 4), tile(6, 4));
    expect(panel.setMode('tunnel')).toBe(true);
    expect(panel.getPreview()).toBeNull();
    expect(panel.setMode('nope' as never)).toBe(false);
    expect(panel.getMode()).toBe('tunnel');

    panel.unmount();
    expect((root as unknown as FakeElement).children.length).toBe(0);
  });
});
