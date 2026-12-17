import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AudioEngine } from '../../src/audio/audioEngine';
import {
  CARGO_CUE_COOLDOWN_MS,
  CARGO_CUE_MAX_LAYERS,
  CARGO_CUE_PROFILES,
  CargoCuePlayer,
  CargoCueTracker,
  cargoClassFor,
  cargoCueProfileFor,
  planCargoCue,
  type CargoCueEvent,
  type CargoCueSnapshot,
} from '../../src/audio/cues/cargoCues';
import { Director } from '../../src/audio/director';
import type { MusicEngine } from '../../src/audio/music';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { CARGO_CATALOG, getCargo, type CargoClass } from '../../src/data/cargo/catalog';
import { CARGO_TYPES } from '../../src/data/cargoTypes';
import type { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const ALL_CLASSES: readonly CargoClass[] = ['general', 'bulk', 'liquid', 'chilled', 'heavy', 'mail'];

function representativeCargo(cargoClass: CargoClass): string {
  const cargo = CARGO_CATALOG.find((entry) => entry.cargoClass === cargoClass);
  if (!cargo) throw new Error(`No cargo for class ${cargoClass}`);
  return cargo.id;
}

interface RecordedPlay {
  sound: SoundName;
  opts?: SoundPlayOptions;
}

function makeFakeEngine() {
  const plays: RecordedPlay[] = [];
  let muted = false;
  let hidden = false;
  const engine = {
    play: (sound: SoundName, opts?: SoundPlayOptions) => {
      if (muted || hidden) return;
      plays.push({ sound, opts });
    },
    isMuted: () => muted,
    isHidden: () => hidden,
  };
  return {
    engine,
    plays,
    setMuted: (value: boolean) => {
      muted = value;
    },
    setHidden: (value: boolean) => {
      hidden = value;
    },
  };
}

describe('AUD-005 cargo cue profiles', () => {
  test('all 19 live cargo types map to their catalog class and each class has distinct pickup and delivery layers', () => {
    expect(CARGO_TYPES.length).toBe(19);
    expect(CARGO_CATALOG.length).toBe(19);

    const seenClasses = new Set<CargoClass>();
    for (const cargo of CARGO_TYPES) {
      const catalog = getCargo(cargo.id);
      expect(cargoClassFor(cargo.id)).toBe(catalog.cargoClass);
      const profile = cargoCueProfileFor(cargo.id);
      expect(profile.cargoClass).toBe(catalog.cargoClass);
      expect(profile.pickup.length).toBeGreaterThan(0);
      expect(profile.delivery.length).toBeGreaterThan(0);
      expect(profile.pickup.length).toBeLessThanOrEqual(CARGO_CUE_MAX_LAYERS);
      expect(profile.delivery.length).toBeLessThanOrEqual(CARGO_CUE_MAX_LAYERS);
      expect(profile.pickup[0].sound).toBe('cargoLoad');
      expect(profile.delivery[0].sound).toBe('coin');
      expect(profile.pickup.some((layer) => layer.fullOnly)).toBe(true);
      expect(profile.delivery.some((layer) => layer.fullOnly)).toBe(true);
      seenClasses.add(catalog.cargoClass);
    }
    expect([...seenClasses].sort()).toEqual([...ALL_CLASSES].sort());

    const signatures = new Set<string>();
    for (const cargoClass of ALL_CLASSES) {
      const profile = CARGO_CUE_PROFILES[cargoClass];
      expect(profile.cargoClass).toBe(cargoClass);
      signatures.add(JSON.stringify({ pickup: profile.pickup, delivery: profile.delivery }));
    }
    expect(signatures.size).toBe(ALL_CLASSES.length);

    // Unknown cargo ids fall back to the general profile instead of throwing.
    expect(cargoClassFor('not_a_cargo')).toBe('general');
    expect(cargoCueProfileFor('not_a_cargo')).toBe(CARGO_CUE_PROFILES.general);
  });

  test('partial and full loads vary by class and amount; zero amount is silent', () => {
    const pickupSignatures = new Set<string>();
    const deliverySignatures = new Set<string>();

    for (const cargoClass of ALL_CLASSES) {
      const cargoTypeId = representativeCargo(cargoClass);
      const profile = CARGO_CUE_PROFILES[cargoClass];
      const basePickup = profile.pickup[0];
      const fullPickup = profile.pickup.find((layer) => layer.fullOnly);
      const baseDelivery = profile.delivery[0];
      const fullDelivery = profile.delivery.find((layer) => layer.fullOnly);
      expect(fullPickup).toBeDefined();
      expect(fullDelivery).toBeDefined();
      if (!fullPickup || !fullDelivery) continue;

      // Partial pickup: base layer only, count and pitch follow the amount.
      const partialPickup = planCargoCue('pickup', {
        cargoTypeId,
        amount: 2,
        capacity: 10,
        startUnit: 1,
      });
      expect(partialPickup.full).toBe(false);
      expect(partialPickup.layers).toEqual([basePickup]);
      expect(partialPickup.plays).toHaveLength(1);
      expect(partialPickup.plays[0].sound).toBe('cargoLoad');
      expect(partialPickup.plays[0].opts?.count).toBe(2);
      expect(partialPickup.plays[0].opts?.start).toBe(1);
      expect(partialPickup.plays[0].opts?.pitch).toBeCloseTo(basePickup.pitch * 1.008, 9);

      // Full pickup: base layer plus the class accent layer.
      const fullPickupPlan = planCargoCue('pickup', {
        cargoTypeId,
        amount: 10,
        capacity: 10,
        startUnit: 3,
      });
      expect(fullPickupPlan.full).toBe(true);
      expect(fullPickupPlan.layers).toEqual([basePickup, fullPickup]);
      expect(fullPickupPlan.plays).toHaveLength(2);
      expect(fullPickupPlan.plays[0]).toMatchObject({
        sound: 'cargoLoad',
        opts: { count: 10, start: 3 },
      });
      expect(fullPickupPlan.plays[0].opts?.pitch).toBeCloseTo(basePickup.pitch * 1.04, 9);
      expect(fullPickupPlan.plays[1]).toMatchObject({
        sound: fullPickup.sound,
        opts: { delay: fullPickup.delay },
      });
      expect(fullPickupPlan.plays[1].opts?.pitch).toBeCloseTo(fullPickup.pitch * 1.04, 9);

      // Partial delivery: base coin layer only.
      const partialDelivery = planCargoCue('delivery', { cargoTypeId, amount: 4, capacity: 10 });
      expect(partialDelivery.full).toBe(false);
      expect(partialDelivery.layers).toEqual([baseDelivery]);
      expect(partialDelivery.plays).toHaveLength(1);
      expect(partialDelivery.plays[0].sound).toBe('coin');
      expect(partialDelivery.plays[0].opts?.pitch).toBeCloseTo(baseDelivery.pitch * 1.016, 9);

      // Full delivery: base coin layer plus the class accent layer.
      const fullDeliveryPlan = planCargoCue('delivery', { cargoTypeId, amount: 10, capacity: 10 });
      expect(fullDeliveryPlan.full).toBe(true);
      expect(fullDeliveryPlan.layers).toEqual([baseDelivery, fullDelivery]);
      expect(fullDeliveryPlan.plays).toHaveLength(2);
      expect(fullDeliveryPlan.plays[0].sound).toBe('coin');
      expect(fullDeliveryPlan.plays[0].opts?.pitch).toBeCloseTo(baseDelivery.pitch * 1.04, 9);
      expect(fullDeliveryPlan.plays[1]).toMatchObject({
        sound: fullDelivery.sound,
        opts: { delay: fullDelivery.delay },
      });
      expect(fullDeliveryPlan.plays[1].opts?.pitch).toBeCloseTo(fullDelivery.pitch * 1.04, 9);

      // Amount changes count and pitch.
      const morePickup = planCargoCue('pickup', { cargoTypeId, amount: 5, capacity: 10 });
      expect(morePickup.plays[0].opts?.count).toBe(5);
      expect(morePickup.plays[0].opts?.pitch).not.toBeCloseTo(
        partialPickup.plays[0].opts?.pitch ?? 0,
        9,
      );
      const moreDelivery = planCargoCue('delivery', { cargoTypeId, amount: 5, capacity: 10 });
      expect(moreDelivery.plays[0].opts?.pitch).not.toBeCloseTo(
        partialDelivery.plays[0].opts?.pitch ?? 0,
        9,
      );

      // Zero amount schedules nothing.
      const silent = planCargoCue('pickup', { cargoTypeId, amount: 0, capacity: 10 });
      expect(silent.layers).toEqual([]);
      expect(silent.plays).toEqual([]);

      pickupSignatures.add(
        fullPickupPlan.plays
          .map((play) => `${play.sound}:${(play.opts?.pitch ?? 0).toFixed(4)}:${play.opts?.delay ?? 0}`)
          .join('|'),
      );
      deliverySignatures.add(
        fullDeliveryPlan.plays
          .map((play) => `${play.sound}:${(play.opts?.pitch ?? 0).toFixed(4)}:${play.opts?.delay ?? 0}`)
          .join('|'),
      );
    }

    expect(pickupSignatures.size).toBe(ALL_CLASSES.length);
    expect(deliverySignatures.size).toBe(ALL_CLASSES.length);
  });
});

describe('AUD-005 cargo cue tracker and player', () => {
  test('tracker emits once per real pickup or delivery and suppresses duplicates', () => {
    const tracker = new CargoCueTracker({
      cargoTypeId: null,
      cargoAmount: 0,
      capacity: 10,
      trips: 0,
    });
    const same = (): CargoCueSnapshot => ({
      cargoTypeId: null,
      cargoAmount: 0,
      capacity: 10,
      trips: 0,
    });
    expect(tracker.update(same())).toEqual([]);

    const partial = tracker.update({
      cargoTypeId: 'grain',
      cargoAmount: 2,
      capacity: 10,
      trips: 0,
    });
    expect(partial).toEqual([
      {
        kind: 'pickup',
        cargoTypeId: 'grain',
        amount: 2,
        capacity: 10,
        startUnit: 1,
        full: false,
      },
    ]);
    expect(
      tracker.update({ cargoTypeId: 'grain', cargoAmount: 2, capacity: 10, trips: 0 }),
    ).toEqual([]);

    const full = tracker.update({
      cargoTypeId: 'grain',
      cargoAmount: 10,
      capacity: 10,
      trips: 0,
    });
    expect(full).toEqual([
      {
        kind: 'pickup',
        cargoTypeId: 'grain',
        amount: 8,
        capacity: 10,
        startUnit: 3,
        full: true,
      },
    ]);
    expect(
      tracker.update({ cargoTypeId: 'grain', cargoAmount: 10, capacity: 10, trips: 0 }),
    ).toEqual([]);

    const delivered = tracker.update({
      cargoTypeId: null,
      cargoAmount: 0,
      capacity: 10,
      trips: 1,
    });
    expect(delivered).toEqual([
      {
        kind: 'delivery',
        cargoTypeId: 'grain',
        amount: 10,
        capacity: 10,
        startUnit: 1,
        full: true,
      },
    ]);
    expect(
      tracker.update({ cargoTypeId: null, cargoAmount: 0, capacity: 10, trips: 1 }),
    ).toEqual([]);

    // A processor stop can swap cargo type in one tick: the new type starts at unit 1.
    tracker.update({ cargoTypeId: 'grain', cargoAmount: 4, capacity: 10, trips: 1 });
    const swapped = tracker.update({
      cargoTypeId: 'flour',
      cargoAmount: 3,
      capacity: 10,
      trips: 1,
    });
    expect(swapped).toEqual([
      {
        kind: 'pickup',
        cargoTypeId: 'flour',
        amount: 3,
        capacity: 10,
        startUnit: 1,
        full: false,
      },
    ]);

    // Delivery and pickup in the same tick produce both events, delivery first.
    const both = tracker.update({
      cargoTypeId: 'milk',
      cargoAmount: 2,
      capacity: 10,
      trips: 2,
    });
    expect(both).toEqual([
      {
        kind: 'delivery',
        cargoTypeId: 'flour',
        amount: 3,
        capacity: 10,
        startUnit: 1,
        full: false,
      },
      {
        kind: 'pickup',
        cargoTypeId: 'milk',
        amount: 2,
        capacity: 10,
        startUnit: 1,
        full: false,
      },
    ]);

    tracker.reset({ cargoTypeId: 'milk', cargoAmount: 2, capacity: 10, trips: 2 });
    expect(
      tracker.update({ cargoTypeId: 'milk', cargoAmount: 2, capacity: 10, trips: 2 }),
    ).toEqual([]);
  });

  test('player enforces cooldown, layer cap, pause, mute and hidden gates', () => {
    const fake = makeFakeEngine();
    let now = 0;
    const player = new CargoCuePlayer(fake.engine, { now: () => now });
    const event: CargoCueEvent = {
      kind: 'pickup',
      cargoTypeId: 'grain',
      amount: 10,
      capacity: 10,
      startUnit: 1,
      full: true,
    };

    // Full pickup plays two layers (base + accent), never more than the cap.
    const first = player.play([event]);
    expect(first).toHaveLength(1);
    expect(first[0].plays).toHaveLength(CARGO_CUE_MAX_LAYERS);
    expect(fake.plays.map((p) => p.sound)).toEqual(['cargoLoad', 'orderLoad']);

    // Duplicate call inside the cooldown is suppressed.
    expect(player.play([event])).toEqual([]);
    expect(fake.plays).toHaveLength(2);
    now = CARGO_CUE_COOLDOWN_MS - 1;
    expect(player.play([event])).toEqual([]);
    now = CARGO_CUE_COOLDOWN_MS;
    expect(player.play([event])).toHaveLength(1);
    expect(fake.plays).toHaveLength(4);

    // A different cargo type has its own cooldown key and plays immediately.
    now += 1;
    const other: CargoCueEvent = {
      kind: 'pickup',
      cargoTypeId: 'flour',
      amount: 2,
      capacity: 10,
      startUnit: 1,
      full: false,
    };
    expect(player.play([other])).toHaveLength(1);
    expect(fake.plays).toHaveLength(5);

    // The layer cap option limits one cue to a single layer.
    const cappedFake = makeFakeEngine();
    const capped = new CargoCuePlayer(cappedFake.engine, { maxLayers: 1, now: () => 0 });
    const cappedPlan = capped.play([event]);
    expect(cappedPlan).toHaveLength(1);
    expect(cappedPlan[0].layers).toHaveLength(1);
    expect(cappedPlan[0].plays).toHaveLength(1);
    expect(cappedFake.plays.map((p) => p.sound)).toEqual(['cargoLoad']);

    // Pause suppresses the cue without consuming the cooldown.
    now = 1000;
    expect(player.play([event], true)).toEqual([]);
    player.setPaused(true);
    expect(player.play([event])).toEqual([]);
    player.setPaused(false);
    expect(player.play([event])).toHaveLength(1);
    const afterPause = fake.plays.length;

    // Mute suppresses the cue.
    fake.setMuted(true);
    now = 2000;
    expect(player.play([event])).toEqual([]);
    expect(fake.plays.length).toBe(afterPause);
    fake.setMuted(false);
    expect(player.play([event])).toHaveLength(1);
    const afterMute = fake.plays.length;

    // Hidden tab suppresses the cue.
    fake.setHidden(true);
    now = 3000;
    expect(player.play([event])).toEqual([]);
    expect(fake.plays.length).toBe(afterMute);
    fake.setHidden(false);
    expect(player.play([event])).toHaveLength(1);

    // Zero amount is silent, and reset clears the cooldown.
    const zero: CargoCueEvent = { ...event, amount: 0 };
    expect(player.play([zero])).toEqual([]);
    now = 4000;
    expect(player.play([event])).toHaveLength(1);
    player.reset();
    expect(player.play([event])).toHaveLength(1);
  });
});

describe('AUD-005 Director wiring', () => {
  interface FakeTruck {
    typeId: string;
    status: string;
    dwellReason: string | null;
    cargo: { typeId: string; amount: number } | null;
    trips: number;
    orders: Array<{ id: number; load: 'load' | 'full'; status: 'active' }>;
  }

  function setup() {
    const truck: FakeTruck = {
      typeId: 'small_truck',
      status: 'dwelling',
      dwellReason: null,
      cargo: null,
      trips: 0,
      orders: [],
    };
    const sim = {
      state: { roads: new Uint8Array([0, 0]), depots: [], stations: [], day: 0, truck },
      roadVersion: 0,
      structureVersion: 0,
      getTruckProfit: () => ({ paidBack: false }),
    } as unknown as Simulation;
    const plays: Array<{ name: string; opts?: Record<string, unknown> }> = [];
    const stingers: string[] = [];
    let muted = false;
    let hidden = false;
    const engine = {
      play: (name: string, opts?: Record<string, unknown>) => {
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
      playStinger: (name: string) => {
        stingers.push(name);
      },
    };
    const director = new Director(
      sim,
      engine as unknown as AudioEngine,
      music as unknown as MusicEngine,
    );
    const names = (): string[] => plays.map((p) => p.name);
    return {
      truck,
      director,
      plays,
      names,
      stingers,
      setMuted: (value: boolean) => {
        muted = value;
      },
      setHidden: (value: boolean) => {
        hidden = value;
      },
    };
  }

  test('live pickup and delivery play class/amount layers once, and respect pause, mute and hidden', () => {
    const { truck, director, plays, names, stingers, setMuted, setHidden } = setup();

    // Partial pickup: grain is bulk, so the base cargoLoad layer plays with low pitch.
    truck.cargo = { typeId: 'grain', amount: 2 };
    director.update(false);
    expect(names()).toEqual(['cargoLoad']);
    expect(plays[0].opts?.count).toBe(2);
    expect(plays[0].opts?.start).toBe(1);
    expect(plays[0].opts?.pitch).toBeCloseTo(0.82 * 1.008, 9);

    // Duplicate update with the same snapshot plays nothing.
    const afterPartial = plays.length;
    director.update(false);
    expect(plays.length).toBe(afterPartial);

    // Full pickup: logs is bulk, so the full-load accent layer joins the base layer.
    truck.cargo = { typeId: 'logs', amount: 10 };
    director.update(false);
    expect(names()).toContain('cargoLoad');
    expect(names()).toContain('orderLoad');
    const fullLoad = plays.find((p) => p.name === 'cargoLoad' && p.opts?.count === 10);
    expect(fullLoad?.opts?.start).toBe(1);
    expect(fullLoad?.opts?.pitch).toBeCloseTo(0.82 * 1.04, 9);
    const fullAccent = plays.find((p) => p.name === 'orderLoad');
    expect(fullAccent?.opts?.pitch).toBeCloseTo(0.8 * 1.04, 9);
    expect(fullAccent?.opts?.delay).toBe(0.03);

    // Delivery: logs is bulk, so coin plus the full-load uiClick accent play once.
    const beforeDelivery = plays.length;
    truck.cargo = null;
    truck.trips = 1;
    director.update(false);
    const deliveryPlays = plays.slice(beforeDelivery);
    expect(deliveryPlays.map((p) => p.name)).toEqual(['coin', 'uiClick']);
    expect(deliveryPlays[0].opts?.pitch).toBeCloseTo(0.82 * 1.04, 9);
    expect(deliveryPlays[1].opts?.pitch).toBeCloseTo(0.8 * 1.04, 9);
    expect(deliveryPlays[1].opts?.delay).toBe(0.05);
    expect(stingers).toEqual(['first']);

    const afterDelivery = plays.length;
    director.update(false);
    expect(plays.length).toBe(afterDelivery);

    // Paused pickup is silent and does not replay on resume.
    truck.cargo = { typeId: 'milk', amount: 5 };
    director.update(true);
    expect(plays.length).toBe(afterDelivery);
    director.update(false);
    expect(plays.length).toBe(afterDelivery);

    // Muted pickup is silent and does not replay after unmute.
    setMuted(true);
    truck.cargo = { typeId: 'bread', amount: 3 };
    director.update(false);
    expect(plays.length).toBe(afterDelivery);
    setMuted(false);
    director.update(false);
    expect(plays.length).toBe(afterDelivery);

    // Hidden-tab pickup is silent and does not replay after the tab shows again.
    setHidden(true);
    truck.cargo = { typeId: 'flour', amount: 4 };
    director.update(false);
    expect(plays.length).toBe(afterDelivery);
    setHidden(false);
    director.update(false);
    expect(plays.length).toBe(afterDelivery);

    // A later real pickup still plays after the gates open.
    truck.cargo = { typeId: 'steel', amount: 10 };
    director.update(false);
    expect(names()).toContain('cargoLoad');
    expect(names()).toContain('orderLoad');
  });

  test('director source imports and uses the cargo cue tracker and player', () => {
    const src = stripComments(read('../../src/audio/director.ts'));
    expect(src).toMatch(/from\s*'\.\/cues\/cargoCues'/);
    expect(src).toMatch(/new CargoCuePlayer\(/);
    expect(src).toMatch(/new CargoCueTracker\(/);
    expect(src).toMatch(/cargoTracker\.update\(/);
    expect(src).toMatch(/cargoCues\.play\(/);
    expect(src).toMatch(/engine\.play\('fullLoaded'/);
    expect(src).not.toMatch(/engine\.play\('cargoLoad'/);
    expect(src).not.toMatch(/engine\.play\('coin'/);
  });
});
