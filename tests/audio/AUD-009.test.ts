import { describe, expect, test } from 'bun:test';
import {
  ARRANGEMENT,
  BAR_BEATS,
  BAR_SECONDS,
  BASS_PATTERNS,
  BEAT_SECONDS,
  BPM,
  CHORDS,
  LAYER_IDS,
  LOOP_BARS,
  LOOP_SECONDS,
  MELODY,
  MUSIC_STATES,
  PHRASE_BARS,
  PHRASES_PER_LOOP,
  bassNotesForBar,
  bellNotesForBar,
  chordForBar,
  leadNotesForBar,
  normalizeBar,
  phraseForBar,
  pluckNotesForBar,
  rhythmHitsForBar,
  segmentsForBar,
  targetsForBar,
  type LayerId,
  type MixLevels,
  type MusicStateName,
} from '../../src/audio/musicTheme';
import {
  LAYER_FADE_SECONDS,
  LOOKAHEAD_SECONDS,
  LayeredMusic,
  type LayerEvent,
  type MusicContextLike,
  type MusicFilterLike,
  type MusicGainLike,
  type MusicOscLike,
  type MusicPannerLike,
  type MusicParamLike,
  type MusicSourceLike,
} from '../../src/audio/musicLayers';
import { MusicEngine } from '../../src/audio/music';

// --- Fake Web Audio graph ---------------------------------------------------

