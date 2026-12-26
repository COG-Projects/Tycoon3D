import { SETTINGS } from '../../data/settings';
import {
  hasSave,
  SAVE_SLOT_COUNT,
  SAVE_SLOT_KEY_PREFIX,
  validateGameState,
} from '../../save';
import { formatDate } from '../../sim/date';
import type { GameState } from '../../sim/types';
import { formatMoney } from '../core/widgets';
import {
  createNewGamePickerPanel,
  type NewGamePickerOptions,
  type NewGamePickerPanel,
} from './mapPicker';

// UI-010 main menu and save slots.
//
// Save slots live in their own localStorage keys, apart from the single legacy save:
// - Three manual slots (1..3) store the full validated game state plus small metadata
//   (company, date, day, trucks, cash) so the menu can show every slot without loading it.
// - The menu itself is a thin DOM controller. It opens at startup, starts a new game,
//   loads a slot, opens settings and pauses back to the menu through the top bar button.
// - Settings are small UI preferences stored in their own key; the sound panel keeps
//   its own volume and mute settings.

export { SAVE_SLOT_COUNT, SAVE_SLOT_KEY_PREFIX } from '../../save';
export const SAVE_SLOT_RECORD_VERSION = 1;
export const UI_SETTINGS_KEY = 'tycoon3d.ui.settings.v1';

export interface SaveSlotMetadata {
  readonly company: string;
  readonly date: string;
  readonly day: number;
  readonly trucks: number;
  readonly cash: number;
}

export interface SaveSlotSummary {
  readonly slot: number;
  readonly occupied: boolean;
  readonly metadata: SaveSlotMetadata | null;
}

export type SaveSlotResult =
  | { readonly ok: true; readonly summary: SaveSlotSummary }
  | { readonly ok: false; readonly error: string };

export type SaveSlotLoadResult =
  | { readonly ok: true; readonly state: GameState; readonly metadata: SaveSlotMetadata }
  | { readonly ok: false; readonly error: string };

export type SaveSlotDeleteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export interface MenuSettings {
  readonly showHelp: boolean;
}

export const DEFAULT_MENU_SETTINGS: MenuSettings = Object.freeze({ showHelp: true });

export type MenuView = 'main' | 'slots' | 'settings' | 'newgame';
export type SlotViewMode = 'load' | 'save';

export interface MenuCallbacks {
  readonly onNewGame: (options: NewGamePickerOptions) => void;
  readonly onLoadGame: (state: GameState, slot: number) => void;
  readonly onSaveSlot: (slot: number) => GameState | null;
  readonly onSaved?: () => void;
  readonly onResume: () => void;
  readonly onQuitToMenu: () => void;
}

interface MenuKeyEventLike {
  code: string;
  shiftKey?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface StoredSaveSlot {
  readonly version: number;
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

function validSlot(slot: number): boolean {
  return Number.isInteger(slot) && slot >= 1 && slot <= SAVE_SLOT_COUNT;
}

function invalidSlotError(): string {
  return `Save slot must be a whole number from 1 to ${SAVE_SLOT_COUNT}.`;
}

export function slotStorageKey(slot: number): string {
  return `${SAVE_SLOT_KEY_PREFIX}${slot}`;
}

function normalizeMetadata(value: unknown): SaveSlotMetadata | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.company !== 'string' || raw.company.length === 0) return null;
  if (typeof raw.date !== 'string' || raw.date.length === 0) return null;
  if (typeof raw.day !== 'number' || !Number.isFinite(raw.day)) return null;
  if (typeof raw.trucks !== 'number' || !Number.isFinite(raw.trucks)) return null;
  if (typeof raw.cash !== 'number' || !Number.isFinite(raw.cash)) return null;
  return Object.freeze({
    company: raw.company,
    date: raw.date,
    day: raw.day,
    trucks: raw.trucks,
    cash: raw.cash,
  });
}

