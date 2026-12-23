import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { createActions } from '../../src/sim/core/actions';
import * as queries from '../../src/sim/core/queries';
import { createNewGameState, createSimContext, type SimContext } from '../../src/sim/core/state';
import {
  ROAD_TOOL_INFO,
  applyRoadTool,
  createRoadToolActions,
  previewRoadTool,
  type RoadToolActions,
  type RoadToolPreview,
} from '../../src/sim/roads/buildTools';
import type { GameState, TileCoord } from '../../src/sim/types';
import { formatMoney } from '../../src/ui/core/widgets';
import {
  RoadToolsPanel,
  createRoadToolsPanel,
  type RoadToolCommitEvent,
  type RoadToolsCallbacks,
} from '../../src/ui/panels/roadTools';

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

// --- Minimal fake DOM for the panel tests ---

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

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

function walk(node: FakeElement, out: FakeElement[] = []): FakeElement[] {
  out.push(node);
  for (const child of node.children) walk(child, out);
  return out;
}

function find(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement | null {
  return walk(root).find(predicate) ?? null;
}

function modeButtons(root: FakeElement): FakeElement[] {
  return walk(root).filter((el) => el.classList.contains('road-tool-btn'));
}

function mountPanel(callbacks: RoadToolsCallbacks = {}) {
  const root = fakeEl();
  const panel = createRoadToolsPanel(callbacks);
  panel.mount(root as unknown as HTMLElement);
  const status = find(root, (el) => el.classList.contains('road-tool-status')) as FakeElement;
  return { root, panel, status };
}

function isFreeLand(ctx: SimContext, x: number, y: number): boolean {
  if (!queries.inBounds(ctx, x, y)) return false;
  const i = queries.indexOf(ctx, x, y);
  if (ctx.state.heights[i] <= 0) return false;
  if (ctx.state.roads[i]) return false;
  if (
    queries.industryAt(ctx, x, y) ||
    queries.depotAt(ctx, x, y) ||
    queries.stationAt(ctx, x, y) ||
    queries.townBuildingAt(ctx, x, y)
  ) {
    return false;
  }
  return true;
}

function findFreeStrip(ctx: SimContext, length: number): { from: TileCoord; to: TileCoord } {
  const size = ctx.state.mapSize;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x + length - 1 < size; x++) {
      let ok = true;
      for (let k = 0; k < length; k++) {
        if (!isFreeLand(ctx, x + k, y)) {
          ok = false;
          break;
        }
      }
      if (ok) return { from: { x, y }, to: { x: x + length - 1, y } };
    }
  }
  throw new Error('No free road strip found');
}

