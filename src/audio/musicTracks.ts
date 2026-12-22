// Music tracks for Tycoon 3D. Every track is plain data plus pure helpers, so
// the layer player, the mixer, the engine and the tests share one source of
// truth. The default track is the original C-major theme (72 BPM); the other
// tracks change the key, tempo, harmony, melody, arrangement and instruments.
//
// Layers keep their names across tracks, but their voices change with the
// track style: pad, bass, lead, pluck, rhythm and bells (bells become horn
// stabs on Boogie Boulevard, for example).
//
// The implementation is split into cohesive modules under ./musicTracks/:
// shared types, composition helpers, one module per track, the registry and
// the pure track query helpers. This file keeps every public export as a
// re-export so existing imports keep working.

export type {
  BarRhythm,
  BarSegment,
  BassNote,
  BassOsc,
  BassStep,
  BassStepKind,
  BassStyle,
  BellNote,
  BellPartial,
  BellStep,
  BellStyle,
  BrushHit,
  BrushStyle,
  ChordDef,
  DrumHit,
  DrumStep,
  DrumStyles,
  HatStyle,
  KickStyle,
  LayerId,
  LeadNote,
  LeadStyle,
  LeadVoice,
  MixLevels,
  MusicStateName,
  MusicTrack,
  MusicTrackId,
  PadStyle,
  PluckNote,
  PluckStyle,
  RhythmDef,
  ShakerStyle,
  SnareStyle,
  SongForm,
  SongSection,
  StingerDef,
  ThumpHit,
  ThumpStyle,
  TrackBellDef,
  TrackStyle,
} from './musicTracks/types';
export { DEFAULT_TRACK_ID, LAYER_IDS, MUSIC_STATES, TRACK_IDS } from './musicTracks/types';
export { DEFAULT_TRACK, TRACKS, getTrack, isTrackId, resolveTrackId } from './musicTracks/registry';
export {
  barSecondsForTrack,
  bassNotesForTrackBar,
  beatSecondsForTrack,
  bellNotesForTrackBar,
  chordForTrackBar,
  isHookBar,
  isResponseBar,
  isSectionEndBar,
  leadNotesForTrackBar,
  loopBarsForTrack,
  loopSecondsForTrack,
  normalizeTrackBar,
  phraseForTrackBar,
  pluckNotesForTrackBar,
  rhythmHitsForTrackBar,
  sectionForTrackBar,
  sectionIndexForTrackBar,
  segmentsForTrackBar,
  songSectionsForTrack,
  targetsForTrackBar,
  trailingLeadRestBeats,
} from './musicTracks/queries';
