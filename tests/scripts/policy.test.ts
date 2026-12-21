import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SLOW_TESTS } from '../../scripts/check';
import {
  FULL_CHECK_IS_AUTHORITATIVE,
  FULL_CHECK_ON_EVERY_PR,
  INTEGRATION_QUEUE_FILES,
  REQUIRED_CHECKS,
  SHARED_AREAS,
  SHARED_FILES,
  SLOW_TEST_FILES,
  SNAPSHOT_BRANCH,
  TOOLING_PATHS,
} from '../../packages/board/policy';
import * as board from '../../packages/board/board';
import type { LiveEntry } from '../../packages/board/board';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('workflow v4 policy module (FND-044)', () => {
  test('policy exports the final shared files, areas and integration queue', () => {
    expect(SHARED_FILES).toEqual(['src/main.ts', 'src/save.ts', 'index.html', 'src/style.css', 'src/data/settings.ts']);
    expect(SHARED_AREAS).toEqual(['src/contracts', 'src/app']);
    expect(INTEGRATION_QUEUE_FILES).toHaveLength(11);
    expect(INTEGRATION_QUEUE_FILES.map((entry) => entry.path)).toContain('src/audio/audio.css');
    expect(new Set(INTEGRATION_QUEUE_FILES.map((entry) => entry.path)).size).toBe(INTEGRATION_QUEUE_FILES.length);
  });

  test('policy exports the 15 slow tests and scripts/check.ts re-exports the same list', () => {
    expect(SLOW_TEST_FILES).toHaveLength(15);
    expect(new Set(SLOW_TEST_FILES).size).toBe(SLOW_TEST_FILES.length);
    expect(SLOW_TESTS).toBe(SLOW_TEST_FILES);
    for (const file of SLOW_TEST_FILES) {
      expect(existsSync(path.join(ROOT, file))).toBe(true);
    }
  });

  test('tooling paths cover the v4 docs, test areas and checks wiring and never overlap src/**', () => {
    for (const pattern of [
      'docs/agent-requests/**',
      'docs/gates/**',
      'docs/workflow-v5/**',
      'docs/handoff.md',
      'docs/archive/**',
      'tests/e2e/**',
      'tests/architecture/**',
      'tests/coordinator/**',
      'packages/coordinator/**',
      'playwright.config.ts',
      '.github/**',
    ]) {
      expect(TOOLING_PATHS).toContain(pattern);
    }
    expect(TOOLING_PATHS).not.toContain('src/**');
    for (const pattern of TOOLING_PATHS) {
      expect(pattern === 'src' || pattern.startsWith('src/')).toBe(false);
      expect(board.pathsOverlap(pattern, 'src/**')).toBe(false);
    }
  });

  test('policy exports the required checks, full-check flags and snapshot branch', () => {
    expect(REQUIRED_CHECKS).toEqual(['PR check', 'E2E smoke']);
    expect(FULL_CHECK_ON_EVERY_PR).toBe(true);
    expect(FULL_CHECK_IS_AUTHORITATIVE).toBe(true);
    expect(SNAPSHOT_BRANCH).toBe('board-state');
  });

  test('src/audio/audio.css is now an integration-queue file and board re-exports policy lists', () => {
    expect(board.coversIntegrationQueue('src/audio/audio.css')).toBe('src/audio/audio.css');
    expect(board.coversIntegrationQueue('src/other/file.ts')).toBeNull();
    const audioCard = {
      writePaths: ['src/audio/audio.css'],
      integration: false,
    } as unknown as Parameters<typeof board.isIntegrationCard>[0];
    expect(board.isIntegrationCard(audioCard)).toBe(true);
    expect(board.SHARED_FILES).toBe(SHARED_FILES);
    expect(board.SLOW_TEST_FILES).toBe(SLOW_TEST_FILES);
  });

  test('board.ts facade re-exports the LiveEntry type used by board-page.ts', () => {
    const entry: LiveEntry = { agent: 'agent-a1', note: 'working', since: '2026-12-20T00:00:00.000Z', at: '2026-12-20T00:00:00.000Z' };
    expect(entry.agent).toBe('agent-a1');
  });

  test('board.ts facade keeps key exports used by tests and packages', () => {
    for (const name of [
      'run',
      'validate',
      'loadCards',
      'loadState',
      'makeCtx',
      'withCapturedOutput',
      'parseArgs',
      'parseEtaMinutes',
      'activeSlotEntries',
      'extractPrUrl',
      'isKnownAgent',
      'isLeadAgent',
      'isRosterAgent',
      'isTitleRepeatingText',
    ] as const) {
      expect(typeof board[name]).toBe('function');
    }
    expect(board.ETA_MIN_MINUTES).toBe(1);
    expect(board.ETA_MAX_MINUTES).toBe(240);
    expect(Object.keys(board).sort()).toEqual(expect.arrayContaining([
      'ACCOUNTS',
      'ACCOUNT_GROUPS',
      'AGENT_IDS',
      'ROSTER_AGENTS',
      'LEGACY_AGENT_IDS',
      'ACTIVE_SLOT_LEASE_MS',
      'CLAIM_LEASE_MS',
      'LIVE_LEASE_MS',
      'LIVE_NOTE_MAX',
      'HANDOFF_NOTE_MAX',
      'REVIEW_MARKER_MS',
    ]));
  });
});
