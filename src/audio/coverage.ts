import type { SoundName } from './synth';

// AUD-025: sound coverage map for every player action and every simulation
// event. Each entry names the SoundName that is played, or gives an explicit
// reason why the action or event is silent. The tests read the sim source
// files and fail when a new action or event is not mapped here.

export interface SoundCoverage {
  readonly sound: SoundName;
  // Where the cue comes from (event hook, frame diff, installAudio, ...).
  readonly via: string;
  readonly note?: string;
}

export interface SilentCoverage {
  readonly silent: string;
}

export type CoverageEntry = SoundCoverage | SilentCoverage;

export function isSoundCoverage(entry: CoverageEntry): entry is SoundCoverage {
  return typeof (entry as SoundCoverage).sound === 'string';
}

// Player actions from the core actions seam (GameActionType), the UI action
// port (UI_ACTION_METHODS), the fleet/routes helpers and the HUD/menu events.
export const PLAYER_ACTION_IDS = [
  'buildRoad',
  'buildRoadLine',
  'removeRoad',
  'removeRoadLine',
  'bulldoze',
  'buildDepot',
  'buildStation',
  'buyTruck',
  'sellVehicle',
  'removeTruck',
  'addOrderAt',
  'removeOrder',
  'moveOrder',
  'setOrderLoad',
  'toggleOrderLoad',
  'clearOrders',
  'routeAssign',
  'routeChange',
  'routeClear',
  'routeRecover',
  'vehicleDepart',
  'vehicleArrive',
  'shareOrders',
  'stopSharingOrders',
  'addSharedOrder',
  'removeSharedOrder',
  'moveSharedOrder',
  'updateSharedOrder',
  'speedChange',
  'pause',
  'resume',
  'selectTool',
  'changeRoadMode',
  'rotateStructure',
  'save',
  'load',
  'newGame',
  'errorToast',
  'delivery',
  'pickup',
  'yearRollover',
] as const;

export type PlayerActionId = (typeof PLAYER_ACTION_IDS)[number];

export const ACTION_COVERAGE: Readonly<Record<PlayerActionId, CoverageEntry>> = Object.freeze({
  buildRoad: { sound: 'roadBuild', via: 'Director frame diff on roadVersion' },
  buildRoadLine: {
    sound: 'roadBuild',
    via: 'Director frame diff on roadVersion',
    note: 'count option follows the added tile count',
  },
  removeRoad: { sound: 'roadRemove', via: 'Director frame diff on roadVersion' },
  removeRoadLine: { sound: 'roadRemove', via: 'Director frame diff on roadVersion' },
  bulldoze: {
    sound: 'bulldoze',
    via: 'Director frame diff on structureVersion',
    note: 'depot and station removal; road tiles play roadRemove',
  },
  buildDepot: { sound: 'depotBuild', via: 'Director frame diff on structureVersion' },
  buildStation: { sound: 'stationBuild', via: 'Director frame diff on structureVersion' },
  buyTruck: { sound: 'buyTruck', via: 'vehicleBought event hook' },
  sellVehicle: {
    silent: 'fleet sellVehicle is not on the live event seam yet; no UI sell action is wired',
  },
  removeTruck: {
    sound: 'coin',
    via: 'vehicleSold event hook or Director frame diff (low pitch resale mark)',
  },
  addOrderAt: { sound: 'orderAdd', via: 'orderAdded event hook' },
  removeOrder: {
    sound: 'orderRemove',
    via: 'orderRemoved event hook',
    note: 'plays ordersClear when the last order is removed',
  },
  moveOrder: { sound: 'orderMove', via: 'orderMoved event hook' },
  setOrderLoad: { sound: 'orderLoad', via: 'orderLoadChanged event hook' },
  toggleOrderLoad: { sound: 'orderLoad', via: 'orderLoadChanged event hook' },
  clearOrders: { sound: 'ordersClear', via: 'ordersCleared event hook' },
  routeAssign: { sound: 'orderMove', via: 'routeAssigned / routeSet event hook' },
  routeChange: { sound: 'orderMove', via: 'routeChanged event hook' },
  routeClear: { sound: 'ordersClear', via: 'routeCleared event hook' },
  routeRecover: {
    sound: 'routeRecovered',
    via: 'routeRecovered event hook plus truckStart',
  },
  vehicleDepart: { sound: 'truckStart', via: 'vehicleDeparted event hook or frame diff' },
  vehicleArrive: { sound: 'truckArrive', via: 'vehicleArrived event hook or frame diff' },
  shareOrders: {
    silent: 'shared order group edits are pure route data helpers; no live event or cue yet',
  },
  stopSharingOrders: {
    silent: 'shared order group edits are pure route data helpers; no live event or cue yet',
  },
  addSharedOrder: {
    silent: 'shared order group edits are pure route data helpers; no live event or cue yet',
  },
  removeSharedOrder: {
    silent: 'shared order group edits are pure route data helpers; no live event or cue yet',
  },
  moveSharedOrder: {
    silent: 'shared order group edits are pure route data helpers; no live event or cue yet',
  },
  updateSharedOrder: {
    silent: 'shared order group edits are pure route data helpers; no live event or cue yet',
  },
  speedChange: { sound: 'uiClick', via: 'installAudio speed button watcher' },
  pause: { silent: 'pause is intentionally silent; resuming clicks instead' },
  resume: { sound: 'uiClick', via: 'installAudio speed button watcher' },
  selectTool: { sound: 'uiClick', via: 'installAudio click and keydown watcher' },
  changeRoadMode: { sound: 'uiClick', via: 'installAudio click and keydown watcher' },
  rotateStructure: {
    silent: 'placement preview only; no cue defined for rotating the ghost structure',
  },
  save: { sound: 'save', via: 'toast watcher calls Director.handleSaved' },
  load: { sound: 'load', via: 'toast or click watcher calls Director.handleLoaded' },
  newGame: {
    silent: 'menu start replaces the state with no dedicated cue; load cue stays for loads',
  },
  errorToast: { sound: 'error', via: 'toast watcher calls Director.handleError' },
  delivery: { sound: 'coin', via: 'CargoCuePlayer delivery layers on deliveryPaid' },
  pickup: { sound: 'cargoLoad', via: 'CargoCuePlayer pickup layers on frame cargo diff' },
  yearRollover: { sound: 'yearBell', via: 'Director frame diff on the year' },
});

