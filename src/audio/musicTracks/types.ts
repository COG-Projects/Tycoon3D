// Shared types and constants for the music track data modules.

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
