// Live-loop error boundary for the app entry point (FND-038).
//
// Plain TypeScript, no DOM or WebGL. The boundary wraps frame sub-steps and HUD handlers so a
// single throw shows one toast, logs once and lets the frame loop and the rest of the game keep
// running. Repeated identical failures (same label and error text) are reported once until the
// boundary is reset, so a step that throws every frame does not spam the player or the console.

export type ErrorBoundaryToastKind = 'info' | 'error';

export interface ErrorBoundaryOptions {
  // Player-facing toast. Optional so tests and headless callers can run without a HUD.
  readonly notify?: (text: string, kind?: ErrorBoundaryToastKind) => void;
  // Error log. Defaults to console.error.
  readonly log?: (message: string, error: unknown) => void;
  // Short scope prefix in the toast and log text. Default: 'Live loop'.
  readonly scope?: string;
}

export interface ErrorBoundary {
  // Total number of caught throws, including repeated ones that were not reported again.
  readonly failures: number;
  // Number of unique failures that produced a toast and log line.
  readonly reports: number;
  // Run one guarded step. Returns the result, or undefined when the step throws.
  run<T>(label: string, fn: () => T): T | undefined;
  // Wrap a callback or event handler. Arguments are passed through to the callback.
  guard<Args extends unknown[], R>(
    label: string,
    fn: (...args: Args) => R,
  ): (...args: Args) => R | undefined;
  // Report an error caught outside run/guard (for example an async handler).
  report(label: string, error: unknown): void;
  // Clear the dedupe set, for example after a new game or a world reset.
  reset(): void;
}

function errorDetail(error: unknown): string {
  if (typeof error === 'string') return error.trim().length > 0 ? error.trim() : 'Unknown error';
  if (error && typeof error === 'object') {
    const name = 'name' in error && typeof error.name === 'string' ? error.name : '';
    const message = 'message' in error && typeof error.message === 'string' ? error.message.trim() : '';
    if (message.length > 0) return name.length > 0 && name !== 'Error' ? `${name}: ${message}` : message;
    if (name.length > 0) return name;
  }
  if (typeof error === 'number' || typeof error === 'boolean') return String(error);
  return 'Unknown error';
}

function safeLabel(label: unknown): string {
  return typeof label === 'string' && label.trim().length > 0 ? label.trim() : 'unknown';
}

export function createErrorBoundary(options: ErrorBoundaryOptions = {}): ErrorBoundary {
  const notify = typeof options.notify === 'function' ? options.notify : null;
  const log =
    typeof options.log === 'function'
      ? options.log
      : (message: string, error: unknown): void => {
          console.error(message, error);
        };
  const scope =
    typeof options.scope === 'string' && options.scope.trim().length > 0
      ? options.scope.trim()
      : 'Live loop';
  const reported = new Set<string>();
  let failures = 0;
  let reports = 0;

  const report = (label: string, error: unknown): void => {
    failures += 1;
    const name = safeLabel(label);
    const detail = errorDetail(error);
    const key = `${name}\u0000${detail}`;
    if (reported.has(key)) return;
    reported.add(key);
    reports += 1;
    const message = `${scope} error in ${name}: ${detail}. The game keeps running.`;
    try {
      log(message, error);
    } catch {
      // A broken logger must not stop the loop either.
    }
    if (notify) {
      try {
        notify(message, 'error');
      } catch {
        // A broken toast must not stop the loop either.
      }
    }
  };

  const run = <T>(label: string, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (error) {
      report(label, error);
      return undefined;
    }
  };

  return {
    get failures(): number {
      return failures;
    },
    get reports(): number {
      return reports;
    },
    run,
    guard<Args extends unknown[], R>(
      label: string,
      fn: (...args: Args) => R,
    ): (...args: Args) => R | undefined {
      return (...args: Args): R | undefined => run(label, () => fn(...args));
    },
    report,
    reset(): void {
      reported.clear();
      failures = 0;
      reports = 0;
    },
  };
}
