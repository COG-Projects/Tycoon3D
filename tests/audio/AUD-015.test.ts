import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  TRANSPORT_CUE_KINDS,
  TRANSPORT_FAMILIES,
  TRANSPORT_VOICE_BOUNDS,
  TransportVoiceBank,
  cueForTransportCue,
  cueRequestsFromSimEvent,
  engineLoopForVehicle,
  transportFamily,
  type TransportSimEvent,
  type TransportVehicleSnapshot,
} from '../../src/audio/transportVoices';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function event(type: string, payload: Record<string, unknown>, tick = 1, sequence = 0): TransportSimEvent {
  return { type, tick, sequence, payload };
}

describe('AUD-015 transport engine loops and cue mapping', () => {
  test('trains, ships and aircraft map to distinct engine loop profiles keyed by class', () => {
    expect(TRANSPORT_FAMILIES).toEqual(['train', 'ship', 'aircraft']);
    expect(transportFamily('train')).toBe('train');
    expect(transportFamily('rail')).toBe('train');
    expect(transportFamily('boat')).toBe('ship');
    expect(transportFamily('ship')).toBe('ship');
    expect(transportFamily('plane')).toBe('aircraft');
    expect(transportFamily('aircraft')).toBe('aircraft');
    for (const bad of ['truck', 'road', '', null, undefined, 4, {}]) {
      expect(transportFamily(bad)).toBeNull();
      expect(engineLoopForVehicle(bad)).toBeNull();
    }

    const samples = [
      ['train', 'steam'],
      ['train', 'diesel'],
      ['train', 'electric'],
      ['rail', 'freight'],
      ['ship', 'cargo'],
      ['ship', 'tug'],
      ['boat', 'speed-ferry'],
      ['plane', 'prop'],
      ['plane', 'turboprop'],
      ['plane', 'jet'],
      ['aircraft', 'airliner'],
    ] as const;
    const profiles = samples.map(([transport, cls]) => engineLoopForVehicle(transport, cls));
    for (const profile of profiles) {
      expect(profile).not.toBeNull();
      expect(Object.isFrozen(profile)).toBe(true);
      expect(profile!.baseHz).toBeGreaterThan(20);
      expect(profile!.baseHz).toBeLessThan(400);
      expect(profile!.rateHz).toBeGreaterThan(0);
      expect(profile!.rateHz).toBeLessThanOrEqual(12);
      expect(profile!.noiseLevel).toBeGreaterThanOrEqual(0);
      expect(profile!.noiseLevel).toBeLessThanOrEqual(1);
      expect(profile!.gain).toBeGreaterThan(0);
      expect(profile!.gain).toBeLessThanOrEqual(0.6);
      expect(profile!.harmonics.length).toBeGreaterThanOrEqual(2);
      expect(Object.isFrozen(profile!.harmonics)).toBe(true);
    }

    // Distinct loop kinds per family and class: train clack, low ship engine, prop and jet.
    expect(engineLoopForVehicle('train', 'steam')!.kind).toBe('train-clack');
    expect(engineLoopForVehicle('train', 'steam')!.rateHz).not.toBe(engineLoopForVehicle('train', 'electric')!.rateHz);
    expect(engineLoopForVehicle('ship', 'cargo')!.kind).toBe('ship-low-engine');
    expect(engineLoopForVehicle('ship', 'cargo')!.baseHz).toBeLessThan(engineLoopForVehicle('train', 'steam')!.baseHz);
    expect(engineLoopForVehicle('plane', 'prop')!.kind).toBe('aircraft-prop');
    expect(engineLoopForVehicle('plane', 'jet')!.kind).toBe('aircraft-jet');
    expect(engineLoopForVehicle('plane', 'jet')!.baseHz).toBeGreaterThan(engineLoopForVehicle('plane', 'prop')!.baseHz);
    expect(engineLoopForVehicle('plane', 'turboprop')!.rateHz).not.toBe(engineLoopForVehicle('plane', 'prop')!.rateHz);
    const kinds = new Set(profiles.map((p) => p!.kind));
    expect([...kinds].sort()).toEqual(['aircraft-jet', 'aircraft-prop', 'ship-low-engine', 'train-clack']);
  });

  test('depart, arrive and stuck cues exist for every family with distinct sounds', () => {
    expect(TRANSPORT_CUE_KINDS).toEqual(['depart', 'arrive', 'stuck']);
    for (const transport of ['train', 'ship', 'plane'] as const) {
      const ids = new Set<string>();
      for (const cue of TRANSPORT_CUE_KINDS) {
        const def = cueForTransportCue(transport, cue);
        expect(def).not.toBeNull();
        expect(def!.kind).toBe(cue);
        expect(def!.freqs.length).toBeGreaterThanOrEqual(2);
        expect(def!.durationSeconds).toBeGreaterThan(0);
        expect(def!.durationSeconds).toBeLessThanOrEqual(TRANSPORT_VOICE_BOUNDS.maxCueDurationSeconds);
        expect(def!.gain).toBeGreaterThan(0);
        expect(def!.gain).toBeLessThanOrEqual(0.6);
        expect(def!.cooldownSeconds).toBeGreaterThan(0);
        expect(def!.cooldownSeconds).toBeLessThanOrEqual(TRANSPORT_VOICE_BOUNDS.maxCooldownSeconds);
        for (const freq of def!.freqs) {
          expect(freq).toBeGreaterThan(40);
          expect(freq).toBeLessThan(2000);
        }
        expect(Object.isFrozen(def)).toBe(true);
        expect(Object.isFrozen(def!.freqs)).toBe(true);
        ids.add(def!.id);
      }
      expect(ids.size).toBe(3);
    }
    expect(cueForTransportCue('train', 'depart')!.id).toBe('train-horn');
    expect(cueForTransportCue('train', 'arrive')!.id).toBe('train-bell');
    expect(cueForTransportCue('ship', 'depart')!.id).toBe('ship-horn');
    expect(cueForTransportCue('ship', 'depart')!.freqs[0]).toBeLessThan(cueForTransportCue('train', 'depart')!.freqs[0]);
    // Aircraft depart differs by class: jet whoosh vs prop buzz.
    expect(cueForTransportCue('plane', 'depart', 'jet')!.id).toBe('aircraft-jet-whoosh');
    expect(cueForTransportCue('plane', 'depart', 'prop')!.id).toBe('aircraft-prop-buzz');
    expect(cueForTransportCue('plane', 'arrive', 'jet')!.id).toBe('aircraft-chime');
    expect(cueForTransportCue('plane', 'stuck', 'jet')!.id).toBe('aircraft-warning');
    for (const cue of TRANSPORT_CUE_KINDS) expect(cueForTransportCue('truck', cue)).toBeNull();
    expect(cueForTransportCue('train', 'other' as never)).toBeNull();
  });
});

