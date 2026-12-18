// VIS-014 render performance instrumentation. Plain TypeScript, no Three.js runtime import.
//
// RenderPerfMonitor keeps a rolling window of frame times and draw-call snapshots. A frame
// source exposes WebGLRenderer-style info: { render: { calls, triangles, lines, points },
// memory: { geometries, textures } }. The probe can wrap any renderer-like object so the
// renderer exposes frame time, fps and draw-call counts without changing its draw path.

export interface RenderStatsSnapshot {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly lines: number;
  readonly points: number;
  readonly geometries: number;
  readonly textures: number;
}

export const EMPTY_RENDER_STATS: RenderStatsSnapshot = Object.freeze({
  drawCalls: 0,
  triangles: 0,
  lines: 0,
  points: 0,
  geometries: 0,
  textures: 0,
});

export interface RenderInfoLike {
  readonly render?: {
    readonly calls?: number;
    readonly triangles?: number;
    readonly lines?: number;
    readonly points?: number;
  };
  readonly memory?: {
    readonly geometries?: number;
    readonly textures?: number;
  };
}

export interface RendererLike {
  readonly info?: RenderInfoLike;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function snapshotRenderInfo(info: RenderInfoLike | null | undefined): RenderStatsSnapshot {
  if (!info || typeof info !== 'object') return EMPTY_RENDER_STATS;
  const render = info.render ?? {};
  const memory = info.memory ?? {};
  return {
    drawCalls: count(render.calls),
    triangles: count(render.triangles),
    lines: count(render.lines),
    points: count(render.points),
    geometries: count(memory.geometries),
    textures: count(memory.textures),
  };
}

export function readRendererStats(renderer: RendererLike | null | undefined): RenderStatsSnapshot {
  return snapshotRenderInfo(renderer?.info);
}

export interface FrameStats {
  readonly frames: number;
  readonly avgFps: number;
  readonly minFps: number;
  readonly avgFrameTimeMs: number;
  readonly minFrameTimeMs: number;
  readonly maxFrameTimeMs: number;
  readonly p95FrameTimeMs: number;
  readonly jankFrames: number;
  readonly jankPercent: number;
}

const EMPTY_FRAME_STATS: FrameStats = Object.freeze({
  frames: 0,
  avgFps: 0,
  minFps: 0,
  avgFrameTimeMs: 0,
  minFrameTimeMs: 0,
  maxFrameTimeMs: 0,
  p95FrameTimeMs: 0,
  jankFrames: 0,
  jankPercent: 0,
});

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1));
  return sorted[index] ?? 0;
}

// Summarize frame time samples in milliseconds. Samples at or below 20 ms count as smooth;
// frames above the jank threshold are counted as jank.
export function summarizeFrameTimes(
  samples: readonly number[],
  options: { readonly jankMs?: number } = {},
): FrameStats {
  const valid = samples.filter((sample) => typeof sample === 'number' && Number.isFinite(sample) && sample > 0);
  if (valid.length === 0) return EMPTY_FRAME_STATS;
  const jankMs =
    typeof options.jankMs === 'number' && Number.isFinite(options.jankMs) && options.jankMs > 0
      ? options.jankMs
      : 20;
  const total = valid.reduce((sum, sample) => sum + sample, 0);
  const avgFrame = total / valid.length;
  const minFrame = Math.min(...valid);
  const maxFrame = Math.max(...valid);
  const jankFrames = valid.filter((sample) => sample > jankMs).length;
  return {
    frames: valid.length,
    avgFps: avgFrame > 0 ? 1000 / avgFrame : 0,
    minFps: maxFrame > 0 ? 1000 / maxFrame : 0,
    avgFrameTimeMs: avgFrame,
    minFrameTimeMs: minFrame,
    maxFrameTimeMs: maxFrame,
    p95FrameTimeMs: percentile(valid, 0.95),
    jankFrames,
    jankPercent: (jankFrames / valid.length) * 100,
  };
}

export interface RenderPerfReport {
  readonly frames: FrameStats;
  readonly stats: RenderStatsSnapshot;
  readonly frameTimeMs: number;
  readonly fps: number;
  readonly drawCalls: number;
}

export interface RenderPerfOptions {
  // Maximum frame samples kept for the rolling report.
  readonly windowSize?: number;
  // Frames slower than this are counted as jank. Default 20 ms.
  readonly jankMs?: number;
  // Largest delta accepted as a frame time. Big pauses (tab hidden) reset the clock instead.
  readonly maxDeltaMs?: number;
}

// Rolling render performance monitor. Feed it frame timestamps or deltas and draw-call
// snapshots; it exposes the latest frame time, fps and draw-call counts plus an averaged report.
export class RenderPerfMonitor {
  private readonly windowSize: number;
  private readonly jankMs: number;
  private readonly maxDeltaMs: number;
  private readonly samples: number[] = [];
  private lastTimestamp: number | null = null;
  private latestFrameTimeMs = 0;
  private latestStats: RenderStatsSnapshot = EMPTY_RENDER_STATS;
  private totalFrames = 0;

  constructor(options: RenderPerfOptions = {}) {
    const windowSize = options.windowSize;
    this.windowSize = Number.isInteger(windowSize) && (windowSize as number) > 0 ? (windowSize as number) : 120;
    this.jankMs =
      typeof options.jankMs === 'number' && Number.isFinite(options.jankMs) && options.jankMs > 0
        ? options.jankMs
        : 20;
    this.maxDeltaMs =
      typeof options.maxDeltaMs === 'number' && Number.isFinite(options.maxDeltaMs) && options.maxDeltaMs > 0
        ? options.maxDeltaMs
        : 250;
  }

