import { validateRivalWorldSave } from './sim/rivals/runtime';
import { migrateSave } from './sim/save/migrate';
import { FIRST_SAVE_VERSION, SAVE_KEY_PREFIX } from './sim/save/schema';
import { validateV14GameState } from './sim/save/v14';
import { validateV15GameState } from './sim/save/v15';
import { SAVE_VERSION } from './sim/simulation';
import type { GameState } from './sim/types';

const STORAGE_KEY = `${SAVE_KEY_PREFIX}${SAVE_VERSION}`;

// Storage keys for the other two save channels. They live here so hasSave() can check
// the legacy save, the three manual slots and the rolling autosave without importing UI
// modules (the menu and save panel re-export these names).
export const SAVE_SLOT_COUNT = 3;
export const SAVE_SLOT_KEY_PREFIX = 'tycoon3d.save.slot.';
export const AUTOSAVE_KEY = 'tycoon3d.autosave.v1';

// Validate a v15-shaped save plus the optional live rival world root fields
// (difficulty, rivals, rivalMarket and scenarioRun) added by RIV-012. The fields stay
// optional so older saves still load; malformed values reject the save.
function validateCurrentGameState(data: unknown): GameState | null {
  const state = validateV15GameState(data);
  if (!state) return null;
  if (validateRivalWorldSave(data).length > 0) return null;
  return state;
}

// Entry point for save validation. Current v15 saves are validated directly.
// Valid v5 to v14 saves are migrated to v15 first and then validated.
export function validateGameState(data: unknown): GameState | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const version = (data as { version?: unknown }).version;
  if (version === SAVE_VERSION) return validateCurrentGameState(data);
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= FIRST_SAVE_VERSION &&
    version < SAVE_VERSION
  ) {
    const migrated = migrateSave(data);
    if (migrated === null) return null;
    return validateCurrentGameState(migrated);
  }
  return null;
}

export { validateV14GameState, validateV15GameState };

// Older save keys, newest first, used only when the current key is missing.
function legacyKeys(): string[] {
  const keys: string[] = [];
  for (let v = SAVE_VERSION - 1; v >= FIRST_SAVE_VERSION; v--) keys.push(`${SAVE_KEY_PREFIX}${v}`);
  return keys;
}

export function saveGame(state: GameState): { ok: true } | { ok: false; error: string } {
  // Validate a JSON copy the same way slots and autosave do. The live state object is
  // never mutated, and an invalid state must not replace a good save in storage.
  let validated: GameState | null = null;
  try {
    const plain: unknown = JSON.parse(JSON.stringify(state));
    validated = validateGameState(plain);
  } catch {
    validated = null;
  }
  if (!validated) return { ok: false, error: 'This game state cannot be saved.' };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(validated));
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not save the game in this browser.' };
  }
}

export function loadGame(): { ok: true; state: GameState } | { ok: false; error: string } {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return { ok: false, error: 'Could not read browser storage.' };
  }

  if (raw !== null) {
    try {
      const state = validateGameState(JSON.parse(raw));
      if (!state) return { ok: false, error: 'Saved game is not valid.' };
      return { ok: true, state };
    } catch {
      return { ok: false, error: 'Saved game is not valid.' };
    }
  }

  // No current save: look for an older v5 to v14 save and migrate it. A corrupt or
  // unreadable newest key must not block a valid older backup, so keep trying older keys.
  let sawInvalidLegacy = false;
  for (const key of legacyKeys()) {
    let oldRaw: string | null = null;
    try {
      oldRaw = localStorage.getItem(key);
    } catch {
      return { ok: false, error: 'Could not read browser storage.' };
    }
    if (oldRaw === null) continue;
    let parsed: unknown;
    let state: GameState | null = null;
    try {
      parsed = JSON.parse(oldRaw);
      state = validateGameState(parsed);
    } catch {
      state = null;
    }
    if (!state) {
      sawInvalidLegacy = true;
      continue;
    }
    // Keep the upgraded save under the v15 key. The old key stays as a backup.
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // The game still loads even when the migrated save cannot be stored.
    }
    return { ok: true, state };
  }
  if (sawInvalidLegacy) return { ok: false, error: 'Saved game is not valid.' };
  return { ok: false, error: 'No saved game found.' };
}

export function hasSave(): boolean {
  try {
    if (localStorage.getItem(STORAGE_KEY) !== null) return true;
    if (legacyKeys().some((key) => localStorage.getItem(key) !== null)) return true;
    for (let slot = 1; slot <= SAVE_SLOT_COUNT; slot++) {
      if (localStorage.getItem(`${SAVE_SLOT_KEY_PREFIX}${slot}`) !== null) return true;
    }
    return localStorage.getItem(AUTOSAVE_KEY) !== null;
  } catch {
    return false;
  }
}
