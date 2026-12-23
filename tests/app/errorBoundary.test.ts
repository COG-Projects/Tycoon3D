import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createErrorBoundary } from '../../src/app/errorBoundary';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('live-loop error boundary', () => {
  test('a frame sub-step throw shows one toast, logs once and the other steps keep running', () => {
    const toasts: Array<{ text: string; kind?: string }> = [];
    const logs: Array<{ message: string; error: unknown }> = [];
    const boundary = createErrorBoundary({
      notify: (text, kind) => toasts.push({ text, kind }),
      log: (message, error) => logs.push({ message, error }),
    });
    const ran: string[] = [];
    let frames = 0;
    const boom = new Error('renderer exploded');

    const runFrame = (frameIndex: number): void => {
      for (const step of ['camera', 'tick', 'render', 'hud'] as const) {
        boundary.run(`frame.${step}`, () => {
          ran.push(`${frameIndex}:${step}`);
          if (step === 'render' && frameIndex === 0) throw boom;
        });
      }
      frames += 1;
      if (frames < 3) runFrame(frameIndex + 1);
    };
    runFrame(0);

    expect(frames).toBe(3);
    expect(ran.filter((entry) => entry.endsWith(':hud'))).toHaveLength(3);
    expect(ran.filter((entry) => entry.endsWith(':render'))).toHaveLength(3);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.kind).toBe('error');
    expect(toasts[0]?.text).toContain('frame.render');
    expect(toasts[0]?.text).toContain('renderer exploded');
    expect(toasts[0]?.text).toContain('The game keeps running.');
    expect(logs).toHaveLength(1);
    expect(logs[0]?.error).toBe(boom);
    expect(logs[0]?.message).toBe(toasts[0]?.text);
    expect(boundary.failures).toBe(1);
    expect(boundary.reports).toBe(1);
  });

  test('guard wraps HUD handlers, passes arguments and dedupes repeated failures', () => {
    const toasts: string[] = [];
    const logs: string[] = [];
    const boundary = createErrorBoundary({
      notify: (text) => toasts.push(text),
      log: (message, error) => logs.push(`${message}::${String(error)}`),
    });

    const add = boundary.guard('hud.onSpeed', (value: number, scale: number) => value * scale);
    expect(add(4, 3)).toBe(12);

    const broken = boundary.guard('hud.onSave', () => {
      throw new Error('disk full');
    });
    expect(broken()).toBeUndefined();
    expect(broken()).toBeUndefined();
    expect(toasts).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(toasts[0]).toContain('hud.onSave');
    expect(toasts[0]).toContain('disk full');
    expect(boundary.failures).toBe(2);
    expect(boundary.reports).toBe(1);

    // A different failing handler gets its own single toast and log line.
    const brokenToast = boundary.guard('hud.events.update', () => {
      throw new TypeError('hud update failed');
    });
    expect(brokenToast()).toBeUndefined();
    expect(toasts).toHaveLength(2);
    expect(logs).toHaveLength(2);
    expect(toasts[1]).toContain('hud.events.update');
    expect(logs[1]).toContain('TypeError: hud update failed');
    expect(boundary.failures).toBe(3);
    expect(boundary.reports).toBe(2);
  });

  test('run returns values, reports non-Error throws and never throws from notify or log', () => {
    const toasts: string[] = [];
    const boundary = createErrorBoundary({
      notify: (text) => {
        toasts.push(text);
        throw new Error('toast failed');
      },
      log: () => {
        throw new Error('logger failed');
      },
    });
    expect(boundary.run('frame.tick', () => 41 + 1)).toBe(42);
    expect(
      boundary.run('frame.hud', () => {
        throw 'plain failure';
      }),
    ).toBeUndefined();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('frame.hud: plain failure');
    expect(boundary.failures).toBe(1);
    expect(boundary.reports).toBe(1);

    const fallback = createErrorBoundary({ scope: 'Live loop', log: () => {} });
    expect(
      fallback.run('frame.camera', () => {
        throw { name: 'AbortError' };
      }),
    ).toBeUndefined();
    expect(fallback.reports).toBe(1);

    // reset clears the dedupe set and counters.
    boundary.reset();
    expect(boundary.failures).toBe(0);
    expect(boundary.reports).toBe(0);
    expect(
      boundary.run('frame.hud', () => {
        throw 'plain failure';
      }),
    ).toBeUndefined();
    expect(toasts).toHaveLength(2);
  });

  test('main.ts guards the frame sub-steps and HUD handlers with the boundary', () => {
    const source = read('../../src/main.ts');
    expect(source).toContain('createLiveErrorBoundary({');
    expect(source).not.toContain('createErrorBoundary({');
    expect(source).toContain('stepSimTick(actions, errorBoundary);');
    expect(source).not.toContain("errorBoundary.run('frame.tick'");
    expect(source).not.toContain('actions.tick();');
    expect(source).toContain("errorBoundary.run('frame.render'");
    expect(source).toContain("errorBoundary.run('frame.hud'");
    expect(source).toContain("errorBoundary.run('hud.onSave'");
    expect(source).toContain("errorBoundary.guard('hud.events.update'");
    expect(source).toContain('wireHudEvents({ hud: eventHud, sim, events: wiring.ui.events });');
    expect(source.lastIndexOf('requestAnimationFrame(frame)')).toBeGreaterThan(
      source.indexOf("errorBoundary.run('frame.hud'"),
    );
    const simWiring = read('../../src/app/wiring/sim.ts');
    expect(simWiring).toContain("from '../errorBoundary'");
    expect(simWiring).toContain('export function createLiveErrorBoundary(');
    expect(simWiring).toContain('createErrorBoundary(options)');
    expect(simWiring).toContain('export function stepSimTick(');
    expect(simWiring).toContain("boundary.run('frame.tick', () => {");
    expect(simWiring).toContain('actions.tick();');
  });

  test('error boundary module is plain TypeScript without DOM, WebGL or Three.js', () => {
    const source = read('../../src/app/errorBoundary.ts');
    expect(source).not.toMatch(/from\s+['"]three/);
    expect(source).not.toMatch(/from\s+['"][^'"]*\/render\//);
    expect(source).not.toMatch(/\b(document|window|HTMLCanvasElement|WebGLRenderingContext)\b/);
  });
});
