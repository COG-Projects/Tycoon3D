import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FEEL,
  DRUM_KINDS,
  FEEL_BOUNDS,
  FEEL_LAYERS,
  FEEL_TRACK_IDS,
  TRACK_FEELS,
  accentGainAt,
  feelHash,
  getTrackFeel,
  humanTimingSeconds,
  isDrumKind,
  leadOrnaments,
  ornamentsForBar,
  phraseFill,
  rand01,
  shapeNoteLength,
  shapeVelocity,
  swingDelayBeats,
  type DrumKind,
  type TrackFeel,
} from '../../src/audio/musicFeel';
import { LAYER_IDS, TRACK_IDS, TRACKS, type LeadNote } from '../../src/audio/musicTracks';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const leadNote = (over: Partial<LeadNote> = {}): LeadNote => ({
  beat: 1,
  midi: 67,
  beats: 1,
  velocity: 0.8,
  ...over,
});

describe('music feel profiles', () => {
  test('every track has its own feel profile, all layers are covered and all values stay inside bounds', () => {
    expect(FEEL_TRACK_IDS).toEqual(TRACK_IDS);
    expect(FEEL_LAYERS).toEqual(LAYER_IDS);
    expect(FEEL_LAYERS).toEqual(['pad', 'bass', 'lead', 'pluck', 'rhythm', 'bells']);

    for (const id of TRACK_IDS) {
      const feel = TRACK_FEELS[id];
      expect(feel.trackId).toBe(id);
      expect(getTrackFeel(id)).toBe(feel);
      expect(feel.swing).toBeGreaterThanOrEqual(0);
      expect(feel.swing).toBeLessThanOrEqual(FEEL_BOUNDS.maxSwing);
      expect(feel.laidBackSeconds).toBeGreaterThanOrEqual(0);
      expect(feel.laidBackSeconds).toBeLessThanOrEqual(FEEL_BOUNDS.maxLaidBackSeconds);
      expect(feel.jitterSeconds).toBeGreaterThanOrEqual(0);
      expect(feel.jitterSeconds).toBeLessThanOrEqual(FEEL_BOUNDS.maxJitterSeconds);
      expect(feel.dynamics).toBeGreaterThanOrEqual(0);
      expect(feel.dynamics).toBeLessThanOrEqual(FEEL_BOUNDS.maxDynamics);
      expect(feel.accentGain).toBeGreaterThanOrEqual(0);
      expect(feel.accentGain).toBeLessThanOrEqual(FEEL_BOUNDS.maxAccentGain);
      expect(feel.legato).toBeGreaterThanOrEqual(FEEL_BOUNDS.minLegato);
      expect(feel.legato).toBeLessThanOrEqual(FEEL_BOUNDS.maxLegato);
      expect(feel.detach).toBeGreaterThanOrEqual(0);
      expect(feel.detach).toBeLessThanOrEqual(FEEL_BOUNDS.maxDetach);
      expect(feel.ornament.graceChance).toBeGreaterThanOrEqual(0);
      expect(feel.ornament.graceChance).toBeLessThanOrEqual(1);
      expect(feel.ornament.turnChance).toBeGreaterThanOrEqual(0);
      expect(feel.ornament.turnChance).toBeLessThanOrEqual(1);
      expect(Number.isInteger(feel.ornament.maxPerBar)).toBe(true);
      expect(feel.ornament.maxPerBar).toBeGreaterThanOrEqual(0);
      expect(feel.ornament.maxPerBar).toBeLessThanOrEqual(FEEL_BOUNDS.maxOrnamentsPerBar);
      expect(Number.isInteger(feel.fill.everyBars)).toBe(true);
      expect(feel.fill.everyBars).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(feel.fill.maxHits)).toBe(true);
      expect(feel.fill.maxHits).toBeGreaterThanOrEqual(0);
      expect(feel.fill.maxHits).toBeLessThanOrEqual(FEEL_BOUNDS.maxFillHits);
      expect(feel.fill.level).toBeGreaterThanOrEqual(0);
      expect(feel.fill.level).toBeLessThanOrEqual(FEEL_BOUNDS.maxFillLevel);
      expect(feel.fill.kinds.length).toBeGreaterThan(0);
      for (const kind of feel.fill.kinds) {
        expect(isDrumKind(kind)).toBe(true);
        // Every fill voice exists in the track's own kit, so a fill is never silent.
        expect(TRACKS[id].style.drums[kind]).not.toBeNull();
      }
    }

    // The profiles really differ: tempo and mood shape the performance.
    expect(new Set(FEEL_TRACK_IDS.map((id) => TRACK_FEELS[id].swing)).size).toBe(FEEL_TRACK_IDS.length);
    expect(TRACK_FEELS.harbor.swing).toBeGreaterThan(TRACK_FEELS.capital.swing);
    expect(TRACK_FEELS.capital.swing).toBeGreaterThan(TRACK_FEELS.night.swing);
    expect(TRACK_FEELS.night.laidBackSeconds).toBeGreaterThan(TRACK_FEELS.harbor.laidBackSeconds);
    expect(TRACK_FEELS.harbor.laidBackSeconds).toBeGreaterThan(TRACK_FEELS.boogie.laidBackSeconds);
    expect(TRACK_FEELS.boogie.dynamics).toBeGreaterThan(TRACK_FEELS.capital.dynamics);
    expect(TRACK_FEELS.boogie.fill.maxHits).toBeGreaterThan(TRACK_FEELS.capital.fill.maxHits);
    expect(TRACK_FEELS.night.fill.everyBars).toBeGreaterThan(TRACK_FEELS.capital.fill.everyBars);
    expect(TRACK_FEELS.harbor.ornament.graceChance).toBeGreaterThan(TRACK_FEELS.night.ornament.graceChance);

    // Unknown values get the neutral default: no swing, no movement, no ornaments, no fills.
    for (const bad of ['jazz', '', null, undefined, 7, {}]) {
      expect(getTrackFeel(bad)).toBe(DEFAULT_FEEL);
    }
    expect(DEFAULT_FEEL.trackId).toBe('default');
    expect(DEFAULT_FEEL.swing).toBe(0);
    expect(DEFAULT_FEEL.jitterSeconds).toBe(0);
    expect(DEFAULT_FEEL.dynamics).toBe(0);
    expect(DEFAULT_FEEL.accentGain).toBe(0);
    expect(DEFAULT_FEEL.legato).toBe(1);
    expect(DEFAULT_FEEL.ornament.maxPerBar).toBe(0);
    expect(DEFAULT_FEEL.fill.everyBars).toBe(0);
    expect(DEFAULT_FEEL.fill.maxHits).toBe(0);
    expect(DRUM_KINDS).toEqual(['kick', 'snare', 'hat', 'shaker', 'brush', 'thump']);

    // Profiles are frozen deep, so callers cannot change shared feel data.
    expect(Object.isFrozen(TRACK_FEELS.capital)).toBe(true);
    expect(Object.isFrozen(TRACK_FEELS.capital.fill)).toBe(true);
    expect(Object.isFrozen(TRACK_FEELS.capital.fill.kinds)).toBe(true);
    expect(Object.isFrozen(TRACK_FEELS.capital.ornament)).toBe(true);
    expect(Object.isFrozen(DEFAULT_FEEL)).toBe(true);
  });

  test('seeded randomness is deterministic, well spread and different across bars and beats', () => {
    expect(feelHash(1, 2, 3)).toBe(feelHash(1, 2, 3));
    expect(feelHash(1, 2, 3)).not.toBe(feelHash(1, 2, 4));
    expect(feelHash(1, 2, 3)).not.toBe(feelHash(2, 2, 3));
    expect(Number.isInteger(feelHash(1, 2, 3))).toBe(true);
    expect(feelHash(1, 2, 3)).toBeGreaterThanOrEqual(0);

    expect(rand01(9, 3, 1.5)).toBe(rand01(9, 3, 1.5));
    expect(rand01(9, 3, 1.5)).not.toBe(rand01(9, 4, 1.5));
    expect(rand01(9, 3, 1.5)).not.toBe(rand01(9, 3, 1.75));

    let sum = 0;
    const n = 4000;
    for (let i = 0; i < n; i += 1) {
      const value = rand01(42, i % 16, Math.floor(i / 16) * 0.25, i % 6);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      sum += value;
    }
    const mean = sum / n;
    expect(mean).toBeGreaterThan(0.46);
    expect(mean).toBeLessThan(0.54);

    const values = new Set<number>();
    for (let beat = 0; beat < 4; beat += 0.25) values.add(rand01(5, 3, beat, 2));
    expect(values.size).toBeGreaterThan(10);

    // Non-finite inputs never throw or return NaN.
    expect(Number.isFinite(rand01(Number.NaN, Number.POSITIVE_INFINITY))).toBe(true);
  });
});

