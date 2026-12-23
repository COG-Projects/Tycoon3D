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
const NEW_KEY = 'KeyJ';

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
    expect(getKeybindAction('openFinance').group).toBe('Game');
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
      toolRail: 'KeyY',
      toolAirport: 'KeyP',
      openFleet: NEW_KEY,
      openView: 'KeyT',
      toggleTopDown: 'F5',
    });

    expect(manager.resolveCode('KeyY')).toBe('Digit8');
    expect(manager.resolveCode('Digit8')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.resolveCode(NEW_KEY)).toBe('KeyF');
    expect(manager.resolveCode('KeyF')).toBe(KEYBIND_UNBOUND_CODE);
    expect(manager.resolveCode('KeyT')).toBe('KeyO');
    expect(manager.resolveCode('F5')).toBe('KeyC');

    const all = manager.resetAll();
    expect(all).toEqual(DEFAULT_KEYBINDS);
    for (const [action, defaultCode] of NEW_ACTIONS) {
      expect(all[action]).toBe(defaultCode);
      expect(manager.resolveCode(defaultCode)).toBe(defaultCode);
    }
    for (const custom of [NEW_KEY, 'KeyP', 'KeyT', 'KeyY', 'F5']) {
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
});