describe('UI-067 road build mode controls', () => {
  test('mode buttons cover road, ramp, bridge and tunnel and switch with clicks', () => {
    const modes: string[] = [];
    const previews: Array<RoadToolPreview | null> = [];
    const { root, panel } = mountPanel({
      onMode: (mode) => modes.push(mode),
      onPreview: (preview) => previews.push(preview),
    });
    expect(panel).toBeInstanceOf(RoadToolsPanel);
    const buttons = modeButtons(root);
    expect(buttons.map((button) => button.dataset.mode)).toEqual([
      'road',
      'ramp',
      'bridge',
      'tunnel',
    ]);
    expect(buttons.map((button) => button.textContent)).toEqual([
      ROAD_TOOL_INFO.road.label,
      ROAD_TOOL_INFO.ramp.label,
      ROAD_TOOL_INFO.bridge.label,
      ROAD_TOOL_INFO.tunnel.label,
    ]);
    expect(panel.getMode()).toBe('road');
    expect(buttons[0].classList.contains('active')).toBe(true);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.road.hint);

    buttons[1].click();
    expect(panel.getMode()).toBe('ramp');
    expect(modes).toEqual(['ramp']);
    expect(buttons[1].classList.contains('active')).toBe(true);
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].classList.contains('active')).toBe(false);
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.ramp.hint);
    expect(previews).toEqual([null]);

    buttons[2].click();
    buttons[3].click();
    buttons[0].click();
    expect(modes).toEqual(['ramp', 'bridge', 'tunnel', 'road']);
    expect(panel.getMode()).toBe('road');
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[3].getAttribute('aria-pressed')).toBe('false');

    // Unknown modes are rejected and the same mode is a no-op.
    expect(panel.setMode('flyover' as never)).toBe(false);
    expect(panel.getMode()).toBe('road');
    expect(panel.setMode('road')).toBe(true);
    expect(modes).toEqual(['ramp', 'bridge', 'tunnel', 'road']);
  });

  test('Road, Ramp, Bridge and Tunnel controls show ghost cost and validity', () => {
    const previews: Array<RoadToolPreview | null> = [];
    const { panel, status } = mountPanel({ onPreview: (preview) => previews.push(preview) });
    const flat = makeState();

    // Road: straight span cost and validity, then a blocked water tile.
    const roadOk = panel.setGhost(flat, tile(0, 4), tile(2, 4));
    expect(roadOk?.ok).toBe(true);
    expect(roadOk?.mode).toBe('road');
    expect(roadOk?.cost).toBe(3 * COSTS.roadPerTile);
    expect(roadOk?.tiles).toEqual([tile(0, 4), tile(1, 4), tile(2, 4)]);
    expect(panel.getStatusText()).toBe(`Road ready: ${formatMoney(3 * COSTS.roadPerTile)}`);
    expect(status.classList.contains('valid')).toBe(true);
    expect(status.classList.contains('invalid')).toBe(false);
    expect(previews.at(-1)).toBe(roadOk);

    const wet = makeState({ heights: [[1, 4, 0]] });
    const roadBad = panel.setGhost(wet, tile(0, 4), tile(2, 4));
    expect(roadBad?.ok).toBe(false);
    expect(panel.getStatusText()).toBe('Cannot build on water.');
    expect(status.classList.contains('invalid')).toBe(true);
    expect(status.classList.contains('valid')).toBe(false);

    // Ramp: a gentle slope is valid; flat ground needs road mode instead.
    panel.setMode('ramp');
    const slope = makeState({
      heights: [
        [4, 4, 2],
        [5, 4, 3],
      ],
    });
    const rampOk = panel.setGhost(slope, tile(3, 4), tile(5, 4));
    expect(rampOk?.ok).toBe(true);
    expect(rampOk?.mode).toBe('ramp');
    expect(rampOk?.cost).toBe(3 * COSTS.roadPerTile);
    expect(panel.getStatusText()).toBe(`Ramp ready: ${formatMoney(3 * COSTS.roadPerTile)}`);
    expect(status.classList.contains('valid')).toBe(true);
    const rampBad = panel.setGhost(flat, tile(0, 4), tile(2, 4));
    expect(rampBad?.ok).toBe(false);
    expect(panel.getStatusText()).toBe('Ramp needs a height change. Use road mode for flat ground.');
    expect(status.classList.contains('invalid')).toBe(true);

    // Bridge: span cost and validity, then not enough money.
    panel.setMode('bridge');
    const bridgeOk = panel.setGhost(bridgeState(), tile(2, 4), tile(6, 4));
    expect(bridgeOk?.ok).toBe(true);
    expect(bridgeOk?.mode).toBe('bridge');
    expect(bridgeOk?.cost).toBe(150 + 60 * 3);
    expect(bridgeOk?.tiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);
    expect(panel.getStatusText()).toBe(`Bridge ready: ${formatMoney(330)}`);
    expect(status.classList.contains('valid')).toBe(true);
    const bridgeBad = panel.setGhost(bridgeState(100), tile(2, 4), tile(6, 4));
    expect(bridgeBad?.ok).toBe(false);
    expect(panel.getStatusText()).toBe('Not enough money for this bridge.');
    expect(status.classList.contains('invalid')).toBe(true);

    // Tunnel: hill span cost and validity, then a flat gap is blocked.
    panel.setMode('tunnel');
    const tunnelOk = panel.setGhost(tunnelState(), tile(2, 4), tile(6, 4));
    expect(tunnelOk?.ok).toBe(true);
    expect(tunnelOk?.mode).toBe('tunnel');
    expect(tunnelOk?.cost).toBe(500 + 150 * 3 + 100 * 3);
    expect(tunnelOk?.tiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);
    expect(panel.getStatusText()).toBe(`Tunnel ready: ${formatMoney(1250)}`);
    expect(status.classList.contains('valid')).toBe(true);
    const tunnelBad = panel.setGhost(
      makeState({
        roads: [
          [2, 4],
          [6, 4],
        ],
      }),
      tile(2, 4),
      tile(6, 4),
    );
    expect(tunnelBad?.ok).toBe(false);
    expect(panel.getStatusText()).toBe('Tunnel can only pass through a hill.');
    expect(status.classList.contains('invalid')).toBe(true);

    // Clearing the ghost returns to the mode hint.
    expect(panel.setGhost(null, null, null)).toBeNull();
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.tunnel.hint);
    expect(status.classList.contains('valid')).toBe(false);
    expect(status.classList.contains('invalid')).toBe(false);
  });
});

