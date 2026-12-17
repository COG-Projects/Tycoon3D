import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AudioEngine } from '../../src/audio/audioEngine';
import {
  MUSIC_FEEL_SEED,
  TRACK_SWITCH_DELAY_SECONDS,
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
import { MusicMixer, type MixerEvent } from '../../src/audio/musicMixer';
import type { MusicEngine as MusicEngineInstance } from '../../src/audio/music';
import {
  ARRANGEMENT,
  BAR_SECONDS,
  BASS_PATTERNS,
  BEAT_SECONDS,
  BPM,
  CHORDS,
  LAYER_IDS,
  LOOP_BARS,
  MELODY,
  MUSIC_STATES,
  bassNotesForBar,
  bellNotesForBar,
  leadNotesForBar,
  pluckNotesForBar,
  rhythmHitsForBar,
  targetsForBar,
  type LayerId,
  type MusicStateName,
} from '../../src/audio/musicTheme';
import {
  DEFAULT_TRACK,
  DEFAULT_TRACK_ID,
  LAYER_IDS as TRACK_LAYER_IDS,
  MUSIC_STATES as TRACK_STATES,
  TRACKS,
  TRACK_IDS,
  barSecondsForTrack,
  bassNotesForTrackBar,
  beatSecondsForTrack,
  bellNotesForTrackBar,
  chordForTrackBar,
  getTrack,
  isTrackId,
  leadNotesForTrackBar,
  loopBarsForTrack,
  loopSecondsForTrack,
  normalizeTrackBar,
  phraseForTrackBar,
  pluckNotesForTrackBar,
  resolveTrackId,
  isHookBar,
  isResponseBar,
  isSectionEndBar,
  rhythmHitsForTrackBar,
  sectionForTrackBar,
  segmentsForTrackBar,
  songSectionsForTrack,
  targetsForTrackBar,
  trailingLeadRestBeats,
  type MusicTrack,
  type MusicTrackId,
} from '../../src/audio/musicTracks';
import {
  FEEL_BOUNDS,
  TRACK_FEELS,
  humanTimingSeconds,
  ornamentsForBar,
  phraseFill,
  shapeNoteLength,
  shapeVelocity,
  swingDelayBeats,
  type TrackFeel,
} from '../../src/audio/musicFeel';
import { mtof } from '../../src/audio/synth';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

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
    this.events = this.events.filter((e) => e.kind === 'cancel' || e.kind === 'hold' || e.time < time);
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
type TrackEvent = Extract<LayerEvent, { type: 'track' }>;

const barEvents = (events: LayerEvent[]): BarEvent[] =>
  events.filter((e): e is BarEvent => e.type === 'bar');
const rampEvents = (events: LayerEvent[]): RampEvent[] =>
  events.filter((e): e is RampEvent => e.type === 'ramp');
const trackEvents = (events: LayerEvent[]): TrackEvent[] =>
  events.filter((e): e is TrackEvent => e.type === 'track');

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

const MUSIC_BUS = 'music-bus';

function makePlayer(track: MusicTrackId, state: MusicStateName = 'calm') {
  const ctx = new FakeContext();
  const events: LayerEvent[] = [];
  const barNotes: Array<Record<LayerId, number>> = [];
  const seen = new Set<unknown>();
  let player: LayeredMusic;
  player = new LayeredMusic({
    ctx,
    destination: MUSIC_BUS,
    noise: 'noise-buffer',
    state,
    track,
    onEvent: (event) => {
      events.push(event);
      if (event.type !== 'bar') return;
      const counts = EMPTY_MIX();
      const all: Array<FakeOsc | FakeSource> = [...ctx.oscs, ...ctx.sources];
      for (const src of all) {
        if (seen.has(src)) continue;
        seen.add(src);
        for (const id of LAYER_IDS) {
          if (reaches(src, player.layers[id])) counts[id] += 1;
        }
      }
      barNotes.push(counts);
    },
  });
  return { ctx, player, events, barNotes };
}

function run(ctx: FakeContext, node: { update(now: number): void }, from: number, until: number, step = 0.05): void {
  const steps = Math.max(0, Math.ceil((until - from) / step));
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(until, from + i * step);
    ctx.currentTime = t;
    node.update(t);
  }
}

// Every layer gain changes only with set + linear ramp over the track's fade,
// then a pin set at the target value. No step while the player runs.
function assertSmoothLayerChanges(
  layers: Record<LayerId, MusicGainLike>,
  fadeSeconds: number,
): void {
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
        expect(e.time - prevTime).toBeCloseTo(fadeSeconds, 9);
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

// Every voice opens and closes at silence, and every noise source stops after
// it starts with a fixed in-buffer offset.
function assertClickFree(ctx: FakeContext, bus: unknown): void {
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
    expect(src.offset).toBeGreaterThanOrEqual(0);
    expect(src.offset).toBeLessThan(1.5);
  }
  for (const g of ctx.gains) {
    if (g.destinations.includes(bus)) continue;
    const ev = g.gain.events.filter((e) => e.kind !== 'cancel');
    if (ev.length === 0) continue;
    expect(ev[0].kind).toBe('set');
    expect(ev[0].value).toBeLessThanOrEqual(0.001);
    expect(ev[ev.length - 1].value).toBeLessThanOrEqual(0.001);
    for (let i = 1; i < ev.length; i++) {
      expect(ev[i].time).toBeGreaterThanOrEqual(ev[i - 1].time - 1e-9);
    }
  }
}

const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;
const scalePcs = (midis: readonly number[]): Set<number> => new Set(midis.map(pitchClass));

// Allowed pitch classes per track. The melodic and harmonic content of each
// track stays in its key (Boogie Boulevard adds the raised third/leading tones
// of D9 and E7 on top of A minor).
const ALLOWED_PCS: Record<MusicTrackId, Set<number>> = {
  capital: new Set([0, 2, 4, 5, 7, 9, 11]), // C major
  harbor: new Set([1, 2, 4, 6, 7, 9, 11]), // D major
  night: new Set([0, 2, 4, 5, 7, 9, 11]), // A natural minor
  boogie: new Set([0, 2, 4, 5, 6, 7, 8, 9, 11]), // A minor funk with F# and G#
  sunday: new Set([7, 9, 11, 0, 2, 4, 6]), // G major
};

const CHROMATIC_BASS_KINDS = new Set(['approach', 'chromatic', 'below']);

// --- Registry and menu metadata ---------------------------------------------

describe('music track registry', () => {
  test('lists the original track plus three new tracks with unique names and blurbs', () => {
    expect(TRACK_IDS).toEqual(['capital', 'harbor', 'night', 'boogie', 'sunday']);
    expect(DEFAULT_TRACK_ID).toBe('capital');
    expect(DEFAULT_TRACK.id).toBe('capital');
    expect(TRACK_LAYER_IDS).toEqual(LAYER_IDS);
    expect(TRACK_STATES).toEqual(MUSIC_STATES);

    const labels = new Set<string>();
    const blurbs = new Set<string>();
    for (const id of TRACK_IDS) {
      const track = TRACKS[id];
      expect(track.id).toBe(id);
      expect(track.label.length).toBeGreaterThan(3);
      expect(track.description.length).toBeGreaterThan(20);
      expect(labels.has(track.label)).toBe(false);
      expect(blurbs.has(track.description)).toBe(false);
      labels.add(track.label);
      blurbs.add(track.description);
      expect(getTrack(id)).toBe(track);
    }
    expect([...labels]).toContain('Boogie Boulevard');
    expect([...labels]).toContain('Harbor Shuffle');
    expect([...labels]).toContain('Night Freight');
    expect([...labels]).toContain('Capital Morning');
    expect([...labels]).toContain('Sunday Drive');

    // Saving and loading: valid ids pass, unknown values fall back safely.
    for (const id of TRACK_IDS) expect(isTrackId(id)).toBe(true);
    for (const bad of ['loud', '', null, undefined, 3, {}]) {
      expect(isTrackId(bad)).toBe(false);
      expect(resolveTrackId(bad)).toBe('capital');
      expect(getTrack(bad)).toBe(DEFAULT_TRACK);
    }
    expect(resolveTrackId('boogie')).toBe('boogie');
  });

  test('the default track is exactly the original theme and the legacy facade matches it', () => {
    expect(DEFAULT_TRACK.bpm).toBe(BPM);
    expect(DEFAULT_TRACK.bpm).toBe(72);
    expect(DEFAULT_TRACK.chords).toBe(CHORDS);
    expect(DEFAULT_TRACK.bassPatterns).toBe(BASS_PATTERNS);
    expect(DEFAULT_TRACK.arrangement).toBe(ARRANGEMENT);
    expect(DEFAULT_TRACK.melody).toBe(MELODY);
    expect(beatSecondsForTrack(DEFAULT_TRACK)).toBeCloseTo(BEAT_SECONDS, 12);
    expect(barSecondsForTrack(DEFAULT_TRACK)).toBeCloseTo(BAR_SECONDS, 12);
    expect(loopBarsForTrack(DEFAULT_TRACK)).toBe(LOOP_BARS);
    expect(loopSecondsForTrack(DEFAULT_TRACK)).toBeCloseTo(LOOP_BARS * BAR_SECONDS, 12);
    for (let bar = 0; bar < LOOP_BARS; bar++) {
      expect(bassNotesForTrackBar(DEFAULT_TRACK, bar)).toEqual(bassNotesForBar(bar));
      expect(leadNotesForTrackBar(DEFAULT_TRACK, bar)).toEqual(leadNotesForBar(bar));
      expect(pluckNotesForTrackBar(DEFAULT_TRACK, bar)).toEqual(pluckNotesForBar(bar));
      expect(bellNotesForTrackBar(DEFAULT_TRACK, bar)).toEqual(bellNotesForBar(bar));
      const hits = rhythmHitsForTrackBar(DEFAULT_TRACK, bar);
      expect({ brushes: hits.brushes, thumps: hits.thumps }).toEqual(rhythmHitsForBar(bar));
      for (const state of MUSIC_STATES) {
        expect(targetsForTrackBar(DEFAULT_TRACK, state, bar)).toEqual(targetsForBar(state, bar));
      }
    }
  });

  test('tracks differ in tempo, key, mood, instrument voices and stinger', () => {
    const bpms = TRACK_IDS.map((id) => TRACKS[id].bpm);
    expect(bpms).toEqual([72, 88, 60, 96, 92]);
    expect(new Set(bpms).size).toBe(5);
    expect(Math.max(...bpms)).toBe(TRACKS.boogie.bpm);
    expect(Math.min(...bpms)).toBe(TRACKS.night.bpm);

    // Key colour: C major, D major, A natural minor, A minor funk.
    expect(scalePcs(TRACKS.harbor.chords[0].pad)).toContain(6); // F#
    expect(scalePcs(TRACKS.harbor.chords[0].arp)).toContain(1); // C#
    expect(scalePcs(TRACKS.night.chords[0].pad).has(1)).toBe(false);
    expect(scalePcs(TRACKS.night.chords[2].arp)).toContain(0); // C natural
    const boogiePcs = new Set<number>();
    for (const chord of TRACKS.boogie.chords) {
      for (const midi of [...chord.pad, ...chord.arp]) boogiePcs.add(pitchClass(midi));
    }
    expect(boogiePcs.has(8)).toBe(true); // G# from E7
    expect(boogiePcs.has(6)).toBe(true); // F# from D9
    expect(boogiePcs.has(1)).toBe(false); // no C#: A minor funk

    // Voice palettes really differ: pad waves, lead stacks, drum kits.
    const padWaves = new Set(TRACK_IDS.map((id) => TRACKS[id].style.pad.wave));
    expect(padWaves.has('triangle')).toBe(true);
    expect(padWaves.has('sine')).toBe(true);
    expect(padWaves.has('sawtooth')).toBe(true);
    const leadStacks = new Set(TRACK_IDS.map((id) => JSON.stringify(TRACKS[id].style.lead.voices)));
    expect(leadStacks.size).toBe(5);
    expect(TRACKS.capital.style.drums.kick).toBeNull();
    expect(TRACKS.harbor.style.drums.shaker).not.toBeNull();
    expect(TRACKS.harbor.style.drums.snare).toBeNull();
    expect(TRACKS.night.style.drums.brush).not.toBeNull();
    expect(TRACKS.boogie.style.drums.kick).not.toBeNull();
    expect(TRACKS.boogie.style.drums.snare).not.toBeNull();
    expect(TRACKS.boogie.style.drums.hat).not.toBeNull();
    expect(TRACKS.boogie.style.drums.brush).toBeNull();
    expect(TRACKS.boogie.style.drums.thump).toBeNull();
    expect(TRACKS.boogie.style.bell.wave).toBe('sawtooth');

    // Reward stingers follow the key of each track.
    expect(TRACKS.capital.stinger.run).toEqual([72, 76, 79, 84]);
    expect(TRACKS.harbor.stinger.run).toEqual([74, 78, 81, 86]);
    expect(TRACKS.night.stinger.run).toEqual([69, 72, 76, 81]);
    expect(TRACKS.boogie.stinger.run).toEqual([69, 72, 76, 79]);
    expect(TRACKS.sunday.stinger.run).toEqual([67, 71, 74, 79]);
    expect(TRACKS.sunday.bpm).toBe(92);
    expect(scalePcs(TRACKS.sunday.chords[0].arp)).toContain(11); // B: G major
    expect(scalePcs(TRACKS.sunday.chords[3].arp)).toContain(6); // F#: D chord, G major
  });
});

