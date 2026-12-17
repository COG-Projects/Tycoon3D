import { describe, expect, test } from 'bun:test';
import {
  ARRANGEMENT,
  BAR_SECONDS,
  LAYER_IDS,
  LOOP_BARS,
  MUSIC_STATES,
  PHRASE_BARS,
  targetsForBar,
  type LayerId,
  type MixLevels,
  type MusicStateName,
} from '../../src/audio/musicTheme';
import {
  LAYER_FADE_SECONDS,
  type LayerEvent,
  type MusicContextLike,
  type MusicFilterLike,
  type MusicGainLike,
  type MusicOscLike,
  type MusicPannerLike,
  type MusicParamLike,
  type MusicSourceLike,
} from '../../src/audio/musicLayers';
import { MIXER_GATE_TAU, MusicMixer, type MixerEvent } from '../../src/audio/musicMixer';

// --- Fake Web Audio graph ---------------------------------------------------

interface ParamEvent {
  kind: 'set' | 'linear' | 'exp' | 'target' | 'cancel' | 'hold';
  value: number;
  time: number;
  tau?: number;
}

class FakeParam implements MusicParamLike {
  value = 0;
  events: ParamEvent[] = [];

  setValueAtTime(value: number, time: number): unknown {
    this.events.push({ kind: 'set', value, time });
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): unknown {
    this.events.push({ kind: 'linear', value, time });
    this.value = value;
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number): unknown {
    this.events.push({ kind: 'exp', value, time });
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number, time: number, timeConstant: number): unknown {
    this.events.push({ kind: 'target', value, time, tau: timeConstant });
    this.value = value;
    return this;
  }
  cancelScheduledValues(time: number): unknown {
    this.events.push({ kind: 'cancel', value: this.value, time });
    return this;
  }
  cancelAndHoldAtTime(time: number): unknown {
    this.events.push({ kind: 'hold', value: this.value, time });
    return this;
  }
}

interface NodeLike {
  destinations: unknown[];
}

