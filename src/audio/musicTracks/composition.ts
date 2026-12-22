// Note-row and song-form helpers shared by the track data modules.

import { LAYER_IDS, MUSIC_STATES, type ChordDef, type DrumStep, type LeadNote, type MixLevels, type MusicStateName, type SongForm, type SongSection } from './types';

type NoteTuple = readonly [beat: number, midi: number, beats: number, velocity: number];

export function leadRows(rows: readonly (readonly NoteTuple[])[]): readonly (readonly LeadNote[])[] {
  return rows.map((row) => row.map(([beat, midi, beats, velocity]) => ({ beat, midi, beats, velocity })));
}

export function steps(stepsIn: readonly (readonly [beat: number, velocity: number])[]): readonly DrumStep[] {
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
export function buildSongMelody(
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
export function doubledArrangement(base: Record<MusicStateName, readonly MixLevels[]>): Record<MusicStateName, readonly MixLevels[]> {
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

export function songFor(hookBars: readonly number[], sections: readonly SongSection[]): SongForm {
  return { hookBars, sections };
}