// --- Every track is a complete, valid loop ----------------------------------

describe('music track content', () => {
  for (const id of TRACK_IDS) {
    const track = TRACKS[id];
    const barBeats = track.barBeats;
    const beatSeconds = beatSecondsForTrack(track);
    const barSeconds = barSecondsForTrack(track);
    const allowed = ALLOWED_PCS[id];
    const loopBars = loopBarsForTrack(track);

    test(`${track.label}: ${loopBars}-bar song loop, in-key harmony and segments that fill every bar`, () => {
      expect(track.barBeats).toBe(4);
      expect(track.phraseBars).toBe(4);
      expect(track.phrasesPerLoop).toBe(loopBars / 4);
      expect(loopBars).toBe(id === 'capital' ? 16 : 32);
      expect(barSeconds).toBeCloseTo((60 / track.bpm) * 4, 9);
      expect(loopSecondsForTrack(track)).toBeCloseTo(loopBars * barSeconds, 9);
      expect(track.chords.length).toBe(loopBars);
      expect(normalizeTrackBar(track, loopBars)).toBe(0);
      expect(normalizeTrackBar(track, -1)).toBe(loopBars - 1);
      expect(chordForTrackBar(track, loopBars)).toBe(chordForTrackBar(track, 0));
      expect(phraseForTrackBar(track, 0)).toBe(0);
      expect(phraseForTrackBar(track, loopBars - 1)).toBe(track.phrasesPerLoop - 1);
      expect(phraseForTrackBar(track, loopBars)).toBe(0);

      for (let bar = 0; bar < loopBars; bar++) {
        const chord = chordForTrackBar(track, bar);
        expect(chord.name.length).toBeGreaterThan(0);
        expect(chord.bass).toBeGreaterThanOrEqual(32);
        expect(chord.bass).toBeLessThanOrEqual(48);
        const segments = segmentsForTrackBar(track, bar);
        expect(segments[0].atBeat).toBe(0);
        let total = 0;
        for (const seg of segments) {
          total += seg.beats;
          expect(seg.pad.length).toBeGreaterThanOrEqual(3);
          expect(seg.arp.length).toBeGreaterThanOrEqual(3);
          for (const midi of [...seg.pad, ...seg.arp]) {
            expect(midi).toBeGreaterThanOrEqual(45);
            expect(midi).toBeLessThanOrEqual(90);
            expect(allowed.has(pitchClass(midi))).toBe(true);
          }
        }
        expect(total).toBeCloseTo(barBeats, 9);
        expect(segments[0].bass).toBe(chord.bass);
      }
    });

    test(`${track.label}: melody is a real, in-key line in every bar with rests and variety`, () => {
      const pitches = new Set<number>();
      let totalNotes = 0;
      for (let bar = 0; bar < loopBars; bar++) {
        const notes = leadNotesForTrackBar(track, bar);
        expect(notes.length).toBeGreaterThan(0);
        let prevEnd = 0;
        for (const note of notes) {
          expect(note.beat).toBeGreaterThanOrEqual(prevEnd - 1e-9);
          expect(note.beats).toBeGreaterThan(0);
          expect(note.beat + note.beats).toBeLessThanOrEqual(barBeats + 1e-9);
          expect(note.velocity).toBeGreaterThan(0);
          expect(note.velocity).toBeLessThanOrEqual(1);
          expect(note.midi).toBeGreaterThanOrEqual(57);
          expect(note.midi).toBeLessThanOrEqual(84);
          expect(allowed.has(pitchClass(note.midi))).toBe(true);
          prevEnd = note.beat + note.beats;
          pitches.add(note.midi);
          totalNotes++;
        }
      }
      expect(totalNotes).toBeGreaterThanOrEqual(48);
      expect(pitches.size).toBeGreaterThanOrEqual(8);
      const rows = new Set(track.melody.map((row) => JSON.stringify(row)));
      expect(rows.size).toBeGreaterThanOrEqual(12);
      // Looping repeats notes exactly.
      for (let bar = 0; bar < loopBars; bar++) {
        expect(leadNotesForTrackBar(track, bar + loopBars)).toEqual(leadNotesForTrackBar(track, bar));
      }
    });

    test(`${track.label}: bass walks the chord roots, fits each bar and repeats on the loop`, () => {
      expect(track.bassPatterns.length).toBeGreaterThanOrEqual(2);
      const accents = new Set<number>();
      let notesTotal = 0;
      for (let bar = 0; bar < loopBars; bar++) {
        const notes = bassNotesForTrackBar(track, bar);
        const segments = segmentsForTrackBar(track, bar);
        const pattern = track.bassPatterns[bar % track.bassPatterns.length];
        expect(notes.map((n) => n.beat)).toEqual(pattern.map((s) => s.beat));
        expect(notes[0].beat).toBe(0);
        expect(notes[0].kind).toBe('root');
        expect(notes[0].midi).toBe(segments[0].bass);
        for (const note of notes) {
          expect(note.beat).toBeGreaterThanOrEqual(0);
          expect(note.beat + note.beats).toBeLessThanOrEqual(barBeats + 1e-9);
          expect(note.velocity).toBeGreaterThan(0);
          expect(note.velocity).toBeLessThanOrEqual(1);
          expect(note.midi).toBeGreaterThanOrEqual(30);
          expect(note.midi).toBeLessThanOrEqual(64);
          if (!CHROMATIC_BASS_KINDS.has(note.kind)) {
            expect(allowed.has(pitchClass(note.midi))).toBe(true);
          }
          accents.add(pitchClass(note.midi));
        }
        notesTotal += notes.length;
        expect(bassNotesForTrackBar(track, bar + loopBars)).toEqual(notes);
      }
      expect(notesTotal).toBeGreaterThanOrEqual(64);
      expect(accents.size).toBeGreaterThanOrEqual(6);
      // Every track ends its bar with a pickup (or lands on the bar end) into the next bar.
      for (const pattern of track.bassPatterns) {
        const last = pattern[pattern.length - 1];
        expect(last.beat + last.beats).toBeLessThanOrEqual(barBeats + 1e-9);
        expect(last.beat).toBeGreaterThanOrEqual(3.5);
        expect(['approach', 'chromatic', 'below']).toContain(last.kind);
      }
    });

    test(`${track.label}: plucks, bells and rhythm parts stay inside each bar and in key`, () => {
      for (let bar = 0; bar < loopBars; bar++) {
        const plucks = pluckNotesForTrackBar(track, bar);
        expect(plucks.length).toBeGreaterThan(0);
        for (const n of plucks) {
          expect(n.beat).toBeGreaterThanOrEqual(0);
          expect(n.beat + n.beats).toBeLessThanOrEqual(barBeats + 1e-9);
          expect(allowed.has(pitchClass(n.midi))).toBe(true);
          expect(n.pan).toBeGreaterThanOrEqual(-1);
          expect(n.pan).toBeLessThanOrEqual(1);
          expect(n.velocity).toBeGreaterThan(0);
        }
        const bells = bellNotesForTrackBar(track, bar);
        const inPhrase = bar % track.phraseBars;
        if (track.bell.bars.includes(inPhrase)) {
          expect(bells.length).toBe(track.bell.motif.length);
          for (const n of bells) {
            expect(n.beat).toBeGreaterThanOrEqual(0);
            expect(n.beat).toBeLessThan(barBeats);
            expect(allowed.has(pitchClass(n.midi))).toBe(true);
            expect(n.velocity).toBeGreaterThan(0);
          }
        } else {
          expect(bells.length).toBe(0);
        }

        const hits = rhythmHitsForTrackBar(track, bar);
        const allHits = [
          ...hits.brushes.map((h) => ({ beat: h.beat, velocity: h.velocity })),
          ...hits.thumps,
          ...hits.kicks,
          ...hits.snares,
          ...hits.hats,
          ...hits.shakers,
        ];
        expect(allHits.length).toBeGreaterThan(0);
        for (const hit of allHits) {
          expect(hit.beat).toBeGreaterThanOrEqual(0);
          expect(hit.beat).toBeLessThan(barBeats);
          expect(hit.velocity).toBeGreaterThan(0);
          expect(hit.velocity).toBeLessThanOrEqual(1);
        }
        for (const hit of hits.brushes) expect(typeof hit.accent).toBe('boolean');
      }
      for (let bar = 0; bar < loopBars; bar++) {
        expect(rhythmHitsForTrackBar(track, bar + loopBars)).toEqual(rhythmHitsForTrackBar(track, bar));
      }
    });

    test(`${track.label}: arrangement varies per phrase, keeps pad and bass as the bed, and adapts per state`, () => {
      for (const state of MUSIC_STATES) {
        const phrases = track.arrangement[state];
        expect(phrases.length).toBe(track.phrasesPerLoop);
        for (const mix of phrases) {
          for (const layer of LAYER_IDS) {
            expect(mix[layer]).toBeGreaterThanOrEqual(0);
            expect(mix[layer]).toBeLessThanOrEqual(1);
          }
          expect(mix.pad).toBeGreaterThan(0);
          expect(mix.bass).toBeGreaterThan(0);
        }
        const signatures = new Set(phrases.map((m) => LAYER_IDS.map((l) => m[l]).join(',')));
        expect(signatures.size).toBeGreaterThan(1);
        for (let bar = 0; bar < loopBars; bar++) {
          expect(targetsForTrackBar(track, state, bar)).toEqual(phrases[phraseForTrackBar(track, bar)]);
          expect(targetsForTrackBar(track, state, bar + loopBars)).toEqual(targetsForTrackBar(track, state, bar));
        }
      }
      const joinsOrLeaves = (state: MusicStateName): boolean =>
        LAYER_IDS.some((layer) => {
          const vals = track.arrangement[state].map((m) => m[layer]);
          return vals.some((v) => v === 0) && vals.some((v) => v > 0);
        });
      expect(joinsOrLeaves('calm')).toBe(true);
      expect(joinsOrLeaves('work')).toBe(true);
      expect(joinsOrLeaves('drive')).toBe(true);
      const active = (state: MusicStateName): number =>
        track.arrangement[state].reduce(
          (sum, mix) => sum + LAYER_IDS.filter((layer) => mix[layer] > 0).length,
          0,
        );
      expect(active('drive')).toBeGreaterThan(active('calm'));
      expect(active('work')).toBeGreaterThan(active('calm'));
      expect(active('alert')).toBeLessThan(active('drive'));
      for (const mix of track.arrangement.alert) {
        expect(mix.pluck).toBe(0);
        expect(mix.rhythm).toBe(0);
        expect(mix.bells).toBe(0);
      }
    });
  }
});

