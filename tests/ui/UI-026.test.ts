import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getOrientation } from '../../src/data/orientation';
import { buyVehicle } from '../../src/sim/fleet/actions';
import type { VehicleState } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';
import {
  SelectionController,
  resolveSelectionAt,
  type SelectionHost,
} from '../../src/ui/panels/selection';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');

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
}

class FakeElement {
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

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

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(31);
  const size = sim.state.mapSize;
  sim.state.money = 50_000_000;
  sim.state.nextId = Math.max(sim.state.nextId, 5000);
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  sim.state.depots.push({ id: 1, tile: { x: 10, y: 10 }, orientation: 1 });
  const entry = getOrientation(1);
  sim.state.roads[(10 + entry.dy) * size + (10 + entry.dx)] = true;
  return sim;
}

function addTruck(sim: Simulation): VehicleState {
  const result = buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 });
  expect(result.ok).toBe(true);
  const vehicles = sim.state.vehicles;
  return vehicles[vehicles.length - 1] as VehicleState;
}

interface SelectionLog {
  vehicles: Array<number | null>;
  notes: string[];
}

function makeSelection(
  sim: Simulation,
  options: { pickVehicle?: SelectionHost['pickVehicle'] } = {},
): {
  selection: SelectionController;
  root: FakeElement;
  log: SelectionLog;
} {
  const log: SelectionLog = { vehicles: [], notes: [] };
  const selection = new SelectionController({
    sim,
    pickVehicle: options.pickVehicle,
    onVehicleSelected: (vehicleId) => log.vehicles.push(vehicleId),
  });
  const root = fakeEl('section');
  root.className = 'panel selection-info hidden';
  selection.attach(root as unknown as HTMLElement);
  return { selection, root, log };
}

function findEmptyTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.state.mapSize; y++) {
    for (let x = 0; x < sim.state.mapSize; x++) {
      if (!sim.inBounds(x, y)) continue;
      if (sim.industryAt(x, y)) continue;
      if (sim.townBuildingAt(x, y)) continue;
      return { x, y };
    }
  }
  throw new Error('No empty tile found');
}

describe('UI-026 click selection resolution', () => {
  test('resolves industry and town tiles, vehicles and empty space', () => {
    const sim = makeSim();
    const industry = sim.state.industries[0];
    const town = sim.state.towns[0];
    expect(industry).toBeDefined();
    expect(town).toBeDefined();
    if (!industry || !town) return;
    const industryTile = industry.tiles[0] ?? industry.tile;
    const townTile = town.buildings[0]?.tile ?? town.tile;
    const vehicle = addTruck(sim);

    expect(resolveSelectionAt(sim, industryTile)).toEqual({ kind: 'industry', id: industry.id });
    expect(resolveSelectionAt(sim, townTile)).toEqual({ kind: 'town', id: town.id });
    expect(resolveSelectionAt(sim, findEmptyTile(sim))).toBeNull();
    expect(resolveSelectionAt(sim, null)).toBeNull();
    expect(resolveSelectionAt(sim, null, vehicle.id)).toEqual({ kind: 'vehicle', id: vehicle.id });
    expect(resolveSelectionAt(sim, industryTile, vehicle.id)).toEqual({
      kind: 'vehicle',
      id: vehicle.id,
    });
    // A stale vehicle id falls back to the tile under the click.
    expect(resolveSelectionAt(sim, industryTile, 999999)).toEqual({
      kind: 'industry',
      id: industry.id,
    });
    expect(resolveSelectionAt(sim, { x: -5, y: -5 })).toBeNull();
  });
});

