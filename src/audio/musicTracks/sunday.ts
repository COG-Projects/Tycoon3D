// Sunday Drive: bright, boppy open-road theme (92 BPM).

import type { BassStep, ChordDef, DrumStep, MixLevels, MusicStateName, MusicTrack, SongForm } from './types';
import { buildSongMelody, doubledArrangement, leadRows, songFor, steps } from './composition';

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

export const SUNDAY_TRACK: MusicTrack = {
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