// --- Boogie Boulevard: the bopping bassline showpiece ------------------------

describe('Boogie Boulevard bopping bassline', () => {
  const boogie = TRACKS.boogie;
  const loopBars = loopBarsForTrack(boogie);

  test('the bass is a busy sixteen-step funk line with pops, ghosts, slides and pickups', () => {
    expect(boogie.bpm).toBe(96);
    expect(boogie.bassPatterns.length).toBeGreaterThanOrEqual(4);
    for (const pattern of boogie.bassPatterns) {
      expect(pattern.length).toBeGreaterThanOrEqual(12);
      // Sixteenth-note placement off the quarter-note grid.
      const offGrid = pattern.filter((s) => Math.abs(s.beat * 4 - Math.round(s.beat * 4)) < 1e-9 && Math.abs(s.beat * 2 - Math.round(s.beat * 2)) > 1e-9);
      expect(offGrid.length).toBeGreaterThanOrEqual(4);
      // Octave pops and slides.
      const pops = pattern.filter((s) => s.kind === 'octave' || s.kind === 'slide');
      expect(pops.length).toBeGreaterThanOrEqual(3);
      // Spice: at least two of the funky devices in every bar.
      const devices = ['ghost', 'slide', 'seventh', 'third', 'chromatic', 'below'];
      expect(pattern.filter((s) => devices.includes(s.kind)).length).toBeGreaterThanOrEqual(2);
      for (const step of pattern) {
        expect(step.beat).toBeGreaterThanOrEqual(0);
        expect(step.beat + step.beats).toBeLessThanOrEqual(4 + 1e-9);
        expect(step.velocity).toBeGreaterThan(0);
        expect(step.velocity).toBeLessThanOrEqual(1);
      }
      expect(pattern.some((s) => s.kind === 'ghost')).toBe(true);
    }
    const allDevices = new Set<string>(boogie.bassPatterns.flat().map((s) => s.kind as string));
    for (const kind of ['root', 'octave', 'fifth', 'third', 'seventh', 'ghost', 'slide', 'approach', 'chromatic', 'below']) {
      expect(allDevices.has(kind)).toBe(true);
    }

    // Over the whole song loop: hundreds of notes, loads of off-grid pops.
    let total = 0;
    let offGridTotal = 0;
    const pitches = new Set<number>();
    const kinds = new Set<string>();
    for (let bar = 0; bar < loopBars; bar++) {
      const notes = bassNotesForTrackBar(boogie, bar);
      expect(notes.length).toBeGreaterThanOrEqual(12);
      for (const note of notes) {
        total++;
        kinds.add(note.kind);
        pitches.add(note.midi);
        if (Math.abs(note.beat * 2 - Math.round(note.beat * 2)) > 1e-9) offGridTotal++;
        if (!CHROMATIC_BASS_KINDS.has(note.kind)) {
          expect(ALLOWED_PCS.boogie.has(pitchClass(note.midi))).toBe(true);
        }
      }
    }
    expect(total).toBeGreaterThanOrEqual(200);
    expect(offGridTotal).toBeGreaterThanOrEqual(80);
    expect(pitches.size).toBeGreaterThanOrEqual(10);
    for (const kind of ['ghost', 'slide', 'chromatic', 'below', 'seventh', 'third']) {
      expect(kinds.has(kind)).toBe(true);
    }
  });

  test('the bass voice is the star of the mix and the drum kit drives it', () => {
    for (const id of TRACK_IDS) {
      if (id !== 'boogie') expect(boogie.style.bass.level).toBeGreaterThan(TRACKS[id].style.bass.level);
    }
    expect(boogie.style.bass.oscs.length).toBeGreaterThanOrEqual(3);
    expect(boogie.style.bass.filterSweep).not.toBeNull();
    expect(boogie.style.bass.filterSweep as number).toBeGreaterThan(2);
    expect(boogie.style.bass.slapNoise).toBeGreaterThan(0);
    expect(boogie.style.bass.glide).toBe(true);
    expect(boogie.style.bass.popKinds.length).toBeGreaterThanOrEqual(4);
    expect(boogie.style.bass.glide).toBe(true);
    expect(boogie.style.lead.voices.some((v) => v.type === 'sawtooth')).toBe(true);
    expect(boogie.style.pluck.filterCutoff).toBeGreaterThan(0);

    // Every bar has a full kit: kick, snare and eighth-note hats.
    for (let bar = 0; bar < loopBars; bar++) {
      const hits = rhythmHitsForTrackBar(boogie, bar);
      expect(hits.kicks.length).toBeGreaterThanOrEqual(4);
      expect(hits.snares.length).toBeGreaterThanOrEqual(2);
      expect(hits.hats.length).toBe(8);
      expect(hits.hats.some((h) => h.open === true)).toBe(bar % 2 === 1);
      expect(hits.brushes.length).toBe(0);
      expect(hits.thumps.length).toBe(0);
      expect(hits.shakers.length).toBe(0);
      expect(hits.kicks.some((k) => k.beat === 0)).toBe(true);
      expect(hits.snares.some((s) => s.beat === 1)).toBe(true);
      expect(hits.snares.some((s) => s.beat === 3)).toBe(true);
    }
  });
});

// --- Sunday Drive: bright, boppy open-road theme (AUD-021) -------------------

describe('Sunday Drive boppy bright track', () => {
  const sunday = TRACKS.sunday;
  const loopBars = loopBarsForTrack(sunday);

  test('sunday is a 92 BPM G-major song with a round boppy bass and singable lead', () => {
    expect(sunday.id).toBe('sunday');
    expect(sunday.label).toBe('Sunday Drive');
    expect(sunday.bpm).toBe(92);
    expect(loopBars).toBe(32);
    expect(TRACK_IDS).toContain('sunday');
    expect(TRACKS.sunday).toBe(sunday);
    expect(sunday.description).toContain('92 BPM');
    expect(sunday.label).not.toBe(TRACKS.boogie.label);

    // Bright G major key: every chord tone and melody note sits in G major.
    const gMajor = ALLOWED_PCS.sunday;
    for (const chord of sunday.chords) {
      for (const midi of [...chord.pad, ...chord.arp]) expect(gMajor.has(pitchClass(midi))).toBe(true);
    }

    // Round boppy bass: two or more patterns, bouncy octave/fifth/third steps and a pickup.
    expect(sunday.bassPatterns.length).toBeGreaterThanOrEqual(2);
    const kinds = new Set(sunday.bassPatterns.flat().map((s) => s.kind));
    for (const kind of ['root', 'octave', 'fifth', 'approach']) expect(kinds.has(kind)).toBe(true);
    expect(sunday.style.bass.oscs.some((o) => o.type === 'sine')).toBe(true);
    expect(sunday.style.bass.oscs.some((o) => o.type === 'triangle')).toBe(true);
    expect(sunday.style.bass.filterSweep).toBeNull();
    expect(sunday.style.bass.slapNoise).toBe(0);

    // Singable lead: small steps (at most a fifth inside a bar) and a clear range.
    let notes = 0;
    for (let bar = 0; bar < loopBars; bar++) {
      const row = leadNotesForTrackBar(sunday, bar);
      notes += row.length;
      for (let i = 1; i < row.length; i++) {
        expect(Math.abs(row[i].midi - row[i - 1].midi)).toBeLessThanOrEqual(12);
      }
    }
    expect(notes).toBeGreaterThanOrEqual(96);
    const pitches = new Set<number>();
    for (let bar = 0; bar < loopBars; bar++) {
      for (const note of leadNotesForTrackBar(sunday, bar)) pitches.add(note.midi);
    }
    expect(pitches.size).toBeGreaterThanOrEqual(8);
    const range = Math.max(...pitches) - Math.min(...pitches);
    expect(range).toBeGreaterThanOrEqual(7);
    expect(range).toBeLessThanOrEqual(24);

    // Claps or brushes: soft brushes on every bar and brushes in the fills.
    expect(sunday.style.drums.brush).not.toBeNull();
    for (let bar = 0; bar < loopBars; bar++) {
      const hits = rhythmHitsForTrackBar(sunday, bar);
      expect(hits.brushes.length).toBeGreaterThanOrEqual(2);
      expect(hits.brushes.some((h) => h.accent)).toBe(true);
    }
  });
});

// --- Layer player ------------------------------------------------------------