describe('UI-026 selection info panels', () => {
  test('clicking a town, industry or vehicle opens its live info panel', () => {
    const sim = makeSim();
    const industry = sim.state.industries[0]!;
    const town = sim.state.towns[0]!;
    const industryTile = industry.tiles[0] ?? industry.tile;
    const townTile = town.buildings[0]?.tile ?? town.tile;
    const vehicle = addTruck(sim);
    const { selection, root, log } = makeSelection(sim, { pickVehicle: () => null });
    expect(selection.isOpen()).toBe(false);
    expect(root.classList.contains('hidden')).toBe(true);

    // Town click.
    expect(selection.handleClick(townTile, 100, 100)).toEqual({ kind: 'town', id: town.id });
    expect(selection.getCurrent()).toEqual({ kind: 'town', id: town.id });
    expect(selection.isOpen()).toBe(true);
    expect(root.classList.contains('hidden')).toBe(false);
    expect(selection.townPanel.getView()?.townId).toBe(town.id);
    expect(selection.townPanel.getView()?.name).toBe(town.name);
    expect(selection.industryPanel.getView()).toBeNull();
    expect(selection.vehiclePanel.getView()).toBeNull();
    expect(selection.townPanel.getMessage()).toBeNull();
    const text = allText(root);
    expect(text).toContain(town.name);
    expect(text).toContain('Town demand');
    expect(log.vehicles).toEqual([]);

    // Industry click switches to the industry panel.
    expect(selection.handleClick(industryTile, 200, 120)).toEqual({
      kind: 'industry',
      id: industry.id,
    });
    expect(selection.getCurrent()).toEqual({ kind: 'industry', id: industry.id });
    expect(selection.townPanel.getView()).toBeNull();
    expect(selection.industryPanel.getView()?.industryId).toBe(industry.id);
    expect(selection.vehiclePanel.getView()).toBeNull();
    expect(selection.industryPanel.getMessage()).toBeNull();
    const industryText = allText(root);
    expect(industryText).toContain(selection.industryPanel.getView()?.typeName ?? '');
    expect(industryText).not.toContain('Town demand');

    // Vehicle click switches to the vehicle panel and marks the vehicle on the map.
    const withVehicle = makeSelection(sim, { pickVehicle: () => vehicle.id });
    expect(withVehicle.selection.handleClick(null, 50, 60)).toEqual({
      kind: 'vehicle',
      id: vehicle.id,
    });
    expect(withVehicle.selection.getCurrent()).toEqual({ kind: 'vehicle', id: vehicle.id });
    expect(withVehicle.selection.vehiclePanel.getView()?.vehicleId).toBe(vehicle.id);
    expect(withVehicle.selection.vehiclePanel.getView()?.name).toBe(vehicle.name);
    expect(withVehicle.selection.vehiclePanel.getMessage()).toBeNull();
    expect(withVehicle.log.vehicles).toEqual([vehicle.id]);
    expect(allText(withVehicle.root)).toContain(vehicle.name);
  });

  test('clicking empty space or pressing Escape closes the open info panel', () => {
    const sim = makeSim();
    const town = sim.state.towns[0]!;
    const townTile = town.buildings[0]?.tile ?? town.tile;
    const empty = findEmptyTile(sim);
    const vehicle = addTruck(sim);
    const { selection, root, log } = makeSelection(sim, { pickVehicle: () => null });

    selection.handleClick(townTile, 10, 10);
    expect(selection.isOpen()).toBe(true);
    expect(selection.handleClick(empty, 10, 10)).toBeNull();
    expect(selection.isOpen()).toBe(false);
    expect(selection.getCurrent()).toBeNull();
    expect(root.classList.contains('hidden')).toBe(true);
    expect(selection.townPanel.getView()).toBeNull();

    // Empty space with no tile (sky click) closes too.
    selection.selectIndustry(sim.state.industries[0]!.id);
    expect(selection.isOpen()).toBe(true);
    expect(selection.handleClick(null, 0, 0)).toBeNull();
    expect(selection.isOpen()).toBe(false);

    // Escape closes a vehicle panel and clears the map selection marker.
    const withVehicle = makeSelection(sim, { pickVehicle: () => vehicle.id });
    withVehicle.selection.handleClick(null, 5, 5);
    expect(withVehicle.selection.isOpen()).toBe(true);
    expect(withVehicle.log.vehicles).toEqual([vehicle.id]);
    expect(withVehicle.selection.dismiss()).toBe(true);
    expect(withVehicle.selection.isOpen()).toBe(false);
    expect(withVehicle.selection.getCurrent()).toBeNull();
    expect(withVehicle.selection.vehiclePanel.getView()).toBeNull();
    expect(withVehicle.log.vehicles).toEqual([vehicle.id, null]);
    expect(withVehicle.selection.dismiss()).toBe(false);
    expect(withVehicle.root.classList.contains('hidden')).toBe(true);
    expect(log.vehicles).toEqual([]);
  });

  test('picks a vehicle on the clicked tile without a renderer callback', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const { selection, log } = makeSelection(sim);
    expect(selection.handleClick(vehicle.tile, 0, 0)).toEqual({ kind: 'vehicle', id: vehicle.id });
    expect(selection.vehiclePanel.getView()?.vehicleId).toBe(vehicle.id);
    expect(log.vehicles).toEqual([vehicle.id]);
    expect(selection.selectVehicle(999999)).toBe(false);
    expect(selection.getCurrent()).toEqual({ kind: 'vehicle', id: vehicle.id });
    expect(selection.selectTown(999999)).toBe(false);
    expect(selection.selectIndustry(999999)).toBe(false);
  });
});

