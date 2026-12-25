import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';
import {
  AUTOSAVE_INTERVAL_DAYS,
  AUTOSAVE_KEY,
  AutosaveScheduler,
  buildSaveExportFile,
  clearAutosave,
  downloadSaveFile,
  loadAutosave,
  MAX_IMPORT_BYTES,
  parseImportedSave,
  readAutosaveSummary,
  SaveUiController,
  writeAutosave,
  type SaveUiCallbacks,
} from '../../src/ui/panels/saveUi';
import { listSaveSlots, slotStorageKey } from '../../src/ui/panels/menu';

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
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

class FakeElement {
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  disabled = false;
  type = '';
  value = '';
  files: Array<{ name: string; size: number; text: () => Promise<string> }> | null = null;
  clickCount = 0;
  readonly classList = new FakeClassList(this);

  constructor(
    readonly tagName: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      node.parentElement = this;
      this.children.push(node);
    }
  }

  appendChild(node: FakeElement): FakeElement {
    this.append(node);
    return node;
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
    this.parentElement = null;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parent = null;
      child.parentElement = null;
    }
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  click(): void {
    this.clickCount += 1;
    this.dispatch('click');
  }

  trigger(type: string): void {
    this.dispatch(type);
  }

  private dispatch(type: string): void {
    const event: FakeEvent = { type, target: this, currentTarget: this };
    for (const listener of [...this.listeners]) {
      if (listener.type === type) listener.fn(event);
    }
  }

  text(): string {
    return [this.textContent, ...this.children.map((child) => child.text())].filter(Boolean).join(' ');
  }

  find(predicate: (el: FakeElement) => boolean): FakeElement | null {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.find(predicate);
      if (nested) return nested;
    }
    return null;
  }

  all(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const found: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (predicate(child)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();
  readonly body = new FakeElement('BODY', this);
  activeElement: FakeElement | null = null;

  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = new FakeElement(tag.toUpperCase(), this);
    el.id = id;
    el.className = className;
    this.byId.set(id, el);
    this.body.append(el);
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase(), this);
  }
}

interface MockStorage {
  store: Map<string, string>;
  storage: Storage;
  failSetItem: { value: boolean };
}

function mockStorage(): MockStorage {
  const store = new Map<string, string>();
  const failSetItem = { value: false };
  const storage = {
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
      if (failSetItem.value) throw new Error('quota exceeded');
      store.set(key, String(value));
    },
  } as Storage;
  return { store, storage, failSetItem };
}

let previousStorage: unknown;
let mock: MockStorage;

beforeEach(() => {
  previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  mock = mockStorage();
  (globalThis as { localStorage?: unknown }).localStorage = mock.storage;
});

afterEach(() => {
  (globalThis as { localStorage?: unknown }).localStorage = previousStorage;
});

function freshState(seed = 11): GameState {
  return Simulation.newGame(seed).state;
}

function withDay(state: GameState, day: number, companyName?: string): GameState {
  const copy = JSON.parse(JSON.stringify(state)) as GameState;
  copy.day = day;
  if (companyName !== undefined) copy.company.name = companyName;
  return copy;
}

function makeDom(): { doc: FakeDocument; el: (id: string) => FakeElement } {
  const doc = new FakeDocument();
  doc.add('save-panel', 'div', 'save-overlay hidden');
  doc.add('save-panel-close', 'button', 'menu-back');
  doc.add('save-autosave-status', 'p', 'save-autosave-status');
  doc.add('save-autosave-load', 'button', 'menu-slot-button');
  doc.add('save-slot-list', 'div', 'slot-list');
  doc.add('save-export', 'button', 'menu-slot-button');
  doc.add('save-import-trigger', 'button', 'menu-slot-button');
  doc.add('save-import-file', 'input', 'save-import-file');
  doc.add('save-message', 'p', 'menu-message save-message');
  return {
    doc,
    el: (id) => {
      const el = doc.getElementById(id);
      if (!el) throw new Error(`Missing fake element #${id}`);
      return el;
    },
  };
}

