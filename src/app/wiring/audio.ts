import { bridgeSimEventActions, connectSimEvents } from '../../audio/eventHooks';
import { installAudio } from '../../audio/installAudio';
import { AmbienceBeds } from '../../audio/ambience';
import { createNoiseBuffer } from '../../audio/synth';
import type { AmbienceWorld } from '../../audio/ambienceCues';
import {
  getRegisteredPositionalCamera,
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
let ambienceBeds: AmbienceBeds | null = null;
let ambienceSim: Simulation | null = null;

function safeNoiseBuffer(ctx: unknown): unknown {
  try {
    return typeof (ctx as { createBuffer?: unknown })?.createBuffer === 'function'
      ? createNoiseBuffer(ctx as AudioContext)
      : undefined;
  } catch {
    return undefined;
  }
}
let ambienceCamera: (() => { x: number; y: number; z: number } | null) | null = null;

// The positional wiring made by the last wireAudio call, for tests and hosts.
export function getAudioPositionalWiring(): PositionalWiring | null {
  return positional;
}

// The camera-driven ambience beds made by the last wireAudio call, if the host
// supplied a real audio context. Null for light test doubles.
export function getAmbienceBeds(): AmbienceBeds | null {
  return ambienceBeds;
}

export function updateAmbienceBeds(now?: number): void {
  if (!ambienceBeds || !ambienceSim) return;
  ambienceBeds.update(ambienceSim.state as unknown as AmbienceWorld, now);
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

  // Camera-driven ambience beds on top of the accepted AmbienceCues beds. They
  // reuse the engine destination, so mute, hidden-tab, volume and pause rules
  // stay with the AudioEngine and MixDesk. Only real audio contexts get beds;
  // light test doubles keep the positional wiring only.
  ambienceBeds?.stop();
  ambienceBeds = null;
  ambienceSim = sim;
  ambienceCamera =
    options.camera || getRegisteredPositionalCamera()
      ? () => {
          const provider = options.camera ?? getRegisteredPositionalCamera();
          const pose = provider ? provider() : null;
          return pose ? { x: pose.x, y: pose.y, z: pose.z } : null;
        }
      : null;
  const host = options.host ?? null;
  const ctx = host?.ctx ?? null;
  if (host && ctx && typeof (ctx as { createBiquadFilter?: unknown }).createBiquadFilter === 'function') {
    const cameraProvider = ambienceCamera;
    ambienceBeds = new AmbienceBeds({
      ctx: ctx as never,
      destination: host.destination,
      noise: safeNoiseBuffer(ctx as AudioContext),
      muted: host.isMuted?.() === true,
      hidden: host.isHidden?.() === true,
      paused: host.isPaused?.() === true,
      camera: cameraProvider
        ? () => {
            const pose = cameraProvider();
            return pose ? { x: pose.x, z: pose.z } : null;
          }
        : null,
    });
    if (options.autoStart !== false) ambienceBeds.start();
    ambienceBeds.update(sim.state as unknown as AmbienceWorld);
    if (options.autoStart !== false) {
      const loop = (): void => {
        if (!ambienceBeds || !ambienceSim) return;
        ambienceBeds.update(ambienceSim.state as unknown as AmbienceWorld);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }
  }
}

export { registerPositionalCamera };