// Emitted simulation events from src/sim/core/events.ts (GameEventPayloads).
// Keys are kept equal to the GameEventPayloads keys by the AUD-025 test.
export const EVENT_COVERAGE: Readonly<Record<string, CoverageEntry>> = Object.freeze({
  roadBuilt: {
    sound: 'roadBuild',
    via: 'Director frame diff',
    note: 'event hook ignores it; the frame diff plays one cue per frame',
  },
  roadRemoved: { sound: 'roadRemove', via: 'Director frame diff' },
  depotBuilt: { sound: 'depotBuild', via: 'Director frame diff' },
  depotBulldozed: { sound: 'bulldoze', via: 'Director frame diff on structureVersion' },
  stationBuilt: { sound: 'stationBuild', via: 'Director frame diff' },
  stationBulldozed: { sound: 'bulldoze', via: 'Director frame diff on structureVersion' },
  vehicleBought: { sound: 'buyTruck', via: 'Director event hook' },
  orderAdded: { sound: 'orderAdd', via: 'Director event hook' },
  orderRemoved: {
    sound: 'orderRemove',
    via: 'Director event hook',
    note: 'ordersClear when the removed order empties the list',
  },
  orderMoved: { sound: 'orderMove', via: 'Director event hook' },
  orderLoadChanged: { sound: 'orderLoad', via: 'Director event hook' },
  ordersCleared: { sound: 'ordersClear', via: 'Director event hook' },
  deliveryPaid: { sound: 'coin', via: 'Director event hook and CargoCuePlayer' },
});

