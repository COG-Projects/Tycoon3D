// UI-012 remappable keyboard shortcuts.
//
// The manager is pure: it stores one physical key code per action, rejects
// conflicts and invalid keys, and resolves a physical event.code to the
// canonical code the main input switch and the camera rig already use. The
// settings panel owns persistence and the key capture UI.

import type { TileCoord } from '../../sim/types';

export type KeybindGroup = 'Tools' | 'Roads' | 'Game' | 'Panels' | 'View' | 'Camera';

export const KEYBIND_GROUP_ORDER: readonly KeybindGroup[] = Object.freeze([
  'Tools',
  'Roads',
  'Game',
  'Panels',
  'View',
  'Camera',
]);

export interface KeybindActionDefinition {
  readonly id: KeybindActionId;
  readonly label: string;
  readonly group: KeybindGroup;
  readonly defaultCode: string;
  readonly description: string;
}

export const KEYBIND_ACTION_IDS = [
  'toolView',
  'toolRoad',
  'toolBulldoze',
  'toolDepot',
  'toolStation',
  'toolBuyTruck',
  'toolOrders',
  'toolRail',
  'toolDock',
  'toolAirport',
  'roadBuild',
  'roadRemove',
  'pause',
  'cancel',
  'rotateBuilding',
  'toggleIsometric',
  'tileCursor',
  'tileCursorApply',
  'openFinance',
  'openFleet',
  'openRoutes',
  'openBuy',
  'openAlerts',
  'openView',
  'openContracts',
  'openRivals',
  'cycleOverlay',
  'toggleTopDown',
  'toggleFollowSelected',
  'cameraPanUp',
  'cameraPanDown',
  'cameraPanLeft',
  'cameraPanRight',
  'cameraRotateLeft',
  'cameraRotateRight',
  'cameraTiltUp',
  'cameraTiltDown',
] as const;

export type KeybindActionId = (typeof KEYBIND_ACTION_IDS)[number];

export type KeybindMap = Record<KeybindActionId, string>;

// The canonical codes match the existing main.ts switch and CameraRig keys.
export const KEYBIND_RESOLVED_CODE: Readonly<Record<KeybindActionId, string>> = Object.freeze({
  toolView: 'Digit1',
  toolRoad: 'Digit2',
  toolBulldoze: 'Digit3',
  toolDepot: 'Digit4',
  toolStation: 'Digit5',
  toolBuyTruck: 'Digit6',
  toolOrders: 'Digit7',
  toolRail: 'Digit8',
  toolDock: 'Digit9',
  toolAirport: 'Digit0',
  roadBuild: 'KeyB',
  roadRemove: 'KeyM',
  pause: 'Space',
  cancel: 'Escape',
  rotateBuilding: 'KeyR',
  toggleIsometric: 'KeyI',
  tileCursor: 'KeyK',
  tileCursorApply: 'Enter',
  openFinance: 'KeyG',
  openFleet: 'KeyF',
  openRoutes: 'KeyL',
  openBuy: 'KeyV',
  openAlerts: 'KeyN',
  openView: 'KeyO',
  openContracts: 'KeyT',
  openRivals: 'KeyJ',
  cycleOverlay: 'KeyU',
  toggleTopDown: 'KeyC',
  toggleFollowSelected: 'KeyH',
  cameraPanUp: 'KeyW',
  cameraPanDown: 'KeyS',
  cameraPanLeft: 'KeyA',
  cameraPanRight: 'KeyD',
  cameraRotateLeft: 'KeyQ',
  cameraRotateRight: 'KeyE',
  cameraTiltUp: 'KeyZ',
  cameraTiltDown: 'KeyX',
});

export const KEYBIND_UNBOUND_CODE = '__unbound__';