describe('UI-067 road build tool callbacks', () => {
  test('road and ramp picks show ghost cost and build once through the state callbacks', () => {
    const state = makeState();
    const actions = createRoadToolActions(state);
    const commits: RoadToolCommitEvent[] = [];
    const previews: Array<RoadToolPreview | null> = [];
    const { panel, status } = mountPanel({
      onCommit: (event) => commits.push(event),
      onPreview: (preview) => previews.push(preview),
    });

    const first = panel.pick(state, tile(0, 4), actions);
    expect(first.complete).toBe(false);
    expect(first.preview).toBeNull();
    expect(panel.getAnchor()).toEqual(tile(0, 4));
    expect(panel.getStatusText()).toBe('Start tile set at (0, 4). Pick the end tile.');

    const hovered = panel.hover(state, tile(2, 4));
    expect(hovered?.ok).toBe(true);
    expect(hovered?.cost).toBe(3 * COSTS.roadPerTile);
    expect(hovered?.tiles).toEqual([tile(0, 4), tile(1, 4), tile(2, 4)]);
    expect(panel.getStatusText()).toBe(`Road ready: ${formatMoney(3 * COSTS.roadPerTile)}`);
    expect(status.classList.contains('valid')).toBe(true);

    const built = panel.pick(state, tile(2, 4), actions);
    expect(built.complete).toBe(true);
    expect(built.preview?.ok).toBe(true);
    expect(built.result?.ok).toBe(true);
    expect(built.error).toBeUndefined();
    expect(state.roads[4 * 9 + 0]).toBe(true);
    expect(state.roads[4 * 9 + 1]).toBe(true);
    expect(state.roads[4 * 9 + 2]).toBe(true);
    expect(state.money).toBe(10_000 - 3 * COSTS.roadPerTile);
    expect(state.buildSpend).toBe(3 * COSTS.roadPerTile);
    expect(panel.getAnchor()).toBeNull();
    expect(panel.getPreview()).toBeNull();
    expect(panel.getStatusText()).toBe(`Built road for ${formatMoney(3 * COSTS.roadPerTile)}.`);
    expect(panel.getMessage()).toBe(`Built road for ${formatMoney(3 * COSTS.roadPerTile)}.`);
    expect(status.classList.contains('valid')).toBe(false);
    expect(status.classList.contains('invalid')).toBe(false);
    expect(previews.at(-1)).toBeNull();
    expect(commits).toHaveLength(1);
    expect(commits[0]).toEqual({
      ok: true,
      mode: 'road',
      action: 'buildRoadLine',
      cost: 3 * COSTS.roadPerTile,
      from: tile(0, 4),
      to: tile(2, 4),
      tiles: [tile(0, 4), tile(1, 4), tile(2, 4)],
    });

    // Ramp: a slope span builds once and deducts money once.
    const slope = makeState({
      heights: [
        [4, 4, 2],
        [5, 4, 3],
      ],
    });
    const slopeActions = createRoadToolActions(slope);
    const rampCommits: RoadToolCommitEvent[] = [];
    const rampView = mountPanel({ onCommit: (event) => rampCommits.push(event) });
    rampView.panel.setMode('ramp');
    expect(rampView.panel.pick(slope, tile(3, 4), slopeActions).complete).toBe(false);
    const rampPreview = rampView.panel.hover(slope, tile(5, 4));
    expect(rampPreview?.ok).toBe(true);
    expect(rampPreview?.mode).toBe('ramp');
    expect(rampPreview?.cost).toBe(3 * COSTS.roadPerTile);
    expect(rampView.panel.getStatusText()).toBe(
      `Ramp ready: ${formatMoney(3 * COSTS.roadPerTile)}`,
    );
    const rampBuilt = rampView.panel.pick(slope, tile(5, 4), slopeActions);
    expect(rampBuilt.result?.ok).toBe(true);
    expect(rampBuilt.result?.cost).toBe(3 * COSTS.roadPerTile);
    expect(slope.roads[4 * 9 + 3]).toBe(true);
    expect(slope.roads[4 * 9 + 4]).toBe(true);
    expect(slope.roads[4 * 9 + 5]).toBe(true);
    expect(slope.money).toBe(10_000 - 3 * COSTS.roadPerTile);
    expect(slope.buildSpend).toBe(3 * COSTS.roadPerTile);
    expect(rampCommits).toHaveLength(1);
    expect(rampCommits[0]).toMatchObject({
      ok: true,
      mode: 'ramp',
      action: 'buildRoadLine',
      cost: 3 * COSTS.roadPerTile,
      from: tile(3, 4),
      to: tile(5, 4),
    });

    // Flat ramp span: rejected before any action, state is unchanged.
    const flat = makeState();
    const flatActions = createRoadToolActions(flat);
    rampView.panel.pick(flat, tile(0, 4), flatActions);
    const rejected = rampView.panel.pick(flat, tile(2, 4), flatActions);
    expect(rejected.complete).toBe(true);
    expect(rejected.preview?.ok).toBe(false);
    expect(rejected.result).toBeUndefined();
    expect(rejected.error).toBe('Ramp needs a height change. Use road mode for flat ground.');
    expect(flat.roads.some((value) => value)).toBe(false);
    expect(flat.money).toBe(10_000);
    expect(flat.buildSpend).toBe(0);
    expect(rampCommits).toHaveLength(1);
    expect(rampView.panel.getStatusText()).toBe(
      'Ramp needs a height change. Use road mode for flat ground.',
    );
    expect(rampView.status.classList.contains('invalid')).toBe(true);
  });

  test('bridge and tunnel picks add the span, deduct cost once and bump host versions', () => {
    const bridge = bridgeState();
    const bridgeHost = { roadVersion: 0, graphVersion: 0 };
    const bridgeActions = createRoadToolActions(bridge, { host: bridgeHost });
    const bridgeCommits: RoadToolCommitEvent[] = [];
    const bridgeView = mountPanel({ onCommit: (event) => bridgeCommits.push(event) });
    bridgeView.panel.setMode('bridge');

    expect(bridgeView.panel.pick(bridge, tile(2, 4), bridgeActions).complete).toBe(false);
    expect(bridgeView.panel.getAnchor()).toEqual(tile(2, 4));
    const ghost = bridgeView.panel.hover(bridge, tile(6, 4));
    expect(ghost?.ok).toBe(true);
    expect(ghost?.action).toBe('buildBridge');
    expect(ghost?.cost).toBe(330);
    expect(ghost?.tiles).toEqual([tile(3, 4), tile(4, 4), tile(5, 4)]);
    expect(bridgeView.panel.getStatusText()).toBe('Bridge ready: $330');

    const built = bridgeView.panel.pick(bridge, tile(6, 4), bridgeActions);
    expect(built.complete).toBe(true);
    expect(built.result?.ok).toBe(true);
    expect(built.result?.cost).toBe(330);
    expect(bridge.bridges?.bridges).toHaveLength(1);
    expect(bridge.bridges?.bridges[0]?.from).toEqual(tile(2, 4));
    expect(bridge.bridges?.bridges[0]?.to).toEqual(tile(6, 4));
    expect(bridge.bridges?.bridges[0]?.length).toBe(3);
    expect(bridge.money).toBe(10_000 - 330);
    expect(bridge.buildSpend).toBe(330);
    expect(bridgeHost).toEqual({ roadVersion: 0, graphVersion: 1 });
    expect(bridgeView.panel.getAnchor()).toBeNull();
    expect(bridgeView.panel.getPreview()).toBeNull();
    expect(bridgeView.panel.getStatusText()).toBe('Built bridge for $330.');
    expect(bridgeView.status.classList.contains('valid')).toBe(false);
    expect(bridgeCommits).toHaveLength(1);
    expect(bridgeCommits[0]).toEqual({
      ok: true,
      mode: 'bridge',
      action: 'buildBridge',
      cost: 330,
      from: tile(2, 4),
      to: tile(6, 4),
      tiles: [tile(3, 4), tile(4, 4), tile(5, 4)],
    });

    // Tunnel: hill span adds the tunnel span and deducts the cost once.
    const hill = tunnelState();
    const tunnelHost = { roadVersion: 0, graphVersion: 0 };
    const tunnelActions = createRoadToolActions(hill, { host: tunnelHost });
    const tunnelCommits: RoadToolCommitEvent[] = [];
    const tunnelView = mountPanel({ onCommit: (event) => tunnelCommits.push(event) });
    tunnelView.panel.setMode('tunnel');
    tunnelView.panel.pick(hill, tile(2, 4), tunnelActions);
    const tunnelGhost = tunnelView.panel.hover(hill, tile(6, 4));
    expect(tunnelGhost?.ok).toBe(true);
    expect(tunnelGhost?.action).toBe('buildTunnel');
    expect(tunnelGhost?.cost).toBe(1250);
    expect(tunnelView.panel.getStatusText()).toBe('Tunnel ready: $1,250');
    const tunnelBuilt = tunnelView.panel.pick(hill, tile(6, 4), tunnelActions);
    expect(tunnelBuilt.complete).toBe(true);
    expect(tunnelBuilt.result?.ok).toBe(true);
    expect(tunnelBuilt.result?.cost).toBe(1250);
    expect(hill.tunnels?.tunnels).toHaveLength(1);
    expect(hill.tunnels?.tunnels[0]?.from).toEqual(tile(2, 4));
    expect(hill.tunnels?.tunnels[0]?.to).toEqual(tile(6, 4));
    expect(hill.tunnels?.tunnels[0]?.length).toBe(3);
    expect(hill.money).toBe(10_000 - 1250);
    expect(hill.buildSpend).toBe(1250);
    expect(tunnelHost).toEqual({ roadVersion: 0, graphVersion: 1 });
    expect(tunnelCommits).toHaveLength(1);
    expect(tunnelCommits[0]).toMatchObject({
      ok: true,
      mode: 'tunnel',
      action: 'buildTunnel',
      cost: 1250,
      from: tile(2, 4),
      to: tile(6, 4),
    });
    expect(tunnelView.panel.getStatusText()).toBe('Built tunnel for $1,250.');

    // Invalid bridge span: the callback never runs and the state stays as it was.
    const noRoads = makeState({
      heights: [
        [3, 4, 0],
        [4, 4, 0],
        [5, 4, 0],
      ],
    });
    const noRoadActions = createRoadToolActions(noRoads);
    const invalidView = mountPanel();
    invalidView.panel.setMode('bridge');
    invalidView.panel.pick(noRoads, tile(2, 4), noRoadActions);
    const rejected = invalidView.panel.pick(noRoads, tile(6, 4), noRoadActions);
    expect(rejected.complete).toBe(true);
    expect(rejected.preview?.ok).toBe(false);
    expect(rejected.result).toBeUndefined();
    expect(rejected.error).toBe('Bridge ends need a road.');
    expect(noRoads.bridges?.bridges ?? []).toHaveLength(0);
    expect(noRoads.money).toBe(10_000);
    expect(noRoads.buildSpend).toBe(0);
    expect(invalidView.panel.getStatusText()).toBe('Bridge ends need a road.');
    expect(invalidView.status.classList.contains('invalid')).toBe(true);
  });

  test('cancel and mode changes clear the start tile; missing or failing actions keep state', () => {
    const state = makeState();
    const { panel, status } = mountPanel();

    panel.pick(state, tile(0, 4), null);
    expect(panel.getAnchor()).toEqual(tile(0, 4));
    expect(panel.cancel()).toBe(true);
    expect(panel.getAnchor()).toBeNull();
    expect(panel.getPreview()).toBeNull();
    expect(panel.getStatusText()).toBe(ROAD_TOOL_INFO.road.hint);
    expect(panel.cancel()).toBe(false);

    panel.pick(state, tile(0, 4), null);
    expect(panel.setMode('bridge')).toBe(true);
    expect(panel.getAnchor()).toBeNull();
    expect(panel.getPreview()).toBeNull();
    expect(panel.getMessage()).toBeNull();
    expect(panel.setMode('road')).toBe(true);

    // Valid preview but no actions: clear error, no state change.
    panel.pick(state, tile(0, 4), null);
    const noActions = panel.pick(state, tile(2, 4), null);
    expect(noActions.complete).toBe(true);
    expect(noActions.result?.ok).toBe(false);
    expect(noActions.error).toBe('Road build actions are not available.');
    expect(state.roads.some((value) => value)).toBe(false);
    expect(state.money).toBe(10_000);
    expect(panel.getStatusText()).toBe('Road build actions are not available.');
    expect(panel.getMessage()).toBe('Road build actions are not available.');
    expect(status.classList.contains('invalid')).toBe(true);

    // Action failure is passed through and the state stays unchanged.
    const failing: RoadToolActions = {
      buildRoadLine: () => ({ ok: false, error: 'No money for this road.' }),
    };
    panel.pick(state, tile(0, 4), failing);
    const failed = panel.pick(state, tile(2, 4), failing);
    expect(failed.result?.ok).toBe(false);
    expect(failed.error).toBe('No money for this road.');
    expect(state.money).toBe(10_000);
    expect(state.roads.some((value) => value)).toBe(false);
    expect(panel.getStatusText()).toBe('No money for this road.');

    // Explicit commit helper: builds a span, rejects a missing or invalid span.
    const actions = createRoadToolActions(state);
    const empty = panel.commit(state, null, null, actions);
    expect(empty.ok).toBe(false);
    expect(empty.error).toBe('Set a road span first.');
    expect(panel.getStatusText()).toBe('Set a road span first.');

    const wet = makeState({ heights: [[1, 4, 0]] });
    const invalid = panel.commit(wet, tile(0, 4), tile(2, 4), createRoadToolActions(wet));
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toBe('Cannot build on water.');
    expect(wet.money).toBe(10_000);
    expect(wet.roads.some((value) => value)).toBe(false);

    const built = panel.commit(state, tile(0, 4), tile(2, 4), actions);
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(3 * COSTS.roadPerTile);
    expect(state.money).toBe(10_000 - 3 * COSTS.roadPerTile);
    expect(panel.getStatusText()).toBe(`Built road for ${formatMoney(3 * COSTS.roadPerTile)}.`);
  });

  test('custom buildRoadLine callback overrides the state builder and host versions only bump on built spans', () => {
    const state = makeState();
    const calls: Array<{ from: TileCoord; to: TileCoord }> = [];
    const host = { roadVersion: 3, graphVersion: 5 };
    const actions = createRoadToolActions(state, {
      host,
      buildRoadLine: (from, to) => {
        calls.push({ from, to });
        return { ok: true };
      },
    });
    const preview = previewRoadTool(state, 'road', tile(0, 4), tile(2, 4));
    expect(preview.ok).toBe(true);
    const applied = applyRoadTool(state, 'road', tile(0, 4), tile(2, 4), actions);
    expect(applied.ok).toBe(true);
    expect(calls).toEqual([{ from: tile(0, 4), to: tile(2, 4) }]);
    expect(state.roads.some((value) => value)).toBe(false);
    expect(state.money).toBe(10_000);
    expect(host).toEqual({ roadVersion: 3, graphVersion: 5 });

    // A failed bridge callback leaves the host versions alone.
    const poor = bridgeState(100);
    const poorHost = { roadVersion: 0, graphVersion: 0 };
    const poorActions = createRoadToolActions(poor, { host: poorHost });
    expect(poorActions.buildBridge?.(tile(2, 4), tile(6, 4)).ok).toBe(false);
    expect(poorHost).toEqual({ roadVersion: 0, graphVersion: 0 });

    // A built bridge bumps graphVersion only.
    const rich = bridgeState();
    const richHost = { roadVersion: 0, graphVersion: 0 };
    const richActions = createRoadToolActions(rich, { host: richHost });
    expect(richActions.buildBridge?.(tile(2, 4), tile(6, 4)).ok).toBe(true);
    expect(richHost).toEqual({ roadVersion: 0, graphVersion: 1 });
  });
});