// Read the small menu summary from a game state without changing it.
export function createSaveSlotMetadata(state: GameState): SaveSlotMetadata {
  const rawCompany = state.company && typeof state.company.name === 'string' ? state.company.name.trim() : '';
  const company = rawCompany.length > 0 ? rawCompany : 'Tycoon Transport';
  let fleetTrucks = 0;
  if (Array.isArray(state.vehicles)) {
    for (const vehicle of state.vehicles) {
      if (vehicle && typeof vehicle === 'object' && (vehicle as { transport?: unknown }).transport === 'truck') {
        fleetTrucks += 1;
      }
    }
  }
  const trucks = fleetTrucks > 0 ? fleetTrucks : state.truck ? 1 : 0;
  return Object.freeze({
    company,
    date: formatDate(state.day, SETTINGS.startYear),
    day: state.day,
    trucks,
    cash: state.money,
  });
}

function parseStoredSlot(raw: string | null): StoredSaveSlot | null {
  if (raw === null) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
    const record = data as { version?: unknown; metadata?: unknown; state?: unknown };
    if (record.version !== SAVE_SLOT_RECORD_VERSION) return null;
    const validated = validateGameState(record.state);
    if (!validated) return null;
    const metadata = normalizeMetadata(record.metadata) ?? createSaveSlotMetadata(validated);
    return { version: SAVE_SLOT_RECORD_VERSION, metadata, state: validated };
  } catch {
    return null;
  }
}

function emptySummary(slot: number): SaveSlotSummary {
  return Object.freeze({ slot, occupied: false, metadata: null });
}

// List all save slots with their stored metadata. Corrupt or unreadable slots read as empty.
export function listSaveSlots(): SaveSlotSummary[] {
  const store = storageOrNull();
  const slots: SaveSlotSummary[] = [];
  for (let slot = 1; slot <= SAVE_SLOT_COUNT; slot++) {
    let raw: string | null = null;
    try {
      raw = store ? store.getItem(slotStorageKey(slot)) : null;
    } catch {
      raw = null;
    }
    const record = parseStoredSlot(raw);
    slots.push(
      record
        ? Object.freeze({ slot, occupied: true, metadata: record.metadata })
        : emptySummary(slot),
    );
  }
  return slots;
}

// Save a validated copy of the game state and its metadata into one slot.
export function saveGameToSlot(slot: number, state: GameState): SaveSlotResult {
  if (!validSlot(slot)) return { ok: false, error: invalidSlotError() };
  const store = storageOrNull();
  if (!store) return { ok: false, error: 'Could not save the game in this browser.' };

  let validated: GameState | null = null;
  try {
    const plain: unknown = JSON.parse(JSON.stringify(state));
    validated = validateGameState(plain);
  } catch {
    validated = null;
  }
  if (!validated) return { ok: false, error: 'This game state cannot be saved.' };

  const metadata = createSaveSlotMetadata(validated);
  const record: StoredSaveSlot = Object.freeze({
    version: SAVE_SLOT_RECORD_VERSION,
    metadata,
    state: validated,
  });
  try {
    store.setItem(slotStorageKey(slot), JSON.stringify(record));
  } catch {
    return { ok: false, error: `Could not save to slot ${slot} in this browser.` };
  }
  return {
    ok: true,
    summary: Object.freeze({ slot, occupied: true, metadata }),
  };
}

// Load and validate a save slot. Metadata from the stored record is returned with the state.
export function loadGameFromSlot(slot: number): SaveSlotLoadResult {
  if (!validSlot(slot)) return { ok: false, error: invalidSlotError() };
  const store = storageOrNull();
  if (!store) return { ok: false, error: 'Could not read browser storage.' };

  let raw: string | null = null;
  try {
    raw = store.getItem(slotStorageKey(slot));
  } catch {
    return { ok: false, error: 'Could not read browser storage.' };
  }
  if (raw === null) return { ok: false, error: `Save slot ${slot} is empty.` };
  const record = parseStoredSlot(raw);
  if (!record) return { ok: false, error: `Saved game in slot ${slot} is not valid.` };
  return { ok: true, state: record.state, metadata: record.metadata };
}

