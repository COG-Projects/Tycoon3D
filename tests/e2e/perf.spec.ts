import { expect, test, type Page } from '@playwright/test';
import { IS_PLAYWRIGHT_RUN } from './playwright-run';
import type { TestHooks, TestLoopPlan, TestSnapshot } from '../../src/app/testHooks';

// QA-063 browser frame-time probe. Loads the live game in Chromium, builds a
// deterministic heavy scenario (truck loop at 4x speed plus an extra road grid),
// samples requestAnimationFrame deltas for at least 10 s and prints p50/p95 frame
// time and FPS together with browser, platform, renderer string, viewport and an
// explicit software-rendering label. SwiftShader/llvmpipe numbers are CPU-emulated:
// this probe never claims real-GPU 60 fps from them.

const SAMPLE_MS = 10_000;
const EXTRA_ROAD_TILES = 100;
const EXTRA_ROAD_STEP = 2;
const EXTRA_ROAD_MIN_MONEY = 12_000;
const ORDER_PAIRS = 12;

interface FrameSample {
  readonly deltas: number[];
  readonly elapsedMs: number;
}

interface RendererInfo {
  readonly renderer: string;
  readonly vendor: string;
  readonly software: boolean;
  readonly softwareLabel: string;
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index]!;
}

function hooks(page: Page): Promise<TestHooks | null> {
  return page.evaluate(() => {
    const value = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
    return value ?? null;
  });
}

async function getSnapshot(page: Page): Promise<TestSnapshot> {
  return page.evaluate(() => {
    const value = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
    if (!value) throw new Error('E2E test hooks are not installed.');
    return value.snapshot();
  });
}

async function runHook<K extends keyof TestHooks>(
  page: Page,
  name: K,
  ...args: TestHooks[K] extends (...rest: infer A) => unknown ? A : never
): Promise<ReturnType<TestHooks[K]>> {
  return page.evaluate(
    ({ method, params }) => {
      const value = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
      if (!value) throw new Error('E2E test hooks are not installed.');
      const fn = value[method] as (...rest: unknown[]) => unknown;
      return fn.apply(value, params) as ReturnType<TestHooks[K]>;
    },
    { method: name, params: args as unknown[] },
  );
}

async function readRendererInfo(page: Page): Promise<RendererInfo> {
  const raw = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as
      | WebGLRenderingContext
      | WebGL2RenderingContext
      | null;
    if (!gl) return { renderer: 'unavailable (no WebGL context)', vendor: 'unavailable' };
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(
      gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? 'unknown',
    );
    const vendor = String(
      gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR) ?? 'unknown',
    );
    return { renderer, vendor };
  });
  const software = /swiftshader|llvmpipe|softpipe|software|mesa offscreen/i.test(
    `${raw.renderer} ${raw.vendor}`,
  );
  const softwareLabel = software
    ? 'software rendering (SwiftShader/llvmpipe emulation) — NOT real-GPU FPS and NOT a 60 fps claim'
    : 'renderer not identified as software — measured on the browser renderer above, not a certified 60 fps claim';
  return { ...raw, software, softwareLabel };
}