function makeController(initialState: GameState | null, overrides: Partial<SaveUiCallbacks> = {}) {
  const dom = makeDom();
  const loaded: Array<{ state: GameState; message: string }> = [];
  const notified: Array<{ text: string; kind: string }> = [];
  const downloads: Array<{ fileName: string; content: string }> = [];
  const callbacks: SaveUiCallbacks = {
    getState: () => current.state,
    onLoadState: (state, message) => loaded.push({ state, message }),
    notify: (text, kind) => notified.push({ text, kind: kind ?? 'info' }),
    download: (fileName, content) => {
      downloads.push({ fileName, content });
      return downloadOk.value;
    },
    doc: dom.doc as unknown as Document,
    ...overrides,
  };
  const current = { state: initialState };
  const controller = new SaveUiController(callbacks);
  const downloadOk = { value: true };
  return { controller, dom, el: dom.el, loaded, notified, downloads, downloadOk, current, callbacks };
}

describe('UI-013 export file', () => {
  test('builds a named JSON export from a validated state without changing the state', () => {
    const base = freshState();
    const state = withDay(base, 12, 'Red & Blue Co!');
    const before = JSON.stringify(state);
    const built = buildSaveExportFile(state);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.file.fileName).toBe('tycoon3d-save-red-blue-co-day-12.json');
    expect(built.file.day).toBe(12);
    expect(built.file.metadata.company).toBe('Red & Blue Co!');
    expect(JSON.parse(built.file.content).day).toBe(12);
    expect(JSON.parse(built.file.content).version).toBe(SAVE_VERSION);
    expect(JSON.stringify(state)).toBe(before);
    expect(Object.isFrozen(built.file)).toBe(true);
  });

  test('falls back to a generic file name and rejects invalid state', () => {
    const blank = withDay(freshState(), 3, '!!!');
    const built = buildSaveExportFile(blank);
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.file.fileName).toBe('tycoon3d-save-save-day-3.json');

    expect(buildSaveExportFile({ version: 14 } as unknown as GameState)).toEqual({
      ok: false,
      error: 'This game state cannot be exported.',
    });
    expect(buildSaveExportFile(null as unknown as GameState).ok).toBe(false);
  });

  test('downloadSaveFile creates, clicks and revokes a temporary anchor', () => {
    const doc = new FakeDocument();
    const created: Array<{ fileName: string; content: string }> = [];
    let revoked: string | null = null;
    class FakeBlob {
      readonly parts: unknown[];
      readonly options: unknown;
      constructor(parts: unknown[], options: unknown) {
        this.parts = parts;
        this.options = options;
      }
    }
    const ok = downloadSaveFile('save.json', '{"a":1}', {
      doc: doc as unknown as Document,
      url: {
        createObjectURL: (blob: Blob) => {
          const fake = blob as unknown as FakeBlob;
          created.push({ fileName: '', content: String(fake.parts[0]) });
          return 'blob:fake';
        },
        revokeObjectURL: (url: string) => {
          revoked = url;
        },
      },
      BlobCtor: FakeBlob as unknown as typeof Blob,
    });
    expect(ok).toBe(true);
    expect(created).toEqual([{ fileName: '', content: '{"a":1}' }]);
    expect(revoked).toBe('blob:fake');
    // The temporary anchor is removed after the click.
    expect(doc.body.children.length).toBe(0);
    // Missing download support reports failure instead of claiming success.
    expect(
      downloadSaveFile('save.json', '{}', {
        doc: doc as unknown as Document,
        url: {} as unknown as { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void },
        BlobCtor: FakeBlob as unknown as typeof Blob,
      }),
    ).toBe(false);
    const throwingDoc = {
      createElement: () => {
        throw new Error('no dom');
      },
    } as unknown as Document;
    expect(downloadSaveFile('save.json', '{}', { doc: throwingDoc })).toBe(false);
  });
});

