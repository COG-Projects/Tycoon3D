// Workflow v4 policy: the single source for shared paths, integration queue
// files, slow tests, tooling paths and required checks across the board CLI,
// CI scripts and checks. Docs and other files link here; do not copy lists.

export const SHARED_FILES: readonly string[] = Object.freeze([
  'src/main.ts',
  'src/save.ts',
  'index.html',
  'src/style.css',
  'src/data/settings.ts',
]);

export const SHARED_AREAS: readonly string[] = Object.freeze([
  'src/contracts',
  'src/app',
]);

// Hot files that two workers could want at the same time (for example adding
// an export or hook). Non-integration cards still list explicit files, but
// these are routed through the integration queue so parallel agents do not
// overwrite each other. A card that lists a hot file belongs to the worker
// whose lanes include the card's lane. The board does not block these; it
// shows the queue and blocks only real path overlaps with a claimed task.
export const INTEGRATION_QUEUE_FILES: ReadonlyArray<{ readonly path: string }> = Object.freeze([
  { path: 'src/data/cargoTypes.ts' },
  { path: 'src/data/industries.ts' },
  { path: 'src/data/truckTypes.ts' },
  { path: 'src/data/costs.ts' },
  { path: 'src/render/renderer.ts' },
  { path: 'src/render/terrain.ts' },
  { path: 'src/render/towns.ts' },
  { path: 'src/ui/hud.ts' },
  { path: 'src/audio/music.ts' },
  { path: 'src/audio/director.ts' },
  { path: 'src/audio/audio.css' },
]);

/** Slow test files skipped by `bun run check:fast` (moved from scripts/check.ts unchanged). */
export const SLOW_TEST_FILES: readonly string[] = Object.freeze([
  'tests/save/RD-022.test.ts',
  'tests/fleet/FLT-013.test.ts',
  'tests/fleet/QA-003.test.ts',
  'tests/fleet/FLT-023.test.ts',
  'tests/scripts/board.test.ts',
  'tests/headless/FND-011.test.ts',
  'tests/cargo/CRG-023.test.ts',
  'tests/sim/roads/trafficSoak.test.ts',
  'tests/audio/AUD-008.test.ts',
  'tests/world/mapPicker.test.ts',
  'tests/scripts/commit-card.test.ts',
  'tests/world/starts.test.ts',
  'tests/world/generators.test.ts',
  'tests/world/features.test.ts',
  'tests/world/regression.test.ts',
]);

/** Paths a non-card tooling PR ("Workflow: tooling") may change. Never overlaps src/**. */
export const TOOLING_PATHS: readonly string[] = Object.freeze([
  '.agents/skills/**',
  '.github/**',
  'packages/board/**',
  'packages/coordinator/**',
  'scripts/**',
  'tests/scripts/**',
  'tests/coordinator/**',
  'tests/e2e/**',
  'tests/architecture/**',
  'tests/release/**',
  'tests/perf/**',
  'docs/agents/**',
  'docs/backlog/**',
  'docs/archive/**',
  'docs/agent-requests/**',
  'docs/gates/**',
  'docs/ideas/**',
  'docs/workflow-v5/**',
  'docs/handoff.md',
  'AGENTS.md',
  'README.md',
  'docs/agent-protocol.md',
  'docs/GIT_WORKFLOW.md',
  'docs/ARCHITECTURE.md',
  'docs/PLAYTEST.md',
  'docs/release-checklist.md',
  'docs/release-notes.md',
  'docs/status.md',
  'package.json',
  'bun.lock',
  'skills-lock.json',
  'tsconfig.json',
  '.gitattributes',
  '.gitignore',
  'LICENSE',
  'playwright.config.ts',
]);

export const REQUIRED_CHECKS: readonly string[] = Object.freeze(['PR check', 'E2E smoke']);
export const FULL_CHECK_ON_EVERY_PR = true;
export const FULL_CHECK_IS_AUTHORITATIVE = true;
export const SNAPSHOT_BRANCH = 'board-state';
