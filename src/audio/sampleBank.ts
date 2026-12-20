// Generated sample bank for Tycoon 3D (AUD-042).
//
// Loads public/audio/manifest.json and the generated WAV files after the
// AudioContext exists, decodes them with decodeAudioData and caches the
// AudioBuffers. Loading is fire-and-forget: it never blocks the first gesture
// and never throws. A missing manifest, a 404 or a corrupt WAV leaves that key
// unavailable, so AudioEngine.play keeps the synth fallback.

export const SAMPLE_MANIFEST_URL = '/audio/manifest.json';
// Allowed playback rate bounds for sample cues.
export const SAMPLE_PITCH_MIN = 0.5;
export const SAMPLE_PITCH_MAX = 2;
// Small per-play random pitch and gain changes on top of the cue options.
export const SAMPLE_PITCH_JITTER = 0.03;
export const SAMPLE_GAIN_JITTER_DB = 1.5;
// Sample cues are mastered near full scale; this trim matches them to the
// synthesized one-shot cue level on the shared effects bus.
export const SAMPLE_CUE_TRIM = 0.32;
export const SAMPLE_DEFAULT_CONCURRENCY = 4;

export interface SampleKeyEntry {
  readonly files: readonly string[];
  readonly loop: boolean;
  readonly gain: number;
  readonly duration: number;
  readonly license?: string;
  readonly category?: string;
}

export interface SampleManifest {
  readonly sampleRate?: number;
  readonly bitDepth?: number;
  readonly license?: string;
  readonly keys: Readonly<Record<string, SampleKeyEntry>>;
}

export interface DecodedSample {
  readonly key: string;
  readonly variant: number;
  readonly file: string;
  readonly buffer: AudioBuffer;
  readonly duration: number;
  readonly gain: number;
  readonly loop: boolean;
}

export type SampleFetch = (url: string) => Promise<Response>;

export interface SampleBankOptions {
  readonly manifestUrl?: string;
  readonly fetch?: SampleFetch;
  readonly maxConcurrent?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

export function clampSamplePitch(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(SAMPLE_PITCH_MIN, Math.min(SAMPLE_PITCH_MAX, value));
}

export function samplePitchJitter(random: () => number): number {
  return 1 + (clamp01(random()) * 2 - 1) * SAMPLE_PITCH_JITTER;
}

export function sampleGainJitter(random: () => number): number {
  const db = (clamp01(random()) * 2 - 1) * SAMPLE_GAIN_JITTER_DB;
  return Math.pow(10, db / 20);
}

// Resolve a manifest file name next to the manifest URL, e.g.
// ('/audio/manifest.json', 'uiClick-1.wav') -> '/audio/uiClick-1.wav'.
export function resolveSampleUrl(manifestUrl: string, file: string): string {
  const clean = manifestUrl.split(/[?#]/)[0] ?? manifestUrl;
  const slash = clean.lastIndexOf('/');
  const dir = slash >= 0 ? clean.slice(0, slash + 1) : '';
  const encoded = file
    .replace(/^\.?\//, '')
    .split('/')
    .filter((part) => part.length > 0 && part !== '.' && part !== '..')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `${dir}${encoded}`;
}

function parseKeyEntry(raw: unknown): SampleKeyEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const files = Array.isArray(data.files)
    ? data.files.filter((file): file is string => typeof file === 'string' && file.trim().length > 0)
    : [];
  if (files.length === 0) return null;
  const gain = typeof data.gain === 'number' && Number.isFinite(data.gain) && data.gain > 0 ? data.gain : 1;
  const duration =
    typeof data.duration === 'number' && Number.isFinite(data.duration) && data.duration > 0 ? data.duration : 0;
  return {
    files,
    loop: data.loop === true,
    gain,
    duration,
    license: typeof data.license === 'string' ? data.license : undefined,
    category: typeof data.category === 'string' ? data.category : undefined,
  };
}

// decodeAudioData supports both the promise form and the older callback form.
function decodeSample(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (buffer: AudioBuffer | null | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(buffer ?? null);
    };
    try {
      if (typeof ctx.decodeAudioData !== 'function') {
        finish(null);
        return;
      }
      const result = ctx.decodeAudioData(
        data,
        (buffer) => finish(buffer),
        () => finish(null),
      );
      if (result && typeof result.then === 'function') {
        result.then(
          (buffer) => finish(buffer),
          () => finish(null),
        );
      }
    } catch {
      finish(null);
    }
  });
}

interface KeyState {
  readonly meta: SampleKeyEntry;
  readonly samples: DecodedSample[];
}

interface LoadTask {
  readonly key: string;
  readonly variant: number;
  readonly file: string;
  readonly meta: SampleKeyEntry;
}

export class SampleBank {
  private readonly manifestUrl: string;
  private readonly fetchFn: SampleFetch | null;
  private readonly maxConcurrent: number;
  private manifestValue: SampleManifest | null = null;
  private readonly states = new Map<string, KeyState>();
  private readonly cursors = new Map<string, number>();
  private loadPromise: Promise<void> | null = null;
  private settled = false;
  private failed = false;

