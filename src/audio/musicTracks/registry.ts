// Track registry and safe lookup helpers.

import { DEFAULT_TRACK_ID, TRACK_IDS, type MusicTrack, type MusicTrackId } from './types';
import { BOOGIE_TRACK } from './boogie';
import { CAPITAL_TRACK } from './capital';
import { HARBOR_TRACK } from './harbor';
import { NIGHT_TRACK } from './night';
import { SUNDAY_TRACK } from './sunday';

// --- Registry ----------------------------------------------------------------

export const TRACKS: Record<MusicTrackId, MusicTrack> = {
  capital: CAPITAL_TRACK,
  harbor: HARBOR_TRACK,
  night: NIGHT_TRACK,
  boogie: BOOGIE_TRACK,
  sunday: SUNDAY_TRACK,
};

export const DEFAULT_TRACK: MusicTrack = CAPITAL_TRACK;

export function isTrackId(value: unknown): value is MusicTrackId {
  return typeof value === 'string' && (TRACK_IDS as readonly string[]).includes(value);
}

// Unknown values fall back to the default track, so old settings always load.
export function resolveTrackId(value: unknown): MusicTrackId {
  return isTrackId(value) ? value : DEFAULT_TRACK_ID;
}

export function getTrack(id: unknown): MusicTrack {
  return TRACKS[resolveTrackId(id)];
}
