import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOUNDS } from '../../src/audio/synth';
import { TRANSPORT_CUE_SOUNDS } from '../../src/audio/transportVoices';

// QA note: this pack is checked into public/audio by scripts/gen-audio.ts.
// Re-run `bun run scripts/gen-audio.ts` after changing a recipe.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const AUDIO_DIR = path.join(ROOT, 'public', 'audio');
const MANIFEST_PATH = path.join(AUDIO_DIR, 'manifest.json');
const GENERATOR_PATH = path.join(ROOT, 'scripts', 'gen-audio.ts');

const SOUND_NAMES = Object.keys(SOUNDS);
const CUE_IDS = Object.keys(TRANSPORT_CUE_SOUNDS);
const LOOP_IDS = [
  'truck-diesel-idle',
  'truck-diesel-loaded',
  'train-clack',
  'ship-low-engine',
  'aircraft-prop',
  'aircraft-jet',
];
const AMBIENCE_IDS = ['water', 'town', 'industry', 'night'];
const ONE_SHOT_IDS = [...SOUND_NAMES, ...CUE_IDS];
const ALL_IDS = [...ONE_SHOT_IDS, ...LOOP_IDS, ...AMBIENCE_IDS];
const SAMPLE_RATE = 48000;
const MAX_PEAK_DBFS = -1;
const MAX_PACK_BYTES = 10 * 1000 * 1000;
const CC0 = 'CC0-1.0';

interface KeyEntry {
  category: string;
  loop: boolean;
  gain: number;
  duration: number;
  license: string;
  files: string[];
}

