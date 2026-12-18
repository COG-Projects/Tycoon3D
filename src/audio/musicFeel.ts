// Performance feel for the Tycoon 3D music tracks.
//
// Track data (musicTracks.ts) says which notes are played. This module says how
// a player performs them: a little late on the offbeat, a touch behind the
// beat, softer and louder notes, shorter and longer articulations, small lead
// ornaments and a drum fill at the end of each phrase.
//
// Everything here is pure and seeded: the same track, bar, beat and seed always
// give the same result, so loops stay dependable and tests stay stable. All
// values are clamped to musically safe ranges (FEEL_BOUNDS). The layer player
// (musicLayers.ts) calls these helpers when it schedules a bar.

import { LAYER_IDS, type LayerId, type LeadNote, type MusicTrackId } from './musicTracks';

export type DrumKind = 'kick' | 'snare' | 'hat' | 'shaker' | 'brush' | 'thump';

export const DRUM_KINDS: readonly DrumKind[] = ['kick', 'snare', 'hat', 'shaker', 'brush', 'thump'];

export const FEEL_TRACK_IDS: readonly MusicTrackId[] = ['capital', 'harbor', 'night', 'boogie', 'sunday'];
export const FEEL_LAYERS: readonly LayerId[] = LAYER_IDS;

export interface FillFeel {
  // Fill on the last bar of every N bars; 0 disables fills.
  everyBars: number;
  // Maximum number of fill hits; 0 disables fills.
  maxHits: number;
  // Overall fill loudness, 0..1.1.
  level: number;
  // Drum voices allowed in the fill. They must exist in the track's kit.
  kinds: readonly DrumKind[];
}

export interface OrnamentFeel {
  // Chance (0..1) that an eligible lead note gets a grace note before it.
  graceChance: number;
  // Chance (0..1) that an eligible long lead note gets a turn inside it.
  turnChance: number;
  // Maximum number of ornaments in one bar, 0..3.
  maxPerBar: number;
}

export interface TrackFeel {
  trackId: MusicTrackId | 'default';
  // 0..0.45. Offbeat eighth notes move late by swing * 0.5 beats.
  swing: number;
  // 0..0.03 s. How far melodic layers sit behind the beat.
  laidBackSeconds: number;
  // 0..0.02 s. Maximum human timing spread either side of the beat.
  jitterSeconds: number;
  // 0..0.25. Depth of note-to-note loudness variation.
  dynamics: number;
  // 0..0.2. Strength of beat and phrase accents.
  accentGain: number;
  // 0.5..1. Share of the written length a lead note keeps (breath gaps).
  legato: number;
  // 0..0.3. How much bass and pluck notes are shortened for separation.
  detach: number;
  ornament: OrnamentFeel;
  fill: FillFeel;
}

export const FEEL_BOUNDS = {
  maxSwing: 0.45,
  maxSwingDelayBeats: 0.225,
  maxLaidBackSeconds: 0.03,
  maxJitterSeconds: 0.02,
  maxDynamics: 0.25,
  maxAccentGain: 0.2,
  minLegato: 0.5,
  maxLegato: 1,
  maxDetach: 0.3,
  minLengthScale: 0.5,
  maxLengthScale: 1.08,
  minVelocityScale: 0.6,
  maxVelocityScale: 1.25,
  minVelocity: 0.02,
  maxVelocity: 1.2,
  maxOrnamentsPerBar: 3,
  maxOrnamentBeats: 0.3,
  minOrnamentVelocity: 0.12,
  maxOrnamentVelocity: 0.7,
  maxOrnamentMidiChange: 5,
  maxFillHits: 4,
  maxFillLevel: 1.1,
  minFillVelocity: 0.15,
  maxFillVelocity: 0.65,
} as const;

export interface LeadOrnament {
  kind: 'grace' | 'turn';
  // Bar-relative beat. Always inside the bar.
  beat: number;
  midi: number;
  // Length in beats, at most FEEL_BOUNDS.maxOrnamentBeats.
  beats: number;
  velocity: number;
}