describe('UI-013 import validation', () => {
  test('accepts exported saves, stored slot records and rejects bad input with clear messages', () => {
    const state = withDay(freshState(), 21, 'Import Test');
    const exported = buildSaveExportFile(state);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const raw = parseImportedSave(exported.file.content);
    expect(raw.ok).toBe(true);
    if (raw.ok) {
      expect(raw.source).toBe('export');
      expect(raw.state.day).toBe(21);
      expect(raw.metadata.company).toBe('Import Test');
    }

    const wrapped = parseImportedSave(
      JSON.stringify({ version: 1, metadata: { company: 'Whatever' }, state: JSON.parse(exported.file.content) }),
    );
    expect(wrapped.ok).toBe(true);
    if (wrapped.ok) {
      expect(wrapped.source).toBe('slot');
      expect(wrapped.state.day).toBe(21);
    }

    const cases: Array<[unknown, string]> = [
      [null, 'The save file could not be read.'],
      ['', 'The save file is empty.'],
      ['   \n ', 'The save file is empty.'],
      ['{ not json', 'The save file is not valid JSON.'],
      ['[]', 'The save file does not contain a Tycoon 3D save.'],
      ['"text"', 'The save file does not contain a Tycoon 3D save.'],
      ['{}', 'The save file is not a valid Tycoon 3D save.'],
      [JSON.stringify({ version: 14, mapSize: 4 }), 'The save file is not a valid Tycoon 3D save.'],
      [
        JSON.stringify({ version: 1, metadata: {}, state: { version: 14 } }),
        'The save file is not a valid Tycoon 3D save.',
      ],
    ];
    for (const [input, error] of cases) {
      const result = parseImportedSave(input);
      expect(result).toEqual({ ok: false, error });
    }

    // A save from a newer game version gets a specific message.
    const newer = parseImportedSave(JSON.stringify({ ...JSON.parse(exported.file.content), version: SAVE_VERSION + 5 }));
    expect(newer.ok).toBe(false);
    if (!newer.ok) {
      expect(newer.error).toContain('newer version of Tycoon 3D');
      expect(newer.error).toContain(String(SAVE_VERSION + 5));
    }

    // Oversized files are rejected before parsing.
    const tooLarge = parseImportedSave('x'.repeat(MAX_IMPORT_BYTES + 1));
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.error).toContain('too large');
  });
});