describe('track-aware layered player', () => {
  for (const id of TRACK_IDS) {
    const track: MusicTrack = TRACKS[id];
    const beatSeconds = beatSecondsForTrack(track);
    const barSeconds = barSecondsForTrack(track);
    const fadeSeconds = 2 * beatSeconds;

    test(`${track.label}: schedules bars at ${track.bpm} BPM with track voices and silent layers quiet`, () => {
      const calm = makePlayer(id, 'calm');
      calm.player.start(0);
      run(calm.ctx, calm.player, 0, barSeconds + 0.1);
      expect(calm.player.isRunning()).toBe(true);
      expect(calm.player.getTrackId()).toBe(id);
      expect(calm.player.getLoopBars()).toBe(loopBarsForTrack(track));
      expect(calm.player.getBarSeconds()).toBeCloseTo(barSeconds, 9);
      const calmBars = barEvents(calm.events);
      expect(calmBars.length).toBe(2);
      expect(calmBars[0].bar).toBe(0);
      expect(calmBars[0].time).toBe(0);
      expect(calmBars[1].bar).toBe(1);
      expect(calmBars[1].time).toBeCloseTo(barSeconds, 9);
      for (let k = 0; k < calmBars.length; k++) {
        const barEvent = calmBars[k];
        expect(barEvent.loopBar).toBe(k % loopBarsForTrack(track));
        expect(barEvent.state).toBe('calm');
        expect(barEvent.targets).toEqual(targetsForTrackBar(track, 'calm', k));
        for (const layer of LAYER_IDS) {
          const on = barEvent.targets[layer] > 0;
          expect(barEvent.layers.includes(layer)).toBe(on);
          if (!on) expect(calm.barNotes[k][layer]).toBe(0);
          else expect(calm.barNotes[k][layer]).toBeGreaterThan(0);
        }
      }
      assertSmoothLayerChanges(calm.player.layers, fadeSeconds);
      assertClickFree(calm.ctx, MUSIC_BUS);

      // Full drive state across a phrase line: every layer joins, and each
      // layer that changes level at the phrase line ramps over two beats.
      const drive = makePlayer(id, 'drive');
      drive.ctx.currentTime = 0;
      drive.player.start(0);
      run(drive.ctx, drive.player, 0, 4 * barSeconds + 0.1);
      const driveBars = barEvents(drive.events);
      expect(driveBars.length).toBe(5);
      for (let k = 1; k < driveBars.length; k++) {
        expect(driveBars[k].time - driveBars[k - 1].time).toBeCloseTo(barSeconds, 9);
      }
      expect(driveBars[1].targets).toEqual(targetsForTrackBar(track, 'drive', 1));
      expect(driveBars[4].targets).toEqual(targetsForTrackBar(track, 'drive', 4));
      for (let k = 0; k < driveBars.length; k++) {
        const barEvent = driveBars[k];
        expect(barEvent.layers).toEqual(expect.arrayContaining([...LAYER_IDS]));
        for (const layer of ['pad', 'bass', 'lead', 'pluck', 'rhythm'] as LayerId[]) {
          expect(drive.barNotes[k][layer]).toBeGreaterThan(0);
        }
        // Bells (or horn stabs) sound only on their motif bars.
        if (bellNotesForTrackBar(track, k).length > 0) expect(drive.barNotes[k].bells).toBeGreaterThan(0);
        else expect(drive.barNotes[k].bells).toBe(0);
      }
      const phraseOne = targetsForTrackBar(track, 'drive', 0);
      const phraseTwo = targetsForTrackBar(track, 'drive', 4);
      const phraseRamps = rampEvents(drive.events).filter((r) => Math.abs(r.time - driveBars[4].time) < 1e-9);
      expect(phraseRamps.length).toBeGreaterThan(0);
      for (const layer of LAYER_IDS) {
        const ramp = phraseRamps.find((r) => r.layer === layer);
        if (phraseOne[layer] === phraseTwo[layer]) {
          expect(ramp).toBeUndefined();
        } else {
          expect(ramp).toBeDefined();
          expect(ramp?.from).toBeCloseTo(phraseOne[layer], 9);
          expect(ramp?.to).toBeCloseTo(phraseTwo[layer], 9);
          expect(ramp?.endTime).toBeCloseTo(driveBars[4].time + fadeSeconds, 9);
        }
      }
      for (const ramp of rampEvents(drive.events)) {
        expect(ramp.endTime - ramp.time).toBeCloseTo(fadeSeconds, 9);
        expect(ramp.from).not.toBe(ramp.to);
      }
      assertSmoothLayerChanges(drive.player.layers, fadeSeconds);
      assertClickFree(drive.ctx, MUSIC_BUS);
    });
  }

  test('each track schedules its own voices: drums, shakers, stabs and the boogie bass', () => {
    // Harbor Shuffle has shaker sources but no kick oscillators.
    const harbor = makePlayer('harbor', 'drive');
    harbor.player.start(0);
    run(harbor.ctx, harbor.player, 0, 0.1, 0.05);
    expect(harbor.ctx.sources.length).toBeGreaterThanOrEqual(8);
    const sourceTargets = new Set(harbor.ctx.sources.map((s) => {
      for (const layer of LAYER_IDS) if (reaches(s, harbor.player.layers[layer])) return layer;
      return 'none';
    }));
    expect(sourceTargets.has('rhythm')).toBe(true);
    expect(sourceTargets.has('lead')).toBe(true); // breath noise
    expect([...sourceTargets].every((t) => t === 'rhythm' || t === 'lead')).toBe(true);

    // Night Freight uses saw pad oscillators and soft brushes/thumps, no hats.
    const night = makePlayer('night', 'drive');
    night.player.start(0);
    run(night.ctx, night.player, 0, 0.1, 0.05);
    expect(night.ctx.oscs.some((o) => o.type === 'sawtooth')).toBe(true);
    expect(night.ctx.oscs.some((o) => o.type === 'sawtooth' && reaches(o, night.player.layers.pad))).toBe(true);

    // Boogie Boulevard: triangle/saw/sine bass, kick + snare + hats, noise slap
    // and stubby sawtooth horn stabs.
    const boogie = makePlayer('boogie', 'drive');
    boogie.player.start(0);
    run(boogie.ctx, boogie.player, 0, barSecondsForTrack(TRACKS.boogie) + 0.1, 0.05);
    const bassOscs = boogie.ctx.oscs.filter((o) => reaches(o, boogie.player.layers.bass));
    expect(new Set(bassOscs.map((o) => o.type))).toEqual(new Set(['triangle', 'sawtooth', 'sine']));
    const bassSources = boogie.ctx.sources.filter((s) => reaches(s, boogie.player.layers.bass));
    expect(bassSources.length).toBeGreaterThan(0); // slap noise clicks
    const rhythmSources = boogie.ctx.sources.filter((s) => reaches(s, boogie.player.layers.rhythm));
    expect(rhythmSources.length).toBeGreaterThanOrEqual(8); // kick click, snare noise, hats
    const bellOscs = boogie.ctx.oscs.filter((o) => reaches(o, boogie.player.layers.bells));
    expect(bellOscs.length).toBeGreaterThan(0);
    expect(bellOscs.every((o) => o.type === 'sawtooth')).toBe(true);
    // Bass filter sweeps: filter frequency schedules from a high start down.
    const bassFilter = boogie.ctx.filters.find((f) => {
      const values = f.frequency.events.filter((e) => e.kind === 'set' || e.kind === 'exp');
      return values.length >= 2 && values[1].value < values[0].value;
    });
    expect(bassFilter).toBeDefined();
    // Glide on slide notes: a bass oscillator frequency ramps up from a tone below.
    const glides = boogie.ctx.oscs.filter((o) => {
      const ev = o.frequency.events;
      const first = ev.find((e) => e.kind === 'set');
      const next = ev.find((e) => e.kind === 'exp');
      return first !== undefined && next !== undefined && next.value > first.value;
    });
    expect(glides.length).toBeGreaterThan(0);
    assertClickFree(boogie.ctx, MUSIC_BUS);
  });

  test('switching track live starts the new track at bar 0 on a fresh stage and keeps state', () => {
    const { ctx, player, events } = makePlayer('capital', 'work');
    player.start(0);
    run(ctx, player, 0, BAR_SECONDS + 0.1);
    const oldLayers = player.layers;
    const oldEventCounts = LAYER_IDS.map((id) => (oldLayers[id].gain as FakeParam).events.length);
    expect(player.getBarsScheduled()).toBe(2);

    const switchAt = ctx.currentTime;
    const gainMark = ctx.gains.length;
    player.setTrack('boogie');
    expect(player.getTrackId()).toBe('boogie');
    expect(player.getBarSeconds()).toBeCloseTo(barSecondsForTrack(TRACKS.boogie), 9);
    expect(player.getLoopBars()).toBe(32);
    expect(player.isRunning()).toBe(true);
    expect(player.layers.pad).not.toBe(oldLayers.pad);
    for (const id of LAYER_IDS) expect(player.layers[id]).not.toBe(oldLayers[id]);
    const trackEvent = trackEvents(events).at(-1);
    expect(trackEvent).toMatchObject({ type: 'track', track: 'boogie', bar: 0, time: switchAt });

    // Old stage fades out smoothly and never receives new events.
    for (const id of LAYER_IDS) {
      const old = oldLayers[id].gain as FakeParam;
      expect(old.events.length).toBe(oldEventCounts[LAYER_IDS.indexOf(id)] + 2);
      expect(old.events.at(-2)).toMatchObject({ kind: 'hold', time: switchAt });
      expect(old.events.at(-1)).toMatchObject({ kind: 'target', value: 0, time: switchAt });
    }
    const silencedEventCounts = LAYER_IDS.map((id) => (oldLayers[id].gain as FakeParam).events.length);

    // Picking the same track again does nothing.
    const trackEventCount = trackEvents(events).length;
    player.setTrack('boogie');
    expect(trackEvents(events).length).toBe(trackEventCount);

    // Run through the switch delay and two boogie bars.
    const boogieBar = barSecondsForTrack(TRACKS.boogie);
    run(ctx, player, switchAt, switchAt + TRACK_SWITCH_DELAY_SECONDS + 2 * boogieBar + 0.1, 0.05);
    const after = barEvents(events).filter((b) => b.time >= switchAt);
    expect(after.length).toBeGreaterThanOrEqual(3);
    expect(after[0].bar).toBe(0);
    expect(after[0].time).toBeCloseTo(switchAt + TRACK_SWITCH_DELAY_SECONDS, 9);
    expect(after[0].state).toBe('work'); // state kept across the switch
    expect(after[0].targets).toEqual(targetsForTrackBar(TRACKS.boogie, 'work', 0));
    expect(after[1].bar).toBe(1);
    expect(after[1].time - after[0].time).toBeCloseTo(boogieBar, 9);
    expect(after[2].time - after[1].time).toBeCloseTo(boogieBar, 9);
    expect(after[0].loopBar).toBe(0);

    // Old stage stayed silent, and every gain created from the switch on is
    // wired to the new stage (never to the old layer gains).
    LAYER_IDS.forEach((id, i) => {
      expect((oldLayers[id].gain as FakeParam).events.length).toBe(silencedEventCounts[i]);
    });
    const oldStage = new Set<unknown>(LAYER_IDS.map((id) => oldLayers[id]));
    for (const gain of ctx.gains.slice(gainMark)) {
      for (const dest of gain.destinations) expect(oldStage.has(dest)).toBe(false);
    }
    assertSmoothLayerChanges(player.layers, 2 * beatSecondsForTrack(TRACKS.boogie));
    assertClickFree(ctx, MUSIC_BUS);
  });

  test('setTrack ignores unknown ids and works while stopped', () => {
    const { ctx, player, events } = makePlayer('capital', 'calm');
    player.setTrack('not-a-track' as MusicTrackId);
    expect(player.getTrackId()).toBe('capital');
    expect(trackEvents(events).length).toBe(0);
    player.setTrack('night');
    expect(player.getTrackId()).toBe('night');
    expect(trackEvents(events).length).toBe(1);
    // Not running: no bar 0 scheduled yet, the next start uses the new track.
    expect(player.isRunning()).toBe(false);
    expect(barEvents(events).length).toBe(0);
    ctx.currentTime = 5;
    player.start(5);
    run(ctx, player, 5, 5 + barSecondsForTrack(TRACKS.night) + 0.1, 0.1);
    const bars = barEvents(events);
    expect(bars.length).toBe(2);
    expect(bars[0].state).toBe('calm');
    expect(bars[0].time).toBe(5);
    expect(bars[1].time - bars[0].time).toBeCloseTo(4, 9); // 60 BPM: 4 s bars
  });
});