describe('music feel timing', () => {
  test('swing delays only offbeat eighths, inside the bound and never past the next beat', () => {
    for (const id of FEEL_TRACK_IDS) {
      const feel = TRACK_FEELS[id];
      for (let beat = 0; beat < 4; beat += 0.25) {
        const delay = swingDelayBeats(feel, beat);
        if (Math.abs((beat % 1) - 0.5) < 1e-9) {
          expect(delay).toBeCloseTo(feel.swing * 0.5, 12);
          expect(delay).toBeGreaterThan(0);
          expect(beat + delay).toBeLessThan(beat + 0.5);
          expect(beat + delay + 0.25).toBeLessThanOrEqual(beat + 1);
        } else {
          expect(delay).toBe(0);
        }
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(FEEL_BOUNDS.maxSwingDelayBeats);
      }
    }
    // Negative beats, extreme feel values and bad input stay safe.
    expect(swingDelayBeats(TRACK_FEELS.harbor, -0.5)).toBeCloseTo(TRACK_FEELS.harbor.swing * 0.5, 12);
    expect(swingDelayBeats(TRACK_FEELS.harbor, -0.25)).toBe(0);
    const wild: TrackFeel = { ...TRACK_FEELS.capital, swing: 99 };
    expect(swingDelayBeats(wild, 0.5)).toBe(FEEL_BOUNDS.maxSwingDelayBeats);
    expect(swingDelayBeats({ ...TRACK_FEELS.capital, swing: -5 }, 0.5)).toBe(0);
    expect(swingDelayBeats(DEFAULT_FEEL, 0.5)).toBe(0);
    expect(swingDelayBeats(TRACK_FEELS.boogie, Number.NaN)).toBe(0);
  });

  test('human timing keeps pad on the grid, sits melodic layers behind the beat, and stays bounded', () => {
    for (const id of FEEL_TRACK_IDS) {
      const feel = TRACK_FEELS[id];
      for (const layer of LAYER_IDS) {
        const first = humanTimingSeconds(feel, layer, 7, 5, 1.5);
        expect(humanTimingSeconds(feel, layer, 7, 5, 1.5)).toBe(first);
        expect(Number.isFinite(first)).toBe(true);
        expect(Math.abs(first)).toBeLessThanOrEqual(feel.jitterSeconds + feel.laidBackSeconds);
        if (layer === 'pad') {
          expect(first).toBe(0);
        } else {
          expect(first).toBeGreaterThanOrEqual(-feel.jitterSeconds);
          expect(first).toBeLessThanOrEqual(feel.jitterSeconds + feel.laidBackSeconds);
        }
        // Every sample of the bar stays inside the same bounds.
        for (let bar = 0; bar < 16; bar += 1) {
          for (let beat = 0; beat < 4; beat += 0.5) {
            const offset = humanTimingSeconds(feel, layer, 3, bar, beat);
            expect(offset).toBeGreaterThanOrEqual(-feel.jitterSeconds);
            expect(offset).toBeLessThanOrEqual(feel.jitterSeconds + feel.laidBackSeconds);
          }
        }
      }

      // The lead sits later than the bass on average (laid-back feel), and later than zero.
      let leadSum = 0;
      let bassSum = 0;
      for (let bar = 0; bar < 64; bar += 1) {
        leadSum += humanTimingSeconds(feel, 'lead', 3, bar, 1);
        bassSum += humanTimingSeconds(feel, 'bass', 3, bar, 1);
      }
      expect(leadSum / 64).toBeGreaterThan(bassSum / 64);
      expect(leadSum / 64).toBeGreaterThan(0);

      // Every bar is a little different.
      const values = new Set<number>();
      for (let bar = 0; bar < 12; bar += 1) values.add(humanTimingSeconds(feel, 'lead', 3, bar, 1));
      expect(values.size).toBeGreaterThan(4);
    }

    // Extreme values clamp to the safe bounds.
    const wild: TrackFeel = { ...TRACK_FEELS.capital, jitterSeconds: 50, laidBackSeconds: 50 };
    for (const layer of LAYER_IDS) {
      const offset = humanTimingSeconds(wild, layer, 1, 2, 3);
      expect(offset).toBeGreaterThanOrEqual(-FEEL_BOUNDS.maxJitterSeconds);
      expect(offset).toBeLessThanOrEqual(FEEL_BOUNDS.maxJitterSeconds + FEEL_BOUNDS.maxLaidBackSeconds);
    }
    const negative: TrackFeel = { ...TRACK_FEELS.capital, jitterSeconds: -5, laidBackSeconds: -5 };
    expect(humanTimingSeconds(negative, 'lead', 1, 2, 3)).toBe(0);
  });
});