class FakeGain implements MusicGainLike, NodeLike {
  gain = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeOsc implements MusicOscLike, NodeLike {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  detune = new FakeParam();
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number): void {
    this.startedAt = when;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeFilter implements MusicFilterLike, NodeLike {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakePanner implements MusicPannerLike, NodeLike {
  pan = new FakeParam();
  destinations: unknown[] = [];
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
}

class FakeSource implements MusicSourceLike, NodeLike {
  buffer: unknown = null;
  loop = false;
  destinations: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  offset: number | undefined = undefined;
  connect(destination: unknown): unknown {
    this.destinations.push(destination);
    return destination;
  }
  start(when: number, offset?: number): void {
    this.startedAt = when;
    this.offset = offset;
  }
  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class FakeContext implements MusicContextLike {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];

  createGain(): MusicGainLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createOscillator(): MusicOscLike {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createBiquadFilter(): MusicFilterLike {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createStereoPanner(): MusicPannerLike {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createBufferSource(): MusicSourceLike {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
}

// --- Helpers ----------------------------------------------------------------

type BarEvent = Extract<LayerEvent, { type: 'bar' }>;
type RampEvent = Extract<LayerEvent, { type: 'ramp' }>;
type GateEvent = Extract<MixerEvent, { type: 'gate' }>;

function reaches(node: unknown, target: unknown): boolean {
  const stack: unknown[] = [node];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === target) return true;
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    const dests = (cur as Partial<NodeLike>).destinations;
    if (Array.isArray(dests)) stack.push(...dests);
  }
  return false;
}

const EMPTY_MIX = (): Record<LayerId, number> => ({
  pad: 0,
  bass: 0,
  lead: 0,
  pluck: 0,
  rhythm: 0,
  bells: 0,
});

// Layer gain stage of the latest run: the newest six gains wired into the gate,
// in LAYER_IDS order (createLayers iterates LAYER_IDS).
function currentStage(ctx: FakeContext, gate: FakeGain): Record<LayerId, FakeGain> {
  const wired = ctx.gains.filter((g) => g !== gate && g.destinations.includes(gate));
  const active = wired.slice(-LAYER_IDS.length);
  const stage = {} as Record<LayerId, FakeGain>;
  LAYER_IDS.forEach((id, i) => {
    stage[id] = active[i];
  });
  return stage;
}

function makeMixer(options: { state?: MusicStateName; muted?: boolean; hidden?: boolean } = {}) {
  const ctx = new FakeContext();
  const events: MixerEvent[] = [];
  const barNotes: Array<Record<LayerId, number>> = [];
  const seenSources = new Set<unknown>();
  let gate: FakeGain | null = null;

  const mixer = new MusicMixer({
    ctx,
    destination: 'music-bus',
    noise: 'noise-buffer',
    state: options.state ?? 'calm',
    muted: options.muted,
    hidden: options.hidden,
    onEvent: (event) => {
      events.push(event);
      if (event.type !== 'bar' || !gate) return;
      const stage = currentStage(ctx, gate);
      const counts = EMPTY_MIX();
      const all: Array<FakeOsc | FakeSource> = [...ctx.oscs, ...ctx.sources];
      for (const src of all) {
        if (seenSources.has(src)) continue;
        seenSources.add(src);
        for (const id of LAYER_IDS) {
          if (reaches(src, stage[id])) counts[id] += 1;
        }
      }
      barNotes.push(counts);
    },
  });
  // The mixer builds its gate first, so it is the first gain of the context.
  const gateGain = ctx.gains[0] as FakeGain;
  gate = gateGain;
  return { ctx, mixer, events, barNotes, gate: gateGain };
}

function run(ctx: FakeContext, mixer: MusicMixer, from: number, until: number, step = 0.05): void {
  const steps = Math.max(0, Math.ceil((until - from) / step));
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(until, from + i * step);
    ctx.currentTime = t;
    mixer.update(t);
  }
}

const barEvents = (events: MixerEvent[]): BarEvent[] =>
  events.filter((e): e is BarEvent => e.type === 'bar');
const rampEvents = (events: MixerEvent[]): RampEvent[] =>
  events.filter((e): e is RampEvent => e.type === 'ramp');
const gateEvents = (events: MixerEvent[]): GateEvent[] =>
  events.filter((e): e is GateEvent => e.type === 'gate');
const rampsAt = (events: MixerEvent[], time: number): RampEvent[] =>
  rampEvents(events).filter((r) => Math.abs(r.time - time) < 1e-9);

// Layer gains must only change with a set-to-current + linearRamp pair over
// LAYER_FADE_SECONDS, followed by a pin set at the target just after the ramp.
function assertSmoothLayerChanges(layers: Record<LayerId, MusicGainLike>): void {
  for (const id of LAYER_IDS) {
    const param = layers[id].gain as FakeParam;
    const changes = param.events.filter((e) => e.kind === 'set' || e.kind === 'linear');
    expect(changes.length).toBeGreaterThan(0);
    expect(changes[0].kind).toBe('set');
    let current = changes[0].value;
    let prevTime = changes[0].time;
    for (let i = 1; i < changes.length; i++) {
      const e = changes[i];
      if (e.kind === 'set') {
        expect(e.value).toBeCloseTo(current, 9);
        expect(e.time).toBeGreaterThanOrEqual(prevTime - 1e-9);
        prevTime = e.time;
      } else {
        expect(e.time - prevTime).toBeCloseTo(LAYER_FADE_SECONDS, 9);
        current = e.value;
        prevTime = e.time;
        const pin = changes[i + 1];
        expect(pin).toBeDefined();
        expect(pin.kind).toBe('set');
        expect(pin.value).toBeCloseTo(current, 9);
        expect(pin.time).toBeGreaterThanOrEqual(e.time - 1e-9);
        expect(pin.time - e.time).toBeLessThanOrEqual(0.01);
        prevTime = pin.time;
        i++;
      }
    }
  }
}

// --- Mixer ------------------------------------------------------------------

describe('AUD-010 music loop mixer', () => {
  test('wires one gate after the layer stage, starts silent and accepts all four states', () => {
    const { ctx, mixer, gate } = makeMixer();
    expect(ctx.gains[0]).toBe(gate);
    expect(gate.destinations).toEqual(['music-bus']);
    expect(gate.gain.value).toBe(0);
    expect(gate.gain.events).toHaveLength(0);

    const stage = currentStage(ctx, gate);
    expect(Object.keys(stage).sort()).toEqual([...LAYER_IDS].sort());
    for (const id of LAYER_IDS) {
      expect(stage[id].destinations).toContain(gate);
      expect((stage[id].gain as FakeParam).value).toBe(0);
    }

    expect(mixer.getState()).toBe('calm');
    expect(mixer.isRunning()).toBe(false);
    expect(mixer.isMuted()).toBe(false);
    expect(mixer.isHidden()).toBe(false);
    expect(mixer.isAudible()).toBe(false);
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.getBarsScheduled()).toBe(0);
    expect(mixer.getLastBar()).toBe(-1);
    expect(mixer.getLoopBar()).toBe(0);
    expect(mixer.getLoopCount()).toBe(0);
    expect(mixer.currentGains()).toEqual(EMPTY_MIX());

    // State names follow the theme: calm, work, drive and alert.
    expect([...MUSIC_STATES].sort()).toEqual(['alert', 'calm', 'drive', 'work']);
    for (const state of ['work', 'drive', 'alert', 'calm'] as const) {
      mixer.setState(state);
      expect(mixer.getState()).toBe(state);
    }
  });

  test('joins and leaves layers on bar lines across the 16-bar loop and wraps the seam without restarting the loop', () => {
    for (const state of MUSIC_STATES) {
      const { ctx, mixer, events, barNotes, gate } = makeMixer({ state });
      mixer.start(0);
      expect(mixer.isRunning()).toBe(true);
      expect(mixer.isAudible()).toBe(true);
      run(ctx, mixer, 0, LOOP_BARS * BAR_SECONDS + 0.1);

      const bars = barEvents(events);
      expect(bars.length).toBe(LOOP_BARS + 1);
      for (let k = 0; k < bars.length; k++) {
        expect(bars[k].bar).toBe(k);
        expect(bars[k].loopBar).toBe(k % LOOP_BARS);
        expect(bars[k].state).toBe(state);
        expect(bars[k].targets).toEqual(targetsForBar(state, k));
        expect(bars[k].time).toBeCloseTo(k * BAR_SECONDS, 9);
        if (k > 0) expect(bars[k].time - bars[k - 1].time).toBeCloseTo(BAR_SECONDS, 9);
      }

      // The loop seam: bar 16 follows bar 15 after one normal bar, lands on the
      // first phrase of the loop, and the same run keeps going.
      const bar15 = bars[LOOP_BARS - 1];
      const bar16 = bars[LOOP_BARS];
      expect(bar16.loopBar).toBe(0);
      expect(bar16.bar).toBe(LOOP_BARS);
      expect(bar16.time - bar15.time).toBeCloseTo(BAR_SECONDS, 9);
      expect(bar16.targets).toEqual(ARRANGEMENT[state][0]);
      expect(bar16.layers).toContain('pad');
      expect(bar16.layers).toContain('bass');
      expect(barNotes[LOOP_BARS].pad).toBeGreaterThan(0);
      expect(barNotes[LOOP_BARS].bass).toBeGreaterThan(0);
      expect(mixer.isRunning()).toBe(true);
      expect(mixer.getBarsScheduled()).toBe(LOOP_BARS + 1);
      expect(mixer.getLastBar()).toBe(LOOP_BARS);
      expect(mixer.getLoopBar()).toBe(0);
      expect(mixer.getLoopCount()).toBe(1);
      expect(mixer.getNextBarTime()).toBeCloseTo((LOOP_BARS + 1) * BAR_SECONDS, 9);
      expect(mixer.currentGains()).toEqual(ARRANGEMENT[state][0]);
      // Bar 0 sounds once at the start and once more at the wrap, never in between.
      expect(bars.filter((b) => b.loopBar === 0).map((b) => b.bar)).toEqual([0, LOOP_BARS]);

      // Every layer ramp starts on a bar line (only phrase lines change the
      // mix in a steady state), lasts LAYER_FADE_SECONDS, and lands on the
      // target of the new phrase.
      const ramps = rampEvents(events);
      expect(ramps.length).toBeGreaterThan(0);
      for (const r of ramps) {
        const bar = bars.find((b) => Math.abs(b.time - r.time) < 1e-9) as BarEvent;
        expect(bar).toBeDefined();
        expect(bar.bar % PHRASE_BARS).toBe(0);
        expect(r.endTime - r.time).toBeCloseTo(LAYER_FADE_SECONDS, 9);
        expect(r.from).not.toBe(r.to);
        expect(r.from).toBeCloseTo(targetsForBar(state, bar.bar - 1)[r.layer], 9);
        expect(r.to).toBeCloseTo(bar.targets[r.layer], 9);
      }
      for (const k of [4, 8, 12, 16]) {
        const prev = targetsForBar(state, k - 1);
        const next = targetsForBar(state, k);
        const atLine = rampsAt(events, bars[k].time);
        for (const id of LAYER_IDS) {
          const r = atLine.find((x) => x.layer === id);
          if (prev[id] === next[id]) {
            expect(r).toBeUndefined();
          } else {
            expect(r).toBeDefined();
            expect(r?.from).toBeCloseTo(prev[id], 9);
            expect(r?.to).toBeCloseTo(next[id], 9);
            expect(r?.endTime).toBeCloseTo(bars[k].time + LAYER_FADE_SECONDS, 9);
          }
        }
      }

      // Silent layers schedule no voices at all; the pad always sounds.
      for (let k = 0; k < bars.length; k++) {
        for (const id of LAYER_IDS) {
          if (bars[k].targets[id] === 0) expect(barNotes[k][id]).toBe(0);
        }
        expect(barNotes[k].pad).toBeGreaterThan(0);
      }

      if (state === 'calm') {
        // Lead steps out at bar 8, returns at bar 12; pluck and bells fade out
        // at the loop seam while pad, bass and lead carry the wrap.
        const leadOut = rampsAt(events, bars[8].time).find((r) => r.layer === 'lead');
        expect(leadOut?.from).toBeCloseTo(ARRANGEMENT.calm[1].lead, 9);
        expect(leadOut?.to).toBe(0);
        expect(barNotes[8].lead).toBe(0);
        expect(barNotes[8].pluck).toBeGreaterThan(0);
        const leadIn = rampsAt(events, bars[12].time).find((r) => r.layer === 'lead');
        expect(leadIn?.from).toBe(0);
        expect(leadIn?.to).toBeCloseTo(ARRANGEMENT.calm[3].lead, 9);
        expect(barNotes[12].lead).toBeGreaterThan(0);
        const bellOut = rampsAt(events, bars[16].time).find((r) => r.layer === 'bells');
        expect(bellOut?.from).toBeCloseTo(ARRANGEMENT.calm[3].bells, 9);
        expect(bellOut?.to).toBe(0);
        const pluckOut = rampsAt(events, bars[16].time).find((r) => r.layer === 'pluck');
        expect(pluckOut?.from).toBeCloseTo(ARRANGEMENT.calm[3].pluck, 9);
        expect(pluckOut?.to).toBe(0);
      }
      if (state === 'work') {
        // Bells join softly at bar 4 and fade out at the loop seam.
        const bellIn = rampsAt(events, bars[4].time).find((r) => r.layer === 'bells');
        expect(bellIn?.from).toBe(0);
        expect(bellIn?.to).toBeCloseTo(ARRANGEMENT.work[1].bells, 9);
        const bellOut = rampsAt(events, bars[16].time).find((r) => r.layer === 'bells');
        expect(bellOut?.to).toBe(0);
      }
      if (state === 'drive') {
        // The full groove: lead leaves in phrase 3 while rhythm and pluck play on.
        expect(bars[8].targets.lead).toBe(0);
        expect(barNotes[8].lead).toBe(0);
        expect(barNotes[8].rhythm).toBeGreaterThan(0);
        const leadOut = rampsAt(events, bars[8].time).find((r) => r.layer === 'lead');
        expect(leadOut?.from).toBeCloseTo(ARRANGEMENT.drive[1].lead, 9);
        expect(leadOut?.to).toBe(0);
        expect(barNotes[0].rhythm).toBeGreaterThan(0);
      }
      if (state === 'alert') {
        for (let k = 0; k < bars.length; k++) {
          expect(barNotes[k].pluck).toBe(0);
          expect(barNotes[k].rhythm).toBe(0);
          expect(barNotes[k].bells).toBe(0);
        }
      }

      // The layer gain stage only ever moves with smooth fades, and every
      // voice opens and closes cleanly.
      assertSmoothLayerChanges(currentStage(ctx, gate));
      for (const osc of ctx.oscs) {
        expect(osc.startedAt).not.toBeNull();
        expect(osc.stoppedAt).not.toBeNull();
        expect(osc.stoppedAt as number).toBeGreaterThan(osc.startedAt as number);
      }
      for (const src of ctx.sources) {
        expect(src.stoppedAt as number).toBeGreaterThan(src.startedAt as number);
        expect(src.offset).toBeGreaterThanOrEqual(0);
        expect(src.offset).toBeLessThan(1.5);
      }
    }
  });

  test('state changes go calm -> drive -> alert -> work -> calm on the next bar line with smooth ramps and never reset the loop', () => {
    const { ctx, mixer, events, barNotes, gate } = makeMixer({ state: 'calm' });
    mixer.start(0);
    run(ctx, mixer, 0, 5.0);
    expect(mixer.getBarsScheduled()).toBe(2);
    expect(barEvents(events).map((b) => b.state)).toEqual(['calm', 'calm']);

    // calm -> drive before bar 2 is scheduled.
    ctx.currentTime = 5.0;
    mixer.setState('drive');
    expect(mixer.getState()).toBe('drive');
    run(ctx, mixer, 5.0, 10.05);
    // drive -> alert before bar 4.
    ctx.currentTime = 10.05;
    mixer.setState('alert');
    run(ctx, mixer, 10.05, 13.4);
    // alert -> work before bar 5.
    ctx.currentTime = 13.4;
    mixer.setState('work');
    run(ctx, mixer, 13.4, 16.2);
    // work -> calm before bar 6.
    ctx.currentTime = 16.2;
    mixer.setState('calm');
    run(ctx, mixer, 16.2, 20.05);

    const bars = barEvents(events);
    expect(bars.length).toBe(7);
    expect(bars.map((b) => b.state)).toEqual([
      'calm',
      'calm',
      'drive',
      'drive',
      'alert',
      'work',
      'calm',
    ]);
    // The bar clock never resets: one grid, one bar 0, bar count keeps climbing.
    for (let k = 0; k < bars.length; k++) {
      expect(bars[k].bar).toBe(k);
      expect(bars[k].time).toBeCloseTo(k * BAR_SECONDS, 9);
      expect(bars[k].targets).toEqual(targetsForBar(bars[k].state, k));
    }
    expect(bars.filter((b) => b.bar === 0)).toHaveLength(1);
    expect(mixer.getBarsScheduled()).toBe(7);
    expect(mixer.getLastBar()).toBe(6);
    expect(mixer.getLoopBar()).toBe(6);
    expect(mixer.getLoopCount()).toBe(0);
    expect(mixer.currentGains()).toEqual(ARRANGEMENT.calm[1]);

    // Each state switch ramps every changed layer from the previous bar's
    // target to the new state's target at the bar line over the layer fade.
    for (const k of [2, 4, 5, 6]) {
      const prev = targetsForBar(bars[k - 1].state, k - 1);
      const next = targetsForBar(bars[k].state, k);
      const atLine = rampsAt(events, bars[k].time);
      const expected = LAYER_IDS.filter((id) => prev[id] !== next[id]);
      expect(atLine.map((r) => r.layer).sort()).toEqual([...expected].sort());
      for (const r of atLine) {
        expect(r.from).toBeCloseTo(prev[r.layer], 9);
        expect(r.to).toBeCloseTo(next[r.layer], 9);
        expect(r.endTime).toBeCloseTo(bars[k].time + LAYER_FADE_SECONDS, 9);
      }
    }

    // Example in the gain params: rhythm joins drive at bar 2 from silence.
    const stage = currentStage(ctx, gate);
    const rhythm = stage.rhythm.gain as FakeParam;
    const t2 = bars[2].time;
    const rhythmSet = rhythm.events.find((e) => e.kind === 'set' && Math.abs(e.time - t2) < 1e-9);
    expect(rhythmSet?.value).toBe(0);
    const rhythmRamp = rhythm.events.find(
      (e) => e.kind === 'linear' && Math.abs(e.time - (t2 + LAYER_FADE_SECONDS)) < 1e-9,
    );
    expect(rhythmRamp?.value).toBeCloseTo(ARRANGEMENT.drive[0].rhythm, 9);
    const pin = rhythm.events.find(
      (e) =>
        e.kind === 'set' &&
        e.time > t2 + LAYER_FADE_SECONDS - 1e-9 &&
        e.time <= t2 + LAYER_FADE_SECONDS + 0.01,
    );
    expect(pin?.value).toBeCloseTo(ARRANGEMENT.drive[0].rhythm, 9);

    // Voices follow the state: no rhythm in calm, rhythm in drive and work,
    // no rhythm, pluck or bells in alert.
    expect(barNotes[0].rhythm).toBe(0);
    expect(barNotes[1].rhythm).toBe(0);
    expect(barNotes[2].rhythm).toBeGreaterThan(0);
    expect(barNotes[3].rhythm).toBeGreaterThan(0);
    expect(barNotes[4].rhythm).toBe(0);
    expect(barNotes[4].pluck).toBe(0);
    expect(barNotes[4].bells).toBe(0);
    expect(barNotes[4].lead).toBeGreaterThan(0);
    expect(barNotes[5].rhythm).toBeGreaterThan(0);
    expect(barNotes[5].pluck).toBeGreaterThan(0);
    expect(barNotes[6].rhythm).toBe(0);

    // No state switch introduced a step or a click in the layer stage.
    assertSmoothLayerChanges(stage);
    for (const osc of ctx.oscs) {
      expect(osc.stoppedAt as number).toBeGreaterThan(osc.startedAt as number);
    }
  });

  test('mute closes the mixer gate smoothly and unmute opens it without stopping or restarting the loop', () => {
    const { ctx, mixer, events, barNotes, gate } = makeMixer();
    mixer.start(0);
    run(ctx, mixer, 0, 5.0);

    let gates = gateEvents(events);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({ target: 1, time: 0, audible: true, reason: 'start' });
    const gateParam = gate.gain as FakeParam;
    const gateTargets = (): ParamEvent[] => gateParam.events.filter((e) => e.kind === 'target');
    expect(gateTargets()).toHaveLength(1);
    expect(gateTargets()[0]).toMatchObject({
      kind: 'target',
      value: 1,
      time: 0,
      tau: MIXER_GATE_TAU,
    });

    // Mute: the gate target drops to 0 with a smooth fade.
    ctx.currentTime = 5.0;
    mixer.setMuted(true);
    expect(mixer.isMuted()).toBe(true);
    expect(mixer.isAudible()).toBe(false);
    expect(mixer.getGateTarget()).toBe(0);
    gates = gateEvents(events);
    expect(gates).toHaveLength(2);
    expect(gates[1]).toMatchObject({ target: 0, time: 5.0, audible: false, reason: 'mute' });
    expect(gateTargets()[1]).toMatchObject({
      kind: 'target',
      value: 0,
      time: 5.0,
      tau: MIXER_GATE_TAU,
    });
    // Repeating the same mute does nothing.
    mixer.setMuted(true);
    expect(gateEvents(events)).toHaveLength(2);
    expect(gateTargets()).toHaveLength(2);

    // A state change while muted still lands on the next bar line, and the
    // loop keeps running behind the closed gate.
    ctx.currentTime = 5.2;
    mixer.setState('drive');
    run(ctx, mixer, 5.2, 10.2);
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.isAudible()).toBe(false);
    let bars = barEvents(events);
    expect(bars.length).toBe(4);
    for (let k = 0; k < bars.length; k++) expect(bars[k].time).toBeCloseTo(k * BAR_SECONDS, 9);
    expect(bars[2].state).toBe('drive');
    expect(bars[2].targets).toEqual(ARRANGEMENT.drive[0]);
    expect(bars[3].state).toBe('drive');
    expect(barNotes[2].rhythm).toBeGreaterThan(0);
    expect(rampsAt(events, bars[2].time).length).toBeGreaterThan(0);

    // Unmute at 10.2: the gate opens smoothly at once, the loop does not restart.
    ctx.currentTime = 10.2;
    mixer.setMuted(false);
    expect(mixer.isMuted()).toBe(false);
    expect(mixer.isAudible()).toBe(true);
    expect(mixer.getGateTarget()).toBe(1);
    gates = gateEvents(events);
    expect(gates).toHaveLength(3);
    expect(gates[2]).toMatchObject({ target: 1, time: 10.2, audible: true, reason: 'unmute' });
    expect(gateTargets().at(-1)).toMatchObject({
      kind: 'target',
      value: 1,
      time: 10.2,
      tau: MIXER_GATE_TAU,
    });
    mixer.setMuted(false);
    expect(gateEvents(events)).toHaveLength(3);

    run(ctx, mixer, 10.2, LOOP_BARS * BAR_SECONDS + 0.1);
    bars = barEvents(events);
    expect(bars.length).toBe(LOOP_BARS + 1);
    for (let k = 0; k < bars.length; k++) {
      expect(bars[k].bar).toBe(k);
      expect(bars[k].time).toBeCloseTo(k * BAR_SECONDS, 9);
    }
    // No restart: bar 0 sounds once, and the wrap lands at bar 16 on time.
    expect(bars.filter((b) => b.bar === 0)).toHaveLength(1);
    expect(bars[LOOP_BARS].loopBar).toBe(0);
    expect(bars[LOOP_BARS].time).toBeCloseTo(LOOP_BARS * BAR_SECONDS, 9);
    expect(bars[LOOP_BARS].state).toBe('drive');
    expect(mixer.isRunning()).toBe(true);
    expect(mixer.getBarsScheduled()).toBe(LOOP_BARS + 1);
    expect(mixer.getLoopCount()).toBe(1);
  });

  test('hidden tab closes the gate smoothly, stays closed while muted, and reopens without restarting the loop', () => {
    const { ctx, mixer, events, gate } = makeMixer();
    mixer.start(0);
    run(ctx, mixer, 0, 3.5);
    const gateParam = gate.gain as FakeParam;
    expect(gateEvents(events).at(-1)).toMatchObject({ target: 1, reason: 'start' });

    // Tab hidden: gate closes smoothly at once.
    ctx.currentTime = 3.5;
    mixer.setHidden(true);
    expect(mixer.isHidden()).toBe(true);
    expect(mixer.isAudible()).toBe(false);
    expect(mixer.getGateTarget()).toBe(0);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 0,
      time: 3.5,
      audible: false,
      reason: 'hidden',
    });
    expect(gateParam.events.at(-1)).toMatchObject({
      kind: 'target',
      value: 0,
      time: 3.5,
      tau: MIXER_GATE_TAU,
    });

    // Mute while hidden, then show the tab: the gate stays closed because the
    // page is still muted.
    ctx.currentTime = 3.6;
    mixer.setMuted(true);
    expect(mixer.getGateTarget()).toBe(0);
    ctx.currentTime = 3.7;
    mixer.setHidden(false);
    expect(mixer.isHidden()).toBe(false);
    expect(mixer.isAudible()).toBe(false);
    expect(mixer.getGateTarget()).toBe(0);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 0,
      time: 3.7,
      audible: false,
      reason: 'visible',
    });
    expect(gateParam.events.at(-1)).toMatchObject({ kind: 'target', value: 0, time: 3.7 });

    // Unmute: visible and unmuted again, so the gate opens smoothly.
    ctx.currentTime = 3.8;
    mixer.setMuted(false);
    expect(mixer.isAudible()).toBe(true);
    expect(mixer.getGateTarget()).toBe(1);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 1,
      time: 3.8,
      audible: true,
      reason: 'unmute',
    });
    expect(gateParam.events.at(-1)).toMatchObject({
      kind: 'target',
      value: 1,
      time: 3.8,
      tau: MIXER_GATE_TAU,
    });

    // The loop kept its clock through all of it.
    run(ctx, mixer, 3.8, 3 * BAR_SECONDS + 0.1);
    const bars = barEvents(events);
    expect(bars.length).toBe(4);
    for (let k = 0; k < bars.length; k++) {
      expect(bars[k].bar).toBe(k);
      expect(bars[k].time).toBeCloseTo(k * BAR_SECONDS, 9);
    }
    expect(bars.filter((b) => b.bar === 0)).toHaveLength(1);
    expect(mixer.getBarsScheduled()).toBe(4);
    expect(mixer.isRunning()).toBe(true);
  });

  test('a mixer started muted or hidden keeps the gate shut until sound is allowed again', () => {
    // Started muted in work state.
    const mutedStart = makeMixer({ muted: true, state: 'work' });
    mutedStart.mixer.start(0);
    expect(mutedStart.mixer.isRunning()).toBe(true);
    expect(mutedStart.mixer.isAudible()).toBe(false);
    expect(mutedStart.mixer.getGateTarget()).toBe(0);
    expect(gateEvents(mutedStart.events)).toHaveLength(1);
    expect(gateEvents(mutedStart.events)[0]).toMatchObject({
      target: 0,
      time: 0,
      audible: false,
      reason: 'start',
    });
    run(mutedStart.ctx, mutedStart.mixer, 0, 4.0);
    const bars = barEvents(mutedStart.events);
    expect(bars.length).toBe(2);
    expect(bars[0].state).toBe('work');
    expect(bars[0].targets).toEqual(ARRANGEMENT.work[0]);

    // Unmute while hidden: still closed. Show the tab: now it opens.
    mutedStart.ctx.currentTime = 4.0;
    mutedStart.mixer.setHidden(true);
    mutedStart.mixer.setMuted(false);
    expect(mutedStart.mixer.isAudible()).toBe(false);
    expect(mutedStart.mixer.getGateTarget()).toBe(0);
    mutedStart.ctx.currentTime = 4.2;
    mutedStart.mixer.setHidden(false);
    expect(mutedStart.mixer.isAudible()).toBe(true);
    expect(mutedStart.mixer.getGateTarget()).toBe(1);
    expect(gateEvents(mutedStart.events).at(-1)).toMatchObject({
      target: 1,
      time: 4.2,
      audible: true,
      reason: 'visible',
    });
    expect(mutedStart.mixer.getBarsScheduled()).toBe(2);

    // Started hidden directly: no gate event opens.
    const hiddenStart = makeMixer({ hidden: true });
    hiddenStart.mixer.start(0);
    expect(hiddenStart.mixer.isAudible()).toBe(false);
    expect(hiddenStart.mixer.getGateTarget()).toBe(0);
    hiddenStart.ctx.currentTime = 1.0;
    hiddenStart.mixer.setHidden(false);
    expect(hiddenStart.mixer.isAudible()).toBe(true);
    expect(hiddenStart.mixer.getGateTarget()).toBe(1);
    expect(gateEvents(hiddenStart.events).at(-1)).toMatchObject({
      target: 1,
      time: 1.0,
      reason: 'visible',
    });
  });

  test('stop silences the stage and closes the gate; a later start opens on a fresh stage at bar 0', () => {
    const { ctx, mixer, events, gate } = makeMixer({ state: 'calm' });
    mixer.start(0);
    run(ctx, mixer, 0, 4.0);
    const oldStage = currentStage(ctx, gate);
    const oldStageSet = new Set<unknown>(LAYER_IDS.map((id) => oldStage[id]));
    expect(mixer.getBarsScheduled()).toBe(2);

    ctx.currentTime = 4.0;
    mixer.stop();
    expect(mixer.isRunning()).toBe(false);
    expect(mixer.isAudible()).toBe(false);
    expect(mixer.getGateTarget()).toBe(0);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 0,
      time: 4.0,
      audible: false,
      reason: 'stop',
    });
    for (const id of LAYER_IDS) {
      const ev = (oldStage[id].gain as FakeParam).events;
      expect(ev.at(-2)).toMatchObject({ kind: 'hold', time: 4.0 });
      expect(ev.at(-1)).toMatchObject({ kind: 'target', value: 0, time: 4.0 });
    }

    // Nothing schedules while stopped.
    const countAfterStop = events.length;
    run(ctx, mixer, 4.0, 8.0);
    expect(events.length).toBe(countAfterStop);
    expect(mixer.getBarsScheduled()).toBe(2);
    mixer.stop();
    expect(events.length).toBe(countAfterStop);

    // Restart later in work: gate opens at the new start time, fresh stage,
    // bar 0 at the new start time.
    mixer.setState('work');
    const gainsBefore = ctx.gains.length;
    const restartAt = 20;
    ctx.currentTime = restartAt;
    mixer.start(restartAt);
    expect(mixer.isRunning()).toBe(true);
    expect(mixer.isAudible()).toBe(true);
    expect(mixer.getGateTarget()).toBe(1);
    expect(gateEvents(events).at(-1)).toMatchObject({
      target: 1,
      time: restartAt,
      audible: true,
      reason: 'start',
    });
    const gateParam = gate.gain as FakeParam;
    expect(gateParam.events.at(-1)).toMatchObject({
      kind: 'target',
      value: 1,
      time: restartAt,
      tau: MIXER_GATE_TAU,
    });
    const newStage = currentStage(ctx, gate);
    for (const id of LAYER_IDS) expect(newStage[id]).not.toBe(oldStage[id]);
    // New nodes never connect to the old stage.
    for (const gain of ctx.gains.slice(gainsBefore)) {
      for (const dest of gain.destinations) expect(oldStageSet.has(dest)).toBe(false);
    }

    run(ctx, mixer, restartAt, restartAt + (PHRASE_BARS + 1) * BAR_SECONDS + 0.1);
    const bars = barEvents(events).filter((b) => b.time >= restartAt);
    expect(bars.length).toBe(6);
    expect(bars[0].bar).toBe(0);
    expect(bars[0].state).toBe('work');
    expect(bars[0].targets).toEqual(ARRANGEMENT.work[0]);
    for (let k = 0; k < bars.length; k++) {
      expect(bars[k].bar).toBe(k);
      expect(bars[k].time).toBeCloseTo(restartAt + k * BAR_SECONDS, 9);
      expect(bars[k].targets).toEqual(targetsForBar('work', k));
    }
    expect(mixer.getBarsScheduled()).toBe(6);
    expect(mixer.getLastBar()).toBe(5);
    expect(mixer.getLoopBar()).toBe(5);
    // The old stage never reopens; the new stage fades smoothly at phrase 2.
    for (const id of LAYER_IDS) {
      expect((oldStage[id].gain as FakeParam).events.at(-1)).toMatchObject({
        kind: 'target',
        value: 0,
      });
    }
    assertSmoothLayerChanges(newStage);
  });
});
