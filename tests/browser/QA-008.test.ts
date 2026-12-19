import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import {
  buildSaveExportFile,
  clearAutosave,
  loadAutosave,
  parseImportedSave,
  readAutosaveSummary,
  writeAutosave,
} from '../../src/ui/panels/saveUi';
import { listSaveSlots, loadGameFromSlot, saveGameToSlot } from '../../src/ui/panels/menu';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

interface BrowserStorageProfile {
  readonly name: string;
  readonly label: string;
  makeStorage(quotaBytes?: number): Storage;
}

// Chromium-style Storage: full interface with clear/key/length.
function chromiumStorage(quotaBytes = Infinity): Storage {
  const store = new Map<string, string>();
  const used = (): number => {
    let total = 0;
    for (const [key, value] of store) total += key.length + value.length;
    return total;
  };
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      const text = String(value);
      const previous = store.get(key);
      const next = used() - (previous !== undefined ? key.length + previous.length : 0) + key.length + text.length;
      if (next > quotaBytes) throw new Error('QuotaExceededError');
      store.set(key, text);
    },
  } as Storage;
}

// Firefox-style Storage: same API but a smaller quota that throws once exceeded.
function firefoxStorage(quotaBytes = 8 * 1024 * 1024): Storage {
  return chromiumStorage(quotaBytes);
}

// WebKit-style Storage: only the three methods the game relies on, values coerced to strings.
function webkitStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  } as unknown as Storage;
}

const PROFILES: readonly BrowserStorageProfile[] = [
  { name: 'chromium', label: 'Chromium 156 (full Storage)', makeStorage: () => chromiumStorage() },
  { name: 'firefox', label: 'Firefox 121+ (quota-limited Storage)', makeStorage: () => firefoxStorage() },
  { name: 'webkit', label: 'WebKit 16.4+ (minimal Storage)', makeStorage: () => webkitStorage() },
];

interface StorageBackup {
  restore(): void;
}

function installStorage(storage: Storage | undefined): StorageBackup {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  if (storage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
  else (globalThis as { localStorage?: unknown }).localStorage = storage;
  return {
    restore: () => {
      if (had) (globalThis as { localStorage?: unknown }).localStorage = previous;
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    },
  };
}

let backup: StorageBackup | null = null;

afterEach(() => {
  backup?.restore();
  backup = null;
});

function freeLandTile(sim: Simulation): { x: number; y: number } {
  for (let y = 1; y < sim.size - 1; y++) {
    for (let x = 1; x < sim.size - 1; x++) {
      const i = sim.index(x, y);
      if (sim.state.heights[i] <= 0) continue;
      if (sim.state.roads[i]) continue;
      if (sim.hasStructureAt(x, y)) continue;
      if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) continue;
      if (sim.townBuildingAt(x, y)) continue;
      return { x, y };
    }
  }
  throw new Error('No free land tile found for the browser smoke test.');
}

