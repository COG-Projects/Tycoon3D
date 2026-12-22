// Night Freight: slow minor night haul (60 BPM).

import type { BassStep, ChordDef, MixLevels, MusicStateName, MusicTrack, SongForm } from './types';
import { buildSongMelody, doubledArrangement, leadRows, songFor, steps } from './composition';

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

export const NIGHT_TRACK: MusicTrack = {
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
