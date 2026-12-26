import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mountOverviewMap, mountOverviewPanel } from '../../src/app/wiring/hudPanels';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import type { LiveViewController } from '../../src/render/liveView';
import type { Renderer } from '../../src/render/renderer';
import { Simulation } from '../../src/sim/simulation';

// UI-082 live Overview behaviour: the UI-063 minimap and map mode row mounted in the live HUD.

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

class FakeContext2D {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 0;
  clearRect(): void {}
  fillRect(): void {}
  strokeRect(): void {}
  beginPath(): void {}
  arc(): void {}
  fill(): void {}
  stroke(): void {}
  save(): void {}
  restore(): void {}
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
  width = 0;
  height = 0;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList(this);
  readonly ctx = new FakeContext2D();

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  getContext(kind: string): FakeContext2D | null {
    return this.tagName === 'CANVAS' && kind === '2d' ? this.ctx : null;
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.width || 0, height: this.height || 0 };
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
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
  click(event: Record<string, unknown> = {}): void {
    const payload = { type: 'click', target: this, ...event };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'click') listener.fn(payload);
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: new FakeDocument(),
  });
});

afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
});

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function nodes(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = [];
  walk(root, (el) => {
    if (predicate(el)) found.push(el);
  });
  return found;
}

function newRoot(): FakeElement {
  return new FakeDocument().createElement('DIV');
}

class FakeRig {
  readonly targets: Array<{ x: number; z: number }> = [];
  setTarget(x: number, z: number): void {
    this.targets.push({ x, z });
  }
}

class FakeRenderer {
  readonly rig = new FakeRig();
}

class FakeLiveView {
  mode: 'none' | 'routes' | 'flow' | 'catchment' | 'all' = 'none';
  stopFollowCalls = 0;
  readonly overlayCalls: string[] = [];

  stopFollow(): void {
    this.stopFollowCalls += 1;
  }
  setOverlayMode(mode: 'none' | 'routes' | 'flow' | 'catchment' | 'all'): string {
    this.mode = mode;
    this.overlayCalls.push(mode);
    return mode;
  }
}

// Mimics LiveViewController.mountPanel: every overlay/camera action replaces the children of
// the root it was mounted into, which must not touch the overview map hosts.
class FakeLiveViewPanel extends FakeLiveView {
  private panelRoot: FakeElement | null = null;

  mountPanel(root: FakeElement): void {
    this.panelRoot = root;
    this.renderPanel();
  }
  private renderPanel(): void {
    const root = this.panelRoot;
    if (!root) return;
    root.replaceChildren();
    const flow = new FakeDocument().createElement('button') as FakeElement;
    flow.className = 'live-view-button';
    flow.dataset.liveAction = 'overlay:flow';
    flow.textContent = 'Flow';
    flow.addEventListener('click', () => {
      this.setOverlayMode('flow');
      this.renderPanel();
    });
    root.append(flow);
    const labels = new FakeDocument().createElement('p') as FakeElement;
    labels.textContent = `Overlay ${this.mode}`;
    root.append(labels);
  }
}

function overviewSim(seed = 51): Simulation {
  const sim = Simulation.newGame(seed);
  const size = sim.state.mapSize;
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  for (const [x, y] of [
    [2, 3],
    [4, 5],
  ] as Array<[number, number]>) {
    sim.state.roads[y * size + x] = true;
  }
  sim.state.towns = [];
  sim.state.industries = [];
  return sim;
}

interface Harness {
  sim: Simulation;
  renderer: FakeRenderer;
  liveView: FakeLiveView;
  root: FakeElement;
  handle: ReturnType<typeof mountOverviewMap>;
}

function mountHarness(liveView: FakeLiveView | null = new FakeLiveView()): Harness {
  const sim = overviewSim();
  const renderer = new FakeRenderer();
  const root = newRoot();
  const handle = mountOverviewMap(root as unknown as HTMLElement, {
    sim,
    renderer: renderer as unknown as Renderer,
    getLiveView: () => liveView as unknown as LiveViewController | null,
  });
  return { sim, renderer, liveView: liveView as FakeLiveView, root, handle };
}

function modeButtons(root: FakeElement): FakeElement[] {
  return nodes(root, (el) => el.classList.contains('map-mode-btn'));
}

function modeLabel(root: FakeElement): string {
  return nodes(root, (el) => el.classList.contains('map-mode-current'))[0]?.textContent ?? '';
}