interface Manifest {
  version: number;
  generator: string;
  seed: number;
  license: string;
  sampleRate: number;
  bitDepth: number;
  channels: number;
  totalBytes: number;
  keys: Record<string, KeyEntry>;
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;

interface WavInfo {
  bytes: number;
  samples: number;
  peakDbfs: number;
  rmsDbfs: number;
  dcOffset: number;
  seamJump: number;
  maxStep: number;
  duration: number;
}

const wavCache = new Map<string, WavInfo>();

function parseWav(file: string, loop: boolean): WavInfo {
  const key = `${file}:${loop ? 'loop' : 'shot'}`;
  const cached = wavCache.get(key);
  if (cached) return cached;
  const buf = readFileSync(path.join(AUDIO_DIR, file));
  expect(buf.length).toBeGreaterThan(44);
  expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
  expect(buf.readUInt32LE(4)).toBe(buf.length - 8);
  expect(buf.toString('ascii', 8, 12)).toBe('WAVE');
  expect(buf.toString('ascii', 12, 16)).toBe('fmt ');
  expect(buf.readUInt32LE(16)).toBe(16);
  expect(buf.readUInt16LE(20)).toBe(1); // PCM
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const byteRate = buf.readUInt32LE(28);
  const blockAlign = buf.readUInt16LE(32);
  const bitDepth = buf.readUInt16LE(34);
  expect(channels).toBe(1);
  expect(sampleRate).toBe(SAMPLE_RATE);
  expect(bitDepth).toBe(16);
  expect(blockAlign).toBe(2);
  expect(byteRate).toBe(96000);
  expect(buf.toString('ascii', 36, 40)).toBe('data');
  const dataSize = buf.readUInt32LE(40);
  expect(dataSize).toBeGreaterThan(0);
  expect(dataSize % 2).toBe(0);
  expect(buf.length).toBe(44 + dataSize);
  const samples = dataSize / 2;

  let peak = 0;
  let sum = 0;
  let sumsq = 0;
  let first = 0;
  let last = 0;
  let prev = 0;
  let maxStep = 0;
  for (let i = 0; i < samples; i++) {
    const s = buf.readInt16LE(44 + i * 2);
    if (i === 0) first = s;
    last = s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sum += s;
    sumsq += s * s;
    if (loop && i > 0) {
      const step = Math.abs(s - prev);
      if (step > maxStep) maxStep = step;
    }
    prev = s;
  }
  const info: WavInfo = {
    bytes: buf.length,
    samples,
    peakDbfs: 20 * Math.log10(Math.max(peak, 1) / 32768),
    rmsDbfs: 20 * Math.log10(Math.max(Math.sqrt(sumsq / samples), 1e-9) / 32768),
    dcOffset: sum / samples / 32768,
    seamJump: loop ? Math.abs(last - first) / 32768 : 0,
    maxStep: maxStep / 32768,
    duration: samples / sampleRate,
  };
  wavCache.set(key, info);
  return info;
}

describe('AUD-041 generated audio pack', () => {
  test('manifest lists metadata, CC0 license and every required key', () => {
    expect(manifest.version).toBe(1);
    expect(manifest.generator).toBe('scripts/gen-audio.ts');
    expect(manifest.sampleRate).toBe(SAMPLE_RATE);
    expect(manifest.bitDepth).toBe(16);
    expect(manifest.channels).toBe(1);
    expect(manifest.license).toBe(CC0);
    expect(Number.isInteger(manifest.seed)).toBe(true);
    expect(manifest.seed).toBeGreaterThan(0);
    expect(Object.keys(manifest.keys).sort()).toEqual([...ALL_IDS].sort());
    for (const [key, entry] of Object.entries(manifest.keys)) {
      expect(key.length).toBeGreaterThan(0);
      expect(entry.license).toBe(CC0);
      expect(Array.isArray(entry.files)).toBe(true);
      expect(entry.files.length).toBeGreaterThan(0);
      expect(new Set(entry.files).size).toBe(entry.files.length);
      expect(typeof entry.gain).toBe('number');
      expect(entry.gain).toBeGreaterThan(0);
      expect(entry.gain).toBeLessThanOrEqual(1);
      expect(entry.duration).toBeGreaterThan(0);
    }
  });

  test('one-shot keys have 2-3 distinct variants and loop keys are flagged', () => {
    for (const key of [...SOUND_NAMES, ...CUE_IDS]) {
      const entry = manifest.keys[key];
      expect(entry.loop).toBe(false);
      expect(entry.category === 'oneShot' || entry.category === 'transportCue').toBe(true);
      expect(entry.files.length).toBeGreaterThanOrEqual(2);
      expect(entry.files.length).toBeLessThanOrEqual(3);
      const a = readFileSync(path.join(AUDIO_DIR, entry.files[0]));
      const b = readFileSync(path.join(AUDIO_DIR, entry.files[1]));
      expect(a.equals(b)).toBe(false);
    }
    for (const key of LOOP_IDS) {
      const entry = manifest.keys[key];
      expect(entry.loop).toBe(true);
      expect(entry.category).toBe('loop');
      expect(entry.files.length).toBeGreaterThanOrEqual(1);
    }
    for (const key of AMBIENCE_IDS) {
      const entry = manifest.keys[key];
      expect(entry.loop).toBe(true);
      expect(entry.category).toBe('ambience');
      expect(entry.files.length).toBeGreaterThanOrEqual(1);
    }
  });

  test('every referenced WAV exists once and every WAV on disk is listed', () => {
    const listed = Object.values(manifest.keys).flatMap((entry) => entry.files);
    expect(new Set(listed).size).toBe(listed.length);
    const onDisk = readdirSync(AUDIO_DIR)
      .filter((name) => name.endsWith('.wav'))
      .sort();
    expect(onDisk).toEqual([...listed].sort());
    expect(existsSync(MANIFEST_PATH)).toBe(true);
    for (const file of listed) expect(existsSync(path.join(AUDIO_DIR, file))).toBe(true);
  });

  test('WAV headers, durations, peak levels, DC offset and pack size pass limits', () => {
    let wavBytes = 0;
    for (const [key, entry] of Object.entries(manifest.keys)) {
      const isLoop = entry.loop;
      for (const file of entry.files) {
        const info = parseWav(file, isLoop);
        expect(info.peakDbfs).toBeLessThanOrEqual(MAX_PEAK_DBFS + 1e-6);
        expect(info.peakDbfs).toBeGreaterThan(-8);
        expect(info.rmsDbfs).toBeGreaterThan(-45);
        expect(info.rmsDbfs).toBeLessThan(0);
        expect(Math.abs(info.dcOffset)).toBeLessThan(0.002);
        expect(Math.abs(info.duration - entry.duration)).toBeLessThan(0.002);
        if (isLoop) {
          expect(entry.duration).toBeGreaterThanOrEqual(2);
          expect(entry.duration).toBeLessThanOrEqual(4);
          expect(info.duration).toBeGreaterThanOrEqual(1.999);
          expect(info.duration).toBeLessThanOrEqual(4.001);
        } else {
          expect(entry.duration).toBeGreaterThan(0.02);
          expect(entry.duration).toBeLessThanOrEqual(2);
          expect(info.duration).toBeLessThanOrEqual(2);
        }
        wavBytes += info.bytes;
      }
    }
    expect(wavBytes).toBeLessThanOrEqual(MAX_PACK_BYTES);
  });

  test('loop seams are continuous', () => {
    for (const key of [...LOOP_IDS, ...AMBIENCE_IDS]) {
      for (const file of manifest.keys[key].files) {
        const info = parseWav(file, true);
        expect(info.seamJump).toBeLessThanOrEqual(0.02);
        // The seam step must not stand out from the largest normal sample step.
        expect(info.seamJump).toBeLessThanOrEqual(Math.max(0.02, info.maxStep));
      }
    }
  });

  test('generator is code only: fixed seed, node imports, no network or random', () => {
    const src = readFileSync(GENERATOR_PATH, 'utf8');
    expect(src).toContain('const SEED = 41041;');
    expect(src.includes('Math.random(')).toBe(false);
    expect(src.includes('fetch(')).toBe(false);
    const imports = [...src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const mod of imports) expect(mod.startsWith('node:')).toBe(true);
  });
});