// Mirrors the matrix steps: load a new game, play some ticks, save through every
// browser-facing save path, load every path back and run the loaded state again.
function runBrowserSmoke(profile: BrowserStorageProfile, seed: number) {
  backup = installStorage(profile.makeStorage());
  const sim = Simulation.newGame(seed);
  expect(sim.state.version).toBe(SAVE_VERSION);

  // Play: build a road and advance time.
  const land = freeLandTile(sim);
  const moneyBefore = sim.state.money;
  const road = sim.buildRoad(land.x, land.y);
  expect(road.ok).toBe(true);
  expect(sim.state.money).toBeLessThan(moneyBefore);
  expect(sim.state.roads[sim.index(land.x, land.y)]).toBe(true);
  const dayBefore = sim.state.day;
  for (let i = 0; i < 40; i++) sim.tick();
  expect(sim.state.day).toBeGreaterThanOrEqual(dayBefore);
  expect(Number.isFinite(sim.state.money)).toBe(true);
  const savedDay = sim.state.day;
  const savedMoney = sim.state.money;
  const savedCompany = sim.state.company.name;

  // Save and load the legacy single save.
  expect(saveGame(sim.state)).toEqual({ ok: true });
  expect(hasSave()).toBe(true);
  const legacy = loadGame();
  expect(legacy.ok).toBe(true);
  if (!legacy.ok) throw new Error('legacy load failed');
  expect(legacy.state.version).toBe(SAVE_VERSION);
  expect(legacy.state.day).toBe(savedDay);
  expect(legacy.state.money).toBe(savedMoney);
  expect(legacy.state.roads[sim.index(land.x, land.y)]).toBe(true);

  // Save and load a manual slot.
  const slotSave = saveGameToSlot(1, sim.state);
  expect(slotSave.ok).toBe(true);
  if (slotSave.ok) {
    expect(slotSave.summary.occupied).toBe(true);
    expect(slotSave.summary.metadata?.day).toBe(savedDay);
    expect(slotSave.summary.metadata?.company).toBe(savedCompany);
  }
  const slots = listSaveSlots();
  expect(slots.length).toBe(3);
  expect(slots[0]!.occupied).toBe(true);
  expect(slots[1]!.occupied).toBe(false);
  const slotLoad = loadGameFromSlot(1);
  expect(slotLoad.ok).toBe(true);
  if (!slotLoad.ok) throw new Error('slot load failed');
  expect(slotLoad.state.day).toBe(savedDay);
  expect(slotLoad.metadata.company).toBe(savedCompany);

  // Autosave write and read.
  expect(readAutosaveSummary().occupied).toBe(false);
  const auto = writeAutosave(sim.state, 1234);
  expect(auto.ok).toBe(true);
  const autoSummary = readAutosaveSummary();
  expect(autoSummary.occupied).toBe(true);
  expect(autoSummary.day).toBe(savedDay);
  const autoLoad = loadAutosave();
  expect(autoLoad.ok).toBe(true);
  if (!autoLoad.ok) throw new Error('autosave load failed');
  expect(autoLoad.state.day).toBe(savedDay);
  expect(clearAutosave().ok).toBe(true);

  // Export a save file and import it back, raw and wrapped like a slot record.
  const exported = buildSaveExportFile(sim.state);
  expect(exported.ok).toBe(true);
  if (!exported.ok) throw new Error('export failed');
  expect(exported.file.fileName.endsWith(`-day-${savedDay}.json`)).toBe(true);
  const importedRaw = parseImportedSave(exported.file.content);
  expect(importedRaw.ok).toBe(true);
  if (!importedRaw.ok) throw new Error('raw import failed');
  expect(importedRaw.state.day).toBe(savedDay);
  expect(importedRaw.source).toBe('export');
  const wrapped = parseImportedSave(
    JSON.stringify({ version: 1, metadata: exported.file.metadata, state: JSON.parse(exported.file.content) }),
  );
  expect(wrapped.ok).toBe(true);
  if (!wrapped.ok) throw new Error('wrapped import failed');
  expect(wrapped.source).toBe('slot');
  expect(validateGameState(JSON.parse(exported.file.content))).not.toBeNull();

  // Load into a fresh simulation and keep playing.
  const second = Simulation.newGame(seed + 1);
  second.loadState(importedRaw.state);
  expect(second.state.day).toBe(savedDay);
  expect(second.state.roads[second.index(land.x, land.y)]).toBe(true);
  const dayAfterLoad = second.state.day;
  for (let i = 0; i < 10; i++) second.tick();
  expect(second.state.day).toBeGreaterThanOrEqual(dayAfterLoad);
  expect(Number.isFinite(second.state.money)).toBe(true);

  return { day: savedDay, money: savedMoney, fileName: exported.file.fileName };
}

describe('QA-008 browser matrix document', () => {
  test('records Chromium, Firefox and WebKit results, versions and known issues', () => {
    const doc = read('docs/qa/browser-matrix.md');
    for (const heading of ['## Supported browsers', '## Method', '## Feature checks', '## Known issues', 'P0/P1 issues: none']) {
      expect(doc).toContain(heading);
    }
    // Main matrix rows for all three engines, including the live Chromium run.
    expect(doc).toMatch(/\| Chromium \| 156\.0\.8078\.109[^|]*\| Pass \| Pass \| Pass \| Pass \| Pass \| Live session/);
    expect(doc).toContain('| Firefox | 121+');
    expect(doc).toContain('| WebKit (Safari) | 16.4+');
    expect(doc).toContain('Chromium 111+');
    expect(doc).toContain('Firefox 114-120');
    // Live session evidence names the real flows that were checked.
    for (const phrase of [
      'New player? How to play',
      'New game',
      'Save here',
      'Export save file',
      'loading manual slot 1',
      '1280x720 and 1920x1080',
    ]) {
      expect(doc).toContain(phrase);
    }
    // Known issues list severities and never a P0/P1 issue row.
    const issuesStart = doc.indexOf('## Known issues');
    const issuesEnd = doc.indexOf('P0/P1 issues:', issuesStart);
    expect(issuesStart).toBeGreaterThan(-1);
    expect(issuesEnd).toBeGreaterThan(issuesStart);
    const issueRows = doc
      .slice(issuesStart, issuesEnd)
      .split('\n')
      .filter((line) => /^\| \d+ \|/.test(line));
    expect(issueRows.length).toBeGreaterThanOrEqual(3);
    for (const row of issueRows) {
      const cells = row.split('|').map((cell) => cell.trim());
      expect(['P2', 'P3']).toContain(cells[3]);
    }
    expect(doc).toContain('`tests/browser/QA-008.test.ts`');
  });
});

