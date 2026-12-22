// Boogie Boulevard: the cheeky funk showpiece (96 BPM).

import type { BassStep, ChordDef, DrumStep, MixLevels, MusicStateName, MusicTrack, SongForm } from './types';
import { buildSongMelody, doubledArrangement, leadRows, songFor, steps } from './composition';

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

export const BOOGIE_TRACK: MusicTrack = {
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