// --- Mixer -------------------------------------------------------------------

describe('track-aware music mixer', () => {
  test('uses the track tempo and loop length, keeps gate state, and resets loop bookkeeping on a live switch', () => {
    const ctx = new FakeContext();
    const events: MixerEvent[] = [];
    const mixerBars = (): BarEvent[] => events.filter((e): e is BarEvent => e.type === 'bar');
    const mixer = new MusicMixer({
      ctx,
      destination: MUSIC_BUS,
      noise: 'noise-buffer',
      state: 'work',
      track: 'night',
      muted: true,
      onEvent: (e) => events.push(e),
    });
    expect(mixer.getTrackId()).toBe('night');
    expect(mixer.getState()).toBe('work');
    expect(mixer.isMuted()).toBe(true);

    mixer.start(0);
    expect(mixer.isRunning()).toBe(true);
    expect(mixer.getGateTarget()).toBe(0); // started muted: gate stays shut
    const gate = ctx.gains[0];
    const nightBar = barSecondsForTrack(TRACKS.night);
    expect(nightBar).toBe(4);

    // Run through the whole 32-bar night loop while muted. Bars still schedule.
    run(ctx, mixer, 0, 32 * nightBar + 0.6, 0.5);
    let bars = mixerBars();
    expect(bars.length).toBeGreaterThanOrEqual(33);
    expect(bars[0].time).toBe(0);
    expect(bars[1].time).toBeCloseTo(nightBar, 9);
    expect(bars[32].bar).toBe(32);
    expect(bars[32].loopBar).toBe(0);
    expect(bars[32].time).toBeCloseTo(32 * nightBar, 9);
    expect(mixer.getLastBar()).toBe(32);
    expect(mixer.getLoopBar()).toBe(0);
    expect(mixer.getLoopCount()).toBe(1);
    expect(mixer.getGateTarget()).toBe(0);
    expect(mixer.isAudible()).toBe(false);

    // Unmute: gate fades open, loop position and track stay.
    ctx.currentTime = 32 * nightBar + 0.8;
    mixer.setMuted(false);
    expect(mixer.isAudible()).toBe(true);
    expect(mixer.getGateTarget()).toBe(1);
    expect(gate.gain.events.at(-1)).toMatchObject({ kind: 'target', value: 1 });

    // Live switch to Harbor Shuffle: running and audible stay true, loop resets.
    const switchAt = ctx.currentTime;
    mixer.setTrack('harbor');
    expect(mixer.getTrackId()).toBe('harbor');
    expect(mixer.isRunning()).toBe(true);
    expect(mixer.isAudible()).toBe(true);
    expect(mixer.getGateTarget()).toBe(1);
    expect(mixer.getLastBar()).toBe(-1);
    expect(mixer.getLoopBar()).toBe(0);
    expect(mixer.getLoopCount()).toBe(0);
    expect(mixer.getState()).toBe('work');
    const harborBar = barSecondsForTrack(TRACKS.harbor);
    run(ctx, mixer, switchAt, switchAt + TRACK_SWITCH_DELAY_SECONDS + 2 * harborBar + 0.2, 0.1);
    bars = mixerBars().filter((b) => b.time >= switchAt);
    expect(bars.length).toBeGreaterThanOrEqual(3);
    expect(bars[0].bar).toBe(0);
    expect(bars[0].time).toBeCloseTo(switchAt + TRACK_SWITCH_DELAY_SECONDS, 9);
    expect(bars[1].time - bars[0].time).toBeCloseTo(harborBar, 9);
    expect(bars[2].time - bars[1].time).toBeCloseTo(harborBar, 9);
    expect(bars[0].state).toBe('work');
    expect(bars[0].targets).toEqual(targetsForTrackBar(TRACKS.harbor, 'work', 0));
    expect(mixer.getLastBar()).toBeGreaterThanOrEqual(2);
    expect(mixer.getLoopBar()).toBe(mixer.getLastBar() % 32);
    expect(mixer.getLoopCount()).toBe(0);

    // Same track again is a no-op; unknown track ids are ignored.
    const before = events.length;
    const lastBarBefore = mixer.getLastBar();
    mixer.setTrack('harbor');
    mixer.setTrack('nope' as MusicTrackId);
    expect(events.length).toBe(before);
    expect(mixer.getLastBar()).toBe(lastBarBefore);
    expect(mixer.getTrackId()).toBe('harbor');

    // Switching while muted stays quiet; switching while stopped applies on start.
    mixer.setMuted(true);
    mixer.setTrack('boogie');
    expect(mixer.getTrackId()).toBe('boogie');
    expect(mixer.isMuted()).toBe(true);
    expect(mixer.getGateTarget()).toBe(0);
    mixer.stop();
    expect(mixer.isRunning()).toBe(false);
    mixer.setTrack('capital');
    expect(mixer.getTrackId()).toBe('capital');
    expect(mixer.isRunning()).toBe(false);
    mixer.start(0);
    expect(mixer.getTrackId()).toBe('capital');
    expect(mixer.getBarsScheduled()).toBe(0);
  });

  test('unknown track options fall back to the default track', () => {
    const ctx = new FakeContext();
    const mixer = new MusicMixer({ ctx, destination: MUSIC_BUS, track: 'nope' as MusicTrackId });
    expect(mixer.getTrackId()).toBe('capital');
    expect(mixer.getState()).toBe('calm');
  });
});

// --- Music engine ------------------------------------------------------------

describe('music engine track selection', () => {
  test('plays the chosen track, switches live, follows track keys in stingers and preserves gates', async () => {
    // Other audio tests replace the music module with a fake; a fresh import
    // with its own query guarantees the real MusicEngine here.
    const realMusic = (await import('../../src/audio/music.ts?realmusic')) as typeof import('../../src/audio/music');
    const g = globalThis as unknown as {
      window?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval };
    };
    const previousWindow = g.window;
    if (!g.window) g.window = { setInterval, clearInterval };
    let engine: MusicEngineInstance | null = null;
    try {
      const ctx = new FakeContext();
      const bus = ctx.createGain();
      engine = new realMusic.MusicEngine();
      expect(engine.getTrackId()).toBe('capital');
      engine.setTrack('nope' as MusicTrackId);
      expect(engine.getTrackId()).toBe('capital');

      // Pick a track before attach: the saved choice is used from the start.
      engine.setTrack('harbor');
      expect(engine.getTrackId()).toBe('harbor');
      engine.attach(ctx as unknown as AudioContext, bus as unknown as AudioNode);
      const mixer = engine.getMixer();
      if (!mixer) throw new Error('mixer was not attached');
      expect(mixer.getTrackId()).toBe('harbor');

      engine.start();
      const tick = (engine as unknown as { tick: () => void }).tick.bind(engine);
      ctx.currentTime = 0;
      tick();
      const harborBar = barSecondsForTrack(TRACKS.harbor);
      expect(mixer.getBarsScheduled()).toBe(1);
      expect(mixer.getNextBarTime()).toBeCloseTo(0.15 + harborBar, 9);
      expect(engine.getLayerGains()).toEqual({ ...targetsForTrackBar(TRACKS.harbor, 'calm', 0) });

      // Reward stinger follows Harbor Shuffle's D major: D5 F#5 A5 D6.
      const beforeHarborStinger = ctx.oscs.length;
      engine.playStinger('first');
      const harborStinger = ctx.oscs.slice(beforeHarborStinger);
      expect(harborStinger.length).toBe(15);
      const harborFreqs = harborStinger.map((o) => o.frequency.value);
      expect(harborFreqs.some((f) => Math.abs(f - mtof(74)) < 0.01)).toBe(true);
      expect(harborFreqs.some((f) => Math.abs(f - mtof(86)) < 0.01)).toBe(true);
      expect(harborFreqs.some((f) => Math.abs(f - mtof(72)) < 0.01)).toBe(false);

      // Live switch while running: gates, state and pause stay, track restarts.
      ctx.currentTime = 1.0;
      engine.setPaused(true);
      engine.setMuted(true);
      engine.setTrack('boogie');
      expect(engine.getTrackId()).toBe('boogie');
      expect(mixer.getTrackId()).toBe('boogie');
      expect(mixer.isMuted()).toBe(true);
      expect(mixer.getGateTarget()).toBe(0);
      const boogieBar = barSecondsForTrack(TRACKS.boogie);
      tick();
      expect(mixer.getLastBar()).toBe(0);
      expect(mixer.getNextBarTime()).toBeCloseTo(1.0 + TRACK_SWITCH_DELAY_SECONDS + boogieBar, 9);
      expect(engine.getLayerGains()).toEqual({ ...targetsForTrackBar(TRACKS.boogie, 'calm', 0) });

      // Boogie payback stinger: A minor 7 run [A4 C5 E5 G5], chord A C E G A
      // plus top E6 -> 4*3 + 5*3 + 3 = 30 oscillators.
      const beforeBoogieStinger = ctx.oscs.length;
      engine.playStinger('payback');
      const boogieStinger = ctx.oscs.slice(beforeBoogieStinger);
      expect(boogieStinger.length).toBe(30);
      const boogieFreqs = boogieStinger.map((o) => o.frequency.value);
      expect(boogieFreqs.some((f) => Math.abs(f - mtof(69)) < 0.01)).toBe(true);
      expect(boogieFreqs.some((f) => Math.abs(f - mtof(84)) < 0.01)).toBe(true);
      expect(boogieFreqs.some((f) => Math.abs(f - mtof(88)) < 0.01)).toBe(true);

      // Invalid track ids are ignored, live switches keep the loop playing.
      engine.setTrack('jazz' as MusicTrackId);
      expect(engine.getTrackId()).toBe('boogie');
      engine.setPaused(false);
      engine.setMuted(false);
      ctx.currentTime = 5.0;
      engine.setTrack('night');
      expect(mixer.getTrackId()).toBe('night');
      tick();
      expect(mixer.getNextBarTime()).toBeCloseTo(5.0 + TRACK_SWITCH_DELAY_SECONDS + barSecondsForTrack(TRACKS.night), 9);
      expect(mixer.isMuted()).toBe(false);
      expect(mixer.getGateTarget()).toBe(1);
      engine.stop();
    } finally {
      engine?.stop();
      if (previousWindow === undefined) delete g.window;
      else g.window = previousWindow;
    }
  });
});

// --- Audio settings persistence ----------------------------------------------

function mockStorage(): { store: Map<string, string>; storage: Storage } {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
  return { store, storage };
}