describe('music feel velocity and note lengths', () => {
  test('velocity shaping adds accents and dynamics, keeps silence silent and stays in bounds', () => {
    for (const id of FEEL_TRACK_IDS) {
      const feel = TRACK_FEELS[id];
      for (const layer of LAYER_IDS) {
        expect(shapeVelocity(feel, layer, 0, 1, 0, 0)).toBe(0);
        expect(shapeVelocity(feel, layer, -1, 1, 0, 0)).toBe(0);
        const down = shapeVelocity(feel, layer, 0.8, 1, 0, 0);
        expect(shapeVelocity(feel, layer, 0.8, 1, 0, 0)).toBe(down);
        expect(down).toBeGreaterThanOrEqual(FEEL_BOUNDS.minVelocity);
        expect(down).toBeLessThanOrEqual(FEEL_BOUNDS.maxVelocity);
        for (let bar = 0; bar < 8; bar += 1) {
          for (let beat = 0; beat < 4; beat += 0.25) {
            const value = shapeVelocity(feel, layer, 0.7, 11, bar, beat);
            expect(value).toBeGreaterThanOrEqual(FEEL_BOUNDS.minVelocity);
            expect(value).toBeLessThanOrEqual(FEEL_BOUNDS.maxVelocity);
          }
        }
        for (let beat = 0; beat < 4; beat += 0.25) {
          const gain = accentGainAt(feel, layer, beat, 0);
          expect(gain).toBeGreaterThanOrEqual(0);
          expect(gain).toBeLessThanOrEqual(FEEL_BOUNDS.maxAccentGain * 1.05 + 1e-9);
        }
      }

      // Downbeat notes are louder than offbeat sixteenths in the same layer.
      let downSum = 0;
      let offSum = 0;
      for (let bar = 0; bar < 32; bar += 1) {
        downSum += shapeVelocity(feel, 'lead', 0.8, 5, bar, 0);
        offSum += shapeVelocity(feel, 'lead', 0.8, 5, bar, 1.25);
      }
      expect(downSum / 32).toBeGreaterThan(offSum / 32 + 0.05);
      expect(accentGainAt(feel, 'lead', 0, 0)).toBeGreaterThan(accentGainAt(feel, 'lead', 0, 3));

      // Notes vary from bar to bar instead of staying flat.
      const values = new Set<number>();
      for (let bar = 0; bar < 12; bar += 1) values.add(shapeVelocity(feel, 'lead', 0.8, 5, bar, 0));
      expect(values.size).toBeGreaterThan(5);
      // Beyond half a beat the accent drops to zero.
      expect(accentGainAt(feel, 'lead', 0.25, 0)).toBe(0);
      expect(accentGainAt(feel, 'lead', 0.75, 0)).toBe(0);
    }

    // Extreme feel values clamp to the safe output range.
    const wild: TrackFeel = { ...TRACK_FEELS.boogie, dynamics: 9, accentGain: 9 };
    expect(shapeVelocity(wild, 'lead', 5, 1, 0, 0)).toBe(FEEL_BOUNDS.maxVelocity);
    expect(shapeVelocity(wild, 'lead', 0.001, 1, 0, 2.5)).toBeGreaterThanOrEqual(FEEL_BOUNDS.minVelocity);
    const negative: TrackFeel = { ...TRACK_FEELS.boogie, dynamics: -9, accentGain: -9 };
    expect(shapeVelocity(negative, 'lead', 1, 1, 0, 0)).toBeGreaterThanOrEqual(FEEL_BOUNDS.minVelocity);
    expect(shapeVelocity(TRACK_FEELS.boogie, 'lead', Number.NaN, 1, 0, 0)).toBe(0);
  });

  test('note lengths follow legato and detach, stay in bounds and keep pad and rhythm notes whole', () => {
    for (const id of FEEL_TRACK_IDS) {
      const feel = TRACK_FEELS[id];
      for (const layer of LAYER_IDS) {
        const length = shapeNoteLength(feel, layer, 1, 2, 4, 1);
        expect(shapeNoteLength(feel, layer, 1, 2, 4, 1)).toBe(length);
        expect(length).toBeGreaterThanOrEqual(FEEL_BOUNDS.minLengthScale);
        expect(length).toBeLessThanOrEqual(FEEL_BOUNDS.maxLengthScale);
        expect(shapeNoteLength(feel, layer, 0, 2, 4, 1)).toBe(0);
        expect(shapeNoteLength(feel, layer, -1, 2, 4, 1)).toBe(0);
        if (layer === 'pad' || layer === 'rhythm' || layer === 'bells') {
          expect(length).toBe(1);
        }
        if (layer === 'lead') {
          expect(length).toBeLessThan(1);
          expect(length).toBeGreaterThanOrEqual(feel.legato * 0.94 - 1e-12);
        }
        if (layer === 'bass' || layer === 'pluck') {
          expect(length).toBeLessThanOrEqual(1);
          expect(length).toBeGreaterThan(0.5);
        }
      }

      // Lead lengths vary a little between notes, and scale with the note duration.
      const values = new Set<number>();
      for (let beat = 0; beat < 4; beat += 0.25) values.add(shapeNoteLength(feel, 'lead', 1, 2, 4, beat));
      expect(values.size).toBeGreaterThan(3);
      expect(shapeNoteLength(feel, 'lead', 2, 2, 4, 1)).toBeCloseTo(2 * shapeNoteLength(feel, 'lead', 1, 2, 4, 1), 12);
    }

    const wild: TrackFeel = { ...TRACK_FEELS.capital, legato: 99, detach: 99 };
    expect(shapeNoteLength(wild, 'lead', 1, 1, 0, 0)).toBeLessThanOrEqual(FEEL_BOUNDS.maxLengthScale);
    expect(shapeNoteLength(wild, 'lead', 1, 1, 0, 0)).toBeGreaterThanOrEqual(FEEL_BOUNDS.minLengthScale);
    expect(shapeNoteLength(wild, 'bass', 1, 1, 0, 0)).toBeGreaterThanOrEqual(FEEL_BOUNDS.minLengthScale);
    const negative: TrackFeel = { ...TRACK_FEELS.capital, legato: -99, detach: -99 };
    const low = shapeNoteLength(negative, 'lead', 1, 1, 0, 0);
    expect(low).toBeGreaterThanOrEqual(FEEL_BOUNDS.minLengthScale);
    expect(low).toBeLessThanOrEqual(FEEL_BOUNDS.maxLengthScale);
    expect(shapeNoteLength(TRACK_FEELS.capital, 'lead', Number.NaN, 1, 0, 0)).toBe(0);
  });
});