const DEFINITIONS: KeybindActionDefinition[] = [
  { id: 'toolView', label: 'View tool', group: 'Tools', defaultCode: 'Digit1', description: 'Select the view tool.' },
  { id: 'toolRoad', label: 'Road tool', group: 'Tools', defaultCode: 'Digit2', description: 'Select the road tool.' },
  { id: 'toolBulldoze', label: 'Bulldoze tool', group: 'Tools', defaultCode: 'Digit3', description: 'Select the bulldoze tool.' },
  { id: 'toolDepot', label: 'Build depot', group: 'Tools', defaultCode: 'Digit4', description: 'Select the depot placement tool.' },
  { id: 'toolStation', label: 'Build truck stop', group: 'Tools', defaultCode: 'Digit5', description: 'Select the truck stop placement tool.' },
  { id: 'toolBuyTruck', label: 'Buy truck', group: 'Tools', defaultCode: 'Digit6', description: 'Select the buy truck tool.' },
  { id: 'toolOrders', label: 'Add order', group: 'Tools', defaultCode: 'Digit7', description: 'Select the add order tool.' },
  { id: 'toolRail', label: 'Rail tool', group: 'Tools', defaultCode: 'Digit8', description: 'Select the rail tool for track, bridges, tunnels and stations.' },
  { id: 'toolDock', label: 'Dock tool', group: 'Tools', defaultCode: 'Digit9', description: 'Select the dock tool for docks and boatyards on the shore.' },
  { id: 'toolAirport', label: 'Airport tool', group: 'Tools', defaultCode: 'Digit0', description: 'Select the airport tool for airports and hangars on flat land.' },
  { id: 'roadBuild', label: 'Road build mode', group: 'Roads', defaultCode: 'KeyB', description: 'Switch the road tool to build mode.' },
  { id: 'roadRemove', label: 'Road remove mode', group: 'Roads', defaultCode: 'KeyM', description: 'Switch the road tool to remove mode.' },
  { id: 'pause', label: 'Pause / resume', group: 'Game', defaultCode: 'Space', description: 'Pause or resume simulation time.' },
  { id: 'cancel', label: 'Cancel tool or order', group: 'Game', defaultCode: 'Escape', description: 'Cancel a road line or return to the view tool.' },
  { id: 'rotateBuilding', label: 'Rotate building', group: 'Game', defaultCode: 'KeyR', description: 'Rotate a depot or truck stop before placing it.' },
  { id: 'toggleIsometric', label: 'Isometric camera', group: 'Game', defaultCode: 'KeyI', description: 'Toggle the isometric camera angle.' },
  { id: 'tileCursor', label: 'Keyboard tile cursor', group: 'Game', defaultCode: 'KeyK', description: 'Turn the keyboard tile cursor for map placement on or off.' },
  { id: 'tileCursorApply', label: 'Apply at tile cursor', group: 'Game', defaultCode: 'Enter', description: 'Apply the active tool at the keyboard tile cursor.' },
  { id: 'openFinance', label: 'Finance panel', group: 'Panels', defaultCode: 'KeyG', description: 'Open or close the finance ledger and graphs.' },
  { id: 'openFleet', label: 'Fleet panel', group: 'Panels', defaultCode: 'KeyF', description: 'Open or close the fleet manager.' },
  { id: 'openRoutes', label: 'Routes panel', group: 'Panels', defaultCode: 'KeyL', description: 'Open or close the route manager.' },
  { id: 'openBuy', label: 'Buy vehicles panel', group: 'Panels', defaultCode: 'KeyV', description: 'Open or close the vehicle buy panel.' },
  { id: 'openAlerts', label: 'Alerts panel', group: 'Panels', defaultCode: 'KeyN', description: 'Open or close the alerts panel.' },
  { id: 'openView', label: 'Overview panel', group: 'Panels', defaultCode: 'KeyO', description: 'Open or close the overview panel.' },
  { id: 'openContracts', label: 'Contracts panel', group: 'Panels', defaultCode: 'KeyT', description: 'Open or close the contracts panel.' },
  { id: 'openRivals', label: 'Rivals panel', group: 'Panels', defaultCode: 'KeyJ', description: 'Open or close the rivals panel.' },
  { id: 'cycleOverlay', label: 'Cycle map overlays', group: 'View', defaultCode: 'KeyU', description: 'Cycle the live map overlay through routes, flow, catchment, all and none.' },
  { id: 'toggleTopDown', label: 'Top-down camera', group: 'View', defaultCode: 'KeyC', description: 'Toggle the top-down live camera view.' },
  { id: 'toggleFollowSelected', label: 'Follow selected vehicle', group: 'View', defaultCode: 'KeyH', description: 'Follow or release the selected vehicle with the camera.' },
  { id: 'cameraPanUp', label: 'Pan camera up', group: 'Camera', defaultCode: 'KeyW', description: 'Pan the camera up.' },
  { id: 'cameraPanDown', label: 'Pan camera down', group: 'Camera', defaultCode: 'KeyS', description: 'Pan the camera down.' },
  { id: 'cameraPanLeft', label: 'Pan camera left', group: 'Camera', defaultCode: 'KeyA', description: 'Pan the camera left.' },
  { id: 'cameraPanRight', label: 'Pan camera right', group: 'Camera', defaultCode: 'KeyD', description: 'Pan the camera right.' },
  { id: 'cameraRotateLeft', label: 'Rotate camera left', group: 'Camera', defaultCode: 'KeyQ', description: 'Orbit the camera left.' },
  { id: 'cameraRotateRight', label: 'Rotate camera right', group: 'Camera', defaultCode: 'KeyE', description: 'Orbit the camera right.' },
  { id: 'cameraTiltUp', label: 'Tilt camera up', group: 'Camera', defaultCode: 'KeyZ', description: 'Tilt the camera toward the horizon.' },
  { id: 'cameraTiltDown', label: 'Tilt camera down', group: 'Camera', defaultCode: 'KeyX', description: 'Tilt the camera toward the ground.' },
];