export function deleteSaveSlot(slot: number): SaveSlotDeleteResult {
  if (!validSlot(slot)) return { ok: false, error: invalidSlotError() };
  const store = storageOrNull();
  if (!store) return { ok: false, error: 'Could not update browser storage.' };
  try {
    store.removeItem(slotStorageKey(slot));
  } catch {
    return { ok: false, error: `Could not delete save slot ${slot}.` };
  }
  return { ok: true };
}

export function readMenuSettings(): MenuSettings {
  const store = storageOrNull();
  if (!store) return DEFAULT_MENU_SETTINGS;
  try {
    const raw = store.getItem(UI_SETTINGS_KEY);
    if (raw === null) return DEFAULT_MENU_SETTINGS;
    const data: unknown = JSON.parse(raw);
    if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
      const showHelp = (data as { showHelp?: unknown }).showHelp;
      if (typeof showHelp === 'boolean') return Object.freeze({ showHelp });
    }
    return DEFAULT_MENU_SETTINGS;
  } catch {
    return DEFAULT_MENU_SETTINGS;
  }
}

export function writeMenuSettings(settings: MenuSettings): boolean {
  const store = storageOrNull();
  if (!store) return false;
  try {
    store.setItem(UI_SETTINGS_KEY, JSON.stringify({ showHelp: !!settings.showHelp }));
    return true;
  } catch {
    return false;
  }
}

// Main menu overlay controller. The menu owns the static DOM from index.html and updates
// slot rows and settings in place. Game state stays outside the menu: callbacks supply
// the state to save and receive loaded states.
export class MenuController {
  private readonly doc: Document;
  private readonly callbacks: MenuCallbacks;
  private readonly root: HTMLElement;
  private readonly mainView: HTMLElement;
  private readonly slotsView: HTMLElement;
  private readonly settingsView: HTMLElement;
  private readonly pickerView: HTMLElement;
  private readonly pickerRoot: HTMLElement;
  private readonly picker: NewGamePickerPanel;
  private readonly resumeBtn: HTMLButtonElement;
  private readonly newGameBtn: HTMLButtonElement;
  private readonly loadGameBtn: HTMLButtonElement;
  private readonly saveGameBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly slotsTitle: HTMLElement;
  private readonly slotList: HTMLElement;
  private readonly slotsMessage: HTMLElement;
  private readonly slotsBack: HTMLButtonElement;
  private readonly settingsBack: HTMLButtonElement;
  private readonly settingsHelp: HTMLInputElement;
  private readonly settingsMessage: HTMLElement;
  private readonly menuButton: HTMLButtonElement;
  private readonly helpEl: HTMLElement | null;
  private readonly statusEl: HTMLElement | null;
  private readonly goalsEl: HTMLElement | null;

  private settings: MenuSettings;
  private view: MenuView = 'main';
  private slotMode: SlotViewMode = 'load';
  private inGame = false;
  private lastFocused: HTMLElement | null = null;
  private pickerMounted = false;

