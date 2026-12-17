import {
  formatHeadlessResult,
  HEADLESS_DEFAULTS,
  resolveHeadlessOptions,
  runHeadless,
  type HeadlessOptions,
} from '../src/sim/headless';

export const USAGE = `Usage: bun scripts/headless.ts [options]
Options:
  --seed <n>     world seed (default 1)
  --years <n>    simulated years (default 1)
  --trucks <n>   trucks in the fleet (default 1)
  --help         show this help
`;

function parseNumber(flag: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${flag} needs a number.`);
  return parsed;
}

export function parseHeadlessArgs(args: readonly string[]): Required<HeadlessOptions> {
  const options = { ...HEADLESS_DEFAULTS };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg !== '--seed' && arg !== '--years' && arg !== '--trucks') {
      throw new Error(`Unknown option: ${arg}`);
    }
    const value = args[++i];
    if (value === undefined) throw new Error(`${arg} needs a value.`);
    const parsed = parseNumber(arg, value);
    if (arg === '--seed') options.seed = parsed;
    else if (arg === '--years') options.years = parsed;
    else options.trucks = parsed;
  }
  return resolveHeadlessOptions(options);
}

export function main(args: readonly string[] = Bun.argv.slice(2)): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE.trimEnd());
    return 0;
  }
  try {
    const options = parseHeadlessArgs(args);
    const result = runHeadless(options);
    console.log(formatHeadlessResult(result));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    console.error(USAGE.trimEnd());
    return 1;
  }
}

if (import.meta.main) {
  const code = main();
  if (code !== 0) process.exitCode = code;
}