describe('UI-067 straight road and remove stay intact', () => {
  test('straight road builds through the callbacks and Remove still clears the line', () => {
    const ctx = createSimContext(createNewGameState(31337));
    const state = ctx.state;
    const simActions = createActions(ctx);
    const strip = findFreeStrip(ctx, 3);
    const beforeMoney = state.money;
    const commits: RoadToolCommitEvent[] = [];
    const { panel } = mountPanel({ onCommit: (event) => commits.push(event) });
    const callbacks = createRoadToolActions(state, {
      host: ctx,
      buildRoadLine: (from, to) => simActions.buildRoadLine(from, to),
    });

    expect(panel.pick(state, strip.from, callbacks).complete).toBe(false);
    const ghost = panel.hover(state, strip.to);
    expect(ghost?.ok).toBe(true);
    expect(ghost?.mode).toBe('road');
    expect(ghost?.cost).toBe(3 * COSTS.roadPerTile);
    expect(panel.getStatusText()).toBe(`Road ready: ${formatMoney(3 * COSTS.roadPerTile)}`);

    const built = panel.pick(state, strip.to, callbacks);
    expect(built.result?.ok).toBe(true);
    for (let x = strip.from.x; x <= strip.to.x; x++) {
      expect(state.roads[strip.from.y * state.mapSize + x]).toBe(true);
    }
    expect(state.money).toBe(beforeMoney - 3 * COSTS.roadPerTile);
    expect(state.buildSpend).toBe(3 * COSTS.roadPerTile);
    expect(ctx.roadVersion).toBe(1);
    expect(ctx.graphVersion).toBe(1);
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      ok: true,
      mode: 'road',
      action: 'buildRoadLine',
      cost: 3 * COSTS.roadPerTile,
      from: strip.from,
      to: strip.to,
    });

    // Remove behaves as before: the same line is removed and no money changes.
    const afterBuildMoney = state.money;
    const removed = simActions.removeRoadLine(strip.from, strip.to);
    expect(removed.ok).toBe(true);
    for (let x = strip.from.x; x <= strip.to.x; x++) {
      expect(state.roads[strip.from.y * state.mapSize + x]).toBe(false);
    }
    expect(state.money).toBe(afterBuildMoney);
    const again = simActions.removeRoadLine(strip.from, strip.to);
    expect(again.ok).toBe(false);
    expect(again.error).toBe('No road to remove on this line.');
  });

  test('road preview keeps the existing build checks before the callback runs', () => {
    const state = makeState({
      roads: [[1, 4]],
    });
    const actions = createRoadToolActions(state);
    const { panel, status } = mountPanel();

    // A tile that already has a road blocks the straight line.
    panel.pick(state, tile(0, 4), actions);
    const blocked = panel.pick(state, tile(2, 4), actions);
    expect(blocked.preview?.ok).toBe(false);
    expect(blocked.result).toBeUndefined();
    expect(blocked.error).toBe('There is already a road here.');
    expect(panel.getAnchor()).toBeNull();
    expect(panel.getStatusText()).toBe('There is already a road here.');
    expect(status.classList.contains('invalid')).toBe(true);
    expect(state.money).toBe(10_000);
    expect(state.buildSpend).toBe(0);

    // Axis lock is unchanged: the stronger axis sets the straight line.
    const flat = makeState();
    const flatActions = createRoadToolActions(flat);
    const axisPreview = previewRoadTool(flat, 'road', tile(0, 0), tile(3, 1));
    expect(axisPreview.ok).toBe(true);
    expect(axisPreview.tiles).toEqual([tile(0, 0), tile(1, 0), tile(2, 0), tile(3, 0)]);
    const axisBuilt = panel.commit(flat, tile(0, 0), tile(3, 1), flatActions);
    expect(axisBuilt.ok).toBe(true);
    expect(flat.roads[0 * 9 + 0]).toBe(true);
    expect(flat.roads[0 * 9 + 3]).toBe(true);
    expect(flat.roads[1 * 9 + 3]).toBe(false);
    expect(flat.money).toBe(10_000 - 4 * COSTS.roadPerTile);
  });
});