describe('AUD-015 simulation event cues, caps and cooldowns', () => {
  test('sim depart, arrive and stuck events map to transport cues; road and unknown events are ignored', () => {
    const departed = cueRequestsFromSimEvent(event('vehicleDeparted', { vehicleId: 7, transport: 'train', vehicleClass: 'diesel' }, 12, 3));
    expect(departed).toHaveLength(1);
    expect(departed[0]).toMatchObject({ cue: 'depart', vehicleId: 7, transport: 'train', vehicleClass: 'diesel', tick: 12 });
    expect(departed[0].key).toContain('vehicledeparted:12:3:7:depart');

    const arrived = cueRequestsFromSimEvent(event('vehicleArrived', { vehicleId: 'ship-2', transport: 'boat', vehicleTypeId: 'cargo' }));
    expect(arrived.map((r) => r.cue)).toEqual(['arrive']);
    expect(cueRequestsFromSimEvent(event('deliveryPaid', { vehicleId: 4, transport: 'plane', vehicleTypeId: 'jet' })).map((r) => r.cue)).toEqual(['arrive']);
    const stuck = cueRequestsFromSimEvent(event('vehicleStuck', { id: 3, transport: 'train' }));
    expect(stuck.map((r) => r.cue)).toEqual(['stuck']);
    expect(cueRequestsFromSimEvent(event('vehicleBlocked', { vehicleId: 9, transport: 'ship' })).map((r) => r.cue)).toEqual(['stuck']);

    // Status-change events carry the same cue kinds.
    expect(cueRequestsFromSimEvent(event('vehicleStatusChanged', { vehicleId: 1, transport: 'train', status: 'driving' })).map((r) => r.cue)).toEqual(['depart']);
    expect(cueRequestsFromSimEvent(event('vehicleStatusChanged', { vehicleId: 1, transport: 'train', status: 'stuck' })).map((r) => r.cue)).toEqual(['stuck']);
    expect(cueRequestsFromSimEvent(event('vehicleStatusChanged', { vehicleId: 1, transport: 'plane', status: 'landed' })).map((r) => r.cue)).toEqual(['arrive']);
    expect(cueRequestsFromSimEvent(event('vehicleStatusChanged', { vehicleId: 1, transport: 'plane', status: 'idle' }))).toEqual([]);

    // Road vehicles and unrelated events never produce transport cues.
    expect(cueRequestsFromSimEvent(event('vehicleDeparted', { vehicleId: 2, transport: 'truck' }))).toEqual([]);
    expect(cueRequestsFromSimEvent(event('vehicleArrived', { vehicleId: 2, transport: 'road', vehicleTypeId: 'vans' }))).toEqual([]);
    expect(cueRequestsFromSimEvent(event('roadBuilt', { transport: 'train' }))).toEqual([]);
    expect(cueRequestsFromSimEvent(null)).toEqual([]);
    expect(cueRequestsFromSimEvent({})).toEqual([]);
    expect(cueRequestsFromSimEvent({ type: 'vehicleStuck', payload: null })).toEqual([]);
  });

  test('cue dedupe, per-vehicle cooldown and global gap hold', () => {
    const bank = new TransportVoiceBank({ startTime: 0 });
    const depart = (id: number, tick: number, seq = 0) =>
      event('vehicleDeparted', { vehicleId: id, transport: 'train', vehicleClass: 'diesel' }, tick, seq);

    const first = bank.handleSimEvent(depart(1, 1));
    expect(first).toHaveLength(1);
    expect(first[0].id).toBe('train-horn');
    expect(first[0].startTime).toBe(0);
    expect(first[0].endTime).toBeCloseTo(0.9, 9);

    // Same event identity is suppressed.
    expect(bank.handleSimEvent(depart(1, 1))).toEqual([]);
    // Another vehicle at the same instant is suppressed by the global gap (0.08 s).
    expect(bank.handleSimEvent(depart(2, 1))).toEqual([]);
    // Same vehicle inside its 2 s cooldown is suppressed even at a new tick.
    bank.update(0.5);
    expect(bank.handleSimEvent(depart(1, 2))).toEqual([]);
    bank.update(0.2);
    const second = bank.handleSimEvent(depart(2, 3));
    expect(second).toHaveLength(1);
    expect(second[0].vehicleId).toBe(2);
    // First vehicle still cooling down; after the cooldown it can play again.
    bank.update(1.5);
    expect(bank.handleSimEvent(depart(1, 3))).toEqual([]);
    bank.update(2.1);
    const again = bank.handleSimEvent(depart(1, 4));
    expect(again).toHaveLength(1);
    expect(again[0].startTime).toBeCloseTo(2.1, 9);
  });

  test('voice caps hold with 100+ mixed vehicles and moving units get loop slots first', () => {
    const bank = new TransportVoiceBank({ maxCueVoices: 2, maxEngineLoops: 8 });
    // Fill the cue cap with ship horns (1.4 s each).
    bank.update(0);
    expect(bank.handleSimEvent(event('vehicleDeparted', { vehicleId: 10, transport: 'ship' }, 1))).toHaveLength(1);
    bank.update(0.2);
    expect(bank.handleSimEvent(event('vehicleDeparted', { vehicleId: 11, transport: 'ship' }, 2))).toHaveLength(1);
    expect(bank.getActiveCueCount()).toBe(2);
    bank.update(0.4);
    // Both cue voices are still ringing, so a third cue waits.
    expect(bank.handleSimEvent(event('vehicleDeparted', { vehicleId: 12, transport: 'ship' }, 3))).toEqual([]);
    // Once the first horn finishes (0 + 1.4 s), a voice frees up.
    bank.update(1.5);
    expect(bank.handleSimEvent(event('vehicleDeparted', { vehicleId: 12, transport: 'ship' }, 4))).toHaveLength(1);
    expect(bank.getActiveCueCount()).toBe(2);

    // Mixed snapshot of 150 vehicles: road, trains, ships and planes.
    const transports = ['truck', 'train', 'boat', 'plane', 'road', 'ship', 'air', 'rail'] as const;
    const classes = ['diesel', 'jet', 'cargo', 'prop', 'tug', 'steam', 'electric', ''];
    const vehicles: TransportVehicleSnapshot[] = [];
    for (let i = 0; i < 150; i += 1) {
      vehicles.push({
        id: i,
        transport: transports[i % transports.length],
        vehicleClass: classes[i % classes.length],
        moving: i >= 130, // only the last 20 are moving
        speed: i >= 130 ? 12 : 0,
      });
    }
    const frozenSnapshot = JSON.stringify(vehicles);
    const loops = bank.engineLoopsForSnapshot(vehicles);
    expect(loops.length).toBeLessThanOrEqual(8);
    expect(loops).toHaveLength(8);
    // Every loop voice is a train, ship or aircraft.
    for (const voice of loops) {
      expect(['train', 'ship', 'aircraft']).toContain(voice.profile.family);
      expect(voice.profile.kind).toBeTruthy();
      expect(voice.gain).toBeGreaterThan(0);
      expect(voice.gain).toBeLessThanOrEqual(0.6);
    }
    // Moving vehicles from the tail of the list took the slots first.
    expect(loops.every((voice) => voice.moving)).toBe(true);
    expect(new Set(loops.map((v) => v.vehicleId)).size).toBe(loops.length);
    expect(JSON.stringify(vehicles)).toBe(frozenSnapshot);
  });

  test('mute, hidden and pause gates suppress cues and loops without touching inputs', () => {
    const bank = new TransportVoiceBank({ startTime: 0 });
    const frozenEvent = Object.freeze({
      type: 'vehicleDeparted',
      tick: 1,
      sequence: 1,
      payload: Object.freeze({ vehicleId: 5, transport: 'plane', vehicleClass: 'jet' }),
    });
    const before = JSON.stringify(frozenEvent);
    const vehicles: readonly TransportVehicleSnapshot[] = Object.freeze([
      Object.freeze({ id: 1, transport: 'train', vehicleClass: 'diesel', moving: true }),
    ]);

    for (const gate of ['muted', 'hidden', 'paused'] as const) {
      if (gate === 'muted') bank.setMuted(true);
      if (gate === 'hidden') {
        bank.setMuted(false);
        bank.setHidden(true);
      }
      if (gate === 'paused') {
        bank.setHidden(false);
        bank.setPaused(true);
      }
      expect(bank.isAudible()).toBe(false);
      expect(bank.handleSimEvent(frozenEvent)).toEqual([]);
      expect(bank.engineLoopsForSnapshot(vehicles)).toEqual([]);
    }
    bank.setPaused(false);
    expect(bank.isAudible()).toBe(true);
    bank.update(0.5);
    expect(bank.handleSimEvent(frozenEvent)).toHaveLength(1);
    expect(bank.engineLoopsForSnapshot(vehicles)).toHaveLength(1);
    expect(JSON.stringify(frozenEvent)).toBe(before);
  });
});

describe('AUD-015 purity', () => {
  test('transport voice module is pure: no imports, Web Audio, DOM, timers, random or sim edits', () => {
    const src = stripComments(read('../../src/audio/transportVoices.ts'));
    expect(src).not.toMatch(/\bimport\s/);
    expect(src).not.toMatch(/\b(AudioContext|window|document|localStorage|Math\.random|Date\.now|setTimeout|setInterval|performance\.now)\b/);
    expect(src).not.toMatch(/from '\.\.\/(sim|render|ui|app|data)\//);
    const bounds = TRANSPORT_VOICE_BOUNDS;
    expect(bounds.maxCueVoices).toBeGreaterThan(0);
    expect(bounds.maxEngineLoops).toBeGreaterThan(0);
  });
});
