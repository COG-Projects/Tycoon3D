import type { Simulation } from '../../sim/simulation';
import type { AudioEngine } from '../audioEngine';
import {
  kindForTransport,
  readVehicleSources,
  spatialFor,
  type ListenerPose,
  type PositionedSource,
  type VehicleSourceState,
} from '../positional';
import type { SoundName } from '../synth';
import {
  toTransportCuePlay,
  transportCueSound,
  transportFamily,
  type ScheduledTransportCue,
  type TransportCueHost,
  type TransportCueMix,
  type TransportCuePlay,
  type TransportVoiceBank,
} from '../transportVoices';
import { num, text, vehicleList } from './values';

export interface TransportInfo {
  transport: string;
  vehicleClass: string;
  vehicleId: number | string;
}

export function syncTransportGates(
  engine: AudioEngine,
  voices: TransportVoiceBank,
  paused: boolean,
): void {
  const gate = engine as unknown as {
    isMuted?: () => boolean;
    isHidden?: () => boolean;
  };
  voices.setMuted(typeof gate.isMuted === 'function' ? gate.isMuted() === true : false);
  voices.setHidden(typeof gate.isHidden === 'function' ? gate.isHidden() === true : false);
  voices.setPaused(paused);
}

export function transportInfoFor(
  sim: Simulation,
  payload: Record<string, unknown>,
): TransportInfo | null {
  const rawId = num(payload.vehicleId) ?? num(payload.id) ?? num(payload.truckId);
  const vehicles = vehicleList(sim);
  const found =
    rawId === null ? null : vehicles.find((vehicle) => num(vehicle.id) === rawId) ?? null;
  const payloadTransport =
    text(payload.transport) ??
    text(payload.vehicleTransport) ??
    text(payload.mode);
  const transport =
    payloadTransport ?? (found ? text(found.transport) : null);
  if (!transport || transportFamily(transport) === null) return null;
  const vehicleClass =
    text(payload.vehicleClass) ??
    text(payload.vehicleTypeId) ??
    text(payload.typeId) ??
    (found ? text(found.typeId) ?? '' : '');
  const vehicleId = rawId ?? 'fleet';
  return { transport, vehicleClass, vehicleId };
}

export function isTransportMotionEvent(type: string): boolean {
  return (
    type === 'vehicleDeparted' ||
    type === 'vehicleStarted' ||
    type === 'truckDeparted' ||
    type === 'routeRecovered' ||
    type === 'vehicleRouteRecovered' ||
    type === 'vehicleArrived' ||
    type === 'truckArrived' ||
    type === 'vehicleDwelling' ||
    type === 'alertRaised' ||
    type === 'alert' ||
    type === 'vehicleAlert' ||
    type === 'vehicleStuck' ||
    type === 'stuckAlert' ||
    type === 'vehicleBlocked' ||
    type === 'vehicleStatusChanged' ||
    type === 'vehicleBought' ||
    type === 'vehiclePurchased' ||
    type === 'truckBought'
  );
}

export function isMovingStatus(status: string): boolean {
  return (
    status === 'driving' ||
    status === 'moving' ||
    status === 'sailing' ||
    status === 'flying' ||
    status === 'departing'
  );
}

export function isArrivedStatus(status: string): boolean {
  return (
    status === 'dwelling' ||
    status === 'arrived' ||
    status === 'docked' ||
    status === 'landed' ||
    status === 'idle'
  );
}

export function spatialMixForVehicle(
  sim: Simulation,
  vehicleId: number | string,
  family: 'train' | 'ship' | 'aircraft',
  listener: ListenerPose | null,
  sources: readonly PositionedSource[],
): TransportCueMix {
  if (!listener) return { pan: 0, gain: 1 };
  let source = sources.find(
    (entry) =>
      entry.id === `vehicle:${String(vehicleId)}` || entry.id === `truck:${String(vehicleId)}`,
  );
  if (!source) {
    // readVehicleSources is capped; look up this one vehicle when it fell past the cap.
    const wanted = String(vehicleId);
    const match = vehicleList(sim).filter(
      (vehicle) => String(num(vehicle.id) ?? vehicle.id) === wanted,
    );
    if (match.length > 0) {
      const filtered = readVehicleSources({
        ...(sim.state as unknown as VehicleSourceState),
        truck: null,
        vehicles: match as unknown as VehicleSourceState['vehicles'],
      });
      source =
        filtered.find((entry) => entry.id === `vehicle:${wanted}`) ??
        filtered.find((entry) => entry.id === `truck:${wanted}`);
    }
  }
  if (!source) return { pan: 0, gain: 1 };
  const kind = kindForTransport(
    family === 'train' ? 'train' : family === 'ship' ? 'boat' : 'plane',
  );
  const spatial = spatialFor(listener, source, kind);
  return { pan: spatial.pan, gain: spatial.audible ? spatial.gain : 0 };
}

export function emitTransportCues(
  sim: Simulation,
  engine: AudioEngine,
  transportHost: TransportCueHost | null,
  transportPlayLog: TransportCuePlay[],
  scheduled: readonly ScheduledTransportCue[],
  readListener: () => ListenerPose | null,
): void {
  if (scheduled.length === 0) return;
  const listener = readListener();
  const sources = listener ? readVehicleSources(sim.state) : [];
  for (const cue of scheduled) {
    const mix = spatialMixForVehicle(sim, cue.vehicleId, cue.family, listener, sources);
    const play = toTransportCuePlay(cue, mix);
    transportPlayLog.push(play);
    if (transportPlayLog.length > 32) transportPlayLog.shift();
    if (play.gain <= 0) continue;
    if (transportHost) {
      transportHost.playCue(play);
    } else {
      const mapping = transportCueSound(play.cueId);
      engine.play(mapping.name as SoundName, { pitch: mapping.pitch });
    }
  }
}
