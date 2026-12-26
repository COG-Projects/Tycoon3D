import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';
import {
  MAP_MODES,
  MAP_MODE_CYCLE_KEY,
  MAP_MODE_INFO,
  MapModesPanel,
  OverlayModeController,
  createMapModesPanel,
  createOverlayModeController,
  isEditableMapModeTarget,
  isMapModeCycleKey,
  type MapMode,
  type MapOverlayMode,
} from '../../src/ui/panels/mapModes';
import {
  MinimapController,
  createMinimapController,
} from '../../src/ui/panels/minimap';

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
    return { left: 0, top: 0, width: this.width || 160, height: this.height || 160 };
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

class FakeKeyTarget {
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];

  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }
  // Returns true when the controller handled the key and called preventDefault.
  keydown(event: Record<string, unknown> = {}): boolean {
    let prevented = false;
    const payload = {
      type: 'keydown',
      target: null,
      preventDefault: () => {
        prevented = true;
      },
      ...event,
    };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'keydown') listener.fn(payload);
    }
    return prevented;
  }
}

function withFakeDocument<T>(fn: () => T): T {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: new FakeDocument(),
  });
  try {
    return fn();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete (globalThis as { document?: unknown }).document;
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

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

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

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function minimapSim(): Simulation {
  const sim = Simulation.newGame(51);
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

describe('UI-063 overlay mode controller', () => {
  test('renders the Normal, Flow, Catchment and Route mode row with a visible current-mode label', () => {
    withFakeDocument(() => {
      const controller = createOverlayModeController({ mode: 'normal' });
      expect(controller).toBeInstanceOf(OverlayModeController);
      expect(controller).toBeInstanceOf(MapModesPanel);
      expect(createMapModesPanel()).toBeInstanceOf(MapModesPanel);

      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);

      const buttons = nodes(root, (el) => el.classList.contains('map-mode-btn'));
      expect(buttons.map((button) => button.dataset.mapMode)).toEqual(['normal', 'flow', 'catchment', 'route']);
      expect(buttons.map((button) => button.textContent)).toEqual(['Normal', 'Flow', 'Catchment', 'Route']);
      for (const button of buttons) {
        const mode = button.dataset.mapMode as MapMode;
        expect(button.dataset.overlay).toBe(MAP_MODE_INFO[mode].overlay);
      }

      const row = nodes(root, (el) => el.classList.contains('map-mode-buttons'));
      expect(row.length).toBe(1);
      expect(row[0]?.getAttribute('role')).toBe('group');
      expect(row[0]?.getAttribute('aria-label')).toBe('Map mode');

      const labels = nodes(root, (el) => el.classList.contains('map-mode-current'));
      expect(labels.length).toBe(1);
      expect(labels[0]?.textContent).toBe('Current mode: Normal');
      expect(labels[0]?.dataset.mode).toBe('normal');
      expect(labels[0]?.dataset.overlay).toBe('none');
      expect(labels[0]?.getAttribute('aria-live')).toBe('polite');
      expect(allText(root)).toContain('Current mode: Normal');

      expect(MAP_MODES).toEqual(['normal', 'flow', 'catchment', 'route']);
      expect(MAP_MODE_CYCLE_KEY).toBe('KeyU');
      expect(buttons[0]?.classList.contains('active')).toBe(true);
      expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true');
      expect(buttons[1]?.getAttribute('aria-pressed')).toBe('false');

      controller.unmount();
      expect(root.children.length).toBe(0);
    });
  });

  test('mode row buttons and live overlay sync keep the current-mode label in step', () => {
    withFakeDocument(() => {
      const overlayCalls: MapOverlayMode[] = [];
      const modeCalls: Array<[MapMode, MapOverlayMode]> = [];
      const controller = createOverlayModeController({
        setOverlayMode: (overlay) => overlayCalls.push(overlay),
        onMode: (mode, overlay) => modeCalls.push([mode, overlay]),
      });
      expect(controller).toBeInstanceOf(OverlayModeController);
      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);
      controller.update(Simulation.newGame(53));
      expect(allText(root)).toContain('Current mode: Normal');
      expect(controller.getView()?.mode).toBe('normal');

      const routeButton = nodes(root, (el) => el.dataset.mapMode === 'route')[0] as FakeElement;
      routeButton.click();
      expect(controller.getMode()).toBe('route');
      expect(controller.getOverlayMode()).toBe('routes');
      expect(overlayCalls).toEqual(['routes']);
      expect(modeCalls).toEqual([['route', 'routes']]);
      expect(allText(root)).toContain('Current mode: Route');
      expect(nodes(root, (el) => el.classList.contains('map-mode-current'))[0]?.dataset.overlay).toBe('routes');
      expect(routeButton.classList.contains('active')).toBe(true);
      expect(routeButton.getAttribute('aria-pressed')).toBe('true');
      expect(controller.getView()?.overlay).toBe('routes');

      // Overlay changes made elsewhere (the live U hotkey) sync back without calling the host.
      expect(controller.syncFromOverlay('flow')).toBe('flow');
      expect(allText(root)).toContain('Current mode: Flow');
      expect(overlayCalls).toEqual(['routes']);
      expect(modeCalls).toEqual([['route', 'routes']]);

      controller.unmount();
      expect(root.children.length).toBe(0);
    });
  });

  test('the U cycle advances to the next overlay mode', () => {
    withFakeDocument(() => {
      const keyTarget = new FakeKeyTarget();
      const overlayCalls: MapOverlayMode[] = [];
      const controller = createOverlayModeController({
        keyTarget: keyTarget as unknown as EventTarget,
        setOverlayMode: (overlay) => overlayCalls.push(overlay),
      });
      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);
      const label = (): string | undefined =>
        nodes(root, (el) => el.classList.contains('map-mode-current'))[0]?.textContent;

      expect(controller.getMode()).toBe('normal');
      expect(controller.getOverlayMode()).toBe('none');
      expect(label()).toBe('Current mode: Normal');

      expect(keyTarget.keydown({ code: 'KeyU' })).toBe(true);
      expect(controller.getMode()).toBe('flow');
      expect(controller.getOverlayMode()).toBe('flow');
      expect(label()).toBe('Current mode: Flow');

      expect(keyTarget.keydown({ code: 'KeyU' })).toBe(true);
      expect(controller.getMode()).toBe('catchment');
      expect(controller.getOverlayMode()).toBe('catchment');
      expect(label()).toBe('Current mode: Catchment');

      expect(keyTarget.keydown({ code: 'KeyU' })).toBe(true);
      expect(controller.getMode()).toBe('route');
      expect(controller.getOverlayMode()).toBe('routes');
      expect(label()).toBe('Current mode: Route');

      expect(keyTarget.keydown({ code: 'KeyU' })).toBe(true);
      expect(controller.getMode()).toBe('normal');
      expect(controller.getOverlayMode()).toBe('none');
      expect(label()).toBe('Current mode: Normal');
      expect(overlayCalls).toEqual(['flow', 'catchment', 'routes', 'none']);

      // Other keys, modifier chords, key repeat and editable targets do not cycle.
      expect(keyTarget.keydown({ code: 'KeyR' })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', ctrlKey: true })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', metaKey: true })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', altKey: true })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', repeat: true })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', target: { tagName: 'INPUT' } })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', target: { tagName: 'textarea' } })).toBe(false);
      expect(keyTarget.keydown({ code: 'KeyU', target: { isContentEditable: true } })).toBe(false);
      expect(controller.getMode()).toBe('normal');
      expect(overlayCalls).toEqual(['flow', 'catchment', 'routes', 'none']);

      // A key event without a physical code falls back to the U character key.
      expect(keyTarget.keydown({ key: 'U' })).toBe(true);
      expect(controller.getMode()).toBe('flow');
      expect(keyTarget.keydown({ key: 'u' })).toBe(true);
      expect(controller.getMode()).toBe('catchment');

      // The same handler is callable without a DOM key binding.
      expect(controller.handleKey({ code: 'KeyU' })).toBe(true);
      expect(controller.getMode()).toBe('route');
      expect(controller.handleKey(null)).toBe(false);
      expect(controller.handleKey({ code: 'KeyU', ctrlKey: true })).toBe(false);
      expect(controller.handleKey({ code: 'KeyR', key: 'u' })).toBe(false);

      // Unmount removes the key listener so the U cycle stops.
      controller.unmount();
      expect(controller.getMode()).toBe('route');
      expect(keyTarget.keydown({ code: 'KeyU' })).toBe(false);
      expect(controller.getMode()).toBe('route');
    });
  });

  test('cycle key and editable target helpers are exposed', () => {
    expect(isMapModeCycleKey({ code: 'KeyU' })).toBe(true);
    expect(isMapModeCycleKey({ key: 'u' })).toBe(true);
    expect(isMapModeCycleKey({ key: 'U' })).toBe(true);
    expect(isMapModeCycleKey({ code: 'KeyR', key: 'u' })).toBe(false);
    expect(isMapModeCycleKey({ code: 'KeyR' })).toBe(false);
    expect(isEditableMapModeTarget({ tagName: 'input' })).toBe(true);
    expect(isEditableMapModeTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableMapModeTarget({ tagName: 'OPTION' })).toBe(true);
    expect(isEditableMapModeTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableMapModeTarget({ isContentEditable: true })).toBe(true);
    expect(isEditableMapModeTarget(null)).toBe(false);
    expect(isEditableMapModeTarget('input')).toBe(false);
  });
});