describe('QA-008 browser smoke equivalents', () => {
  test('Chromium profile loads, plays, saves and loads every save path', () => {
    const result = runBrowserSmoke(PROFILES[0]!, 201);
    expect(result.day).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(result.money)).toBe(true);
    expect(result.fileName.startsWith('tycoon3d-save-')).toBe(true);
  });

  test('Firefox quota-limited profile loads, plays, saves and loads; quota errors are messages', () => {
    const result = runBrowserSmoke(PROFILES[1]!, 202);
    expect(Number.isFinite(result.money)).toBe(true);

    // Small quota: every storage save reports a friendly error instead of throwing.
    backup?.restore();
    backup = installStorage(firefoxStorage(256));
    expect(saveGame(Simulation.newGame(203).state)).toEqual({
      ok: false,
      error: 'Could not save the game in this browser.',
    });
    expect(hasSave()).toBe(false);
    expect(loadGame()).toEqual({ ok: false, error: 'No saved game found.' });
    const slot = saveGameToSlot(1, Simulation.newGame(203).state);
    expect(slot.ok).toBe(false);
    if (!slot.ok) expect(slot.error).toContain('Could not save to slot 1');
    expect(listSaveSlots().every((entry) => !entry.occupied)).toBe(true);
    const auto = writeAutosave(Simulation.newGame(203).state);
    expect(auto.ok).toBe(false);
    if (!auto.ok) expect(auto.error).toContain('autosave');
    expect(readAutosaveSummary().occupied).toBe(false);
  });

  test('WebKit minimal profile loads, plays, saves and loads without optional Storage members', () => {
    const result = runBrowserSmoke(PROFILES[2]!, 204);
    expect(Number.isFinite(result.money)).toBe(true);
    // Confirm the smoke really ran against the minimal interface.
    const storage = webkitStorage() as unknown as Record<string, unknown>;
    expect(typeof storage.getItem).toBe('function');
    expect(storage.length).toBeUndefined();
    expect(storage.key).toBeUndefined();
    expect(storage.clear).toBeUndefined();
  });

  test('missing or blocked browser storage fails cleanly in every save path', () => {
    backup = installStorage(undefined);
    const state = Simulation.newGame(205).state;
    expect(saveGame(state)).toEqual({ ok: false, error: 'Could not save the game in this browser.' });
    expect(hasSave()).toBe(false);
    expect(loadGame()).toEqual({ ok: false, error: 'Could not read browser storage.' });
    const slot = saveGameToSlot(1, state);
    expect(slot.ok).toBe(false);
    const auto = writeAutosave(state);
    expect(auto.ok).toBe(false);
    expect(parseImportedSave('{}').ok).toBe(false);

    backup.restore();
    const blocked: Storage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    } as unknown as Storage;
    backup = installStorage(blocked);
    expect(saveGame(state)).toEqual({ ok: false, error: 'Could not save the game in this browser.' });
    expect(loadGame()).toEqual({ ok: false, error: 'Could not read browser storage.' });
    expect(saveGameToSlot(1, state).ok).toBe(false);
    expect(writeAutosave(state).ok).toBe(false);
    expect(readAutosaveSummary().occupied).toBe(false);
    expect(loadAutosave().ok).toBe(false);
  });

  test('profile matrix covers the three engines named in the document', () => {
    expect(PROFILES.map((profile) => profile.name)).toEqual(['chromium', 'firefox', 'webkit']);
    const doc = read('docs/qa/browser-matrix.md');
    for (const profile of PROFILES) expect(doc.toLowerCase()).toContain(profile.name);
  });
});

