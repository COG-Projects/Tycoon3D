import { validateGameState } from '../../save';
import { AUTOSAVE_KEY } from '../../save';
import { SAVE_VERSION } from '../../sim/simulation';
import type { GameState } from '../../sim/types';
import { formatMoney } from '../core/widgets';
import {
  createSaveSlotMetadata,
  listSaveSlots,
  loadGameFromSlot,
  saveGameToSlot,
  type SaveSlotMetadata,
  type SaveSlotSummary,
} from './menu';

// UI-013 save export, import, manual slots and autosave UI.
//
// - Export writes the current validated game state to a .json file the player can keep.
// - Import reads a .json file, accepts a raw game state or a stored save record, migrates
//   older valid versions through validateGameState and rejects bad files with a clear message.
// - Manual slots reuse the three menu save slots (UI-010) so both UIs see the same saves.
// - Autosave keeps one rolling copy under its own key and writes it every few game days
//   while the player plays. It never touches the manual slots or the legacy single save.
// The panel is a thin DOM controller over static markup in index.html; all game state stays
// outside the panel and arrives through callbacks.

export { AUTOSAVE_KEY } from '../../save';
export const AUTOSAVE_RECORD_VERSION = 1;
export const AUTOSAVE_INTERVAL_DAYS = 2;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export interface SaveExportFile {
  readonly fileName: string;
  readonly content: string;
  readonly metadata: SaveSlotMetadata;
  readonly day: number;
}

export type SaveExportResult =
  | { readonly ok: true; readonly file: SaveExportFile }
  | { readonly ok: false; readonly error: string };

export type SaveImportResult =
  | {
      readonly ok: true;
      readonly state: GameState;
      readonly metadata: SaveSlotMetadata;
      readonly source: 'export' | 'slot' | 'autosave';
    }
  | { readonly ok: false; readonly error: string };

export interface AutosaveSummary {
  readonly occupied: boolean;
  readonly metadata: SaveSlotMetadata | null;
  readonly savedAt: number | null;
  readonly day: number | null;
}

export type AutosaveWriteResult =
  | { readonly ok: true; readonly summary: AutosaveSummary; readonly savedAt: number }
  | { readonly ok: false; readonly error: string };

export type AutosaveLoadResult =
  | {
      readonly ok: true;
      readonly state: GameState;
      readonly metadata: SaveSlotMetadata;
      readonly savedAt: number;
    }
  | { readonly ok: false; readonly error: string };

interface StoredAutosaveRecord {
  readonly version: number;
  readonly savedAt: number;
  readonly metadata: SaveSlotMetadata;
  readonly state: GameState;
}