describe('UI-063 minimap camera pan callback', () => {
  test('clicking the minimap calls the camera pan callback with the clicked tile', () => {
    withFakeDocument(() => {
      const sim = minimapSim();
      const size = sim.state.mapSize;
      const pans: TileCoord[] = [];
      const navigations: TileCoord[] = [];
      const controller = createMinimapController({
        canvasSize: 160,
        onPan: (tile) => pans.push(tile),
        onNavigate: (tile) => navigations.push(tile),
      });
      expect(controller).toBeInstanceOf(MinimapController);
      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);
      controller.update({ sim });

      const canvas = controller.getCanvas() as unknown as FakeElement;
      expect(canvas).not.toBeNull();
      expect(canvas.width).toBe(160);
      expect(canvas.height).toBe(160);

      canvas.click({ offsetX: 80, offsetY: 40 });
      const expectedX = Math.floor((80 / 160) * size);
      const expectedY = Math.floor((40 / 160) * size);
      expect(pans).toEqual([{ x: expectedX, y: expectedY }]);
      expect(navigations).toEqual([{ x: expectedX, y: expectedY }]);

      // A click near the bottom-right corner maps inside the map bounds.
      canvas.click({ offsetX: 159, offsetY: 159 });
      expect(pans[1]).toEqual({ x: size - 1, y: size - 1 });

      // A click without pixel offsets falls back to the canvas client rect.
      canvas.click({ clientX: 80, clientY: 40 });
      expect(pans[2]).toEqual({ x: expectedX, y: expectedY });

      // Explicit navigation still calls both callbacks; out-of-range tiles are refused.
      expect(controller.navigateTo(5, 6)).toBe(true);
      expect(pans[3]).toEqual({ x: 5, y: 6 });
      expect(navigations[3]).toEqual({ x: 5, y: 6 });
      expect(controller.navigateTo(-1, 0)).toBe(false);
      expect(controller.navigateTo(0, size)).toBe(false);
      expect(controller.navigateTo(0.5, 1)).toBe(false);
      expect(pans.length).toBe(4);
      expect(navigations.length).toBe(4);

      controller.unmount();
      expect(root.children.length).toBe(0);
    });
  });

  test('the pan callback works alone for the Overview wiring', () => {
    withFakeDocument(() => {
      const sim = minimapSim();
      const size = sim.state.mapSize;
      const pans: TileCoord[] = [];
      const controller = createMinimapController({
        canvasSize: 100,
        onPan: (tile) => pans.push(tile),
      });
      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);
      controller.update({ sim, viewport: { center: { x: 4, y: 5 }, spanTiles: 20 } });
      expect(controller.getView()?.viewport).not.toBeNull();

      const canvas = controller.getCanvas() as unknown as FakeElement;
      canvas.click({ offsetX: 50, offsetY: 50 });
      expect(pans).toEqual([
        { x: Math.floor((50 / 100) * size), y: Math.floor((50 / 100) * size) },
      ]);

      controller.unmount();
      expect(root.children.length).toBe(0);
    });
  });

  test('CSS-scaled canvas clicks map through the bounding rect', () => {
    withFakeDocument(() => {
      const sim = minimapSim();
      const size = sim.state.mapSize;
      const pans: TileCoord[] = [];
      const navigations: TileCoord[] = [];
      const controller = createMinimapController({
        canvasSize: 160,
        onPan: (tile) => pans.push(tile),
        onNavigate: (tile) => navigations.push(tile),
      });
      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);
      controller.update({ sim });

      const canvas = controller.getCanvas() as unknown as FakeElement;
      expect(canvas.width).toBe(160);
      expect(canvas.height).toBe(160);
      // The Overview panel styles the 160 pixel canvas at 320 x 320 CSS px, offset from
      // the viewport corner. offsetX/offsetY (CSS pixels) would pick the wrong tile.
      canvas.getBoundingClientRect = () => ({ left: 20, top: 10, width: 320, height: 320 });

      const center = { x: Math.floor((80 / 160) * size), y: Math.floor((80 / 160) * size) };
      canvas.click({ clientX: 20 + 160, clientY: 10 + 160, offsetX: 160, offsetY: 160 });
      expect(pans).toEqual([center]);
      expect(navigations).toEqual([center]);

      const quarter = {
        x: Math.floor((40 / 160) * size),
        y: Math.floor((120 / 160) * size),
      };
      canvas.click({ clientX: 20 + 80, clientY: 10 + 240, offsetX: 40, offsetY: 120 });
      expect(pans).toEqual([center, quarter]);
      expect(navigations).toEqual([center, quarter]);

      // One callback pair per valid click.
      expect(pans.length).toBe(2);
      expect(navigations.length).toBe(2);

      controller.unmount();
      expect(root.children.length).toBe(0);
    });
  });

  test('offsetX and offsetY clicks still work when the bounding rect is missing or has no size', () => {
    withFakeDocument(() => {
      const sim = minimapSim();
      const size = sim.state.mapSize;
      const pans: TileCoord[] = [];
      const navigations: TileCoord[] = [];
      const controller = createMinimapController({
        canvasSize: 160,
        onPan: (tile) => pans.push(tile),
        onNavigate: (tile) => navigations.push(tile),
      });
      const root = fakeEl();
      controller.mount(root as unknown as HTMLElement);
      controller.update({ sim });

      const canvas = controller.getCanvas() as unknown as FakeElement;
      const expected = {
        x: Math.floor((80 / 160) * size),
        y: Math.floor((40 / 160) * size),
      };

      // A rect with no size (hidden canvas) keeps mapping offset pixels.
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
      canvas.click({ clientX: 5, clientY: 5, offsetX: 80, offsetY: 40 });
      expect(pans).toEqual([expected]);
      expect(navigations).toEqual([expected]);

      // A missing rect keeps mapping offset pixels too.
      canvas.getBoundingClientRect = () => null as unknown as DOMRect;
      canvas.click({ clientX: 5, clientY: 5, offsetX: 80, offsetY: 40 });
      expect(pans).toEqual([expected, expected]);
      expect(navigations).toEqual([expected, expected]);

      // A meaningful rect still works as the fallback when offset pixels are absent.
      canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 160, height: 160 });
      canvas.click({ clientX: 80, clientY: 40 });
      expect(pans).toEqual([expected, expected, expected]);
      expect(navigations).toEqual([expected, expected, expected]);

      // A click with no usable position does nothing.
      canvas.click({});
      expect(pans.length).toBe(3);
      expect(navigations.length).toBe(3);

      controller.unmount();
      expect(root.children.length).toBe(0);
    });
  });
});
