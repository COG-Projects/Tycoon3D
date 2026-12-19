// Repo root lookup for the board tooling in packages/board/.
// The board files live at <root>/packages/board/, so the root is two folders up.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BOARD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
