import { getIndustryType } from '../../data/industries';
import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import { tickIndustryRuntime } from '../cargo/runtime';
import { advanceLiveTownDemand } from '../towns/demand';
import { tickLiveFleet } from '../fleet/liveTick';
import { syncFleetFromTruck } from '../fleet/state';
import { isStationActive } from './queries';
import type { SimContext } from './state';
import { advanceTruck } from './systems';

// One fixed simulation step (1 / ticksPerSecond seconds).
export function tick(ctx: SimContext): void {
  const s = ctx.state;

  // Town demand follows the live day clock: every town gets one tick per live tick and
  // settles its daily demand once on the live day rollover (TWN-009).
  advanceLiveTownDemand(s);

  let dayRolled = false;
  s.tickInDay++;
  if (s.tickInDay >= SETTINGS.ticksPerDay) {
    s.tickInDay = 0;
    s.day++;
    dayRolled = true;
    if (s.truck) {
      const cost = getTruckType(s.truck.typeId).runningCostPerDay;
      s.money -= cost;
      s.truck.runningCostTotal += cost;
    }
  }

  // Production runs every tick. Producers make output from nothing; processors turn input
  // into output, one unit at a time. A full stock cap pauses production.
  for (const ind of s.industries) {
    const type = getIndustryType(ind.typeId);
    if (!type.outputCargoId || type.productionPerDay <= 0) continue;
    const rate = type.productionPerDay / SETTINGS.ticksPerDay;
    if (type.kind === 'processor') {
      const room = type.maxStock - ind.stock;
      if (room <= 0 || ind.inputStock <= 0) continue;
      const make = Math.min(rate, ind.inputStock, room);
      ind.inputStock -= make;
      ind.stock += make;
    } else {
      ind.stock = Math.min(type.maxStock, ind.stock + rate);
    }
  }

  // Recipe runtime state and consumer demand advance once per tick, deterministically.
  tickIndustryRuntime(s);

  // An active stop linked to an industry with output moves cargo into the stop, up to the cap.
  for (const st of s.stations) {
    if (st.industryId === null) continue;
    const ind = s.industries.find((v) => v.id === st.industryId);
    if (!ind) continue;
    const type = getIndustryType(ind.typeId);
    if (!type.outputCargoId || type.maxStock <= 0) continue;
    if (!isStationActive(ctx, st)) continue;
    const room = SETTINGS.stopCargoCap - st.waiting;
    if (room <= 0) continue;
    const moved = Math.min(room, ind.stock);
    if (moved > 0) {
      st.waiting += moved;
      ind.stock -= moved;
    }
  }

  // The legacy single truck runs its full state machine, then its fleet mirror is updated.
  const t = s.truck;
  if (t) advanceTruck(ctx, t);
  const mirror = syncFleetFromTruck(s);

  // Every other fleet vehicle runs the live fleet tick: order state machine with real
  // movement handlers, stop service, hub transfers, refits, wear and reliability.
  tickLiveFleet(ctx, mirror, dayRolled);
}