describe('music track persistence', () => {
  test('saves the chosen track beside the sound settings, drops the default, and migrates old saves', () => {
    const { store, storage } = mockStorage();
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      const engine = new AudioEngine();
      expect(engine.getMusicTrack()).toBe('capital');
      expect(store.has('tycoon3d.sound.v1')).toBe(false);

      // Default track is omitted, so a plain volume change keeps three keys.
      engine.setMusicVolume(0.3);
      engine.setSfxVolume(0.45);
      expect(JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}')).toEqual({
        muted: false,
        music: 0.3,
        sfx: 0.45,
      });

      // Picking a new track saves it without changing the three-key settings shape.
      engine.setMusicTrack('boogie');
      expect(engine.getMusicTrack()).toBe('boogie');
      expect(engine.getSettings()).toEqual({ muted: false, music: 0.3, sfx: 0.45 });
      expect(JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}')).toEqual({
        muted: false,
        music: 0.3,
        sfx: 0.45,
        track: 'boogie',
      });
      const reloaded = new AudioEngine();
      expect(reloaded.getMusicTrack()).toBe('boogie');
      expect(reloaded.getSettings()).toEqual({ muted: false, music: 0.3, sfx: 0.45 });

      // Other options combine with the track and all reload together.
      engine.setPreset('musicFocus');
      engine.setAmbienceVolume(0.25);
      const all = new AudioEngine();
      expect(all.getMusicTrack()).toBe('boogie');
      expect(all.getPreset()).toBe('musicFocus');
      expect(all.getAmbienceVolume()).toBeCloseTo(0.25, 9);

      // Returning to the default track drops the key again.
      all.setMusicTrack('capital');
      const saved = JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}') as Record<string, unknown>;
      expect(saved).toEqual({ muted: false, music: 0.3, sfx: 0.45, preset: 'musicFocus', ambience: 0.25 });
      expect(Object.keys(saved).sort()).toEqual(['ambience', 'music', 'muted', 'preset', 'sfx']);

      // Invalid ids are ignored.
      all.setMusicTrack('jazz' as MusicTrackId);
      expect(all.getMusicTrack()).toBe('capital');

      // Old three-key saves load the default track.
      store.set('tycoon3d.sound.v1', JSON.stringify({ muted: true, music: 0.5, sfx: 0.6 }));
      const old = new AudioEngine();
      expect(old.getMusicTrack()).toBe('capital');
      expect(old.isMuted()).toBe(true);
      expect(old.getPreset()).toBe('balanced');
      expect(old.getAmbienceVolume()).toBeCloseTo(0.8, 9);

      // A save from a newer version with an unknown track falls back safely.
      store.set(
        'tycoon3d.sound.v1',
        JSON.stringify({ muted: false, music: 0.5, sfx: 0.6, track: 'orchestra' }),
      );
      const future = new AudioEngine();
      expect(future.getMusicTrack()).toBe('capital');
      expect(future.getSettings()).toEqual({ muted: false, music: 0.5, sfx: 0.6 });
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });
});

// --- Sound panel wiring (source guard) ---------------------------------------

