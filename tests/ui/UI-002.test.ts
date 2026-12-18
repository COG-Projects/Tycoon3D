import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COSTS } from '../../src/data/costs';
import { previewRoadTool, type RoadToolActions } from '../../src/sim/roads/buildTools';
import type { GameState, TileCoord } from '../../src/sim/types';
import type { TerraformHost, TerraformState } from '../../src/sim/world/terraform';
import {
  BUILD_TOOL_INFO,
  BUILD_TOOL_MODES,
  BuildToolsPanel,
  TERRAFORM_TOOL_ACTIONS,
  TERRAFORM_TOOL_INFO,
  createBuildToolsPanel,
  isBuildToolMode,
  isTerraformToolAction,
  type BuildGhostView,
} from '../../src/ui/panels/buildTools';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.el.className = [...new Set(tokens)].join(' ');
  }
  remove(...names: string[]): void {
    this.el.className = this.tokens().filter((name) => !names.includes(name)).join(' ');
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

interface FakeEvent {
  type: string;
  target: FakeElement;
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  title = '';
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  disabled = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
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
  private fire(type: string): void {
    const event: FakeEvent = { type, target: this };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      node = node.parent;
    }
  }
  click(): void {
    if (this.disabled) return;
    this.fire('click');
  }
  change(value?: string): void {
    if (value !== undefined) this.value = value;
    this.fire('change');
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

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function find(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement | null {
  let found: FakeElement | null = null;
  walk(root, (el) => {
    if (!found && predicate(el)) found = el;
  });
  return found;
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function makeState(options: {
  size?: number;
  fill?: number;
  heights?: Array<[number, number, number]>;
  roads?: Array<[number, number]>;
  money?: number;
} = {}): GameState {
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

function bridgeState(): GameState {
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
  });
}

function makeHost(size = 3, flatHeight = 1, money = 10_000, extra: Partial<TerraformState> = {}): TerraformHost {
  const heights = new Array<number>(size * size).fill(flatHeight);
  const roads = new Array<boolean>(size * size).fill(false);
  const state: TerraformState = {
    mapSize: size,
    heights,
    roads,
    money,
    industries: [],
    towns: [],
    depots: [],
    stations: [],
    ...extra,
  };
  return { state, roadVersion: 0, graphVersion: 0 };
}

function tile(x: number, y: number): TileCoord {
  return { x, y };
}

describe('UI-002 build tool modes', () => {
  test('exposes road, ramp, bridge, tunnel and terraform modes with labels and hints', () => {
    expect(BUILD_TOOL_MODES).toEqual(['road', 'ramp', 'bridge', 'tunnel', 'terraform']);
    for (const mode of BUILD_TOOL_MODES) {
      const info = BUILD_TOOL_INFO[mode];
      expect(info.mode).toBe(mode);
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.hint.length).toBeGreaterThan(0);
    }
    expect(isBuildToolMode('ramp')).toBe(true);
    expect(isBuildToolMode('terraform')).toBe(true);
    expect(isBuildToolMode('fly')).toBe(false);
    expect(isBuildToolMode(null)).toBe(false);
    expect(TERRAFORM_TOOL_ACTIONS).toEqual(['raise', 'lower', 'level']);
    for (const action of TERRAFORM_TOOL_ACTIONS) {
      expect(TERRAFORM_TOOL_INFO[action].action).toBe(action);
      expect(TERRAFORM_TOOL_INFO[action].label.length).toBeGreaterThan(0);
    }
    expect(isTerraformToolAction('raise')).toBe(true);
    expect(isTerraformToolAction('dig')).toBe(false);
  });

  test('panel renders one button per mode and switches mode with click', () => {
    const changes: string[] = [];
    const panel = createBuildToolsPanel({ onMode: (mode) => changes.push(mode) });
    expect(panel).toBeInstanceOf(BuildToolsPanel);
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    const buttons: FakeElement[] = [];
    walk(root, (el) => {
      if (el.tagName === 'BUTTON' && el.dataset.mode) buttons.push(el);
    });
    expect(buttons.map((button) => button.dataset.mode)).toEqual([
      'road',
      'ramp',
      'bridge',
      'tunnel',
      'terraform',
    ]);
    expect(panel.getMode()).toBe('road');
    expect(allText(root)).toContain('Road');

    expect(panel.setMode('bridge')).toBe(true);
    expect(panel.getMode()).toBe('bridge');
    expect(panel.setMode('terra' as never)).toBe(false);
    expect(panel.getMode()).toBe('bridge');

    const rampButton = buttons.find((button) => button.dataset.mode === 'ramp') as FakeElement;
    rampButton.click();
    expect(panel.getMode()).toBe('ramp');
    expect(changes).toEqual(['bridge', 'ramp']);
    const terraformButton = buttons.find((button) => button.dataset.mode === 'terraform') as FakeElement;
    terraformButton.click();
    expect(panel.getMode()).toBe('terraform');
    const terraformPanel = find(root, (el) => el.classList.contains('terraform-options'));
    expect(terraformPanel?.classList.contains('hidden')).toBe(false);
    panel.setMode('road');
    expect(terraformPanel?.classList.contains('hidden')).toBe(true);
  });

  test('terraform action buttons and target height input update the panel', () => {
    const panel = createBuildToolsPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    panel.setMode('terraform');
    const actionButtons: FakeElement[] = [];
    walk(root, (el) => {
      if (el.tagName === 'BUTTON' && el.dataset.terraformAction) actionButtons.push(el);
    });
    expect(actionButtons.map((button) => button.dataset.terraformAction)).toEqual([
      'raise',
      'lower',
      'level',
    ]);
    const levelButton = actionButtons.find((button) => button.dataset.terraformAction === 'level') as FakeElement;
    levelButton.click();
    expect(panel.getTerraformAction()).toBe('level');
    const target = find(root, (el) => el.dataset.role === 'target-height') as FakeElement;
    expect(target.disabled).toBe(false);
    target.change('4');
    expect(panel.getTargetHeight()).toBe(4);
    expect(panel.setTargetHeight(99)).toBe(false);
    expect(panel.setTargetHeight(1.5)).toBe(false);
    expect(panel.getTargetHeight()).toBe(4);
    panel.setTerraformAction('raise');
    expect(target.disabled).toBe(true);
    expect(panel.setTerraformAction('dig')).toBe(false);
  });
});

describe('UI-002 ghost preview and commit', () => {
  test('road mode shows cost and validity before commit, and invalid spans show a reason', () => {
    const state = makeState();
    const previews: Array<BuildGhostView | null> = [];
    const panel = createBuildToolsPanel({ onPreview: (ghost) => previews.push(ghost) });
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);

    const ghost = panel.setRoadGhost(state, tile(0, 4), tile(2, 4));
    expect(ghost?.mode).toBe('road');
    expect(ghost?.ok).toBe(true);
    expect(ghost?.cost).toBe(3 * COSTS.roadPerTile);
    expect(ghost?.tiles).toEqual([tile(0, 4), tile(1, 4), tile(2, 4)]);
    expect(ghost?.label).toContain('Road ready');
    expect(ghost?.label).toContain('$');
    expect(panel.getStatusText()).toContain('Road ready');
    const status = find(root, (el) => el.dataset.role === 'status') as FakeElement;
    expect(status.dataset.state).toBe('valid');
    expect(status.classList.contains('valid')).toBe(true);
    expect(state.roads[4 * 9 + 0]).toBe(false);

    // Invalid span: water tile on the road line gives a clear reason before clicking.
    const wet = makeState({ heights: [[1, 4, 0]] });
    const bad = panel.setRoadGhost(wet, tile(0, 4), tile(2, 4));
    expect(bad?.ok).toBe(false);
    expect(bad?.cost).toBe(0);
    expect(bad?.error).toBeTruthy();
    expect(panel.getStatusText()).toBe(bad?.error as string);
    expect(status.dataset.state).toBe('invalid');
    expect(status.classList.contains('invalid')).toBe(true);

    // Clearing the ghost returns to the mode hint.
    expect(panel.setRoadGhost(state, null, null)).toBeNull();
    expect(panel.getGhost()).toBeNull();
    expect(status.dataset.state).toBe('idle');
    expect(previews[previews.length - 1]).toBeNull();
  });

  test('bridge, tunnel and ramp modes use the same ghost cost and validity', () => {
    const panel = createBuildToolsPanel();
    panel.mount(fakeEl() as unknown as HTMLElement);

    const bridge = bridgeState();
    panel.setMode('bridge');
    const bridgeGhost = panel.setRoadGhost(bridge, tile(2, 4), tile(6, 4));
    expect(bridgeGhost?.ok).toBe(true);
    expect(bridgeGhost?.mode).toBe('bridge');
    expect(bridgeGhost?.cost).toBeGreaterThan(0);
    expect(bridgeGhost?.tiles.length).toBeGreaterThan(0);
    expect(bridgeGhost?.label).toContain('Bridge ready');

    const hill = makeState({
      heights: [
        [3, 4, 3],
        [4, 4, 3],
        [5, 4, 3],
      ],
      roads: [
        [2, 4],
        [6, 4],
      ],
    });
    panel.setMode('tunnel');
    const tunnelGhost = panel.setRoadGhost(hill, tile(2, 4), tile(6, 4));
    expect(tunnelGhost?.ok).toBe(true);
    expect(tunnelGhost?.mode).toBe('tunnel');
    expect(tunnelGhost?.cost).toBeGreaterThan(0);
    expect(tunnelGhost?.label).toContain('Tunnel ready');

    // Ramp mode needs a height change; flat span is rejected before commit.
    panel.setMode('ramp');
    const flatRamp = panel.setRoadGhost(makeState(), tile(0, 4), tile(2, 4));
    expect(flatRamp?.ok).toBe(false);
    expect(flatRamp?.error).toBeTruthy();
    const rampState = makeState({ heights: [[2, 4, 2]] });
    const slope = panel.setRoadGhost(rampState, tile(0, 4), tile(2, 4));
    expect(slope?.ok).toBe(true);
    expect(slope?.mode).toBe('ramp');
  });

  test('commitRoad calls real road actions for valid spans and refuses invalid spans', () => {
    const state = makeState();
    const calls: string[] = [];
    const actions: RoadToolActions = {
      buildRoadLine(from, to) {
        calls.push(`road:${from.x},${from.y}->${to.x},${to.y}`);
        return { ok: true };
      },
      buildBridge() {
        return { ok: true };
      },
      buildTunnel() {
        return { ok: true };
      },
    };
    const commits: Array<{ mode: string; cost: number }> = [];
    const panel = createBuildToolsPanel({
      onCommit: (event) => commits.push({ mode: event.mode, cost: event.cost }),
    });
    panel.mount(fakeEl() as unknown as HTMLElement);

    // No ghost yet: clear error, no action call.
    const none = panel.commitRoad(state, actions);
    expect(none.ok).toBe(false);
    expect(none.error).toContain('Set a road span first');
    expect(panel.getMessage()?.kind).toBe('error');

    panel.setRoadGhost(state, tile(0, 4), tile(2, 4));
    const built = panel.commitRoad(state, actions);
    expect(built.ok).toBe(true);
    expect(built.cost).toBe(3 * COSTS.roadPerTile);
    expect(calls).toEqual(['road:0,4->2,4']);
    expect(panel.getGhost()).toBeNull();
    expect(panel.getMessage()?.kind).toBe('info');
    expect(panel.getStatusText()).toContain('Built road');
    expect(commits).toEqual([{ mode: 'road', cost: 3 * COSTS.roadPerTile }]);

    // Bridge commit uses the buildBridge action.
    const bridgeCalls: string[] = [];
    const bridgeActions: RoadToolActions = {
      buildRoadLine() {
        return { ok: true };
      },
      buildBridge(from, to) {
        bridgeCalls.push(`bridge:${from.x},${from.y}->${to.x},${to.y}`);
        return { ok: true };
      },
      buildTunnel() {
        return { ok: true };
      },
    };
    panel.setMode('bridge');
    panel.setRoadGhost(bridgeState(), tile(2, 4), tile(6, 4));
    const builtBridge = panel.commitRoad(bridgeState(), bridgeActions);
    expect(builtBridge.ok).toBe(true);
    expect(bridgeCalls).toEqual(['bridge:2,4->6,4']);

    // Action errors surface as an error message.
    const failing: RoadToolActions = {
      buildRoadLine() {
        return { ok: false, error: 'No money for this road.' };
      },
    };
    panel.setMode('road');
    panel.setRoadGhost(state, tile(0, 4), tile(2, 4));
    const failed = panel.commitRoad(state, failing);
    expect(failed.ok).toBe(false);
    expect(panel.getMessage()?.kind).toBe('error');
    expect(panel.getMessage()?.text).toContain('No money');
    expect(panel.getStatusText()).toContain('No money');
  });

  test('terraform ghost shows cost and validity, and commit runs real raise lower level actions', () => {
    const host = makeHost(3, 1, 1000);
    const panel = createBuildToolsPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    panel.setMode('terraform');

    const raise = panel.setTerraformGhost(host, 1, 1);
    expect(raise?.mode).toBe('terraform');
    expect(raise?.ok).toBe(true);
    expect(raise?.action).toBe('raise');
    expect(raise?.cost).toBe(80);
    expect(raise?.label).toContain('Raise ready');
    expect(raise?.detail).toContain('1 → 2');
    expect(host.state.heights[1 * 3 + 1]).toBe(1);
    expect(host.state.money).toBe(1000);
    expect(panel.getStatusText()).toContain('Raise ready');

    const raised = panel.commitTerraform(host);
    expect(raised.ok).toBe(true);
    expect(raised.cost).toBe(80);
    expect(host.state.heights[1 * 3 + 1]).toBe(2);
    expect(host.state.money).toBe(920);
    expect(panel.getGhost()).toBeNull();
    expect(panel.getMessage()?.kind).toBe('info');
    expect(panel.getStatusText()).toContain('Raise done');

    panel.setTerraformAction('lower');
    const lower = panel.setTerraformGhost(host, 1, 1);
    expect(lower?.ok).toBe(true);
    expect(lower?.cost).toBe(60);
    const lowered = panel.commitTerraform(host);
    expect(lowered.ok).toBe(true);
    expect(host.state.heights[1 * 3 + 1]).toBe(1);
    expect(host.state.money).toBe(860);

    panel.setTerraformAction('level');
    expect(panel.setTargetHeight(3)).toBe(true);
    const level = panel.setTerraformGhost(host, 1, 1);
    expect(level?.ok).toBe(true);
    expect(level?.action).toBe('level');
    expect(level?.cost).toBeGreaterThan(0);
    expect(level?.detail).toContain('1 → 3');
    const leveled = panel.commitTerraform(host);
    expect(leveled.ok).toBe(true);
    expect(host.state.heights[1 * 3 + 1]).toBe(3);
    expect(host.state.money).toBeLessThan(860);

    // Top height cannot be raised: invalid ghost with reason, commit makes no change.
    const topHost = makeHost(3, 6, 1000);
    panel.setTerraformAction('raise');
    const invalid = panel.setTerraformGhost(topHost, 0, 0);
    expect(invalid?.ok).toBe(false);
    expect(invalid?.error).toBeTruthy();
    const status = find(root, (el) => el.dataset.role === 'status') as FakeElement;
    expect(status.dataset.state).toBe('invalid');
    const beforeMoney = topHost.state.money;
    const refused = panel.commitTerraform(topHost);
    expect(refused.ok).toBe(false);
    expect(topHost.state.money).toBe(beforeMoney);
    expect(topHost.state.heights[0]).toBe(6);
    expect(panel.getMessage()?.kind).toBe('error');
  });

  test('terraform ghost warns when roads will be removed and commit reports the removal', () => {
    const host = makeHost(3, 1, 1000);
    host.state.roads[1 * 3 + 1] = true;
    const events: Array<{ removed: number; effect?: string }> = [];
    const panel = createBuildToolsPanel({
      onCommit: (event) => events.push({ removed: event.removedRoads.length, effect: event.roadEffect }),
    });
    panel.mount(fakeEl() as unknown as HTMLElement);
    panel.setMode('terraform');
    panel.setTerraformAction('raise');
    // Raising the road tile keeps the road valid, but leveling it down to water removes it.
    const keep = panel.setTerraformGhost(host, 1, 1);
    expect(keep?.ok).toBe(true);
    expect(keep?.terraform?.roadEffect).toBe('kept');
    panel.setTerraformAction('level');
    panel.setTargetHeight(0);
    const remove = panel.setTerraformGhost(host, 1, 1);
    expect(remove?.ok).toBe(true);
    expect(remove?.terraform?.roadEffect).toBe('removed');
    expect(remove?.tiles).toEqual([tile(1, 1)]);
    expect(remove?.detail).toContain('road tile');
    const result = panel.commitTerraform(host);
    expect(result.ok).toBe(true);
    expect(host.state.roads[1 * 3 + 1]).toBe(false);
    expect(events).toEqual([{ removed: 1, effect: 'removed' }]);
    expect(panel.getStatusText()).toContain('Removed 1 road tile');
  });

  test('unmount clears the DOM and CSS has the panel classes', () => {
    const panel = createBuildToolsPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    expect(root.children.length).toBe(1);
    panel.unmount();
    expect(root.children.length).toBe(0);
    const css = read('../../src/ui/panels/buildTools.css');
    for (const cls of [
      '.build-tools',
      '.build-tool-modes',
      '.build-tool-btn',
      '.terraform-options',
      '.terraform-action-btn',
      '.terraform-target',
      '.build-tool-status',
      '.build-tool-detail',
    ]) {
      expect(css).toContain(cls);
    }
    expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);
  });

  test('road helper preview stays consistent with ghost data', () => {
    const state = makeState();
    const preview = previewRoadTool(state, 'road', tile(0, 0), tile(1, 1));
    const panel = createBuildToolsPanel();
    panel.mount(fakeEl() as unknown as HTMLElement);
    const ghost = panel.setRoadGhost(state, tile(0, 0), tile(1, 1));
    expect(ghost?.ok).toBe(preview.ok);
    expect(ghost?.cost).toBe(preview.cost ?? 0);
    expect(ghost?.tiles).toEqual(preview.tiles ?? []);
  });
});
