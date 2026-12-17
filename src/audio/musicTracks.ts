// Music tracks for Tycoon 3D. Every track is plain data plus pure helpers, so
// the layer player, the mixer, the engine and the tests share one source of
// truth. The default track is the original C-major theme (72 BPM); the other
// tracks change the key, tempo, harmony, melody, arrangement and instruments.
//
// Layers keep their names across tracks, but their voices change with the
// track style: pad, bass, lead, pluck, rhythm and bells (bells become horn
// stabs on Boogie Boulevard, for example).

export type MusicStateName = 'calm' | 'work' | 'drive' | 'alert';
export type LayerId = 'pad' | 'bass' | 'lead' | 'pluck' | 'rhythm' | 'bells';
export type MusicTrackId = 'capital' | 'harbor' | 'night' | 'boogie' | 'sunday';
export type BassStepKind =
  | 'root'
  | 'octave'
  | 'fifth'
  | 'approach'
  | 'third'
  | 'seventh'
  | 'chromatic'
  | 'below'
  | 'slide'
  | 'ghost';

export const MUSIC_STATES: readonly MusicStateName[] = ['calm', 'work', 'drive', 'alert'];
export const LAYER_IDS: readonly LayerId[] = ['pad', 'bass', 'lead', 'pluck', 'rhythm', 'bells'];

export const DEFAULT_TRACK_ID: MusicTrackId = 'capital';
export const TRACK_IDS: readonly MusicTrackId[] = ['capital', 'harbor', 'night', 'boogie', 'sunday'];

// --- Shared note data shapes -----------------------------------------------

export interface ChordDef {
  name: string;
  // Bass root (MIDI). C2 = 36.
  bass: number;
  // Warm pad voicing and the chord-tone pool for plucks and bells.
  pad: readonly number[];
  arp: readonly number[];
  // Chord quality, used by the 'third' and 'seventh' bass steps.
  minor?: boolean;
  seventh?: number;
  // Optional second half of the bar (sus4 -> 7 resolution, or a two-chord bar).
  splitAtBeat?: number;
  padAfter?: readonly number[];
  bassAfter?: number;
  arpAfter?: readonly number[];
}

export interface BarSegment {
  atBeat: number;
  beats: number;
  pad: readonly number[];
  arp: readonly number[];
  bass: number;
}

export interface BassStep {
  beat: number;
  kind: BassStepKind;
  beats: number;
  velocity: number;
}

export interface BassNote {
  beat: number;
  midi: number;
  beats: number;
  velocity: number;
  kind: BassStepKind;
}

export interface LeadNote {
  beat: number;
  midi: number;
  beats: number;
  velocity: number;
}

export interface PluckNote {
  beat: number;
  midi: number;
  beats: number;
  velocity: number;
  pan: number;
}

export interface BellNote {
  beat: number;
  midi: number;
  beats: number;
  velocity: number;
}

export interface BellStep {
  beat: number;
  idx: number;
  beats: number;
  velocity: number;
}

export interface BrushHit {
  beat: number;
  accent: boolean;
  velocity: number;
}

export interface ThumpHit {
  beat: number;
  velocity: number;
}

export interface DrumHit {
  beat: number;
  velocity: number;
  open?: boolean;
}

export type MixLevels = Record<LayerId, number>;

// --- Track rhythm and voice styles -----------------------------------------

export interface DrumStep {
  beat: number;
  velocity: number;
  accent?: boolean;
  open?: boolean;
}

export interface RhythmDef {
  // Each list holds one-bar patterns that alternate bar by bar.
  brushes?: readonly (readonly DrumStep[])[];
  thumps?: readonly (readonly DrumStep[])[];
  kicks?: readonly (readonly DrumStep[])[];
  snares?: readonly (readonly DrumStep[])[];
  hats?: readonly (readonly DrumStep[])[];
  shakers?: readonly (readonly DrumStep[])[];
}

export interface BarRhythm {
  brushes: BrushHit[];
  thumps: ThumpHit[];
  kicks: DrumHit[];
  snares: DrumHit[];
  hats: DrumHit[];
  shakers: DrumHit[];
}

export interface PadStyle {
  wave: OscillatorType;
  detune: readonly number[];
  cutoff: number;
  q: number;
  attack: number;
  release: number;
  chordLevel: number;
  oscLevel: number;
}

export interface BassOsc {
  type: OscillatorType;
  gain: number;
}

export interface BassStyle {
  oscs: readonly BassOsc[];
  cutoff: number;
  cutoffOctave: number;
  cutoffApproach: number;
  q: number;
  attack: number;
  // Share of the note length held before the amplitude decays.
  decayFraction: number;
  level: number;
  popLevel: number;
  popKinds: readonly BassStepKind[];
  popWave: OscillatorType;
  // Slide steps glide up a tone into the octave pop.
  glide: boolean;
  // Filter sweep from cutoff * filterSweep down to cutoff; null keeps it flat.
  filterSweep: number | null;
  filterSweepSeconds: number;
  // Short noise transient mixed into every bass note; 0 keeps it clean.
  slapNoise: number;
}

export interface LeadVoice {
  type: OscillatorType;
  ratio: number;
  gain: number;
}

export interface LeadStyle {
  voices: readonly LeadVoice[];
  cutoff: number;
  q: number;
  attack: number;
  sustain: number;
  release: number;
  level: number;
  // Breath noise mixed into each note onset; 0 keeps it pure.
  breath: number;
}

export interface PluckStyle {
  wave: OscillatorType;
  harmonicWave: OscillatorType;
  harmonicRatio: number;
  harmonicDecay: number;
  harmonicLevel: number;
  decay: number;
  attack: number;
  level: number;
  filterCutoff?: number;
  filterQ?: number;
}

export interface BellPartial {
  ratio: number;
  amp: number;
  // Fraction of the note decay used by this partial.
  decay: number;
}

export interface BellStyle {
  wave: OscillatorType;
  partials: readonly BellPartial[];
  level: number;
  minDecay: number;
}

export interface BrushStyle {
  accentLevel: number;
  lightLevel: number;
  accentFreq: number;
  lightFreq: number;
  accentDecay: number;
  lightDecay: number;
  q: number;
}

export interface ThumpStyle {
  level: number;
  startHz: number;
  endHz: number;
  decay: number;
}

export interface KickStyle {
  level: number;
  startHz: number;
  endHz: number;
  decay: number;
  click: number;
}

export interface SnareStyle {
  noiseLevel: number;
  noiseFreq: number;
  noiseQ: number;
  noiseDecay: number;
  toneLevel: number;
  toneHz: number;
  toneDecay: number;
}

export interface HatStyle {
  level: number;
  openLevel: number;
  freq: number;
  decay: number;
  openDecay: number;
}

export interface ShakerStyle {
  level: number;
  freq: number;
  q: number;
  attack: number;
  decay: number;
}

export interface DrumStyles {
  brush: BrushStyle | null;
  thump: ThumpStyle | null;
  kick: KickStyle | null;
  snare: SnareStyle | null;
  hat: HatStyle | null;
  shaker: ShakerStyle | null;
}

export interface TrackStyle {
  pad: PadStyle;
  bass: BassStyle;
  lead: LeadStyle;
  pluck: PluckStyle;
  bell: BellStyle;
  drums: DrumStyles;
}

export interface StingerDef {
  run: readonly number[];
  bell: number;
  chord: readonly number[];
  sparkle: number;
}

export interface TrackBellDef {
  // Bar positions inside a phrase (0..phraseBars-1) that answer the lead.
  bars: readonly number[];
  motif: readonly BellStep[];
  octave: number;
  lastBarShift: number;
}

// One section of a song (A, B, A', B'...). Bars are absolute loop bar indexes.
export interface SongSection {
  readonly id: string;
  readonly label: string;
  readonly startBar: number;
  readonly bars: number;
  // Bars in this section that state, repeat or develop the hook.
  readonly hookBars: readonly number[];
  // Bars where the lead stops early and plucks or bells answer.
  readonly responseBars: readonly number[];
}

// Song form: sections plus the hook bars. Hook bars all share the same rhythm;
// the first pair states the hook, later bars repeat or develop it.
export interface SongForm {
  readonly hookBars: readonly number[];
  readonly sections: readonly SongSection[];
}

export interface MusicTrack {
  id: MusicTrackId;
  label: string;
  description: string;
  bpm: number;
  barBeats: number;
  phraseBars: number;
  phrasesPerLoop: number;
  chords: readonly ChordDef[];
  bassPatterns: readonly (readonly BassStep[])[];
  melody: readonly (readonly LeadNote[])[];
  pluckPatterns: readonly (readonly number[])[];
  pluckIndexPatterns: readonly (readonly number[])[];
  bell: TrackBellDef;
  rhythm: RhythmDef;
  arrangement: Record<MusicStateName, readonly MixLevels[]>;
  song: SongForm;
  style: TrackStyle;
  stinger: StingerDef;
}

type NoteTuple = readonly [beat: number, midi: number, beats: number, velocity: number];

function leadRows(rows: readonly (readonly NoteTuple[])[]): readonly (readonly LeadNote[])[] {
  return rows.map((row) => row.map(([beat, midi, beats, velocity]) => ({ beat, midi, beats, velocity })));
}

function steps(stepsIn: readonly (readonly [beat: number, velocity: number])[]): readonly DrumStep[] {
  return stepsIn.map(([beat, velocity]) => ({ beat, velocity }));
}

// --- Song form helpers -------------------------------------------------------
// Lead rows are shaped into songs: response bars keep the call short and leave
// a rest for plucks and bells, and developed bars keep the rhythm while chord
// tones move the tune (hook returns use the same rhythm as the hook statement).

const RESPONSE_REST_BEATS = 2;

function restLeadRow(row: readonly LeadNote[], cutoff = RESPONSE_REST_BEATS): LeadNote[] {
  const kept = row
    .filter((note) => note.beat < cutoff - 1e-9)
    .map((note) => ({ ...note, beats: Math.max(0.05, Math.min(note.beats, cutoff - note.beat)) }));
  if (kept.length > 0) return kept;
  const first = row[0];
  if (!first) return [];
  return [{ ...first, beats: Math.min(first.beats, cutoff) }];
}

// Same rhythm, chord-realised pitches kept inside the track's key. With liftLast
// the final note steps to the next chord tone so a developed hook never repeats
// the statement verbatim.
function developLeadRow(
  row: readonly LeadNote[],
  pool: readonly number[],
  liftLast = false,
  allowedPcs?: ReadonlySet<number>,
): LeadNote[] {
  const tones = [...new Set(pool.filter((tone) => tone >= 57 && tone <= 84 && (!allowedPcs || allowedPcs.has(((tone % 12) + 12) % 12))))].sort(
    (a, b) => a - b,
  );
  if (tones.length === 0 || row.length === 0) return row.map((note) => ({ ...note }));
  const snap = (midi: number): number => {
    let best = tones[0];
    for (const tone of tones) {
      const d = Math.abs(tone - midi);
      const bd = Math.abs(best - midi);
      if (d < bd || (d === bd && tone > best)) best = tone;
    }
    return best;
  };
  const out = row.map((note) => ({ ...note, midi: snap(note.midi) }));
  if (liftLast) {
    const last = out[out.length - 1];
    const index = tones.indexOf(last.midi);
    last.midi = tones[(index + 1) % tones.length] ?? last.midi;
  }
  return out;
}

// Build a song melody from a 16-bar base melody and the full song chords.
// - 16-bar songs keep two 8-bar sections (A, B); the hook returns developed on bars 8-9.
// - 32-bar songs use A (0-7), B (8-15), A' (16-23) and B' (24-31): A' restates the
//   hook on bars 16-17 and develops it on bars 18-19; B' opens with a call and rest.
function buildSongMelody(
  base: readonly (readonly LeadNote[])[],
  chords: readonly ChordDef[],
  responseBars: readonly number[],
): readonly (readonly LeadNote[])[] {
  const loopBars = chords.length;
  const isResponse = (bar: number): boolean => responseBars.includes(bar);
  const clean = (row: readonly LeadNote[]): LeadNote[] => row.map((note) => ({ ...note }));
  const allowedPcs = new Set<number>();
  for (const row of base) {
    for (const note of row) allowedPcs.add(((note.midi % 12) + 12) % 12);
  }
  const rows: LeadNote[][] = [];

  if (loopBars === 16) {
    for (let bar = 0; bar < 16; bar += 1) {
      const row = clean(base[bar]);
      rows.push(isResponse(bar) ? restLeadRow(row) : row);
    }
    rows[8] = developLeadRow(base[0], chords[8].arp, true, allowedPcs);
    rows[9] = developLeadRow(base[1], chords[9].arp, true, allowedPcs);
    return rows;
  }

  for (let bar = 0; bar < 16; bar += 1) {
    const row = clean(base[bar]);
    rows.push(isResponse(bar) ? restLeadRow(row) : row);
  }
  for (let bar = 16; bar < 24; bar += 1) {
    const src = bar - 16;
    let row: LeadNote[];
    if (src === 0 || src === 1) row = clean(base[src]);
    else if (src === 2 || src === 3) row = developLeadRow(base[src - 2], chords[bar].arp, true, allowedPcs);
    else row = developLeadRow(base[src], chords[bar].arp, src === 7, allowedPcs);
    rows.push(isResponse(bar) ? restLeadRow(row) : row);
  }
  for (let bar = 24; bar < 32; bar += 1) {
    const src = bar - 24;
    const sourceRow = base[8 + src];
    let row: LeadNote[];
    if (src === 0 || src === 1) row = restLeadRow(clean(sourceRow));
    else row = developLeadRow(sourceRow, chords[bar].arp, src === 7, allowedPcs);
    rows.push(isResponse(bar) ? restLeadRow(row) : row);
  }
  return rows;
}

// A 32-bar song repeats the four-phrase arrangement with a small lift in the
// second half, so songs grow without changing the bed or the alert hush.
function doubledArrangement(base: Record<MusicStateName, readonly MixLevels[]>): Record<MusicStateName, readonly MixLevels[]> {
  const out = {} as Record<MusicStateName, readonly MixLevels[]>;
  for (const state of MUSIC_STATES) {
    const first = base[state];
    const second = first.map((mix) => {
      const copy: MixLevels = { ...mix };
      if (state !== 'alert') {
        for (const id of LAYER_IDS) {
          if (copy[id] > 0) copy[id] = Math.min(1, Math.round((copy[id] + 0.05) * 100) / 100);
        }
      }
      return copy;
    });
    out[state] = [...first.map((mix) => ({ ...mix })), ...second];
  }
  return out;
}