describe('lead ornaments', () => {
  test('lead ornaments stay in the bar, in the chord, short and soft', () => {
    const feel = TRACK_FEELS.harbor;
    const pool = TRACKS.harbor.chords[0].arp;
    const options = { seed: 12, bar: 0, barBeats: 4, pool };
    const note = leadNote({ beat: 1, midi: 69, beats: 1, velocity: 0.8 });

    // Chances set to zero give nothing; so do short notes and notes on the bar line.
    expect(leadOrnaments({ ...feel, ornament: { ...feel.ornament, graceChance: 0, turnChance: 0 } }, note, options)).toEqual([]);
    expect(leadOrnaments(feel, leadNote({ beats: 0.1 }), options)).toEqual([]);
    // Short notes (down to 0.2 beats) can still take a grace.
    const shortGraceFeel: TrackFeel = { ...feel, ornament: { ...feel.ornament, graceChance: 1, turnChance: 0 } };
    const shortGrace = leadOrnaments(shortGraceFeel, leadNote({ beat: 1, beats: 0.2 }), options);
    expect(shortGrace.length).toBe(1);
    expect(shortGrace[0].kind).toBe('grace');
    expect(leadOrnaments(feel, leadNote({ beat: 0 }), options)).toEqual([]);
    expect(leadOrnaments(feel, leadNote({ beat: 3.5, beats: 1 }), options)).toEqual([]);
    expect(leadOrnaments(feel, leadNote({ beat: Number.NaN }), options)).toEqual([]);

    // Forced grace: one short chord neighbour just before the note.
    const graceFeel: TrackFeel = { ...feel, ornament: { graceChance: 1, turnChance: 0, maxPerBar: 3 } };
    const graces = leadOrnaments(graceFeel, note, options);
    expect(graces.length).toBe(1);
    const grace = graces[0];
    expect(grace.kind).toBe('grace');
    expect(grace.beat).toBeCloseTo(0.75, 12);
    expect(grace.beat).toBeGreaterThanOrEqual(0);
    expect(grace.beat + grace.beats).toBeLessThanOrEqual(note.beat);
    expect(grace.midi).toBeGreaterThan(note.midi);
    expect(grace.midi - note.midi).toBeLessThanOrEqual(FEEL_BOUNDS.maxOrnamentMidiChange);
    expect(pool).toContain(grace.midi);
    expect(grace.beats).toBeLessThanOrEqual(FEEL_BOUNDS.maxOrnamentBeats);
    expect(grace.velocity).toBeGreaterThanOrEqual(FEEL_BOUNDS.minOrnamentVelocity);
    expect(grace.velocity).toBeLessThanOrEqual(0.6);
    expect(leadOrnaments(graceFeel, note, options)).toEqual(graces);

    // Fallback without a chord pool: a whole-tone neighbour.
    const noPool = leadOrnaments(graceFeel, note, { seed: 12, bar: 0, barBeats: 4 })[0];
    expect(noPool.midi).toBe(note.midi + 2);

    // Forced turn: two short chord neighbours inside a long note.
    const turnFeel: TrackFeel = { ...feel, ornament: { graceChance: 0, turnChance: 1, maxPerBar: 3 } };
    const longNote = leadNote({ beat: 1.5, midi: 69, beats: 2, velocity: 0.7 });
    const turns = leadOrnaments(turnFeel, longNote, options);
    expect(turns.length).toBe(2);
    expect(turns.map((turn) => turn.kind)).toEqual(['turn', 'turn']);
    for (const turn of turns) {
      expect(turn.beat).toBeGreaterThanOrEqual(longNote.beat);
      expect(turn.beat + turn.beats).toBeLessThanOrEqual(longNote.beat + longNote.beats);
      expect(turn.beat + turn.beats).toBeLessThanOrEqual(4);
      expect(turn.midi).not.toBe(longNote.midi);
      expect(Math.abs(turn.midi - longNote.midi)).toBeLessThanOrEqual(FEEL_BOUNDS.maxOrnamentMidiChange);
      expect(pool).toContain(turn.midi);
      expect(turn.beats).toBeLessThanOrEqual(FEEL_BOUNDS.maxOrnamentBeats);
      expect(turn.velocity).toBeGreaterThanOrEqual(FEEL_BOUNDS.minOrnamentVelocity);
      expect(turn.velocity).toBeLessThanOrEqual(FEEL_BOUNDS.maxOrnamentVelocity);
    }
    expect(turns[0].midi).toBeGreaterThan(longNote.midi);
    expect(turns[1].midi).toBeLessThan(longNote.midi);
    expect(leadOrnaments(turnFeel, longNote, options)).toEqual(turns);

    // A turn needs room: a note shorter than 1.25 beats gets none.
    expect(leadOrnaments(turnFeel, leadNote({ beat: 1, beats: 1 }), options)).toEqual([]);
  });

  test('ornamentsForBar caps ornaments per bar, avoids clashes and is deterministic', () => {
    const feel: TrackFeel = { ...TRACK_FEELS.harbor, ornament: { graceChance: 1, turnChance: 0, maxPerBar: 1 } };
    const notes: LeadNote[] = [
      { beat: 0.5, midi: 69, beats: 0.5, velocity: 0.8 },
      { beat: 1.5, midi: 71, beats: 0.5, velocity: 0.8 },
      { beat: 2.5, midi: 69, beats: 0.5, velocity: 0.8 },
    ];
    const options = { seed: 4, bar: 2, barBeats: 4, pool: TRACKS.harbor.chords[0].arp };
    const result = ornamentsForBar(feel, notes, options);
    expect(result.length).toBe(1);
    expect(ornamentsForBar(feel, notes, options)).toEqual(result);

    const grace = result[0];
    expect(grace.kind).toBe('grace');
    expect(grace.beat).toBeCloseTo(0.25, 12);
    // A grace note never overlaps another lead note.
    for (const note of notes) {
      if (note.beat === 0.5) continue;
      const clash = grace.beat < note.beat + note.beats - 1e-9 && note.beat < grace.beat + grace.beats - 1e-9;
      expect(clash).toBe(false);
    }

    // With room for all three graces, each note gets one and none collide.
    const roomy = ornamentsForBar({ ...feel, ornament: { ...feel.ornament, maxPerBar: 3 } }, notes, options);
    expect(roomy.length).toBe(3);
    for (let i = 0; i < roomy.length; i += 1) {
      for (let j = i + 1; j < roomy.length; j += 1) {
        const clash =
          roomy[i].beat < roomy[j].beat + roomy[j].beats - 1e-9 &&
          roomy[j].beat < roomy[i].beat + roomy[i].beats - 1e-9;
        expect(clash).toBe(false);
      }
    }
    // A grace may sound over the tail of the note before it, but ends before its target.
    const legato: LeadNote[] = [
      { beat: 0, midi: 67, beats: 1, velocity: 0.8 },
      { beat: 1, midi: 69, beats: 0.5, velocity: 0.8 },
    ];
    const crowded = ornamentsForBar({ ...feel, ornament: { ...feel.ornament, maxPerBar: 3 } }, legato, options);
    expect(crowded.length).toBeGreaterThan(0);
    for (const grace of crowded) {
      expect(grace.kind).toBe('grace');
      expect(grace.beat).toBeCloseTo(0.75, 12);
      expect(grace.beat + grace.beats).toBeLessThanOrEqual(1);
    }

    // A grace still avoids a note that runs past its target's beat.
    const stacked: LeadNote[] = [
      { beat: 0.8, midi: 72, beats: 0.4, velocity: 0.8 },
      { beat: 1, midi: 69, beats: 0.5, velocity: 0.8 },
    ];
    const stackedOrnaments = ornamentsForBar({ ...feel, ornament: { ...feel.ornament, maxPerBar: 3 } }, stacked, options);
    // Only the first note gets a grace (at 0.55); the grace for the note at beat 1
    // would land on the note at beat 0.8 that runs to 1.2, so it is dropped.
    expect(stackedOrnaments.length).toBe(1);
    expect(stackedOrnaments[0].kind).toBe('grace');
    expect(stackedOrnaments[0].beat).toBeCloseTo(0.55, 12);
    expect(stackedOrnaments.some((ornament) => ornament.beat >= 0.7)).toBe(false);

    // Caps and empty inputs.
    expect(ornamentsForBar({ ...feel, ornament: { ...feel.ornament, maxPerBar: 0 } }, notes, options)).toEqual([]);
    expect(ornamentsForBar({ ...feel, ornament: { graceChance: 0, turnChance: 0, maxPerBar: 3 } }, notes, options)).toEqual([]);
    expect(ornamentsForBar({ ...feel, ornament: { ...feel.ornament, maxPerBar: 99 } }, notes, options).length).toBeLessThanOrEqual(
      FEEL_BOUNDS.maxOrnamentsPerBar,
    );
    expect(ornamentsForBar(feel, [], options)).toEqual([]);
  });
});

