import type { MusicState } from '../music';
import type { Snapshot } from './types';

export function computeMusicState(snap: Snapshot): MusicState {
  let state: MusicState = 'calm';
  if (snap.truck) {
    if (snap.status === 'waitingForRoute') state = 'alert';
    else if (snap.status === 'driving') state = 'drive';
    else state = 'work';
  }
  // Fleet activity follows the same priority: alert, then drive, then work.
  if (snap.fleetAlert) return 'alert';
  if (snap.fleetDriving && state !== 'alert') return 'drive';
  if (snap.fleet.length > 0 && state === 'calm') return 'work';
  return state;
}