function songFor(hookBars: readonly number[], sections: readonly SongSection[]): SongForm {
  return { hookBars, sections };
}

// --- Capital Morning: the original theme ------------------------------------
// 72 BPM, C major, 16 bars in four 4-bar phrases. Slow and calm, with warm
// pads, a boppy bass, a soft melody, marimba plucks, brushes and bells.

const CAPITAL_CHORDS: readonly ChordDef[] = [
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'Am7', bass: 45, pad: [57, 60, 64, 67], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  {
    name: 'G7sus4-G7',
    bass: 43,
    pad: [55, 60, 62, 67],
    arp: [55, 60, 62, 67, 72, 74, 79],
    splitAtBeat: 2,
    padAfter: [55, 59, 62, 65],
    arpAfter: [55, 59, 62, 65, 71, 74, 77],
  },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'Em7', bass: 40, pad: [52, 55, 59, 62], arp: [52, 55, 59, 62, 64, 67, 71, 74] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'G6', bass: 43, pad: [55, 59, 62, 64], arp: [55, 59, 62, 64, 67, 71, 74, 76] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'Em7', bass: 40, pad: [52, 55, 59, 62], arp: [52, 55, 59, 62, 64, 67, 71, 74] },
  { name: 'Dm7', bass: 38, pad: [50, 53, 57, 60], arp: [50, 53, 57, 60, 62, 65, 69, 72] },
  { name: 'G7', bass: 43, pad: [55, 59, 62, 65], arp: [55, 59, 62, 65, 67, 71, 74, 77] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'Am7', bass: 45, pad: [57, 60, 64, 67], arp: [57, 60, 64, 67, 69, 72, 76] },
  {
    name: 'Dm7-G7',
    bass: 38,
    pad: [50, 53, 57, 60],
    arp: [50, 53, 57, 60, 62, 65, 69, 72],
    splitAtBeat: 2,
    bassAfter: 43,
    padAfter: [55, 59, 62, 65],
    arpAfter: [55, 59, 62, 65, 67, 71, 74, 77],
  },
  { name: 'Cmaj9', bass: 36, pad: [48, 55, 59, 64, 74], arp: [60, 62, 64, 67, 71, 74, 76, 79] },
];

const CAPITAL_BASS: readonly (readonly BassStep[])[] = [
  [
    { beat: 0, kind: 'root', beats: 0.55, velocity: 1 },
    { beat: 0.5, kind: 'octave', beats: 0.22, velocity: 0.72 },
    { beat: 1.5, kind: 'root', beats: 0.28, velocity: 0.78 },
    { beat: 2, kind: 'root', beats: 0.5, velocity: 0.94 },
    { beat: 2.5, kind: 'octave', beats: 0.22, velocity: 0.7 },
    { beat: 3.5, kind: 'approach', beats: 0.3, velocity: 0.78 },
  ],
  [
    { beat: 0, kind: 'root', beats: 0.5, velocity: 1 },
    { beat: 0.5, kind: 'octave', beats: 0.22, velocity: 0.7 },
    { beat: 1, kind: 'fifth', beats: 0.3, velocity: 0.76 },
    { beat: 1.75, kind: 'root', beats: 0.25, velocity: 0.8 },
    { beat: 2, kind: 'root', beats: 0.45, velocity: 0.94 },
    { beat: 2.5, kind: 'octave', beats: 0.22, velocity: 0.7 },
    { beat: 3, kind: 'fifth', beats: 0.25, velocity: 0.72 },
    { beat: 3.5, kind: 'approach', beats: 0.3, velocity: 0.8 },
  ],
];

const CAPITAL_MELODY = leadRows([
  // Phrase 1: Cmaj7 Am7 Fmaj7 G7sus4-G7
  [[0, 64, 1, 0.9], [1, 67, 0.5, 0.75], [1.5, 71, 0.5, 0.8], [2, 69, 0.75, 0.82], [2.75, 67, 1.1, 0.85]],
  [[0, 64, 1, 0.85], [1, 60, 0.5, 0.72], [1.5, 62, 0.5, 0.75], [2, 64, 1.8, 0.88]],
  [[0, 65, 1, 0.88], [1, 69, 0.75, 0.8], [1.75, 72, 0.75, 0.85], [2.5, 71, 0.5, 0.78], [3, 69, 0.95, 0.82]],
  [[0, 67, 1.25, 0.88], [1.25, 62, 0.75, 0.76], [2, 71, 0.5, 0.8], [2.5, 72, 0.5, 0.82], [3, 67, 0.95, 0.82]],
  // Phrase 2: Cmaj7 Em7 Fmaj7 G6
  [[0, 64, 0.75, 0.88], [0.75, 67, 0.75, 0.8], [1.5, 71, 0.5, 0.82], [2, 72, 0.5, 0.86], [2.5, 71, 0.5, 0.8], [3, 67, 0.95, 0.84]],
  [[0, 67, 1, 0.88], [1, 71, 0.5, 0.8], [1.5, 74, 0.5, 0.85], [2, 71, 0.75, 0.8], [2.75, 67, 1.1, 0.84]],
  [[0, 69, 1, 0.88], [1, 72, 0.5, 0.82], [1.5, 76, 0.5, 0.86], [2, 74, 0.5, 0.8], [2.5, 72, 0.5, 0.8], [3, 69, 0.95, 0.84]],
  [[0, 67, 1.25, 0.88], [1.25, 71, 0.5, 0.8], [1.75, 74, 0.75, 0.85], [2.5, 76, 0.5, 0.84], [3, 74, 0.95, 0.82]],
  // Phrase 3: Fmaj7 Em7 Dm7 G7
  [[0, 72, 1, 0.9], [1, 69, 0.5, 0.78], [1.5, 72, 0.5, 0.82], [2, 74, 0.75, 0.85], [2.75, 72, 1.1, 0.84]],
  [[0, 71, 1.25, 0.88], [1.25, 67, 0.5, 0.78], [1.75, 71, 0.5, 0.8], [2.25, 74, 0.5, 0.84], [2.75, 76, 0.5, 0.86], [3.25, 74, 0.7, 0.8]],
  [[0, 69, 1, 0.88], [1, 65, 0.5, 0.76], [1.5, 69, 0.5, 0.8], [2, 72, 0.75, 0.85], [2.75, 69, 1.1, 0.82]],
  [[0, 67, 1, 0.88], [1, 71, 0.5, 0.8], [1.5, 74, 0.75, 0.86], [2.25, 77, 0.5, 0.84], [2.75, 74, 0.5, 0.8], [3.25, 71, 0.7, 0.78]],
  // Phrase 4: Cmaj7 Am7 Dm7-G7 Cmaj9
  [[0, 72, 0.75, 0.9], [0.75, 76, 0.75, 0.86], [1.5, 74, 0.5, 0.8], [2, 71, 0.5, 0.8], [2.5, 67, 0.5, 0.8], [3, 64, 0.95, 0.82]],
  [[0, 69, 1, 0.88], [1, 72, 0.5, 0.8], [1.5, 76, 0.5, 0.85], [2, 74, 0.5, 0.8], [2.5, 72, 0.5, 0.8], [3, 69, 0.95, 0.82]],
  [[0, 65, 0.75, 0.86], [0.75, 69, 0.75, 0.8], [1.5, 72, 0.5, 0.82], [2, 74, 0.5, 0.84], [2.5, 71, 0.5, 0.8], [3, 69, 0.5, 0.78], [3.5, 67, 0.45, 0.76]],
  [[0, 64, 1, 0.86], [1, 67, 0.75, 0.8], [1.75, 71, 0.5, 0.84], [2.25, 74, 0.6, 0.85], [2.85, 72, 1.1, 0.86]],
]);

const CAPITAL_PLUCK_PATTERNS: readonly (readonly number[])[] = [
  [1, 0, 1, 1, 0, 1, 0, 1],
  [1, 0, 0, 1, 0, 1, 1, 0],
  [1, 1, 0, 1, 0, 0, 1, 0],
  [1, 0, 1, 0, 1, 0, 1, 1],
];
const CAPITAL_PLUCK_INDEX_PATTERNS: readonly (readonly number[])[] = [
  [2, 3, 4, 3, 5, 4, 3, 2],
  [2, 2, 3, 4, 3, 5, 4, 3],
  [3, 2, 4, 3, 5, 4, 3, 2],
  [2, 3, 5, 4, 3, 4, 5, 3],
];

const CAPITAL_RESPONSE_BARS: readonly number[] = [3, 7, 11, 15];
const CAPITAL_SONG_MELODY = buildSongMelody(CAPITAL_MELODY, CAPITAL_CHORDS, CAPITAL_RESPONSE_BARS);
const CAPITAL_SONG: SongForm = songFor([0, 1, 8, 9], [
  { id: 'A', label: 'A · Main theme', startBar: 0, bars: 8, hookBars: [0, 1], responseBars: [3, 7] },
  { id: 'B', label: 'B · Lifted answer', startBar: 8, bars: 8, hookBars: [8, 9], responseBars: [11, 15] },
]);

const CAPITAL_ARRANGEMENT: Record<MusicStateName, readonly MixLevels[]> = {
  calm: [
    { pad: 1, bass: 0.55, lead: 0.85, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 1, bass: 0.7, lead: 0.9, pluck: 0, rhythm: 0, bells: 0.35 },
    { pad: 1, bass: 0.6, lead: 0, pluck: 0.5, rhythm: 0, bells: 0.25 },
    { pad: 1, bass: 0.7, lead: 0.85, pluck: 0.35, rhythm: 0, bells: 0.4 },
  ],
  work: [
    { pad: 0.95, bass: 0.85, lead: 0.8, pluck: 0.55, rhythm: 0.35, bells: 0 },
    { pad: 0.95, bass: 0.9, lead: 0.85, pluck: 0.7, rhythm: 0.45, bells: 0.35 },
    { pad: 0.95, bass: 0.85, lead: 0.55, pluck: 0.75, rhythm: 0.45, bells: 0.3 },
    { pad: 0.95, bass: 0.9, lead: 0.85, pluck: 0.65, rhythm: 0.4, bells: 0.45 },
  ],
  drive: [
    { pad: 0.9, bass: 1, lead: 0.95, pluck: 0.75, rhythm: 0.85, bells: 0.4 },
    { pad: 0.9, bass: 1, lead: 1, pluck: 0.85, rhythm: 0.9, bells: 0.55 },
    { pad: 0.9, bass: 1, lead: 0, pluck: 0.95, rhythm: 0.9, bells: 0.75 },
    { pad: 0.9, bass: 1, lead: 1, pluck: 0.8, rhythm: 0.95, bells: 0.6 },
  ],
  alert: [
    { pad: 0.9, bass: 0.45, lead: 0.35, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.9, bass: 0.45, lead: 0.3, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.9, bass: 0.4, lead: 0.35, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.9, bass: 0.45, lead: 0.3, pluck: 0, rhythm: 0, bells: 0 },
  ],
};

const CAPITAL_BRUSH_EVEN: readonly DrumStep[] = [
  { beat: 0, velocity: 0.55, accent: false },
  { beat: 0.5, velocity: 0.95, accent: true },
  { beat: 1, velocity: 0.55, accent: false },
  { beat: 1.5, velocity: 0.95, accent: true },
  { beat: 2, velocity: 0.55, accent: false },
  { beat: 2.5, velocity: 0.95, accent: true },
  { beat: 3, velocity: 0.55, accent: false },
  { beat: 3.5, velocity: 0.95, accent: true },
];
const CAPITAL_BRUSH_ODD: readonly DrumStep[] = CAPITAL_BRUSH_EVEN.map((step) => ({
  beat: step.beat,
  velocity: step.accent ? 0.95 : 0.6,
  accent: step.accent,
}));

const CAPITAL_TRACK: MusicTrack = {
  id: 'capital',
  label: 'Capital Morning',
  description: 'Slow, warm marimba and bells in C major. The original theme (72 BPM).',
  bpm: 72,
  barBeats: 4,
  phraseBars: 4,
  phrasesPerLoop: 4,
  chords: CAPITAL_CHORDS,
  bassPatterns: CAPITAL_BASS,
  melody: CAPITAL_SONG_MELODY,
  pluckPatterns: CAPITAL_PLUCK_PATTERNS,
  pluckIndexPatterns: CAPITAL_PLUCK_INDEX_PATTERNS,
  bell: {
    bars: [1, 3],
    motif: [
      { beat: 1.5, idx: 0, beats: 1.25, velocity: 0.8 },
      { beat: 2.5, idx: 2, beats: 1.0, velocity: 0.62 },
      { beat: 3.5, idx: 1, beats: 1.0, velocity: 0.55 },
    ],
    octave: 12,
    lastBarShift: 1,
  },
  rhythm: {
    brushes: [CAPITAL_BRUSH_EVEN, CAPITAL_BRUSH_ODD],
    thumps: [
      [{ beat: 0, velocity: 1 }, { beat: 2, velocity: 0.82 }, { beat: 3.5, velocity: 0.42 }],
      [{ beat: 0, velocity: 1 }, { beat: 2, velocity: 0.82 }, { beat: 3.5, velocity: 0.48 }],
    ],
  },
  arrangement: CAPITAL_ARRANGEMENT,
  song: CAPITAL_SONG,
  style: {
    pad: {
      wave: 'triangle',
      detune: [-6, 5],
      cutoff: 1150,
      q: 0.4,
      attack: 0.85,
      release: 1.6,
      chordLevel: 0.12,
      oscLevel: 0.18,
    },
    bass: {
      oscs: [
        { type: 'triangle', gain: 0.68 },
        { type: 'sine', gain: 0.38 },
      ],
      cutoff: 360,
      cutoffOctave: 540,
      cutoffApproach: 460,
      q: 0.6,
      attack: 0.012,
      decayFraction: 0.35,
      level: 0.16,
      popLevel: 0.034,
      popKinds: ['octave', 'approach'],
      popWave: 'sine',
      glide: false,
      filterSweep: null,
      filterSweepSeconds: 0.08,
      slapNoise: 0,
    },
    lead: {
      voices: [
        { type: 'sine', ratio: 1, gain: 0.72 },
        { type: 'triangle', ratio: 1, gain: 0.3 },
        { type: 'sine', ratio: 2, gain: 0.14 },
        { type: 'sine', ratio: 4, gain: 0.144 },
      ],
      cutoff: 2200,
      q: 0.4,
      attack: 0.018,
      sustain: 0.55,
      release: 0.35,
      level: 0.125,
      breath: 0,
    },
    pluck: {
      wave: 'sine',
      harmonicWave: 'sine',
      harmonicRatio: 4,
      harmonicDecay: 0.09,
      harmonicLevel: 0.022,
      decay: 0.5,
      attack: 0.005,
      level: 0.095,
    },
    bell: {
      wave: 'sine',
      level: 0.05,
      minDecay: 0.9,
      partials: [
        { ratio: 1, amp: 1, decay: 1 },
        { ratio: 2.01, amp: 0.28, decay: 0.55 },
        { ratio: 2.76, amp: 0.1, decay: 0.34 },
      ],
    },
    drums: {
      brush: {
        accentLevel: 0.05,
        lightLevel: 0.028,
        accentFreq: 4400,
        lightFreq: 3600,
        accentDecay: 0.065,
        lightDecay: 0.045,
        q: 0.7,
      },
      thump: { level: 0.105, startHz: 92, endHz: 54, decay: 0.17 },
      kick: null,
      snare: null,
      hat: null,
      shaker: null,
    },
  },
  stinger: { run: [72, 76, 79, 84], bell: 84, chord: [72, 76, 79, 84], sparkle: 88 },
};

