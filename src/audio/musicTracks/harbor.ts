// Harbor Shuffle: sunny D-major port tune (88 BPM).

import type { BassStep, ChordDef, DrumStep, MixLevels, MusicStateName, MusicTrack, SongForm } from './types';
import { buildSongMelody, doubledArrangement, leadRows, songFor, steps } from './composition';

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

export const HARBOR_TRACK: MusicTrack = {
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
