// Capital Morning: the original C-major theme (72 BPM).

import type { BassStep, ChordDef, DrumStep, MixLevels, MusicStateName, MusicTrack, SongForm } from './types';
import { buildSongMelody, leadRows, songFor } from './composition';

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

export const CAPITAL_TRACK: MusicTrack = {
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
