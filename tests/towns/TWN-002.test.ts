import { describe, expect, test } from 'bun:test';
import { INDUSTRY_CATALOG } from '../../src/data/industries/catalog';
import { TOWN_NAMES, TOWN_TYPES, type TownKind } from '../../src/data/towns';
import {
  TOWN_FLAVOR_DATA,
  TOWN_NAME_DATA,
  type TownFlavorDef,
  type TownNameEntry,
} from '../../src/data/towns/names';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { createNewGameState } from '../../src/sim/core/state';
import { Simulation } from '../../src/sim/simulation';
import {
  TOWN_NAME_RULES,
  assignTownIdentity,
  createTownNamesState,
  ensureTownIdentity,
  getTownNames,
  isTownNameAvailable,
  loadTownNames,
  reservedTownNames,
  saveTownNames,
  selectTownFlavors,
  selectTownNames,
  townIdentityView,
  validateTownNamesState,
  type GameStateWithTownNames,
} from '../../src/sim/towns/names';
import type { GameState, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

function makeBuilding(tile: { x: number; y: number }): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, kind: TownKind, name: string): TownState {
  const tile = { x: 2 + id * 3, y: 7 };
  return { id, name, kind, tile, buildings: [makeBuilding(tile)] };
}

function makeTownWorld(towns: TownState[]): GameState {
  const size = 15;
  return {
    version: 9,
    seed: 2024,
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: 50_000, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function installMemoryStorage(): { restore: () => void } {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function flavorFor(id: string): TownFlavorDef {
  const flavor = TOWN_FLAVOR_DATA.find((item) => item.id === id);
  if (!flavor) throw new Error(`Missing flavor ${id}`);
  return flavor;
}

describe('TWN-002 town names and local flavor', () => {
  test('name pool and flavor text are data-driven and free of collisions', () => {
    // The data pool keeps every original town name and adds kind-specific names.
    expect(TOWN_NAME_DATA.length).toBeGreaterThanOrEqual(TOWN_NAMES.length + 30);
    const dataNames = new Set(TOWN_NAME_DATA.map((entry) => entry.name.toLowerCase()));
    for (const original of TOWN_NAMES) expect(dataNames.has(original.toLowerCase())).toBe(true);
    const dataKinds = new Set(TOWN_NAME_DATA.map((entry) => entry.kind));
    expect(dataKinds).toEqual(new Set(['village', 'town', 'city', 'any']));

    // Names are unique within the pool, short enough and non-empty.
    const seen = new Set<string>();
    for (const entry of TOWN_NAME_DATA) {
      const normalized = entry.name.trim().toLowerCase();
      expect(entry.name).toBe(entry.name.trim());
      expect(entry.name.length).toBeGreaterThan(0);
      expect(entry.name.length).toBeLessThanOrEqual(TOWN_NAME_RULES.maxNameLength);
      expect(seen.has(normalized)).toBe(false);
      seen.add(normalized);
    }

    // No name collides with an industry, town kind, default company or flavor title.
    const industryNames = new Set(INDUSTRY_CATALOG.map((industry) => industry.name.toLowerCase()));
    const kindNames = new Set(TOWN_TYPES.map((type) => type.name.toLowerCase()));
    const flavorTitles = new Set(TOWN_FLAVOR_DATA.map((flavor) => flavor.title.toLowerCase()));
    for (const entry of TOWN_NAME_DATA) {
      const normalized = entry.name.toLowerCase();
      expect(industryNames.has(normalized)).toBe(false);
      expect(kindNames.has(normalized)).toBe(false);
      expect(flavorTitles.has(normalized)).toBe(false);
      expect(normalized).not.toBe('tycoon transport');
    }

    // Every industry name and company default is reserved, case-insensitively.
    const reserved = reservedTownNames();
    for (const industry of INDUSTRY_CATALOG) expect(reserved.has(industry.name.toLowerCase())).toBe(true);
    for (const type of TOWN_TYPES) expect(reserved.has(type.name.toLowerCase())).toBe(true);
    expect(reserved.has('tycoon transport')).toBe(true);
    expect(
      reservedTownNames(
        { company: { name: 'Rival Freight' } },
        ['Acme Logistics', 'Tycoon Transport'],
      ).has('rival freight'),
    ).toBe(true);
    expect(reservedTownNames({ company: { name: 'Rival Freight' } }).has('acme logistics')).toBe(false);

    // Flavor data: unique ids and titles, real text and tags, and several entries per kind.
    const flavorIds = new Set<string>();
    const seenFlavorTitles = new Set<string>();
    for (const flavor of TOWN_FLAVOR_DATA) {
      expect(flavorIds.has(flavor.id)).toBe(false);
      flavorIds.add(flavor.id);
      expect(seenFlavorTitles.has(flavor.title.toLowerCase())).toBe(false);
      seenFlavorTitles.add(flavor.title.toLowerCase());
      expect(flavor.title.length).toBeGreaterThan(0);
      expect(flavor.description.length).toBeGreaterThan(15);
      expect(flavor.kinds.length).toBeGreaterThan(0);
      expect(flavor.tags.length).toBeGreaterThan(0);
      for (const kind of flavor.kinds) expect(['village', 'town', 'city']).toContain(kind);
      for (const tag of flavor.tags) expect(tag.length).toBeGreaterThan(0);
    }
    for (const kind of ['village', 'town', 'city'] as const) {
      expect(TOWN_FLAVOR_DATA.filter((flavor) => flavor.kinds.includes(kind)).length).toBeGreaterThanOrEqual(2);
    }

    // Availability helper checks format, reserved and existing names.
    expect(isTownNameAvailable('Newtown')).toBe(true);
    expect(isTownNameAvailable('Farm')).toBe(false);
    expect(isTownNameAvailable(' farm ')).toBe(false);
    expect(isTownNameAvailable('Tycoon Transport')).toBe(false);
    expect(isTownNameAvailable('Rival Freight')).toBe(true);
    expect(isTownNameAvailable('Rival Freight', { reserved: ['rival freight'] })).toBe(false);
    expect(isTownNameAvailable('Alden', { existingNames: ['alden'] })).toBe(false);
    expect(isTownNameAvailable('')).toBe(false);
    expect(isTownNameAvailable('   ')).toBe(false);
    expect(isTownNameAvailable('x'.repeat(TOWN_NAME_RULES.maxNameLength + 1))).toBe(false);
  });

  test('seeded selection is deterministic, unique and skips reserved or existing names', () => {
    const first = selectTownNames({ seed: 42, count: 40 });
    const second = selectTownNames({ seed: 42, count: 40 });
    expect(first).toEqual(second);
    expect(first).toHaveLength(40);
    expect(new Set(first.map((name) => name.toLowerCase())).size).toBe(40);
    const dataNames = new Set(TOWN_NAME_DATA.map((entry) => entry.name));
    for (const name of first) expect(dataNames.has(name)).toBe(true);
    expect(selectTownNames({ seed: 1, count: 12 })).not.toEqual(selectTownNames({ seed: 2, count: 12 }));

    // Kind preferences pick matching names or any-kind names.
    const entryByName = new Map<string, TownNameEntry>(
      TOWN_NAME_DATA.map((entry) => [entry.name, entry]),
    );
    const kinds: TownKind[] = ['village', 'town', 'city'];
    const kindPicks = selectTownNames({ seed: 7, count: 12, kinds });
    kindPicks.forEach((name, index) => {
      const entry = entryByName.get(name);
      expect(entry).toBeDefined();
      if (!entry) return;
      const wanted = kinds[index % kinds.length];
      expect(entry.kind === wanted || entry.kind === 'any').toBe(true);
    });

    // Reserved and existing names are skipped even when they are in the data pool.
    const reserved = ['Alden', 'Ashford', 'Farm', 'Tycoon Transport', 'rival freight'];
    const existing = ['Belmont', 'Cove'];
    const picked = selectTownNames({
      seed: 11,
      count: 60,
      reserved,
      existingNames: existing,
    });
    expect(picked).toHaveLength(60);
    expect(new Set(picked.map((name) => name.toLowerCase())).size).toBe(60);
    for (const name of picked) {
      const normalized = name.toLowerCase();
      expect(reserved.map((item) => item.toLowerCase())).not.toContain(normalized);
      expect(existing.map((item) => item.toLowerCase())).not.toContain(normalized);
      expect(normalized).not.toBe('farm');
      expect(normalized).not.toBe('tycoon transport');
    }
    expect(() =>
      selectTownNames({
        seed: 1,
        count: 200,
        reserved: TOWN_NAME_DATA.map((entry) => entry.name),
      }),
    ).toThrow('No town names are left');
    expect(selectTownNames({ seed: 1, count: 0 })).toEqual([]);
    expect(() => selectTownNames({ seed: Number.NaN, count: 1 })).toThrow('whole number');
    expect(() => selectTownNames({ seed: 1.5, count: 1 })).toThrow('whole number');
    expect(() => selectTownNames({ seed: 1, count: -1 })).toThrow('zero or more');
    expect(() => selectTownNames({ seed: 1, count: 1.5 })).toThrow('zero or more');
    expect(() => selectTownNames({ seed: 1, count: 1, kinds: [] })).toThrow('kinds must not be empty');

    // Flavor selection is seeded, matches kinds and keeps ids unique while entries remain.
    const flavors = selectTownFlavors(99, kinds, 3);
    expect(flavors).toEqual(selectTownFlavors(99, kinds, 3));
    flavors.forEach((flavor, index) => {
      expect(flavor.kinds).toContain(kinds[index]);
    });
    expect(new Set(flavors.map((flavor) => flavor.id)).size).toBe(3);
    const manyFlavors = selectTownFlavors(99, kinds, TOWN_FLAVOR_DATA.length);
    expect(new Set(manyFlavors.map((flavor) => flavor.id)).size).toBe(TOWN_FLAVOR_DATA.length);
    expect(selectTownFlavors(1, kinds, 12)).not.toEqual(selectTownFlavors(2, kinds, 12));
    expect(selectTownFlavors(99, kinds, 0)).toEqual([]);
    expect(() => selectTownFlavors(Number.NaN, kinds, 1)).toThrow('whole number');
    expect(() => selectTownFlavors(99, kinds, -1)).toThrow('zero or more');
    expect(() => selectTownFlavors(99, [], 1)).toThrow('kinds must not be empty');
  });

  test('town identity assignment is seeded, unique, data-driven and collision-safe', () => {
    const makeTowns = (): TownState[] => [
      makeTown(1, 'village', 'Old A'),
      makeTown(2, 'town', 'Old B'),
      makeTown(3, 'city', 'Old C'),
    ];
    const state = makeTownWorld(makeTowns());
    const assignments = assignTownIdentity(state, { seed: 123, reserved: ['Rival Freight'] });
    expect(assignments.version).toBe(1);
    expect(Object.keys(assignments.towns)).toEqual(['1', '2', '3']);
    expect(getTownNames(state)).toEqual(assignments);
    const names = state.towns.map((town) => town.name);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(3);

    // Selected names never collide with industries, town kinds or company names.
    const reserved = reservedTownNames(state, ['Rival Freight']);
    for (const name of names) {
      const normalized = name.toLowerCase();
      expect(reserved.has(normalized)).toBe(false);
      expect(INDUSTRY_CATALOG.map((industry) => industry.name.toLowerCase())).not.toContain(
        normalized,
      );
      expect(TOWN_TYPES.map((type) => type.name.toLowerCase())).not.toContain(normalized);
      expect(normalized).not.toBe('tycoon transport');
      expect(normalized).not.toBe('rival freight');
    }

    // Assignments match towns and flavors come from data entries.
    for (const town of state.towns) {
      const assignment = assignments.towns[String(town.id)];
      expect(assignment.townId).toBe(town.id);
      expect(assignment.name).toBe(town.name);
      const flavor = flavorFor(assignment.flavorId);
      expect(flavor.kinds).toContain(town.kind);
      expect(assignment.tags).toEqual(flavor.tags);
      expect(townIdentityView(state, town.id)).toEqual({
        townId: town.id,
        kind: town.kind,
        name: town.name,
        flavorId: flavor.id,
        title: flavor.title,
        description: flavor.description,
        tags: [...flavor.tags],
      });
    }

    // Same seed gives the same names and flavors; another seed changes the selection.
    const other = makeTownWorld(makeTowns());
    expect(assignTownIdentity(other, { seed: 123, reserved: ['Rival Freight'] })).toEqual(
      assignments,
    );
    expect(other.towns).toEqual(state.towns);
    const different = makeTownWorld(makeTowns());
    const differentAssignments = assignTownIdentity(different, {
      seed: 124,
      reserved: ['Rival Freight'],
    });
    expect(Object.values(differentAssignments.towns).map((assignment) => assignment.name)).not.toEqual(
      names,
    );

    // Explicit names are accepted when free, unique and available.
    const explicitState = makeTownWorld(makeTowns());
    const explicit = assignTownIdentity(explicitState, {
      names: ['New Willow', 'Harbor View', 'Ridgeway'],
    });
    expect(explicitState.towns.map((town) => town.name)).toEqual([
      'New Willow',
      'Harbor View',
      'Ridgeway',
    ]);
    expect(Object.values(explicit.towns).map((assignment) => assignment.name)).toEqual([
      'New Willow',
      'Harbor View',
      'Ridgeway',
    ]);
    for (const town of explicitState.towns) {
      const assignment = explicit.towns[String(town.id)];
      expect(flavorFor(assignment.flavorId).kinds).toContain(town.kind);
    }

    // Bad explicit names are refused before any name or assignment changes.
    const beforeTowns = JSON.stringify(explicitState.towns);
    const beforeAssignments = JSON.stringify(explicitState.townNames);
    const badNames: Array<{ names: string[]; reserved?: string[]; message: string }> = [
      { names: ['Farm', 'B', 'C'], message: 'collides' },
      { names: ['Tycoon Transport', 'B', 'C'], message: 'collides' },
      { names: ['Rival Freight', 'B', 'C'], reserved: ['Rival Freight'], message: 'collides' },
      { names: ['Farm', 'B'], message: 'one name per town' },
      { names: ['Same', 'same', 'Other'], message: 'not unique' },
      { names: ['Spaced ', 'B', 'C'], message: 'leading or trailing' },
      { names: ['', 'B', 'C'], message: '1 to 32' },
      { names: ['x'.repeat(33), 'B', 'C'], message: '1 to 32' },
    ];
    for (const bad of badNames) {
      expect(() =>
        assignTownIdentity(explicitState, { names: bad.names, reserved: bad.reserved }),
      ).toThrow(bad.message);
    }
    expect(JSON.stringify(explicitState.towns)).toBe(beforeTowns);
    expect(JSON.stringify(explicitState.townNames)).toBe(beforeAssignments);

    // Older saves without the field get deterministic identities; valid names are kept,
    // duplicate or reserved names are replaced by fresh data names.
    const oldTowns = (): TownState[] => [
      makeTown(1, 'village', 'Alden'),
      makeTown(2, 'town', 'Alden'),
      makeTown(3, 'city', 'Tycoon Transport'),
    ];
    const oldState = makeTownWorld(oldTowns());
    expect(getTownNames(oldState)).toEqual(createTownNamesState());
    const ensured = ensureTownIdentity(oldState);
    expect(Object.keys(ensured.towns)).toEqual(['1', '2', '3']);
    const oldNames = oldState.towns.map((town) => town.name);
    expect(new Set(oldNames.map((name) => name.toLowerCase())).size).toBe(3);
    expect(oldNames.includes('Tycoon Transport')).toBe(false);
    expect(oldNames[0]).toBe('Alden');
    for (const town of oldState.towns) {
      const assignment = ensured.towns[String(town.id)];
      expect(assignment.name).toBe(town.name);
      const flavor = flavorFor(assignment.flavorId);
      expect(flavor.kinds).toContain(town.kind);
      expect(assignment.tags).toEqual(flavor.tags);
    }
    const oldState2 = makeTownWorld(oldTowns());
    expect(ensureTownIdentity(oldState2)).toEqual(ensured);
    expect(oldState2.towns).toEqual(oldState.towns);
    expect(ensureTownIdentity(oldState)).toEqual(ensured);
  });

  test('town names and local flavor are save-safe and validate bad data', () => {
    const custom = makeTownWorld([
      makeTown(1, 'village', 'Old A'),
      makeTown(2, 'town', 'Old B'),
      makeTown(3, 'city', 'Old C'),
    ]);
    assignTownIdentity(custom, { seed: 55 });
    expect(validateTownNamesState(custom.townNames, custom.towns)).toEqual([]);

    // Component save and load as plain JSON.
    const save = saveTownNames(custom);
    expect(save.version).toBe(TOWN_NAME_RULES.saveVersion);
    expect(JSON.parse(JSON.stringify(save))).toEqual(save);
    const restored = cloneState(custom);
    delete (restored as GameStateWithTownNames).townNames;
    for (const town of restored.towns) town.name = `Old ${town.id}`;
    const loaded = loadTownNames(restored, JSON.parse(JSON.stringify(save)));
    expect(loaded).toEqual(custom.townNames);
    expect(loaded).not.toBe(custom.townNames);
    expect(restored.towns.map((town) => town.name)).toEqual(
      custom.towns.map((town) => town.name),
    );

    // Validation reports each kind of corrupt data.
    expect(validateTownNamesState(null)).toEqual(['Town names state must be an object.']);
    expect(validateTownNamesState({ version: 2, towns: {} }).join(' ')).toContain('version');
    expect(validateTownNamesState({ version: 1, towns: {} })).toEqual([]);
    expect(validateTownNamesState({ version: 1, towns: { 999: {} } }, custom.towns).join(' ')).toContain(
      '999',
    );
    const makeBad = (): { version: number; towns: Record<string, Record<string, unknown>> } =>
      cloneState(custom.townNames) as unknown as {
        version: number;
        towns: Record<string, Record<string, unknown>>;
      };
    const duplicate = makeBad();
    duplicate.towns['2'].name = duplicate.towns['1'].name;
    expect(validateTownNamesState(duplicate).join(' ')).toContain('not unique');
    const unknownFlavor = makeBad();
    unknownFlavor.towns['1'].flavorId = 'nope';
    expect(validateTownNamesState(unknownFlavor).join(' ')).toContain('unknown flavor id');
    const badTags = makeBad();
    badTags.towns['1'].tags = [''];
    expect(validateTownNamesState(badTags).join(' ')).toContain('tags must be a list');
    const badTownId = makeBad();
    badTownId.towns['1'].townId = 99;
    expect(validateTownNamesState(badTownId).join(' ')).toContain('townId must match');
    const emptyName = makeBad();
    emptyName.towns['1'].name = '   ';
    expect(validateTownNamesState(emptyName).join(' ')).toContain('name must be a non-empty');
    const longName = makeBad();
    longName.towns['1'].name = 'x'.repeat(TOWN_NAME_RULES.maxNameLength + 1);
    expect(validateTownNamesState(longName).join(' ')).toContain('name must be a non-empty');
    expect(() => loadTownNames(custom, { version: 2, names: save.names })).toThrow(
      'Unsupported town names save version',
    );
    expect(() => loadTownNames(custom, { version: 1, names: { version: 1, towns: [] } })).toThrow(
      'Invalid town names save',
    );

    // Full game save and load on a generated map keeps the identity root field.
    const gameState = createNewGameState(2024);
    assignTownIdentity(gameState, { seed: 2024, reserved: ['Rival Freight'] });
    expect(validateTownNamesState(gameState.townNames, gameState.towns)).toEqual([]);
    const snapshot = JSON.parse(JSON.stringify(gameState)) as GameState;
    expect((snapshot as GameStateWithTownNames).townNames).toEqual(gameState.townNames);
    expect(validateGameState(snapshot)).not.toBeNull();
    expect((validateGameState(snapshot) as GameStateWithTownNames).townNames).toEqual(
      gameState.townNames,
    );
    const storage = installMemoryStorage();
    try {
      expect(saveGame(gameState)).toEqual({ ok: true });
      const loadedGame = loadGame();
      expect(loadedGame.ok).toBe(true);
      if (!loadedGame.ok) return;
      expect((loadedGame.state as GameStateWithTownNames).townNames).toEqual(gameState.townNames);
      expect(loadedGame.state.towns.map((town) => town.name)).toEqual(
        gameState.towns.map((town) => town.name),
      );
      const town = gameState.towns[0];
      expect(townIdentityView(loadedGame.state, town.id)).toEqual(
        townIdentityView(gameState, town.id),
      );
      const sim = Simulation.newGame(1);
      sim.loadState(loadedGame.state);
      expect((sim.state as GameStateWithTownNames).townNames).toEqual(gameState.townNames);
    } finally {
      storage.restore();
    }

    // A save without the extra field upgrades cleanly and keeps its valid town names.
    const upgraded = cloneState(gameState);
    delete (upgraded as GameStateWithTownNames).townNames;
    const ensured = ensureTownIdentity(upgraded);
    expect(validateTownNamesState(ensured, upgraded.towns)).toEqual([]);
    expect(upgraded.towns.map((town) => town.name)).toEqual(
      gameState.towns.map((town) => town.name),
    );
    expect(validateGameState(upgraded)).not.toBeNull();
  });

  test('town name generation is deterministic and keeps flavor text in exported data', () => {
    expect(TOWN_NAME_DATA.length).toBeGreaterThan(0);
    expect(TOWN_FLAVOR_DATA.length).toBeGreaterThan(0);
    const flavorIds = new Set(TOWN_FLAVOR_DATA.map((flavor) => flavor.id));
    expect(flavorIds.size).toBe(TOWN_FLAVOR_DATA.length);
    expect(
      TOWN_FLAVOR_DATA.some((flavor) => flavor.description.includes('Low houses sit among fruit trees')),
    ).toBe(true);
    const dataNames = new Set(TOWN_NAME_DATA.map((entry) => entry.name));
    const first = selectTownNames({ seed: 42, count: 12 });
    expect(selectTownNames({ seed: 42, count: 12 })).toEqual(first);
    for (const name of first) expect(dataNames.has(name)).toBe(true);
    const kinds: TownKind[] = ['village', 'town', 'city'];
    const flavors = selectTownFlavors(42, kinds, 3);
    expect(selectTownFlavors(42, kinds, 3)).toEqual(flavors);
    for (const flavor of flavors) expect(flavorIds.has(flavor.id)).toBe(true);
    expect(JSON.parse(JSON.stringify(createTownNamesState()))).toEqual(createTownNamesState());
  });
});