  constructor(options: SampleBankOptions = {}) {
    this.manifestUrl = options.manifestUrl ?? SAMPLE_MANIFEST_URL;
    this.fetchFn =
      options.fetch ??
      (typeof globalThis.fetch === 'function' ? (url: string) => globalThis.fetch(url) : null);
    const rawConcurrency = options.maxConcurrent;
    this.maxConcurrent =
      typeof rawConcurrency === 'number' && Number.isFinite(rawConcurrency) && rawConcurrency >= 1
        ? Math.floor(rawConcurrency)
        : SAMPLE_DEFAULT_CONCURRENCY;
  }

  getManifest(): SampleManifest | null {
    return this.manifestValue;
  }

  // True after the first load() call settled, whether it succeeded or failed.
  isSettled(): boolean {
    return this.settled;
  }

  // True when the manifest was missing, invalid or could not be fetched.
  isFailed(): boolean {
    return this.failed;
  }

  // True when loading settled and at least one sample decoded.
  isLoaded(): boolean {
    return this.settled && this.sampleCount() > 0;
  }

  has(key: string): boolean {
    return (this.states.get(key)?.samples.length ?? 0) > 0;
  }

  // Decoded variants for a key, in manifest file order (variant 0, 1, 2).
  variants(key: string): readonly DecodedSample[] {
    return this.states.get(key)?.samples ?? [];
  }

  keys(): string[] {
    return Array.from(this.states.keys()).filter((key) => this.has(key));
  }

  sampleCount(): number {
    let count = 0;
    for (const state of this.states.values()) count += state.samples.length;
    return count;
  }

  resetCursors(): void {
    this.cursors.clear();
  }

  // Next variant without moving the round-robin cursor.
  peek(key: string): DecodedSample | null {
    const list = this.states.get(key)?.samples;
    if (!list || list.length === 0) return null;
    const cursor = (this.cursors.get(key) ?? 0) % list.length;
    return list[cursor] ?? null;
  }

  // Round-robin variant pick for a key. Returns null while the key is absent.
  get(key: string): DecodedSample | null {
    const list = this.states.get(key)?.samples;
    if (!list || list.length === 0) return null;
    const cursor = (this.cursors.get(key) ?? 0) % list.length;
    const sample = list[cursor] ?? null;
    this.cursors.set(key, (cursor + 1) % list.length);
    return sample;
  }

  // Start (or join) the background load. The returned promise always resolves;
  // it never rejects on a missing manifest, a 404 or a corrupt WAV.
  load(ctx: BaseAudioContext): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.runLoad(ctx)
        .catch(() => {
          this.failed = true;
        })
        .finally(() => {
          this.settled = true;
        });
    }
    return this.loadPromise;
  }

  private async runLoad(ctx: BaseAudioContext | null | undefined): Promise<void> {
    if (!ctx || typeof ctx !== 'object' || typeof ctx.decodeAudioData !== 'function') {
      this.failed = true;
      return;
    }
    const fetcher = this.fetchFn;
    if (!fetcher) {
      this.failed = true;
      return;
    }
    let response: Response;
    try {
      response = await fetcher(this.manifestUrl);
    } catch {
      this.failed = true;
      return;
    }
    if (!response || !response.ok) {
      this.failed = true;
      return;
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      this.failed = true;
      return;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      this.failed = true;
      return;
    }
    const rawKeys = (data as { keys?: unknown }).keys;
    if (!rawKeys || typeof rawKeys !== 'object' || Array.isArray(rawKeys)) {
      this.failed = true;
      return;
    }
    const parsed: Array<{ key: string; meta: SampleKeyEntry }> = [];
    for (const [key, rawEntry] of Object.entries(rawKeys as Record<string, unknown>)) {
      const meta = parseKeyEntry(rawEntry);
      if (!meta) continue;
      this.states.set(key, { meta, samples: [] });
      parsed.push({ key, meta });
    }
    this.manifestValue = data as SampleManifest;
    if (parsed.length === 0) return;

    const tasks: LoadTask[] = [];
    for (const { key, meta } of parsed) {
      meta.files.forEach((file, variant) => tasks.push({ key, variant, file, meta }));
    }
    let next = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= tasks.length) return;
        const task = tasks[index];
        if (!task) return;
        await this.loadOne(ctx, fetcher, task);
      }
    };
    const workers: Array<Promise<void>> = [];
    const workerCount = Math.min(this.maxConcurrent, tasks.length);
    for (let i = 0; i < workerCount; i++) workers.push(worker());
    await Promise.all(workers);

    for (const state of this.states.values()) {
      state.samples.sort((a, b) => a.variant - b.variant);
    }
  }

  private async loadOne(ctx: BaseAudioContext, fetcher: SampleFetch, task: LoadTask): Promise<void> {
    try {
      const url = resolveSampleUrl(this.manifestUrl, task.file);
      const response = await fetcher(url);
      if (!response || !response.ok) return;
      const data = await response.arrayBuffer();
      if (!data || data.byteLength < 44) return;
      const buffer = await decodeSample(ctx, data);
      if (!buffer) return;
      const bufferDuration = typeof buffer.duration === 'number' && Number.isFinite(buffer.duration) ? buffer.duration : 0;
      const duration = bufferDuration > 0 ? bufferDuration : task.meta.duration;
      if (!(duration > 0)) return;
      const state = this.states.get(task.key);
      if (!state) return;
      state.samples.push({
        key: task.key,
        variant: task.variant,
        file: task.file,
        buffer,
        duration,
        gain: task.meta.gain,
        loop: task.meta.loop,
      });
    } catch {
      // Skip a missing or corrupt file; the key keeps its synth fallback.
    }
  }
}
