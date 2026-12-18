import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AudioEngine } from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import {
  connectSimEvents,
  resolveSimEventSource,
  simClockTick,
  type SimEventLike,
  type SimEventSource,
} from '../../src/audio/eventHooks';
import {
  ALERT_CUE_SOUND,
  REWARD_CUES,
  REWARD_CUE_TYPES,
  playRewardCue,
  rewardCueFingerprint,
  rewardCueKey,
  rewardCueKind,
  rewardCueSignature,
  type RewardCueKind,
} from '../../src/audio/cues/unlockCues';
import type { MusicEngine } from '../../src/audio/music';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const SEED = 4242;

interface Play {
  name: SoundName;
  opts?: SoundPlayOptions;
}

interface Harness {
  sim: Simulation;
  director: Director;
  plays: Play[];
  names: () => SoundName[];
  count: (name: SoundName) => number;
  emit: (type: string, payload: unknown, tick?: number) => SimEventLike;
  setMuted: (value: boolean) => void;
  setHidden: (value: boolean) => void;
}

function makeHarness(): Harness {
  const sim = Simulation.newGame(SEED);
  const plays: Play[] = [];
  let muted = false;
  let hidden = false;
  const engine = {
    play: (name: SoundName, opts?: SoundPlayOptions) => {
      if (muted || hidden) return;
      plays.push({ name, opts });
    },
    setEngine: () => {},
    isMuted: () => muted,
    isHidden: () => hidden,
  };
  const music = {
    setState: () => {},
    setPaused: () => {},
    playStinger: () => {},
  };
  const director = new Director(
    sim,
    engine as unknown as AudioEngine,
    music as unknown as MusicEngine,
  );
  const connection = connectSimEvents(sim);
  if (!connection) throw new Error('Expected an event connection');
  const bus = connection.source as unknown as {
    emit(type: string, payload: unknown, tick?: number): SimEventLike;
  };
  return {
    sim,
    director,
    plays,
    names: () => plays.map((play) => play.name),
    count: (name: SoundName) => plays.filter((play) => play.name === name).length,
    emit: (type: string, payload: unknown, tick = 0) => bus.emit(type, payload, tick),
    setMuted: (value: boolean) => {
      muted = value;
    },
    setHidden: (value: boolean) => {
      hidden = value;
    },
  };
}