  get frameTimeMs(): number {
    return this.latestFrameTimeMs;
  }

  get fps(): number {
    return this.latestFrameTimeMs > 0 ? 1000 / this.latestFrameTimeMs : 0;
  }

  get drawCalls(): number {
    return this.latestStats.drawCalls;
  }

  get triangles(): number {
    return this.latestStats.triangles;
  }

  get stats(): RenderStatsSnapshot {
    return this.latestStats;
  }

  get frameCount(): number {
    return this.totalFrames;
  }

  // Feed a frame timestamp in milliseconds. Returns the frame delta or null when this is the
  // first timestamp or a pause longer than maxDeltaMs reset the clock.
  recordTimestamp(timestampMs: number, stats?: RenderStatsSnapshot | RenderInfoLike | null): number | null {
    if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return null;
    this.captureStats(stats);
    if (this.lastTimestamp === null) {
      this.lastTimestamp = timestampMs;
      return null;
    }
    const delta = timestampMs - this.lastTimestamp;
    this.lastTimestamp = timestampMs;
    if (!Number.isFinite(delta) || delta <= 0 || delta > this.maxDeltaMs) return null;
    return this.recordDelta(delta, stats);
  }

  // Feed a frame delta directly in milliseconds.
  recordDelta(deltaMs: number, stats?: RenderStatsSnapshot | RenderInfoLike | null): number | null {
    this.captureStats(stats);
    if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs) || deltaMs <= 0) return null;
    if (deltaMs > this.maxDeltaMs) return null;
    this.samples.push(deltaMs);
    if (this.samples.length > this.windowSize) this.samples.shift();
    this.latestFrameTimeMs = deltaMs;
    this.totalFrames += 1;
    return deltaMs;
  }

  private captureStats(stats?: RenderStatsSnapshot | RenderInfoLike | null): void {
    if (!stats) return;
    if (typeof (stats as RenderStatsSnapshot).drawCalls === 'number') {
      const snapshot = stats as RenderStatsSnapshot;
      this.latestStats = {
        drawCalls: count(snapshot.drawCalls),
        triangles: count(snapshot.triangles),
        lines: count(snapshot.lines),
        points: count(snapshot.points),
        geometries: count(snapshot.geometries),
        textures: count(snapshot.textures),
      };
      return;
    }
    this.latestStats = snapshotRenderInfo(stats as RenderInfoLike);
  }

  // Capture draw calls from a renderer-like object without recording a frame.
  captureRenderer(renderer: RendererLike | null | undefined): RenderStatsSnapshot {
    this.latestStats = readRendererStats(renderer);
    return this.latestStats;
  }

  get report(): RenderPerfReport {
    return {
      frames: summarizeFrameTimes(this.samples, { jankMs: this.jankMs }),
      stats: this.latestStats,
      frameTimeMs: this.latestFrameTimeMs,
      fps: this.fps,
      drawCalls: this.latestStats.drawCalls,
    };
  }

  reset(): void {
    this.samples.length = 0;
    this.lastTimestamp = null;
    this.latestFrameTimeMs = 0;
    this.latestStats = EMPTY_RENDER_STATS;
    this.totalFrames = 0;
  }
}

// Probe around a renderer-like object. Call beginFrame(timestamp) before drawing and
// endFrame() after drawing, or recordFrame(timestamp) when the caller owns the render call.
export class RendererPerfProbe {
  readonly monitor: RenderPerfMonitor;
  private readonly renderer: RendererLike | null;
  private frameStart: number | null = null;

  constructor(renderer?: RendererLike | null, options: RenderPerfOptions = {}) {
    this.renderer = renderer ?? null;
    this.monitor = new RenderPerfMonitor(options);
  }

  get frameTimeMs(): number {
    return this.monitor.frameTimeMs;
  }

  get fps(): number {
    return this.monitor.fps;
  }

  get drawCalls(): number {
    return this.monitor.drawCalls;
  }

  get triangles(): number {
    return this.monitor.triangles;
  }

  get report(): RenderPerfReport {
    return this.monitor.report;
  }

  beginFrame(nowMs: number): void {
    this.frameStart = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : null;
  }

  // Capture draw calls from the wrapped renderer and record the frame time since beginFrame.
  endFrame(nowMs?: number): RenderPerfReport {
    const stats = readRendererStats(this.renderer);
    const end =
      typeof nowMs === 'number' && Number.isFinite(nowMs)
        ? nowMs
        : typeof performance !== 'undefined'
          ? performance.now()
          : Date.now();
    if (this.frameStart !== null) {
      const delta = end - this.frameStart;
      this.monitor.recordDelta(delta, stats);
      this.frameStart = null;
    } else {
      this.monitor.captureRenderer(this.renderer);
    }
    return this.monitor.report;
  }

  // Record a frame directly from a timestamp. The first call only starts the clock.
  recordFrame(timestampMs: number): RenderPerfReport {
    this.monitor.recordTimestamp(timestampMs, readRendererStats(this.renderer));
    return this.monitor.report;
  }

  reset(): void {
    this.frameStart = null;
    this.monitor.reset();
  }
}

// Convenience wrapper used by renderer integrations and tests.
export function attachRendererPerf(
  renderer?: RendererLike | null,
  options: RenderPerfOptions = {},
): RendererPerfProbe {
  return new RendererPerfProbe(renderer, options);
}

export function createStubRenderStats(
  drawCalls: number,
  triangles: number,
  geometries = 0,
  textures = 0,
): RenderStatsSnapshot {
  return {
    drawCalls: count(drawCalls),
    triangles: count(triangles),
    lines: 0,
    points: 0,
    geometries: count(geometries),
    textures: count(textures),
  };
}