function storageOrNull(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Validate a copy of the live state the same way slot saves do. The live state object is
// never mutated or frozen; only the validated copy is stored or exported.
function validateCopy(state: unknown): GameState | null {
  if (!isRecord(state)) return null;
  try {
    const plain: unknown = JSON.parse(JSON.stringify(state));
    return validateGameState(plain);
  } catch {
    return null;
  }
}

function slugCompany(company: string): string {
  const slug = company
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug.length > 0 ? slug : 'save';
}

// Build the export file name and JSON text for a validated copy of the state.
export function buildSaveExportFile(state: GameState): SaveExportResult {
  const validated = validateCopy(state);
  if (!validated) return { ok: false, error: 'This game state cannot be exported.' };
  const metadata = createSaveSlotMetadata(validated);
  const fileName = `tycoon3d-save-${slugCompany(metadata.company)}-day-${validated.day}.json`;
  return {
    ok: true,
    file: Object.freeze({
      fileName,
      content: JSON.stringify(validated),
      metadata,
      day: validated.day,
    }),
  };
}

// Parse and validate an imported save file. Accepts a raw game state or a stored record
// ({ version, metadata, state }) such as a slot or autosave file. Older valid versions
// migrate through validateGameState.
export function parseImportedSave(text: unknown): SaveImportResult {
  if (typeof text !== 'string') return { ok: false, error: 'The save file could not be read.' };
  if (text.trim().length === 0) return { ok: false, error: 'The save file is empty.' };
  if (text.length > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'The save file is too large (limit 5 MB).' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The save file is not valid JSON.' };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: 'The save file does not contain a Tycoon 3D save.' };
  }

  // Stored records wrap the game state under `state`; a raw game state has no nested state.
  const wrapped = isRecord(parsed.state) && typeof parsed.mapSize !== 'number';
  const candidate = wrapped ? parsed.state : parsed;
  const validated = validateGameState(candidate);
  if (!validated) {
    const version = isRecord(candidate) ? candidate.version : undefined;
    if (typeof version === 'number' && Number.isInteger(version) && version > SAVE_VERSION) {
      return {
        ok: false,
        error: `This save file is from a newer version of Tycoon 3D (version ${version}; this game supports up to ${SAVE_VERSION}).`,
      };
    }
    return { ok: false, error: 'The save file is not a valid Tycoon 3D save.' };
  }
  return {
    ok: true,
    state: validated,
    metadata: createSaveSlotMetadata(validated),
    source: wrapped ? 'slot' : 'export',
  };
}

export interface SaveDownloadEnv {
  readonly doc?: Document;
  readonly url?: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void };
  readonly BlobCtor?: typeof Blob;
}

// Trigger a browser download for an exported save file. Returns false when no download
// could be started so the UI can show an error instead of claiming success.
export function downloadSaveFile(
  fileName: string,
  content: string,
  env: SaveDownloadEnv = {},
): boolean {
  try {
    const doc = env.doc ?? (typeof document !== 'undefined' ? document : undefined);
    const urlApi = env.url ?? (typeof URL !== 'undefined' ? URL : undefined);
    const BlobCtor = env.BlobCtor ?? (typeof Blob !== 'undefined' ? Blob : undefined);
    if (!doc || !urlApi || !BlobCtor || typeof urlApi.createObjectURL !== 'function') return false;
    const blob = new BlobCtor([content], { type: 'application/json' });
    const url = urlApi.createObjectURL(blob);
    const anchor = doc.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    const host = doc.body ?? doc.documentElement;
    if (!host) {
      urlApi.revokeObjectURL(url);
      return false;
    }
    host.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      urlApi.revokeObjectURL(url);
    }
    return true;
  } catch {
    return false;
  }
}

function parseAutosave(raw: string | null): StoredAutosaveRecord | null {
  if (raw === null) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data)) return null;
    if (data.version !== AUTOSAVE_RECORD_VERSION) return null;
    if (typeof data.savedAt !== 'number' || !Number.isFinite(data.savedAt)) return null;
    const validated = validateGameState(data.state);
    if (!validated) return null;
    const metadata = createSaveSlotMetadata(validated);
    return { version: AUTOSAVE_RECORD_VERSION, savedAt: data.savedAt, metadata, state: validated };
  } catch {
    return null;
  }
}

function emptyAutosaveSummary(): AutosaveSummary {
  return Object.freeze({ occupied: false, metadata: null, savedAt: null, day: null });
}

function readAutosaveRecord(): StoredAutosaveRecord | null {
  const store = storageOrNull();
  if (!store) return null;
  try {
    return parseAutosave(store.getItem(AUTOSAVE_KEY));
  } catch {
    return null;
  }
}

// Summary of the rolling autosave for the panel. A corrupt autosave reads as empty.
export function readAutosaveSummary(): AutosaveSummary {
  const record = readAutosaveRecord();
  if (!record) return emptyAutosaveSummary();
  return Object.freeze({
    occupied: true,
    metadata: record.metadata,
    savedAt: record.savedAt,
    day: record.metadata.day,
  });
}