describe('UI-013 autosave', () => {
  test('writes, summarizes, loads and clears the rolling autosave', () => {
    expect(readAutosaveSummary()).toEqual({ occupied: false, metadata: null, savedAt: null, day: null });
    expect(loadAutosave().ok).toBe(false);

    const state = withDay(freshState(), 9, 'Auto Co');
    const written = writeAutosave(state, 123456);
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    expect(written.savedAt).toBe(123456);
    expect(written.summary.occupied).toBe(true);
    expect(written.summary.metadata?.company).toBe('Auto Co');
    expect(written.summary.day).toBe(9);
    expect(mock.store.has(AUTOSAVE_KEY)).toBe(true);

    const summary = readAutosaveSummary();
    expect(summary.occupied).toBe(true);
    expect(summary.savedAt).toBe(123456);
    expect(summary.metadata?.day).toBe(9);
    const loaded = loadAutosave();
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.state.day).toBe(9);
      expect(loaded.savedAt).toBe(123456);
      expect(loaded.metadata.company).toBe('Auto Co');
    }

    // Autosave never touches the manual slots or the legacy save key.
    expect(listSaveSlots().some((slot) => slot.occupied)).toBe(false);

    expect(clearAutosave().ok).toBe(true);
    expect(readAutosaveSummary().occupied).toBe(false);

    // Corrupt or wrong-version autosaves read as empty and report an error on load.
    mock.store.set(AUTOSAVE_KEY, '{broken');
    expect(readAutosaveSummary().occupied).toBe(false);
    const corrupt = loadAutosave();
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) expect(corrupt.error).toBe('The autosave is not valid.');
    mock.store.set(AUTOSAVE_KEY, JSON.stringify({ version: 99, savedAt: 1, metadata: {}, state }));
    expect(loadAutosave().ok).toBe(false);
    mock.store.set(AUTOSAVE_KEY, JSON.stringify({ version: 1, savedAt: 'soon', metadata: {}, state }));
    expect(readAutosaveSummary().occupied).toBe(false);

    // Invalid state is rejected and a storage failure is reported.
    expect(writeAutosave({ version: 14 } as unknown as GameState).ok).toBe(false);
    mock.failSetItem.value = true;
    expect(writeAutosave(state, 1)).toEqual({ ok: false, error: 'Could not store the autosave in this browser.' });
    mock.failSetItem.value = false;
  });

  test('scheduler waits for the interval after the baseline day', () => {
    const scheduler = new AutosaveScheduler(AUTOSAVE_INTERVAL_DAYS);
    const state = freshState();
    expect(scheduler.lastAutosaveDay).toBeNull();

    // First call only sets the baseline, even for a game loaded on day 40.
    expect(scheduler.maybeAutosave(withDay(state, 40), 1000)).toBeNull();
    expect(scheduler.lastAutosaveDay).toBe(40);
    expect(scheduler.lastSavedAt).toBeNull();
    expect(mock.store.has(AUTOSAVE_KEY)).toBe(false);

    expect(scheduler.maybeAutosave(withDay(state, 41), 1100)).toBeNull();
    expect(mock.store.has(AUTOSAVE_KEY)).toBe(false);

    const first = scheduler.maybeAutosave(withDay(state, 42), 1200);
    expect(first).not.toBeNull();
    expect(first?.ok).toBe(true);
    if (first && first.ok) expect(first.savedAt).toBe(1200);
    expect(scheduler.lastAutosaveDay).toBe(42);
    expect(scheduler.lastSavedAt).toBe(1200);
    const saved = readAutosaveSummary();
    expect(saved.occupied).toBe(true);
    expect(saved.day).toBe(42);

    // Same day and earlier days do not autosave again.
    expect(scheduler.maybeAutosave(withDay(state, 42), 1300)).toBeNull();
    expect(scheduler.maybeAutosave(withDay(state, 43), 1400)).toBeNull();
    const second = scheduler.maybeAutosave(withDay(state, 44), 1500);
    expect(second?.ok).toBe(true);
    if (second && second.ok) expect(second.savedAt).toBe(1500);

    // Malformed state never autosaves; reset starts a new baseline.
    expect(scheduler.maybeAutosave({ day: Number.NaN } as unknown as GameState, 1600)).toBeNull();
    scheduler.reset();
    expect(scheduler.lastAutosaveDay).toBeNull();
    expect(scheduler.lastSavedAt).toBeNull();
    expect(scheduler.maybeAutosave(withDay(state, 80), 1700)).toBeNull();
    expect(scheduler.lastAutosaveDay).toBe(80);

    // Custom intervals clamp to at least one day.
    const tight = new AutosaveScheduler(0);
    expect(tight.maybeAutosave(withDay(state, 5), 1)).toBeNull();
    expect(tight.maybeAutosave(withDay(state, 6), 2)?.ok).toBe(true);
  });
});

