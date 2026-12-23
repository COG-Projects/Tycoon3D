// Pure helpers that read track tempo, harmony, notes, rhythm and song form.

import type {
  BarRhythm,
  BarSegment,
  BassNote,
  BellNote,
  BrushHit,
  ChordDef,
  DrumHit,
  DrumStep,
  LeadNote,
  MixLevels,
  MusicStateName,
  MusicTrack,
  PluckNote,
  SongSection,
  ThumpHit,
} from './types';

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