// Store a validated copy of the state as the rolling autosave.
export function writeAutosave(state: GameState, savedAt: number = Date.now()): AutosaveWriteResult {
  const store = storageOrNull();
  if (!store) return { ok: false, error: 'Could not store the autosave in this browser.' };
  const validated = validateCopy(state);
  if (!validated) return { ok: false, error: 'This game state cannot be autosaved.' };
  const stamp = typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : Date.now();
  const metadata = createSaveSlotMetadata(validated);
  const record: StoredAutosaveRecord = Object.freeze({
    version: AUTOSAVE_RECORD_VERSION,
    savedAt: stamp,
    metadata,
    state: validated,
  });
  try {
    store.setItem(AUTOSAVE_KEY, JSON.stringify(record));
  } catch {
    return { ok: false, error: 'Could not store the autosave in this browser.' };
  }
  return {
    ok: true,
    savedAt: stamp,
    summary: Object.freeze({
      occupied: true,
      metadata,
      savedAt: stamp,
      day: metadata.day,
    }),
  };
}

// Load and validate the rolling autosave.
export function loadAutosave(): AutosaveLoadResult {
  const store = storageOrNull();
  if (!store) return { ok: false, error: 'Could not read browser storage.' };
  let raw: string | null = null;
  try {
    raw = store.getItem(AUTOSAVE_KEY);
  } catch {
    return { ok: false, error: 'Could not read browser storage.' };
  }
  if (raw === null) return { ok: false, error: 'No autosave yet.' };
  const record = parseAutosave(raw);
  if (!record) return { ok: false, error: 'The autosave is not valid.' };
  return { ok: true, state: record.state, metadata: record.metadata, savedAt: record.savedAt };
}

export function clearAutosave(): { readonly ok: boolean; readonly error?: string } {
  const store = storageOrNull();
  if (!store) return { ok: false, error: 'Could not update browser storage.' };
  try {
    store.removeItem(AUTOSAVE_KEY);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not clear the autosave.' };
  }
}

// Decides when to write the rolling autosave. The first seen day only sets the baseline,
// so loading or starting a game never autosaves at once. After that an autosave is written
// once per AUTOSAVE_INTERVAL_DAYS game days as the day advances.
export class AutosaveScheduler {
  private lastDay: number | null = null;
  private lastSavedAtMs: number | null = null;
  private readonly intervalDays: number;

  constructor(intervalDays: number = AUTOSAVE_INTERVAL_DAYS) {
    this.intervalDays = Number.isFinite(intervalDays) && intervalDays >= 1 ? Math.floor(intervalDays) : 1;
  }

  get lastAutosaveDay(): number | null {
    return this.lastDay;
  }

  get lastSavedAt(): number | null {
    return this.lastSavedAtMs;
  }

  // Start a new baseline day, for example after a new game or a loaded save.
  reset(): void {
    this.lastDay = null;
    this.lastSavedAtMs = null;
  }

  // Returns null when no autosave was due, or the write result when one was attempted.
  maybeAutosave(state: GameState, savedAt: number = Date.now()): AutosaveWriteResult | null {
    if (!state || typeof state.day !== 'number' || !Number.isFinite(state.day)) return null;
    if (this.lastDay === null) {
      this.lastDay = state.day;
      return null;
    }
    if (state.day - this.lastDay < this.intervalDays) return null;
    const result = writeAutosave(state, savedAt);
    this.lastDay = state.day;
    if (result.ok) this.lastSavedAtMs = result.savedAt;
    return result;
  }
}

interface ImportFileLike {
  readonly name?: string;
  readonly size?: number;
  text?: () => Promise<string>;
}

export interface SaveUiCallbacks {
  readonly getState: () => GameState | null;
  readonly onLoadState: (state: GameState, message: string) => void;
  readonly onSaved?: () => void;
  readonly notify?: (text: string, kind?: 'info' | 'error') => void;
  readonly download?: (fileName: string, content: string) => boolean;
  readonly doc?: Document;
  readonly now?: () => number;
  readonly autosaveIntervalDays?: number;
}