describe('AUD-006 unlock, contract, award and alert cues', () => {
  test('each reward cue has a distinct recipe and differs from the alert cue', () => {
    const kinds: RewardCueKind[] = ['unlock', 'contract', 'award'];
    const prints = new Set(kinds.map((kind) => rewardCueFingerprint(kind)));
    expect(prints.size).toBe(kinds.length);
    for (const kind of kinds) {
      expect(REWARD_CUES[kind].length).toBeGreaterThan(0);
      expect(rewardCueFingerprint(kind)).not.toContain(`${ALERT_CUE_SOUND}:`);
      expect(rewardCueSignature(kind)).toEqual({ kind, plays: REWARD_CUES[kind] });
    }
    expect(ALERT_CUE_SOUND).toBe('alert');
    // Alert is its own recipe (single alert sound), so it cannot collide with
    // the three reward recipes.
    for (const kind of kinds) {
      expect(REWARD_CUES[kind].some((play) => play.sound === ALERT_CUE_SOUND)).toBe(false);
    }
  });

  test('event type map covers unlock, contract and award names and rejects others', () => {
    expect(rewardCueKind('unlockGranted')).toBe('unlock');
    expect(rewardCueKind('vehicleUnlocked')).toBe('unlock');
    expect(rewardCueKind('contractCompleted')).toBe('contract');
    expect(rewardCueKind('contract_completed')).toBe('contract');
    expect(rewardCueKind('awardGranted')).toBe('award');
    expect(rewardCueKind('award')).toBe('award');
    expect(rewardCueKind('alertRaised')).toBeNull();
    expect(rewardCueKind('deliveryPaid')).toBeNull();
    expect(rewardCueKind('roadBuilt')).toBeNull();
    for (const types of Object.values(REWARD_CUE_TYPES)) {
      for (const type of types) expect(rewardCueKind(type)).not.toBeNull();
    }
  });

  test('Director plays each reward event through the live event seam once and ignores duplicates', () => {
    const h = makeHarness();
    const connection = resolveSimEventSource(h.sim);
    expect(connection).not.toBeNull();

    // Unlock.
    h.emit('unlockGranted', { typeId: 'city_van' }, 1);
    expect(h.names()).toEqual(REWARD_CUES.unlock.map((play) => play.sound));
    expect(h.plays[0].opts).toEqual({ pitch: 1.15 });
    // Duplicate with the same identity at a later tick stays silent.
    h.emit('vehicleUnlocked', { typeId: 'city_van' }, 2);
    h.director.handleSimEvent({ type: 'unlockGranted', tick: 2, payload: { typeId: 'city_van' } });
    expect(h.count('stopRebuilt')).toBe(1);

    // Contract complete: its own recipe with the coin.
    h.plays.length = 0;
    h.emit('contractCompleted', { contractId: 'first_grain' }, 3);
    expect(h.names()).toEqual(['ordersClear', 'coin']);
    expect(h.plays[1].opts).toEqual({ pitch: 1.05, delay: 0.24 });
    h.emit('contract_completed', { contractId: 'first_grain' }, 4);
    expect(h.count('coin')).toBe(1);

    // Award: full-load fanfare then a high chime.
    h.plays.length = 0;
    h.emit('award', { awardId: 'first_delivery' }, 5);
    expect(h.names()).toEqual(['fullLoaded', 'stopRebuilt']);
    expect(h.plays[1].opts).toEqual({ pitch: 1.25, delay: 0.22 });
    h.emit('awardGranted', { awardId: 'first_delivery' }, 6);
    expect(h.count('fullLoaded')).toBe(1);

    // Alert keeps its own cue and is not doubled by reward handling.
    h.plays.length = 0;
    h.emit('alertRaised', { vehicleId: 1, alert: 'stuck' }, 7);
    expect(h.names()).toEqual(['alert']);
    h.emit('alert', { vehicleId: 1, alert: 'stuck' }, 8);
    expect(h.count('alert')).toBe(1);

    // A different contract id is a new event and plays once.
    h.plays.length = 0;
    h.emit('contractCompleted', { contractId: 'second' }, 9);
    expect(h.count('ordersClear')).toBe(1);
  });

  test('unlock, contract, award and alert cues all have distinct sound sequences', () => {
    const h = makeHarness();
    const sequence = (type: string, payload: unknown): SoundName[] => {
      h.plays.length = 0;
      h.emit(type, payload, 10);
      return h.names();
    };
    const unlock = sequence('unlockGranted', { typeId: 'a' });
    const contract = sequence('contractCompleted', { contractId: 'b' });
    const award = sequence('award', { awardId: 'c' });
    const alert = sequence('alertRaised', { vehicleId: 1, alert: 'd' });
    const prints = new Set([unlock, contract, award, alert].map((names) => names.join('>')));
    expect(prints.size).toBe(4);
    expect(alert).toEqual(['alert']);
  });

  test('mute, hidden tab and pause keep reward cues silent and spend the claim', () => {
    const h = makeHarness();

    // Muted: silent, and unmuting does not replay the same identity.
    h.setMuted(true);
    h.emit('unlockGranted', { typeId: 'muted_type' }, 1);
    expect(h.plays).toEqual([]);
    h.setMuted(false);
    h.emit('unlockGranted', { typeId: 'muted_type' }, 2);
    expect(h.plays).toEqual([]);

    // Hidden tab: silent, and showing the tab does not replay it.
    h.setHidden(true);
    h.emit('contractCompleted', { contractId: 'hidden_contract' }, 3);
    expect(h.plays).toEqual([]);
    h.setHidden(false);
    h.emit('contractCompleted', { contractId: 'hidden_contract' }, 4);
    expect(h.plays).toEqual([]);

    // Paused: award is silent, and resuming does not replay it.
    h.director.update(true);
    h.emit('award', { awardId: 'paused_award' }, 5);
    expect(h.plays).toEqual([]);
    h.director.update(false);
    h.emit('award', { awardId: 'paused_award' }, 6);
    expect(h.plays).toEqual([]);

    // Paused alert is silent and does not replay after resume.
    h.director.update(true);
    h.emit('alertRaised', { vehicleId: 3, alert: 'paused alert' }, 7);
    h.director.update(false);
    h.emit('alert', { vehicleId: 3, alert: 'paused alert' }, 8);
    expect(h.count('alert')).toBe(0);

    // After the gates open a new identity still plays.
    h.emit('unlockGranted', { typeId: 'fresh_type' }, 9);
    expect(h.count('stopRebuilt')).toBe(1);
  });

  test('load resets reward claims and stale or recorded replays stay silent', () => {
    const h = makeHarness();
    h.emit('unlockGranted', { typeId: 'pre_load' }, 0);
    expect(h.count('stopRebuilt')).toBe(1);
    const recorded: SimEventLike = {
      type: 'contractCompleted',
      tick: 0,
      sequence: 99,
      payload: { contractId: 'pre_load_contract' },
    };

    // Advance the clock, then load the state (same state object).
    h.sim.state.tickInDay = 5;
    expect(simClockTick(h.sim.state)).toBe(5);
    h.director.handleLoaded();
    h.plays.length = 0;

    // Stale ticks before the loaded tick stay silent.
    h.emit('award', { awardId: 'old_award' }, 2);
    expect(h.plays).toEqual([]);

    // A recorded pre-load event replay stays silent.
    h.director.handleSimEvent(recorded);
    expect(h.plays).toEqual([]);

    // A fresh identity at the loaded tick plays once.
    h.emit('contractCompleted', { contractId: 'post_load' }, 5);
    expect(h.names()).toEqual(['ordersClear', 'coin']);
    // Duplicate after load is still deduplicated.
    h.director.handleSimEvent({
      type: 'contract_completed',
      tick: 6,
      payload: { contractId: 'post_load' },
    });
    expect(h.count('coin')).toBe(1);
  });

  test('playRewardCue gates on paused, muted and hidden engines directly', () => {
    const plays: string[] = [];
    const engine = {
      play: (name: SoundName) => plays.push(name),
      isMuted: () => false,
      isHidden: () => false,
    };
    expect(playRewardCue('unlock', engine)).toBe(true);
    expect(plays.length).toBe(REWARD_CUES.unlock.length);
    plays.length = 0;
    expect(playRewardCue('unlock', engine, { paused: true })).toBe(false);
    expect(playRewardCue('award', { ...engine, isMuted: () => true })).toBe(false);
    expect(playRewardCue('contract', { ...engine, isHidden: () => true })).toBe(false);
    expect(plays).toEqual([]);
  });

  test('reward claim keys use the identity field and fall back to the tick', () => {
    expect(rewardCueKey('unlock', { typeId: 'x' }, 1)).toBe('unlock:x');
    expect(rewardCueKey('contract', { contractId: 'c1' }, 1)).toBe('contract:c1');
    expect(rewardCueKey('award', { awardId: 'a1' }, 1)).toBe('award:a1');
    expect(rewardCueKey('award', { id: 7 }, 1)).toBe('award:7');
    expect(rewardCueKey('award', {}, 12)).toBe('award:tick:12');
  });

  test('director source wires the reward cues through the live event path', () => {
    const src = read('../../src/audio/director.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(src).toMatch(/from\s*'\.\/cues\/unlockCues'/);
    expect(src).toMatch(/rewardCueKind\(/);
    expect(src).toMatch(/playRewardCue\(/);
    expect(src).toMatch(/resolveSimEventSource\(sim\)/);
    expect(src).toMatch(/attachEventSource\(resolveSimEventSource\(sim\)\)/);
    expect(src).toMatch(/handleSimEvent\(event: SimEventLike\)/);
  });
});
