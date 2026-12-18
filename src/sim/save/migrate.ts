import { CURRENT_SAVE_VERSION, FIRST_SAVE_VERSION, isRecord } from './schema';
import { migrateV5ToV6 } from './v5';
import { migrateV6ToV7 } from './v6';
import { migrateV7ToV8 } from './v7';
import { migrateV8ToV9 } from './v9';
import { migrateV9ToV10 } from './v10';
import { migrateV10ToV11 } from './v11';
import { migrateV11ToV12 } from './v12';
import { migrateV12ToV13 } from './v13';
import { migrateV13ToV14 } from './v14';

// Migration chain for saved games: v5 -> v6 -> v7 -> v8 -> v9 -> v10 -> v11 -> v12 -> v13 -> v14.
// Returns the migrated raw save, or null when the version is unknown or the save is not an object.
export function migrateSave(data: unknown): unknown {
  if (!isRecord(data)) return null;
  const version = data.version;
  if (typeof version !== 'number' || !Number.isInteger(version)) return null;
  if (version < FIRST_SAVE_VERSION || version > CURRENT_SAVE_VERSION) return null;

  let current: unknown = data;
  let guard = 0;
  while (isRecord(current) && current.version !== CURRENT_SAVE_VERSION && guard++ < 10) {
    const from = current.version;
    try {
      if (from === 5) current = migrateV5ToV6(current);
      else if (from === 6) current = migrateV6ToV7(current);
      else if (from === 7) {
        // migrateV7ToV8 stamps SAVE_VERSION; pin the step to v8 so the chain reaches v10.
        const next = migrateV7ToV8(current);
        current = isRecord(next) ? { ...next, version: 8 } : next;
      } else if (from === 8) {
        // migrateV8ToV9 stamps SAVE_VERSION; pin the step to v9 so the chain reaches v10.
        const next = migrateV8ToV9(current);
        current = isRecord(next) ? { ...next, version: 9 } : next;
      } else if (from === 9) {
        // migrateV9ToV10 stamps SAVE_VERSION; pin the step to v10 so the chain reaches v11.
        const next = migrateV9ToV10(current);
        current = isRecord(next) ? { ...next, version: 10 } : next;
      } else if (from === 10) {
        // migrateV10ToV11 stamps SAVE_VERSION; pin the step to v11 so the chain reaches v12.
        const next = migrateV10ToV11(current);
        current = isRecord(next) ? { ...next, version: 11 } : next;
      } else if (from === 11) {
        // migrateV11ToV12 stamps SAVE_VERSION; pin the step to v12 so the chain reaches v13.
        const next = migrateV11ToV12(current);
        current = isRecord(next) ? { ...next, version: 12 } : next;
      } else if (from === 12) {
        // migrateV12ToV13 stamps SAVE_VERSION; pin the step to v13 so the chain reaches v14.
        const next = migrateV12ToV13(current);
        current = isRecord(next) ? { ...next, version: 13 } : next;
      } else if (from === 13) current = migrateV13ToV14(current);
      else return null;
    } catch {
      return null;
    }
  }
  if (!isRecord(current) || current.version !== CURRENT_SAVE_VERSION) return null;
  return current;
}