describe('UI-013 save panel controller', () => {
  test('opens, renders slots and autosave status, saves and loads manual slots', () => {
    clearAutosave();
    const state = freshState();
    const { controller, el, loaded, notified, current } = makeController(state);
    const panel = el('save-panel');
    expect(controller.isOpen).toBe(false);
    expect(panel.classList.contains('hidden')).toBe(true);

    const slotList = el('save-slot-list');
    expect(slotList.children.length).toBe(3);
    expect(slotList.children[0]!.text()).toContain('Slot 1');
    expect(slotList.children[0]!.text()).toContain('Empty slot');
    expect(slotList.children[0]!.dataset.slot).toBe('1');
    expect(el('save-autosave-load').disabled).toBe(true);
    expect(el('save-autosave-status').text()).toContain('No autosave yet');
    expect(el('save-autosave-status').dataset.occupied).toBe('false');

    // The Saves panel toggles open and closed; the close button works too.
    controller.toggle();
    expect(controller.isOpen).toBe(true);
    controller.toggle();
    expect(controller.isOpen).toBe(false);
    controller.open();
    expect(controller.isOpen).toBe(true);
    el('save-panel-close').click();
    expect(controller.isOpen).toBe(false);

    // Save into manual slot 1: row updates with metadata and load button appears.
    expect(controller.saveToSlot(1)).toBe(true);
    expect(el('save-message').textContent).toBe('Saved slot 1.');
    expect(el('save-message').classList.contains('error')).toBe(false);
    expect(notified).toEqual([{ text: 'Saved slot 1.', kind: 'info' }]);
    expect(listSaveSlots()[0]!.occupied).toBe(true);
    expect(mock.store.has(slotStorageKey(1))).toBe(true);
    const row1 = el('save-slot-list').children[0]!;
    expect(row1.classList.contains('empty')).toBe(false);
    expect(row1.text()).toContain(listSaveSlots()[0]!.metadata!.company);
    expect(row1.text()).toContain('Trucks:');
    const rowButtons = row1.all((child) => child.tagName === 'BUTTON');
    expect(rowButtons.map((btn) => btn.dataset.action)).toEqual(['save', 'load']);
    expect(rowButtons[0]!.textContent).toBe('Overwrite');
    expect(rowButtons[1]!.textContent).toBe('Load');

    // Clicking the Load button restores the save and reports it.
    current.state = null;
    rowButtons[1]!.click();
    expect(loaded.length).toBe(1);
    expect(loaded[0]!.message).toBe('Loaded slot 1.');
    expect(loaded[0]!.state.day).toBe(state.day);

    // Empty slot errors are shown and notify an error toast.
    notified.length = 0;
    expect(controller.loadFromSlot(2)).toBe(false);
    expect(el('save-message').textContent).toBe('Save slot 2 is empty.');
    expect(el('save-message').classList.contains('error')).toBe(true);
    expect(notified).toEqual([{ text: 'Save slot 2 is empty.', kind: 'error' }]);

    // Invalid slot and missing game state are handled.
    current.state = state;
    expect(controller.saveToSlot(9)).toBe(false);
    expect(el('save-message').textContent).toContain('Save slot must be');
    expect(el('save-message').classList.contains('error')).toBe(true);
    current.state = null;
    notified.length = 0;
    expect(controller.saveToSlot(1)).toBe(false);
    expect(el('save-message').textContent).toBe('Start or load a game before saving.');
    expect(notified[0]).toEqual({ text: 'Start or load a game before saving.', kind: 'error' });
  });

  test('exports the current save and reports download failures', () => {
    const state = withDay(freshState(), 5, 'Export Co');
    const { controller, el, notified, downloads, downloadOk, current } = makeController(state);
    el('save-export').click();
    expect(downloads.length).toBe(1);
    expect(downloads[0]!.fileName).toBe('tycoon3d-save-export-co-day-5.json');
    expect(JSON.parse(downloads[0]!.content).day).toBe(5);
    expect(el('save-message').textContent).toBe(`Exported ${downloads[0]!.fileName}.`);
    expect(el('save-message').classList.contains('error')).toBe(false);
    expect(notified[0]).toEqual({ text: `Exported ${downloads[0]!.fileName}.`, kind: 'info' });

    downloadOk.value = false;
    notified.length = 0;
    expect(controller.exportSave()).toBe(false);
    expect(el('save-message').textContent).toBe('Could not start the save file download.');
    expect(el('save-message').classList.contains('error')).toBe(true);
    expect(notified[0]).toEqual({ text: 'Could not start the save file download.', kind: 'error' });

    current.state = null;
    expect(controller.exportSave()).toBe(false);
    expect(el('save-message').textContent).toBe('Start or load a game before exporting.');
  });

  test('imports valid files and rejects invalid, oversized and unreadable files', async () => {
    const target = withDay(freshState(13), 31, 'Imported Co');
    const exported = buildSaveExportFile(target);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const { controller, el, loaded, notified } = makeController(freshState(11));
    controller.open();

    // The import button opens the hidden file picker.
    el('save-import-trigger').click();
    expect(el('save-import-file').clickCount).toBe(1);

    // Valid file through the file input event path.
    const fileInput = el('save-import-file');
    fileInput.value = 'old-name.json';
    fileInput.files = [
      {
        name: 'backup.json',
        size: exported.file.content.length,
        text: async () => exported.file.content,
      },
    ];
    const result = await controller.handleImportInput();
    expect(result?.ok).toBe(true);
    expect(loaded.length).toBe(1);
    expect(loaded[0]!.message).toBe('Imported backup.json.');
    expect(loaded[0]!.state.day).toBe(31);
    expect(el('save-message').textContent).toBe('Imported backup.json.');
    expect(el('save-message').classList.contains('error')).toBe(false);
    expect(fileInput.value).toBe('');
    expect(notified[notified.length - 1]).toEqual({ text: 'Imported backup.json.', kind: 'info' });

    // No file chosen.
    fileInput.files = [];
    expect(await controller.handleImportInput()).toBeNull();
    expect(el('save-message').textContent).toBe('Choose a save file to import.');

    // Invalid JSON keeps the current game and shows the reason with the file name.
    notified.length = 0;
    const invalid = await controller.importFile({
      name: 'broken.json',
      size: 10,
      text: async () => '{not json',
    });
    expect(invalid).toEqual({ ok: false, error: 'Could not import broken.json: The save file is not valid JSON.' });
    expect(loaded.length).toBe(1);
    expect(el('save-message').textContent).toBe('Could not import broken.json: The save file is not valid JSON.');
    expect(el('save-message').classList.contains('error')).toBe(true);
    expect(notified[0]).toEqual({
      text: 'Could not import broken.json: The save file is not valid JSON.',
      kind: 'error',
    });

    // Oversized files are rejected before reading.
    let readCalled = false;
    const oversized = await controller.importFile({
      name: 'huge.json',
      size: MAX_IMPORT_BYTES + 1,
      text: async () => {
        readCalled = true;
        return '{}';
      },
    });
    expect(readCalled).toBe(false);
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.error).toContain('too large');
    expect(el('save-message').textContent).toContain('Could not import huge.json: the save file is too large');

    // Unreadable files are reported.
    const unreadable = await controller.importFile({
      name: 'locked.json',
      size: 10,
      text: async () => {
        throw new Error('read failed');
      },
    });
    expect(unreadable).toEqual({ ok: false, error: 'Could not read locked.json.' });
    expect(el('save-message').textContent).toBe('Could not read locked.json.');

    // Direct text import without a file name keeps the base error message.
    const noName = controller.importText('[]');
    expect(noName).toEqual({ ok: false, error: 'The save file does not contain a Tycoon 3D save.' });
    expect(el('save-message').textContent).toBe('The save file does not contain a Tycoon 3D save.');
  });

  test('autosaves while playing, updates the panel and loads the autosave', () => {
    clearAutosave();
    const base = freshState();
    const { controller, el, loaded, notified, current } = makeController(withDay(base, 50));
    const status = el('save-autosave-status');
    const loadBtn = el('save-autosave-load');

    // Baseline day: nothing written yet.
    expect(controller.maybeAutosave(withDay(base, 50), 1000)).toBeNull();
    expect(controller.lastAutosaveDay).toBe(50);
    expect(status.dataset.occupied).toBe('false');
    expect(loadBtn.disabled).toBe(true);

    // One day later: still below the interval.
    expect(controller.maybeAutosave(withDay(base, 50 + AUTOSAVE_INTERVAL_DAYS - 1), 2000)).toBeNull();
    expect(mock.store.has(AUTOSAVE_KEY)).toBe(false);

    // Interval reached: the autosave is written and the panel refreshes.
    const day = 50 + AUTOSAVE_INTERVAL_DAYS;
    const result = controller.maybeAutosave(withDay(base, day, 'Auto Panel'), 3000);
    expect(result?.ok).toBe(true);
    expect(controller.lastAutosaveDay).toBe(day);
    expect(status.dataset.occupied).toBe('true');
    expect(status.textContent).toContain('Last autosave');
    expect(status.textContent).toContain('Auto Panel');
    expect(status.textContent).toContain(`every ${AUTOSAVE_INTERVAL_DAYS} days`);
    expect(loadBtn.disabled).toBe(false);

    // Loading the autosave hands the saved state to the game.
    current.state = null;
    loadBtn.click();
    expect(loaded.length).toBe(1);
    expect(loaded[0]!.message).toBe('Loaded autosave.');
    expect(loaded[0]!.state.day).toBe(day);
    // Loading resets the autosave clock so the loaded day becomes the new baseline.
    expect(controller.lastAutosaveDay).toBeNull();

    // A failed autosave write shows an error once and does not spam on the next frame.
    controller.maybeAutosave(withDay(base, 70), 4000); // baseline 70
    mock.failSetItem.value = true;
    notified.length = 0;
    const failed = controller.maybeAutosave(withDay(base, 70 + AUTOSAVE_INTERVAL_DAYS), 5000);
    expect(failed?.ok).toBe(false);
    expect(el('save-message').textContent).toBe('Could not store the autosave in this browser.');
    expect(el('save-message').classList.contains('error')).toBe(true);
    expect(notified.length).toBe(1);
    controller.maybeAutosave(withDay(base, 70 + AUTOSAVE_INTERVAL_DAYS * 2), 6000);
    expect(notified.length).toBe(1);
    mock.failSetItem.value = false;

    // Corrupt autosave: load reports the error.
    mock.store.set(AUTOSAVE_KEY, '{bad');
    controller.refresh();
    expect(loadBtn.disabled).toBe(true);
    expect(controller.loadAutosave()).toBe(false);
    expect(el('save-message').textContent).toBe('The autosave is not valid.');
  });
});

