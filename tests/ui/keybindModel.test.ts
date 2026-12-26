import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KEYBIND_ACTION_IDS,
  KEYBIND_GROUP_ORDER,
  KEYBIND_RESOLVED_CODE,
  KEYBIND_UNBOUND_CODE,
  KeybindManager,
  getKeybindAction,
  isBindableCode,
  normalizeKeybinds,
  type KeybindActionId,
  type KeybindGroup,
} from '../../src/ui/panels/keybinds';

// UI-069: model coverage for the live rail, dock, airport, panel and view
// shortcuts. Each new action keeps its live default code, resolves to that
// canonical code, and uses the shared conflict and reset rules.
const NEW_ACTIONS: ReadonlyArray<readonly [KeybindActionId, string, KeybindGroup]> = [
  ['toolRail', 'Digit8', 'Tools'],
  ['toolDock', 'Digit9', 'Tools'],
  ['toolAirport', 'Digit0', 'Tools'],
  ['openFleet', 'KeyF', 'Panels'],
  ['openRoutes', 'KeyL', 'Panels'],
  ['openBuy', 'KeyV', 'Panels'],
  ['openAlerts', 'KeyN', 'Panels'],
  ['openView', 'KeyO', 'Panels'],
  ['cycleOverlay', 'KeyU', 'View'],
  ['toggleTopDown', 'KeyC', 'View'],
  ['toggleFollowSelected', 'KeyH', 'View'],
];
// A bindable key that no default action uses.
const NEW_KEY = 'KeyY';

function expectReject(
  manager: KeybindManager,
  action: KeybindActionId,
  code: string,
  message: string,
): void {
  const result = manager.setBinding(action, code);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toBe(message);
}

