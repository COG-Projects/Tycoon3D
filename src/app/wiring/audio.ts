import { bridgeSimEventActions, connectSimEvents } from '../../audio/eventHooks';
import { installAudio } from '../../audio/installAudio';
import {
  registerPositionalCamera,
  wirePositionalAudio,
  type PositionalCameraProvider,
  type PositionalHost,
  type PositionalWiring,
} from '../../audio/positionalMix';
import type { Simulation } from '../../sim/simulation';

export interface AudioWiringOptions {
  // Live camera listener provider (for example cameraListenerSource(rig, follow)).
  camera?: PositionalCameraProvider | null;
  // Existing AudioEngine context, SFX destination and live gates for the positional mix.
  host?: PositionalHost | null;
  // Refresh the positional listener every animation frame. Default true in a browser.
  autoStart?: boolean;
}

let positional: PositionalWiring | null = null;

// The positional wiring made by the last wireAudio call, for tests and hosts.
export function getAudioPositionalWiring(): PositionalWiring | null {
  return positional;
}

// Audio wiring for the app entry. The main game calls this once after it makes
// the simulation. All sound details stay inside src/audio/.
// The positional mix reuses the existing AudioEngine destination: music state,
// mute, hidden-tab and volume rules stay with the engine and MixDesk.
export function wireAudio(sim: Simulation, options: AudioWiringOptions = {}): void {
  // Connect the simulation event feed before installAudio builds the Director.
  // The Director subscribes in its constructor, so fleet events and the frame
  // diff share one de-dupe ledger. Live facade calls route through the FND-004
  // action wrapper so they emit on that same feed.
  const connection = connectSimEvents(sim);
  bridgeSimEventActions(sim, connection);
  installAudio(sim);

  // Positional field: the listener follows the live camera (orbit, top-down and
  // follow) and each vehicle channel is mixed into the engine's SFX destination.
  positional?.stop();
  positional = wirePositionalAudio(sim, options);
}

export { registerPositionalCamera };