describe('UI-013 wiring and conventions', () => {
  test('panel markup, styles and main wiring are present', () => {
    const html = read('../../index.html');
    for (const id of [
      'btn-saves',
      'save-panel',
      'save-panel-close',
      'save-autosave-status',
      'save-autosave-load',
      'save-slot-list',
      'save-export',
      'save-import-trigger',
      'save-import-file',
      'save-message',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('accept=".json,application/json"');

    const css = read('../../src/style.css');
    for (const selector of ['.save-overlay', '.save-card', '.save-section', '.save-import-file', '.save-message.error']) {
      expect(css).toContain(selector);
    }

    const main = readMainWithWiring();
    expect(main).toMatch(/import \{ SaveUiController \} from '\.\.\/\.\.\/ui\/panels\/saveUi';/);
    expect(main).toContain('export let saveUi: SaveUiController | null = null;');
    expect(main).toContain('wireSaveMenu({');
    expect(main).toContain('new SaveUiController({');
    expect(main).toContain("getElementById('btn-saves')");
    expect(main).toContain('saveUi?.maybeAutosave(sim.state)');
    expect(main).toContain('saveUi?.resetAutosaveClock()');
    expect(main).toContain("saveUi?.isOpen && event.code === 'Escape'");
    expect(main).toContain('onLoadState: (state, message) => resetViewForState(state, message)');

    // The panel module validates through the shared save entry point and keeps storage
    // behind guarded helpers, never a bare localStorage call.
    const moduleSrc = read('../../src/ui/panels/saveUi.ts');
    expect(moduleSrc).toContain("import { validateGameState } from '../../save';");
    expect(moduleSrc).not.toMatch(/localStorage\.(getItem|setItem|removeItem)/);
    expect(moduleSrc).toContain('MAX_IMPORT_BYTES');
    expect(moduleSrc).toContain('AUTOSAVE_KEY');
  });
});