// --- Harbor Shuffle: sunny D-major port tune --------------------------------
// 88 BPM, D major, 16 bars. Kalimba plucks, a breathy flute-like lead, soft
// round bass and island shakers with a tresillo thump.

const HARBOR_CHORDS: readonly ChordDef[] = [
  // Phrase 1: Dmaj9 Bm7 Gmaj7 Asus4-A
  { name: 'Dmaj9', bass: 38, pad: [50, 57, 61, 66], arp: [62, 66, 69, 73, 74, 78, 81] },
  { name: 'Bm7', bass: 47, pad: [47, 54, 57, 62], arp: [59, 62, 66, 69, 71, 74, 78] },
  { name: 'Gmaj7', bass: 43, pad: [55, 59, 62, 66], arp: [59, 62, 66, 67, 71, 74, 78] },
  {
    name: 'Asus4-A',
    bass: 45,
    pad: [57, 62, 64, 69],
    arp: [62, 64, 69, 74, 76, 81, 85],
    splitAtBeat: 2,
    padAfter: [57, 61, 64, 66],
    arpAfter: [61, 64, 66, 69, 73, 76, 78],
  },
  // Phrase 2: Dmaj9 Bm7 Gmaj7 A6
  { name: 'Dmaj9', bass: 38, pad: [50, 57, 61, 66], arp: [62, 66, 69, 73, 74, 78, 81] },
  { name: 'Bm7', bass: 47, pad: [47, 54, 57, 62], arp: [59, 62, 66, 69, 71, 74, 78] },
  { name: 'Gmaj7', bass: 43, pad: [55, 59, 62, 66], arp: [59, 62, 66, 67, 71, 74, 78] },
  { name: 'A6', bass: 45, pad: [57, 61, 64, 66], arp: [61, 64, 66, 69, 73, 76, 78] },
  // Phrase 3: Gmaj7 Bm7 Em7 A6
  { name: 'Gmaj7', bass: 43, pad: [55, 59, 62, 66], arp: [59, 62, 66, 67, 71, 74, 78] },
  { name: 'Bm7', bass: 47, pad: [47, 54, 57, 62], arp: [59, 62, 66, 69, 71, 74, 78] },
  { name: 'Em7', bass: 40, pad: [52, 55, 59, 62], arp: [59, 62, 64, 67, 71, 74, 76] },
  { name: 'A6', bass: 45, pad: [57, 61, 64, 66], arp: [61, 64, 66, 69, 73, 76, 78] },
  // Phrase 4: Dmaj9 Bm7 Em7-A6 D6/9
  { name: 'Dmaj9', bass: 38, pad: [50, 57, 61, 66], arp: [62, 66, 69, 73, 74, 78, 81] },
  { name: 'Bm7', bass: 47, pad: [47, 54, 57, 62], arp: [59, 62, 66, 69, 71, 74, 78] },
  {
    name: 'Em7-A6',
    bass: 40,
    pad: [52, 55, 59, 62],
    arp: [59, 62, 64, 67, 71, 74, 76],
    splitAtBeat: 2,
    bassAfter: 45,
    padAfter: [57, 61, 64, 66],
    arpAfter: [61, 64, 66, 69, 73, 76, 78],
  },
  { name: 'D6/9', bass: 38, pad: [50, 57, 64, 66], arp: [62, 64, 66, 69, 71, 74, 78] },
];

const HARBOR_BASS: readonly (readonly BassStep[])[] = [
  [
    { beat: 0, kind: 'root', beats: 0.7, velocity: 1 },
    { beat: 1.5, kind: 'fifth', beats: 0.35, velocity: 0.72 },
    { beat: 2, kind: 'root', beats: 0.5, velocity: 0.9 },
    { beat: 3, kind: 'octave', beats: 0.3, velocity: 0.74 },
    { beat: 3.5, kind: 'approach', beats: 0.3, velocity: 0.78 },
  ],
  [
    { beat: 0, kind: 'root', beats: 0.9, velocity: 1 },
    { beat: 0.5, kind: 'octave', beats: 0.22, velocity: 0.66 },
    { beat: 1.5, kind: 'root', beats: 0.35, velocity: 0.72 },
    { beat: 2.5, kind: 'fifth', beats: 0.3, velocity: 0.72 },
    { beat: 3.5, kind: 'approach', beats: 0.3, velocity: 0.82 },
  ],
];

const HARBOR_MELODY = leadRows([
  // Phrase 1
  [[0, 66, 1, 0.88], [1, 69, 0.5, 0.76], [1.5, 74, 0.75, 0.84], [2.25, 73, 0.5, 0.78], [2.75, 69, 1.1, 0.82]],
  [[0, 71, 0.75, 0.86], [0.75, 69, 0.5, 0.76], [1.25, 66, 0.75, 0.8], [2, 66, 0.5, 0.76], [2.5, 69, 0.5, 0.8], [3, 71, 0.9, 0.84]],
  [[0, 74, 1, 0.88], [1, 71, 0.5, 0.76], [1.5, 69, 0.5, 0.78], [2, 71, 0.75, 0.82], [2.75, 74, 0.5, 0.82], [3.25, 76, 0.65, 0.84]],
  [[0, 76, 1, 0.88], [1, 74, 0.5, 0.78], [1.5, 76, 0.5, 0.8], [2, 73, 1, 0.86], [3, 69, 0.5, 0.76], [3.5, 73, 0.4, 0.76]],
  // Phrase 2
  [[0, 66, 0.75, 0.86], [0.75, 69, 0.75, 0.8], [1.5, 74, 0.5, 0.82], [2, 76, 0.75, 0.86], [2.75, 74, 0.5, 0.8], [3.25, 69, 0.65, 0.8]],
  [[0, 71, 1.25, 0.88], [1.25, 74, 0.5, 0.8], [1.75, 71, 0.5, 0.78], [2.25, 69, 0.5, 0.8], [2.75, 66, 1.1, 0.82]],
  [[0, 67, 0.5, 0.78], [0.5, 71, 0.5, 0.8], [1, 74, 0.75, 0.84], [1.75, 76, 0.5, 0.82], [2.25, 74, 0.5, 0.8], [2.75, 71, 0.5, 0.78], [3.25, 69, 0.6, 0.78]],
  [[0, 69, 0.75, 0.86], [0.75, 73, 0.75, 0.82], [1.5, 76, 0.5, 0.82], [2, 78, 0.75, 0.86], [2.75, 76, 0.5, 0.82], [3.25, 73, 0.65, 0.8]],
  // Phrase 3
  [[0, 74, 1.5, 0.88], [1.5, 71, 0.5, 0.78], [2, 69, 0.5, 0.78], [2.5, 71, 0.5, 0.8], [3, 74, 0.9, 0.84]],
  [[0, 66, 0.75, 0.84], [0.75, 71, 0.75, 0.82], [1.5, 69, 0.5, 0.78], [2, 66, 0.5, 0.76], [2.5, 64, 0.5, 0.76], [3, 62, 0.85, 0.8]],
  [[0, 64, 0.5, 0.78], [0.5, 67, 0.5, 0.8], [1, 71, 0.75, 0.84], [1.75, 74, 0.5, 0.82], [2.25, 71, 0.5, 0.8], [2.75, 67, 0.5, 0.78], [3.25, 69, 0.65, 0.8]],
  [[0, 69, 1, 0.86], [1, 73, 0.5, 0.8], [1.5, 76, 0.75, 0.84], [2.25, 78, 0.5, 0.82], [2.75, 76, 0.5, 0.8], [3.25, 73, 0.65, 0.8]],
  // Phrase 4
  [[0, 74, 0.75, 0.88], [0.75, 76, 0.5, 0.8], [1.25, 78, 0.75, 0.86], [2, 76, 0.5, 0.82], [2.5, 74, 0.5, 0.8], [3, 69, 0.9, 0.82]],
  [[0, 71, 1, 0.86], [1, 69, 0.5, 0.78], [1.5, 66, 0.5, 0.8], [2, 74, 0.75, 0.86], [2.75, 73, 0.5, 0.8], [3.25, 71, 0.65, 0.8]],
  [[0, 64, 0.5, 0.78], [0.5, 67, 0.5, 0.8], [1, 71, 0.75, 0.84], [1.75, 74, 0.25, 0.76], [2, 73, 0.75, 0.84], [2.75, 76, 0.5, 0.82], [3.25, 78, 0.65, 0.86]],
  [[0, 76, 0.75, 0.86], [0.75, 74, 0.75, 0.82], [1.5, 71, 0.5, 0.8], [2, 69, 0.75, 0.84], [2.75, 66, 1.1, 0.82]],
]);

const HARBOR_PLUCK_PATTERNS: readonly (readonly number[])[] = [
  [1, 0, 1, 1, 0, 1, 1, 0],
  [1, 1, 0, 1, 0, 1, 0, 1],
  [0, 1, 1, 0, 1, 1, 0, 1],
  [1, 0, 1, 0, 1, 0, 1, 1],
];
const HARBOR_PLUCK_INDEX_PATTERNS: readonly (readonly number[])[] = [
  [0, 2, 1, 3, 2, 4, 3, 5],
  [1, 3, 2, 4, 3, 5, 4, 6],
  [0, 1, 2, 3, 4, 3, 2, 1],
  [2, 3, 4, 5, 6, 5, 4, 3],
];

const HARBOR_RESPONSE_BARS: readonly number[] = [3, 7, 11, 15, 23, 27, 31];
const HARBOR_SONG_CHORDS: readonly ChordDef[] = [...HARBOR_CHORDS, ...HARBOR_CHORDS];
const HARBOR_SONG_MELODY = buildSongMelody(HARBOR_MELODY, HARBOR_SONG_CHORDS, HARBOR_RESPONSE_BARS);
const HARBOR_SONG: SongForm = songFor([0, 1, 16, 17, 18, 19], [
  { id: 'A', label: 'A · Shuffle theme', startBar: 0, bars: 8, hookBars: [0, 1], responseBars: [3, 7] },
  { id: 'B', label: 'B · Sunny answer', startBar: 8, bars: 8, hookBars: [], responseBars: [11, 15] },
  { id: 'A2', label: "A' · Hook return", startBar: 16, bars: 8, hookBars: [16, 17, 18, 19], responseBars: [23] },
  { id: 'B2', label: "B' · Call and answer", startBar: 24, bars: 8, hookBars: [], responseBars: [27, 31] },
]);

const HARBOR_ARRANGEMENT: Record<MusicStateName, readonly MixLevels[]> = {
  calm: [
    { pad: 1, bass: 0.5, lead: 0.85, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 1, bass: 0.62, lead: 0.9, pluck: 0.35, rhythm: 0, bells: 0.35 },
    { pad: 1, bass: 0.55, lead: 0, pluck: 0.75, rhythm: 0, bells: 0.3 },
    { pad: 1, bass: 0.65, lead: 0.85, pluck: 0.55, rhythm: 0, bells: 0.45 },
  ],
  work: [
    { pad: 0.9, bass: 0.78, lead: 0.75, pluck: 0.55, rhythm: 0.3, bells: 0 },
    { pad: 0.9, bass: 0.85, lead: 0.8, pluck: 0.7, rhythm: 0.42, bells: 0.35 },
    { pad: 0.9, bass: 0.8, lead: 0.5, pluck: 0.8, rhythm: 0.42, bells: 0.3 },
    { pad: 0.9, bass: 0.85, lead: 0.85, pluck: 0.7, rhythm: 0.5, bells: 0.45 },
  ],
  drive: [
    { pad: 0.8, bass: 0.95, lead: 0.9, pluck: 0.8, rhythm: 0.85, bells: 0.35 },
    { pad: 0.8, bass: 1, lead: 1, pluck: 0.9, rhythm: 0.95, bells: 0.55 },
    { pad: 0.8, bass: 1, lead: 0, pluck: 1, rhythm: 0.95, bells: 0.75 },
    { pad: 0.8, bass: 1, lead: 1, pluck: 0.85, rhythm: 1, bells: 0.6 },
  ],
  alert: [
    { pad: 0.85, bass: 0.4, lead: 0.3, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.85, bass: 0.4, lead: 0.26, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.85, bass: 0.36, lead: 0.3, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.85, bass: 0.4, lead: 0.26, pluck: 0, rhythm: 0, bells: 0 },
  ],
};

const HARBOR_SHAKER_EVEN: readonly DrumStep[] = [0.8, 0.5, 0.7, 0.5, 0.78, 0.52, 0.72, 0.55].map(
  (velocity, slot) => ({ beat: slot * 0.5, velocity }),
);
const HARBOR_SHAKER_ODD: readonly DrumStep[] = [0.72, 0.5, 0.82, 0.52, 0.74, 0.5, 0.78, 0.56].map(
  (velocity, slot) => ({ beat: slot * 0.5, velocity }),
);

