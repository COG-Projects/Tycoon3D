import { describe, expect, test } from 'bun:test';
import {
  AmbienceBeds,
  ambienceWorldWithCameraFocus,
  cameraTileForPose,
  readCameraAmbience,
  type AmbienceCameraPose,
} from '../../src/audio/ambience';
import {
  AMBIENCE_FADE_SECONDS,
  type AmbienceWorld,
  type MusicContextLike,
  type MusicGainLike,
} from '../../src/audio/ambienceCues';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// Minimal fake context for AmbienceCues (gains, filters, buffer sources, oscs).
class Param {
  value = 0;
  events: Array<{ kind: string; value: number; time: number }> = [];
  setValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ kind: 'linear', value, time });
    return this;
  }
  cancelScheduledValues(_time: number): this {
    return this;
  }
}

class Gain implements MusicGainLike {
  gain = new Param();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class Filter {
  type = 'lowpass';
  frequency = { value: 0 };
  Q = { value: 0 };
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class Source {
  buffer: unknown = null;
  loop = false;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number, _offset?: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class Osc {
  type = 'sine';
  frequency = { value: 0 };
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(_when: number): void {}
  stop(_when: number): void {}
}

class FakeContext implements MusicContextLike {
  currentTime = 0;
  gains: Gain[] = [];
  filters: Filter[] = [];
  sources: Source[] = [];
  oscs: Osc[] = [];
  createGain(): MusicGainLike {
    const g = new Gain();
    this.gains.push(g);
    return g;
  }
  createBiquadFilter(): any {
    const f = new Filter();
    this.filters.push(f);
    return f;
  }
  createBufferSource(): any {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
  createOscillator(): any {
    const o = new Osc();
    this.oscs.push(o);
    return o;
  }
  createBuffer(_channels: number, _length: number, _rate: number): { getChannelData(c: number): Float32Array } {
    return { getChannelData: () => new Float32Array(0) };
  }
}

function world(overrides: Partial<AmbienceWorld> = {}): AmbienceWorld {
  return {
    mapSize: 5,
    heights: [1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    tickInDay: 0,
    industries: [],
    towns: [],
    truck: null,
    ...overrides,
  };
}

describe('AUD-007 camera-driven ambience beds', () => {
  test('camera tile mapping follows world coordinates and clamps', () => {
    expect(cameraTileForPose({ x: 0, z: 0 }, 5)).toEqual({ x: 2, y: 2 });
    expect(cameraTileForPose({ x: 2.4, z: -1.2 }, 5)).toEqual({ x: 4, y: 1 });
    expect(cameraTileForPose({ x: 100, z: -100 }, 5)).toEqual({ x: 4, y: 0 });
    expect(cameraTileForPose({ x: 0.2, z: 0.2 }, 1)).toEqual({ x: 0, y: 0 });
    expect(cameraTileForPose(null, 5)).toBeNull();
    expect(cameraTileForPose({ x: NaN, z: 0 }, 5)).toBeNull();
    expect(cameraTileForPose({ x: 0, z: 0 }, 0)).toEqual({ x: 0, y: 0 });
  });

  test('camera focus overrides the truck and changes town and industry beds', () => {
    const town = { id: 1, name: 'A', kind: 'town', tile: { x: 0, y: 0 } };
    const industry = {
      id: 2,
      typeId: 'farm',
      tiles: [{ x: 4, y: 4 }],
      stock: 10,
      inputStock: 0,
    };
    const base = world({ towns: [town], industries: [industry] });
    const nearTown = readCameraAmbience(base, { x: -2, z: -2 });
    const nearIndustry = readCameraAmbience(base, { x: 2, z: 2 });
    expect(nearTown.focus).toEqual({ x: 0, y: 0 });
    expect(nearIndustry.focus).toEqual({ x: 4, y: 4 });
    expect(nearTown.levels.town).toBeGreaterThan(nearIndustry.levels.town);
    expect(nearIndustry.levels.industry).toBeGreaterThan(nearTown.levels.industry);
    // Focused world keeps the original sim data; only the listening tile changes.
    const focused = ambienceWorldWithCameraFocus(base, { x: 2, z: 2 });
    expect(focused.towns).toBe(base.towns);
    expect(focused.industries).toBe(base.industries);
    expect(focused.truck).toEqual({ tile: { x: 4, y: 4 } });
  });

  test('water bed follows the camera over water', () => {
    const w = world({ heights: [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] });
    const onWater = readCameraAmbience(w, { x: -2, z: -2 });
    const dry = readCameraAmbience(w, { x: 2, z: 2 });
    expect(onWater.levels.water).toBeGreaterThan(dry.levels.water);
    expect(onWater.waterDistance).toBe(0);
  });

  test('AmbienceBeds updates targets and crossfades when the camera moves', () => {
    const ctx = new FakeContext();
    const bus = new Gain();
    const beds = new AmbienceBeds({ ctx: ctx as unknown as MusicContextLike, destination: bus, noise: {} });
    const town = { id: 1, name: 'A', kind: 'town', tile: { x: 0, y: 0 } };
    const w = world({ towns: [town] });
    beds.start(0);
    const first = beds.update(w, 0, { x: -2, z: -2 });
    expect(first.levels.town).toBeGreaterThan(0);
    expect(beds.getTargets().town).toBe(first.levels.town);
    // Move the camera away: target drops and a fade event is emitted.
    let fadeSeen = false;
    const beds2 = new AmbienceBeds({
      ctx: ctx as unknown as MusicContextLike,
      destination: bus,
      noise: {},
      onEvent: (e) => {
        if (e.type === 'fade' && e.cue === 'town') fadeSeen = true;
      },
    });
    beds2.start(0);
    beds2.update(w, 0, { x: -2, z: -2 });
    beds2.update(w, 0.1, { x: 2, z: 2 });
    expect(fadeSeen).toBe(true);
    // Mid-fade level is between the old and new targets.
    const mid = beds2.getLevels(AMBIENCE_FADE_SECONDS / 2).town;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(beds2.getTargets().town + 1);
  });

  test('mute, hidden tab and pause rules close and reopen the gate', () => {
    const ctx = new FakeContext();
    const bus = new Gain();
    const beds = new AmbienceBeds({ ctx: ctx as unknown as MusicContextLike, destination: bus, noise: {} });
    beds.start(0);
    expect(beds.isAudible()).toBe(true);
    expect(beds.getGateTarget()).toBe(1);
    beds.setMuted(true);
    expect(beds.isMuted()).toBe(true);
    expect(beds.isAudible()).toBe(false);
    expect(beds.getGateTarget()).toBe(0);
    beds.setMuted(false);
    expect(beds.getGateTarget()).toBe(1);
    beds.setHidden(true);
    expect(beds.isHidden()).toBe(true);
    expect(beds.getGateTarget()).toBe(0);
    beds.setHidden(false);
    expect(beds.getGateTarget()).toBe(1);
    // Pause stops the beds; unpausing resumes them.
    beds.setPaused(true, 0);
    expect(beds.isPaused()).toBe(true);
    expect(beds.isRunning()).toBe(false);
    beds.setPaused(false, 0);
    expect(beds.isPaused()).toBe(false);
    expect(beds.isRunning()).toBe(true);
  });

  test('industry activity scales the industry bed level', () => {
    const active = {
      id: 1,
      typeId: 'farm',
      tiles: [{ x: 2, y: 2 }],
      stock: 10,
      inputStock: 0,
    };
    const idle = { ...active, stock: 0, inputStock: 0 };
    const near = readCameraAmbience(world({ industries: [active] }), { x: 0, z: 0 });
    const idleNear = readCameraAmbience(world({ industries: [idle] }), { x: 0, z: 0 });
    expect(near.levels.industry).toBeGreaterThan(0);
    expect(idleNear.levels.industry).toBe(0);
  });

  test('wiring keeps installAudio and registers camera-driven ambience', () => {
    const src = stripComments(read('../../src/app/wiring/audio.ts'));
    expect(src).toContain('installAudio(sim)');
    expect(src).toContain('wirePositionalAudio(sim, options)');
    expect(src).toContain('AmbienceBeds');
    expect(src).toContain('getAmbienceBeds');
    expect(src).not.toMatch(/setMuted|setMusicVolume|setAmbienceVolume|setPreset|setMusicTrack/);
  });
});
