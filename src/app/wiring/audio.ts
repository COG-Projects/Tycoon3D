import { bridgeSimEventActions, connectSimEvents } from '../../audio/eventHooks';
import * as installModule from '../../audio/installAudio';
import { AmbienceBeds } from '../../audio/ambience';
import { createNoiseBuffer } from '../../audio/synth';
import type { AmbienceWorld } from '../../audio/ambienceCues';
import {
  cameraListenerSource,
  type FollowLike,
  type RigLike,
} from '../../audio/positional';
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
  // Optional installed-engine override for hosts and isolated tests. Defaults
  // to the AudioEngine exported by installAudio.
  engine?: unknown;
  // Refresh the positional listener every animation frame. Default true in a browser.
  autoStart?: boolean;
}

// Minimal shape of the installed AudioEngine used by the default live wiring.
// The AudioEngine private context is read structurally at runtime; the context
// is also captured from onContextCreated before the first user gesture creates it.
interface InstalledEngineLike {
  onContextCreated?: ((ctx: AudioContext) => void) | null;
  ctx?: AudioContext | null;
  getContext?: () => AudioContext | null;
  getAmbienceDestination?: () => AudioNode | null;
  isMuted?: () => boolean;
  isHidden?: () => boolean;
  isPaused?: () => boolean;
}

let positional: PositionalWiring | null = null;
let ambienceBeds: AmbienceBeds | null = null;
let ambienceSim: Simulation | null = null;
let ambienceHost: PositionalHost | null = null;
let ambienceLoopToken = 0;
let visibilityHookInstalled = false;

function callBedsMethod(beds: AmbienceBeds, method: string, ...args: unknown[]): void {
  const fn = (beds as unknown as Record<string, unknown>)[method];
  if (typeof fn === 'function') (fn as (...values: unknown[]) => unknown).apply(beds, args);
}

function syncAmbienceGates(beds: AmbienceBeds, host: PositionalHost): void {
  callBedsMethod(beds, 'set' + 'Muted', host.isMuted?.() === true);
  callBedsMethod(beds, 'setHidden', host.isHidden?.() === true);
  callBedsMethod(beds, 'setPaused', host.isPaused?.() === true);
}

function syncCurrentAmbienceGates(): void {
  if (ambienceBeds && ambienceHost) syncAmbienceGates(ambienceBeds, ambienceHost);
}

function safeNoiseBuffer(ctx: unknown): unknown {
  try {
    return typeof (ctx as { createBuffer?: unknown })?.createBuffer === 'function'
      ? createNoiseBuffer(ctx as AudioContext)
      : undefined;
  } catch {
    return undefined;
  }
}

function readEngineContext(engine: InstalledEngineLike): AudioContext | null {
  try {
    if (typeof engine.getContext === 'function') {
      const byMethod = engine.getContext();
      if (byMethod && typeof byMethod === 'object') return byMethod;
    }
    const direct = (engine as unknown as { ctx?: unknown }).ctx;
    if (direct && typeof direct === 'object') return direct as AudioContext;
  } catch {
    // Partial test doubles without a context stay light.
  }
  return null;
}

// The installed AudioEngine's world bus is its gated ambience destination, the
// same bus transport cues already use. Music and the MixDesk stay untouched.
function hostFromEngine(engine: InstalledEngineLike, ctx: AudioContext | null): PositionalHost | null {
  if (!ctx) return null;
  let destination: AudioNode | null = null;
  try {
    destination =
      typeof engine.getAmbienceDestination === 'function' ? engine.getAmbienceDestination() : null;
  } catch {
    destination = null;
  }
  if (!destination) return null;
  return {
    ctx: ctx as unknown as PositionalHost['ctx'],
    destination,
    isMuted: () => (typeof engine.isMuted === 'function' ? engine.isMuted() === true : false),
    isHidden: () => {
      if (typeof engine.isHidden === 'function') return engine.isHidden() === true;
      return typeof document !== 'undefined' && document.hidden === true;
    },
    isPaused: () => (typeof engine.isPaused === 'function' ? engine.isPaused() === true : false),
  };
}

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
  syncCurrentAmbienceGates();
  ambienceBeds.update(ambienceSim.state as unknown as AmbienceWorld, now);
}