export interface DrumFillHit {
  kind: DrumKind;
  // Bar-relative beat, inside the last beat of the bar.
  beat: number;
  velocity: number;
  open?: boolean;
}

// --- Small numeric helpers ----------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min <= 0 && max >= 0 ? 0 : min;
  return Math.max(min, Math.min(max, value));
}

function isNear(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.03;
}

// --- Deterministic randomness -------------------------------------------------

function mix32(hash: number, value: number): number {
  const quantized = Math.round((Number.isFinite(value) ? value : 0) * 1024);
  let x = (hash ^ Math.imul(quantized, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

// Stable 32-bit hash of a seed and any number of numeric inputs.
export function feelHash(seed: number, ...values: number[]): number {
  let hash = 0x811c9dc5 >>> 0;
  hash = mix32(hash, seed);
  for (const value of values) hash = mix32(hash, value);
  return hash >>> 0;
}

// Deterministic value in [0, 1). Same inputs always give the same value.
export function rand01(seed: number, ...values: number[]): number {
  return feelHash(seed, ...values) / 4294967296;
}

// --- Track feel profiles ------------------------------------------------------

// Per-layer factors. Pads are slow and sit on the grid; lead, plucks and bells
// carry the most human movement; the rhythm section stays tight and steady.
const LAYER_INDEX: Record<LayerId, number> = { pad: 0, bass: 1, lead: 2, pluck: 3, rhythm: 4, bells: 5 };
const TIMING_FACTOR: Record<LayerId, number> = { pad: 0, bass: 0.4, lead: 0.85, pluck: 0.6, rhythm: 0.5, bells: 0.7 };
const BACK_FACTOR: Record<LayerId, number> = { pad: 0, bass: 0.5, lead: 0.8, pluck: 0.7, rhythm: 0.35, bells: 0.75 };
const DYNAMICS_FACTOR: Record<LayerId, number> = { pad: 0.35, bass: 0.7, lead: 1, pluck: 0.8, rhythm: 0.85, bells: 0.6 };
const ACCENT_FACTOR: Record<LayerId, number> = { pad: 0.4, bass: 0.8, lead: 0.75, pluck: 0.7, rhythm: 0.6, bells: 0.5 };

function freezeFeel(feel: TrackFeel): TrackFeel {
  const fill = Object.freeze({ ...feel.fill, kinds: Object.freeze([...feel.fill.kinds]) });
  const ornament = Object.freeze({ ...feel.ornament });
  return Object.freeze({ ...feel, fill, ornament });
}

// Capital Morning: warm and relaxed. Light swing, light accents, soft fills.
const CAPITAL_FEEL: TrackFeel = freezeFeel({
  trackId: 'capital',
  swing: 0.1,
  laidBackSeconds: 0.008,
  jitterSeconds: 0.007,
  dynamics: 0.14,
  accentGain: 0.12,
  legato: 0.9,
  detach: 0.12,
  ornament: { graceChance: 0.16, turnChance: 0.07, maxPerBar: 2 },
  fill: { everyBars: 4, maxHits: 2, level: 0.5, kinds: ['brush', 'thump'] },
});

// Harbor Shuffle: a real swing feel with brighter ornaments and shaker fills.
const HARBOR_FEEL: TrackFeel = freezeFeel({
  trackId: 'harbor',
  swing: 0.2,
  laidBackSeconds: 0.011,
  jitterSeconds: 0.008,
  dynamics: 0.16,
  accentGain: 0.14,
  legato: 0.86,
  detach: 0.14,
  ornament: { graceChance: 0.22, turnChance: 0.08, maxPerBar: 2 },
  fill: { everyBars: 4, maxHits: 3, level: 0.55, kinds: ['shaker', 'thump'] },
});

// Night Freight: the deepest laid-back pocket, sparse ornaments, rare soft fills.
const NIGHT_FEEL: TrackFeel = freezeFeel({
  trackId: 'night',
  swing: 0.05,
  laidBackSeconds: 0.018,
  jitterSeconds: 0.009,
  dynamics: 0.18,
  accentGain: 0.1,
  legato: 0.94,
  detach: 0.1,
  ornament: { graceChance: 0.1, turnChance: 0.06, maxPerBar: 1 },
  fill: { everyBars: 8, maxHits: 2, level: 0.42, kinds: ['brush', 'thump'] },
});

// Boogie Boulevard: loose, bouncy funk at 96 BPM. Widest dynamics and full
// 16th-note fills, with a lazy swing and a relaxed pocket behind the beat.
const BOOGIE_FEEL: TrackFeel = freezeFeel({
  trackId: 'boogie',
  swing: 0.19,
  laidBackSeconds: 0.009,
  jitterSeconds: 0.008,
  dynamics: 0.2,
  accentGain: 0.16,
  legato: 0.84,
  detach: 0.18,
  ornament: { graceChance: 0.2, turnChance: 0.12, maxPerBar: 2 },
  fill: { everyBars: 4, maxHits: 4, level: 0.65, kinds: ['snare', 'kick', 'hat'] },
});

// Sunday Drive: bright, easy bounce. Medium swing, warm groove and brush fills.
const SUNDAY_FEEL: TrackFeel = freezeFeel({
  trackId: 'sunday',
  swing: 0.13,
  laidBackSeconds: 0.007,
  jitterSeconds: 0.007,
  dynamics: 0.15,
  accentGain: 0.13,
  legato: 0.9,
  detach: 0.11,
  ornament: { graceChance: 0.2, turnChance: 0.08, maxPerBar: 2 },
  fill: { everyBars: 4, maxHits: 3, level: 0.56, kinds: ['brush', 'kick'] },
});

// Neutral feel for unknown tracks: no movement, no ornaments, no fills.
export const DEFAULT_FEEL: TrackFeel = freezeFeel({
  trackId: 'default',
  swing: 0,
  laidBackSeconds: 0,
  jitterSeconds: 0,
  dynamics: 0,
  accentGain: 0,
  legato: 1,
  detach: 0,
  ornament: { graceChance: 0, turnChance: 0, maxPerBar: 0 },
  fill: { everyBars: 0, maxHits: 0, level: 0, kinds: [] },
});

export const TRACK_FEELS: Record<MusicTrackId, TrackFeel> = {
  capital: CAPITAL_FEEL,
  harbor: HARBOR_FEEL,
  night: NIGHT_FEEL,
  boogie: BOOGIE_FEEL,
  sunday: SUNDAY_FEEL,
};

// Feel profile for a track id. Unknown values get the neutral default.
export function getTrackFeel(trackId: unknown): TrackFeel {
  if (typeof trackId === 'string' && (FEEL_TRACK_IDS as readonly string[]).includes(trackId)) {
    return TRACK_FEELS[trackId as MusicTrackId];
  }
  return DEFAULT_FEEL;
}

export function isDrumKind(value: unknown): value is DrumKind {
  return typeof value === 'string' && (DRUM_KINDS as readonly string[]).includes(value);
}

// --- Timing -------------------------------------------------------------------

// Swing moves notes that sit on the offbeat eighth later by swing * 0.5 beats.
// On-beat notes and sixteenths stay on the grid. Result: 0..maxSwingDelayBeats.
export function swingDelayBeats(feel: TrackFeel, beat: number): number {
  if (!Number.isFinite(beat)) return 0;
  const swing = clamp(feel.swing, 0, FEEL_BOUNDS.maxSwing);
  if (swing <= 0) return 0;
  const frac = ((beat % 1) + 1) % 1;
  if (frac < 0.45 || frac > 0.55) return 0;
  return swing * 0.5;
}

// Human timing offset in seconds: a seeded jitter plus a small laid-back bias.
// Pads stay exactly on the grid. Result stays inside [-jitter, jitter + laidBack].
export function humanTimingSeconds(feel: TrackFeel, layer: LayerId, seed: number, bar: number, beat: number): number {
  if (!(layer in TIMING_FACTOR)) return 0;
  if (layer === 'pad') return 0;
  const jitter = clamp(feel.jitterSeconds, 0, FEEL_BOUNDS.maxJitterSeconds);
  const laidBack = clamp(feel.laidBackSeconds, 0, FEEL_BOUNDS.maxLaidBackSeconds);
  const spread = (rand01(seed, bar, beat, LAYER_INDEX[layer]) * 2 - 1) * jitter * TIMING_FACTOR[layer];
  const back = laidBack * BACK_FACTOR[layer];
  return clamp(spread + back, -jitter, jitter + laidBack);
}

// --- Velocity and accents -----------------------------------------------------

// Additive velocity gain for a beat: strongest on beat 1, then beat 3, then
// beats 2 and 4, with a small lift on offbeat eighths. Depends on phrase position.
export function accentGainAt(feel: TrackFeel, layer: LayerId, beat: number, bar: number): number {
  if (!(layer in ACCENT_FACTOR) || !Number.isFinite(beat)) return 0;
  const gain = clamp(feel.accentGain, 0, FEEL_BOUNDS.maxAccentGain);
  if (gain <= 0) return 0;
  const inBar = ((beat % 4) + 4) % 4;
  let level = 0;
  if (isNear(inBar, 0)) level = 1;
  else if (isNear(inBar, 2)) level = 0.65;
  else if (isNear(inBar, 1) || isNear(inBar, 3)) level = 0.35;
  else if (isNear(inBar, 0.5) || isNear(inBar, 1.5) || isNear(inBar, 2.5) || isNear(inBar, 3.5)) level = 0.12;
  if (level === 0) return 0;
  const phrase = ((Math.trunc(bar) % 4) + 4) % 4;
  const phraseScale = phrase === 0 ? 1.05 : phrase === 3 ? 0.92 : 1;
  return gain * level * ACCENT_FACTOR[layer] * phraseScale;
}

// Shapes a note velocity with seeded spread and beat accents. A silent note
// stays silent; a sounding note stays inside [minVelocity, maxVelocity].
export function shapeVelocity(feel: TrackFeel, layer: LayerId, velocity: number, seed: number, bar: number, beat: number): number {
  if (!Number.isFinite(velocity) || velocity <= 0) return 0;
  if (!(layer in DYNAMICS_FACTOR)) return clamp(velocity, FEEL_BOUNDS.minVelocity, FEEL_BOUNDS.maxVelocity);
  const dynamics = clamp(feel.dynamics, 0, FEEL_BOUNDS.maxDynamics);
  const spread = (rand01(seed, bar, beat, LAYER_INDEX[layer], 17) * 2 - 1) * dynamics * DYNAMICS_FACTOR[layer];
  const accent = accentGainAt(feel, layer, beat, bar);
  const scale = clamp(1 + spread + accent, FEEL_BOUNDS.minVelocityScale, FEEL_BOUNDS.maxVelocityScale);
  return clamp(velocity * scale, FEEL_BOUNDS.minVelocity, FEEL_BOUNDS.maxVelocity);
}

// --- Note lengths -------------------------------------------------------------

// Shapes a note length in beats. Pad, rhythm and bells keep their written length;
// lead keeps a share set by legato with a little variation; bass and pluck are
// shortened a touch by detach. Result stays inside [0.5, 1.08] * beats.
export function shapeNoteLength(feel: TrackFeel, layer: LayerId, beats: number, seed: number, bar: number, beat: number): number {
  if (!Number.isFinite(beats) || beats <= 0) return 0;
  if (!(layer in LAYER_INDEX)) return beats;
  const legato = clamp(feel.legato, FEEL_BOUNDS.minLegato, FEEL_BOUNDS.maxLegato);
  const detach = clamp(feel.detach, 0, FEEL_BOUNDS.maxDetach);
  let scale = 1;
  if (layer === 'lead') {
    scale = legato * (0.94 + 0.06 * rand01(seed, bar, beat, LAYER_INDEX[layer], 29));
  } else if (layer === 'bass') {
    scale = 1 - detach * 0.7 + (detach > 0 ? 0.07 * rand01(seed, bar, beat, LAYER_INDEX[layer], 31) : 0);
  } else if (layer === 'pluck') {
    scale = 1 - detach * 0.5 + (detach > 0 ? 0.05 * rand01(seed, bar, beat, LAYER_INDEX[layer], 37) : 0);
  }
  return clamp(beats * scale, beats * FEEL_BOUNDS.minLengthScale, beats * FEEL_BOUNDS.maxLengthScale);
}

// --- Lead ornaments -----------------------------------------------------------

export interface OrnamentOptions {
  seed: number;
  bar: number;
  // Total beats in a bar; defaults to 4 (all tracks use 4/4).
  barBeats?: number;
  // Chord tones of the bar (for example the arp pool). Neighbours are picked
  // from this pool when one sits close enough; otherwise a whole-tone neighbour.
  pool?: readonly number[];
}

// Ornaments for a single lead note, chosen by the feel chances and the seed.
// Grace notes sit just before the note; turns sit inside a long note.
export function leadOrnaments(
  feel: TrackFeel,
  note: Pick<LeadNote, 'beat' | 'midi' | 'beats' | 'velocity'>,
  options: OrnamentOptions,
): LeadOrnament[] {
  const out: LeadOrnament[] = [];
  if (!Number.isFinite(note.beat) || !Number.isFinite(note.midi) || !Number.isFinite(note.beats) || !Number.isFinite(note.velocity)) {
    return out;
  }
  const grace = clamp(feel.ornament.graceChance, 0, 1);
  const turn = clamp(feel.ornament.turnChance, 0, 1);
  if (grace <= 0 && turn <= 0) return out;
  const barBeats = clamp(options.barBeats ?? 4, 0.5, 16);
  const noteEnd = note.beat + note.beats;
  if (note.beat < -1e-6 || noteEnd > barBeats + 1e-6) return out;

  const pool = (options.pool ?? []).filter((midi) => Number.isFinite(midi)).sort((a, b) => a - b);
  const neighbour = (direction: 1 | -1): number => {
    const limit = FEEL_BOUNDS.maxOrnamentMidiChange;
    if (pool.length > 0) {
      if (direction > 0) {
        const above = pool.find((midi) => midi > note.midi && midi - note.midi <= limit);
        if (above !== undefined) return above;
      } else {
        for (let i = pool.length - 1; i >= 0; i -= 1) {
          const below = pool[i];
          if (below < note.midi && note.midi - below <= limit) return below;
        }
      }
    }
    return note.midi + direction * 2;
  };

  const roll = rand01(options.seed, options.bar, note.beat, note.midi, 41);

  // Grace note: one short chord neighbour just before the note. Short notes
  // (down to 0.2 beats, as in the boogie lead line) can still take a grace.
  if (grace > 0 && note.beats >= 0.2 && note.beat >= 0.25 && roll < grace) {
    out.push({
      kind: 'grace',
      beat: Math.max(0, note.beat - 0.25),
      midi: clamp(neighbour(1), 0, 127),
      beats: 0.16,
      velocity: clamp(note.velocity * 0.55, FEEL_BOUNDS.minOrnamentVelocity, 0.6),
    });
    return out;
  }

  // Turn: upper and lower chord neighbours inside the last half beat of a long note.
  if (turn > 0 && note.beats >= 1.25 && roll > 1 - turn) {
    const start = noteEnd - 0.5;
    if (start >= note.beat + 0.25 && start >= 0 && noteEnd <= barBeats) {
      out.push({
        kind: 'turn',
        beat: start,
        midi: clamp(neighbour(1), 0, 127),
        beats: 0.24,
        velocity: clamp(note.velocity * 0.5, FEEL_BOUNDS.minOrnamentVelocity, 0.55),
      });
      out.push({
        kind: 'turn',
        beat: start + 0.24,
        midi: clamp(neighbour(-1), 0, 127),
        beats: 0.24,
        velocity: clamp(note.velocity * 0.46, FEEL_BOUNDS.minOrnamentVelocity, 0.5),
      });
    }
  }
  return out;
}

// Ornaments for a whole bar: capped by maxPerBar, sorted, and never overlapping
// another ornament. Turns stay inside their host note. A grace note sits just
// before its note, so it may sound over the short tail of the note before it
// (lead notes are played detached); it still never overlaps a note that runs
// past its target's beat.
export function ornamentsForBar(
  feel: TrackFeel,
  notes: readonly LeadNote[],
  options: OrnamentOptions,
): LeadOrnament[] {
  const max = Math.min(FEEL_BOUNDS.maxOrnamentsPerBar, Math.max(0, Math.trunc(feel.ornament.maxPerBar)));
  if (max === 0 || notes.length === 0) return [];
  const sorted = [...notes].sort((a, b) => a.beat - b.beat);
  const accepted: LeadOrnament[] = [];
  const overlaps = (aBeat: number, aBeats: number, bBeat: number, bBeats: number): boolean =>
    aBeat < bBeat + bBeats - 1e-9 && bBeat < aBeat + aBeats - 1e-9;

  for (let i = 0; i < sorted.length && accepted.length < max; i += 1) {
    const candidates = leadOrnaments(feel, sorted[i], options);
    for (const candidate of candidates) {
      if (accepted.length >= max) break;
      let clash = false;
      for (let j = 0; j < sorted.length; j += 1) {
        if (j === i) continue;
        // A grace may play over the tail of a note that ends before its target starts.
        if (candidate.kind === 'grace' && sorted[j].beat + sorted[j].beats <= sorted[i].beat + 1e-9) continue;
        if (overlaps(candidate.beat, candidate.beats, sorted[j].beat, sorted[j].beats)) {
          clash = true;
          break;
        }
      }
      if (!clash) {
        for (const other of accepted) {
          if (overlaps(candidate.beat, candidate.beats, other.beat, other.beats)) {
            clash = true;
            break;
          }
        }
      }
      if (!clash) accepted.push(candidate);
    }
  }
  return accepted.sort((a, b) => a.beat - b.beat);
}

// --- Drum fills ---------------------------------------------------------------

// A fill on the last bar of every feel.fill.everyBars bars. Hits are 16th notes
// that build into the next downbeat, use only the track's own kit, and end on
// the first allowed kind for a clear turnaround. Disabled when everyBars,
// maxHits or level is zero. All values stay inside the fill bounds.
export function phraseFill(feel: TrackFeel, bar: number, barBeats: number, seed = 0): DrumFillHit[] {
  if (!Number.isFinite(bar) || !Number.isFinite(barBeats) || barBeats < 0.5) return [];
  const every = Math.trunc(feel.fill.everyBars);
  if (!(every > 0)) return [];
  const norm = ((Math.trunc(bar) % every) + every) % every;
  if (norm !== every - 1) return [];
  const maxHits = Math.min(FEEL_BOUNDS.maxFillHits, Math.max(0, Math.trunc(feel.fill.maxHits)));
  if (maxHits === 0) return [];
  const kinds = feel.fill.kinds.filter((kind) => isDrumKind(kind));
  if (kinds.length === 0) return [];
  const level = clamp(feel.fill.level, 0, FEEL_BOUNDS.maxFillLevel);
  if (level <= 0) return [];

  const hits: DrumFillHit[] = [];
  for (let i = 0; i < maxHits; i += 1) {
    const beat = barBeats - (maxHits - i) * 0.25;
    if (beat < -1e-9) continue;
    const isLast = i === maxHits - 1;
    const pick = Math.min(kinds.length - 1, Math.floor(rand01(seed, bar, i, 53) * kinds.length));
    const kind = isLast ? kinds[0] : kinds[pick];
    const growth = 0.75 + 0.25 * ((i + 1) / maxHits);
    const lift = 0.9 + 0.2 * rand01(seed, bar, i, 59);
    const velocity = clamp(0.9 * level * growth * lift, FEEL_BOUNDS.minFillVelocity, FEEL_BOUNDS.maxFillVelocity);
    const hit: DrumFillHit = { kind, beat: Math.max(0, beat), velocity };
    if (kind === 'hat' && rand01(seed, bar, i, 61) > 0.6) hit.open = true;
    hits.push(hit);
  }
  return hits;
}