describe('drum fills', () => {
  test('phrase fills land only at phrase ends, use the kit of the track and stay bounded', () => {
    for (const id of FEEL_TRACK_IDS) {
      const feel = TRACK_FEELS[id];
      const every = feel.fill.everyBars;
      expect(every).toBeGreaterThan(0);
      for (let bar = 0; bar < every * 3; bar += 1) {
        const hits = phraseFill(feel, bar, 4, 7);
        const isFillBar = bar % every === every - 1;
        if (!isFillBar) {
          expect(hits).toEqual([]);
          continue;
        }
        expect(hits.length).toBeGreaterThan(0);
        expect(hits.length).toBeLessThanOrEqual(feel.fill.maxHits);
        expect(hits.length).toBeLessThanOrEqual(FEEL_BOUNDS.maxFillHits);
        for (const hit of hits) {
          expect(feel.fill.kinds).toContain(hit.kind);
          expect(isDrumKind(hit.kind)).toBe(true);
          expect(TRACKS[id].style.drums[hit.kind]).not.toBeNull();
          expect(hit.beat).toBeGreaterThanOrEqual(3);
          expect(hit.beat).toBeLessThan(4);
          expect(hit.velocity).toBeGreaterThanOrEqual(FEEL_BOUNDS.minFillVelocity);
          expect(hit.velocity).toBeLessThanOrEqual(FEEL_BOUNDS.maxFillVelocity);
        }
        // Deterministic, in time order, and ending on the first kind for a clear turnaround.
        expect(phraseFill(feel, bar, 4, 7)).toEqual(hits);
        for (let i = 1; i < hits.length; i += 1) expect(hits[i].beat).toBeGreaterThan(hits[i - 1].beat);
        expect(hits[hits.length - 1].kind).toBe(feel.fill.kinds[0]);
      }
      // The last bar of a phrase uses the full allowed hit count.
      expect(phraseFill(feel, every - 1, 4, 7).length).toBe(Math.min(feel.fill.maxHits, FEEL_BOUNDS.maxFillHits));
    }

    // Negative bars follow the same phrase rule and stay deterministic.
    expect(phraseFill(TRACK_FEELS.capital, -2, 4, 7)).toEqual([]);
    const negativeBar = phraseFill(TRACK_FEELS.capital, -1, 4, 7);
    expect(negativeBar.length).toBeGreaterThan(0);
    expect(phraseFill(TRACK_FEELS.capital, -1, 4, 7)).toEqual(negativeBar);

    // Disabled feel gives no fills.
    expect(phraseFill(DEFAULT_FEEL, 3, 4, 1)).toEqual([]);
    expect(phraseFill({ ...TRACK_FEELS.boogie, fill: { ...TRACK_FEELS.boogie.fill, everyBars: 0 } }, 3, 4, 1)).toEqual([]);
    expect(phraseFill({ ...TRACK_FEELS.boogie, fill: { ...TRACK_FEELS.boogie.fill, maxHits: 0 } }, 3, 4, 1)).toEqual([]);
    expect(phraseFill({ ...TRACK_FEELS.boogie, fill: { ...TRACK_FEELS.boogie.fill, level: 0 } }, 3, 4, 1)).toEqual([]);
    expect(phraseFill({ ...TRACK_FEELS.boogie, fill: { ...TRACK_FEELS.boogie.fill, kinds: [] } }, 3, 4, 1)).toEqual([]);

    // Extreme values clamp to the safe bounds, and unknown kinds are dropped.
    const wild: TrackFeel = {
      ...TRACK_FEELS.boogie,
      fill: { everyBars: 4, maxHits: 99, level: 99, kinds: ['snare', 'nope' as DrumKind] },
    };
    const wildHits = phraseFill(wild, 3, 4, 2);
    expect(wildHits.length).toBe(FEEL_BOUNDS.maxFillHits);
    for (const hit of wildHits) {
      expect(isDrumKind(hit.kind)).toBe(true);
      expect(hit.velocity).toBeLessThanOrEqual(FEEL_BOUNDS.maxFillVelocity);
      expect(hit.velocity).toBeGreaterThanOrEqual(FEEL_BOUNDS.minFillVelocity);
    }
    expect(phraseFill(TRACK_FEELS.boogie, 3, 4, 1)).toEqual(phraseFill(TRACK_FEELS.boogie, 3, 4, 1));

    // Different seeds give different fills (timing stays the same, voices and levels move).
    const variants = new Set<string>();
    for (let seed = 1; seed < 10; seed += 1) variants.add(JSON.stringify(phraseFill(TRACK_FEELS.boogie, 3, 4, seed)));
    expect(variants.size).toBeGreaterThan(1);
  });
});

describe('music feel purity', () => {
  test('feel module is pure: no Web Audio, DOM, timers, random or sim imports', () => {
    const src = stripComments(read('../../src/audio/musicFeel.ts'));
    expect(src).not.toMatch(/from '\.\.\/(sim|render|ui|app|data)\//);
    expect(src).not.toMatch(
      /\b(AudioContext|AudioNode|GainNode|OscillatorNode|window|document|localStorage|Math\.random|Date\.now|setTimeout|setInterval|performance)\b/,
    );
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
    expect([...new Set(imports)]).toEqual(['./musicTracks']);
    // Only one import from the track data module, and only LAYER_IDS is a runtime value.
    expect(src).toMatch(/import \{ LAYER_IDS, type LayerId, type LeadNote, type MusicTrackId \} from '\.\/musicTracks';/);
    // Every public helper is exported for the player to call.
    for (const name of [
      'getTrackFeel',
      'isDrumKind',
      'swingDelayBeats',
      'humanTimingSeconds',
      'accentGainAt',
      'shapeVelocity',
      'shapeNoteLength',
      'leadOrnaments',
      'ornamentsForBar',
      'phraseFill',
    ]) {
      expect(src).toContain(`export function ${name}`);
    }
  });
});