export const KEYBIND_ACTIONS: readonly KeybindActionDefinition[] = Object.freeze(
  DEFINITIONS.map((definition) => Object.freeze(definition)),
);

const ACTION_BY_ID = new Map<KeybindActionId, KeybindActionDefinition>(
  KEYBIND_ACTIONS.map((action) => [action.id, action]),
);

const ACTION_BY_DEFAULT_CODE = new Map<string, KeybindActionId>(
  KEYBIND_ACTIONS.map((action) => [action.defaultCode, action.id]),
);

function buildDefaultRecord(): KeybindMap {
  const record = {} as KeybindMap;
  for (const action of KEYBIND_ACTIONS) record[action.id] = action.defaultCode;
  return record;
}

export const DEFAULT_KEYBINDS: Readonly<KeybindMap> = Object.freeze(buildDefaultRecord());

export function createDefaultKeybinds(): KeybindMap {
  return { ...DEFAULT_KEYBINDS };
}

export function getKeybindAction(id: KeybindActionId): KeybindActionDefinition {
  const action = ACTION_BY_ID.get(id);
  if (!action) throw new Error(`Unknown shortcut action: ${String(id)}`);
  return action;
}

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'ContextMenu',
  'OSLeft',
  'OSRight',
]);

const BINDABLE_PATTERN =
  /^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote)$/;

export function isBindableCode(code: string): boolean {
  if (typeof code !== 'string' || code.length === 0) return false;
  if (code === 'Tab' || MODIFIER_CODES.has(code)) return false;
  return BINDABLE_PATTERN.test(code);
}

export function formatKeyCode(code: string): string {
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad') && code.length === 7) return `Num ${code.slice(6)}`;
  if (code.startsWith('Arrow')) {
    const arrow = code.slice(5);
    if (arrow === 'Up') return '↑';
    if (arrow === 'Down') return '↓';
    if (arrow === 'Left') return '←';
    if (arrow === 'Right') return '→';
  }
  switch (code) {
    case 'Space':
      return 'Space';
    case 'Escape':
      return 'Esc';
    case 'Backspace':
      return 'Backspace';
    case 'Delete':
      return 'Del';
    case 'Insert':
      return 'Ins';
    case 'PageUp':
      return 'PgUp';
    case 'PageDown':
      return 'PgDn';
    case 'Enter':
      return 'Enter';
    case 'Minus':
      return '-';
    case 'Equal':
      return '=';
    case 'BracketLeft':
      return '[';
    case 'BracketRight':
      return ']';
    case 'Backslash':
      return '\\';
    case 'Semicolon':
      return ';';
    case 'Quote':
      return "'";
    case 'Comma':
      return ',';
    case 'Period':
      return '.';
    case 'Slash':
      return '/';
    case 'Backquote':
      return '`';
    default:
      return code;
  }
}