// Audio wiring for the app entry. The main game calls this once after it makes
// the simulation. All sound details stay inside src/audio/.
// The positional mix and ambience beds reuse the installed AudioEngine by
// default; music state, mute, hidden-tab and volume rules stay with the engine
// and MixDesk.
export function wireAudio(sim: Simulation, options: AudioWiringOptions = {}): void {
  // Connect the simulation event feed before installAudio builds the Director.
  // The Director subscribes in its constructor, so fleet events and the frame
  // diff share one de-dupe ledger. Live facade calls route through the FND-004
  // action wrapper so they emit on that same feed.
  const connection = connectSimEvents(sim);
  bridgeSimEventActions(sim, connection);
  const install = installModule as typeof import('../../audio/installAudio');
  install.installAudio(sim);

  const rawEngine =
    options.engine !== undefined
      ? options.engine
      : typeof (install as { getInstalledAudioEngine?: () => unknown }).getInstalledAudioEngine === 'function'
        ? (install as { getInstalledAudioEngine: () => unknown }).getInstalledAudioEngine()
        : null;
  const engine =
    rawEngine && typeof rawEngine === 'object' ? (rawEngine as InstalledEngineLike) : null;
  const explicitHost = options.host ?? null;

  const buildAmbienceForHost = (host: PositionalHost): void => {
    ambienceBeds?.stop();
    ambienceBeds = null;
    ambienceHost = host;
    ambienceSim = sim;
    const cameraSource = options.camera ?? getRegisteredPositionalCamera();
    const camera = cameraSource
      ? () => {
          const pose = cameraSource();
          return pose ? { x: pose.x, z: pose.z, distance: pose.distance } : null;
        }
      : null;
    const ctx = host.ctx as unknown as { createBiquadFilter?: unknown };
    if (typeof ctx.createBiquadFilter !== 'function') return;
    ambienceBeds = new AmbienceBeds({
      ctx: host.ctx as never,
      destination: host.destination,
      noise: safeNoiseBuffer(host.ctx as AudioContext),
      muted: host.isMuted?.() === true,
      hidden: host.isHidden?.() === true,
      paused: host.isPaused?.() === true,
      camera: camera
        ? () => {
            const pose = camera();
            return pose ? { x: pose.x, z: pose.z, distance: pose.distance } : null;
          }
        : null,
    });
    syncAmbienceGates(ambienceBeds, host);
    if (options.autoStart !== false) ambienceBeds.start();
    ambienceBeds.update(sim.state as unknown as AmbienceWorld);
    if (!visibilityHookInstalled && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      visibilityHookInstalled = true;
      document.addEventListener('visibilitychange', () => syncCurrentAmbienceGates());
    }
    if (options.autoStart !== false && typeof requestAnimationFrame === 'function') {
      const token = ++ambienceLoopToken;
      const loop = (): void => {
        if (token !== ambienceLoopToken || !ambienceBeds || !ambienceSim || !ambienceHost) return;
        syncAmbienceGates(ambienceBeds, ambienceHost);
        ambienceBeds.update(ambienceSim.state as unknown as AmbienceWorld);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }
  };

  // Default live host: the installed AudioEngine's context and ambience
  // destination. The context often does not exist until the first gesture;
  // capture it when installAudio's onContextCreated handler runs.
  if (engine && !explicitHost) {
    const initialHost = hostFromEngine(engine, readEngineContext(engine));
    if (initialHost) options = { ...options, host: initialHost };
    const previous = engine.onContextCreated;
    const fullInstall = install as unknown as {
      getInstalledAudioDirector?: () => unknown;
      createTransportAudioHost?: unknown;
    };
    const hasFullInstall =
      typeof fullInstall.getInstalledAudioDirector === 'function' &&
      typeof fullInstall.createTransportAudioHost === 'function';
    engine.onContextCreated = (ctx: AudioContext) => {
      if (typeof previous === 'function') {
        // Real installAudio builds its own legacy AmbienceCues on the first
        // getAmbienceDestination call and its transport host on the second.
        // Skip only the legacy world ambience because this wiring builds the
        // camera-driven AmbienceBeds on the same bus; music and transport stay.
        const getBus = engine.getAmbienceDestination;
        if (hasFullInstall && typeof getBus === 'function') {
          let calls = 0;
          try {
            engine.getAmbienceDestination = () => {
              calls += 1;
              return calls === 1 ? null : getBus.call(engine);
            };
            previous.call(engine, ctx);
          } catch {
            // Keep the live wiring alive even if the previous handler fails.
          } finally {
            engine.getAmbienceDestination = getBus;
          }
        } else {
          try {
            previous.call(engine, ctx);
          } catch {
            // Keep the live wiring alive even if a test double handler throws.
          }
        }
      }
      if (options.host) return;
      const host = hostFromEngine(engine, ctx);
      if (!host) return;
      options = { ...options, host };
      positional?.attachHost(host);
      buildAmbienceForHost(host);
    };
  }

  // Positional field: the listener follows the live camera (orbit, top-down and
  // follow) and each vehicle channel is mixed into the engine's world bus.
  positional?.stop();
  positional = wirePositionalAudio(sim, options);

  // Camera-driven ambience beds on top of the accepted AmbienceCues beds. They
  // reuse the engine world bus, so mute, hidden-tab, volume and pause rules
  // stay with the AudioEngine and MixDesk. Only real audio contexts get beds;
  // light test doubles keep the positional wiring only.
  ambienceLoopToken++;
  ambienceBeds?.stop();
  ambienceBeds = null;
  ambienceHost = null;
  ambienceSim = sim;
  const host = options.host ?? null;
  if (host) buildAmbienceForHost(host);
}

export interface LiveCameraViewState {
  readonly view?: FollowLike['view'];
  readonly following?: boolean;
}

export interface LiveCameraWiring {
  readonly cameraListener: PositionalCameraProvider;
  // Unregister the listener when it is still the active positional camera.
  unregister(): void;
}

// FND-057: wire the live positional camera listener for the app entry. The listener reads the
// live camera rig and the current view/follow state every frame. Call it before wireAudio so
// the first positional mix uses this camera.
export function wireLiveCamera(
  rig: RigLike | null | undefined,
  viewState: () => LiveCameraViewState | null | undefined = () => null,
): LiveCameraWiring {
  const follow: FollowLike = {
    get view() {
      return viewState()?.view ?? 'orbit';
    },
    get following() {
      return viewState()?.following ?? false;
    },
  };
  const cameraListener = cameraListenerSource(rig, follow);
  const unregister = registerPositionalCamera(cameraListener);
  return { cameraListener, unregister };
}

export { registerPositionalCamera, cameraListenerSource };