interface ParamEvent {
  kind: 'set' | 'linear' | 'exp' | 'target' | 'cancel' | 'hold';
  value: number;
  time: number;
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
  setTargetAtTime(value: number, time: number, _timeConstant: number): unknown {
    this.events.push({ kind: 'target', value, time });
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

interface FakeConvolver {
  buffer: unknown;
  destinations: unknown[];
  connect(destination: unknown): unknown;
}

class FakeContext implements MusicContextLike {
  currentTime = 0;
  sampleRate = 48000;
  gains: FakeGain[] = [];
  oscs: FakeOsc[] = [];
  filters: FakeFilter[] = [];
  panners: FakePanner[] = [];
  sources: FakeSource[] = [];
  convolvers: FakeConvolver[] = [];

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
  createConvolver(): FakeConvolver {
    const node: FakeConvolver = {
      buffer: null,
      destinations: [],
      connect(destination: unknown): unknown {
        node.destinations.push(destination);
        return destination;
      },
    };
    this.convolvers.push(node);
    return node;
  }
  createBuffer(channels: number, length: number, _sampleRate: number): { getChannelData(channel: number): Float32Array } {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { getChannelData: (channel: number) => data[channel] ?? data[0] };
  }
}

type BarEvent = Extract<LayerEvent, { type: 'bar' }>;
type RampEvent = Extract<LayerEvent, { type: 'ramp' }>;
type StateEvent = Extract<LayerEvent, { type: 'state' }>;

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

// Builds a player and records, for every scheduled bar, how many voices
// (oscillators and noise sources) each layer actually received.
const MUSIC_BUS = 'music-bus';

function makePlayer(state: MusicStateName = 'calm') {
  const ctx = new FakeContext();
  const events: LayerEvent[] = [];
  const barNotes: Array<Record<LayerId, number>> = [];
  const seenSources = new Set<unknown>();
  let player: LayeredMusic;
  player = new LayeredMusic({
    ctx,
    destination: MUSIC_BUS,
    noise: 'noise-buffer',
    state,
    onEvent: (event) => {
      events.push(event);
      if (event.type !== 'bar') return;
      const counts = EMPTY_MIX();
      const all: Array<FakeOsc | FakeSource> = [...ctx.oscs, ...ctx.sources];
      for (const src of all) {
        if (seenSources.has(src)) continue;
        seenSources.add(src);
        for (const id of LAYER_IDS) {
          if (reaches(src, player.layers[id])) counts[id] += 1;
        }
      }
      barNotes.push(counts);
    },
  });
  return { ctx, player, events, barNotes };
}

function run(ctx: FakeContext, player: LayeredMusic, from: number, until: number, step = 0.05): void {
  const steps = Math.max(0, Math.ceil((until - from) / step));
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(until, from + i * step);
    ctx.currentTime = t;
    player.update(t);
  }
}

const barEvents = (events: LayerEvent[]): BarEvent[] =>
  events.filter((e): e is BarEvent => e.type === 'bar');
const rampEvents = (events: LayerEvent[]): RampEvent[] =>
  events.filter((e): e is RampEvent => e.type === 'ramp');
const stateEvents = (events: LayerEvent[]): StateEvent[] =>
  events.filter((e): e is StateEvent => e.type === 'state');

// Layer gains must only ever change with a set-to-current + linear ramp pair
// over LAYER_FADE_SECONDS, so no layer ever steps while the player runs.
// Each fade ends with a pin set at the target value just after the ramp.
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
        // The set only pins the value the ramp already reached: no jump.
        expect(e.value).toBeCloseTo(current, 9);
        expect(e.time).toBeGreaterThanOrEqual(prevTime - 1e-9);
        prevTime = e.time;
      } else {
        // A linear ramp over exactly the layer fade, then the new value holds.
        expect(e.time - prevTime).toBeCloseTo(LAYER_FADE_SECONDS, 9);
        current = e.value;
        prevTime = e.time;
        // The end of the fade is pinned to the target just after the ramp, so
        // a stalled interpolation can never leave the layer at a wrong level.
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

function assertClickFree(ctx: FakeContext): void {
  expect(ctx.oscs.length).toBeGreaterThan(0);
  for (const osc of ctx.oscs) {
    expect(osc.startedAt).not.toBeNull();
    expect(osc.stoppedAt).not.toBeNull();
    expect(osc.stoppedAt as number).toBeGreaterThan(osc.startedAt as number);
  }
  for (const src of ctx.sources) {
    expect(src.startedAt).not.toBeNull();
    expect(src.stoppedAt).not.toBeNull();
    expect(src.stoppedAt as number).toBeGreaterThan(src.startedAt as number);
    const when = src.startedAt as number;
    // The noise offset stays inside the buffer, so every bar has the same colour.
    expect(src.offset).toBeGreaterThanOrEqual(0);
    expect(src.offset).toBeLessThan(1.5);
    expect(Number.isFinite(when)).toBe(true);
  }
  for (const g of ctx.gains) {
    // Layer gain stages (current and past runs) feed the music bus directly;
    // they are mix levels, not voice envelopes.
    if (g.destinations.includes(MUSIC_BUS)) continue;
    const ev = g.gain.events.filter((e) => e.kind !== 'cancel');
    if (ev.length === 0) continue;
    // Every envelope opens from near silence and closes back to silence.
    expect(ev[0].kind).toBe('set');
    expect(ev[0].value).toBeLessThanOrEqual(0.001);
    expect(ev[ev.length - 1].value).toBeLessThanOrEqual(0.001);
    for (let i = 1; i < ev.length; i++) {
      expect(ev[i].time).toBeGreaterThanOrEqual(ev[i - 1].time - 1e-9);
    }
  }
}

// --- Theme ------------------------------------------------------------------

const C_MAJOR = new Set([0, 2, 4, 5, 7, 9, 11]);
const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;

describe('AUD-009 theme', () => {
  test('slow calm tempo and a 16-bar loop in four phrases with at least three layers', () => {
    expect(BPM).toBe(72);
    expect(BPM).toBeGreaterThanOrEqual(60);
    expect(BPM).toBeLessThanOrEqual(80);
    expect(BEAT_SECONDS).toBeCloseTo(60 / BPM, 9);
    expect(BAR_BEATS).toBe(4);
    expect(BAR_SECONDS).toBeCloseTo((60 / BPM) * 4, 9);
    expect(PHRASE_BARS).toBe(4);
    expect(PHRASES_PER_LOOP).toBe(4);
    expect(LOOP_BARS).toBe(16);
    expect(LOOP_SECONDS).toBeCloseTo(16 * BAR_SECONDS, 9);
    expect(LOOP_SECONDS).toBeGreaterThan(45);
    expect(LOOP_SECONDS).toBeLessThan(65);

    expect(LAYER_IDS.length).toBeGreaterThanOrEqual(3);
    for (const id of ['pad', 'bass', 'lead'] as const) expect(LAYER_IDS).toContain(id);
    expect(new Set(LAYER_IDS).size).toBe(LAYER_IDS.length);
    expect(CHORDS.length).toBe(LOOP_BARS);
  });

  test('chords and their pad voicings stay in C major and every bar has a chord', () => {
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      const chord = chordForBar(bar);
      expect(chord.name.length).toBeGreaterThan(0);
      const segments = segmentsForBar(bar);
      expect(segments.length).toBeGreaterThanOrEqual(1);
      expect(segments[0].atBeat).toBe(0);
      let total = 0;
      for (const seg of segments) {
        total += seg.beats;
        expect(seg.pad.length).toBeGreaterThanOrEqual(3);
        expect(seg.arp.length).toBeGreaterThanOrEqual(3);
        for (const midi of [...seg.pad, ...seg.arp]) {
          expect(C_MAJOR.has(pitchClass(midi))).toBe(true);
        }
      }
      expect(total).toBeCloseTo(BAR_BEATS, 9);
    }
  });

  test('the lead is a real melody: notes every bar, in key, inside the bar, no overlap, with variety', () => {
    const pitches = new Set<number>();
    let totalNotes = 0;
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      const notes = leadNotesForBar(bar);
      expect(notes.length).toBeGreaterThan(0);
      let prevEnd = 0;
      for (const n of notes) {
        expect(n.beat).toBeGreaterThanOrEqual(prevEnd - 1e-9);
        expect(n.beats).toBeGreaterThan(0);
        expect(n.beat + n.beats).toBeLessThanOrEqual(BAR_BEATS + 1e-9);
        expect(n.velocity).toBeGreaterThan(0);
        expect(n.velocity).toBeLessThanOrEqual(1);
        expect(C_MAJOR.has(pitchClass(n.midi))).toBe(true);
        prevEnd = n.beat + n.beats;
        pitches.add(n.midi);
        totalNotes++;
      }
      expect(prevEnd).toBeLessThanOrEqual(BAR_BEATS + 1e-9);
    }
    // A melodic line, not a single repeated note.
    expect(pitches.size).toBeGreaterThanOrEqual(7);
    expect(totalNotes).toBeGreaterThanOrEqual(48);
    // The melody spans several phrases (it is not one bar copied around).
    const rows = new Set(MELODY.map((row) => JSON.stringify(row)));
    expect(rows.size).toBeGreaterThanOrEqual(12);
  });

  test('the bass is a boppy groove: root on the beat, octave pops, and a stepping approach note', () => {
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      const notes = bassNotesForBar(bar);
      const segments = segmentsForBar(bar);
      const nextRoot = segmentsForBar(bar + 1)[0].bass;
      const rootAt = (beat: number): number => {
        let root = segments[0].bass;
        for (const seg of segments) if (beat >= seg.atBeat - 1e-9) root = seg.bass;
        return root;
      };

      // Pattern shape rotates through the two patterns.
      const pattern = BASS_PATTERNS[bar % BASS_PATTERNS.length];
      expect(notes.map((n) => n.beat)).toEqual(pattern.map((s) => s.beat));

      // Root on beat 1 of every bar.
      expect(notes[0].beat).toBe(0);
      expect(notes[0].kind).toBe('root');
      expect(notes[0].midi).toBe(segments[0].bass);

      // Octave pops on the "and" of 1 and 2.
      for (const beat of [0.5, 2.5]) {
        const pop = notes.find((n) => n.beat === beat);
        expect(pop).toBeDefined();
        expect(pop?.kind).toBe('octave');
        expect(pop?.midi).toBe(rootAt(beat) + 12);
      }

      // An approach note at the end of the bar that steps down a whole tone
      // into the next bar's root.
      const approach = notes.find((n) => n.kind === 'approach');
      expect(approach).toBeDefined();
      expect(approach?.beat).toBe(3.5);
      expect(approach?.midi).toBe(nextRoot + 2);
      expect((approach?.midi as number) - nextRoot).toBe(2);

      // Every note is in key (root, octave and fifth) and fits inside the bar.
      for (const n of notes) {
        expect(n.beat + n.beats).toBeLessThanOrEqual(BAR_BEATS + 1e-9);
        expect(n.velocity).toBeGreaterThan(0);
        if (n.kind !== 'approach') expect(C_MAJOR.has(pitchClass(n.midi))).toBe(true);
      }

      // Some fifths appear (in the second pattern).
      if (bar % 2 === 1) {
        const fifths = notes.filter((n) => n.kind === 'fifth');
        expect(fifths.length).toBeGreaterThanOrEqual(2);
        for (const f of fifths) expect(f.midi).toBe(rootAt(f.beat) + 7);
      }
    }
    // The two patterns differ, so the bass does not repeat one bar verbatim.
    expect(BASS_PATTERNS.length).toBeGreaterThanOrEqual(2);
    expect(BASS_PATTERNS[0].length).not.toBe(BASS_PATTERNS[1].length);
  });

  test('the 16-bar loop repeats exactly (notes, chords, targets) and normalizeBar wraps both ways', () => {
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      expect(normalizeBar(bar)).toBe(bar);
      expect(normalizeBar(bar + LOOP_BARS)).toBe(bar);
      expect(chordForBar(bar + LOOP_BARS)).toBe(chordForBar(bar));
      expect(leadNotesForBar(bar + LOOP_BARS)).toEqual(leadNotesForBar(bar));
      expect(bassNotesForBar(bar + LOOP_BARS)).toEqual(bassNotesForBar(bar));
      expect(pluckNotesForBar(bar + LOOP_BARS)).toEqual(pluckNotesForBar(bar));
      expect(bellNotesForBar(bar + LOOP_BARS)).toEqual(bellNotesForBar(bar));
      expect(rhythmHitsForBar(bar + LOOP_BARS)).toEqual(rhythmHitsForBar(bar));
      for (const state of MUSIC_STATES) {
        expect(targetsForBar(state, bar + LOOP_BARS)).toEqual(targetsForBar(state, bar));
      }
    }
    expect(normalizeBar(-1)).toBe(LOOP_BARS - 1);
    expect(normalizeBar(LOOP_BARS * 2 + 3)).toBe(3);
    // Bar 15 resolves back into bar 0's chord.
    expect(chordForBar(LOOP_BARS).name).toBe(CHORDS[0].name);
  });

  test('phrases and arrangement: layers join and leave across the loop and adapt per state', () => {
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      expect(phraseForBar(bar)).toBe(Math.floor(bar / PHRASE_BARS));
      expect(targetsForBar('calm', bar)).toEqual(ARRANGEMENT.calm[phraseForBar(bar)]);
    }
    expect(phraseForBar(LOOP_BARS)).toBe(0);

    for (const state of MUSIC_STATES) {
      const phrases = ARRANGEMENT[state];
      expect(phrases.length).toBe(PHRASES_PER_LOOP);
      for (const mix of phrases) {
        for (const id of LAYER_IDS) {
          expect(mix[id]).toBeGreaterThanOrEqual(0);
          expect(mix[id]).toBeLessThanOrEqual(1);
        }
        // Pad and bass are the bed of the arrangement in every state.
        expect(mix.pad).toBeGreaterThan(0);
        expect(mix.bass).toBeGreaterThan(0);
      }
      const signatures = new Set(phrases.map((m) => LAYER_IDS.map((id) => m[id]).join(',')));
      expect(signatures.size).toBeGreaterThan(1);
    }

    const joinsOrLeaves = (state: MusicStateName): boolean =>
      LAYER_IDS.some((id) => {
        const vals = ARRANGEMENT[state].map((m) => m[id]);
        return vals.some((v) => v === 0) && vals.some((v) => v > 0);
      });
    expect(joinsOrLeaves('calm')).toBe(true);
    expect(joinsOrLeaves('work')).toBe(true);
    expect(joinsOrLeaves('drive')).toBe(true);

    // Calm: the lead steps out in phrase 3 while the pluck answers and bells join.
    expect(ARRANGEMENT.calm[0].lead).toBeGreaterThan(0);
    expect(ARRANGEMENT.calm[1].lead).toBeGreaterThan(0);
    expect(ARRANGEMENT.calm[2].lead).toBe(0);
    expect(ARRANGEMENT.calm[2].pluck).toBeGreaterThan(0);
    expect(ARRANGEMENT.calm[3].lead).toBeGreaterThan(0);
    expect(ARRANGEMENT.calm[0].bells).toBe(0);
    expect(ARRANGEMENT.calm[1].bells).toBeGreaterThan(0);

    // Drive is the fullest groove: rhythm joins and the lead takes a break.
    expect(ARRANGEMENT.drive[0].rhythm).toBeGreaterThan(0);
    expect(ARRANGEMENT.drive[2].lead).toBe(0);
    expect(ARRANGEMENT.drive[2].pluck).toBeGreaterThan(0);
    expect(ARRANGEMENT.drive[2].bells).toBeGreaterThan(0.5);

    const activeLayers = (state: MusicStateName): number =>
      ARRANGEMENT[state].reduce(
        (sum, mix) => sum + LAYER_IDS.filter((id) => mix[id] > 0).length,
        0,
      );
    expect(activeLayers('drive')).toBeGreaterThan(activeLayers('calm'));
    expect(activeLayers('work')).toBeGreaterThan(activeLayers('calm'));
    expect(activeLayers('alert')).toBeLessThan(activeLayers('drive'));
    expect(ARRANGEMENT.alert[0].pluck).toBe(0);
    expect(ARRANGEMENT.alert[0].rhythm).toBe(0);
    expect(ARRANGEMENT.alert[0].lead).toBeLessThan(ARRANGEMENT.calm[0].lead);
  });

  test('pluck, bells and rhythm parts fit the bar and sit in key', () => {
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      const plucks = pluckNotesForBar(bar);
      expect(plucks.length).toBeGreaterThan(0);
      for (const n of plucks) {
        expect(n.beat).toBeGreaterThanOrEqual(0);
        expect(n.beat + n.beats).toBeLessThanOrEqual(BAR_BEATS + 1e-9);
        expect(C_MAJOR.has(pitchClass(n.midi))).toBe(true);
        expect(n.pan).toBeGreaterThanOrEqual(-1);
        expect(n.pan).toBeLessThanOrEqual(1);
      }

      const bells = bellNotesForBar(bar);
      if (bar % PHRASE_BARS === 1 || bar % PHRASE_BARS === 3) {
        expect(bells.length).toBe(3);
        for (const n of bells) {
          expect(n.beat).toBeGreaterThanOrEqual(0);
          expect(n.beat).toBeLessThan(BAR_BEATS);
          expect(C_MAJOR.has(pitchClass(n.midi))).toBe(true);
          // Bells answer an octave above the arp pool.
          expect(n.midi).toBeGreaterThanOrEqual(60);
        }
      } else {
        expect(bells.length).toBe(0);
      }

      const { brushes, thumps } = rhythmHitsForBar(bar);
      expect(brushes.length).toBe(8);
      expect(brushes.map((b) => b.beat)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
      expect(brushes.filter((b) => b.accent).length).toBe(4);
      expect(thumps.map((t) => t.beat)).toEqual([0, 2, 3.5]);
      for (const b of brushes) expect(b.velocity).toBeGreaterThan(0);
      for (const t of thumps) expect(t.velocity).toBeGreaterThan(0);
    }
  });
});