const FALLBACK_CODES: string[] = [
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  ...Array.from({ length: 26 }, (_, index) => `Key${String.fromCharCode(65 + index)}`),
  ...Array.from({ length: 10 }, (_, index) => `Digit${index}`),
  ...Array.from({ length: 10 }, (_, index) => `Numpad${index}`),
];

export function normalizeKeybinds(value: unknown): KeybindMap {
  const result = createDefaultKeybinds();
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return result;
  const raw = value as Record<string, unknown>;
  const used = new Set<string>();
  const assigned = new Set<KeybindActionId>();

  // Keep valid, unique saved bindings first so an intentional swap survives a reload.
  for (const action of KEYBIND_ACTIONS) {
    const candidate = raw[action.id];
    if (typeof candidate !== 'string' || !isBindableCode(candidate) || used.has(candidate)) continue;
    result[action.id] = candidate;
    used.add(candidate);
    assigned.add(action.id);
  }

  // Fill the rest with defaults where free, then any still-free bindable code.
  for (const action of KEYBIND_ACTIONS) {
    if (assigned.has(action.id)) continue;
    let code = action.defaultCode;
    if (used.has(code)) {
      code = FALLBACK_CODES.find((candidate) => !used.has(candidate)) ?? action.defaultCode;
    }
    result[action.id] = code;
    used.add(code);
    assigned.add(action.id);
  }
  return result;
}

export type KeybindResult =
  | { readonly ok: true; readonly bindings: KeybindMap }
  | { readonly ok: false; readonly error: string };

export class KeybindManager {
  private current: KeybindMap;
  private readonly actionByCode = new Map<string, KeybindActionId>();

  constructor(initial?: unknown) {
    this.current = normalizeKeybinds(initial);
    this.rebuildIndex();
  }

  get bindings(): KeybindMap {
    return Object.freeze({ ...this.current }) as KeybindMap;
  }

  codeFor(action: KeybindActionId): string {
    return this.current[action];
  }

  actionFor(code: string): KeybindActionId | null {
    return this.actionByCode.get(code) ?? null;
  }

  replaceAll(value: unknown): KeybindMap {
    this.current = normalizeKeybinds(value);
    this.rebuildIndex();
    return this.bindings;
  }

  setBinding(action: KeybindActionId, code: string): KeybindResult {
    const definition = ACTION_BY_ID.get(action);
    if (!definition) return { ok: false, error: 'Unknown shortcut action.' };
    if (code === 'Tab') return { ok: false, error: 'Tab is reserved for keyboard navigation.' };
    if (!isBindableCode(code)) return { ok: false, error: 'This key cannot be used as a shortcut.' };
    const existing = this.actionByCode.get(code);
    if (existing !== undefined && existing !== action) {
      return {
        ok: false,
        error: `${formatKeyCode(code)} is already bound to ${getKeybindAction(existing).label}.`,
      };
    }
    if (this.current[action] === code) return { ok: true, bindings: this.bindings };
    this.current = { ...this.current, [action]: code };
    this.rebuildIndex();
    return { ok: true, bindings: this.bindings };
  }

  resetAction(action: KeybindActionId): KeybindResult {
    const definition = ACTION_BY_ID.get(action);
    if (!definition) return { ok: false, error: 'Unknown shortcut action.' };
    const target = definition.defaultCode;
    if (this.current[action] === target) return { ok: true, bindings: this.bindings };
    const existing = this.actionByCode.get(target);
    if (existing !== undefined && existing !== action) {
      return {
        ok: false,
        error: `${formatKeyCode(target)} is already bound to ${getKeybindAction(existing).label}.`,
      };
    }
    this.current = { ...this.current, [action]: target };
    this.rebuildIndex();
    return { ok: true, bindings: this.bindings };
  }

