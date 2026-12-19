import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  MAP_GENERATORS,
  MAP_GENERATOR_IDS,
  getMapGenerator,
} from '../../src/data/maps/generators';
import {
  MAP_PICKER_CELL_KINDS,
  MAP_PICKER_CELL_LABELS,
  MAP_PICKER_DEFAULT_SEED,
  MAP_PICKER_GENERATORS,
  MAP_PICKER_MIN_TOWNS,
  MAP_PICKER_RULES,
  MAP_PICKER_SEED_MAX,
  MAP_PICKER_THUMBNAIL_SIZE,
  MAP_SIZE_CHOICES,
  buildMapPickerPreview,
  createDefaultMapPickerSelection,
  createRandomMapPickerSeed,
  formatMapPickerSeed,
  getMapGeneratorChoice,
  getMapSizeChoice,
  isMapSizeSetting,
  isValidPickerSeed,
  nextMapGeneratorId,
  nextMapSize,
  parseMapPickerSeedInput,
  sanitizeMapPickerSelection,
  seedRangeError,
  stepMapPickerSeed,
  validateMapPickerSelection,
} from '../../src/data/maps/picker';
import { MAP_SIZES, SETTINGS } from '../../src/data/settings';
import { previewMapGenerator } from '../../src/sim/world/generators';
import {
  MapPickerPanel,
  createMapPickerPanel,
  type MapPickerCallbacks,
  type MapPickerKeyEventLike,
  type MapPickerPreview,
  type MapPickerSelection,
} from '../../src/ui/panels/mapPicker';

// --- Minimal fake DOM (same shape as the other UI panel tests) ---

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