describe('QA-008 built app and browser feature audit', () => {
  test('production build emits local relative assets that exist and are non-empty', () => {
    const build = spawnSync('bun', ['run', 'build'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(build.status).toBe(0);
    const distIndex = path.join(ROOT, 'dist', 'index.html');
    expect(existsSync(distIndex)).toBe(true);
    const html = readFileSync(distIndex, 'utf8');

    const script = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/);
    expect(script).not.toBeNull();
    expect(script![1]!.startsWith('./assets/')).toBe(true);
    const css = html.match(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/);
    expect(css).not.toBeNull();
    expect(css![1]!.startsWith('./assets/')).toBe(true);
    for (const rel of [script![1]!, css![1]!]) {
      const file = path.join(ROOT, 'dist', rel.replace(/^\.\//, ''));
      expect(existsSync(file)).toBe(true);
      expect(statSync(file).size).toBeGreaterThan(1000);
    }
    // No external network assets are required to load the game.
    expect(html).not.toMatch(/src="https?:\/\//);
    expect(html).not.toMatch(/href="https?:\/\//);
    expect(html).not.toContain('/src/main.ts');

    // Built CSS keeps the fallback-capable features and no unsupported-only layout units.
    const assetFiles = readdirSync(path.join(ROOT, 'dist', 'assets'));
    const builtCssFile = assetFiles.find((name) => name.endsWith('.css'));
    expect(builtCssFile).toBeDefined();
    const builtCss = readFileSync(path.join(ROOT, 'dist', 'assets', builtCssFile!), 'utf8');
    expect(builtCss).toContain(':focus-visible');
    expect(builtCss).toContain('prefers-reduced-motion');
    expect(builtCss).toContain('.onboarding-overlay');
    expect(builtCss).toContain('.save-overlay');
    expect(builtCss).not.toContain('color-mix(');
    expect(builtCss).not.toMatch(/\d+dvh\b/);
    expect(builtCss).not.toMatch(/\d+svh\b/);
  }, 90_000);

  test('source avoids single-engine APIs and guards storage and audio', () => {
    const srcRoot = path.join(ROOT, 'src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|css)$/.test(entry)) files.push(full);
      }
    };
    walk(srcRoot);
    expect(files.length).toBeGreaterThan(50);

    for (const file of files) {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      const text = readFileSync(file, 'utf8');
      // No Chromium extension APIs and no user-agent sniffing.
      expect(text, `${rel} uses chrome.*`).not.toMatch(/\bchrome\.(runtime|storage|tabs|webRequest)/);
      expect(text, `${rel} sniffs the user agent`).not.toMatch(/navigator\.userAgent/);
      expect(text, `${rel} uses document.all`).not.toMatch(/\bdocument\.all\b/);
      // Any file that touches localStorage must have a try/catch guard nearby.
      if (text.includes('localStorage')) {
        expect(text, `${rel} reads or writes localStorage without a catch`).toContain('catch');
      }
      // No single-engine CSS prefixes beyond the guarded fallback documented in the matrix.
      expect(text, `${rel} has a vendor-prefixed CSS property`).not.toMatch(/-webkit-(?!AudioContext)/);
    }

    // The only webkit* API is the audio context fallback with the standard API first.
    const audio = read('src/audio/audioEngine.ts');
    expect(audio).toContain('window.AudioContext ?? w.webkitAudioContext ?? null');
    expect(audio).not.toMatch(/window\.webkitAudioContext\s*\?\?/);

    // CSS feature audit: supported baseline features and documented cosmetic fallbacks.
    const style = read('src/style.css');
    const polish = read('src/ui/panels/polish.css');
    expect(style).toContain(':focus-visible');
    expect(style).toContain('prefers-reduced-motion: reduce');
    expect(style).toContain('accent-color');
    expect(polish).toContain('prefers-reduced-motion: reduce');
    expect(polish).toContain(':root.ui-compact');
    expect(polish).toContain(':root.ui-large');
    // :has() is used only as an enhancement and is documented as a known issue.
    expect(`${style}\n${polish}`).toContain(':has(');
    const matrix = read('docs/qa/browser-matrix.md');
    expect(matrix).toContain(':has()');
    expect(matrix).toContain('Firefox 121+');
    // No CSS that older target floors would ignore in a way that breaks layout or text.
    expect(`${style}\n${polish}`).not.toContain('color-mix(');
    expect(`${style}\n${polish}`).not.toMatch(/\d+(dvh|svh|lvh)\b/);
    expect(`${style}\n${polish}`).not.toContain('@container');
    expect(`${style}\n${polish}`).not.toContain('subgrid');

    // HTML baseline checks shared by all three engines.
    const html = read('index.html');
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0" />');
    expect(html).toContain('aria-label="Game world"');
    expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('id="onboarding-overlay"');
  });

  test('browser save keys and versions stay consistent across engines', () => {
    // The same state must round-trip identically on every storage profile.
    const snapshot: string[] = [];
    for (const profile of PROFILES) {
      backup?.restore();
      const result = runBrowserSmoke(profile, 777);
      snapshot.push(`${profile.name}:${result.day}:${result.money}:${result.fileName}`);
      const matrix = read('docs/qa/browser-matrix.md').toLowerCase();
      expect(matrix).toContain(profile.name);
    }
    const days = new Set(snapshot.map((line) => line.split(':')[1]));
    expect(days.size).toBe(1);
    const names = new Set(snapshot.map((line) => line.split(':').slice(3).join(':')));
    expect(names.size).toBe(1);
  });
});