  resetAll(): KeybindMap {
    this.current = createDefaultKeybinds();
    this.rebuildIndex();
    return this.bindings;
  }

  // Translate a physical event code into the canonical code used by main.ts and
  // CameraRig. A default key that moved to another binding resolves to an
  // unbound code so the old shortcut stops firing.
  resolveCode(eventCode: string): string {
    const boundAction = this.actionByCode.get(eventCode);
    if (boundAction !== undefined) return KEYBIND_RESOLVED_CODE[boundAction];
    const defaultAction = ACTION_BY_DEFAULT_CODE.get(eventCode);
    if (defaultAction !== undefined && this.current[defaultAction] !== eventCode) {
      return KEYBIND_UNBOUND_CODE;
    }
    return eventCode;
  }

  private rebuildIndex(): void {
    this.actionByCode.clear();
    for (const action of KEYBIND_ACTIONS) {
      this.actionByCode.set(this.current[action.id], action.id);
    }
  }
}

export function createKeybindManager(initial?: unknown): KeybindManager {
  return new KeybindManager(initial);
}

// UI-030 keyboard tile cursor helpers. These functions are pure: they do not read the DOM
// or the game state, so the cursor movement, terrain labels and live readout can be tested.
export interface TileCursorStep {
  readonly dx: number;
  readonly dy: number;
}

const TILE_CURSOR_STEPS: Readonly<Record<string, TileCursorStep>> = Object.freeze({
  ArrowUp: Object.freeze({ dx: 0, dy: -1 }),
  ArrowDown: Object.freeze({ dx: 0, dy: 1 }),
  ArrowLeft: Object.freeze({ dx: -1, dy: 0 }),
  ArrowRight: Object.freeze({ dx: 1, dy: 0 }),
});

export function tileCursorStep(code: string): TileCursorStep | null {
  return Object.prototype.hasOwnProperty.call(TILE_CURSOR_STEPS, code)
    ? (TILE_CURSOR_STEPS[code] ?? null)
    : null;
}

// Move one tile in the arrow direction and keep the cursor inside the map.
export function moveTileCursorTile(tile: TileCoord, code: string, size: number): TileCoord {
  const step = tileCursorStep(code);
  if (!step || !Number.isFinite(size) || size <= 0) return { x: tile.x, y: tile.y };
  const max = Math.floor(size) - 1;
  return {
    x: Math.max(0, Math.min(max, tile.x + step.dx)),
    y: Math.max(0, Math.min(max, tile.y + step.dy)),
  };
}

export type TileTerrain = 'water' | 'land' | 'hill';

export function tileTerrainForHeight(height: number | undefined): TileTerrain {
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return 'water';
  return height >= 2 ? 'hill' : 'land';
}

export interface TileCursorReadout {
  readonly tile: TileCoord;
  readonly terrain: TileTerrain;
  readonly tool: string;
  readonly detail?: string;
  readonly result?: string;
}

// The polite live readout announces the tile (one-based column and row), its terrain, any
// tile detail, the active tool and the result of the last key press.
export function formatTileCursorReadout(readout: TileCursorReadout): string {
  const asSentence = (value: string): string => {
    const text = value.trim();
    if (!text) return '';
    return /[.!?]$/.test(text) ? text : `${text}.`;
  };
  const parts = [
    `Tile ${readout.tile.x + 1}, ${readout.tile.y + 1}.`,
    `Terrain: ${readout.terrain}.`,
  ];
  const detail = asSentence(readout.detail ?? '');
  if (detail) parts.push(detail);
  const tool = asSentence(readout.tool);
  if (tool) parts.push(`Tool: ${tool}`);
  const result = asSentence(readout.result ?? '');
  if (result) parts.push(result);
  return parts.join(' ');
}
