// The original theme (Capital Morning) as named exports. Track data and the
// track-aware helpers live in musicTracks.ts; these bindings keep the default
// theme constants and helpers stable for existing callers and tests.

import {
  DEFAULT_TRACK,
  barSecondsForTrack,
  bassNotesForTrackBar,
  beatSecondsForTrack,
  bellNotesForTrackBar,
  chordForTrackBar,
  leadNotesForTrackBar,
  loopBarsForTrack,
  loopSecondsForTrack,
  normalizeTrackBar,
  phraseForTrackBar,
  pluckNotesForTrackBar,
  rhythmHitsForTrackBar,
  segmentsForTrackBar,
  targetsForTrackBar,
  type BarSegment,
  type BassNote,
  type BassStep,
  type BellNote,
  type BrushHit,
  type ChordDef,
  type LeadNote,
  type MixLevels,
  type MusicStateName,
  type PluckNote,
  type ThumpHit,
} from './musicTracks';

export type {
  BarSegment,
  BassNote,
  BassStep,
  BassStepKind,
  BellNote,
  BrushHit,
  ChordDef,
  LayerId,
  LeadNote,
  MixLevels,
  MusicStateName,
  PluckNote,
  ThumpHit,
} from './musicTracks';
export { LAYER_IDS, MUSIC_STATES } from './musicTracks';

const THEME = DEFAULT_TRACK;

export const BPM = THEME.bpm;
export const BEAT_SECONDS = beatSecondsForTrack(THEME);
export const BAR_BEATS = THEME.barBeats;
export const BAR_SECONDS = barSecondsForTrack(THEME);
export const PHRASE_BARS = THEME.phraseBars;
export const PHRASES_PER_LOOP = THEME.phrasesPerLoop;
export const LOOP_BARS = loopBarsForTrack(THEME);
export const LOOP_SECONDS = loopSecondsForTrack(THEME);

export const CHORDS: readonly ChordDef[] = THEME.chords;
export const BASS_PATTERNS: readonly (readonly BassStep[])[] = THEME.bassPatterns;
export const MELODY: readonly (readonly LeadNote[])[] = THEME.melody;
export const PLUCK_PATTERNS: readonly (readonly number[])[] = THEME.pluckPatterns;
export const PLUCK_INDEX_PATTERNS: readonly (readonly number[])[] = THEME.pluckIndexPatterns;
export const ARRANGEMENT: Record<MusicStateName, readonly MixLevels[]> = THEME.arrangement;

export function normalizeBar(bar: number): number {
  return normalizeTrackBar(THEME, bar);
}

export function chordForBar(bar: number): ChordDef {
  return chordForTrackBar(THEME, bar);
}

export function phraseForBar(bar: number): number {
  return phraseForTrackBar(THEME, bar);
}

export function segmentsForBar(bar: number): BarSegment[] {
  return segmentsForTrackBar(THEME, bar);
}

export function bassNotesForBar(bar: number): BassNote[] {
  return bassNotesForTrackBar(THEME, bar);
}

export function leadNotesForBar(bar: number): LeadNote[] {
  return leadNotesForTrackBar(THEME, bar);
}

export function pluckNotesForBar(bar: number): PluckNote[] {
  return pluckNotesForTrackBar(THEME, bar);
}

export function bellNotesForBar(bar: number): BellNote[] {
  return bellNotesForTrackBar(THEME, bar);
}

export function rhythmHitsForBar(bar: number): { brushes: BrushHit[]; thumps: ThumpHit[] } {
  const hits = rhythmHitsForTrackBar(THEME, bar);
  return { brushes: hits.brushes, thumps: hits.thumps };
}

export function targetsForBar(state: MusicStateName, bar: number): MixLevels {
  return targetsForTrackBar(THEME, state, bar);
}
