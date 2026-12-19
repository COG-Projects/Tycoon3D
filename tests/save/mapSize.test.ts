import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { MAP_SIZES, SETTINGS } from '../../src/data/settings';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { createNewGameStateWithMapSize } from '../../src/sim/world/mapSize';
import {
  buildSaveExportFile,
  clearAutosave,
  loadAutosave,
  parseImportedSave,
  readAutosaveSummary,
  writeAutosave,
} from '../../src/ui/panels/saveUi';
import { deleteSaveSlot, loadGameFromSlot, saveGameToSlot } from '../../src/ui/panels/menu';

// FND-035: every save path accepts a 256x256 game through the normal save API.

interface MemoryStorage {
  store: Map<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  key(index: number): string | null;
  readonly length: number;
}

let previousStorage: unknown;
let storage: MemoryStorage;

function installStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mock: MemoryStorage = {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
}

beforeEach(() => {
  storage = installStorage();
});

afterEach(() => {
  clearAutosave();
  if (previousStorage === undefined) {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  } else {
    Object.defineProperty(globalThis, 'localStorage', {
      value: previousStorage,
      configurable: true,
      writable: true,
    });
  }
  previousStorage = undefined;
});

describe('FND-035 both map sizes in every save path', () => {
  test('the v14 validator accepts 128 and 256 saves without touching SETTINGS', () => {
    for (const size of MAP_SIZES) {
      const state = createNewGameStateWithMapSize(size, 2024);
      expect(state.mapSize).toBe(size);
      const parsed: unknown = JSON.parse(JSON.stringify(state));
      const validated = validateGameState(parsed);
      expect(validated).not.toBeNull();
      expect(validated?.mapSize).toBe(size);
      expect(validated?.heights).toHaveLength(size * size);
      expect(SETTINGS.mapSize).toBe(128);
    }
  });

  test('validateGameState rejects corrupt 256 saves and unsupported sizes', () => {
    const state = createNewGameStateWithMapSize(256, 2024);
    const parsed = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;

    expect(validateGameState({ ...parsed, heights: (parsed.heights as number[]).slice(0, 4) })).toBeNull();
    expect(validateGameState({ ...parsed, roads: (parsed.roads as boolean[]).slice(0, 4) })).toBeNull();
    expect(validateGameState({ ...parsed, mapSize: 192 })).toBeNull();
    expect(validateGameState({ ...parsed, mapSize: 256 * 256 })).toBeNull();
    expect(validateGameState({ ...parsed, mapSize: '256' })).toBeNull();
    expect(SETTINGS.mapSize).toBe(128);
  });

  test('saveGame and loadGame round-trip a 256x256 game', () => {
    const state = createNewGameStateWithMapSize(256, 4242);
    expect(saveGame(state)).toEqual({ ok: true });
    const loaded = loadGame();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.mapSize).toBe(256);
    expect(loaded.state.heights).toHaveLength(256 * 256);
    expect(loaded.state.roads).toHaveLength(256 * 256);
    expect(loaded.state.heights).toEqual(state.heights);
    expect(loaded.state.industries).toEqual(state.industries);
    expect(loaded.state.towns).toEqual(state.towns);
    expect(SETTINGS.mapSize).toBe(128);

    // A corrupt stored 256 save is refused on load.
    const key = [...storage.store.keys()][0];
    const raw = JSON.parse(storage.store.get(key)!) as Record<string, unknown>;
    raw.heights = (raw.heights as number[]).slice(0, 10);
    storage.store.set(key, JSON.stringify(raw));
    expect(loadGame().ok).toBe(false);
    expect(SETTINGS.mapSize).toBe(128);
  });

  test('manual save slots accept and load a 256x256 game and reject corrupt 256 data', () => {
    const state = createNewGameStateWithMapSize(256, 777);
    const saved = saveGameToSlot(1, state);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.summary.occupied).toBe(true);

    const loaded = loadGameFromSlot(1);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.mapSize).toBe(256);
    expect(loaded.state.heights).toEqual(state.heights);
    expect(SETTINGS.mapSize).toBe(128);

    // Corrupt the stored slot record and confirm the slot load rejects it.
    const recordKey = [...storage.store.keys()].find((key) => key.includes('slot'));
    expect(recordKey).toBeTruthy();
    const record = JSON.parse(storage.store.get(recordKey!)!) as {
      state: Record<string, unknown>;
    };
    record.state.mapSize = 192;
    storage.store.set(recordKey!, JSON.stringify(record));
    expect(loadGameFromSlot(1).ok).toBe(false);
    expect(deleteSaveSlot(1).ok).toBe(true);
  });

  test('export and import accept a 256x256 game and reject corrupt 256 files', () => {
    const state = createNewGameStateWithMapSize(256, 999);
    const exported = buildSaveExportFile(state);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.file.day).toBe(state.day);

    const imported = parseImportedSave(exported.file.content);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.source).toBe('export');
    expect(imported.state.mapSize).toBe(256);
    expect(imported.state.heights).toHaveLength(256 * 256);
    expect(SETTINGS.mapSize).toBe(128);

    const corrupt = JSON.parse(exported.file.content) as Record<string, unknown>;
    corrupt.heights = (corrupt.heights as number[]).slice(0, 3);
    expect(parseImportedSave(JSON.stringify(corrupt)).ok).toBe(false);
    expect(SETTINGS.mapSize).toBe(128);
  });

  test('autosave writes, loads and reports a 256x256 game and rejects corrupt 256 autosaves', () => {
    const state = createNewGameStateWithMapSize(256, 1234);
    const written = writeAutosave(state, 1_700_000_000_000);
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.summary.occupied).toBe(true);

    const summary = readAutosaveSummary();
    expect(summary.occupied).toBe(true);

    const loaded = loadAutosave();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.mapSize).toBe(256);
    expect(loaded.state.heights).toHaveLength(256 * 256);
    expect(SETTINGS.mapSize).toBe(128);

    const autosaveKey = [...storage.store.keys()].find((key) => key.includes('autosave'));
    expect(autosaveKey).toBeTruthy();
    const record = JSON.parse(storage.store.get(autosaveKey!)!) as {
      state: Record<string, unknown>;
    };
    record.state.roads = [];
    storage.store.set(autosaveKey!, JSON.stringify(record));
    expect(loadAutosave().ok).toBe(false);
    expect(SETTINGS.mapSize).toBe(128);
  });
});
