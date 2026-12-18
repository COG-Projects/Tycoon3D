import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { migrateSave } from '../../src/sim/save/migrate';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

// QA-007 save fuzz and migration tests.
//
// Deterministic fuzzers (seeded PRNG) hammer the save pipeline with truncated, corrupt,
// missing-field, wrong-version and random-garbage saves. Every invalid save must be
// rejected with the exact public error and must never throw or overwrite storage.
// Valid v5, v6 and v7 saves must migrate to the current version and load through both
// the current save key and their legacy key.

const SEED = 7107;
const CURRENT_KEY = `tycoon3d.save.v${SAVE_VERSION}`;
const INVALID_ERROR = 'Saved game is not valid.';

interface MemoryStorage {
  readonly store: Map<string, string>;
  restore: () => void;
}

function installMemoryStorage(): MemoryStorage {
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
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function legacyKey(version: number): string {
  return `tycoon3d.save.v${version}`;
}

// Deterministic 32-bit PRNG (mulberry32) so every fuzz run is reproducible.
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, list: readonly T[]): T {
  return list[Math.floor(rng() * list.length) % list.length]!;
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

// A played state with a road, a truck, a depot, a station and an order.
function buildPlayedGame(seed: number): Simulation {
  const sim = Simulation.newGame(seed);
  let played = false;
  for (let y = 0; y < sim.size && !played; y++) {
    for (let x = 0; x + 1 < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x + 1, y)) continue;
      if (!sim.buildRoad(x, y).ok || !sim.buildRoad(x + 1, y).ok) continue;
      if (!sim.buyTruck(x, y).ok) continue;
      played = true;
      break;
    }
  }
  if (!played) throw new Error('Could not build a road and truck');
  let depotBuilt = false;
  for (let y = 1; y < sim.size && !depotBuilt; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (sim.buildDepot(x, y, 0).ok) {
        depotBuilt = true;
        break;
      }
    }
  }
  if (!depotBuilt) throw new Error('Could not build a depot');
  let orderAdded = false;
  for (let y = 1; y < sim.size && !orderAdded; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (!sim.adjacentIndustry(x, y)) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      if (!sim.addOrderAt(x, y).ok) continue;
      orderAdded = true;
      break;
    }
  }
  if (!orderAdded) throw new Error('Could not build a station and order');
  return sim;
}