describe('UI-069 KeybindManager coverage for rail, dock, airport, panel and view actions', () => {
  test('defines the new actions with live defaults, labels, descriptions and groups', () => {
    for (const [action, defaultCode, group] of NEW_ACTIONS) {
      expect(DEFAULT_KEYBINDS[action]).toBe(defaultCode);
      expect(getKeybindAction(action).group).toBe(group);
    }

    // Existing actions keep their groups and defaults next to the new coverage.
    expect(getKeybindAction('openFinance').group).toBe('Panels');
    expect(DEFAULT_KEYBINDS.openFinance).toBe('KeyG');
    expect(getKeybindAction('tileCursor').group).toBe('Game');
    expect(getKeybindAction('toggleIsometric').group).toBe('Game');

    for (const action of KEYBIND_ACTIONS) {
      expect(action.label.trim().length).toBeGreaterThan(0);
      expect(action.description.trim().length).toBeGreaterThan(0);
      expect(DEFAULT_KEYBINDS[action.id]).toBe(action.defaultCode);
      expect(KEYBIND_RESOLVED_CODE[action.id]).toBe(action.defaultCode);
      expect(isBindableCode(action.defaultCode)).toBe(true);
    }
    const defaults = KEYBIND_ACTIONS.map((action) => action.defaultCode);
    expect(new Set(defaults).size).toBe(defaults.length);
    for (const group of KEYBIND_GROUP_ORDER) {
      expect(KEYBIND_ACTIONS.some((action) => action.group === group)).toBe(true);
    }
    for (const id of KEYBIND_ACTION_IDS) {
      expect(getKeybindAction(id).id).toBe(id);
    }
  });

  test('default keys resolve to canonical codes and unknown keys pass through', () => {
    const manager = new KeybindManager();
    for (const [action, defaultCode] of NEW_ACTIONS) {
      expect(manager.codeFor(action)).toBe(defaultCode);
      expect(manager.actionFor(defaultCode)).toBe(action);
      expect(manager.resolveCode(defaultCode)).toBe(defaultCode);
    }
    expect(manager.resolveCode('F5')).toBe('F5');
    expect(manager.resolveCode(NEW_KEY)).toBe(NEW_KEY);
    expect(manager.resolveCode('NumpadEnter')).toBe('NumpadEnter');
  });

  test('each new action can be rebound and reset without touching the other actions', () => {
    for (const [action, defaultCode] of NEW_ACTIONS) {
      const manager = new KeybindManager();
      const result = manager.setBinding(action, NEW_KEY);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.bindings[action]).toBe(NEW_KEY);
      expect(manager.codeFor(action)).toBe(NEW_KEY);
      expect(manager.actionFor(NEW_KEY)).toBe(action);
      expect(manager.resolveCode(NEW_KEY)).toBe(KEYBIND_RESOLVED_CODE[action]);
      expect(manager.resolveCode(defaultCode)).toBe(KEYBIND_UNBOUND_CODE);
      expect(manager.actionFor(defaultCode)).toBeNull();

      const reset = manager.resetAction(action);
      expect(reset.ok).toBe(true);
      expect(manager.codeFor(action)).toBe(defaultCode);
      expect(manager.actionFor(defaultCode)).toBe(action);
      expect(manager.resolveCode(defaultCode)).toBe(defaultCode);
      expect(manager.resolveCode(NEW_KEY)).toBe(NEW_KEY);
      expect(manager.bindings).toEqual(DEFAULT_KEYBINDS);
    }
  });

  test('conflict checks apply across rail, dock, airport, panel and view actions', () => {
    const manager = new KeybindManager();

    expectReject(manager, 'toolRail', 'Digit1', '1 is already bound to View tool.');
    expectReject(manager, 'openFleet', 'KeyO', 'O is already bound to Overview panel.');
    expectReject(manager, 'cycleOverlay', 'Digit9', '9 is already bound to Dock tool.');
    expectReject(manager, 'toolDock', 'KeyH', 'H is already bound to Follow selected vehicle.');

    const reserved = manager.setBinding('toolAirport', 'Tab');
    expect(reserved).toEqual({ ok: false, error: 'Tab is reserved for keyboard navigation.' });
    expect(manager.setBinding('openAlerts', 'NotAKey').ok).toBe(false);
    expect(manager.setBinding('openView', 'ShiftLeft').ok).toBe(false);
    expect(manager.setBinding('bogus' as never, NEW_KEY).ok).toBe(false);
    expect(manager.resetAction('bogus' as never).ok).toBe(false);

    // A rejected rebind leaves the model unchanged.
    expect(manager.bindings).toEqual(DEFAULT_KEYBINDS);

    // Setting the same key again is a no-op that succeeds.
    expect(manager.setBinding('toolRail', 'Digit8').ok).toBe(true);
    expect(manager.resetAction('toolRail').ok).toBe(true);
  });

  test('reset reports a conflict when another action took the default key', () => {
    const manager = new KeybindManager();

    expect(manager.setBinding('openFleet', 'KeyP').ok).toBe(true);
    expect(manager.setBinding('openRoutes', 'KeyF').ok).toBe(true);
    expect(manager.resolveCode('KeyF')).toBe('KeyL');
    expect(manager.resolveCode('KeyL')).toBe(KEYBIND_UNBOUND_CODE);

    const blocked = manager.resetAction('openFleet');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error).toBe('F is already bound to Routes panel.');
    }
    expect(manager.codeFor('openFleet')).toBe('KeyP');

    expect(manager.resetAction('openRoutes').ok).toBe(true);
    expect(manager.codeFor('openRoutes')).toBe('KeyL');
    expect(manager.resetAction('openFleet').ok).toBe(true);
    expect(manager.codeFor('openFleet')).toBe('KeyF');
    expect(manager.bindings).toEqual(DEFAULT_KEYBINDS);
  });

  test('resetAll restores every new action and clears custom bindings', () => {
    const manager = new KeybindManager({
      toolRail: 'F7',
      toolAirport: 'KeyP',
      openFleet: NEW_KEY,
      openView: 'F6',
      toggleTopDown: 'F5',
    });

    expect(manager.resolveCode('F7')).toBe('Digit8');
    expect(manager.resolveCode('Digit8')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.resolveCode(NEW_KEY)).toBe('KeyF');
    expect(manager.resolveCode('KeyF')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.resolveCode('F6')).toBe('KeyO');
    expect(manager.resolveCode('F5')).toBe('KeyC');

    const all = manager.resetAll();
    expect(all).toEqual(DEFAULT_KEYBINDS);
    expect(all.openContracts).toBe('KeyT');
    expect(all.openRivals).toBe('KeyJ');
    for (const [action, defaultCode] of NEW_ACTIONS) {
      expect(all[action]).toBe(defaultCode);
      expect(manager.resolveCode(defaultCode)).toBe(defaultCode);
    }
    for (const custom of [NEW_KEY, 'KeyP', 'F6', 'F7', 'F5']) {
      expect(manager.resolveCode(custom)).toBe(custom);
    }
  });

  test('normalization fills new defaults for old saves and keeps valid rebinds and swaps', () => {
    const legacy = normalizeKeybinds({ toolRoad: 'KeyP', pause: 'Space' });
    expect(legacy.toolRoad).toBe('KeyP');
    for (const [action, defaultCode] of NEW_ACTIONS) {
      expect(legacy[action]).toBe(defaultCode);
    }
    expect(new Set(Object.values(legacy)).size).toBe(KEYBIND_ACTIONS.length);

    const swapped = normalizeKeybinds({
      toolRail: 'Digit9',
      toolDock: 'Digit8',
      openFleet: 'KeyL',
      openRoutes: 'KeyF',
      cycleOverlay: 'KeyH',
      toggleFollowSelected: 'KeyU',
    });
    expect(swapped.toolRail).toBe('Digit9');
    expect(swapped.toolDock).toBe('Digit8');
    expect(swapped.openFleet).toBe('KeyL');
    expect(swapped.openRoutes).toBe('KeyF');
    expect(swapped.cycleOverlay).toBe('KeyH');
    expect(swapped.toggleFollowSelected).toBe('KeyU');
    expect(new Set(Object.values(swapped)).size).toBe(KEYBIND_ACTIONS.length);

    // Duplicates keep the first action in definition order; invalid keys fall back.
    const repaired = normalizeKeybinds({ toolRail: 'KeyF', openFleet: 'KeyF', toolDock: 'Tab' });
    expect(repaired.toolRail).toBe('KeyF');
    expect(repaired.toolDock).toBe('Digit9');
    expect(repaired.openFleet).not.toBe('KeyF');
    expect(isBindableCode(repaired.openFleet)).toBe(true);
    expect(new Set(Object.values(repaired)).size).toBe(KEYBIND_ACTIONS.length);

    const replaced = new KeybindManager();
    replaced.replaceAll({
      openBuy: 'KeyY',
      toggleFollowSelected: 'KeyY',
      cycleOverlay: 'KeyP',
    });
    expect(replaced.codeFor('openBuy')).toBe('KeyY');
    expect(replaced.resolveCode('KeyY')).toBe('KeyV');
    expect(replaced.codeFor('cycleOverlay')).toBe('KeyP');
    expect(replaced.resolveCode('KeyP')).toBe('KeyU');
    expect(replaced.resolveCode('KeyV')).toBe(KEYBIND_UNBOUND_CODE);
    expect(replaced.codeFor('toggleFollowSelected')).not.toBe('KeyY');
    expect(new Set(Object.values(replaced.bindings)).size).toBe(KEYBIND_ACTIONS.length);
  });

  test('Rivals and Contracts actions, Panels grouping, conflicts, reset and old-save defaults', () => {
    expect(KEYBIND_ACTION_IDS).toContain('openContracts');
    expect(KEYBIND_ACTION_IDS).toContain('openRivals');
    expect(DEFAULT_KEYBINDS.openContracts).toBe('KeyT');
    expect(DEFAULT_KEYBINDS.openRivals).toBe('KeyJ');
    expect(DEFAULT_KEYBINDS.rotateBuilding).toBe('KeyR');
    expect(KEYBIND_RESOLVED_CODE.openContracts).toBe('KeyT');
    expect(KEYBIND_RESOLVED_CODE.openRivals).toBe('KeyJ');
    expect(getKeybindAction('openContracts').group).toBe('Panels');
    expect(getKeybindAction('openRivals').group).toBe('Panels');
    expect(getKeybindAction('openFinance').group).toBe('Panels');
    expect(KEYBIND_ACTIONS.filter((action) => action.group === 'Panels').map((action) => action.id)).toEqual([
      'openFinance',
      'openFleet',
      'openRoutes',
      'openBuy',
      'openAlerts',
      'openView',
      'openContracts',
      'openRivals',
    ]);

    const manager = new KeybindManager();
    expect(manager.actionFor('KeyT')).toBe('openContracts');
    expect(manager.actionFor('KeyJ')).toBe('openRivals');
    expect(manager.actionFor('KeyR')).toBe('rotateBuilding');
    expect(manager.resolveCode('KeyT')).toBe('KeyT');
    expect(manager.resolveCode('KeyJ')).toBe('KeyJ');

    const contractsConflict = manager.setBinding('rotateBuilding', 'KeyT');
    expect(contractsConflict.ok).toBe(false);
    if (!contractsConflict.ok) expect(contractsConflict.error).toBe('T is already bound to Contracts panel.');
    const rivalsConflict = manager.setBinding('toolRail', 'KeyJ');
    expect(rivalsConflict.ok).toBe(false);
    if (!rivalsConflict.ok) expect(rivalsConflict.error).toBe('J is already bound to Rivals panel.');
    expect(manager.bindings).toEqual(DEFAULT_KEYBINDS);

    expect(manager.setBinding('openContracts', 'KeyP').ok).toBe(true);
    expect(manager.actionFor('KeyT')).toBeNull();
    expect(manager.resolveCode('KeyT')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.resolveCode('KeyP')).toBe('KeyT');
    expect(manager.setBinding('openRivals', 'F5').ok).toBe(true);
    expect(manager.actionFor('KeyJ')).toBeNull();
    expect(manager.resolveCode('KeyJ')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.resolveCode('F5')).toBe('KeyJ');

    expect(manager.setBinding('openRivals', 'KeyT').ok).toBe(true);
    const blockedReset = manager.resetAction('openContracts');
    expect(blockedReset.ok).toBe(false);
    if (!blockedReset.ok) expect(blockedReset.error).toBe('T is already bound to Rivals panel.');
    expect(manager.resetAll()).toEqual(DEFAULT_KEYBINDS);

    for (const [action, defaultCode] of [
      ['openContracts', 'KeyT'],
      ['openRivals', 'KeyJ'],
    ] as const) {
      const single = new KeybindManager();
      const conflict = single.setBinding(action, 'Digit1');
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) expect(conflict.error).toBe('1 is already bound to View tool.');
      expect(single.setBinding(action, 'KeyP').ok).toBe(true);
      expect(single.codeFor(action)).toBe('KeyP');
      expect(single.actionFor('KeyP')).toBe(action);
      expect(single.actionFor(defaultCode)).toBeNull();
      expect(single.resolveCode('KeyP')).toBe(KEYBIND_RESOLVED_CODE[action]);
      expect(single.resolveCode(defaultCode)).toBe(KEYBIND_UNBOUND_CODE);
      expect(single.resetAction(action).ok).toBe(true);
      expect(single.codeFor(action)).toBe(defaultCode);
      expect(single.actionFor(defaultCode)).toBe(action);
      expect(single.resolveCode('KeyP')).toBe('KeyP');
      expect(single.bindings).toEqual(DEFAULT_KEYBINDS);
    }

    const oldSave = normalizeKeybinds({ toolRoad: 'KeyP' });
    expect(oldSave.openContracts).toBe('KeyT');
    expect(oldSave.openRivals).toBe('KeyJ');
    expect(oldSave.openFinance).toBe('KeyG');
    expect(oldSave.rotateBuilding).toBe('KeyR');
    expect(new Set(Object.values(oldSave)).size).toBe(KEYBIND_ACTIONS.length);

    // An old save that already used KeyT keeps it; the new default moves to a free key.
    const legacyRotate = normalizeKeybinds({ rotateBuilding: 'KeyT' });
    expect(legacyRotate.rotateBuilding).toBe('KeyT');
    expect(legacyRotate.openContracts).not.toBe('KeyT');
    expect(isBindableCode(legacyRotate.openContracts)).toBe(true);
    expect(new Set(Object.values(legacyRotate)).size).toBe(KEYBIND_ACTIONS.length);

    const legacyRail = normalizeKeybinds({ toolRail: 'KeyJ' });
    expect(legacyRail.toolRail).toBe('KeyJ');
    expect(legacyRail.openRivals).not.toBe('KeyJ');
    expect(isBindableCode(legacyRail.openRivals)).toBe(true);
    expect(new Set(Object.values(legacyRail)).size).toBe(KEYBIND_ACTIONS.length);
  });
});