// --- Layer player -----------------------------------------------------------

describe('AUD-009 layer player timing and ramps', () => {
  test('bars are scheduled one bar apart, only inside the lookahead window, and never twice', () => {
    const { ctx, player, events } = makePlayer('calm');
    const start = 5;
    player.start(start);
    expect(player.isRunning()).toBe(true);
    ctx.currentTime = start;
    player.update(start);
    expect(player.getBarsScheduled()).toBe(1);
    expect(player.getNextBarTime()).toBeCloseTo(start + BAR_SECONDS, 9);

    // Nothing else is scheduled until the lookahead window reaches the next bar.
    player.update(start + LOOKAHEAD_SECONDS - 0.01);
    player.update(start + BAR_SECONDS - LOOKAHEAD_SECONDS - 0.01);
    expect(player.getBarsScheduled()).toBe(1);

    player.update(start + BAR_SECONDS - LOOKAHEAD_SECONDS + 0.01);
    expect(player.getBarsScheduled()).toBe(2);
    // Repeated updates in the same window do not reschedule or duplicate.
    player.update(start + BAR_SECONDS - LOOKAHEAD_SECONDS + 0.02);
    player.update(start + BAR_SECONDS - LOOKAHEAD_SECONDS + 0.03);
    expect(player.getBarsScheduled()).toBe(2);

    const bars = barEvents(events);
    expect(bars.length).toBe(2);
    expect(bars[0].bar).toBe(0);
    expect(bars[0].time).toBe(start);
    expect(bars[1].bar).toBe(1);
    expect(bars[1].time).toBeCloseTo(start + BAR_SECONDS, 9);
    // The second bar is scheduled at most LOOKAHEAD_SECONDS before it sounds.
    expect(bars[1].time - (start + BAR_SECONDS - LOOKAHEAD_SECONDS + 0.01)).toBeLessThanOrEqual(
      LOOKAHEAD_SECONDS,
    );
    expect(LOOKAHEAD_SECONDS).toBeGreaterThan(0);
    expect(LOOKAHEAD_SECONDS).toBeLessThan(BAR_SECONDS);
  });

  test('a full run schedules straight through bars 0..19 at exact bar times', () => {
    const { ctx, player, events } = makePlayer('calm');
    const start = 1.25;
    player.start(start);
    run(ctx, player, start, start + (LOOP_BARS + 3) * BAR_SECONDS + 0.1);

    // The run ends just after bar 19 starts, so the lookahead covers bar 19 too.
    const bars = barEvents(events);
    expect(bars.length).toBe(LOOP_BARS + 4);
    for (let k = 0; k < bars.length; k++) {
      expect(bars[k].bar).toBe(k);
      expect(bars[k].loopBar).toBe(k % LOOP_BARS);
      expect(bars[k].time).toBeCloseTo(start + k * BAR_SECONDS, 9);
      expect(bars[k].state).toBe('calm');
      expect(bars[k].targets).toEqual(targetsForBar('calm', k));
      if (k > 0) expect(bars[k].time - bars[k - 1].time).toBeCloseTo(BAR_SECONDS, 9);
    }
    expect(player.isRunning()).toBe(true);
    expect(player.getBarsScheduled()).toBe(LOOP_BARS + 4);
  });

  test('the loop wraps seamlessly: bar 16 follows bar 15 on time and the player never restarts', () => {
    const { ctx, player, events, barNotes } = makePlayer('calm');
    player.start(0);
    run(ctx, player, 0, (LOOP_BARS + 1) * BAR_SECONDS + 0.1);

    const bars = barEvents(events);
    expect(bars.length).toBeGreaterThanOrEqual(LOOP_BARS + 1);
    const bar15 = bars[LOOP_BARS - 1];
    const bar16 = bars[LOOP_BARS];
    expect(bar15.loopBar).toBe(LOOP_BARS - 1);
    expect(bar16.loopBar).toBe(0);
    expect(bar16.bar).toBe(LOOP_BARS);
    // The wrap is one normal bar length after bar 15: no gap, no early restart.
    expect(bar16.time - bar15.time).toBeCloseTo(BAR_SECONDS, 9);
    expect(bar16.time).toBeCloseTo(LOOP_BARS * BAR_SECONDS, 9);
    // The arrangement restarts at phrase 1 (calm): pads, bass and lead play on,
    // bells and pluck fade back out instead of the loop stopping.
    expect(bar16.state).toBe('calm');
    expect(bar16.targets).toEqual(ARRANGEMENT.calm[0]);
    expect(bar16.layers).toContain('pad');
    expect(bar16.layers).toContain('bass');
    expect(bar16.layers).toContain('lead');
    expect(bar16.layers).not.toContain('pluck');
    expect(bar16.layers).not.toContain('bells');
    expect(barNotes[LOOP_BARS].pad).toBeGreaterThan(0);
    expect(barNotes[LOOP_BARS].bass).toBeGreaterThan(0);
    expect(barNotes[LOOP_BARS].lead).toBeGreaterThan(0);
    expect(barNotes[LOOP_BARS].pluck).toBe(0);
    expect(barNotes[LOOP_BARS].bells).toBe(0);
    // Same player, still running, bar count keeps climbing.
    expect(player.isRunning()).toBe(true);
    expect(player.getBarsScheduled()).toBeGreaterThanOrEqual(LOOP_BARS + 1);
    // No bar event is duplicated.
    const times = bars.map((b) => Math.round(b.time * 1e6));
    expect(new Set(times).size).toBe(times.length);
  });

  test('layers join and leave at phrase lines with two-beat linear fades, never steps', () => {
    const { ctx, player, events, barNotes } = makePlayer('calm');
    player.start(0);
    run(ctx, player, 0, LOOP_BARS * BAR_SECONDS + 0.1);

    // The fade is real and fits inside a bar.
    expect(LAYER_FADE_SECONDS).toBeCloseTo(2 * BEAT_SECONDS, 9);
    expect(LAYER_FADE_SECONDS).toBeGreaterThan(0.5);
    expect(LAYER_FADE_SECONDS).toBeLessThan(BAR_SECONDS);

    const bars = barEvents(events);
    const ramps = rampEvents(events);
    const rampAt = (barIndex: number, layer: LayerId): RampEvent | undefined =>
      ramps.find((r) => r.layer === layer && Math.abs(r.time - bars[barIndex].time) < 1e-9);
    const fade = (barIndex: number): number => bars[barIndex].time + LAYER_FADE_SECONDS;

    // Every ramp starts on a bar line and lasts exactly LAYER_FADE_SECONDS.
    for (const r of ramps) {
      const bar = bars.find((b) => Math.abs(b.time - r.time) < 1e-9);
      expect(bar).toBeDefined();
      expect(r.endTime - r.time).toBeCloseTo(LAYER_FADE_SECONDS, 9);
      expect(r.from).not.toBe(r.to);
    }
    // Only phrase lines (every 4 bars) change the mix.
    for (const r of ramps) {
      const bar = bars.find((b) => Math.abs(b.time - r.time) < 1e-9) as BarEvent;
      expect(bar.bar % PHRASE_BARS).toBe(0);
    }

    // Phrase 2 (bar 4): bells join softly.
    const bellJoin = rampAt(4, 'bells');
    expect(bellJoin).toBeDefined();
    expect(bellJoin?.from).toBe(0);
    expect(bellJoin?.to).toBeCloseTo(ARRANGEMENT.calm[1].bells, 9);
    expect(bellJoin?.endTime).toBeCloseTo(fade(4), 9);
    const bassUp = rampAt(4, 'bass');
    expect(bassUp?.from).toBeCloseTo(ARRANGEMENT.calm[0].bass, 9);
    expect(bassUp?.to).toBeCloseTo(ARRANGEMENT.calm[1].bass, 9);

    // Phrase 3 (bar 8): lead leaves, pluck joins.
    const leadLeave = rampAt(8, 'lead');
    expect(leadLeave).toBeDefined();
    expect(leadLeave?.from).toBeCloseTo(ARRANGEMENT.calm[1].lead, 9);
    expect(leadLeave?.to).toBe(0);
    const pluckJoin = rampAt(8, 'pluck');
    expect(pluckJoin).toBeDefined();
    expect(pluckJoin?.from).toBe(0);
    expect(pluckJoin?.to).toBeGreaterThan(0);
    expect(pluckJoin?.to).toBeCloseTo(ARRANGEMENT.calm[2].pluck, 9);

    // Phrase 4 (bar 12): lead returns, pluck eases back, bells lift.
    const leadReturn = rampAt(12, 'lead');
    expect(leadReturn?.from).toBe(0);
    expect(leadReturn?.to).toBeCloseTo(ARRANGEMENT.calm[3].lead, 9);
    const pluckEase = rampAt(12, 'pluck');
    expect(pluckEase?.from).toBeCloseTo(ARRANGEMENT.calm[2].pluck, 9);
    expect(pluckEase?.to).toBeCloseTo(ARRANGEMENT.calm[3].pluck, 9);
    const bellLift = rampAt(12, 'bells');
    expect(bellLift?.from).toBeCloseTo(ARRANGEMENT.calm[2].bells, 9);
    expect(bellLift?.to).toBeCloseTo(ARRANGEMENT.calm[3].bells, 9);

    // Loop wrap (bar 16): pluck and bells fade out as phrase 1 returns.
    const bellLeave = rampAt(16, 'bells');
    expect(bellLeave?.from).toBeCloseTo(ARRANGEMENT.calm[3].bells, 9);
    expect(bellLeave?.to).toBe(0);
    const pluckLeave = rampAt(16, 'pluck');
    expect(pluckLeave?.from).toBeCloseTo(ARRANGEMENT.calm[3].pluck, 9);
    expect(pluckLeave?.to).toBe(0);

    // The actual gain params use set-to-current then linearRamp over the fade.
    const bellsParam = player.layers.bells.gain as FakeParam;
    const tJoin = bars[4].time;
    const setAtJoin = bellsParam.events.find(
      (e) => e.kind === 'set' && Math.abs(e.time - tJoin) < 1e-9,
    );
    expect(setAtJoin).toBeDefined();
    expect(setAtJoin?.value).toBe(0);
    const linearAtJoin = bellsParam.events.find(
      (e) => e.kind === 'linear' && Math.abs(e.time - (tJoin + LAYER_FADE_SECONDS)) < 1e-9,
    );
    expect(linearAtJoin).toBeDefined();
    expect(linearAtJoin?.value).toBeCloseTo(ARRANGEMENT.calm[1].bells, 9);

    // Across the whole loop, layer gains never step while running.
    assertSmoothLayerChanges(player.layers);

    // Silent layers schedule no voices at all.
    expect(bars[0].targets.pluck).toBe(0);
    expect(bars[0].targets.rhythm).toBe(0);
    expect(bars[0].targets.bells).toBe(0);
    for (let k = 0; k < 4; k++) {
      expect(barNotes[k].pad).toBeGreaterThan(0);
      expect(barNotes[k].bass).toBeGreaterThan(0);
      expect(barNotes[k].lead).toBeGreaterThan(0);
      expect(barNotes[k].pluck).toBe(0);
      expect(barNotes[k].rhythm).toBe(0);
      expect(barNotes[k].bells).toBe(0);
    }
    // Bells are audible only on the motif bars (2 and 4 of the phrase) even
    // though the layer is on for the whole phrase.
    expect(bars[4].targets.bells).toBeGreaterThan(0);
    expect(barNotes[4].bells).toBe(0);
    expect(barNotes[5].bells).toBe(bellNotesForBar(5).length * 3);
    expect(barNotes[6].bells).toBe(0);
    expect(barNotes[7].bells).toBe(bellNotesForBar(7).length * 3);
    // Lead is silent while it is out (bars 8..11) and back at bar 12.
    expect(bars[8].targets.lead).toBe(0);
    for (let k = 8; k < 12; k++) {
      expect(barNotes[k].lead).toBe(0);
      expect(barNotes[k].pluck).toBeGreaterThan(0);
    }
    expect(barNotes[12].lead).toBeGreaterThan(0);
  });

  test('a state change takes effect on the next bar line with ramp-in and ramp-out for every changed layer', () => {
    const { ctx, player, events, barNotes } = makePlayer('calm');
    player.start(0);
    run(ctx, player, 0, 2.0);
    expect(player.getBarsScheduled()).toBe(1);

    // Switch to drive before bar 1 is scheduled.
    ctx.currentTime = 3.0;
    player.setState('drive');
    expect(player.getState()).toBe('drive');
    const states = stateEvents(events);
    expect(states.length).toBe(1);
    expect(states[0].state).toBe('drive');
    player.setState('drive');
    expect(stateEvents(events).length).toBe(1);

    run(ctx, player, 3.0, 6.0);
    let bars = barEvents(events);
    expect(bars.length).toBe(2);
    expect(bars[1].bar).toBe(1);
    expect(bars[1].state).toBe('drive');
    expect(bars[1].targets).toEqual(targetsForBar('drive', 1));
    // The new state lands on the very next bar, less than one bar later.
    expect(bars[1].time - 3.0).toBeLessThanOrEqual(BAR_SECONDS);

    // Rhythm joins, pluck and bells ramp up, bass lifts: drive is audible.
    expect(bars[1].layers).toEqual(expect.arrayContaining([...LAYER_IDS]));
    expect(barNotes[1].rhythm).toBe(rhythmHitsForBar(1).brushes.length + rhythmHitsForBar(1).thumps.length);
    const driveRamps = rampEvents(events).filter(
      (r) => Math.abs(r.time - bars[1].time) < 1e-9,
    );
    const fromCalm = ARRANGEMENT.calm[0];
    const toDrive = ARRANGEMENT.drive[0];
    for (const id of LAYER_IDS) {
      if (fromCalm[id] === toDrive[id]) continue;
      const r = driveRamps.find((x) => x.layer === id);
      expect(r).toBeDefined();
      expect(r?.from).toBeCloseTo(fromCalm[id], 9);
      expect(r?.to).toBeCloseTo(toDrive[id], 9);
      expect(r?.endTime).toBeCloseTo(bars[1].time + LAYER_FADE_SECONDS, 9);
    }
    const rhythmJoin = driveRamps.find((r) => r.layer === 'rhythm');
    expect(rhythmJoin?.from).toBe(0);
    expect(rhythmJoin?.to).toBeCloseTo(toDrive.rhythm, 9);

    // Switch to alert before bar 2: rhythm, pluck and bells fade back out.
    ctx.currentTime = 6.2;
    player.setState('alert');
    run(ctx, player, 6.2, 6.3);
    bars = barEvents(events);
    expect(bars.length).toBe(3);
    expect(bars[2].bar).toBe(2);
    expect(bars[2].state).toBe('alert');
    expect(bars[2].targets).toEqual(targetsForBar('alert', 2));
    expect(bars[2].layers).toEqual(expect.arrayContaining(['pad', 'bass', 'lead']));
    expect(bars[2].layers).not.toContain('rhythm');
    expect(bars[2].layers).not.toContain('pluck');
    expect(bars[2].layers).not.toContain('bells');
    expect(barNotes[2].rhythm).toBe(0);
    expect(barNotes[2].pluck).toBe(0);
    expect(barNotes[2].bells).toBe(0);

    const alertRamps = rampEvents(events).filter(
      (r) => Math.abs(r.time - bars[2].time) < 1e-9,
    );
    for (const id of ['rhythm', 'pluck', 'bells'] as LayerId[]) {
      const r = alertRamps.find((x) => x.layer === id);
      expect(r).toBeDefined();
      expect(r?.from).toBeCloseTo(toDrive[id], 9);
      expect(r?.to).toBe(0);
      expect(r?.endTime).toBeCloseTo(bars[2].time + LAYER_FADE_SECONDS, 9);
    }

    // Even across the state switches the layer gains never step.
    assertSmoothLayerChanges(player.layers);
  });

  test('every voice opens and closes at silence and every source stops after it starts', () => {
    for (const state of ['calm', 'drive', 'alert', 'work'] as MusicStateName[]) {
      const { ctx, player } = makePlayer(state);
      player.start(0);
      run(ctx, player, 0, LOOP_BARS * BAR_SECONDS + 0.1);
      assertClickFree(ctx);
      assertSmoothLayerChanges(player.layers);
    }
  });

  test('the player can start again after stop without stale bars or duplicate ramps', () => {
    const { ctx, player, events } = makePlayer('calm');
    player.start(0);
    run(ctx, player, 0, 2 * BAR_SECONDS + 0.1);
    expect(player.getBarsScheduled()).toBe(3);
    player.stop();
    expect(player.isRunning()).toBe(false);
    // Updates after stop schedule nothing.
    const before = events.length;
    run(ctx, player, 2 * BAR_SECONDS + 0.2, 4 * BAR_SECONDS);
    expect(events.length).toBe(before);
    expect(player.getBarsScheduled()).toBe(3);

    const restartAt = 20;
    ctx.currentTime = restartAt;
    player.start(restartAt);
    expect(player.isRunning()).toBe(true);
    expect(player.getBarsScheduled()).toBe(0);
    run(ctx, player, restartAt, restartAt + BAR_SECONDS + 0.1);
    const bars = barEvents(events);
    expect(bars.at(-2)?.bar).toBe(0);
    expect(bars.at(-1)?.bar).toBe(1);
    expect(bars.at(-2)?.time).toBeCloseTo(restartAt, 9);
    expect(bars.at(-1)?.time).toBeCloseTo(restartAt + BAR_SECONDS, 9);
    expect(barEvents(events).filter((b) => b.time === 0).length).toBe(1);
    expect(player.getBarsScheduled()).toBe(2);
  });

  test('stop silences the layer stage and a restart uses a fresh stage, so old voices cannot bleed into the new bar 0', () => {
    const { ctx, player, events } = makePlayer('calm');
    player.start(0);
    // Stop in the middle of the phrase-3 fade (bar 8: lead leaves, pluck joins).
    run(ctx, player, 0, PHRASE_BARS * 2 * BAR_SECONDS + 0.4);
    const oldLayers = player.layers;
    const stopAt = ctx.currentTime;
    const fadeBar = barEvents(events).find((b) => b.bar === PHRASE_BARS * 2) as BarEvent;
    expect(stopAt).toBeGreaterThan(fadeBar.time);
    expect(stopAt).toBeLessThan(fadeBar.time + LAYER_FADE_SECONDS);

    player.stop();
    expect(player.isRunning()).toBe(false);
    for (const id of LAYER_IDS) {
      const ev = (oldLayers[id].gain as FakeParam).events;
      const hold = ev.findIndex((e) => e.kind === 'hold');
      expect(hold).toBeGreaterThanOrEqual(0);
      expect(ev[hold].time).toBeCloseTo(stopAt, 9);
      // After the hold only one thing happens: a smooth decay to zero.
      expect(ev.length).toBe(hold + 2);
      expect(ev[hold + 1]).toMatchObject({ kind: 'target', value: 0, time: stopAt });
    }
    // A second stop changes nothing.
    const eventCounts = LAYER_IDS.map((id) => (oldLayers[id].gain as FakeParam).events.length);
    player.stop();
    LAYER_IDS.forEach((id, i) => {
      expect((oldLayers[id].gain as FakeParam).events.length).toBe(eventCounts[i]);
    });

    // Restart later in a different state.
    const gainsBeforeRestart = ctx.gains.length;
    const restartAt = 30;
    ctx.currentTime = restartAt;
    player.setState('work');
    player.start(restartAt);
    expect(player.layers.pad).not.toBe(oldLayers.pad);
    for (const id of LAYER_IDS) expect(player.layers[id]).not.toBe(oldLayers[id]);
    run(ctx, player, restartAt, restartAt + (PHRASE_BARS + 1) * BAR_SECONDS + 0.1);

    // Every node built after the restart is wired to the new stage, never the old one.
    const oldStage = new Set<unknown>(LAYER_IDS.map((id) => oldLayers[id]));
    const newGains = ctx.gains.slice(gainsBeforeRestart);
    expect(newGains.length).toBeGreaterThan(0);
    for (const g of newGains) {
      for (const dest of g.destinations) expect(oldStage.has(dest)).toBe(false);
    }
    // The old stage never reopens: its last event is still the decay to zero.
    for (const id of LAYER_IDS) {
      expect((oldLayers[id].gain as FakeParam).events.at(-1)).toMatchObject({ kind: 'target', value: 0 });
    }

    // The new run starts at bar 0 in work, fades smoothly at its phrase line,
    // and reports the new mix through currentGains.
    const bars = barEvents(events).filter((b) => b.time >= restartAt);
    expect(bars[0].bar).toBe(0);
    expect(bars[0].time).toBeCloseTo(restartAt, 9);
    expect(bars[0].state).toBe('work');
    expect(bars[0].targets).toEqual(ARRANGEMENT.work[0]);
    const phraseTwo = bars.find((b) => b.bar === PHRASE_BARS) as BarEvent;
    expect(phraseTwo.targets).toEqual(ARRANGEMENT.work[1]);
    expect(player.currentGains()).toEqual(ARRANGEMENT.work[1]);
    assertSmoothLayerChanges(player.layers);
  });

  test('currentGains reports the scheduled layer mix, and a stalled tab skips missed bars', () => {
    const { ctx, player } = makePlayer('work');
    player.start(0);
    ctx.currentTime = 0;
    player.update(0);
    const startMix: MixLevels = { ...ARRANGEMENT.work[0] };
    expect(player.currentGains()).toEqual(startMix);

    run(ctx, player, 0, 2 * BAR_SECONDS + 0.1);
    // After phrase 1 (bars 0..3) is still in progress, gains are still phrase 1.
    expect(player.currentGains()).toEqual(ARRANGEMENT.work[0]);

    // Simulate a long stall: the player jumps forward instead of flooding missed bars.
    const before = player.getBarsScheduled();
    ctx.currentTime = 100;
    player.update(100);
    expect(player.getBarsScheduled()).toBe(before + 1);
    expect(player.getNextBarTime()).toBeGreaterThan(100);
  });
});

