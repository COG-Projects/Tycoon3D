import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ACTION_COVERAGE,
  CURRENT_GAPS,
  DISPATCH_ACTION_TO_PLAYER,
  EVENT_COVERAGE,
  EXTENDED_EVENT_COVERAGE,
  EXTRA_SOUND_USES,
  PLAYER_ACTION_IDS,
  UI_CHECK_METHODS,
  constArrayStrings,
  interfaceKeys,
  isSoundCoverage,
  missingActionCoverage,
  missingEventCoverage,
  silentGaps,
  soundNamesUsed,
  type CoverageEntry,
} from '../../src/audio/coverage';
import { SOUNDS, type SoundName } from '../../src/audio/synth';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const actionsSrc = read('../../src/sim/core/actions.ts');
const eventsSrc = read('../../src/sim/core/events.ts');
const seamsSrc = read('../../src/ui/seams.ts');
const groupsSrc = read('../../src/sim/routes/groups.ts');

function emittedTypes(src: string): string[] {
  const out = new Set<string>();
  const re = /events\.emit\(\s*'([A-Za-z]+)'/g;
  for (const match of src.matchAll(re)) out.add(match[1]);
  return [...out].sort();
}

function expectValidEntry(id: string, entry: CoverageEntry): void {
  if (isSoundCoverage(entry)) {
    expect({ id, sound: entry.sound, known: entry.sound in SOUNDS }).toEqual({
      id,
      sound: entry.sound,
      known: true,
    });
    expect(entry.via.length).toBeGreaterThan(0);
  } else {
    expect({ id, reason: entry.silent.trim().length > 0 }).toEqual({ id, reason: true });
  }
}

describe('AUD-025 sound coverage audit', () => {
  test('every emitted sim event is mapped to a SoundName or an explicit silent reason', () => {
    const payloadKeys = interfaceKeys(eventsSrc, 'GameEventPayloads');
    expect(payloadKeys.length).toBe(13);
    expect([...Object.keys(EVENT_COVERAGE)].sort()).toEqual([...payloadKeys].sort());
    expect(missingEventCoverage(payloadKeys)).toEqual([]);

    // Every literal emit call in the actions seam must be mapped too.
    const emitted = emittedTypes(actionsSrc);
    expect(emitted.length).toBeGreaterThan(0);
    expect(missingEventCoverage(emitted)).toEqual([]);
    for (const type of emitted) expect(payloadKeys).toContain(type);

    for (const [type, entry] of Object.entries(EVENT_COVERAGE)) expectValidEntry(type, entry);
    for (const [type, entry] of Object.entries(EXTENDED_EVENT_COVERAGE)) {
      expectValidEntry(type, entry);
      expect(type in EVENT_COVERAGE).toBe(false);
    }
  });

  test('every player action is mapped, including build, bulldoze, orders, load rules, routes, groups, speed, save, load and errors', () => {
    const actionKeys = interfaceKeys(actionsSrc, 'GameActionPayloads');
    expect(actionKeys.length).toBe(14);
    expect(Object.keys(DISPATCH_ACTION_TO_PLAYER).sort()).toEqual([...actionKeys].sort());

    const uiMethods = constArrayStrings(seamsSrc, 'UI_ACTION_METHODS');
    expect(uiMethods).toContain('dispatch');
    for (const method of uiMethods) {
      const mapped =
        method === 'dispatch' || method in DISPATCH_ACTION_TO_PLAYER || UI_CHECK_METHODS.includes(method as never);
      expect({ method, mapped }).toEqual({ method, mapped: true });
    }

    for (const [, id] of Object.entries(DISPATCH_ACTION_TO_PLAYER)) {
      expect(PLAYER_ACTION_IDS).toContain(id);
    }
    // Required categories named in the card.
    for (const required of [
      'buildRoad',
      'buildRoadLine',
      'removeRoad',
      'removeRoadLine',
      'bulldoze',
      'buildDepot',
      'buildStation',
      'buyTruck',
      'sellVehicle',
      'addOrderAt',
      'removeOrder',
      'moveOrder',
      'setOrderLoad',
      'toggleOrderLoad',
      'clearOrders',
      'routeAssign',
      'routeChange',
      'routeClear',
      'shareOrders',
      'stopSharingOrders',
      'speedChange',
      'pause',
      'save',
      'load',
      'errorToast',
    ]) {
      expect(PLAYER_ACTION_IDS).toContain(required as never);
    }

    // Group helpers in the route data module each have a mapped action id.
    for (const fn of [
      'shareOrders',
      'stopSharingOrders',
      'addSharedOrder',
      'removeSharedOrder',
      'moveSharedOrder',
      'updateSharedOrder',
    ]) {
      expect(groupsSrc).toContain(`export function ${fn}`);
      expect(PLAYER_ACTION_IDS).toContain(fn as never);
    }

    for (const id of PLAYER_ACTION_IDS) expectValidEntry(id, ACTION_COVERAGE[id]);
    expect(missingActionCoverage(PLAYER_ACTION_IDS.filter((id) => !(id in ACTION_COVERAGE)))).toEqual([]);
  });

  test('every synth SoundName is referenced by the coverage map', () => {
    const used = soundNamesUsed();
    const all = Object.keys(SOUNDS).sort();
    const missing = all.filter((name) => !used.has(name as SoundName));
    expect(missing).toEqual([]);
    for (const name of Object.keys(EXTRA_SOUND_USES)) expect(name in SOUNDS).toBe(true);
  });

  test('reports the current gaps explicitly and fails when a new silent gap appears', () => {
    expect(silentGaps()).toEqual([...CURRENT_GAPS]);
    expect(silentGaps().sort()).toEqual(
      [
        'addSharedOrder',
        'moveSharedOrder',
        'newGame',
        'pause',
        'removeSharedOrder',
        'rotateStructure',
        'sellVehicle',
        'shareOrders',
        'stopSharingOrders',
        'updateSharedOrder',
      ].sort(),
    );
    // Every gap has a plain reason; no gap is an empty placeholder.
    for (const id of CURRENT_GAPS) {
      const entry = ACTION_COVERAGE[id];
      expect(isSoundCoverage(entry)).toBe(false);
      if (!isSoundCoverage(entry)) expect(entry.silent.length).toBeGreaterThan(10);
    }
    // Known live cues are present, not accidentally silenced.
    for (const id of ['bulldoze', 'buildRoad', 'removeRoad', 'buyTruck', 'save', 'load', 'errorToast'] as const) {
      expect(isSoundCoverage(ACTION_COVERAGE[id])).toBe(true);
    }
  });

  test('parser helpers detect an unmapped new event or action', () => {
    const sample = 'interface GameEventPayloads {\n  roadBuilt: X;\n  newEvent: Y;\n}';
    expect(interfaceKeys(sample, 'GameEventPayloads')).toEqual(['roadBuilt', 'newEvent']);
    expect(missingEventCoverage(['roadBuilt', 'newEvent'])).toEqual(['newEvent']);
    expect(missingActionCoverage(['buildRoad', 'brandNewAction'])).toEqual(['brandNewAction']);
    expect(constArrayStrings("const X = ['a', 'b'] as const;", 'X')).toEqual(['a', 'b']);
    expect(emittedTypes("events.emit('vehicleBought', {}); events.emit(\n  'deliveryPaid', {});")).toEqual([
      'deliveryPaid',
      'vehicleBought',
    ]);
  });
});