// In-game saves panel controller. The panel owns the static DOM in index.html under
// #save-panel and updates slot rows, autosave status and messages in place.
export class SaveUiController {
  private readonly cb: SaveUiCallbacks;
  private readonly doc: Document;
  private readonly root: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly autosaveStatus: HTMLElement;
  private readonly autosaveLoadBtn: HTMLButtonElement;
  private readonly slotList: HTMLElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly importTrigger: HTMLButtonElement;
  private readonly importInput: HTMLInputElement;
  private readonly messageEl: HTMLElement;
  private readonly scheduler: AutosaveScheduler;
  private lastAutosaveNotice: string | null = null;

  constructor(callbacks: SaveUiCallbacks) {
    this.cb = callbacks;
    this.doc = callbacks.doc ?? document;
    this.root = this.byId<HTMLElement>('save-panel');
    this.closeBtn = this.byId<HTMLButtonElement>('save-panel-close');
    this.autosaveStatus = this.byId<HTMLElement>('save-autosave-status');
    this.autosaveLoadBtn = this.byId<HTMLButtonElement>('save-autosave-load');
    this.slotList = this.byId<HTMLElement>('save-slot-list');
    this.exportBtn = this.byId<HTMLButtonElement>('save-export');
    this.importTrigger = this.byId<HTMLButtonElement>('save-import-trigger');
    this.importInput = this.byId<HTMLInputElement>('save-import-file');
    this.messageEl = this.byId<HTMLElement>('save-message');
    this.scheduler = new AutosaveScheduler(callbacks.autosaveIntervalDays ?? AUTOSAVE_INTERVAL_DAYS);
    this.bind();
    this.refresh();
  }