describe('UI-026 selection reads state only', () => {
  test('panels read simulation state and never write it', () => {
    const sim = makeSim();
    const town = sim.state.towns[0]!;
    const industry = sim.state.industries[0]!;
    const vehicle = addTruck(sim);
    const before = JSON.stringify(sim.state);
    let picked = town.buildings[0]?.tile ?? town.tile;
    const { selection } = makeSelection(sim, {
      pickVehicle: (_tile, x) => (x === 7 ? vehicle.id : null),
    });
    selection.handleClick(town.buildings[0]?.tile ?? town.tile, 1, 1);
    selection.refresh();
    selection.refreshIfChanged();
    selection.handleClick(industry.tiles[0] ?? industry.tile, 2, 2);
    selection.refresh();
    selection.refreshIfChanged();
    selection.handleClick(picked, 7, 7);
    selection.refresh();
    selection.refreshIfChanged();
    selection.dismiss();
    selection.reset();
    expect(JSON.stringify(sim.state)).toBe(before);
  });

  test('refreshes the open panel once per simulation tick', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const { selection } = makeSelection(sim, { pickVehicle: () => vehicle.id });
    selection.handleClick(null, 3, 3);
    expect(selection.vehiclePanel.getView()?.vehicleId).toBe(vehicle.id);
    vehicle.name = 'Renamed truck';
    selection.refreshIfChanged();
    expect(selection.vehiclePanel.getView()?.name).not.toBe('Renamed truck');
    sim.state.tickInDay += 1;
    selection.refreshIfChanged();
    expect(selection.vehiclePanel.getView()?.name).toBe('Renamed truck');
  });

  test('reset closes the panel and clears the vehicle marker', () => {
    const sim = makeSim();
    const vehicle = addTruck(sim);
    const { selection, root, log } = makeSelection(sim, { pickVehicle: () => vehicle.id });
    selection.handleClick(null, 0, 0);
    expect(selection.isOpen()).toBe(true);
    selection.reset();
    expect(selection.isOpen()).toBe(false);
    expect(selection.getCurrent()).toBeNull();
    expect(selection.vehiclePanel.getView()).toBeNull();
    expect(root.classList.contains('hidden')).toBe(true);
    expect(log.vehicles).toEqual([vehicle.id, null]);
    // Reset with no selection does not announce a vehicle change.
    selection.reset();
    expect(log.vehicles).toEqual([vehicle.id, null]);
  });
});

describe('UI-026 main HUD wiring', () => {
  test('main wires click selection, Escape, live refresh and reset', () => {
    const main = readMainWithWiring();
    expect(main).toMatch(/import \{ SelectionController \} from '(?:\.\.\/\.\.\/|\.\/)ui\/panels\/selection'/);
    expect(main).toContain('selection = new SelectionController({');
    expect(main).toContain('pickVehicle: (_tile, clientX, clientY) => pickVehicleAt(clientX, clientY)');
    expect(main).toContain('onVehicleSelected: (vehicleId) => renderer.setSelectedVehicle(vehicleId)');
    expect(main).toContain("selectionRoot.id = 'selection-info-root'");
    expect(main).toContain('selection.attach(selectionRoot)');
    expect(main).toContain("if (tool === 'view') {\n    selection?.handleClick(tile, event.clientX, event.clientY);\n  }");
    expect(main).toContain('if (selection?.isOpen()) {');
    expect(main).toContain('selection?.refreshIfChanged();');
    expect(main).toContain('selection?.reset();');
    expect(main).toContain('function pickVehicleAt(clientX: number, clientY: number): number | null');
    const source = read('../../src/ui/panels/selection.ts');
    expect(source).toContain('export function resolveSelectionAt');
    expect(source).toContain('class SelectionController');
    expect(source).toContain('buildTownInfoView'.replace('buildTownInfoView', 'TownInfoPanel'));
    expect(source).toContain('IndustryInfoPanel');
    expect(source).toContain('VehicleInfoPanel');
  });
});