function cloneRaw(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

// Strip fields added after v7 to build a v7-era raw save.
function toV7(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  for (const key of [
    'company',
    'vehicles',
    'routes',
    'groups',
    'unlocks',
    'ledger',
    'recipes',
    'consumerDemand',
    'stopBays',
    'stopQueues',
    'fleetViews',
    'rail',
    'railStations',
    'railDepots',
    'railBridges',
    'railTunnels',
    'railCrossings',
    'docks',
    'airports',
  ]) {
    delete raw[key];
  }
  raw.version = 7;
  return raw;
}

function toV6(state: GameState): Record<string, unknown> {
  const raw = toV7(state);
  raw.towns = (raw.towns as Array<Record<string, unknown>>).map((town) => ({
    id: town.id,
    name: town.name,
    tile: town.tile,
  }));
  raw.version = 6;
  return raw;
}

function toV5(state: GameState): Record<string, unknown> {
  const raw = toV6(state);
  delete raw.towns;
  raw.version = 5;
  return raw;
}

interface Fixture {
  readonly id: string;
  readonly version: 5 | 6 | 7 | typeof SAVE_VERSION;
  readonly raw: Record<string, unknown>;
  readonly json: string;
  readonly legacy: number | null;
}

let fixtureCache: Fixture[] | null = null;

function buildFixtures(): Fixture[] {
  if (fixtureCache) return fixtureCache;
  const fresh = Simulation.newGame(SEED);
  const played = buildPlayedGame(SEED);
  const fixtures: Fixture[] = [];
  for (const [label, sim] of [
    ['fresh', fresh],
    ['played', played],
  ] as const) {
    for (const version of [5, 6, 7] as const) {
      const raw =
        version === 5 ? toV5(sim.state) : version === 6 ? toV6(sim.state) : toV7(sim.state);
      fixtures.push({
        id: `v${version}-${label}`,
        version,
        raw,
        json: JSON.stringify(raw),
        legacy: version,
      });
    }
  }
  // Current-version fixtures come from validating a fresh and a played v7 save.
  for (const [label, raw] of [
    ['fresh', toV7(fresh.state)],
    ['played', toV7(played.state)],
  ] as const) {
    const current = validateGameState(JSON.parse(JSON.stringify(raw)));
    if (!current) throw new Error(`Could not build current ${label} fixture`);
    const currentRaw = cloneRaw(current);
    fixtures.push({
      id: `v${SAVE_VERSION}-${label}`,
      version: SAVE_VERSION,
      raw: currentRaw,
      json: JSON.stringify(currentRaw),
      legacy: null,
    });
  }
  fixtureCache = fixtures;
  return fixtures;
}

function fixture(id: string): Fixture {
  const found = buildFixtures().find((item) => item.id === id);
  if (!found) throw new Error(`Missing fixture ${id}`);
  return found;
}

function cloneFixture(item: Fixture): Record<string, unknown> {
  return JSON.parse(item.json) as Record<string, unknown>;
}

function storedKey(item: Fixture): string {
  return item.legacy === null ? CURRENT_KEY : legacyKey(item.legacy);
}

// Every rejected save must fail validation, fail migrateSave when it has a wrong version,
// and load with the exact invalid-save error under both current and legacy keys, without
// overwriting the stored value.
function expectRejectedSave(item: Fixture, label: string, bad: Record<string, unknown>): void {
  const json = JSON.stringify(bad);
  let validated: GameState | null = null;
  expect(() => {
    validated = validateGameState(JSON.parse(json));
  }).not.toThrow();
  if (validated !== null) throw new Error(`${item.id}: corrupt save (${label}) was accepted`);

  const storedKeyName = storedKey(item);
  const storage = installMemoryStorage();
  try {
    storage.store.set(storedKeyName, json);
    expect(hasSave()).toBe(true);
    expect(loadGame()).toEqual({ ok: false, error: INVALID_ERROR });
    expect(storage.store.get(storedKeyName)).toBe(json);
    if (storedKeyName !== CURRENT_KEY) expect(storage.store.has(CURRENT_KEY)).toBe(false);

    // The same save under the current key is also rejected cleanly.
    storage.store.clear();
    storage.store.set(CURRENT_KEY, json);
    expect(loadGame()).toEqual({ ok: false, error: INVALID_ERROR });
    expect(storage.store.get(CURRENT_KEY)).toBe(json);
  } finally {
    storage.restore();
  }
  if (label.length === 0) throw new Error('label required');
}

describe('QA-007 save fuzz and migration tests', () => {
  test('valid v5, v6 and v7 saves migrate through every step, validate and load', () => {
    const fixtures = buildFixtures();
    for (const version of [5, 6, 7] as const) {
      for (const label of ['fresh', 'played'] as const) {
        const item = fixture(`v${version}-${label}`);
        const parsed = cloneFixture(item);
        const before = JSON.stringify(parsed);

        // migrateSave walks the chain to the current version without mutating input.
        const migrated = migrateSave(parsed) as Record<string, unknown> | null;
        expect(migrated).not.toBeNull();
        expect(migrated!.version).toBe(SAVE_VERSION);
        expect(JSON.stringify(parsed)).toBe(before);

        // validateGameState migrates and validates old saves directly.
        const state = validateGameState(cloneFixture(item));
        if (!state) throw new Error(`${item.id} valid save was rejected`);
        expect(state.version).toBe(SAVE_VERSION);
        expect(state.mapSize).toBe(SETTINGS.mapSize);
        expect(state.day).toBe(parsed.day as number);
        expect(state.seed).toBe(parsed.seed as number);
        expect(state.industries).toEqual(parsed.industries as GameState['industries']);
        expect(state.nextId).toBeGreaterThanOrEqual(parsed.nextId as number);
        if (version === 5) {
          expect(state.towns.length).toBeGreaterThan(0);
        } else if (version === 6) {
          const rawTowns = parsed.towns as Array<Record<string, unknown>>;
          expect(state.towns.map((town) => town.id)).toEqual(rawTowns.map((town) => town.id));
        }
        if (label === 'played') {
          expect(state.vehicles.length).toBe(1);
          expect(state.vehicles[0]!.transport).toBe('truck');
        } else if (version === 7) {
          expect(state.vehicles).toEqual([]);
        }
        expect(validateGameState(JSON.parse(JSON.stringify(state)))).toEqual(state);

        // Save and load round trip through the public save entry points.
        const expected = JSON.stringify(state);
        const storage = installMemoryStorage();
        try {
          // Modern key: a legacy JSON under the current key is already migrated, so it validates.
          storage.store.set(CURRENT_KEY, JSON.stringify(state));
          const modern = loadGame();
          expect(modern.ok).toBe(true);
          if (modern.ok) expect(JSON.stringify(modern.state)).toBe(expected);

          // Legacy key only: loadGame migrates, validates and writes the current key.
          storage.store.clear();
          const oldKey = legacyKey(version);
          storage.store.set(oldKey, item.json);
          expect(hasSave()).toBe(true);
          const loaded = loadGame();
          expect(loaded.ok).toBe(true);
          if (!loaded.ok) continue;
          expect(loaded.state.version).toBe(SAVE_VERSION);
          expect(loaded.state).toEqual(state);
          expect(JSON.stringify(loaded.state)).toBe(expected);
          expect(storage.store.get(CURRENT_KEY)).toBe(expected);
          // The old save remains untouched as a backup.
          expect(storage.store.get(oldKey)).toBe(item.json);

          // Saving the loaded state and loading again stays identical.
          storage.store.clear();
          expect(saveGame(loaded.state)).toEqual({ ok: true });
          expect(storage.store.get(CURRENT_KEY)).toBe(expected);
          const again = loadGame();
          expect(again.ok).toBe(true);
          if (again.ok) expect(JSON.stringify(again.state)).toBe(expected);
        } finally {
          storage.restore();
        }
      }
    }
  });

  test('fuzz: truncated saves are rejected cleanly under current and legacy keys', () => {
    const rng = makeRng(0x72756e63);
    const items = [fixture('v5-played'), fixture('v6-played'), fixture('v7-played'), fixture(`v${SAVE_VERSION}-played`)];
    for (const item of items) {
      const json = item.json;
      const lengths = new Set<number>([0, 1, 2, json.length - 1, json.length - 2, Math.floor(json.length / 3)]);
      for (let i = 0; i < 18; i++) lengths.add(Math.floor(rng() * json.length));
      for (const length of lengths) {
        if (length >= json.length) continue;
        const cut = json.slice(0, Math.max(0, length));
        // Truncating a compact JSON object always breaks the document.
        let parsed: unknown = Symbol('unparsed');
        let parseFailed = false;
        try {
          parsed = JSON.parse(cut);
        } catch {
          parseFailed = true;
        }
        if (!parseFailed) {
          // If some cut still parses, it must never validate.
          expect(validateGameState(parsed)).toBeNull();
        }
        const storage = installMemoryStorage();
        try {
          for (const key of [storedKey(item), CURRENT_KEY]) {
            storage.store.clear();
            storage.store.set(key, cut);
            if (cut.length > 0) expect(hasSave()).toBe(true);
            expect(loadGame()).toEqual({ ok: false, error: INVALID_ERROR });
            expect(storage.store.get(key)).toBe(cut);
            expect(storage.store.has(CURRENT_KEY) && key !== CURRENT_KEY).toBe(false);
          }
        } finally {
          storage.restore();
        }
      }

      // Random chunk deletion and trailing garbage keep the save invalid.
      for (let i = 0; i < 8; i++) {
        const start = Math.floor(rng() * json.length);
        const end = Math.min(json.length, start + 1 + Math.floor(rng() * Math.min(64, json.length - start)));
        const mangled = json.slice(0, start) + json.slice(end);
        const storage = installMemoryStorage();
        try {
          storage.store.set(CURRENT_KEY, mangled);
          expect(loadGame()).toEqual({ ok: false, error: INVALID_ERROR });
        } finally {
          storage.restore();
        }
      }
    }
  });

  test('fuzz: missing-field and corrupt-value saves are rejected cleanly', () => {
    const fixtures = buildFixtures();
    const requiredSubset = ['mapSize', 'heights', 'roads', 'money', 'buildSpend', 'day', 'tickInDay', 'seed', 'industries'];
    for (const item of fixtures) {
      // Probe every top-level key by deleting it: required fields must reject the save.
      const requiredKeys: string[] = [];
      for (const key of Object.keys(item.raw)) {
        const tampered = cloneFixture(item);
        delete tampered[key];
        let result: GameState | null = null;
        expect(() => {
          result = validateGameState(tampered);
        }).not.toThrow();
        if (result === null) {
          requiredKeys.push(key);
          expectRejectedSave(item, `missing ${key}`, tampered);
        }
      }
      for (const key of requiredSubset) {
        expect(requiredKeys).toContain(key);
      }
      if (item.version === SAVE_VERSION) {
        for (const key of ['company', 'ledger', 'unlocks', 'vehicles', 'routes', 'groups', 'towns', 'truck', 'nextId']) {
          expect(requiredKeys).toContain(key);
        }
      }
      // v6 treats a missing town list as empty (towns are generated/derived), while v7 and
      // current saves require the town list.
      if (item.version === 7 || item.version === SAVE_VERSION) expect(requiredKeys).toContain('towns');
      expect(requiredKeys).toContain('version');

      // Targeted corrupt values across every version.
      const corrupt: Array<[string, (raw: Record<string, unknown>) => void]> = [
        ['version missing', (raw) => void delete raw.version],
        ['version string', (raw) => void (raw.version = String(raw.version))],
        ['version float', (raw) => void (raw.version = Number(raw.version) + 0.5)],
        ['mapSize zero', (raw) => void (raw.mapSize = 0)],
        ['mapSize wrong', (raw) => void (raw.mapSize = SETTINGS.mapSize - 1)],
        ['mapSize string', (raw) => void (raw.mapSize = 'huge')],
        ['heights empty', (raw) => void (raw.heights = [])],
        ['heights null', (raw) => void (raw.heights = null)],
        ['heights bad entry', (raw) => {
          const heights = [...(raw.heights as unknown[])];
          heights[0] = 'high';
          raw.heights = heights;
        }],
        ['roads empty', (raw) => void (raw.roads = [])],
        ['roads bad entry', (raw) => {
          const roads = [...(raw.roads as unknown[])];
          roads[0] = 1;
          raw.roads = roads;
        }],
        ['money string', (raw) => void (raw.money = 'rich')],
        ['money null', (raw) => void (raw.money = null)],
        ['buildSpend negative', (raw) => void (raw.buildSpend = -1)],
        ['day negative', (raw) => void (raw.day = -1)],
        ['tickInDay too high', (raw) => void (raw.tickInDay = SETTINGS.ticksPerDay)],
        ['seed string', (raw) => void (raw.seed = 'seed')],
        ['industries string', (raw) => void (raw.industries = 'farms')],
        ['industries empty', (raw) => void (raw.industries = [])],
        ['depots string', (raw) => void (raw.depots = 'depots')],
        ['stations string', (raw) => void (raw.stations = 'stations')],
        ['truck string', (raw) => void (raw.truck = 'truck')],
      ];
      if (item.version === SAVE_VERSION) {
        corrupt.push(
          ['company null', (raw) => void (raw.company = null)],
          ['ledger string', (raw) => void (raw.ledger = 'ledger')],
          ['unlocks null', (raw) => void (raw.unlocks = null)],
          ['vehicles string', (raw) => void (raw.vehicles = 'vehicles')],
          ['routes null', (raw) => void (raw.routes = null)],
          ['groups object', (raw) => void (raw.groups = {})],
          ['nextId zero', (raw) => void (raw.nextId = 0)],
          ['nextId float', (raw) => void (raw.nextId = 1.5)],
        );
      }
      // Note: a v6 save with a missing or non-list towns field is rebuilt by the v6 -> v7
      // migration (towns are derived deterministically), so it is not a corrupt save.
      if (item.version === 7) {
        corrupt.push(['v7 towns string', (raw) => void (raw.towns = 'towns')]);
        corrupt.push(['v7 town bad kind', (raw) => {
          const towns = (raw.towns as Array<Record<string, unknown>>).map((town) => ({ ...town }));
          towns[0]!.kind = 'megalopolis';
          raw.towns = towns;
        }]);
      }
      for (const [label, mutate] of corrupt) {
        const bad = cloneFixture(item);
        mutate(bad);
        expectRejectedSave(item, label, bad);
      }

      // Seeded fuzz: random top-level field corruptions never throw; any accepted result
      // must still be a valid, idempotent current save.
      const rng = makeRng((0x9a007 + item.version * 7919) >>> 0);
      const keys = Object.keys(item.raw);
      const badValues: unknown[] = [null, 'corrupt', -1e9, 0.5, true, [], {}, ['x'], { bad: true }];
      for (let i = 0; i < 24; i++) {
        const bad = cloneFixture(item);
        const key = pick(rng, keys);
        const roll = rng();
        if (roll < 0.35) {
          delete bad[key];
        } else {
          bad[key] = pick(rng, badValues);
        }
        let result: GameState | null = null;
        expect(() => {
          result = validateGameState(bad);
        }).not.toThrow();
        if (result !== null) {
          const again = validateGameState(JSON.parse(JSON.stringify(result)));
          expect(again).not.toBeNull();
          expect(JSON.stringify(again)).toBe(JSON.stringify(result));
        } else {
          expect(loadGameSafely(JSON.stringify(bad))).toEqual({ ok: false, error: INVALID_ERROR });
        }
      }
    }
  });

  function loadGameSafely(json: string): ReturnType<typeof loadGame> {
    const storage = installMemoryStorage();
    try {
      storage.store.set(CURRENT_KEY, json);
      return loadGame();
    } finally {
      storage.restore();
    }
  }

  test('fuzz: wrong-version and random-garbage saves fail cleanly without throwing', () => {
    const current = fixture(`v${SAVE_VERSION}-played`).raw;

    // Explicit wrong versions: too old, too new, fractional, string, null, boolean, missing.
    const wrongVersions: unknown[] = [
      4,
      0,
      -1,
      -100,
      SAVE_VERSION + 1,
      SAVE_VERSION + 99,
      5.5,
      14.5,
      '5',
      String(SAVE_VERSION),
      null,
      true,
      false,
      [],
      {},
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const version of wrongVersions) {
      const bad = JSON.parse(JSON.stringify(current)) as Record<string, unknown>;
      if (version === undefined) delete bad.version;
      else bad.version = version;
      expect(migrateSave(bad)).toBeNull();
      expect(validateGameState(bad)).toBeNull();
      expect(loadGameSafely(JSON.stringify(bad))).toEqual({ ok: false, error: INVALID_ERROR });
      // Under a legacy key too.
      const storage = installMemoryStorage();
      try {
        storage.store.set(legacyKey(5), JSON.stringify(bad));
        expect(hasSave()).toBe(true);
        expect(loadGame()).toEqual({ ok: false, error: INVALID_ERROR });
      } finally {
        storage.restore();
      }
    }

    // Seeded fuzz of wrong numeric versions outside the supported 5..current range.
    const rng = makeRng(0x5704e5);
    for (let i = 0; i < 60; i++) {
      let version: number;
      const roll = rng();
      if (roll < 0.4) version = Math.floor(rng() * 5);
      else if (roll < 0.8) version = SAVE_VERSION + 1 + Math.floor(rng() * 200);
      else version = rng() * 30 - 5;
      version = Math.round(version * 2) / 2; // integers and half steps
      const bad = JSON.parse(JSON.stringify(current)) as Record<string, unknown>;
      bad.version = version;
      if (Number.isInteger(version) && version >= 5 && version <= SAVE_VERSION) continue;
      expect(migrateSave(bad)).toBeNull();
      expect(validateGameState(bad)).toBeNull();
    }

    // migrateSave and validateGameState accept arbitrary JSON values without throwing.
    const values: unknown[] = [
      null,
      undefined,
      'save',
      42,
      true,
      [],
      [1, 2, 3],
      {},
      { version: 5 },
      { version: SAVE_VERSION },
      { version: 5, seed: SEED },
      { height: [1, 2, 3], version: 5 },
    ];
    for (const value of values) {
      expect(() => migrateSave(value)).not.toThrow();
      expect(() => validateGameState(value)).not.toThrow();
      expect(validateGameState(value)).toBeNull();
    }

    // Seeded random JSON generator: never throws; any accepted value re-validates.
    const randValue = (depth: number): unknown => {
      const roll = rng();
      if (depth <= 0 || roll < 0.35) {
        return pick(rng, [null, true, false, 0, -1, 0.5, SETTINGS.mapSize, 'x', '']);
      }
      if (roll < 0.6) {
        const length = Math.floor(rng() * 4);
        const array: unknown[] = [];
        for (let i = 0; i < length; i++) array.push(randValue(depth - 1));
        return array;
      }
      const object: Record<string, unknown> = {};
      const keys = ['version', 'seed', 'mapSize', 'heights', 'money', 'day', 'data'];
      const count = Math.floor(rng() * 4);
      for (let i = 0; i < count; i++) object[pick(rng, keys)] = randValue(depth - 1);
      return object;
    };
    for (let i = 0; i < 120; i++) {
      const value = randValue(3);
      let migrated: unknown = Symbol('migrated');
      let state: GameState | null = null;
      expect(() => {
        migrated = migrateSave(value);
      }).not.toThrow();
      expect(() => {
        state = validateGameState(value);
      }).not.toThrow();
      if (state !== null) {
        expect((state as GameState).version).toBe(SAVE_VERSION);
        expect(validateGameState(JSON.parse(JSON.stringify(state)))).toEqual(state);
      }
      if (migrated !== null) {
        expect(typeof migrated).toBe('object');
        const record = migrated as Record<string, unknown>;
        expect(record.version).toBe(SAVE_VERSION);
      }
    }

    // Random junk strings never produce a loaded game.
    const junkChars = '{}[]",:0123456789abcxyz \\/\t\n';
    for (let i = 0; i < 80; i++) {
      const length = Math.floor(rng() * 60);
      let junk = '';
      for (let c = 0; c < length; c++) junk += junkChars[Math.floor(rng() * junkChars.length)];
      let parsed: unknown = Symbol('unparsed');
      let parseFailed = false;
      try {
        parsed = JSON.parse(junk);
      } catch {
        parseFailed = true;
      }
      if (!parseFailed) {
        expect(validateGameState(parsed)).toBeNull();
      }
      expect(loadGameSafely(junk)).toEqual({ ok: false, error: INVALID_ERROR });
    }
  });
});
