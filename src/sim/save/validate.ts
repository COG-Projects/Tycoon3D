import { SAVE_VERSION } from '../simulation';
import type { GameState } from '../types';
import { migrateSave } from './migrate';
import { FIRST_SAVE_VERSION } from './schema';
import { validateV8GameState } from './v8';

// Entry point for save validation. Current v8 saves are validated directly.
// Valid v5, v6 and v7 saves are migrated to v8 first and then validated.
export function validateGameState(data: unknown): GameState | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const version = (data as { version?: unknown }).version;
  if (version === SAVE_VERSION) return validateV8GameState(data);
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= FIRST_SAVE_VERSION &&
    version < SAVE_VERSION
  ) {
    const migrated = migrateSave(data);
    if (migrated === null) return null;
    return validateV8GameState(migrated);
  }
  return null;
}

export { validateV8GameState };
