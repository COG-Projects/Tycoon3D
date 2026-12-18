import type { SoundName, SoundPlayOptions } from './synth';

// Release-scale voice limits for Tycoon 3D (AUD-008).
//
// One-shot cues share a small pool of voices. This limiter owns the global
// voice cap, the per-sound voice cap and the per-sound cooldown that used to
// live inline in AudioEngine. The engine calls tryPlay() before it schedules a
// synth voice; a denied request creates no Web Audio nodes. Finished voices are
// pruned by the audio clock, and empty per-sound lists are removed, so the
// limiter stays bounded over a long soak with many trucks, trains, ships and
// planes.

// At most this many one-shot cue voices sound at once across the whole game.
export const GLOBAL_VOICE_LIMIT = 8;

export const VOICE_LIMIT_BOUNDS = Object.freeze({
  minGlobal: 1,
  maxGlobal: 16,
  minPerSound: 1,
  maxPerSound: 8,
  maxCooldownMs: 10_000,
  maxDurationSeconds: 30,
});

export interface VoiceRule {
  readonly maxVoices: number;
  readonly cooldownMs: number;
  readonly duration?: number;
  readonly durationFor?: (opts: SoundPlayOptions) => number;
}

export interface VoiceGrant {
  readonly name: SoundName;
  readonly when: number;
  readonly end: number;
}

export interface VoiceLimitStats {
  readonly active: number;
  readonly granted: number;
  readonly denied: number;
  readonly deniedByGlobal: number;
  readonly deniedBySoundCap: number;
  readonly deniedByCooldown: number;
  readonly trackedSounds: number;
  readonly trackedCooldowns: number;
}

interface VoiceSlot {
  readonly name: SoundName;
  readonly end: number;
}

function finite(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  return Math.max(min, Math.min(max, Math.round(finite(value, fallback))));
}

function positiveDuration(rule: VoiceRule, opts: SoundPlayOptions): number {
  let raw: number;
  if (rule.durationFor) {
    try {
      raw = rule.durationFor(opts);
    } catch {
      raw = rule.duration ?? 0;
    }
  } else {
    raw = rule.duration ?? 0;
  }
  return Math.max(0, Math.min(VOICE_LIMIT_BOUNDS.maxDurationSeconds, finite(raw, 0)));
}

export class VoiceLimiter {
  private readonly globalMax: number;
  private voices: VoiceSlot[] = [];
  private readonly soundEnds = new Map<SoundName, number[]>();
  private readonly lastPlayed = new Map<SoundName, number>();
  private granted = 0;
  private deniedByGlobal = 0;
  private deniedBySoundCap = 0;
  private deniedByCooldown = 0;

  constructor(globalMax: number = GLOBAL_VOICE_LIMIT) {
    this.globalMax = clampInt(
      globalMax,
      VOICE_LIMIT_BOUNDS.minGlobal,
      VOICE_LIMIT_BOUNDS.maxGlobal,
      GLOBAL_VOICE_LIMIT,
    );
  }

  get maxVoices(): number {
    return this.globalMax;
  }

  // Drop finished voices and empty per-sound lists for the given audio time.
  prune(now: number): void {
    if (this.voices.length > 0) {
      this.voices = this.voices.filter((voice) => voice.end > now);
    }
    for (const [name, ends] of this.soundEnds) {
      const live = ends.filter((end) => end > now);
      if (live.length === 0) this.soundEnds.delete(name);
      else if (live.length !== ends.length) this.soundEnds.set(name, live);
    }
  }

  activeCount(now?: number): number {
    if (now !== undefined) this.prune(now);
    return this.voices.length;
  }

  activeFor(name: SoundName, now?: number): number {
    if (now !== undefined) this.prune(now);
    return this.soundEnds.get(name)?.length ?? 0;
  }

  lastPlayedAt(name: SoundName): number | undefined {
    return this.lastPlayed.get(name);
  }

  cooldownRemainingMs(name: SoundName, cooldownMs: number, now: number): number {
    const last = this.lastPlayed.get(name);
    if (last === undefined) return 0;
    const cool = Math.max(0, Math.min(VOICE_LIMIT_BOUNDS.maxCooldownMs, finite(cooldownMs, 0))) / 1000;
    return Math.max(0, last + cool - now) * 1000;
  }

  // Reserve one voice for a cue. Returns the timing grant on success, or null
  // when a cap or cooldown denies it. Denied calls never schedule synth nodes.
  tryPlay(
    name: SoundName,
    rule: VoiceRule,
    opts: SoundPlayOptions = {},
    now: number,
    when: number = now,
  ): VoiceGrant | null {
    const t = Math.max(0, finite(now, 0));
    this.prune(t);

    if (this.voices.length >= this.globalMax) {
      this.deniedByGlobal += 1;
      return null;
    }

    const maxForSound = clampInt(
      rule.maxVoices,
      VOICE_LIMIT_BOUNDS.minPerSound,
      VOICE_LIMIT_BOUNDS.maxPerSound,
      VOICE_LIMIT_BOUNDS.minPerSound,
    );
    let ends = this.soundEnds.get(name);
    if (!ends) {
      ends = [];
      this.soundEnds.set(name, ends);
    }
    if (ends.length >= maxForSound) {
      this.deniedBySoundCap += 1;
      return null;
    }

    const cooldownSeconds =
      Math.max(0, Math.min(VOICE_LIMIT_BOUNDS.maxCooldownMs, finite(rule.cooldownMs, 0))) / 1000;
    const last = this.lastPlayed.get(name);
    if (last !== undefined && t - last < cooldownSeconds) {
      this.deniedByCooldown += 1;
      return null;
    }

    const start = finite(when, t);
    const duration = positiveDuration(rule, opts);
    const end = start + duration;
    ends.push(end);
    this.voices.push({ name, end });
    this.lastPlayed.set(name, t);
    this.granted += 1;
    return { name, when: start, end };
  }

  // Clear voices, cooldowns and counters (for a fresh load or tests).
  reset(): void {
    this.voices = [];
    this.soundEnds.clear();
    this.lastPlayed.clear();
    this.granted = 0;
    this.deniedByGlobal = 0;
    this.deniedBySoundCap = 0;
    this.deniedByCooldown = 0;
  }

  stats(): VoiceLimitStats {
    return {
      active: this.voices.length,
      granted: this.granted,
      denied: this.deniedByGlobal + this.deniedBySoundCap + this.deniedByCooldown,
      deniedByGlobal: this.deniedByGlobal,
      deniedBySoundCap: this.deniedBySoundCap,
      deniedByCooldown: this.deniedByCooldown,
      trackedSounds: this.soundEnds.size,
      trackedCooldowns: this.lastPlayed.size,
    };
  }
}
