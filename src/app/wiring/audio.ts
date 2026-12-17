import { bridgeSimEventActions, connectSimEvents } from '../../audio/eventHooks';
import { installAudio } from '../../audio/installAudio';
import type { Simulation } from '../../sim/simulation';

// Audio wiring for the app entry. The main game calls this once after it makes
// the simulation. All sound details stay inside src/audio/.
export function wireAudio(sim: Simulation): void {
  // Connect the simulation event feed before installAudio builds the Director.
  // The Director subscribes in its constructor, so fleet events and the frame
  // diff share one de-dupe ledger. Live facade calls route through the FND-004
  // action wrapper so they emit on that same feed.
  const connection = connectSimEvents(sim);
  bridgeSimEventActions(sim, connection);
  installAudio(sim);
}
