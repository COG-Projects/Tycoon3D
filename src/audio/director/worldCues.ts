import type { Simulation } from '../../sim/simulation';
import type { AudioEngine } from '../audioEngine';
import { cueKeys, playRemovalCue, type CueLedger } from '../eventHooks';
import type { Snapshot, WorldCaches } from './types';

// Frame diff for roads, depots and stops (AUD-025/AUD-026). The cached
// arrays live in Director so the same window claims cover event removals.
export function updateWorldCues(
  engine: AudioEngine,
  ledger: CueLedger,
  caches: WorldCaches,
  s: Simulation['state'],
  snap: Snapshot,
  prevClock: number,
): void {
  // Roads: count added and removed tiles from the cached array.
  if (snap.roadVersion !== caches.roadCacheVersion) {
    const roads = s.roads;
    let added = 0;
    let removed = 0;
    for (let i = 0; i < roads.length; i++) {
      const cur = roads[i] ? 1 : 0;
      if (cur !== caches.roadCache[i]) {
        if (cur) added++;
        else removed++;
      }
    }
    caches.roadCache = Uint8Array.from(roads, (r) => (r ? 1 : 0));
    caches.roadCacheVersion = snap.roadVersion;
    if (added > 0) engine.play('roadBuild', { count: added });
    if (removed > 0) {
      const prefix = cueKeys.removalRoad();
      if (ledger.claimWindow(prefix, snap.clock, 'frame', prevClock)) {
        playRemovalCue(engine, 'road');
      }
    }
  }

  // Buildings: compare depot and stop ids.
  if (snap.structureVersion !== caches.structureCacheVersion) {
    const curDepots = s.depots.map((d) => d.id);
    const curStations = s.stations.map((st) => st.id);
    const depotAdded = curDepots.some((id) => !caches.depotIds.includes(id));
    const depotRemoved = caches.depotIds.some((id) => !curDepots.includes(id));
    const stationAdded = curStations.some((id) => !caches.stationIds.includes(id));
    const stationRemoved = caches.stationIds.some((id) => !curStations.includes(id));
    caches.depotIds = curDepots;
    caches.stationIds = curStations;
    caches.structureCacheVersion = snap.structureVersion;
    if (depotAdded) engine.play('depotBuild');
    if (stationAdded) engine.play('stationBuild');
    if (depotRemoved || stationRemoved) {
      const prefix = cueKeys.removalBuilding();
      if (ledger.claimWindow(prefix, snap.clock, 'frame', prevClock)) {
        playRemovalCue(engine, 'building');
      }
    }
  }
}