const HARBOR_SONG_ARRANGEMENT = doubledArrangement(HARBOR_ARRANGEMENT);

const HARBOR_TRACK: MusicTrack = {
  id: 'harbor',
  label: 'Harbor Shuffle',
  description: 'Sunny port-side shuffle in D major with kalimba plucks and shakers (88 BPM).',
  bpm: 88,
  barBeats: 4,
  phraseBars: 4,
  phrasesPerLoop: 8,
  chords: HARBOR_SONG_CHORDS,
  bassPatterns: HARBOR_BASS,
  melody: HARBOR_SONG_MELODY,
  pluckPatterns: HARBOR_PLUCK_PATTERNS,
  pluckIndexPatterns: HARBOR_PLUCK_INDEX_PATTERNS,
  bell: {
    bars: [1, 3],
    motif: [
      { beat: 0.75, idx: 2, beats: 0.9, velocity: 0.7 },
      { beat: 1.75, idx: 4, beats: 0.8, velocity: 0.6 },
      { beat: 2.75, idx: 3, beats: 1.0, velocity: 0.55 },
    ],
    octave: 12,
    lastBarShift: 1,
  },
  rhythm: {
    thumps: [
      steps([[0, 1], [1.5, 0.72], [3, 0.62]]),
      steps([[0, 1], [1.5, 0.68], [2.5, 0.55], [3.5, 0.45]]),
    ],
    shakers: [HARBOR_SHAKER_EVEN, HARBOR_SHAKER_ODD],
  },
  arrangement: HARBOR_SONG_ARRANGEMENT,
  song: HARBOR_SONG,
  style: {
    pad: {
      wave: 'sine',
      detune: [-4, 4],
      cutoff: 1500,
      q: 0.3,
      attack: 0.5,
      release: 1.2,
      chordLevel: 0.1,
      oscLevel: 0.16,
    },
    bass: {
      oscs: [
        { type: 'triangle', gain: 0.6 },
        { type: 'sine', gain: 0.45 },
      ],
      cutoff: 420,
      cutoffOctave: 600,
      cutoffApproach: 480,
      q: 0.5,
      attack: 0.015,
      decayFraction: 0.4,
      level: 0.165,
      popLevel: 0.026,
      popKinds: ['octave'],
      popWave: 'sine',
      glide: false,
      filterSweep: null,
      filterSweepSeconds: 0.08,
      slapNoise: 0,
    },
    lead: {
      voices: [
        { type: 'sine', ratio: 1, gain: 0.74 },
        { type: 'triangle', ratio: 1, gain: 0.24 },
        { type: 'sine', ratio: 2, gain: 0.09 },
      ],
      cutoff: 3200,
      q: 0.3,
      attack: 0.045,
      sustain: 0.62,
      release: 0.4,
      level: 0.115,
      breath: 0.22,
    },
    pluck: {
      wave: 'sine',
      harmonicWave: 'triangle',
      harmonicRatio: 4,
      harmonicDecay: 0.07,
      harmonicLevel: 0.028,
      decay: 0.38,
      attack: 0.004,
      level: 0.1,
    },
    bell: {
      wave: 'sine',
      level: 0.05,
      minDecay: 0.7,
      partials: [
        { ratio: 1, amp: 1, decay: 1 },
        { ratio: 2, amp: 0.22, decay: 0.5 },
        { ratio: 3.01, amp: 0.08, decay: 0.3 },
      ],
    },
    drums: {
      brush: null,
      thump: { level: 0.085, startHz: 86, endHz: 52, decay: 0.16 },
      kick: null,
      snare: null,
      hat: null,
      shaker: { level: 0.03, freq: 5200, q: 1.1, attack: 0.018, decay: 0.05 },
    },
  },
  stinger: { run: [74, 78, 81, 86], bell: 86, chord: [74, 78, 81, 86], sparkle: 90 },
};

// --- Night Freight: slow minor night haul -----------------------------------
// 60 BPM, A minor, 16 bars. Deep filtered-saw pad, round sub bass, sparse
// electric-piano lead, chimes and a soft locomotive chug (thumps and brushes).