function roadLegend(root: FakeElement): FakeElement | undefined {
  return nodes(root, (el) => el.classList.contains('minimap-legend-item') && el.dataset.layer === 'roads')[0];
}

describe('UI-082 live Overview minimap and map mode row', () => {
  test('mounts the minimap and the Normal, Flow, Catchment and Route mode row', () => {
    const { root } = mountHarness();
    expect(nodes(root, (el) => el.classList.contains('minimap-panel')).length).toBe(1);
    const canvas = nodes(root, (el) => el.classList.contains('minimap-canvas'))[0];
    expect(canvas?.tagName).toBe('CANVAS');
    expect(canvas?.width).toBe(160);
    expect(canvas?.height).toBe(160);

    const buttons = modeButtons(root);
    expect(buttons.map((button) => button.dataset.mapMode)).toEqual([
      'normal',
      'flow',
      'catchment',
      'route',
    ]);
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Normal',
      'Flow',
      'Catchment',
      'Route',
    ]);
    expect(modeLabel(root)).toBe('Current mode: Normal');
    expect(buttons[0]?.classList.contains('active')).toBe(true);
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(roadLegend(root)?.dataset.count).toBe('2');
    expect(roadLegend(root)?.textContent).toBe('Roads: 2');
    const summary = nodes(root, (el) => el.classList.contains('map-mode-network-summary'))[0];
    expect(summary?.textContent).toBe('Rail routes 0 · Water routes 0 · Air routes 0 · Hubs 0');
  });

  test('clicking the minimap stops follow and pans the camera to the clicked tile', () => {
    const { sim, renderer, liveView, root } = mountHarness();
    const size = sim.state.mapSize;
    const canvas = nodes(root, (el) => el.classList.contains('minimap-canvas'))[0] as FakeElement;

    const x1 = Math.floor((80 / 160) * size);
    const y1 = Math.floor((40 / 160) * size);
    canvas.click({ offsetX: 80, offsetY: 40 });
    expect(renderer.rig.targets).toEqual([
      { x: tileCenterX(x1, size), z: tileCenterZ(y1, size) },
    ]);
    expect(liveView.stopFollowCalls).toBe(1);

    // A click near the bottom-right corner maps to the last tile inside the map bounds.
    canvas.click({ offsetX: 159, offsetY: 159 });
    expect(renderer.rig.targets).toEqual([
      { x: tileCenterX(x1, size), z: tileCenterZ(y1, size) },
      { x: tileCenterX(size - 1, size), z: tileCenterZ(size - 1, size) },
    ]);
    expect(liveView.stopFollowCalls).toBe(2);
  });

  test('minimap pan still works before the live view is ready', () => {
    const sim = overviewSim();
    const renderer = new FakeRenderer();
    const root = newRoot();
    mountOverviewMap(root as unknown as HTMLElement, {
      sim,
      renderer: renderer as unknown as Renderer,
      getLiveView: () => null,
    });
    const size = sim.state.mapSize;
    const canvas = nodes(root, (el) => el.classList.contains('minimap-canvas'))[0] as FakeElement;
    canvas.click({ offsetX: 0, offsetY: 0 });
    expect(renderer.rig.targets).toEqual([{ x: tileCenterX(0, size), z: tileCenterZ(0, size) }]);
  });

  test('mode buttons set the live overlay and the row follows external overlay changes', () => {
    const { liveView, root, handle } = mountHarness();
    const buttons = modeButtons(root);
    const routeButton = buttons[3] as FakeElement;
    routeButton.click();
    expect(liveView.overlayCalls).toEqual(['routes']);
    expect(liveView.mode).toBe('routes');
    expect(modeLabel(root)).toBe('Current mode: Route');
    expect(routeButton.classList.contains('active')).toBe(true);
    expect(routeButton.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1]?.classList.contains('active')).toBe(false);

    const flowButton = buttons[1] as FakeElement;
    flowButton.click();
    expect(liveView.overlayCalls).toEqual(['routes', 'flow']);
    expect(liveView.mode).toBe('flow');
    expect(modeLabel(root)).toBe('Current mode: Flow');
    expect(flowButton.classList.contains('active')).toBe(true);

    // The U overlay cycle changes the live view mode elsewhere; the next refresh syncs the row
    // without calling setOverlayMode again.
    liveView.mode = 'catchment';
    handle.refresh();
    expect(modeLabel(root)).toBe('Current mode: Catchment');
    expect(buttons[2]?.classList.contains('active')).toBe(true);
    expect(flowButton.classList.contains('active')).toBe(false);
    expect(liveView.overlayCalls).toEqual(['routes', 'flow']);

    // The live 'all' overlay maps to the Route mode; 'none' maps back to Normal.
    liveView.mode = 'all';
    handle.refresh();
    expect(modeLabel(root)).toBe('Current mode: Route');
    expect(routeButton.classList.contains('active')).toBe(true);
    liveView.mode = 'none';
    handle.refresh();
    expect(modeLabel(root)).toBe('Current mode: Normal');
    expect(buttons[0]?.classList.contains('active')).toBe(true);

    // Clicking Catchment drives the live overlay again.
    buttons[2]?.click();
    expect(liveView.overlayCalls).toEqual(['routes', 'flow', 'catchment']);
    expect(liveView.mode).toBe('catchment');
  });

  test('refresh updates the minimap and network summary from the live simulation', () => {
    const { sim, root, handle } = mountHarness();
    const size = sim.state.mapSize;
    sim.state.roads[6 * size + 7] = true;
    handle.refresh();
    expect(roadLegend(root)?.dataset.count).toBe('3');
    expect(roadLegend(root)?.textContent).toBe('Roads: 3');
    expect(modeButtons(root).length).toBe(4);
    expect(modeLabel(root)).toBe('Current mode: Normal');
  });

  test('unmount removes the minimap and mode row and stops minimap clicks', () => {
    const { renderer, root, handle } = mountHarness();
    const canvas = nodes(root, (el) => el.classList.contains('minimap-canvas'))[0] as FakeElement;
    handle.unmount();
    expect(root.children.length).toBe(0);
    canvas.click({ offsetX: 80, offsetY: 40 });
    expect(renderer.rig.targets.length).toBe(0);
  });
});