  constructor(callbacks: MenuCallbacks) {
    this.callbacks = callbacks;
    this.doc = document;
    this.root = this.byId<HTMLElement>('main-menu');
    this.mainView = this.byId<HTMLElement>('menu-main');
    this.slotsView = this.byId<HTMLElement>('menu-slots');
    this.settingsView = this.byId<HTMLElement>('menu-settings-panel');
    this.pickerView = this.byId<HTMLElement>('menu-picker');
    this.pickerRoot = this.byId<HTMLElement>('menu-picker-root');
    this.resumeBtn = this.byId<HTMLButtonElement>('menu-resume');
    this.newGameBtn = this.byId<HTMLButtonElement>('menu-new-game');
    this.loadGameBtn = this.byId<HTMLButtonElement>('menu-load-game');
    this.saveGameBtn = this.byId<HTMLButtonElement>('menu-save-game');
    this.settingsBtn = this.byId<HTMLButtonElement>('menu-settings');
    this.slotsTitle = this.byId<HTMLElement>('menu-slots-title');
    this.slotList = this.byId<HTMLElement>('menu-slot-list');
    this.slotsMessage = this.byId<HTMLElement>('menu-slots-message');
    this.slotsBack = this.byId<HTMLButtonElement>('menu-slots-back');
    this.settingsBack = this.byId<HTMLButtonElement>('menu-settings-back');
    this.settingsHelp = this.byId<HTMLInputElement>('menu-setting-help');
    this.settingsMessage = this.byId<HTMLElement>('menu-settings-message');
    this.menuButton = this.byId<HTMLButtonElement>('btn-menu');
    this.helpEl = this.doc.getElementById('help');
    this.statusEl = this.doc.getElementById('menu-status');
    this.goalsEl = this.doc.getElementById('menu-goals');

    // UI-086: the New Game picker view uses the UI-072 choices inside the main menu overlay.
    this.picker = createNewGamePickerPanel({
      onStart: (options) => {
        this.startNewGame(options);
      },
      onCancel: () => {
        this.backToMain();
      },
    });

    this.settings = readMenuSettings();
    this.settingsHelp.checked = this.settings.showHelp;
    this.bind();
    this.applySettings();
    this.setInGame(false);
    this.open();
  }