function sampleAnimationFrames(page: Page, durationMs: number): Promise<FrameSample> {
  return page.evaluate(
    (ms) =>
      new Promise<FrameSample>((resolve) => {
        const deltas: number[] = [];
        let start = 0;
        let last = 0;
        const step = (now: number): void => {
          if (start === 0) {
            start = now;
            last = now;
          } else {
            deltas.push(now - last);
            last = now;
          }
          if (now - start >= ms) resolve({ deltas, elapsedMs: now - start });
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    durationMs,
  );
}

if (IS_PLAYWRIGHT_RUN) {
  test('samples frame time in a deterministic heavy scenario and reports renderer, viewport and software label', async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console error: ${message.text()}`);
    });

    await page.goto('/?e2e=1');
    await expect.poll(async () => (await hooks(page)) !== null).toBe(true);
    await expect(page.locator('#menu-new-game')).toBeVisible();
    await page.locator('#menu-new-game').click();
    const skipGuide = page.locator('#onboarding-skip');
    if (await skipGuide.isVisible().catch(() => false)) await skipGuide.click();
    await expect(page.locator('#main-menu')).toBeHidden();
    await expect(page.locator('#top-bar')).toBeVisible();

    // Pause while building so the deterministic scenario setup is stable.
    await page.locator('#speed-controls [data-speed="0"]').click();
    await expect(page.locator('#speed-controls [data-speed="0"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect((await getSnapshot(page)).speed).toBe(0);

    // Scripted truck loop: shortest producer-to-buyer route from the test hooks.
    const plan: TestLoopPlan = await runHook(page, 'planLoop');
    expect(plan.road.length).toBeGreaterThan(0);
    expect(
      await runHook(
        page,
        'buildStation',
        plan.producer.stationTile.x,
        plan.producer.stationTile.y,
        plan.producer.orientation,
      ),
    ).toEqual({ ok: true });
    expect(
      await runHook(
        page,
        'buildStation',
        plan.buyer.stationTile.x,
        plan.buyer.stationTile.y,
        plan.buyer.orientation,
      ),
    ).toEqual({ ok: true });
    for (const tile of plan.road) {
      expect(await runHook(page, 'buildRoadTile', tile.x, tile.y)).toEqual({ ok: true });
    }
    expect(
      await runHook(page, 'buildDepot', plan.depotTile.x, plan.depotTile.y, plan.depotOrientation),
    ).toEqual({ ok: true });
    expect(await runHook(page, 'buyTruck', plan.depotTile.x, plan.depotTile.y)).toEqual({ ok: true });
    for (let i = 0; i < ORDER_PAIRS; i++) {
      const producer = plan.producer.stationTile;
      const buyer = plan.buyer.stationTile;
      expect(await runHook(page, 'addOrder', producer.x, producer.y)).toEqual({ ok: true });
      expect(await runHook(page, 'addOrder', buyer.x, buyer.y)).toEqual({ ok: true });
    }

    // Extra deterministic road grid on a fixed scan of the map for heavier rendering load.
    const extraRoads = await page.evaluate(
      ({ max, step, minMoney }) => {
        const api = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
        if (!api) throw new Error('E2E test hooks are not installed.');
        let built = 0;
        let attempts = 0;
        for (let y = step; y < 200 && built < max && attempts < 1200; y += step) {
          for (let x = step; x < 200 && built < max && attempts < 1200; x += step) {
            attempts += 1;
            if (api.snapshot().money < minMoney) return built;
            if (api.buildRoadTile(x, y).ok) built += 1;
          }
        }
        return built;
      },
      { max: EXTRA_ROAD_TILES, step: EXTRA_ROAD_STEP, minMoney: EXTRA_ROAD_MIN_MONEY },
    );

    const built = await getSnapshot(page);
    expect(built.truck).not.toBeNull();
    expect(built.truck!.orderCount).toBe(ORDER_PAIRS * 2);
    expect(built.roads).toBeGreaterThanOrEqual(plan.road.length + extraRoads);

    // Run the heavy scenario at 4x speed while sampling animation frames.
    await page.locator('#speed-controls [data-speed="4"]').click();
    await expect(page.locator('#speed-controls [data-speed="4"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const before = await getSnapshot(page);
    expect(before.speed).toBe(4);
    await expect
      .poll(async () => (await getSnapshot(page)).totalTicks, { timeout: 15_000 })
      .toBeGreaterThan(before.totalTicks);

    const sample = await sampleAnimationFrames(page, SAMPLE_MS);
    const after = await getSnapshot(page);
    expect(after.totalTicks).toBeGreaterThan(before.totalTicks);
    expect(sample.elapsedMs).toBeGreaterThanOrEqual(SAMPLE_MS);
    expect(sample.deltas.length).toBeGreaterThan(0);

    const sorted = [...sample.deltas].sort((a, b) => a - b);
    const meanMs = sample.deltas.reduce((sum, delta) => sum + delta, 0) / sample.deltas.length;
    const p50Ms = percentile(sorted, 0.5);
    const p95Ms = percentile(sorted, 0.95);
    const avgFps = 1000 / meanMs;
    const p50Fps = 1000 / p50Ms;
    const p95Fps = 1000 / p95Ms;

    const renderer = await readRendererInfo(page);
    const viewport = page.viewportSize() ?? { width: 0, height: 0 };
    const browserLabel = `${browser.browserType().name()} ${browser.version()}`;
    const platformLabel = `${process.platform} ${process.arch}`;
    const lines = [
      `[perf] Browser: ${browserLabel}`,
      `[perf] Platform: ${platformLabel}`,
      `[perf] Renderer: ${renderer.renderer} (vendor: ${renderer.vendor})`,
      `[perf] Viewport: ${viewport.width}x${viewport.height}`,
      `[perf] Rendering: ${renderer.software ? 'SOFTWARE RENDERING' : 'non-software renderer'} — ${renderer.softwareLabel}`,
      `[perf] Scenario: deterministic truck loop at 4x, ${built.stations.length} stops, ${built.roads} roads (${plan.road.length} loop + ${extraRoads} extra), ${built.truck!.orderCount} orders`,
      `[perf] Samples: ${sample.deltas.length} frame deltas over ${sample.elapsedMs.toFixed(1)} ms`,
      `[perf] Frame time p50: ${p50Ms.toFixed(2)} ms (${p50Fps.toFixed(1)} fps)`,
      `[perf] Frame time p95: ${p95Ms.toFixed(2)} ms (${p95Fps.toFixed(1)} fps)`,
      `[perf] FPS (average from mean frame time): ${avgFps.toFixed(1)} fps (mean ${meanMs.toFixed(2)} ms)`,
    ];
    for (const line of lines) console.log(line);
    testInfo.annotations.push({ type: 'perf', description: lines.join(' | ') });

    // Sanity checks only: no frame-rate threshold is asserted here, and software
    // rendering numbers are never presented as real-GPU 60 fps.
    expect(Number.isFinite(p50Ms) && p50Ms > 0).toBe(true);
    expect(Number.isFinite(p95Ms) && p95Ms >= p50Ms).toBe(true);
    expect(Number.isFinite(avgFps) && avgFps > 0).toBe(true);
    expect(renderer.renderer.length).toBeGreaterThan(0);
    expect(viewport.width).toBeGreaterThan(0);
    expect(viewport.height).toBeGreaterThan(0);
    expect(renderer.softwareLabel).toContain('NOT');
    const printed = lines.join('\n');
    expect(printed).toContain('[perf] Browser:');
    expect(printed).toContain('[perf] Platform:');
    expect(printed).toContain('[perf] Renderer:');
    expect(printed).toContain('[perf] Viewport:');
    if (renderer.software) {
      expect(printed).toContain('SOFTWARE RENDERING');
      expect(printed).not.toContain('real-GPU 60 fps');
    }
    expect(errors).toEqual([]);
  });
}