describe('UI-082 live Overview panel hosts', () => {
  test('a live view re-render keeps the minimap and mode row mounted and the row syncs', () => {
    const sim = overviewSim();
    const renderer = new FakeRenderer();
    const liveView = new FakeLiveViewPanel();
    const body = newRoot();
    const handle = mountOverviewPanel(body as unknown as HTMLElement, {
      sim,
      renderer: renderer as unknown as Renderer,
      getLiveView: () => liveView as unknown as LiveViewController,
    });

    // The live view controls and the overview map live in sibling hosts.
    expect(body.children.map((child) => child.className)).toEqual([
      'live-view-host',
      'overview-map-host',
    ]);
    const liveViewHost = body.children[0] as FakeElement;
    const overviewHost = body.children[1] as FakeElement;
    expect(nodes(liveViewHost, (el) => el.classList.contains('live-view-button')).length).toBe(1);
    expect(nodes(overviewHost, (el) => el.classList.contains('minimap-canvas')).length).toBe(1);
    expect(modeButtons(overviewHost).length).toBe(4);

    // Clicking a live view overlay button re-renders its own host only.
    const liveFlow = nodes(liveViewHost, (el) => el.classList.contains('live-view-button'))[0] as FakeElement;
    liveFlow.click();
    expect(liveView.overlayCalls).toEqual(['flow']);
    expect(liveView.mode).toBe('flow');
    expect(nodes(liveViewHost, (el) => el.classList.contains('live-view-button')).length).toBe(1);
    expect(overviewHost.children.length).toBeGreaterThan(0);
    expect(nodes(overviewHost, (el) => el.classList.contains('minimap-canvas')).length).toBe(1);
    expect(modeButtons(overviewHost).length).toBe(4);
    expect(modeLabel(overviewHost)).toBe('Current mode: Normal');

    // The next frame refresh brings the mode row in step with the live overlay.
    handle.refresh();
    expect(modeLabel(overviewHost)).toBe('Current mode: Flow');
    expect(modeButtons(overviewHost)[1]?.classList.contains('active')).toBe(true);

    // Minimap clicks still pan the camera after the live view re-render.
    const size = sim.state.mapSize;
    const canvas = nodes(overviewHost, (el) => el.classList.contains('minimap-canvas'))[0] as FakeElement;
    canvas.click({ offsetX: 80, offsetY: 40 });
    expect(renderer.rig.targets).toEqual([
      {
        x: tileCenterX(Math.floor((80 / 160) * size), size),
        z: tileCenterZ(Math.floor((40 / 160) * size), size),
      },
    ]);

    // Cleanup empties the overview host and leaves the live view host alone.
    handle.unmount();
    expect(overviewHost.children.length).toBe(0);
    expect(nodes(liveViewHost, (el) => el.classList.contains('live-view-button')).length).toBe(1);
  });
});