  private byId<T extends HTMLElement>(id: string): T {
    const element = this.doc.getElementById(id);
    if (!element) throw new Error(`Missing element #${id}`);
    return element as T;
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  get currentView(): MenuView {
    return this.view;
  }

  get hasActiveGame(): boolean {
    return this.inGame;
  }

  get currentSettings(): MenuSettings {
    return this.settings;
  }

  // Show the main menu overlay. Game input and simulation ticks pause while it is open.
  open(): void {
    const wasOpen = this.isOpen;
    if (!wasOpen) this.captureFocus();
    this.root.classList.remove('hidden');
    this.setInGame(this.inGame);
    this.setView('main');
  }

  close(): void {
    const wasOpen = this.isOpen;
    this.root.classList.add('hidden');
    if (!wasOpen) return;
    const target = this.lastFocused;
    this.lastFocused = null;
    if (target) this.focusElement(target);
  }

  setInGame(active: boolean): void {
    this.inGame = !!active;
    this.resumeBtn.classList.toggle('hidden', !this.inGame);
    this.saveGameBtn.classList.toggle('hidden', !this.inGame);
    this.newGameBtn.classList.toggle('primary', !this.inGame);
    this.resumeBtn.classList.toggle('primary', this.inGame);
    this.updateMainStatus();
  }

  // Main menu status line: never leave the menu with an empty message.
  private updateMainStatus(): void {
    if (!this.statusEl) return;
    const saved = hasSave();
    if (this.inGame) {
      this.statusEl.textContent = 'Game in progress. Resume to continue, or start a new game.';
    } else if (saved) {
      this.statusEl.textContent = 'Saved games are ready. Load game to continue, or start a new game.';
    } else {
      this.statusEl.textContent = 'No saved games yet. Choose New game to start your company.';
    }
  }

  backToMain(): void {
    this.setView('main');
  }

  // Show the scenario goals line in the main menu. Null hides it (plain saves without goals).
  setScenarioGoals(text: string | null): void {
    const next = typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
    if (this.goalsEl) {
      this.goalsEl.textContent = next ?? '';
      this.goalsEl.classList.toggle('hidden', next === null);
    }
  }

  private bind(): void {
    this.newGameBtn.addEventListener('click', () => {
      this.openNewGame();
    });
    this.resumeBtn.addEventListener('click', () => {
      this.resumeGame();
    });
    this.loadGameBtn.addEventListener('click', () => {
      this.openSlots('load');
    });
    this.saveGameBtn.addEventListener('click', () => {
      this.openSlots('save');
    });
    this.settingsBtn.addEventListener('click', () => {
      this.openSettings();
    });
    this.slotsBack.addEventListener('click', () => {
      this.setView('main');
    });
    this.settingsBack.addEventListener('click', () => {
      this.setView('main');
    });
    this.settingsHelp.addEventListener('change', () => {
      this.onSettingsChanged();
    });
    this.menuButton.addEventListener('click', () => {
      this.quitToMenu();
    });
    if (typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener(
        'keydown',
        (event) => this.onKeydown(event as unknown as MenuKeyEventLike),
        true,
      );
    }
  }

  private setView(view: MenuView): void {
    this.view = view;
    this.mainView.classList.toggle('hidden', view !== 'main');
    this.slotsView.classList.toggle('hidden', view !== 'slots');
    this.settingsView.classList.toggle('hidden', view !== 'settings');
    this.pickerView.classList.toggle('hidden', view !== 'newgame');
    if (view === 'main') {
      this.slotsMessage.textContent = '';
      this.settingsMessage.textContent = '';
    }
    if (this.isOpen) this.focusViewStart();
  }

  private resumeGame(): void {
    this.close();
    this.callbacks.onResume();
  }

  private captureFocus(): void {
    const active = this.doc.activeElement as HTMLElement | null;
    const insideRoot =
      !!active && typeof this.root.contains === 'function' && this.root.contains(active);
    this.lastFocused = active && typeof active.focus === 'function' && !insideRoot ? active : null;
  }

  private focusElement(el: HTMLElement | null): boolean {
    if (!el || typeof el.focus !== 'function' || this.isHiddenWithin(el)) return false;
    el.focus();
    return true;
  }

  private focusViewStart(): void {
    if (this.view === 'main') {
      if (this.inGame && this.focusElement(this.resumeBtn)) return;
      if (this.focusElement(this.newGameBtn)) return;
    }
    const viewEl =
      this.view === 'slots'
        ? this.slotsView
        : this.view === 'settings'
          ? this.settingsView
          : this.view === 'newgame'
            ? this.pickerView
            : this.mainView;
    const [first] = this.focusableElements(viewEl);
    this.focusElement(first ?? null);
  }

  private focusableElements(container: HTMLElement = this.root): HTMLElement[] {
    if (typeof container.querySelectorAll !== 'function') return [];
    const all = Array.from(
      container.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    );
    return all.filter((el) => !(el as HTMLButtonElement).disabled && !this.isHiddenWithin(el));
  }

  private isHiddenWithin(el: HTMLElement): boolean {
    let node: HTMLElement | null = el;
    while (node) {
      if (node.classList?.contains('hidden')) return true;
      if ((node as HTMLElement).hidden) return true;
      const parent: HTMLElement | null = node.parentElement ?? null;
      node = parent;
    }
    return false;
  }

  private trapFocus(event: MenuKeyEventLike): void {
    const focusables = this.focusableElements();
    if (focusables.length === 0) {
      event.preventDefault?.();
      return;
    }
    const active = this.doc.activeElement as HTMLElement | null;
    let index = active ? focusables.indexOf(active) : -1;
    if (index === -1) index = event.shiftKey ? 0 : focusables.length - 1;
    const nextIndex = event.shiftKey
      ? (index - 1 + focusables.length) % focusables.length
      : (index + 1) % focusables.length;
    event.preventDefault?.();
    focusables[nextIndex]?.focus();
  }

  private isSettingsOpen(): boolean {
    const overlay = this.doc.getElementById('settings-overlay');
    return !!overlay && !overlay.classList.contains('hidden');
  }

  private onKeydown(event: MenuKeyEventLike): void {
    if (!this.isOpen || this.isSettingsOpen()) return;
    if (event.code === 'Escape') {
      if (this.view !== 'main') {
        event.preventDefault?.();
        event.stopPropagation?.();
        this.backToMain();
        return;
      }
      if (this.inGame) {
        event.preventDefault?.();
        event.stopPropagation?.();
        this.resumeGame();
      }
      return;
    }
    if (event.code === 'Tab') this.trapFocus(event);
  }

  private applySettings(): void {
    this.settingsHelp.checked = this.settings.showHelp;
    if (this.helpEl) this.helpEl.classList.toggle('hidden', !this.settings.showHelp);
  }

  private onSettingsChanged(): void {
    this.settings = Object.freeze({ showHelp: !!this.settingsHelp.checked });
    const saved = writeMenuSettings(this.settings);
    this.applySettings();
    this.settingsMessage.textContent = saved ? 'Settings saved.' : 'Settings changed for this session.';
  }

  // UI-086: New game opens the UI-072 picker view inside the main menu overlay.
  private openNewGame(): void {
    if (!this.pickerMounted) {
      this.picker.mount(this.pickerRoot);
      this.pickerMounted = true;
    }
    this.picker.open();
    this.setView('newgame');
  }

  private startNewGame(options: NewGamePickerOptions): void {
    this.setInGame(true);
    this.setView('main');
    this.close();
    this.callbacks.onNewGame(options);
  }

  private quitToMenu(): void {
    if (!this.inGame) {
      this.open();
      return;
    }
    this.callbacks.onQuitToMenu();
    this.open();
  }

  private openSlots(mode: SlotViewMode): void {
    this.slotMode = mode;
    this.slotsTitle.textContent = mode === 'save' ? 'Save game' : 'Load game';
    this.slotsMessage.textContent = '';
    this.renderSlots();
    this.setView('slots');
  }

  private openSettings(): void {
    this.settingsHelp.checked = this.settings.showHelp;
    this.settingsMessage.textContent = '';
    this.setView('settings');
  }

  private renderSlots(): void {
    const rows = listSaveSlots().map((summary) => this.createSlotRow(summary));
    this.slotList.replaceChildren(...rows);
  }

  private createSlotRow(summary: SaveSlotSummary): HTMLElement {
    const row = this.doc.createElement('div');
    row.className = `menu-slot${summary.occupied ? '' : ' empty'}`;
    row.dataset.slot = String(summary.slot);
    row.dataset.mode = this.slotMode;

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

    const buttons: HTMLButtonElement[] = [];
    if (this.inGame) {
      const saveBtn = this.doc.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'menu-slot-button';
      saveBtn.dataset.action = 'save';
      saveBtn.dataset.slot = String(summary.slot);
      saveBtn.textContent = summary.occupied ? 'Overwrite' : 'Save here';
      saveBtn.addEventListener('click', () => {
        this.saveSlot(summary.slot);
      });
      buttons.push(saveBtn);
    }
    if (summary.occupied) {
      const loadBtn = this.doc.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'menu-slot-button';
      loadBtn.dataset.action = 'load';
      loadBtn.dataset.slot = String(summary.slot);
      loadBtn.textContent = 'Load';
      loadBtn.addEventListener('click', () => {
        this.loadSlot(summary.slot);
      });
      buttons.push(loadBtn);
    }
    if (buttons.length > 0) {
      const actions = this.doc.createElement('div');
      actions.className = 'menu-slot-actions';
      actions.append(...buttons);
      row.append(actions);
    }
    return row;
  }

  private saveSlot(slot: number): void {
    const state = this.callbacks.onSaveSlot(slot);
    if (!state) {
      this.slotsMessage.textContent = 'Start or load a game before saving.';
      return;
    }
    const result = saveGameToSlot(slot, state);
    if (!result.ok) {
      this.slotsMessage.textContent = result.error;
      return;
    }
    this.slotsMessage.textContent = `Saved slot ${slot}.`;
    this.callbacks.onSaved?.();
    this.renderSlots();
  }

  private loadSlot(slot: number): void {
    const result = loadGameFromSlot(slot);
    if (!result.ok) {
      this.slotsMessage.textContent = result.error;
      this.renderSlots();
      return;
    }
    this.slotsMessage.textContent = '';
    this.setInGame(true);
    this.setView('main');
    this.close();
    this.callbacks.onLoadGame(result.state, slot);
  }
}