// Extended event names the Director already accepts beyond the core 13. They
// are not emitted by the current sim, but they are mapped so a future emitter
// gets a cue and the audit stays complete.
export const EXTENDED_EVENT_COVERAGE: Readonly<Record<string, CoverageEntry>> = Object.freeze({
  vehicleSold: { sound: 'coin', via: 'Director event hook (low pitch)' },
  truckSold: { sound: 'coin', via: 'Director event hook (low pitch)' },
  vehicleResold: { sound: 'coin', via: 'Director event hook (low pitch)' },
  routeAssigned: { sound: 'orderMove', via: 'Director event hook' },
  routeSet: { sound: 'orderMove', via: 'Director event hook' },
  routeChanged: { sound: 'orderMove', via: 'Director event hook' },
  routeCleared: { sound: 'ordersClear', via: 'Director event hook' },
  routeRemoved: { sound: 'ordersClear', via: 'Director event hook' },
  routeRecovered: { sound: 'routeRecovered', via: 'Director event hook' },
  vehicleDeparted: { sound: 'truckStart', via: 'Director event hook' },
  vehicleArrived: { sound: 'truckArrive', via: 'Director event hook' },
  orderGhosted: { sound: 'ghostStop', via: 'Director event hook' },
  orderRebuilt: { sound: 'stopRebuilt', via: 'Director event hook' },
  alertRaised: { sound: 'alert', via: 'Director event hook with 8 s cooldown' },
  vehicleStuck: { sound: 'alert', via: 'Director event hook with 8 s cooldown' },
});

// Core dispatch actions (GameActionType). Each one maps to a player action.
export const DISPATCH_ACTION_TO_PLAYER: Readonly<Record<string, PlayerActionId>> = Object.freeze({
  buildRoad: 'buildRoad',
  buildRoadLine: 'buildRoadLine',
  removeRoad: 'removeRoad',
  removeRoadLine: 'removeRoadLine',
  buildDepot: 'buildDepot',
  buildStation: 'buildStation',
  bulldoze: 'bulldoze',
  buyTruck: 'buyTruck',
  addOrderAt: 'addOrderAt',
  removeOrder: 'removeOrder',
  moveOrder: 'moveOrder',
  setOrderLoad: 'setOrderLoad',
  toggleOrderLoad: 'toggleOrderLoad',
  clearOrders: 'clearOrders',
});

// UI action port checks are read-only validators: silent by design.
export const UI_CHECK_METHODS = Object.freeze([
  'checkRoad',
  'checkRoadLine',
  'checkDepot',
  'checkStation',
  'checkBuyTruck',
]);

// Current sound gaps: mapped actions or events with a silent reason. The test
// snapshots this set so a new silent gap fails the audit.
export const CURRENT_GAPS: readonly PlayerActionId[] = Object.freeze([
  'sellVehicle',
  'shareOrders',
  'stopSharingOrders',
  'addSharedOrder',
  'removeSharedOrder',
  'moveSharedOrder',
  'updateSharedOrder',
  'pause',
  'rotateStructure',
  'newGame',
]);

export function silentGaps(): PlayerActionId[] {
  return PLAYER_ACTION_IDS.filter((id) => !isSoundCoverage(ACTION_COVERAGE[id]));
}

// Sound names that play outside one action or event entry.
export const EXTRA_SOUND_USES: Readonly<Partial<Record<SoundName, string>>> = Object.freeze({
  fullLoaded: 'Director plays fullLoaded when a full-load wait finishes or a full load arrives',
});

export function soundNamesUsed(): Set<SoundName> {
  const used = new Set<SoundName>();
  for (const entry of [
    ...Object.values(ACTION_COVERAGE),
    ...Object.values(EVENT_COVERAGE),
    ...Object.values(EXTENDED_EVENT_COVERAGE),
  ]) {
    if (isSoundCoverage(entry)) used.add(entry.sound);
  }
  for (const name of Object.keys(EXTRA_SOUND_USES)) used.add(name as SoundName);
  return used;
}

export function missingEventCoverage(emitted: readonly string[]): string[] {
  return emitted.filter((type) => !(type in EVENT_COVERAGE));
}

export function missingActionCoverage(actions: readonly string[]): string[] {
  const known = new Set<string>(PLAYER_ACTION_IDS);
  return actions.filter((id) => !known.has(id));
}

// Extract keys from a TypeScript interface block that lists "key: ..." lines.
export function interfaceKeys(source: string, name: string): string[] {
  const match = source.match(new RegExp(`interface\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`));
  if (!match) return [];
  const keys: string[] = [];
  for (const line of match[1].split('\n')) {
    const key = line.match(/^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s*[?:]?/);
    if (key) keys.push(key[1]);
  }
  return keys;
}

// Extract the string literals of a const tuple such as UI_ACTION_METHODS.
export function constArrayStrings(source: string, name: string): string[] {
  const match = source.match(new RegExp(`const\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as\\s+const`));
  if (!match) return [];
  const out: string[] = [];
  for (const entry of match[1].matchAll(/'([^']+)'/g)) out.push(entry[1]);
  return out;
}
