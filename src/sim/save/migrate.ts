import { CURRENT_SAVE_VERSION, FIRST_SAVE_VERSION, isRecord, type SaveRecord } from './schema';
import { migrateV5ToV6 } from './v5';
import { migrateV6ToV7 } from './v6';
import { migrateV7ToV8 } from './v7';
import { migrateV8ToV9 } from './v9';
import { migrateV9ToV10 } from './v10';
import { migrateV10ToV11 } from './v11';
import { migrateV11ToV12 } from './v12';
import { migrateV12ToV13 } from './v13';
import { migrateV13ToV14 } from './v14';
import { migrateV14ToV15 } from './v15';

// Migration chain for saved games: v5 -> v6 -> ... -> v15. Each step stamps its own target
// version, so the loop never pins versions and follows the chain one version at a time.
export type MigrationStep = (data: unknown) => SaveRecord;

export const MIGRATION_STEPS: Readonly<Record<number, MigrationStep>> = {
  5: migrateV5ToV6,
  6: migrateV6ToV7,
  7: migrateV7ToV8,
  8: migrateV8ToV9,
  9: migrateV9ToV10,
  10: migrateV10ToV11,
  11: migrateV11ToV12,
  12: migrateV12ToV13,
  13: migrateV13ToV14,
  14: migrateV14ToV15,
};

// Returns the migrated raw save, or null when the version is unknown or the save is not an
// object. Optional steps and targetVersion let tests run the same loop over a synthetic
// extra version without changing the real chain.
export function migrateSave(
  data: unknown,
  steps: Readonly<Record<number, MigrationStep>> = MIGRATION_STEPS,
  targetVersion: number = CURRENT_SAVE_VERSION,
): unknown {
  if (!isRecord(data)) return null;
  const version = data.version;
  if (typeof version !== 'number' || !Number.isInteger(version)) return null;
  if (version < FIRST_SAVE_VERSION || version > targetVersion) return null;

  // One loop pass per version in the range; the budget grows with the version range.
  const maxSteps = Math.max(1, targetVersion - FIRST_SAVE_VERSION + 1);
  let current: unknown = data;
  let guard = 0;
  while (isRecord(current) && current.version !== targetVersion && guard++ < maxSteps) {
    const from = current.version;
    if (typeof from !== 'number' || !Number.isInteger(from) || from >= targetVersion) return null;
    const step = steps[from];
    if (!step) return null;
    try {
      current = step(current);
    } catch {
      return null;
    }
    // A step that does not move to a higher version would loop forever; stop cleanly.
    if (isRecord(current) && typeof current.version === 'number' && current.version <= from) {
      return null;
    }
  }
  if (!isRecord(current) || current.version !== targetVersion) return null;
  return current;
}