  private byId<T extends HTMLElement>(id: string): T {
    const element = this.doc.getElementById(id);
    if (!element) throw new Error(`Missing element #${id}`);
    return element as T;
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  get lastAutosaveDay(): number | null {
    return this.scheduler.lastAutosaveDay;
  }

  private bind(): void {
    this.closeBtn.addEventListener('click', () => this.close());
    this.exportBtn.addEventListener('click', () => this.exportSave());
    this.importTrigger.addEventListener('click', () => this.openFilePicker());
    this.importInput.addEventListener('change', () => {
      void this.handleImportInput();
    });
    this.autosaveLoadBtn.addEventListener('click', () => this.loadAutosave());
  }

  open(): void {
    this.refresh();
    this.root.classList.remove('hidden');
  }

  close(): void {
    this.root.classList.add('hidden');
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  resetAutosaveClock(): void {
    this.scheduler.reset();
    this.lastAutosaveNotice = null;
  }

  private notify(text: string, kind: 'info' | 'error' = 'info'): void {
    this.cb.notify?.(text, kind);
  }

  private setMessage(text: string, kind: 'info' | 'error' = 'info'): void {
    this.messageEl.textContent = text;
    this.messageEl.classList.toggle('error', kind === 'error');
  }

  // Refresh the autosave status and the three manual slot rows from storage.
  refresh(): void {
    this.renderAutosave();
    this.renderSlots();
  }

  private renderAutosave(): void {
    const summary = readAutosaveSummary();
    if (summary.occupied && summary.metadata) {
      const meta = summary.metadata;
      this.autosaveStatus.textContent = `Last autosave: ${meta.company} — ${meta.date}, ${meta.trucks} truck${
        meta.trucks === 1 ? '' : 's'
      }, cash ${formatMoney(meta.cash)}. Autosaves every ${AUTOSAVE_INTERVAL_DAYS} days.`;
    } else {
      this.autosaveStatus.textContent = `No autosave yet. The game autosaves every ${AUTOSAVE_INTERVAL_DAYS} game days while you play.`;
    }
    this.autosaveStatus.dataset.occupied = summary.occupied ? 'true' : 'false';
    this.autosaveLoadBtn.disabled = !summary.occupied;
  }

  private renderSlots(): void {
    const rows = listSaveSlots().map((summary) => this.createSlotRow(summary));
    this.slotList.replaceChildren(...rows);
  }

  private createSlotRow(summary: SaveSlotSummary): HTMLElement {
    const row = this.doc.createElement('div');
    row.className = `menu-slot save-slot${summary.occupied ? '' : ' empty'}`;
    row.dataset.slot = String(summary.slot);

    const head = this.doc.createElement('div');
    head.className = 'menu-slot-head';
    const title = this.doc.createElement('span');
    title.className = 'menu-slot-title';
    title.textContent = `Slot ${summary.slot}`;
    head.append(title);
    row.append(head);

    if (summary.occupied && summary.metadata) {
      const meta = summary.metadata;
      const details = this.doc.createElement('div');
      details.className = 'menu-slot-meta';
      const company = this.doc.createElement('span');
      company.className = 'menu-slot-company';
      company.textContent = meta.company;
      const date = this.doc.createElement('span');
      date.className = 'menu-slot-date';
      date.textContent = meta.date;
      const trucks = this.doc.createElement('span');
      trucks.className = 'menu-slot-trucks';
      trucks.textContent = `Trucks: ${meta.trucks}`;
      const cash = this.doc.createElement('span');
      cash.className = 'menu-slot-cash';
      cash.textContent = `Cash: ${formatMoney(meta.cash)}`;
      details.append(company, date, trucks, cash);
      row.append(details);
    } else {
      const empty = this.doc.createElement('p');
      empty.className = 'menu-slot-empty';
      empty.textContent = 'Empty slot';
      row.append(empty);
    }

    const actions = this.doc.createElement('div');
    actions.className = 'menu-slot-actions';
    const saveBtn = this.doc.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'menu-slot-button';
    saveBtn.dataset.action = 'save';
    saveBtn.dataset.slot = String(summary.slot);
    saveBtn.textContent = summary.occupied ? 'Overwrite' : 'Save here';
    saveBtn.addEventListener('click', () => {
      this.saveToSlot(summary.slot);
    });
    actions.append(saveBtn);
    if (summary.occupied) {
      const loadBtn = this.doc.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'menu-slot-button';
      loadBtn.dataset.action = 'load';
      loadBtn.dataset.slot = String(summary.slot);
      loadBtn.textContent = 'Load';
      loadBtn.addEventListener('click', () => {
        this.loadFromSlot(summary.slot);
      });
      actions.append(loadBtn);
    }
    row.append(actions);
    return row;
  }

  saveToSlot(slot: number): boolean {
    const state = this.cb.getState();
    if (!state) {
      this.setMessage('Start or load a game before saving.', 'error');
      this.notify('Start or load a game before saving.', 'error');
      return false;
    }
    const result = saveGameToSlot(slot, state);
    if (!result.ok) {
      this.setMessage(result.error, 'error');
      this.notify(result.error, 'error');
      return false;
    }
    this.setMessage(`Saved slot ${slot}.`);
    this.notify(`Saved slot ${slot}.`);
    this.cb.onSaved?.();
    this.refresh();
    return true;
  }

  loadFromSlot(slot: number): boolean {
    const result = loadGameFromSlot(slot);
    if (!result.ok) {
      this.setMessage(result.error, 'error');
      this.notify(result.error, 'error');
      this.refresh();
      return false;
    }
    this.applyLoadedState(result.state, `Loaded slot ${slot}.`);
    return true;
  }

  loadAutosave(): boolean {
    const result = loadAutosave();
    if (!result.ok) {
      this.setMessage(result.error, 'error');
      this.notify(result.error, 'error');
      this.refresh();
      return false;
    }
    this.applyLoadedState(result.state, 'Loaded autosave.');
    return true;
  }

  private applyLoadedState(state: GameState, message: string): void {
    this.resetAutosaveClock();
    this.setMessage(message);
    this.notify(message);
    this.cb.onLoadState(state, message);
  }

  exportSave(): boolean {
    const state = this.cb.getState();
    if (!state) {
      this.setMessage('Start or load a game before exporting.', 'error');
      this.notify('Start or load a game before exporting.', 'error');
      return false;
    }
    const built = buildSaveExportFile(state);
    if (!built.ok) {
      this.setMessage(built.error, 'error');
      this.notify(built.error, 'error');
      return false;
    }
    const downloader =
      this.cb.download ??
      ((fileName: string, content: string) => downloadSaveFile(fileName, content, { doc: this.doc }));
    let started = false;
    try {
      started = downloader(built.file.fileName, built.file.content);
    } catch {
      started = false;
    }
    if (!started) {
      this.setMessage('Could not start the save file download.', 'error');
      this.notify('Could not start the save file download.', 'error');
      return false;
    }
    this.setMessage(`Exported ${built.file.fileName}.`);
    this.notify(`Exported ${built.file.fileName}.`);
    return true;
  }

  private openFilePicker(): void {
    const input = this.importInput as HTMLInputElement & { click?: () => void };
    if (typeof input.click === 'function') input.click();
  }

  // Read and import the file chosen in the file picker. The input clears so the same file
  // can be chosen again after an error.
  async handleImportInput(): Promise<SaveImportResult | null> {
    const input = this.importInput as HTMLInputElement & { files?: ArrayLike<ImportFileLike> | null };
    const file = input.files && input.files.length > 0 ? input.files[0] : null;
    if (!file) {
      this.setMessage('Choose a save file to import.', 'error');
      return null;
    }
    try {
      return await this.importFile(file);
    } finally {
      try {
        input.value = '';
      } catch {
        // Some browsers do not allow clearing the value; it is safe to ignore.
      }
    }
  }

  async importFile(file: ImportFileLike): Promise<SaveImportResult> {
    const name = typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : 'save file';
    if (typeof file.size === 'number' && file.size > MAX_IMPORT_BYTES) {
      const error = `Could not import ${name}: the save file is too large (limit 5 MB).`;
      this.setMessage(error, 'error');
      this.notify(error, 'error');
      return { ok: false, error };
    }
    let text: string;
    try {
      if (typeof file.text !== 'function') throw new Error('missing file reader');
      text = await file.text();
    } catch {
      const error = `Could not read ${name}.`;
      this.setMessage(error, 'error');
      this.notify(error, 'error');
      return { ok: false, error };
    }
    return this.importText(text, name);
  }

  importText(text: unknown, fileName?: string): SaveImportResult {
    const result = parseImportedSave(text);
    if (!result.ok) {
      const label = fileName && fileName.trim().length > 0 ? fileName.trim() : null;
      const error = label ? `Could not import ${label}: ${result.error}` : result.error;
      this.setMessage(error, 'error');
      this.notify(error, 'error');
      return { ok: false, error };
    }
    const label = fileName && fileName.trim().length > 0 ? fileName.trim() : 'save file';
    this.applyLoadedState(result.state, `Imported ${label}.`);
    return result;
  }

  // Called from the frame loop while the game runs. Writes the rolling autosave when a
  // new autosave day is due and updates the panel status.
  maybeAutosave(state: GameState, nowMs?: number): AutosaveWriteResult | null {
    if (!state) return null;
    const stamp = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : (this.cb.now?.() ?? Date.now());
    const result = this.scheduler.maybeAutosave(state, stamp);
    if (!result) return null;
    if (result.ok) {
      this.lastAutosaveNotice = null;
      this.cb.onSaved?.();
      this.renderAutosave();
    } else if (result.error !== this.lastAutosaveNotice) {
      this.lastAutosaveNotice = result.error;
      this.setMessage(result.error, 'error');
      this.notify(result.error, 'error');
    }
    return result;
  }
}