const NIGHT_CHORDS: readonly ChordDef[] = [
  // Phrase 1: Am9 Fmaj7 Cmaj7 G6
  { name: 'Am9', bass: 33, pad: [57, 64, 67, 71], arp: [57, 60, 64, 67, 71, 72, 76] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'G6', bass: 43, pad: [55, 59, 62, 64], arp: [55, 59, 62, 64, 67, 71, 74] },
  // Phrase 2: Am9 Fmaj7 Dm9 Esus4-Em7
  { name: 'Am9', bass: 33, pad: [57, 64, 67, 71], arp: [57, 60, 64, 67, 71, 72, 76] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'Dm9', bass: 38, pad: [50, 57, 60, 64], arp: [62, 65, 69, 72, 74, 76, 77] },
  {
    name: 'Esus4-Em7',
    bass: 40,
    pad: [52, 57, 59, 64],
    arp: [52, 57, 59, 64, 69, 71, 76],
    splitAtBeat: 2,
    padAfter: [52, 55, 59, 62],
    arpAfter: [52, 55, 59, 62, 64, 67, 71],
  },
  // Phrase 3: Am9 Fmaj7 Cmaj7 G6
  { name: 'Am9', bass: 33, pad: [57, 64, 67, 71], arp: [57, 60, 64, 67, 71, 72, 76] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'G6', bass: 43, pad: [55, 59, 62, 64], arp: [55, 59, 62, 64, 67, 71, 74] },
  // Phrase 4: Dm9 Am9 Fmaj7 Esus4-Em7
  { name: 'Dm9', bass: 38, pad: [50, 57, 60, 64], arp: [62, 65, 69, 72, 74, 76, 77] },
  { name: 'Am9', bass: 33, pad: [57, 64, 67, 71], arp: [57, 60, 64, 67, 71, 72, 76] },
  { name: 'Fmaj7', bass: 41, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  {
    name: 'Esus4-Em7',
    bass: 40,
    pad: [52, 57, 59, 64],
    arp: [52, 57, 59, 64, 69, 71, 76],
    splitAtBeat: 2,
    padAfter: [52, 55, 59, 62],
    arpAfter: [52, 55, 59, 62, 64, 67, 71],
  },
];

const NIGHT_BASS: readonly (readonly BassStep[])[] = [
  [
    { beat: 0, kind: 'root', beats: 1.35, velocity: 1 },
    { beat: 2, kind: 'root', beats: 0.6, velocity: 0.82 },
    { beat: 3, kind: 'fifth', beats: 0.3, velocity: 0.66 },
    { beat: 3.5, kind: 'approach', beats: 0.32, velocity: 0.76 },
  ],
  [
    { beat: 0, kind: 'root', beats: 1.5, velocity: 1 },
    { beat: 1.5, kind: 'fifth', beats: 0.35, velocity: 0.62 },
    { beat: 2.5, kind: 'root', beats: 0.45, velocity: 0.8 },
    { beat: 3.5, kind: 'approach', beats: 0.32, velocity: 0.8 },
  ],
];

const NIGHT_MELODY = leadRows([
  // Phrase 1
  [[0, 64, 1.75, 0.86], [2, 72, 0.75, 0.8], [2.75, 71, 1.1, 0.82]],
  [[0, 69, 2.25, 0.88], [2.5, 72, 0.5, 0.8], [3, 76, 0.9, 0.84]],
  [[0, 67, 1.5, 0.86], [1.75, 71, 0.75, 0.82], [2.5, 72, 0.5, 0.8], [3, 74, 0.85, 0.82]],
  [[0, 71, 1.25, 0.86], [1.25, 69, 0.75, 0.8], [2, 67, 1.75, 0.82]],
  // Phrase 2
  [[0, 64, 1, 0.82], [1, 72, 0.5, 0.78], [1.5, 71, 0.5, 0.8], [2, 69, 1.5, 0.86], [3.5, 72, 0.45, 0.76]],
  [[0, 69, 1.75, 0.86], [2, 65, 0.5, 0.78], [2.5, 69, 0.5, 0.8], [3, 72, 0.85, 0.82]],
  [[0, 74, 1.5, 0.86], [1.5, 72, 0.5, 0.8], [2, 69, 0.75, 0.82], [2.75, 65, 0.5, 0.78], [3.25, 64, 0.6, 0.78]],
  [[0, 64, 1.75, 0.84], [2, 71, 1.5, 0.86], [3.5, 74, 0.45, 0.78]],
  // Phrase 3
  [[0, 69, 1.25, 0.86], [1.25, 72, 0.5, 0.8], [1.75, 71, 0.75, 0.82], [2.5, 69, 0.5, 0.8], [3, 64, 0.9, 0.8]],
  [[0, 65, 1, 0.84], [1, 69, 1, 0.84], [2, 72, 0.75, 0.82], [2.75, 69, 1.1, 0.82]],
  [[0, 67, 1.5, 0.84], [1.5, 64, 0.5, 0.78], [2, 71, 1, 0.84], [3, 72, 0.85, 0.82]],
  [[0, 74, 1, 0.84], [1, 71, 0.5, 0.8], [1.5, 67, 0.75, 0.8], [2.25, 69, 0.5, 0.8], [2.75, 71, 1.05, 0.84]],
  // Phrase 4
  [[0, 69, 1.25, 0.84], [1.25, 65, 0.5, 0.78], [1.75, 69, 0.75, 0.82], [2.5, 72, 0.5, 0.8], [3, 74, 0.85, 0.84]],
  [[0, 64, 1, 0.82], [1, 69, 0.75, 0.82], [1.75, 71, 0.5, 0.8], [2.25, 72, 0.75, 0.82], [3, 76, 0.85, 0.86]],
  [[0, 69, 1.5, 0.86], [1.5, 67, 0.5, 0.78], [2, 65, 1.75, 0.84]],
  [[0, 64, 1.25, 0.84], [1.25, 71, 0.75, 0.82], [2, 67, 0.75, 0.8], [2.75, 71, 0.5, 0.8], [3.25, 74, 0.65, 0.82]],
]);

const NIGHT_PLUCK_PATTERNS: readonly (readonly number[])[] = [
  [1, 0, 0, 1, 0, 0, 1, 0],
  [1, 0, 1, 0, 0, 1, 0, 0],
  [0, 0, 1, 0, 1, 0, 0, 1],
  [1, 0, 0, 0, 1, 0, 1, 0],
];
const NIGHT_PLUCK_INDEX_PATTERNS: readonly (readonly number[])[] = [
  [0, 2, 4, 2, 3, 5, 4, 2],
  [1, 3, 5, 3, 4, 6, 5, 3],
  [2, 4, 6, 4, 5, 6, 4, 2],
  [0, 3, 5, 3, 2, 4, 3, 1],
];

const NIGHT_RESPONSE_BARS: readonly number[] = [3, 7, 11, 15, 23, 27, 31];
const NIGHT_SONG_CHORDS: readonly ChordDef[] = [...NIGHT_CHORDS, ...NIGHT_CHORDS];
const NIGHT_SONG_MELODY = buildSongMelody(NIGHT_MELODY, NIGHT_SONG_CHORDS, NIGHT_RESPONSE_BARS);
const NIGHT_SONG: SongForm = songFor([0, 1, 16, 17, 18, 19], [
  { id: 'A', label: 'A · Night theme', startBar: 0, bars: 8, hookBars: [0, 1], responseBars: [3, 7] },
  { id: 'B', label: 'B · Distant answer', startBar: 8, bars: 8, hookBars: [], responseBars: [11, 15] },
  { id: 'A2', label: "A' · Hook return", startBar: 16, bars: 8, hookBars: [16, 17, 18, 19], responseBars: [23] },
  { id: 'B2', label: "B' · Call and chimes", startBar: 24, bars: 8, hookBars: [], responseBars: [27, 31] },
]);

const NIGHT_ARRANGEMENT: Record<MusicStateName, readonly MixLevels[]> = {
  calm: [
    { pad: 1, bass: 0.55, lead: 0.85, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 1, bass: 0.62, lead: 0.9, pluck: 0.28, rhythm: 0, bells: 0.35 },
    { pad: 1, bass: 0.58, lead: 0, pluck: 0.62, rhythm: 0, bells: 0.4 },
    { pad: 1, bass: 0.68, lead: 0.85, pluck: 0.45, rhythm: 0, bells: 0.42 },
  ],
  work: [
    { pad: 0.95, bass: 0.8, lead: 0.75, pluck: 0.45, rhythm: 0.3, bells: 0 },
    { pad: 0.95, bass: 0.86, lead: 0.82, pluck: 0.6, rhythm: 0.42, bells: 0.35 },
    { pad: 0.95, bass: 0.82, lead: 0.4, pluck: 0.7, rhythm: 0.46, bells: 0.32 },
    { pad: 0.95, bass: 0.88, lead: 0.85, pluck: 0.62, rhythm: 0.5, bells: 0.45 },
  ],
  drive: [
    { pad: 0.9, bass: 0.96, lead: 0.88, pluck: 0.7, rhythm: 0.8, bells: 0.35 },
    { pad: 0.9, bass: 1, lead: 0.95, pluck: 0.82, rhythm: 0.9, bells: 0.52 },
    { pad: 0.9, bass: 0.98, lead: 0, pluck: 0.9, rhythm: 0.9, bells: 0.72 },
    { pad: 0.9, bass: 1, lead: 0.95, pluck: 0.8, rhythm: 0.95, bells: 0.58 },
  ],
  alert: [
    { pad: 0.85, bass: 0.42, lead: 0.28, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.85, bass: 0.42, lead: 0.24, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.85, bass: 0.38, lead: 0.28, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.85, bass: 0.42, lead: 0.24, pluck: 0, rhythm: 0, bells: 0 },
  ],
};

const NIGHT_SONG_ARRANGEMENT = doubledArrangement(NIGHT_ARRANGEMENT);

const NIGHT_TRACK: MusicTrack = {
  id: 'night',
  label: 'Night Freight',
  description: 'Slow, smoky minor theme for long night hauls, with soft chimes (60 BPM).',
  bpm: 60,
  barBeats: 4,
  phraseBars: 4,
  phrasesPerLoop: 8,
  chords: NIGHT_SONG_CHORDS,
  bassPatterns: NIGHT_BASS,
  melody: NIGHT_SONG_MELODY,
  pluckPatterns: NIGHT_PLUCK_PATTERNS,
  pluckIndexPatterns: NIGHT_PLUCK_INDEX_PATTERNS,
  bell: {
    bars: [1, 3],
    motif: [
      { beat: 0.5, idx: 3, beats: 1.6, velocity: 0.62 },
      { beat: 2, idx: 1, beats: 1.4, velocity: 0.52 },
      { beat: 3, idx: 5, beats: 1.0, velocity: 0.46 },
    ],
    octave: 12,
    lastBarShift: 1,
  },
  rhythm: {
    brushes: [
      [
        { beat: 0.5, velocity: 0.5, accent: false },
        { beat: 1.5, velocity: 0.72, accent: true },
        { beat: 2.5, velocity: 0.5, accent: false },
        { beat: 3.5, velocity: 0.68, accent: true },
      ],
      [
        { beat: 0.5, velocity: 0.52, accent: false },
        { beat: 1.5, velocity: 0.68, accent: true },
        { beat: 2.5, velocity: 0.48, accent: false },
        { beat: 3.5, velocity: 0.72, accent: true },
      ],
    ],
    thumps: [
      steps([[0, 0.95], [0.75, 0.42], [2, 0.82], [2.75, 0.38]]),
      steps([[0, 0.95], [0.75, 0.46], [2, 0.8], [2.75, 0.42]]),
    ],
  },
  arrangement: NIGHT_SONG_ARRANGEMENT,
  song: NIGHT_SONG,
  style: {
    pad: {
      wave: 'sawtooth',
      detune: [-9, 8],
      cutoff: 620,
      q: 0.9,
      attack: 1.4,
      release: 2.4,
      chordLevel: 0.07,
      oscLevel: 0.09,
    },
    bass: {
      oscs: [
        { type: 'triangle', gain: 0.55 },
        { type: 'sine', gain: 0.55 },
      ],
      cutoff: 220,
      cutoffOctave: 300,
      cutoffApproach: 260,
      q: 0.5,
      attack: 0.035,
      decayFraction: 0.45,
      level: 0.19,
      popLevel: 0.014,
      popKinds: ['approach'],
      popWave: 'sine',
      glide: false,
      filterSweep: null,
      filterSweepSeconds: 0.08,
      slapNoise: 0,
    },
    lead: {
      voices: [
        { type: 'sine', ratio: 1, gain: 0.8 },
        { type: 'triangle', ratio: 1, gain: 0.25 },
        { type: 'sine', ratio: 2, gain: 0.06 },
      ],
      cutoff: 1600,
      q: 0.3,
      attack: 0.035,
      sustain: 0.5,
      release: 0.6,
      level: 0.105,
      breath: 0,
    },
    pluck: {
      wave: 'triangle',
      harmonicWave: 'sine',
      harmonicRatio: 2,
      harmonicDecay: 0.16,
      harmonicLevel: 0.018,
      decay: 0.8,
      attack: 0.006,
      level: 0.085,
    },
    bell: {
      wave: 'sine',
      level: 0.055,
      minDecay: 1.1,
      partials: [
        { ratio: 1, amp: 1, decay: 1 },
        { ratio: 2.005, amp: 0.4, decay: 0.55 },
        { ratio: 3, amp: 0.12, decay: 0.3 },
      ],
    },
    drums: {
      brush: {
        accentLevel: 0.036,
        lightLevel: 0.02,
        accentFreq: 3400,
        lightFreq: 2800,
        accentDecay: 0.07,
        lightDecay: 0.05,
        q: 0.6,
      },
      thump: { level: 0.075, startHz: 74, endHz: 42, decay: 0.26 },
      kick: null,
      snare: null,
      hat: null,
      shaker: null,
    },
  },
  stinger: { run: [69, 72, 76, 81], bell: 81, chord: [69, 72, 76, 81], sparkle: 88 },
};

// --- Boogie Boulevard: the cheeky funk showpiece ----------------------------
// 96 BPM, A minor funk. A slapping, popping sixteen-step bass is the star, with
// a four-on-the-floor drum kit, clavinet comping, horn stabs and a brassy lead.
// Slowed down from 108 BPM with a looser swing so it bounces instead of rushing.

const BOOGIE_CHORDS: readonly ChordDef[] = [
  // Phrase 1: Am7 D9 Am7 E7
  { name: 'Am7', bass: 33, minor: true, seventh: 10, pad: [45, 52, 55, 60], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'D9', bass: 38, minor: false, seventh: 10, pad: [50, 54, 57, 60], arp: [62, 66, 69, 72, 74, 76, 78] },
  { name: 'Am7', bass: 33, minor: true, seventh: 10, pad: [45, 52, 55, 60], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'E7', bass: 40, minor: false, seventh: 10, pad: [52, 56, 59, 62], arp: [59, 64, 68, 71, 74, 76, 79] },
  // Phrase 2: Am7 D9 Fmaj7 E7
  { name: 'Am7', bass: 33, minor: true, seventh: 10, pad: [45, 52, 55, 60], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'D9', bass: 38, minor: false, seventh: 10, pad: [50, 54, 57, 60], arp: [62, 66, 69, 72, 74, 76, 78] },
  { name: 'Fmaj7', bass: 41, minor: false, seventh: 11, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'E7', bass: 40, minor: false, seventh: 10, pad: [52, 56, 59, 62], arp: [59, 64, 68, 71, 74, 76, 79] },
  // Phrase 3: Am7 D9 Am7 E7
  { name: 'Am7', bass: 33, minor: true, seventh: 10, pad: [45, 52, 55, 60], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'D9', bass: 38, minor: false, seventh: 10, pad: [50, 54, 57, 60], arp: [62, 66, 69, 72, 74, 76, 78] },
  { name: 'Am7', bass: 33, minor: true, seventh: 10, pad: [45, 52, 55, 60], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'E7', bass: 40, minor: false, seventh: 10, pad: [52, 56, 59, 62], arp: [59, 64, 68, 71, 74, 76, 79] },
  // Phrase 4: Fmaj7 D9 E7 E7
  { name: 'Fmaj7', bass: 41, minor: false, seventh: 11, pad: [53, 57, 60, 64], arp: [57, 60, 64, 65, 69, 72, 76] },
  { name: 'D9', bass: 38, minor: false, seventh: 10, pad: [50, 54, 57, 60], arp: [62, 66, 69, 72, 74, 76, 78] },
  { name: 'E7', bass: 40, minor: false, seventh: 10, pad: [52, 56, 59, 62], arp: [59, 64, 68, 71, 74, 76, 79] },
  { name: 'E7', bass: 40, minor: false, seventh: 10, pad: [52, 56, 59, 62], arp: [59, 64, 68, 71, 74, 76, 79] },
];

// Four one-bar bass patterns. The sixteenth-note ghosts, octave pops, slides
// and chromatic pickups make the bassline bounce hard.
const BOOGIE_BASS: readonly (readonly BassStep[])[] = [
  // A: bouncing octaves with ghost notes and a stepping approach.
  [
    { beat: 0, kind: 'root', beats: 0.42, velocity: 1 },
    { beat: 0.5, kind: 'octave', beats: 0.2, velocity: 0.74 },
    { beat: 0.75, kind: 'root', beats: 0.2, velocity: 0.6 },
    { beat: 1, kind: 'root', beats: 0.2, velocity: 0.92 },
    { beat: 1.5, kind: 'octave', beats: 0.2, velocity: 0.82 },
    { beat: 1.75, kind: 'ghost', beats: 0.15, velocity: 0.55 },
    { beat: 2, kind: 'root', beats: 0.22, velocity: 0.98 },
    { beat: 2.5, kind: 'octave', beats: 0.2, velocity: 0.78 },
    { beat: 2.75, kind: 'fifth', beats: 0.18, velocity: 0.68 },
    { beat: 3, kind: 'seventh', beats: 0.2, velocity: 0.86 },
    { beat: 3.25, kind: 'ghost', beats: 0.14, velocity: 0.5 },
    { beat: 3.5, kind: 'octave', beats: 0.18, velocity: 0.78 },
    { beat: 3.75, kind: 'approach', beats: 0.24, velocity: 0.94 },
  ],
  // B: a full slap run with a slide, the third and a chromatic pickup.
  [
    { beat: 0, kind: 'root', beats: 0.2, velocity: 1 },
    { beat: 0.25, kind: 'ghost', beats: 0.14, velocity: 0.5 },
    { beat: 0.5, kind: 'octave', beats: 0.18, velocity: 0.8 },
    { beat: 0.75, kind: 'root', beats: 0.18, velocity: 0.66 },
    { beat: 1, kind: 'fifth', beats: 0.18, velocity: 0.8 },
    { beat: 1.25, kind: 'root', beats: 0.16, velocity: 0.62 },
    { beat: 1.5, kind: 'octave', beats: 0.18, velocity: 0.78 },
    { beat: 1.75, kind: 'slide', beats: 0.18, velocity: 0.72 },
    { beat: 2, kind: 'root', beats: 0.22, velocity: 1 },
    { beat: 2.25, kind: 'ghost', beats: 0.14, velocity: 0.52 },
    { beat: 2.5, kind: 'octave', beats: 0.18, velocity: 0.84 },
    { beat: 2.75, kind: 'seventh', beats: 0.18, velocity: 0.74 },
    { beat: 3, kind: 'third', beats: 0.2, velocity: 0.86 },
    { beat: 3.25, kind: 'root', beats: 0.16, velocity: 0.66 },
    { beat: 3.5, kind: 'octave', beats: 0.18, velocity: 0.8 },
    { beat: 3.75, kind: 'chromatic', beats: 0.24, velocity: 0.92 },
  ],
  // C: octave sprint under a driving seventh and third.
  [
    { beat: 0, kind: 'root', beats: 0.24, velocity: 1 },
    { beat: 0.25, kind: 'octave', beats: 0.18, velocity: 0.66 },
    { beat: 0.5, kind: 'root', beats: 0.18, velocity: 0.7 },
    { beat: 0.75, kind: 'octave', beats: 0.18, velocity: 0.78 },
    { beat: 1, kind: 'seventh', beats: 0.2, velocity: 0.82 },
    { beat: 1.25, kind: 'octave', beats: 0.16, velocity: 0.64 },
    { beat: 1.5, kind: 'fifth', beats: 0.18, velocity: 0.78 },
    { beat: 1.75, kind: 'slide', beats: 0.18, velocity: 0.74 },
    { beat: 2, kind: 'root', beats: 0.22, velocity: 0.98 },
    { beat: 2.25, kind: 'octave', beats: 0.16, velocity: 0.68 },
    { beat: 2.5, kind: 'root', beats: 0.18, velocity: 0.62 },
    { beat: 2.75, kind: 'ghost', beats: 0.14, velocity: 0.52 },
    { beat: 3, kind: 'third', beats: 0.2, velocity: 0.84 },
    { beat: 3.25, kind: 'root', beats: 0.16, velocity: 0.64 },
    { beat: 3.5, kind: 'octave', beats: 0.2, velocity: 0.82 },
    { beat: 3.75, kind: 'approach', beats: 0.24, velocity: 0.94 },
  ],
  // D: walking pickup with a scoop from below into the next bar.
  [
    { beat: 0, kind: 'root', beats: 0.35, velocity: 1 },
    { beat: 0.5, kind: 'root', beats: 0.16, velocity: 0.62 },
    { beat: 0.75, kind: 'octave', beats: 0.18, velocity: 0.72 },
    { beat: 1, kind: 'fifth', beats: 0.2, velocity: 0.82 },
    { beat: 1.5, kind: 'seventh', beats: 0.18, velocity: 0.76 },
    { beat: 1.75, kind: 'octave', beats: 0.16, velocity: 0.68 },
    { beat: 2, kind: 'root', beats: 0.24, velocity: 0.96 },
    { beat: 2.5, kind: 'octave', beats: 0.18, velocity: 0.78 },
    { beat: 2.75, kind: 'ghost', beats: 0.14, velocity: 0.52 },
    { beat: 3, kind: 'third', beats: 0.18, velocity: 0.82 },
    { beat: 3.25, kind: 'fifth', beats: 0.16, velocity: 0.72 },
    { beat: 3.5, kind: 'seventh', beats: 0.18, velocity: 0.8 },
    { beat: 3.75, kind: 'below', beats: 0.24, velocity: 0.92 },
  ],
];

const BOOGIE_MELODY = leadRows([
  // Phrase 1
  [[0, 76, 0.22, 0.9], [0.25, 76, 0.2, 0.72], [0.5, 79, 0.45, 0.88], [1, 76, 0.22, 0.8], [1.25, 74, 0.2, 0.72], [1.5, 72, 0.45, 0.84], [2, 69, 0.22, 0.82], [2.25, 72, 0.22, 0.78], [2.5, 74, 0.45, 0.84], [3, 76, 0.45, 0.86], [3.5, 79, 0.4, 0.82]],
  [[0, 74, 0.22, 0.88], [0.25, 76, 0.2, 0.74], [0.5, 78, 0.45, 0.88], [1, 76, 0.22, 0.8], [1.25, 74, 0.22, 0.74], [1.5, 72, 0.45, 0.82], [2, 69, 0.22, 0.8], [2.25, 72, 0.22, 0.76], [2.5, 74, 0.45, 0.82], [3, 78, 0.4, 0.84], [3.5, 76, 0.45, 0.8]],
  [[0, 69, 0.22, 0.86], [0.25, 72, 0.22, 0.78], [0.5, 76, 0.45, 0.86], [1, 74, 0.22, 0.78], [1.25, 72, 0.22, 0.74], [1.5, 69, 0.45, 0.82], [2, 72, 0.22, 0.8], [2.25, 71, 0.22, 0.74], [2.5, 69, 0.45, 0.82], [3, 67, 0.4, 0.78], [3.5, 69, 0.45, 0.82]],
  [[0, 71, 0.22, 0.88], [0.25, 71, 0.22, 0.72], [0.5, 68, 0.45, 0.84], [1, 71, 0.22, 0.8], [1.25, 74, 0.22, 0.8], [1.5, 76, 0.45, 0.86], [2, 74, 0.22, 0.8], [2.25, 71, 0.22, 0.74], [2.5, 68, 0.45, 0.82], [3, 71, 0.4, 0.82], [3.5, 76, 0.4, 0.86]],
  // Phrase 2
  [[0, 76, 0.45, 0.9], [0.5, 74, 0.22, 0.78], [0.75, 72, 0.22, 0.74], [1, 69, 0.45, 0.82], [1.5, 72, 0.22, 0.76], [1.75, 74, 0.22, 0.78], [2, 76, 0.45, 0.86], [2.5, 79, 0.45, 0.88], [3, 76, 0.22, 0.8], [3.25, 74, 0.22, 0.76], [3.5, 72, 0.45, 0.82]],
  [[0, 74, 0.45, 0.88], [0.5, 78, 0.22, 0.82], [0.75, 76, 0.22, 0.76], [1, 74, 0.45, 0.84], [1.5, 72, 0.22, 0.76], [1.75, 69, 0.22, 0.72], [2, 72, 0.45, 0.82], [2.5, 74, 0.45, 0.84], [3, 76, 0.22, 0.8], [3.25, 74, 0.22, 0.76], [3.5, 78, 0.4, 0.86]],
  [[0, 69, 0.45, 0.86], [0.5, 72, 0.22, 0.78], [0.75, 76, 0.22, 0.82], [1, 77, 0.45, 0.88], [1.5, 76, 0.22, 0.8], [1.75, 72, 0.22, 0.74], [2, 69, 0.45, 0.82], [2.5, 72, 0.22, 0.76], [2.75, 74, 0.2, 0.76], [3, 76, 0.45, 0.84], [3.5, 72, 0.4, 0.8]],
  [[0, 71, 0.45, 0.86], [0.5, 74, 0.22, 0.8], [0.75, 76, 0.22, 0.82], [1, 74, 0.45, 0.84], [1.5, 71, 0.22, 0.76], [1.75, 68, 0.22, 0.74], [2, 71, 0.45, 0.82], [2.5, 76, 0.45, 0.86], [3, 80, 0.4, 0.88], [3.5, 76, 0.4, 0.82]],
  // Phrase 3
  [[0, 69, 0.22, 0.86], [0.25, 71, 0.22, 0.76], [0.5, 72, 0.45, 0.84], [1, 76, 0.22, 0.82], [1.25, 74, 0.22, 0.76], [1.5, 72, 0.45, 0.82], [2, 69, 0.22, 0.8], [2.25, 72, 0.22, 0.76], [2.5, 76, 0.45, 0.86], [3, 79, 0.4, 0.86], [3.5, 76, 0.45, 0.82]],
  [[0, 78, 0.45, 0.88], [0.5, 76, 0.22, 0.8], [0.75, 74, 0.22, 0.76], [1, 72, 0.45, 0.82], [1.5, 74, 0.22, 0.76], [1.75, 76, 0.22, 0.8], [2, 78, 0.45, 0.86], [2.5, 81, 0.45, 0.88], [3, 78, 0.22, 0.82], [3.25, 76, 0.22, 0.76], [3.5, 74, 0.4, 0.82]],
  [[0, 76, 0.22, 0.86], [0.25, 76, 0.22, 0.74], [0.5, 74, 0.22, 0.76], [0.75, 72, 0.22, 0.72], [1, 69, 0.45, 0.82], [1.5, 72, 0.22, 0.76], [1.75, 74, 0.22, 0.78], [2, 76, 0.22, 0.82], [2.25, 74, 0.22, 0.74], [2.5, 72, 0.22, 0.74], [2.75, 69, 0.22, 0.74], [3, 67, 0.45, 0.8], [3.5, 69, 0.45, 0.8]],
  [[0, 68, 0.45, 0.86], [0.5, 71, 0.22, 0.8], [0.75, 74, 0.22, 0.8], [1, 76, 0.45, 0.86], [1.5, 74, 0.22, 0.78], [1.75, 71, 0.22, 0.74], [2, 68, 0.45, 0.82], [2.5, 71, 0.45, 0.82], [3, 74, 0.4, 0.84], [3.5, 71, 0.4, 0.8]],
  // Phrase 4
  [[0, 69, 0.45, 0.86], [0.5, 72, 0.22, 0.78], [0.75, 76, 0.22, 0.82], [1, 77, 0.45, 0.88], [1.5, 76, 0.22, 0.8], [1.75, 72, 0.22, 0.74], [2, 69, 0.45, 0.82], [2.5, 72, 0.22, 0.76], [2.75, 76, 0.22, 0.8], [3, 77, 0.45, 0.86], [3.5, 76, 0.4, 0.8]],
  [[0, 74, 0.45, 0.88], [0.5, 76, 0.22, 0.8], [0.75, 78, 0.22, 0.82], [1, 81, 0.45, 0.9], [1.5, 78, 0.22, 0.82], [1.75, 76, 0.22, 0.76], [2, 74, 0.45, 0.84], [2.5, 72, 0.22, 0.76], [2.75, 74, 0.22, 0.78], [3, 76, 0.45, 0.84], [3.5, 72, 0.4, 0.8]],
  [[0, 71, 0.45, 0.86], [0.5, 74, 0.22, 0.8], [0.75, 76, 0.22, 0.82], [1, 80, 0.45, 0.9], [1.5, 76, 0.22, 0.8], [1.75, 74, 0.22, 0.76], [2, 71, 0.45, 0.82], [2.5, 68, 0.45, 0.8], [3, 71, 0.4, 0.82], [3.5, 74, 0.4, 0.82]],
  [[0, 76, 0.45, 0.88], [0.5, 74, 0.22, 0.8], [0.75, 71, 0.22, 0.76], [1, 68, 0.45, 0.82], [1.5, 71, 0.22, 0.76], [1.75, 74, 0.22, 0.8], [2, 76, 0.45, 0.86], [2.5, 80, 0.45, 0.88], [3, 76, 0.22, 0.82], [3.25, 74, 0.22, 0.76], [3.5, 71, 0.4, 0.82]],
]);

const BOOGIE_PLUCK_PATTERNS: readonly (readonly number[])[] = [
  [1, 0, 1, 1, 0, 1, 0, 1],
  [1, 0, 0, 1, 1, 0, 1, 0],
  [0, 1, 1, 0, 1, 1, 0, 1],
  [1, 1, 0, 1, 0, 1, 1, 0],
];
const BOOGIE_PLUCK_INDEX_PATTERNS: readonly (readonly number[])[] = [
  [0, 2, 3, 4, 2, 5, 3, 4],
  [1, 3, 4, 5, 3, 6, 4, 5],
  [2, 4, 5, 6, 4, 3, 5, 6],
  [0, 3, 5, 2, 4, 6, 3, 5],
];

const BOOGIE_RESPONSE_BARS: readonly number[] = [3, 7, 11, 15, 23, 27, 31];
const BOOGIE_SONG_CHORDS: readonly ChordDef[] = [...BOOGIE_CHORDS, ...BOOGIE_CHORDS];
const BOOGIE_SONG_MELODY = buildSongMelody(BOOGIE_MELODY, BOOGIE_SONG_CHORDS, BOOGIE_RESPONSE_BARS);
const BOOGIE_SONG: SongForm = songFor([0, 1, 16, 17, 18, 19], [
  { id: 'A', label: 'A · Boogie theme', startBar: 0, bars: 8, hookBars: [0, 1], responseBars: [3, 7] },
  { id: 'B', label: 'B · Cheeky answer', startBar: 8, bars: 8, hookBars: [], responseBars: [11, 15] },
  { id: 'A2', label: "A' · Hook return", startBar: 16, bars: 8, hookBars: [16, 17, 18, 19], responseBars: [23] },
  { id: 'B2', label: "B' · Stab and answer", startBar: 24, bars: 8, hookBars: [], responseBars: [27, 31] },
]);

const BOOGIE_ARRANGEMENT: Record<MusicStateName, readonly MixLevels[]> = {
  calm: [
    { pad: 0.75, bass: 0.85, lead: 0.7, pluck: 0.35, rhythm: 0.3, bells: 0 },
    { pad: 0.75, bass: 0.9, lead: 0.8, pluck: 0.5, rhythm: 0.45, bells: 0.25 },
    { pad: 0.7, bass: 0.92, lead: 0, pluck: 0.75, rhythm: 0.55, bells: 0.35 },
    { pad: 0.75, bass: 0.95, lead: 0.85, pluck: 0.55, rhythm: 0.6, bells: 0.3 },
  ],
  work: [
    { pad: 0.65, bass: 0.95, lead: 0.8, pluck: 0.6, rhythm: 0.7, bells: 0 },
    { pad: 0.65, bass: 1, lead: 0.85, pluck: 0.7, rhythm: 0.82, bells: 0.3 },
    { pad: 0.6, bass: 1, lead: 0.5, pluck: 0.85, rhythm: 0.85, bells: 0.35 },
    { pad: 0.65, bass: 1, lead: 0.88, pluck: 0.72, rhythm: 0.9, bells: 0.4 },
  ],
  drive: [
    { pad: 0.55, bass: 1, lead: 0.95, pluck: 0.8, rhythm: 1, bells: 0.35 },
    { pad: 0.55, bass: 1, lead: 1, pluck: 0.9, rhythm: 1, bells: 0.5 },
    { pad: 0.55, bass: 1, lead: 0, pluck: 1, rhythm: 1, bells: 0.7 },
    { pad: 0.55, bass: 1, lead: 1, pluck: 0.9, rhythm: 1, bells: 0.55 },
  ],
  alert: [
    { pad: 0.7, bass: 0.5, lead: 0.25, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.7, bass: 0.5, lead: 0.22, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.7, bass: 0.45, lead: 0.25, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.7, bass: 0.5, lead: 0.22, pluck: 0, rhythm: 0, bells: 0 },
  ],
};

const BOOGIE_HATS_EVEN: readonly DrumStep[] = [0.6, 0.9, 0.5, 0.85, 0.55, 0.9, 0.5, 0.88].map(
  (velocity, slot) => ({ beat: slot * 0.5, velocity }),
);
const BOOGIE_HATS_ODD: readonly DrumStep[] = [0.55, 0.85, 0.5, 0.9, 0.6, 0.86, 0.5, 0.92].map(
  (velocity, slot) => ({ beat: slot * 0.5, velocity, ...(slot === 7 ? { open: true } : {}) }),
);

const BOOGIE_SONG_ARRANGEMENT = doubledArrangement(BOOGIE_ARRANGEMENT);

const BOOGIE_TRACK: MusicTrack = {
  id: 'boogie',
  label: 'Boogie Boulevard',
  description: 'A cheeky funk workout with a slow, bouncing, slapping bassline and drums (96 BPM).',
  bpm: 96,
  barBeats: 4,
  phraseBars: 4,
  phrasesPerLoop: 8,
  chords: BOOGIE_SONG_CHORDS,
  bassPatterns: BOOGIE_BASS,
  melody: BOOGIE_SONG_MELODY,
  pluckPatterns: BOOGIE_PLUCK_PATTERNS,
  pluckIndexPatterns: BOOGIE_PLUCK_INDEX_PATTERNS,
  bell: {
    bars: [1, 3],
    motif: [
      { beat: 0.75, idx: 2, beats: 0.25, velocity: 0.82 },
      { beat: 1.5, idx: 4, beats: 0.22, velocity: 0.72 },
      { beat: 2.75, idx: 3, beats: 0.25, velocity: 0.78 },
    ],
    octave: 0,
    lastBarShift: 1,
  },
  rhythm: {
    kicks: [
      steps([[0, 1], [1, 0.82], [2, 0.95], [3, 0.86]]),
      steps([[0, 1], [0.75, 0.62], [1.5, 0.7], [2, 0.95], [3, 0.85], [3.5, 0.68]]),
    ],
    snares: [
      steps([[1, 0.92], [3, 0.95]]),
      steps([[1, 0.95], [2.75, 0.35], [3, 0.95]]),
    ],
    hats: [BOOGIE_HATS_EVEN, BOOGIE_HATS_ODD],
  },
  arrangement: BOOGIE_SONG_ARRANGEMENT,
  song: BOOGIE_SONG,
  style: {
    pad: {
      wave: 'sawtooth',
      detune: [-4, 4],
      cutoff: 850,
      q: 0.7,
      attack: 0.18,
      release: 0.6,
      chordLevel: 0.055,
      oscLevel: 0.075,
    },
    bass: {
      oscs: [
        { type: 'triangle', gain: 0.42 },
        { type: 'sawtooth', gain: 0.32 },
        { type: 'sine', gain: 0.55 },
      ],
      cutoff: 260,
      cutoffOctave: 520,
      cutoffApproach: 400,
      q: 1.4,
      attack: 0.007,
      decayFraction: 0.28,
      level: 0.225,
      popLevel: 0.05,
      popKinds: ['octave', 'slide', 'approach', 'chromatic', 'below'],
      popWave: 'triangle',
      glide: true,
      filterSweep: 5.5,
      filterSweepSeconds: 0.08,
      slapNoise: 0.6,
    },
    lead: {
      voices: [
        { type: 'sawtooth', ratio: 1, gain: 0.45 },
        { type: 'square', ratio: 1, gain: 0.15 },
        { type: 'triangle', ratio: 1, gain: 0.24 },
        { type: 'sine', ratio: 2, gain: 0.08 },
      ],
      cutoff: 2600,
      q: 0.9,
      attack: 0.024,
      sustain: 0.7,
      release: 0.16,
      level: 0.095,
      breath: 0,
    },
    pluck: {
      wave: 'sawtooth',
      harmonicWave: 'square',
      harmonicRatio: 2,
      harmonicDecay: 0.06,
      harmonicLevel: 0.035,
      decay: 0.17,
      attack: 0.003,
      level: 0.06,
      filterCutoff: 1500,
      filterQ: 2.2,
    },
    bell: {
      wave: 'sawtooth',
      level: 0.024,
      minDecay: 0.06,
      partials: [
        { ratio: 1, amp: 1, decay: 1 },
        { ratio: 2, amp: 0.55, decay: 0.7 },
        { ratio: 3, amp: 0.3, decay: 0.5 },
        { ratio: 4, amp: 0.18, decay: 0.35 },
      ],
    },
    drums: {
      brush: null,
      thump: null,
      kick: { level: 0.16, startHz: 132, endHz: 46, decay: 0.24, click: 0.3 },
      snare: { noiseLevel: 0.075, noiseFreq: 1700, noiseQ: 0.8, noiseDecay: 0.13, toneLevel: 0.045, toneHz: 185, toneDecay: 0.08 },
      hat: { level: 0.02, openLevel: 0.028, freq: 7800, decay: 0.032, openDecay: 0.16 },
      shaker: null,
    },
  },
  stinger: { run: [69, 72, 76, 79], bell: 79, chord: [69, 72, 76, 79, 84], sparkle: 88 },
};

// --- Sunday Drive: bright, boppy open-road theme ----------------------------
// 92 BPM, G major. A bright major tune with a round, bouncing bass, a singable
// lead, soft brushes and a lifted second half. A calm counterweight to Boogie.

const SUNDAY_CHORDS: readonly ChordDef[] = [
  // Phrase 1: G Em7 Cmaj7 D
  { name: 'G', bass: 43, pad: [55, 59, 62, 67], arp: [55, 59, 62, 67, 71, 74, 79] },
  { name: 'Em7', bass: 40, minor: true, seventh: 10, pad: [52, 55, 59, 62], arp: [52, 55, 59, 62, 64, 67, 71] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'D', bass: 38, seventh: 10, pad: [50, 54, 57, 62], arp: [57, 62, 66, 69, 74, 78, 81] },
  // Phrase 2: G Bm7 Cmaj7 D7
  { name: 'G', bass: 43, pad: [55, 59, 62, 67], arp: [55, 59, 62, 67, 71, 74, 79] },
  { name: 'Bm7', bass: 35, minor: true, seventh: 10, pad: [54, 59, 62, 66], arp: [54, 59, 62, 66, 69, 71, 74] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'D7', bass: 38, seventh: 10, pad: [50, 54, 57, 60], arp: [62, 66, 69, 72, 74, 78, 81] },
  // Phrase 3: Em7 Cmaj7 G D
  { name: 'Em7', bass: 40, minor: true, seventh: 10, pad: [52, 55, 59, 62], arp: [52, 55, 59, 62, 64, 67, 71] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'G', bass: 43, pad: [55, 59, 62, 67], arp: [55, 59, 62, 67, 71, 74, 79] },
  { name: 'D', bass: 38, seventh: 10, pad: [50, 54, 57, 62], arp: [57, 62, 66, 69, 74, 78, 81] },
  // Phrase 4: Em7 Cmaj7 Am7 D7
  { name: 'Em7', bass: 40, minor: true, seventh: 10, pad: [52, 55, 59, 62], arp: [52, 55, 59, 62, 64, 67, 71] },
  { name: 'Cmaj7', bass: 36, pad: [48, 55, 59, 64], arp: [60, 64, 67, 71, 72, 76, 79] },
  { name: 'Am7', bass: 45, minor: true, seventh: 10, pad: [57, 60, 64, 67], arp: [57, 60, 64, 67, 69, 72, 76] },
  { name: 'D7', bass: 38, seventh: 10, pad: [50, 54, 57, 60], arp: [62, 66, 69, 72, 74, 78, 81] },
];

// Round, boppy bass: roots and octaves with a light skip and a pickup every bar.
const SUNDAY_BASS: readonly (readonly BassStep[])[] = [
  [
    { beat: 0, kind: 'root', beats: 0.55, velocity: 1 },
    { beat: 0.5, kind: 'octave', beats: 0.22, velocity: 0.72 },
    { beat: 1, kind: 'fifth', beats: 0.28, velocity: 0.78 },
    { beat: 1.5, kind: 'root', beats: 0.3, velocity: 0.8 },
    { beat: 2, kind: 'root', beats: 0.5, velocity: 0.95 },
    { beat: 2.5, kind: 'octave', beats: 0.22, velocity: 0.72 },
    { beat: 3, kind: 'third', beats: 0.25, velocity: 0.78 },
    { beat: 3.5, kind: 'approach', beats: 0.32, velocity: 0.82 },
  ],
  [
    { beat: 0, kind: 'root', beats: 0.5, velocity: 1 },
    { beat: 0.5, kind: 'octave', beats: 0.22, velocity: 0.7 },
    { beat: 1, kind: 'root', beats: 0.25, velocity: 0.76 },
    { beat: 1.5, kind: 'third', beats: 0.25, velocity: 0.8 },
    { beat: 2, kind: 'root', beats: 0.45, velocity: 0.95 },
    { beat: 2.5, kind: 'fifth', beats: 0.22, velocity: 0.74 },
    { beat: 2.75, kind: 'octave', beats: 0.2, velocity: 0.7 },
    { beat: 3, kind: 'root', beats: 0.25, velocity: 0.78 },
    { beat: 3.5, kind: 'below', beats: 0.32, velocity: 0.82 },
  ],
  [
    { beat: 0, kind: 'root', beats: 0.55, velocity: 1 },
    { beat: 0.5, kind: 'fifth', beats: 0.22, velocity: 0.72 },
    { beat: 1, kind: 'octave', beats: 0.22, velocity: 0.78 },
    { beat: 1.5, kind: 'root', beats: 0.25, velocity: 0.78 },
    { beat: 2, kind: 'root', beats: 0.5, velocity: 0.95 },
    { beat: 2.5, kind: 'octave', beats: 0.22, velocity: 0.72 },
    { beat: 3, kind: 'fifth', beats: 0.25, velocity: 0.76 },
    { beat: 3.25, kind: 'root', beats: 0.2, velocity: 0.7 },
    { beat: 3.5, kind: 'chromatic', beats: 0.32, velocity: 0.84 },
  ],
];

const SUNDAY_MELODY = leadRows([
  // Phrase 1: G Em7 Cmaj7 D
  [[0, 67, 1, 0.9], [1, 71, 0.5, 0.8], [1.5, 74, 0.5, 0.84], [2, 76, 0.75, 0.86], [2.75, 74, 1.1, 0.84]],
  [[0, 71, 1, 0.86], [1, 67, 0.5, 0.76], [1.5, 69, 0.5, 0.78], [2, 71, 1.8, 0.86]],
  [[0, 72, 1, 0.88], [1, 76, 0.75, 0.82], [1.75, 79, 0.75, 0.86], [2.5, 76, 0.5, 0.8], [3, 74, 0.95, 0.82]],
  [[0, 74, 1.25, 0.88], [1.25, 69, 0.75, 0.78], [2, 78, 0.5, 0.82], [2.5, 74, 0.5, 0.82], [3, 69, 0.95, 0.82]],
  // Phrase 2: G Bm7 Cmaj7 D7
  [[0, 67, 0.75, 0.88], [0.75, 71, 0.75, 0.8], [1.5, 74, 0.5, 0.82], [2, 79, 0.5, 0.86], [2.5, 76, 0.5, 0.8], [3, 74, 0.95, 0.84]],
  [[0, 71, 1, 0.88], [1, 74, 0.5, 0.8], [1.5, 78, 0.5, 0.85], [2, 74, 0.75, 0.8], [2.75, 71, 1.1, 0.84]],
  [[0, 72, 1, 0.88], [1, 76, 0.5, 0.82], [1.5, 74, 0.5, 0.8], [2, 71, 0.5, 0.8], [2.5, 72, 0.5, 0.8], [3, 76, 0.95, 0.84]],
  [[0, 74, 1.25, 0.88], [1.25, 78, 0.5, 0.82], [1.75, 81, 0.75, 0.86], [2.5, 78, 0.5, 0.84], [3, 76, 0.95, 0.82]],
  // Phrase 3: Em7 Cmaj7 G D
  [[0, 76, 1, 0.9], [1, 74, 0.5, 0.78], [1.5, 71, 0.5, 0.82], [2, 74, 0.75, 0.85], [2.75, 76, 1.1, 0.84]],
  [[0, 79, 1.25, 0.88], [1.25, 76, 0.5, 0.78], [1.75, 74, 0.5, 0.8], [2.25, 72, 0.5, 0.84], [2.75, 71, 0.5, 0.86], [3.25, 72, 0.7, 0.8]],
  [[0, 74, 1, 0.88], [1, 67, 0.5, 0.76], [1.5, 71, 0.5, 0.8], [2, 74, 0.75, 0.85], [2.75, 71, 1.1, 0.82]],
  [[0, 69, 1, 0.88], [1, 74, 0.5, 0.8], [1.5, 78, 0.75, 0.86], [2.25, 81, 0.5, 0.84], [2.75, 78, 0.5, 0.8], [3.25, 74, 0.7, 0.78]],
  // Phrase 4: Em7 Cmaj7 Am7 D7
  [[0, 76, 0.75, 0.9], [0.75, 79, 0.75, 0.86], [1.5, 78, 0.5, 0.8], [2, 74, 0.5, 0.8], [2.5, 71, 0.5, 0.8], [3, 67, 0.95, 0.82]],
  [[0, 72, 1, 0.88], [1, 76, 0.5, 0.8], [1.5, 79, 0.5, 0.85], [2, 76, 0.5, 0.8], [2.5, 72, 0.5, 0.8], [3, 69, 0.95, 0.82]],
  [[0, 69, 0.75, 0.86], [0.75, 72, 0.75, 0.8], [1.5, 76, 0.5, 0.82], [2, 79, 0.5, 0.84], [2.5, 76, 0.5, 0.8], [3, 72, 0.5, 0.78], [3.5, 71, 0.45, 0.76]],
  [[0, 74, 1.25, 0.86], [1.25, 78, 0.75, 0.84], [2, 81, 0.6, 0.86], [2.6, 79, 1.05, 0.86]],
]);

const SUNDAY_PLUCK_PATTERNS: readonly (readonly number[])[] = [
  [1, 0, 1, 1, 0, 1, 0, 1],
  [1, 0, 0, 1, 0, 1, 1, 0],
  [1, 1, 0, 1, 0, 0, 1, 0],
  [1, 0, 1, 0, 1, 0, 1, 1],
];
const SUNDAY_PLUCK_INDEX_PATTERNS: readonly (readonly number[])[] = [
  [2, 3, 5, 4, 5, 4, 3, 2],
  [1, 3, 4, 5, 4, 6, 5, 3],
  [2, 4, 5, 3, 6, 4, 3, 2],
  [0, 3, 5, 4, 3, 5, 6, 4],
];

const SUNDAY_RESPONSE_BARS: readonly number[] = [3, 7, 11, 15, 23, 27, 31];
const SUNDAY_SONG_CHORDS: readonly ChordDef[] = [...SUNDAY_CHORDS, ...SUNDAY_CHORDS];
const SUNDAY_SONG_MELODY = buildSongMelody(SUNDAY_MELODY, SUNDAY_SONG_CHORDS, SUNDAY_RESPONSE_BARS);
const SUNDAY_SONG: SongForm = songFor([0, 1, 16, 17, 18, 19], [
  { id: 'A', label: 'A · Sunday theme', startBar: 0, bars: 8, hookBars: [0, 1], responseBars: [3, 7] },
  { id: 'B', label: 'B · Open road', startBar: 8, bars: 8, hookBars: [], responseBars: [11, 15] },
  { id: 'A2', label: "A' · Hook return", startBar: 16, bars: 8, hookBars: [16, 17, 18, 19], responseBars: [23] },
  { id: 'B2', label: "B' · Top-down answer", startBar: 24, bars: 8, hookBars: [], responseBars: [27, 31] },
]);

const SUNDAY_ARRANGEMENT: Record<MusicStateName, readonly MixLevels[]> = {
  calm: [
    { pad: 1, bass: 0.65, lead: 0.85, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 1, bass: 0.75, lead: 0.88, pluck: 0.4, rhythm: 0.3, bells: 0.25 },
    { pad: 1, bass: 0.7, lead: 0, pluck: 0.65, rhythm: 0.35, bells: 0.35 },
    { pad: 1, bass: 0.78, lead: 0.85, pluck: 0.55, rhythm: 0.42, bells: 0.38 },
  ],
  work: [
    { pad: 0.9, bass: 0.9, lead: 0.82, pluck: 0.55, rhythm: 0.5, bells: 0 },
    { pad: 0.9, bass: 0.95, lead: 0.88, pluck: 0.68, rhythm: 0.6, bells: 0.3 },
    { pad: 0.9, bass: 0.92, lead: 0, pluck: 0.78, rhythm: 0.62, bells: 0.38 },
    { pad: 0.9, bass: 0.96, lead: 0.88, pluck: 0.7, rhythm: 0.68, bells: 0.42 },
  ],
  drive: [
    { pad: 0.85, bass: 1, lead: 0.94, pluck: 0.78, rhythm: 0.88, bells: 0.35 },
    { pad: 0.85, bass: 1, lead: 1, pluck: 0.88, rhythm: 0.94, bells: 0.52 },
    { pad: 0.85, bass: 1, lead: 0, pluck: 0.96, rhythm: 0.95, bells: 0.68 },
    { pad: 0.85, bass: 1, lead: 1, pluck: 0.88, rhythm: 0.98, bells: 0.56 },
  ],
  alert: [
    { pad: 0.9, bass: 0.45, lead: 0.32, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.9, bass: 0.45, lead: 0.28, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.9, bass: 0.42, lead: 0.32, pluck: 0, rhythm: 0, bells: 0 },
    { pad: 0.9, bass: 0.45, lead: 0.28, pluck: 0, rhythm: 0, bells: 0 },
  ],
};

const SUNDAY_HAT_EVEN: readonly DrumStep[] = [0.5, 0.72, 0.46, 0.68, 0.5, 0.72, 0.46, 0.7].map(
  (velocity, slot) => ({ beat: slot * 0.5, velocity }),
);
const SUNDAY_HAT_ODD: readonly DrumStep[] = [0.5, 0.7, 0.46, 0.72, 0.5, 0.7, 0.46, 0.74].map(
  (velocity, slot) => ({ beat: slot * 0.5, velocity }),
);

const SUNDAY_SONG_ARRANGEMENT = doubledArrangement(SUNDAY_ARRANGEMENT);

const SUNDAY_TRACK: MusicTrack = {
  id: 'sunday',
  label: 'Sunday Drive',
  description: 'Bright, boppy open-road tune in G major with a round bass, singable lead and soft brushes (92 BPM).',
  bpm: 92,
  barBeats: 4,
  phraseBars: 4,
  phrasesPerLoop: 8,
  chords: SUNDAY_SONG_CHORDS,
  bassPatterns: SUNDAY_BASS,
  melody: SUNDAY_SONG_MELODY,
  pluckPatterns: SUNDAY_PLUCK_PATTERNS,
  pluckIndexPatterns: SUNDAY_PLUCK_INDEX_PATTERNS,
  bell: {
    bars: [1, 3],
    motif: [
      { beat: 1.5, idx: 2, beats: 0.9, velocity: 0.78 },
      { beat: 2.5, idx: 3, beats: 0.8, velocity: 0.68 },
      { beat: 3.25, idx: 4, beats: 0.65, velocity: 0.6 },
    ],
    octave: 12,
    lastBarShift: 1,
  },
  rhythm: {
    brushes: [
      [
        { beat: 0.5, velocity: 0.5, accent: false },
        { beat: 1.5, velocity: 0.9, accent: true },
        { beat: 2.5, velocity: 0.52, accent: false },
        { beat: 3.5, velocity: 0.92, accent: true },
      ],
      [
        { beat: 0.5, velocity: 0.52, accent: false },
        { beat: 1.5, velocity: 0.88, accent: true },
        { beat: 2.5, velocity: 0.5, accent: false },
        { beat: 3.5, velocity: 0.94, accent: true },
      ],
    ],
    kicks: [
      steps([[0, 0.95], [2, 0.85]]),
      steps([[0, 0.95], [2, 0.85], [2.75, 0.55]]),
    ],
    hats: [SUNDAY_HAT_EVEN, SUNDAY_HAT_ODD],
  },
  arrangement: SUNDAY_SONG_ARRANGEMENT,
  song: SUNDAY_SONG,
  style: {
    pad: {
      wave: 'triangle',
      detune: [-5, 5],
      cutoff: 1600,
      q: 0.4,
      attack: 0.5,
      release: 1.1,
      chordLevel: 0.1,
      oscLevel: 0.15,
    },
    bass: {
      oscs: [
        { type: 'triangle', gain: 0.7 },
        { type: 'sine', gain: 0.5 },
      ],
      cutoff: 420,
      cutoffOctave: 680,
      cutoffApproach: 520,
      q: 0.8,
      attack: 0.01,
      decayFraction: 0.32,
      level: 0.2,
      popLevel: 0.04,
      popKinds: ['octave', 'fifth', 'approach', 'below'],
      popWave: 'sine',
      glide: false,
      filterSweep: null,
      filterSweepSeconds: 0.08,
      slapNoise: 0,
    },
    lead: {
      voices: [
        { type: 'sine', ratio: 1, gain: 0.7 },
        { type: 'triangle', ratio: 1, gain: 0.32 },
        { type: 'triangle', ratio: 2, gain: 0.14 },
        { type: 'sine', ratio: 3, gain: 0.05 },
      ],
      cutoff: 3000,
      q: 0.4,
      attack: 0.02,
      sustain: 0.62,
      release: 0.3,
      level: 0.12,
      breath: 0.06,
    },
    pluck: {
      wave: 'triangle',
      harmonicWave: 'sine',
      harmonicRatio: 4,
      harmonicDecay: 0.06,
      harmonicLevel: 0.02,
      decay: 0.32,
      attack: 0.004,
      level: 0.09,
    },
    bell: {
      wave: 'sine',
      level: 0.05,
      minDecay: 0.8,
      partials: [
        { ratio: 1, amp: 1, decay: 1 },
        { ratio: 2.02, amp: 0.3, decay: 0.55 },
        { ratio: 3.01, amp: 0.1, decay: 0.32 },
      ],
    },
    drums: {
      brush: {
        accentLevel: 0.055,
        lightLevel: 0.03,
        accentFreq: 4200,
        lightFreq: 3300,
        accentDecay: 0.06,
        lightDecay: 0.045,
        q: 0.7,
      },
      thump: null,
      kick: { level: 0.12, startHz: 110, endHz: 48, decay: 0.2, click: 0.18 },
      snare: { noiseLevel: 0.05, noiseFreq: 1500, noiseQ: 0.8, noiseDecay: 0.11, toneLevel: 0.03, toneHz: 190, toneDecay: 0.07 },
      hat: { level: 0.016, openLevel: 0.022, freq: 7600, decay: 0.028, openDecay: 0.12 },
      shaker: null,
    },
  },
  stinger: { run: [67, 71, 74, 79], bell: 79, chord: [67, 71, 74, 79, 83], sparkle: 86 },
};

// --- Registry ----------------------------------------------------------------

export const TRACKS: Record<MusicTrackId, MusicTrack> = {
  capital: CAPITAL_TRACK,
  harbor: HARBOR_TRACK,
  night: NIGHT_TRACK,
  boogie: BOOGIE_TRACK,
  sunday: SUNDAY_TRACK,
};

export const DEFAULT_TRACK: MusicTrack = CAPITAL_TRACK;

export function isTrackId(value: unknown): value is MusicTrackId {
  return typeof value === 'string' && (TRACK_IDS as readonly string[]).includes(value);
}

// Unknown values fall back to the default track, so old settings always load.
export function resolveTrackId(value: unknown): MusicTrackId {
  return isTrackId(value) ? value : DEFAULT_TRACK_ID;
}

export function getTrack(id: unknown): MusicTrack {
  return TRACKS[resolveTrackId(id)];
}

// --- Pure helpers ------------------------------------------------------------

export function beatSecondsForTrack(track: MusicTrack): number {
  return 60 / track.bpm;
}

export function barSecondsForTrack(track: MusicTrack): number {
  return beatSecondsForTrack(track) * track.barBeats;
}

export function loopBarsForTrack(track: MusicTrack): number {
  return track.chords.length;
}

export function loopSecondsForTrack(track: MusicTrack): number {
  return loopBarsForTrack(track) * barSecondsForTrack(track);
}

export function normalizeTrackBar(track: MusicTrack, bar: number): number {
  const bars = loopBarsForTrack(track);
  return ((bar % bars) + bars) % bars;
}

export function chordForTrackBar(track: MusicTrack, bar: number): ChordDef {
  return track.chords[normalizeTrackBar(track, bar)];
}

export function phraseForTrackBar(track: MusicTrack, bar: number): number {
  const loopBar = normalizeTrackBar(track, bar);
  const phrase = Math.floor(loopBar / track.phraseBars);
  return Math.min(track.phrasesPerLoop - 1, phrase);
}

// A bar is one segment, or two when the chord resolves or changes mid-bar.
export function segmentsForTrackBar(track: MusicTrack, bar: number): BarSegment[] {
  const chord = chordForTrackBar(track, bar);
  if (chord.splitAtBeat !== undefined) {
    const split = chord.splitAtBeat;
    return [
      { atBeat: 0, beats: split, pad: chord.pad, arp: chord.arp, bass: chord.bass },
      {
        atBeat: split,
        beats: track.barBeats - split,
        pad: chord.padAfter ?? chord.pad,
        arp: chord.arpAfter ?? chord.arp,
        bass: chord.bassAfter ?? chord.bass,
      },
    ];
  }
  return [{ atBeat: 0, beats: track.barBeats, pad: chord.pad, arp: chord.arp, bass: chord.bass }];
}

export function bassNotesForTrackBar(track: MusicTrack, bar: number): BassNote[] {
  const patterns = track.bassPatterns;
  if (patterns.length === 0) return [];
  const pattern = patterns[normalizeTrackBar(track, bar) % patterns.length];
  const segments = segmentsForTrackBar(track, bar);
  const chord = chordForTrackBar(track, bar);
  const nextRoot = segmentsForTrackBar(track, bar + 1)[0].bass;
  const rootAt = (beat: number): number => {
    let root = segments[0].bass;
    for (const seg of segments) {
      if (beat >= seg.atBeat - 1e-9) root = seg.bass;
    }
    return root;
  };
  const third = chord.minor ? 3 : 4;
  const seventh = chord.seventh ?? 10;
  return pattern.map((step) => {
    const root = rootAt(step.beat);
    let midi: number;
    switch (step.kind) {
      case 'octave':
      case 'slide':
        midi = root + 12;
        break;
      case 'fifth':
        midi = root + 7;
        break;
      case 'third':
        midi = root + third;
        break;
      case 'seventh':
        midi = root + seventh;
        break;
      case 'approach':
        midi = nextRoot + 2;
        break;
      case 'chromatic':
        midi = nextRoot + 1;
        break;
      case 'below':
        midi = nextRoot - 1;
        break;
      case 'root':
      case 'ghost':
      default:
        midi = root;
        break;
    }
    return { beat: step.beat, midi, beats: step.beats, velocity: step.velocity, kind: step.kind };
  });
}

export function leadNotesForTrackBar(track: MusicTrack, bar: number): LeadNote[] {
  return track.melody[normalizeTrackBar(track, bar)].map((note) => ({ ...note }));
}

// The arp pool in effect at `beat`: the last segment that has started by then.
function arpPoolAt(segments: readonly BarSegment[], beat: number): readonly number[] {
  let pool = segments[0].arp;
  for (const seg of segments) {
    if (beat >= seg.atBeat - 1e-9) pool = seg.arp;
  }
  return pool;
}

export function pluckNotesForTrackBar(track: MusicTrack, bar: number): PluckNote[] {
  const b = normalizeTrackBar(track, bar);
  const shapes = track.pluckPatterns;
  const picksAll = track.pluckIndexPatterns;
  if (shapes.length === 0 || picksAll.length === 0) return [];
  const shape = shapes[b % shapes.length];
  const picks = picksAll[b % picksAll.length];
  const segments = segmentsForTrackBar(track, bar);
  const out: PluckNote[] = [];
  for (let slot = 0; slot < shape.length; slot++) {
    if (!shape[slot]) continue;
    const beat = slot * 0.5;
    const pool = arpPoolAt(segments, beat);
    const midi = pool[Math.max(0, Math.min(pool.length - 1, picks[slot]))];
    const accent = slot === 0 || slot === 4;
    const velocity = accent ? 0.95 : 0.68 + 0.07 * ((slot + b) % 3);
    const pan = (slot + b) % 2 === 0 ? -0.3 : 0.3;
    out.push({ beat, midi, beats: 0.5, velocity, pan });
  }
  return out;
}

export function bellNotesForTrackBar(track: MusicTrack, bar: number): BellNote[] {
  const b = normalizeTrackBar(track, bar);
  const inPhrase = b % track.phraseBars;
  if (!track.bell.bars.includes(inPhrase)) return [];
  const segments = segmentsForTrackBar(track, bar);
  const lastBar = track.bell.bars[track.bell.bars.length - 1];
  return track.bell.motif.map((step) => {
    const pool = arpPoolAt(segments, step.beat);
    const idx = Math.min(pool.length - 1, step.idx + (inPhrase === lastBar ? track.bell.lastBarShift : 0));
    return {
      beat: step.beat,
      midi: pool[idx] + track.bell.octave,
      beats: step.beats,
      velocity: step.velocity,
    };
  });
}

function drumHits(
  patterns: readonly (readonly DrumStep[])[] | undefined,
  b: number,
): DrumHit[] {
  if (!patterns || patterns.length === 0) return [];
  const pattern = patterns[b % patterns.length];
  return pattern.map((step) => {
    const hit: DrumHit = { beat: step.beat, velocity: step.velocity };
    if (step.open) hit.open = true;
    return hit;
  });
}

export function rhythmHitsForTrackBar(track: MusicTrack, bar: number): BarRhythm {
  const b = normalizeTrackBar(track, bar);
  const def = track.rhythm;
  const brushes: BrushHit[] = def.brushes
    ? (def.brushes[b % def.brushes.length] ?? []).map((s) => ({
        beat: s.beat,
        accent: s.accent === true,
        velocity: s.velocity,
      }))
    : [];
  const thumps: ThumpHit[] = def.thumps
    ? (def.thumps[b % def.thumps.length] ?? []).map((s) => ({ beat: s.beat, velocity: s.velocity }))
    : [];
  return {
    brushes,
    thumps,
    kicks: drumHits(def.kicks, b),
    snares: drumHits(def.snares, b),
    hats: drumHits(def.hats, b),
    shakers: drumHits(def.shakers, b),
  };
}

export function targetsForTrackBar(track: MusicTrack, state: MusicStateName, bar: number): MixLevels {
  return { ...track.arrangement[state][phraseForTrackBar(track, bar)] };
}

// --- Song form helpers (AUD-020) ----------------------------------------------

export function songSectionsForTrack(track: MusicTrack): readonly SongSection[] {
  return track.song.sections;
}

export function sectionIndexForTrackBar(track: MusicTrack, bar: number): number {
  const b = normalizeTrackBar(track, bar);
  const index = track.song.sections.findIndex((section) => b >= section.startBar && b < section.startBar + section.bars);
  return index < 0 ? 0 : index;
}

export function sectionForTrackBar(track: MusicTrack, bar: number): SongSection {
  return track.song.sections[sectionIndexForTrackBar(track, bar)];
}

// True on the last bar of a song section (where fills and turnarounds land).
export function isSectionEndBar(track: MusicTrack, bar: number): boolean {
  const b = normalizeTrackBar(track, bar);
  const section = sectionForTrackBar(track, b);
  return b === section.startBar + section.bars - 1;
}

// True on a bar where the lead stops early and plucks or bells answer.
export function isResponseBar(track: MusicTrack, bar: number): boolean {
  const b = normalizeTrackBar(track, bar);
  return sectionForTrackBar(track, b).responseBars.includes(b);
}

// True on a bar that states, repeats or develops the hook.
export function isHookBar(track: MusicTrack, bar: number): boolean {
  const b = normalizeTrackBar(track, bar);
  return track.song.hookBars.includes(b);
}

// Beats of silence at the end of a bar after the last lead note.
export function trailingLeadRestBeats(track: MusicTrack, bar: number): number {
  const notes = leadNotesForTrackBar(track, bar);
  if (notes.length === 0) return track.barBeats;
  const end = Math.max(...notes.map((note) => note.beat + note.beats));
  return Math.max(0, track.barBeats - end);
}