interface FakeEvent {
  type: string;
  target: FakeElement;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class FakeElement {
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  title = '';
  type = '';
  value = '';
  disabled = false;
  inputMode = '';
  autocomplete = '';
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly attributes = new Map<string, string>();
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  get parentElement(): FakeElement | null {
    return this.parent;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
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

  dispatch(type: string, init: { key?: string; code?: string; shiftKey?: boolean } = {}): FakeEvent {
    const event: FakeEvent = {
      type,
      target: this,
      key: init.key,
      code: init.code,
      shiftKey: init.shiftKey,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      if (event.propagationStopped) break;
      node = node.parent;
    }
    return event;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatch('click');
  }

  typeText(value: string): FakeEvent {
    this.value = value;
    return this.dispatch('input');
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

function all(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  return walk(root).filter(predicate);
}

function one(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement {
  const found = all(root, predicate)[0];
  if (!found) throw new Error('Expected element not found.');
  return found;
}

function byAction(root: FakeElement, action: string): FakeElement {
  return one(root, (el) => el.dataset.action === action);
}

function byRole(root: FakeElement, role: string): FakeElement {
  return one(root, (el) => el.dataset.role === role);
}

function makeRoot(): { el: FakeElement; root: HTMLElement } {
  const el = new FakeDocument().createElement('div');
  return { el, root: el as unknown as HTMLElement };
}

function makePanel(
  callbacks: MapPickerCallbacks = {},
  seedValue = 777,
): { el: FakeElement; root: HTMLElement; panel: MapPickerPanel } {
  const { el, root } = makeRoot();
  const panel = createMapPickerPanel(callbacks, { seedSource: () => seedValue });
  panel.mount(root);
  return { el, root, panel };
}

// --- Picker data tests ---

describe('WLD-004 map picker data', () => {
  test('choices cover generators, map sizes, defaults and rules', () => {
    expect(MAP_PICKER_GENERATORS).toBe(MAP_GENERATORS);
    expect(MAP_PICKER_GENERATORS.map((entry) => entry.id)).toEqual([...MAP_GENERATOR_IDS]);
    for (const generator of MAP_GENERATORS) {
      expect(getMapGeneratorChoice(generator.id)).toBe(generator);
      expect(getMapGeneratorChoice(generator.id)).toBe(getMapGenerator(generator.id));
    }
    expect(() => getMapGeneratorChoice('mountain')).toThrow(RangeError);
    expect(() => getMapGeneratorChoice(null)).toThrow('Unknown map generator');

    expect(MAP_SIZE_CHOICES).toHaveLength(MAP_SIZES.length);
    expect(MAP_SIZE_CHOICES.map((choice) => choice.mapSize)).toEqual([...MAP_SIZES]);
    expect(MAP_SIZE_CHOICES.map((choice) => choice.label)).toEqual(['128 × 128', '256 × 256']);
    for (const choice of MAP_SIZE_CHOICES) {
      expect(choice.description.length).toBeGreaterThan(0);
      expect(getMapSizeChoice(choice.mapSize)).toBe(choice);
      expect(Object.isFrozen(choice)).toBe(true);
    }
    expect(() => getMapSizeChoice(64)).toThrow(RangeError);
    expect(() => getMapSizeChoice('128')).toThrow('Unsupported map size');

    const defaults = createDefaultMapPickerSelection();
    expect(defaults).toEqual({ generatorId: 'lakes', mapSize: SETTINGS.mapSize, seed: 1 });
    expect(defaults.seed).toBe(MAP_PICKER_DEFAULT_SEED);
    expect(Object.isFrozen(defaults)).toBe(true);
    expect(createDefaultMapPickerSelection()).not.toBe(defaults);
    expect(createDefaultMapPickerSelection()).toEqual(defaults);

    expect(MAP_PICKER_RULES.version).toBe(1);
    expect(MAP_PICKER_RULES.defaultSeed).toBe(MAP_PICKER_DEFAULT_SEED);
    expect(MAP_PICKER_RULES.minSeed).toBe(0);
    expect(MAP_PICKER_RULES.maxSeed).toBe(MAP_PICKER_SEED_MAX);
    expect(MAP_PICKER_RULES.thumbnailSize).toBe(MAP_PICKER_THUMBNAIL_SIZE);
    expect(MAP_PICKER_THUMBNAIL_SIZE).toBe(16);
    expect(MAP_PICKER_MIN_TOWNS).toBe(4);
    expect(MAP_PICKER_SEED_MAX).toBe(4294967295);
    expect(MAP_PICKER_CELL_KINDS).toEqual(['water', 'lowland', 'hills']);
    expect(MAP_PICKER_CELL_LABELS).toEqual({ water: 'Water', lowland: 'Lowland', hills: 'Hills' });
    expect(Object.isFrozen(MAP_PICKER_RULES)).toBe(true);

    expect(isMapSizeSetting(128)).toBe(true);
    expect(isMapSizeSetting(256)).toBe(true);
    expect(isMapSizeSetting(64)).toBe(false);
    expect(isMapSizeSetting('128')).toBe(false);
    expect(isValidPickerSeed(0)).toBe(true);
    expect(isValidPickerSeed(MAP_PICKER_SEED_MAX)).toBe(true);
    expect(isValidPickerSeed(-1)).toBe(false);
    expect(isValidPickerSeed(MAP_PICKER_SEED_MAX + 1)).toBe(false);
    expect(isValidPickerSeed(1.5)).toBe(false);
    expect(isValidPickerSeed('1')).toBe(false);
    expect(isValidPickerSeed(Number.NaN)).toBe(false);
  });

  test('validateMapPickerSelection accepts complete selections and reports every bad field', () => {
    const validSelections: MapPickerSelection[] = [
      { generatorId: 'lakes', mapSize: 128, seed: 0 },
      { generatorId: 'valleys', mapSize: 256, seed: 2024 },
      { generatorId: 'islands', mapSize: 128, seed: MAP_PICKER_SEED_MAX },
    ];
    for (const selection of validSelections) {
      const result = validateMapPickerSelection(selection);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.selection).toEqual(selection);
      expect(Object.isFrozen(result.selection)).toBe(true);
    }

    for (const bad of [null, undefined, 'lakes', 42, []]) {
      const result = validateMapPickerSelection(bad);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.errors).toEqual(['Map picker selection must be an object.']);
    }

    const allBad = validateMapPickerSelection({ generatorId: 'mountain', mapSize: 64, seed: -1 });
    expect(allBad.ok).toBe(false);
    if (!allBad.ok) {
      expect(allBad.errors).toHaveLength(3);
      expect(allBad.errors[0]).toContain('lakes, valleys, islands');
      expect(allBad.errors[1]).toBe('Map size must be 128 or 256.');
      expect(allBad.errors[2]).toBe(seedRangeError());
      expect(Object.isFrozen(allBad.errors)).toBe(true);
    }

    for (const seed of [1.5, MAP_PICKER_SEED_MAX + 1, '5', Number.NaN, Infinity, null]) {
      const result = validateMapPickerSelection({ generatorId: 'lakes', mapSize: 128, seed });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.errors).toEqual([seedRangeError()]);
    }
    expect(seedRangeError()).toBe('Seed must be a whole number from 0 to 4294967295.');

    const badSize = validateMapPickerSelection({ generatorId: 'lakes', mapSize: 128.5, seed: 1 });
    expect(badSize.ok).toBe(false);
    if (!badSize.ok) expect(badSize.errors).toEqual(['Map size must be 128 or 256.']);
  });

  test('sanitizeMapPickerSelection and seed parsing accept safe input and fall back cleanly', () => {
    const defaults = createDefaultMapPickerSelection();
    for (const bad of [undefined, null, 'x', 7, []]) {
      expect(sanitizeMapPickerSelection(bad)).toEqual(defaults);
    }
    expect(sanitizeMapPickerSelection({ generatorId: 'valleys' })).toEqual({
      generatorId: 'valleys',
      mapSize: 128,
      seed: 1,
    });
    expect(sanitizeMapPickerSelection({ mapSize: 256, seed: ' 42 ' })).toEqual({
      generatorId: 'lakes',
      mapSize: 256,
      seed: 42,
    });
    expect(
      sanitizeMapPickerSelection({ generatorId: 'nope', mapSize: 64, seed: -5 }),
    ).toEqual(defaults);
    expect(
      sanitizeMapPickerSelection({ generatorId: 'islands', mapSize: 256, seed: MAP_PICKER_SEED_MAX }),
    ).toEqual({ generatorId: 'islands', mapSize: 256, seed: MAP_PICKER_SEED_MAX });
    expect(sanitizeMapPickerSelection({ seed: 'abc' }).seed).toBe(MAP_PICKER_DEFAULT_SEED);
    expect(Object.isFrozen(sanitizeMapPickerSelection({ generatorId: 'valleys' }))).toBe(true);

    const parsedOk: Array<[unknown, number]> = [
      [0, 0],
      [123, 123],
      [MAP_PICKER_SEED_MAX, MAP_PICKER_SEED_MAX],
      ['0', 0],
      [' 42 ', 42],
      ['0007', 7],
      ['4294967295', 4294967295],
    ];
    for (const [input, expected] of parsedOk) {
      const result = parseMapPickerSeedInput(input);
      expect(result.ok, `input ${String(input)}`).toBe(true);
      if (result.ok) expect(result.seed).toBe(expected);
    }

    const empty = parseMapPickerSeedInput('');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toBe('Seed is required.');
    const blank = parseMapPickerSeedInput('   ');
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error).toBe('Seed is required.');

    for (const bad of [
      'abc',
      '-1',
      '1.5',
      '1e3',
      '4294967296',
      '99999999999999999999',
      -1,
      1.5,
      MAP_PICKER_SEED_MAX + 1,
      Number.NaN,
      Infinity,
      null,
      undefined,
      {},
    ]) {
      const result = parseMapPickerSeedInput(bad);
      expect(result.ok, `input ${String(bad)}`).toBe(false);
      if (!result.ok) expect(result.error).toBe(seedRangeError());
    }

    expect(formatMapPickerSeed(42)).toBe('42');
    expect(formatMapPickerSeed(0)).toBe('0');
    expect(formatMapPickerSeed(MAP_PICKER_SEED_MAX)).toBe('4294967295');
    expect(formatMapPickerSeed(-1)).toBe('1');
    expect(formatMapPickerSeed(Number.NaN)).toBe('1');
  });

  test('stepping helpers wrap choices, clamp seeds and normalise random seed sources', () => {
    expect(nextMapGeneratorId('lakes')).toBe('valleys');
    expect(nextMapGeneratorId('valleys')).toBe('islands');
    expect(nextMapGeneratorId('islands')).toBe('lakes');
    expect(nextMapGeneratorId('lakes', -1)).toBe('islands');
    expect(nextMapGeneratorId('lakes', 2)).toBe('islands');
    expect(nextMapGeneratorId('valleys', 3)).toBe('valleys');
    expect(nextMapGeneratorId('valleys', 1.5)).toBe('islands');

    expect(nextMapSize(128)).toBe(256);
    expect(nextMapSize(256)).toBe(128);
    expect(nextMapSize(128, -1)).toBe(256);
    expect(nextMapSize(128, 2)).toBe(128);
    expect(nextMapSize(256, -2)).toBe(256);
    expect(nextMapSize(256, 0.5)).toBe(128);

    expect(stepMapPickerSeed(5, 1)).toBe(6);
    expect(stepMapPickerSeed(5, -10)).toBe(0);
    expect(stepMapPickerSeed(0, -1)).toBe(0);
    expect(stepMapPickerSeed(MAP_PICKER_SEED_MAX, 1)).toBe(MAP_PICKER_SEED_MAX);
    expect(stepMapPickerSeed(100, -10)).toBe(90);
    expect(stepMapPickerSeed(5, 1.5)).toBe(5);
    expect(stepMapPickerSeed(-5, 2)).toBe(3);
    expect(stepMapPickerSeed(0, MAP_PICKER_SEED_MAX)).toBe(MAP_PICKER_SEED_MAX);

    expect(createRandomMapPickerSeed(() => 123.9)).toBe(123);
    expect(createRandomMapPickerSeed(() => -1)).toBe(MAP_PICKER_SEED_MAX);
    expect(createRandomMapPickerSeed(() => Number.NaN)).toBe(0);
    expect(createRandomMapPickerSeed(() => Infinity)).toBe(0);
    expect(
      createRandomMapPickerSeed(() => {
        throw new Error('no clock');
      }),
    ).toBe(MAP_PICKER_DEFAULT_SEED);
    const fresh = createRandomMapPickerSeed();
    expect(Number.isInteger(fresh)).toBe(true);
    expect(fresh).toBeGreaterThanOrEqual(0);
    expect(fresh).toBeLessThanOrEqual(MAP_PICKER_SEED_MAX);
  });

  test('buildMapPickerPreview matches WLD-003 summaries and builds a 16 x 16 thumbnail', () => {
    const selections: MapPickerSelection[] = [
      { generatorId: 'lakes', mapSize: 128, seed: 1 },
      { generatorId: 'valleys', mapSize: 128, seed: 2024 },
      { generatorId: 'islands', mapSize: 256, seed: 2024 },
    ];
    for (const selection of selections) {
      const preview: MapPickerPreview = buildMapPickerPreview(selection);
      const raw = previewMapGenerator(selection.generatorId, selection.mapSize, selection.seed);
      const label = `${selection.generatorId} ${selection.mapSize} seed ${selection.seed}`;

      expect(preview.generatorId, label).toBe(selection.generatorId);
      expect(preview.generatorName, label).toBe(raw.generatorName);
      expect(preview.generatorDescription, label).toBe(raw.description);
      expect(preview.generatorFeature, label).toBe(raw.feature);
      expect(preview.mapSize, label).toBe(selection.mapSize);
      expect(preview.mapSizeLabel, label).toBe(`${selection.mapSize} × ${selection.mapSize}`);
      expect(preview.seed, label).toBe(selection.seed);
      expect(preview.tileCount, label).toBe(raw.tileCount);
      expect(preview.landTiles, label).toBe(raw.landTiles);
      expect(preview.waterTiles, label).toBe(raw.waterTiles);
      expect(preview.flatLandTiles, label).toBe(raw.flatLandTiles);
      expect(preview.hillTiles, label).toBe(raw.hillTiles);
      expect(preview.landPercent, label).toBe(Math.round(raw.landFraction * 100));
      expect(preview.waterPercent, label).toBe(Math.round(raw.waterFraction * 100));
      expect(preview.flatPercent, label).toBe(Math.round(raw.flatFraction * 100));
      expect(preview.hillPercent, label).toBe(Math.round(raw.hillFraction * 100));
      expect(preview.maxHeight, label).toBe(raw.maxHeight);
      expect(preview.lakeCount, label).toBe(raw.lakeCount);
      expect(preview.enclosedWaterTiles, label).toBe(raw.enclosedWaterTiles);
      expect(preview.industryCount, label).toBe(raw.industryCount);
      expect(preview.townCount, label).toBe(raw.townCount);
      expect(preview.townBuildingCount, label).toBe(raw.townBuildingCount);
      expect(preview.playable, label).toBe(true);
      expect(preview.summaryText, label).toBe(raw.summaryText);
      expect(preview.thumbnailSize, label).toBe(16);
      expect(preview.cells, label).toHaveLength(256);
      expect(preview.warnings, label).toEqual([]);
      expect(Object.isFrozen(preview), label).toBe(true);
      expect(Object.isFrozen(preview.cells), label).toBe(true);
      expect(Object.isFrozen(preview.cells[0]), label).toBe(true);

      let badCells = 0;
      let waterCells = 0;
      let lowlandCells = 0;
      let hillCells = 0;
      for (let gy = 0; gy < 16; gy++) {
        for (let gx = 0; gx < 16; gx++) {
          const cell = preview.cells[gy * 16 + gx]!;
          const height = raw.preview[gy * 16 + gx] ?? 0;
          const kind = height <= 0 ? 'water' : height === 1 ? 'lowland' : 'hills';
          if (cell.x !== gx || cell.y !== gy || cell.height !== height || cell.kind !== kind) {
            badCells += 1;
          }
          if (cell.kind === 'water') waterCells += 1;
          else if (cell.kind === 'lowland') lowlandCells += 1;
          else hillCells += 1;
        }
      }
      expect(badCells, label).toBe(0);
      expect(waterCells, label).toBeGreaterThan(0);
      expect(lowlandCells, label).toBeGreaterThan(0);
      expect(hillCells, label).toBeGreaterThan(0);
      expect(waterCells + lowlandCells + hillCells, label).toBe(256);

      const again = buildMapPickerPreview(selection);
      expect(again, label).toEqual(preview);
      expect(again).not.toBe(preview);
    }

    const first = buildMapPickerPreview({ generatorId: 'lakes', mapSize: 128, seed: 1 });
    const otherSeed = buildMapPickerPreview({ generatorId: 'lakes', mapSize: 128, seed: 2 });
    expect(otherSeed.seed).toBe(2);
    expect(otherSeed.cells).not.toEqual(first.cells);
    expect(otherSeed.summaryText).not.toBe(first.summaryText);

    expect(() => buildMapPickerPreview({ generatorId: 'lakes', mapSize: 128, seed: -1 })).toThrow(
      RangeError,
    );
    expect(() => buildMapPickerPreview({ generatorId: 'mountain', mapSize: 128, seed: 1 })).toThrow(
      'Invalid map picker selection',
    );
    expect(() => buildMapPickerPreview(null)).toThrow(RangeError);
  }, 30_000);
});

// --- Panel tests ---

describe('WLD-004 map picker panel', () => {
  test('mounts generator, size and seed controls with a live preview summary and thumbnail', () => {
    const { el, panel } = makePanel();

    const container = one(el, (node) => node.className === 'map-picker');
    expect(container.getAttribute('role')).toBe('dialog');
    expect(one(el, (node) => node.className === 'map-picker-title').textContent).toBe('New game');
    expect(one(el, (node) => node.className === 'map-picker-subtitle').textContent).toContain(
      'generator, map size and seed',
    );

    const generatorButtons = all(el, (node) => node.dataset.action === 'select-generator');
    expect(generatorButtons).toHaveLength(MAP_GENERATOR_IDS.length);
    expect(generatorButtons.map((node) => node.dataset.generatorId)).toEqual([...MAP_GENERATOR_IDS]);
    expect(generatorButtons.map((node) => node.textContent)).toEqual(
      MAP_GENERATORS.map((generator) => generator.name),
    );
    for (const button of generatorButtons) {
      const selected = button.dataset.generatorId === 'lakes';
      expect(button.classList.contains('selected')).toBe(selected);
      expect(button.getAttribute('aria-pressed')).toBe(String(selected));
      expect(button.type).toBe('button');
    }
    expect(one(el, (node) => node.className === 'map-picker-generator-description').textContent).toContain(
      'Lakes',
    );

    const sizeButtons = all(el, (node) => node.dataset.action === 'select-map-size');
    expect(sizeButtons.map((node) => node.dataset.mapSize)).toEqual(['128', '256']);
    expect(sizeButtons.map((node) => node.textContent)).toEqual(['128 × 128', '256 × 256']);
    expect(sizeButtons[0]!.classList.contains('selected')).toBe(true);
    expect(sizeButtons[1]!.classList.contains('selected')).toBe(false);
    expect(sizeButtons[0]!.getAttribute('aria-pressed')).toBe('true');

    const seedInput = byRole(el, 'seed-input');
    expect(seedInput.value).toBe('1');
    expect(seedInput.getAttribute('aria-label')).toBe('Map seed');
    expect(seedInput.getAttribute('aria-invalid')).toBe('false');
    expect(byRole(el, 'seed-error').getAttribute('role')).toBe('alert');
    expect(byRole(el, 'seed-error').classList.contains('hidden')).toBe(true);
    expect(byAction(el, 'randomize-seed').textContent).toBe('Random seed');

    const preview = panel.getPreview();
    expect(panel.getSelection()).toEqual({ generatorId: 'lakes', mapSize: 128, seed: 1 });
    expect(byRole(el, 'preview-meta').textContent).toContain('Lakes');
    expect(byRole(el, 'preview-meta').textContent).toContain('128 × 128');
    expect(byRole(el, 'preview-meta').textContent).toContain('Seed 1');
    expect(byRole(el, 'preview-meta').textContent).toContain('Playable');
    expect(byRole(el, 'preview-summary').textContent).toBe(preview.summaryText);
    const stats = byRole(el, 'preview-stats').textContent;
    expect(stats).toContain(`Land ${preview.landPercent}%`);
    expect(stats).toContain(`Water ${preview.waterPercent}%`);
    expect(stats).toContain(`Lakes ${preview.lakeCount}`);
    expect(stats).toContain(`Industries ${preview.industryCount}`);
    expect(stats).toContain(`Towns ${preview.townCount}`);
    expect(stats).toContain(`Buildings ${preview.townBuildingCount}`);
    expect(byRole(el, 'preview-warnings').textContent).toBe('');
    expect(byRole(el, 'preview-warnings').classList.contains('hidden')).toBe(true);

    const thumbnail = byRole(el, 'preview-thumbnail');
    expect(thumbnail.children).toHaveLength(256);
    expect(thumbnail.getAttribute('role')).toBe('img');
    const firstCell = thumbnail.children[0]!;
    const previewCell = preview.cells[0]!;
    expect(firstCell.dataset.kind).toBe(previewCell.kind);
    expect(firstCell.dataset.height).toBe(String(previewCell.height));
    expect(firstCell.dataset.x).toBe('0');
    expect(firstCell.dataset.y).toBe('0');
    expect(firstCell.classList.contains('map-picker-cell')).toBe(true);
    expect(firstCell.classList.contains(previewCell.kind)).toBe(true);
    expect(firstCell.title).toContain('height');
    let kindMismatches = 0;
    for (let index = 0; index < 256; index++) {
      const node = thumbnail.children[index]!;
      const cell = preview.cells[index]!;
      if (node.dataset.kind !== cell.kind || node.dataset.height !== String(cell.height)) {
        kindMismatches += 1;
      }
    }
    expect(kindMismatches).toBe(0);
    const legend = one(el, (node) => node.className === 'map-picker-legend');
    expect(legend.children.map((item) => item.children[1]!.textContent)).toEqual([
      'Water',
      'Lowland',
      'Hills',
    ]);
    expect(legend.children.map((item) => item.children[0]!.className)).toEqual([
      'map-picker-swatch water',
      'map-picker-swatch lowland',
      'map-picker-swatch hills',
    ]);

    expect(byAction(el, 'start-game').textContent).toBe('Start game');
    expect(byAction(el, 'start-game').disabled).toBe(false);
    expect(byAction(el, 'cancel').textContent).toBe('Back');
    expect(panel.getRenderCount()).toBeGreaterThanOrEqual(1);
    expect(panel.getSeedText()).toBe('1');
    expect(panel.getSeedError()).toBeNull();
  });

  test('mouse clicks pick generator, map size and random seed, then start or cancel', () => {
    const changes: Array<{ selection: MapPickerSelection; preview: MapPickerPreview }> = [];
    const starts: Array<{ selection: MapPickerSelection; preview: MapPickerPreview }> = [];
    let cancels = 0;
    const { el, panel } = makePanel({
      onChange: (selection, preview) => changes.push({ selection, preview }),
      onStart: (selection, preview) => starts.push({ selection, preview }),
      onCancel: () => {
        cancels += 1;
      },
    });

    const valleysButton = one(
      el,
      (node) => node.dataset.action === 'select-generator' && node.dataset.generatorId === 'valleys',
    );
    const lakesButton = one(
      el,
      (node) => node.dataset.action === 'select-generator' && node.dataset.generatorId === 'lakes',
    );
    const size256Button = one(
      el,
      (node) => node.dataset.action === 'select-map-size' && node.dataset.mapSize === '256',
    );
    const size128Button = one(
      el,
      (node) => node.dataset.action === 'select-map-size' && node.dataset.mapSize === '128',
    );

    valleysButton.click();
    expect(panel.getSelection()).toEqual({ generatorId: 'valleys', mapSize: 128, seed: 1 });
    expect(panel.getPreview().generatorName).toBe('Valleys');
    expect(valleysButton.classList.contains('selected')).toBe(true);
    expect(lakesButton.classList.contains('selected')).toBe(false);
    expect(valleysButton.getAttribute('aria-pressed')).toBe('true');
    expect(lakesButton.getAttribute('aria-pressed')).toBe('false');
    expect(changes).toHaveLength(1);
    expect(changes[0]!.preview).toEqual(panel.getPreview());
    expect(byRole(el, 'preview-meta').textContent).toContain('Valleys');

    const rendersAfterValleys = panel.getRenderCount();
    valleysButton.click();
    expect(changes).toHaveLength(1);
    expect(panel.getRenderCount()).toBe(rendersAfterValleys);

    size256Button.click();
    expect(panel.getSelection()).toEqual({ generatorId: 'valleys', mapSize: 256, seed: 1 });
    expect(panel.getPreview().mapSize).toBe(256);
    expect(panel.getPreview().mapSizeLabel).toBe('256 × 256');
    expect(size256Button.classList.contains('selected')).toBe(true);
    expect(size128Button.classList.contains('selected')).toBe(false);
    expect(changes).toHaveLength(2);
    expect(byRole(el, 'preview-meta').textContent).toContain('256 × 256');
    expect(byRole(el, 'preview-thumbnail').children).toHaveLength(256);

    const randomButton = byAction(el, 'randomize-seed');
    randomButton.click();
    expect(panel.getSelection()).toEqual({ generatorId: 'valleys', mapSize: 256, seed: 777 });
    expect(panel.getPreview().seed).toBe(777);
    expect(panel.getSeedText()).toBe('777');
    expect(byRole(el, 'seed-input').value).toBe('777');
    expect(changes).toHaveLength(3);
    expect(changes[2]!.selection.seed).toBe(777);
    expect(byRole(el, 'preview-meta').textContent).toContain('Seed 777');

    // A click inside the panel without an action does nothing.
    const stats = byRole(el, 'preview-stats');
    stats.click();
    expect(changes).toHaveLength(3);
    expect(panel.getSelection().seed).toBe(777);

    byAction(el, 'cancel').click();
    expect(cancels).toBe(1);
    expect(starts).toHaveLength(0);

    byAction(el, 'start-game').click();
    expect(starts).toHaveLength(1);
    expect(starts[0]!.selection).toEqual({ generatorId: 'valleys', mapSize: 256, seed: 777 });
    expect(starts[0]!.preview).toEqual(panel.getPreview());
    expect(cancels).toBe(1);
  });

  test('seed field validates typed input and disables Start until the seed is valid', () => {
    const starts: MapPickerSelection[] = [];
    const changes: number[] = [];
    const { el, panel } = makePanel({
      onStart: (selection) => starts.push(selection),
      onChange: (selection) => changes.push(selection.seed),
    });
    const input = byRole(el, 'seed-input');
    const errorEl = byRole(el, 'seed-error');
    const startButton = byAction(el, 'start-game');

    input.typeText('424242');
    expect(panel.getSelection().seed).toBe(424242);
    expect(panel.getPreview().seed).toBe(424242);
    expect(panel.getSeedError()).toBeNull();
    expect(errorEl.className).toContain('hidden');
    expect(errorEl.textContent).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(startButton.disabled).toBe(false);
    expect(changes).toEqual([424242]);
    expect(byRole(el, 'preview-meta').textContent).toContain('Seed 424242');

    const invalid = input.typeText('abc');
    expect(invalid.defaultPrevented).toBe(false);
    expect(panel.getSeedError()).toBe(seedRangeError());
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(errorEl.className).not.toContain('hidden');
    expect(errorEl.textContent).toBe(seedRangeError());
    expect(startButton.disabled).toBe(true);
    expect(startButton.getAttribute('aria-disabled')).toBe('true');
    // The previous valid selection and preview stay in place while the text is invalid.
    expect(panel.getSelection().seed).toBe(424242);
    expect(panel.getPreview().seed).toBe(424242);
    expect(changes).toEqual([424242]);
    expect(panel.start()).toBe(false);
    startButton.click();
    expect(starts).toHaveLength(0);

    input.typeText('');
    expect(panel.getSeedError()).toBe('Seed is required.');
    expect(startButton.disabled).toBe(true);
    input.typeText('4294967296');
    expect(panel.getSeedError()).toBe(seedRangeError());
    input.typeText('-5');
    expect(panel.getSeedError()).toBe(seedRangeError());
    expect(startButton.disabled).toBe(true);

    input.typeText('0007');
    expect(panel.getSeedError()).toBeNull();
    expect(panel.getSelection().seed).toBe(7);
    expect(panel.getPreview().seed).toBe(7);
    expect(panel.getSeedText()).toBe('0007');
    expect(input.value).toBe('0007');
    expect(errorEl.className).toContain('hidden');
    expect(startButton.disabled).toBe(false);
    expect(changes).toEqual([424242, 7]);

    // Same seed text again does not fire onChange.
    input.typeText('7');
    expect(panel.getSelection().seed).toBe(7);
    expect(changes).toEqual([424242, 7]);

    // Random seed repairs invalid text and clears the error.
    input.typeText('oops');
    expect(startButton.disabled).toBe(true);
    byAction(el, 'randomize-seed').click();
    expect(panel.getSeedError()).toBeNull();
    expect(panel.getSelection().seed).toBe(777);
    expect(input.value).toBe('777');
    expect(startButton.disabled).toBe(false);
    expect(changes).toEqual([424242, 7, 777]);

    expect(panel.setSeed(-1)).toBe(false);
    expect(panel.getSeedError()).toBe(seedRangeError());
    expect(startButton.disabled).toBe(true);
    expect(panel.setSeed('55')).toBe(true);
    expect(panel.getSelection().seed).toBe(55);
    expect(input.value).toBe('55');
    expect(panel.getSeedError()).toBeNull();
    expect(panel.setSeed(Number.NaN)).toBe(false);
    expect(panel.getSeedError()).toBe(seedRangeError());
    expect(panel.getSelection().seed).toBe(55);
    expect(panel.setSeed(12)).toBe(true);
    expect(input.value).toBe('12');
    expect(startButton.disabled).toBe(false);

    startButton.click();
    expect(starts).toHaveLength(1);
    expect(starts[0]).toEqual({ generatorId: 'lakes', mapSize: 128, seed: 12 });
  });

  test('keyboard navigation cycles choices, steps the seed, starts and cancels', () => {
    const starts: Array<{ selection: MapPickerSelection; preview: MapPickerPreview }> = [];
    let cancels = 0;
    const { el, panel } = makePanel(
      {
        onStart: (selection, preview) => starts.push({ selection, preview }),
        onCancel: () => {
          cancels += 1;
        },
      },
      555,
    );

    // Arrows on the panel cycle map size and generator.
    const right = el.dispatch('keydown', { key: 'ArrowRight' });
    expect(right.defaultPrevented).toBe(true);
    expect(panel.getSelection().mapSize).toBe(256);
    expect(panel.getPreview().mapSize).toBe(256);
    el.dispatch('keydown', { key: 'ArrowLeft' });
    expect(panel.getSelection().mapSize).toBe(128);

    const down = el.dispatch('keydown', { key: 'ArrowDown' });
    expect(down.defaultPrevented).toBe(true);
    expect(panel.getSelection().generatorId).toBe('valleys');
    expect(panel.getPreview().generatorName).toBe('Valleys');
    el.dispatch('keydown', { code: 'ArrowDown' });
    expect(panel.getSelection().generatorId).toBe('islands');
    el.dispatch('keydown', { key: 'ArrowDown' });
    expect(panel.getSelection().generatorId).toBe('lakes');
    el.dispatch('keydown', { key: 'ArrowUp' });
    expect(panel.getSelection().generatorId).toBe('islands');
    el.dispatch('keydown', { key: 'ArrowUp' });
    expect(panel.getSelection().generatorId).toBe('valleys');

    // Arrow keys pressed while a button is focused bubble to the panel and still work.
    const sizeButton = byAction(el, 'select-map-size');
    sizeButton.dispatch('keydown', { key: 'ArrowRight' });
    expect(panel.getSelection().mapSize).toBe(256);
    const generatorButton = byAction(el, 'select-generator');
    generatorButton.dispatch('keydown', { key: 'ArrowUp' });
    expect(panel.getSelection().generatorId).toBe('lakes');

    // Enter on a focused button is left to native button activation, not a second start.
    const onButton = generatorButton.dispatch('keydown', { key: 'Enter' });
    expect(onButton.defaultPrevented).toBe(false);
    expect(starts).toHaveLength(0);
    expect(
      panel.handleKeyDown({ key: 'Enter', target: { tagName: 'BUTTON' } } satisfies MapPickerKeyEventLike),
    ).toBe(false);
    expect(starts).toHaveLength(0);

    // Enter on the panel or seed input starts the game.
    panel.open({ generatorId: 'valleys', mapSize: 128, seed: 5 });
    const seedInput = byRole(el, 'seed-input');
    expect(seedInput.value).toBe('5');

    const seedUp = seedInput.dispatch('keydown', { key: 'ArrowUp' });
    expect(seedUp.defaultPrevented).toBe(true);
    expect(panel.getSelection().seed).toBe(6);
    expect(seedInput.value).toBe('6');
    seedInput.dispatch('keydown', { key: 'ArrowUp', shiftKey: true });
    expect(panel.getSelection().seed).toBe(16);
    const seedDown = seedInput.dispatch('keydown', { key: 'ArrowDown' });
    expect(seedDown.defaultPrevented).toBe(true);
    expect(panel.getSelection().seed).toBe(15);
    seedInput.dispatch('keydown', { key: 'ArrowDown', shiftKey: true });
    expect(panel.getSelection().seed).toBe(5);
    const ignoredKey = seedInput.dispatch('keydown', { key: 'a' });
    expect(ignoredKey.defaultPrevented).toBe(false);
    expect(panel.getSelection().seed).toBe(5);

    // Random seed shortcut on the panel.
    const randomKey = el.dispatch('keydown', { key: 'r' });
    expect(randomKey.defaultPrevented).toBe(true);
    expect(panel.getSelection().seed).toBe(555);
    expect(seedInput.value).toBe('555');
    const unknownKey = el.dispatch('keydown', { key: 'x' });
    expect(unknownKey.defaultPrevented).toBe(false);

    // Enter from the root starts once with the current selection and preview.
    const enter = el.dispatch('keydown', { key: 'Enter' });
    expect(enter.defaultPrevented).toBe(true);
    expect(starts).toHaveLength(1);
    expect(starts[0]!.selection).toEqual({ generatorId: 'valleys', mapSize: 128, seed: 555 });
    expect(starts[0]!.preview).toEqual(panel.getPreview());

    const seedEnter = seedInput.dispatch('keydown', { key: 'Enter' });
    expect(seedEnter.defaultPrevented).toBe(true);
    expect(starts).toHaveLength(2);
    expect(starts[1]!.selection.seed).toBe(555);

    // Escape cancels and stops propagation.
    const escape = seedInput.dispatch('keydown', { key: 'Escape' });
    expect(escape.defaultPrevented).toBe(true);
    expect(escape.propagationStopped).toBe(true);
    expect(cancels).toBe(1);
    expect(starts).toHaveLength(2);
    expect(panel.handleKeyDown(null as unknown as MapPickerKeyEventLike)).toBe(false);
  });

  test('panel methods sanitize input, step values, reopen and remount cleanly', () => {
    const changes: MapPickerSelection[] = [];
    const panel = new MapPickerPanel(
      { onChange: (selection) => changes.push(selection) },
      { initialSelection: { generatorId: 'bogus', mapSize: 64, seed: -3 } },
    );
    expect(panel.getSelection()).toEqual({ generatorId: 'lakes', mapSize: 128, seed: 1 });
    expect(panel.getPreview().generatorName).toBe('Lakes');

    const custom = new MapPickerPanel(
      {},
      { initialSelection: { generatorId: 'islands', mapSize: 256, seed: 2024 } },
    );
    expect(custom.getSelection()).toEqual({ generatorId: 'islands', mapSize: 256, seed: 2024 });
    expect(custom.getPreview().mapSizeLabel).toBe('256 × 256');

    // Methods work before mount.
    expect(panel.selectGenerator('mountain')).toBe(false);
    expect(panel.selectMapSize(64)).toBe(false);
    expect(panel.selectGenerator('valleys')).toBe(true);
    expect(changes).toHaveLength(1);
    expect(panel.selectMapSize('256')).toBe(true);
    expect(panel.getSelection()).toEqual({ generatorId: 'valleys', mapSize: 256, seed: 1 });
    expect(panel.selectMapSize(256)).toBe(true);
    expect(changes).toHaveLength(2);
    expect(panel.setSeedText('77')).toBe(true);
    expect(panel.getSelection().seed).toBe(77);
    expect(panel.getSeedText()).toBe('77');
    expect(changes).toHaveLength(3);
    expect(panel.setSeedText('abc')).toBe(false);
    expect(panel.getSeedError()).toBe(seedRangeError());
    expect(panel.start()).toBe(false);
    expect(panel.setSeed(77)).toBe(true);
    expect(panel.getSeedError()).toBeNull();
    expect(panel.getSeedText()).toBe('77');
    expect(changes).toHaveLength(3);

    const { el, root } = makeRoot();
    panel.mount(root);
    expect(panel.getSeedError()).toBeNull();
    expect(byRole(el, 'seed-input').value).toBe('77');
    expect(byRole(el, 'preview-meta').textContent).toContain('Valleys');
    expect(byRole(el, 'preview-meta').textContent).toContain('256 × 256');
    expect(byRole(el, 'preview-meta').textContent).toContain('Seed 77');

    // Mounting the same root again keeps one listener set.
    panel.mount(root);
    const before = changes.length;
    byAction(el, 'select-generator').click();
    expect(changes.length).toBe(before + 1);
    expect(panel.getSelection().generatorId).toBe('lakes');

    // Step helpers wrap and clamp.
    expect(panel.stepGenerator(-1)).toBe(true);
    expect(panel.getSelection().generatorId).toBe('islands');
    expect(panel.stepGenerator(1)).toBe(true);
    expect(panel.getSelection().generatorId).toBe('lakes');
    expect(panel.stepMapSize(-1)).toBe(true);
    expect(panel.getSelection().mapSize).toBe(128);
    expect(panel.stepMapSize(1)).toBe(true);
    expect(panel.getSelection().mapSize).toBe(256);
    panel.setSeed(5);
    expect(panel.stepSeed(1)).toBe(true);
    expect(panel.getSelection().seed).toBe(6);
    expect(panel.stepSeed(-10)).toBe(true);
    expect(panel.getSelection().seed).toBe(0);
    expect(panel.stepSeed(-1)).toBe(true);
    expect(panel.getSelection().seed).toBe(0);

    // Open resets or keeps values and clears errors.
    panel.setSeedText('bad');
    expect(panel.getSeedError()).not.toBeNull();
    panel.open({ mapSize: 128, seed: '42' });
    expect(panel.getSelection()).toEqual({ generatorId: 'lakes', mapSize: 128, seed: 42 });
    expect(panel.getSeedError()).toBeNull();
    expect(byRole(el, 'seed-input').value).toBe('42');
    expect(byRole(el, 'seed-error').className).toContain('hidden');
    panel.open();
    expect(panel.getSelection()).toEqual({ generatorId: 'lakes', mapSize: 128, seed: 42 });
    panel.open('garbage');
    expect(panel.getSelection()).toEqual({ generatorId: 'lakes', mapSize: 128, seed: 1 });
    expect(byRole(el, 'seed-input').value).toBe('1');

    // Unmount removes listeners and DOM; the panel still works for the next mount.
    const islandsButton = all(
      el,
      (node) => node.dataset.action === 'select-generator' && node.dataset.generatorId === 'islands',
    )[0]!;
    const beforeUnmount = changes.length;
    panel.unmount();
    expect(el.children).toHaveLength(0);
    islandsButton.click();
    expect(panel.getSelection().generatorId).toBe('lakes');
    expect(changes.length).toBe(beforeUnmount);
    expect(panel.setSeed(9)).toBe(true);
    expect(panel.getSelection().seed).toBe(9);
    const { el: el2, root: root2 } = makeRoot();
    panel.mount(root2);
    expect(el2.children).toHaveLength(1);
    expect(byRole(el2, 'seed-input').value).toBe('9');
    panel.unmount();
    panel.unmount();
    expect(el2.children).toHaveLength(0);
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
  }, 30_000);

  test('randomizeSeed uses the injected source and updates the preview', () => {
    const { el, panel } = makePanel({}, 314159);
    const before = panel.getPreview();
    const seed = panel.randomizeSeed();
    expect(seed).toBe(314159);
    expect(panel.getSelection().seed).toBe(314159);
    expect(panel.getPreview().seed).toBe(314159);
    expect(panel.getPreview().cells).not.toEqual(before.cells);
    expect(byRole(el, 'seed-input').value).toBe('314159');
    expect(byRole(el, 'preview-meta').textContent).toContain('Seed 314159');
  });
});