// --- Music engine over the layer player -------------------------------------

describe('AUD-009 music engine wiring', () => {
  test('attach builds one graph; start, state, pause, stinger duck and stop/restart follow the layer player', () => {
    const g = globalThis as unknown as {
      window?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval };
    };
    const previousWindow = g.window;
    // Bun has no window; MusicEngine uses window.setInterval to poll the player.
    if (!g.window) g.window = { setInterval, clearInterval };
    let engine: MusicEngine | null = null;
    try {
      const ctx = new FakeContext();
      const bus = ctx.createGain();
      engine = new MusicEngine();
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);

      const inner = engine as unknown as {
        running: boolean;
        fadeGain: FakeGain;
        pauseGain: FakeGain;
        layersSum: FakeGain;
        stingerGain: FakeGain;
        player: LayeredMusic;
        tick: () => void;
      };
      // One graph: a convolver room, and the fade stage feeds the music bus.
      expect(ctx.convolvers.length).toBe(1);
      expect(ctx.convolvers[0].buffer).not.toBeNull();
      expect(inner.fadeGain.destinations).toContain(bus);
      expect(inner.running).toBe(false);
      expect(engine.getLayerGains()).toEqual(EMPTY_MIX());

      // Start: the fade-in ramps 0 -> 1 over two seconds and bar 0 is scheduled.
      engine.start();
      ctx.currentTime = 0;
      inner.tick();
      expect(inner.running).toBe(true);
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.getBarsScheduled()).toBe(1);
      expect(inner.player.getNextBarTime()).toBeCloseTo(0.15 + BAR_SECONDS, 9);
      expect(engine.getLayerGains()).toEqual({ ...ARRANGEMENT.calm[0] });
      const fadeEvents = inner.fadeGain.gain.events.filter(
        (e) => e.kind === 'set' || e.kind === 'linear',
      );
      expect(fadeEvents).toHaveLength(2);
      expect(fadeEvents[0]).toMatchObject({ kind: 'set', value: 0, time: 0 });
      expect(fadeEvents[1].kind).toBe('linear');
      expect(fadeEvents[1].value).toBe(1);
      expect(fadeEvents[1].time - fadeEvents[0].time).toBeCloseTo(2, 9);
      // A second start while running is ignored.
      const oscsAfterStart = ctx.oscs.length;
      engine.start();
      expect(ctx.oscs.length).toBe(oscsAfterStart);

      // A new state waits for the next bar line instead of jumping.
      engine.setState('drive');
      expect(engine.getLayerGains()).toEqual({ ...ARRANGEMENT.calm[0] });
      ctx.currentTime = BAR_SECONDS - 0.3; // bar 1 is inside the lookahead window
      inner.tick();
      expect(inner.player.getBarsScheduled()).toBe(2);
      expect(engine.getLayerGains()).toEqual({ ...ARRANGEMENT.drive[0] });

      // Pause turns the music softly down to 0.4 and back up.
      ctx.currentTime = 3.2;
      engine.setPaused(true);
      expect(inner.pauseGain.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 0.4, time: 3.2 });
      engine.setPaused(false);
      expect(inner.pauseGain.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 1, time: 3.2 });

      // A stinger plays on the stinger bus, never through the layer stage, and
      // ducks the loop while it rings, then lets the loop come back up.
      ctx.currentTime = 4;
      const beforeStinger = ctx.oscs.length;
      engine.playStinger('first');
      const stingerOscs = ctx.oscs.slice(beforeStinger);
      expect(stingerOscs.length).toBe(15);
      for (const osc of stingerOscs) {
        expect(reaches(osc, inner.stingerGain)).toBe(true);
        expect(reaches(osc, inner.player.layers.pad)).toBe(false);
        expect(osc.stoppedAt as number).toBeGreaterThan(osc.startedAt as number);
      }
      ctx.currentTime = 4.5;
      inner.tick();
      expect(inner.layersSum.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 0.5, time: 4.5 });
      ctx.currentTime = 6;
      inner.tick();
      expect(inner.layersSum.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 1, time: 6 });

      // Stop: fades out, silences the layer stage and clears the poll timer.
      const oldLayers = inner.player.layers;
      ctx.currentTime = 6.5;
      engine.stop();
      expect(inner.running).toBe(false);
      expect(inner.player.isRunning()).toBe(false);
      expect(inner.fadeGain.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 0, time: 6.5 });
      for (const id of LAYER_IDS) {
        const ev = (oldLayers[id].gain as FakeParam).events;
        expect(ev.at(-2)).toMatchObject({ kind: 'hold', time: 6.5 });
        expect(ev.at(-1)).toMatchObject({ kind: 'target', value: 0, time: 6.5 });
      }
      engine.stop();
      expect(inner.player.isRunning()).toBe(false);

      // Restart: work state, a fresh layer stage, bar 0 at now + 0.15 s and a
      // fresh fade-in. Nothing new connects to the old stage.
      engine.setState('work');
      const gainsBeforeRestart = ctx.gains.length;
      ctx.currentTime = 10;
      engine.start();
      inner.tick();
      expect(inner.running).toBe(true);
      expect(inner.player.isRunning()).toBe(true);
      expect(inner.player.layers.pad).not.toBe(oldLayers.pad);
      expect(inner.player.getBarsScheduled()).toBe(1);
      expect(inner.player.getNextBarTime()).toBeCloseTo(10 + 0.15 + BAR_SECONDS, 9);
      expect(engine.getLayerGains()).toEqual({ ...ARRANGEMENT.work[0] });
      expect(inner.fadeGain.gain.events.at(-2)).toMatchObject({ kind: 'set', value: 0, time: 10 });
      expect(inner.fadeGain.gain.events.at(-1)).toMatchObject({ kind: 'linear', value: 1, time: 12 });
      const oldStage = new Set<unknown>(LAYER_IDS.map((id) => oldLayers[id]));
      for (const gain of ctx.gains.slice(gainsBeforeRestart)) {
        for (const dest of gain.destinations) expect(oldStage.has(dest)).toBe(false);
      }
      for (const id of LAYER_IDS) {
        expect((oldLayers[id].gain as FakeParam).events.at(-1)).toMatchObject({ kind: 'target', value: 0 });
      }
    } finally {
      engine?.stop();
      if (previousWindow === undefined) delete g.window;
      else g.window = previousWindow;
    }
  });
});