describe('sound panel track picker wiring', () => {
  test('adds a Music track select with track labels, blurb, live switch and saved restore', () => {
    const raw = read('../../src/audio/installAudio.ts');
    const src = stripComments(raw);

    // A select in the Sound popover lists every track by its label.
    expect(src).toContain("trackSelect.id = 'sound-track';");
    expect(src).toContain("trackLabel.textContent = 'Music track';");
    expect(src).toMatch(/for \(const id of TRACK_IDS\)\s*\{/);
    expect(src).toContain('opt.value = id;');
    expect(src).toContain('opt.textContent = TRACKS[id].label;');
    expect(src).toContain('trackSelect.append(opt);');
    expect(src).toContain('trackBlurb.className = \'sound-note sound-track-blurb\';');
    expect(src).toMatch(/panel\.append\(trackRow\);/);

    // Sync keeps the select and blurb in step with the engine.
    expect(src).toMatch(/const trackId = engine\.getMusicTrack\(\);/);
    expect(src).toContain('trackSelect.value = trackId;');
    expect(src).toContain('trackBlurb.textContent = TRACKS[resolveTrackId(trackId)].description;');

    // Changing the select saves the track, switches the live music and clicks.
    expect(src).toMatch(
      /trackSelect\.addEventListener\('change',\s*\(\)\s*=>\s*\{\s*engine\.setMusicTrack\(trackSelect\.value as MusicTrackId\);\s*applyMusicTrack\(engine\.getMusicTrack\(\)\);\s*engine\.play\('uiClick'\);\s*\}\);/,
    );

    // Context creation applies the saved track before attach, and the existing
    // AUD-013 gates stay in their original order.
    expect(src).toMatch(/applyMusicTrack\(engine\.getMusicTrack\(\)\);\s*music\.setMuted\(engine\.isMuted\(\)\);\s*music\.setHidden\(hidden\);\s*music\.attach\(ctx, musicBus\);/);
    expect(src).toMatch(/const target = music as unknown as \{ setTrack\?: \(next: MusicTrackId\) => void \};\s*target\.setTrack\?\.\(track\);/);
    expect(src).not.toMatch(/music\.stop\(\)/);
  });
});

// --- Purity and every-track persistence ---------------------------------------

describe('music track purity', () => {
  test('note helpers return fresh data, so callers never change the shared track data', () => {
    for (const id of TRACK_IDS) {
      const track = TRACKS[id];
      const snapshot = JSON.stringify({
        chords: track.chords,
        melody: track.melody,
        bass: track.bassPatterns,
        pluck: track.pluckPatterns,
        bell: track.bell,
        rhythm: track.rhythm,
        arrangement: track.arrangement,
      });
      const bass = bassNotesForTrackBar(track, 0);
      if (bass.length > 0) {
        bass[0].midi += 24;
        bass[0].velocity = -1;
        bass[0].beats = 99;
      }
      const lead = leadNotesForTrackBar(track, 0);
      if (lead.length > 0) {
        lead[0].midi += 24;
        lead[0].velocity = -1;
        lead[0].beats = 99;
      }
      for (let bar = 0; bar < loopBarsForTrack(track); bar++) {
        const plucks = pluckNotesForTrackBar(track, bar);
        for (const note of plucks) {
          note.midi += 24;
          note.beats = 99;
        }
        const bells = bellNotesForTrackBar(track, bar);
        for (const note of bells) {
          note.midi += 24;
          note.beats = 99;
        }
      }
      for (const state of MUSIC_STATES) {
        for (let bar = 0; bar < loopBarsForTrack(track); bar++) {
          const targets = targetsForTrackBar(track, state, bar);
          targets.pad = -5;
          targets.bass = 99;
        }
      }
      for (let bar = 0; bar < loopBarsForTrack(track); bar++) {
        const hits = rhythmHitsForTrackBar(track, bar);
        for (const hit of [...hits.brushes, ...hits.thumps, ...hits.kicks, ...hits.snares, ...hits.hats, ...hits.shakers]) {
          hit.velocity = -1;
          hit.beat = 99;
        }
      }
      expect(
        JSON.stringify({
          chords: track.chords,
          melody: track.melody,
          bass: track.bassPatterns,
          pluck: track.pluckPatterns,
          bell: track.bell,
          rhythm: track.rhythm,
          arrangement: track.arrangement,
        }),
      ).toBe(snapshot);
    }
  });

  test('track data modules stay pure: no sim imports and no Web Audio, DOM, timers or random calls', () => {
    const tracksSrc = stripComments(read('../../src/audio/musicTracks.ts'));
    expect(tracksSrc).not.toMatch(/\bimport\s/);
    expect(tracksSrc).not.toMatch(/\b(AudioContext|window|document|localStorage|Math\.random|Date\.now|setTimeout|setInterval)\b/);

    const themeSrc = stripComments(read('../../src/audio/musicTheme.ts'));
    expect(themeSrc).not.toMatch(/from '\.\.\/(sim|render|ui|app|data)\//);
    expect(themeSrc).not.toMatch(/\b(AudioContext|window|document|localStorage|Math\.random|Date\.now|setTimeout|setInterval)\b/);
    // The legacy facade imports only the track data module.
    const imports = [...themeSrc.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect([...new Set(imports)]).toEqual(['./musicTracks']);

    // The track-aware player, mixer and engine never touch simulation state.
    for (const file of ['musicLayers.ts', 'musicMixer.ts', 'music.ts']) {
      const src = stripComments(read(`../../src/audio/${file}`));
      expect(src).not.toMatch(/from '\.\.\/(sim|render|ui|app|data)\//);
    }
  });

  test('every track choice saves and reloads, and the default stays out of the JSON', () => {
    const { store, storage } = mockStorage();
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      for (const id of TRACK_IDS) {
        store.clear();
        const engine = new AudioEngine();
        engine.setMusicVolume(0.4);
        engine.setMusicTrack(id);
        const saved = JSON.parse(store.get('tycoon3d.sound.v1') ?? '{}') as Record<string, unknown>;
        expect(engine.getMusicTrack()).toBe(id);
        if (id === DEFAULT_TRACK_ID) {
          expect('track' in saved).toBe(false);
          expect(saved).toEqual({ muted: false, music: 0.4, sfx: 0.8 });
        } else {
          expect(saved.track).toBe(id);
          expect(saved.music).toBe(0.4);
        }
        const reloaded = new AudioEngine();
        expect(reloaded.getMusicTrack()).toBe(id);
        expect(reloaded.getSettings().music).toBeCloseTo(0.4, 9);
      }
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });
});

// --- Performance feel in the player -------------------------------------------

const FEEL_SEED = MUSIC_FEEL_SEED;
const r6 = (value: number): number => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
};

function expectedStart(
  t0: number,
  feel: TrackFeel,
  beat: number,
  layer: LayerId,
  beatSeconds: number,
  loopBar: number,
): number {
  return Math.max(
    t0,
    t0 + (beat + swingDelayBeats(feel, beat)) * beatSeconds + humanTimingSeconds(feel, layer, FEEL_SEED, loopBar, beat),
  );
}

function startsIn(ctx: FakeContext, layerGain: unknown, from: number, to: number): number[] {
  const found = new Set<number>();
  const voices: Array<FakeOsc | FakeSource> = [...ctx.oscs, ...ctx.sources];
  for (const voice of voices) {
    if (voice.startedAt === null || !reaches(voice, layerGain)) continue;
    const t = r6(voice.startedAt);
    if (t >= from - 1e-6 && t < to - 1e-6) found.add(t);
  }
  return [...found].sort((a, b) => a - b);
}

function expectedRhythmStarts(
  track: MusicTrack,
  feel: TrackFeel,
  loopBar: number,
  t0: number,
  beatSeconds: number,
): number[] {
  const hits = rhythmHitsForTrackBar(track, loopBar);
  const beats = [
    ...hits.brushes.map((hit) => hit.beat),
    ...hits.thumps.map((hit) => hit.beat),
    ...hits.kicks.map((hit) => hit.beat),
    ...hits.snares.map((hit) => hit.beat),
    ...hits.hats.map((hit) => hit.beat),
    ...hits.shakers.map((hit) => hit.beat),
    ...phraseFill(feel, loopBar, track.barBeats, FEEL_SEED).map((hit) => hit.beat),
  ];
  return [...new Set(beats.map((beat) => r6(expectedStart(t0, feel, beat, 'rhythm', beatSeconds, loopBar))))].sort(
    (a, b) => a - b,
  );
}

describe('track-aware performance feel', () => {
  test('the player uses the feel profile of the selected track', () => {
    const { player } = makePlayer('capital', 'calm');
    expect(player.getFeel()).toBe(TRACK_FEELS.capital);
    for (const id of TRACK_IDS) expect(makePlayer(id).player.getFeel()).toBe(TRACK_FEELS[id]);
    player.setTrack('night');
    expect(player.getFeel()).toBe(TRACK_FEELS.night);
    player.setTrack('nope' as MusicTrackId);
    expect(player.getFeel()).toBe(TRACK_FEELS.night);
    player.setTrack('boogie');
    expect(player.getFeel()).toBe(TRACK_FEELS.boogie);
  });

  test('bass and lead start times, lead velocities and note lengths follow the feel engine', () => {
    for (const id of TRACK_IDS) {
      const track = TRACKS[id];
      const feel = TRACK_FEELS[id];
      const beatSeconds = beatSecondsForTrack(track);
      const barSeconds = barSecondsForTrack(track);
      const { ctx, player } = makePlayer(id, 'drive');
      player.start(0);
      run(ctx, player, 0, barSeconds + 0.1, 0.1);

      // Bass: every note starts at its swung, humanized time with shaped length.
      const bass = bassNotesForTrackBar(track, 0);
      const bassExpected = [
        ...new Set(bass.map((note) => r6(expectedStart(0, feel, note.beat, 'bass', beatSeconds, 0)))),
      ].sort((a, b) => a - b);
      expect(startsIn(ctx, player.layers.bass, 0, barSeconds)).toEqual(bassExpected);

      // Lead: authored notes plus the ornaments from the feel engine.
      const lead = leadNotesForTrackBar(track, 0);
      const ornaments = ornamentsForBar(feel, lead, {
        seed: FEEL_SEED,
        bar: 0,
        barBeats: track.barBeats,
        pool: chordForTrackBar(track, 0).arp,
      });
      const leadExpected = [
        ...new Set([
          ...lead.map((note) => r6(expectedStart(0, feel, note.beat, 'lead', beatSeconds, 0))),
          ...ornaments.map((o) => r6(expectedStart(0, feel, o.beat, 'lead', beatSeconds, 0))),
        ]),
      ].sort((a, b) => a - b);
      expect(startsIn(ctx, player.layers.lead, 0, barSeconds)).toEqual(leadExpected);

      // Lead envelope peaks equal style.level * shaped velocity for every note and ornament.
      // Lead sustain envelopes have two exponential ramps; breath noise envelopes have one.
      const leadPeaks = ctx.gains
        .filter((g) => g.destinations.includes(player.layers.lead) && g.gain.events.length >= 5)
        .map((g) => g.gain.events.find((e) => e.kind === 'linear'))
        .filter((e): e is { kind: 'linear'; value: number; time: number } => e !== undefined && e.time < barSeconds)
        .map((e) => e.value)
        .sort((a, b) => a - b);
      const expectedPeaks = [
        ...lead.map((note) => shapeVelocity(feel, 'lead', note.velocity, FEEL_SEED, 0, note.beat)),
        ...ornaments.map((o) => shapeVelocity(feel, 'lead', o.velocity, FEEL_SEED, 0, o.beat)),
      ]
        .map((velocity) => track.style.lead.level * velocity)
        .sort((a, b) => a - b);
      expect(leadPeaks.length).toBe(expectedPeaks.length);
      for (let i = 0; i < leadPeaks.length; i += 1) expect(leadPeaks[i]).toBeCloseTo(expectedPeaks[i], 9);

      // Lead lengths follow shapeNoteLength: the longest note ends earlier than written.
      const longestLead = [...lead].sort((a, b) => b.beats - a.beats)[0];
      const shapedLeadBeats = shapeNoteLength(feel, 'lead', longestLead.beats, FEEL_SEED, 0, longestLead.beat);
      const whenLead = expectedStart(0, feel, longestLead.beat, 'lead', beatSeconds, 0);
      const attack = track.style.lead.attack;
      const durLead = shapedLeadBeats * beatSeconds;
      const endLead = Math.max(whenLead + Math.max(attack + 0.05, durLead * 0.9), whenLead + durLead) + track.style.lead.release;
      const rawDur = longestLead.beats * beatSeconds;
      const rawEndLead =
        Math.max(whenLead + Math.max(attack + 0.05, rawDur * 0.9), whenLead + rawDur) + track.style.lead.release;
      const leadOscs = ctx.oscs.filter(
        (osc) => reaches(osc, player.layers.lead) && osc.startedAt !== null && Math.abs(osc.startedAt - whenLead) < 1e-6,
      );
      expect(leadOscs.length).toBeGreaterThan(0);
      for (const osc of leadOscs) expect(osc.stoppedAt as number).toBeCloseTo(endLead + 0.04, 9);
      expect(endLead).toBeLessThan(rawEndLead - 1e-4);

      // Bass lengths follow shapeNoteLength: at least one voice stops at the shaped end.
      const longestBass = [...bass].sort((a, b) => b.beats - a.beats)[0];
      const shapedBassBeats = shapeNoteLength(feel, 'bass', longestBass.beats, FEEL_SEED, 0, longestBass.beat);
      const whenBass = expectedStart(0, feel, longestBass.beat, 'bass', beatSeconds, 0);
      const bassDur = Math.max(0.06, shapedBassBeats * beatSeconds);
      const bassHold = Math.max(0.02, bassDur * track.style.bass.decayFraction);
      const bassEnd = whenBass + Math.max(track.style.bass.attack + bassHold + 0.07, bassDur);
      const rawBassDur = Math.max(0.06, longestBass.beats * beatSeconds);
      const rawBassHold = Math.max(0.02, rawBassDur * track.style.bass.decayFraction);
      const rawBassEnd = whenBass + Math.max(track.style.bass.attack + rawBassHold + 0.07, rawBassDur);
      const bassOscs = ctx.oscs.filter(
        (osc) => reaches(osc, player.layers.bass) && osc.startedAt !== null && Math.abs(osc.startedAt - whenBass) < 1e-6,
      );
      expect(bassOscs.some((osc) => Math.abs((osc.stoppedAt as number) - (bassEnd + 0.03)) < 1e-6)).toBe(true);
      expect(bassEnd).toBeLessThan(rawBassEnd - 1e-4);

      // Human movement: at least one voice starts off the half-beat grid, and every
      // voice stays inside the bar plus the feel bounds.
      const allStarts = [...bassExpected, ...leadExpected];
      const halfBeat = beatSeconds * 0.5;
      expect(allStarts.some((t) => Math.abs(t - Math.round(t / halfBeat) * halfBeat) > 1e-4)).toBe(true);
      const maxStart =
        (track.barBeats + FEEL_BOUNDS.maxSwingDelayBeats) * beatSeconds +
        FEEL_BOUNDS.maxJitterSeconds +
        FEEL_BOUNDS.maxLaidBackSeconds +
        1e-9;
      for (const t of allStarts) {
        expect(Number.isFinite(t)).toBe(true);
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThanOrEqual(maxStart);
      }
      assertClickFree(ctx, MUSIC_BUS);
      assertSmoothLayerChanges(player.layers, 2 * beatSeconds);
    }
  });

  test('drum hits follow the rhythm feel and phrase fills join on phrase-end bars only', () => {
    for (const id of TRACK_IDS) {
      const track = TRACKS[id];
      const feel = TRACK_FEELS[id];
      const beatSeconds = beatSecondsForTrack(track);
      const barSeconds = barSecondsForTrack(track);
      const fillBar = feel.fill.everyBars - 1;
      const { ctx, player } = makePlayer(id, 'drive');
      player.start(0);
      run(ctx, player, 0, (fillBar + 1) * barSeconds + 0.1, 0.1);

      // Bar 0 is not a phrase-end bar: only the written hits play.
      expect(phraseFill(feel, 0, track.barBeats, FEEL_SEED)).toEqual([]);
      expect(startsIn(ctx, player.layers.rhythm, 0, barSeconds)).toEqual(expectedRhythmStarts(track, feel, 0, 0, beatSeconds));

      // The phrase-end bar adds every fill hit on top of the written hits.
      const fillStart = fillBar * barSeconds;
      const fills = phraseFill(feel, fillBar, track.barBeats, FEEL_SEED);
      expect(fills.length).toBe(feel.fill.maxHits);
      const fillActual = startsIn(ctx, player.layers.rhythm, fillStart, fillStart + barSeconds);
      expect(fillActual).toEqual(expectedRhythmStarts(track, feel, fillBar, fillStart, beatSeconds));
      for (const hit of fills) {
        expect(fillActual).toContain(r6(expectedStart(fillStart, feel, hit.beat, 'rhythm', beatSeconds, fillBar)));
      }
      assertClickFree(ctx, MUSIC_BUS);
    }
  });

  test('lead ornaments play as extra short voices on their bars', () => {
    for (const id of TRACK_IDS) {
      const track = TRACKS[id];
      const feel = TRACK_FEELS[id];
      const beatSeconds = beatSecondsForTrack(track);
      const barSeconds = barSecondsForTrack(track);
      let targetBar = -1;
      let targetOrnaments: ReturnType<typeof ornamentsForBar> = [];
      for (let bar = 0; bar < loopBarsForTrack(track); bar += 1) {
        const lead = leadNotesForTrackBar(track, bar);
        const ornaments = ornamentsForBar(feel, lead, {
          seed: FEEL_SEED,
          bar,
          barBeats: track.barBeats,
          pool: chordForTrackBar(track, bar).arp,
        });
        if (ornaments.length > 0) {
          targetBar = bar;
          targetOrnaments = ornaments;
          break;
        }
      }
      expect(targetBar).toBeGreaterThanOrEqual(0);
      expect(targetOrnaments.length).toBeGreaterThan(0);

      const { ctx, player } = makePlayer(id, 'drive');
      player.start(0);
      run(ctx, player, 0, (targetBar + 1) * barSeconds + 0.1, 0.2);
      const barStart = targetBar * barSeconds;
      const lead = leadNotesForTrackBar(track, targetBar);
      const expected = [
        ...new Set([
          ...lead.map((note) => r6(expectedStart(barStart, feel, note.beat, 'lead', beatSeconds, targetBar))),
          ...targetOrnaments.map((o) => r6(expectedStart(barStart, feel, o.beat, 'lead', beatSeconds, targetBar))),
        ]),
      ].sort((a, b) => a - b);
      const actual = startsIn(ctx, player.layers.lead, barStart, barStart + barSeconds);
      expect(actual).toEqual(expected);
      for (const ornament of targetOrnaments) {
        const when = expectedStart(barStart, feel, ornament.beat, 'lead', beatSeconds, targetBar);
        expect(actual).toContain(r6(when));
        const oscs = ctx.oscs.filter(
          (osc) => reaches(osc, player.layers.lead) && osc.startedAt !== null && Math.abs(osc.startedAt - when) < 1e-6,
        );
        expect(oscs.length).toBeGreaterThan(0);
        // Ornament notes are short: they stop long before a full beat has passed.
        for (const osc of oscs) expect((osc.stoppedAt as number) - (osc.startedAt as number)).toBeLessThan(beatSeconds);
      }
      assertClickFree(ctx, MUSIC_BUS);
    }
  });

  test('the 16-bar loop repeats with the same performance and notes never start before the bar line', () => {
    const track = TRACKS.capital;
    const barSeconds = barSecondsForTrack(track);
    const { ctx, player, events } = makePlayer('capital', 'drive');
    player.start(0);
    run(ctx, player, 0, 32 * barSeconds + 0.1, 0.2);
    const bars = barEvents(events);
    expect(bars.length).toBeGreaterThanOrEqual(33);
    for (let k = 1; k < bars.length; k += 1) expect(bars[k].time - bars[k - 1].time).toBeCloseTo(barSeconds, 9);

    const offsets: number[][] = Array.from({ length: 32 }, () => []);
    for (const voice of [...ctx.oscs, ...ctx.sources] as Array<FakeOsc | FakeSource>) {
      if (voice.startedAt === null) continue;
      const t = voice.startedAt;
      expect(Number.isFinite(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(-1e-9);
      if (t >= 32 * barSeconds - 1e-6) continue; // bar 32 was only pre-scheduled by the lookahead
      const k = Math.min(31, Math.max(0, Math.floor((t + 1e-6) / barSeconds)));
      expect(t).toBeGreaterThanOrEqual(k * barSeconds - 1e-6);
      offsets[k].push(r6(t - k * barSeconds));
    }
    for (let k = 0; k < 16; k += 1) {
      offsets[k].sort((a, b) => a - b);
      offsets[k + 16].sort((a, b) => a - b);
      expect(offsets[k].length).toBeGreaterThan(0);
      // The second pass performs exactly like the first: same times, swings, ornaments and fills.
      expect(offsets[k + 16]).toEqual(offsets[k]);
    }
    assertClickFree(ctx, MUSIC_BUS);
  });
});

// --- Song form: hooks, rests, call-and-response and section fills (AUD-020) ---

const rhythmSignature = (notes: readonly { beat: number; beats: number }[]): string =>
  notes.map((note) => `${note.beat}:${note.beats}`).join(',');

describe('song form: hooks, rests, call-and-response and section fills', () => {
  for (const id of TRACK_IDS) {
    const track = TRACKS[id];
    const loopBars = loopBarsForTrack(track);
    const barSeconds = barSecondsForTrack(track);

    test(`${track.label}: sections cover the loop with at least A and B and fills at every section end`, () => {
      const sections = songSectionsForTrack(track);
      expect(sections.length).toBeGreaterThanOrEqual(2);
      expect(sections.some((s) => s.id.startsWith('A'))).toBe(true);
      expect(sections.some((s) => s.id.startsWith('B'))).toBe(true);
      expect(new Set(sections.map((s) => s.id)).size).toBe(sections.length);
      let cursor = 0;
      for (const section of sections) {
        expect(section.startBar).toBe(cursor);
        expect(section.bars).toBeGreaterThanOrEqual(4);
        expect(section.label.length).toBeGreaterThan(2);
        cursor += section.bars;
        const endBar = section.startBar + section.bars - 1;
        expect(isSectionEndBar(track, endBar)).toBe(true);
        expect(isSectionEndBar(track, endBar + 1)).toBe(false);
        expect(sectionForTrackBar(track, endBar)).toBe(section);
        const hasHook = track.song.hookBars.some((bar) => bar >= section.startBar && bar < section.startBar + section.bars);
        expect(hasHook).toBe(section.hookBars.length > 0);
        // A performance fill lands on every section end bar.
        const fill = phraseFill(TRACK_FEELS[id], endBar, track.barBeats, MUSIC_FEEL_SEED);
        expect(fill.length).toBeGreaterThan(0);
        expect(isSectionEndBar(track, endBar + loopBars)).toBe(true);
      }
      expect(cursor).toBe(loopBars);
      expect(sectionForTrackBar(track, loopBars)).toBe(sections[0]);
      expect(sectionForTrackBar(track, loopBars + 3)).toBe(sections[0]);
      expect(sections.length).toBe(loopBars === 16 ? 2 : 4);
    });

    test(`${track.label}: hook bars share one rhythm; the hook repeats and develops with new pitches`, () => {
      const hookBars = track.song.hookBars;
      expect(hookBars.length).toBeGreaterThanOrEqual(4);
      for (const bar of hookBars) expect(isHookBar(track, bar)).toBe(true);
      expect(isHookBar(track, 2)).toBe(false);
      expect(isHookBar(track, 4)).toBe(false);

      const statement = [leadNotesForTrackBar(track, 0), leadNotesForTrackBar(track, 1)];
      const statementRhythm = statement.map(rhythmSignature);
      for (const row of statement) expect(row.length).toBeGreaterThan(0);
      for (const bar of hookBars) {
        const row = leadNotesForTrackBar(track, bar);
        expect(rhythmSignature(row)).toBe(statementRhythm[bar % 2]);
      }

      // Developed hook bars keep the rhythm but change the pitches.
      const developedBars = loopBars === 16 ? [8, 9] : [18, 19];
      for (const bar of developedBars) {
        expect(leadNotesForTrackBar(track, bar).map((n) => n.midi)).not.toEqual(statement[bar % 2].map((n) => n.midi));
      }
      if (loopBars === 32) {
        // The longer songs restate the hook exactly on bars 16-17 before developing it.
        for (const bar of [16, 17]) {
          expect(leadNotesForTrackBar(track, bar)).toEqual(statement[bar - 16]);
        }
      }
    });

    test(`${track.label}: response bars rest the lead while plucks or bells answer`, () => {
      let responses = 0;
      for (let bar = 0; bar < loopBars; bar++) {
        if (!isResponseBar(track, bar)) continue;
        responses++;
        const lead = leadNotesForTrackBar(track, bar);
        expect(lead.length).toBeGreaterThan(0);
        // The call stops early: at least 1.75 beats of rest before the bar line.
        expect(trailingLeadRestBeats(track, bar)).toBeGreaterThanOrEqual(1.75);
        const leadEnd = Math.max(...lead.map((n) => n.beat + n.beats));
        expect(leadEnd).toBeLessThanOrEqual(track.barBeats - 1.75);
        // Plucks or bells answer inside the rest window.
        const plucks = pluckNotesForTrackBar(track, bar).filter((n) => n.beat >= leadEnd - 1e-9);
        const bells = bellNotesForTrackBar(track, bar).filter((n) => n.beat >= leadEnd - 1e-9);
        expect(plucks.length + bells.length).toBeGreaterThan(0);
        expect(sectionForTrackBar(track, bar).responseBars).toContain(bar);
      }
      expect(responses).toBe(loopBars === 16 ? 4 : 7);
      for (const bar of [0, 1, 2]) expect(isResponseBar(track, bar)).toBe(false);
    });

    test(`${track.label}: songs vary between sections; all six layers and four states work across the songs`, () => {
      const sections = songSectionsForTrack(track);
      const sectionRows = (section: { startBar: number; bars: number }): string =>
        Array.from({ length: section.bars }, (_, i) => JSON.stringify(leadNotesForTrackBar(track, section.startBar + i))).join('|');
      expect(new Set(sections.map(sectionRows)).size).toBeGreaterThanOrEqual(2);
      if (loopBars === 32) {
        const a = sections.find((s) => s.id === 'A');
        const a2 = sections.find((s) => s.id === 'A2');
        const b = sections.find((s) => s.id === 'B');
        const b2 = sections.find((s) => s.id === 'B2');
        expect(a && a2 && b && b2).toBeTruthy();
        expect(sectionRows(a2 as (typeof sections)[number])).not.toBe(sectionRows(a as (typeof sections)[number]));
        expect(sectionRows(b2 as (typeof sections)[number])).not.toBe(sectionRows(b as (typeof sections)[number]));
        // The second half of the arrangement carries a lift on every state except alert.
        for (const state of MUSIC_STATES) {
          const phrases = track.arrangement[state];
          expect(phrases.length).toBe(8);
          if (state !== 'alert') {
            const first = phrases.slice(0, 4).map((m) => LAYER_IDS.map((l) => m[l]).join(','));
            const second = phrases.slice(4).map((m) => LAYER_IDS.map((l) => m[l]).join(','));
            expect(second).not.toEqual(first);
          }
        }
      }
      expect(LAYER_IDS.length).toBe(6);
      expect(MUSIC_STATES).toEqual(['calm', 'work', 'drive', 'alert']);
      for (const state of MUSIC_STATES) {
        const used = new Set<LayerId>();
        for (let bar = 0; bar < loopBars; bar++) {
          const mix = targetsForTrackBar(track, state, bar);
          expect(mix.pad).toBeGreaterThan(0);
          expect(mix.bass).toBeGreaterThan(0);
          for (const layer of LAYER_IDS) {
            expect(mix[layer]).toBeGreaterThanOrEqual(0);
            expect(mix[layer]).toBeLessThanOrEqual(1);
            if (mix[layer] > 0) used.add(layer);
          }
          if (state === 'alert') {
            expect(mix.pluck).toBe(0);
            expect(mix.rhythm).toBe(0);
            expect(mix.bells).toBe(0);
          }
        }
        expect(used.has('pad')).toBe(true);
        expect(used.has('bass')).toBe(true);
        if (state === 'drive') expect(used.size).toBe(6);
      }

      // The player carries the longer song across its loop seam without a gap.
      const { ctx, player, events } = makePlayer(id, 'drive');
      player.start(0);
      run(ctx, player, 0, loopBars * barSeconds + 1.0, 0.5);
      const bars = barEvents(events);
      const seam = bars.find((b) => b.bar === loopBars);
      expect(seam).toBeDefined();
      expect(seam?.loopBar).toBe(0);
      expect(seam?.time).toBeCloseTo(loopBars * barSeconds, 9);
      expect(seam?.targets).toEqual(targetsForTrackBar(track, 'drive', loopBars));
      expect(bars.some((b) => b.bar === loopBars - 1 && b.loopBar === loopBars - 1)).toBe(true);
      assertClickFree(ctx, MUSIC_BUS);
    });
  }

  test('old saved track ids still load from storage', () => {
    const { storage } = mockStorage();
    const previous = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      for (const id of TRACK_IDS) {
        storage.setItem('tycoon3d.sound.v1', JSON.stringify({ muted: false, music: 0.5, sfx: 0.7, track: id }));
        const engine = new AudioEngine();
        expect(engine.getMusicTrack()).toBe(id);
        expect(engine.getSettings()).toEqual({ muted: false, music: 0.5, sfx: 0.7 });
        expect(isTrackId(id)).toBe(true);
      }
      // Saves written before the tracks existed have no track key and load Capital Morning.
      storage.setItem('tycoon3d.sound.v1', JSON.stringify({ muted: true, music: 0.2, sfx: 0.3 }));
      const legacy = new AudioEngine();
      expect(legacy.getMusicTrack()).toBe('capital');
      expect(legacy.isMuted()).toBe(true);
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    }
  });
});
