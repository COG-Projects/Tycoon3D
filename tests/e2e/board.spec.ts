import { expect, test, type Page } from '@playwright/test';
import { IS_PLAYWRIGHT_RUN } from './playwright-run';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url: string, timeoutMs: number, stderr: () => string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Fixture broker did not become ready at ${url}.\n${stderr()}`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already ended.
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console error: ${message.text()}`);
  });
  return errors;
}

if (IS_PLAYWRIGHT_RUN) {
test('live board renders the v4 lifecycle, FIFO review queue, handoff and live updates', async ({ page }) => {
  test.setTimeout(90_000);
  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-e2e-board-'));
  let commandPort = await freePort();
  let pagePort = await freePort();
  while (pagePort === commandPort) pagePort = await freePort();
  const commandUrl = `http://127.0.0.1:${commandPort}`;
  const pageUrl = `http://127.0.0.1:${pagePort}/`;
  let stderrText = '';
  let child: ChildProcess | null = null;

  try {
    child = spawn(
      'bun',
      [
        path.join(ROOT, 'tests', 'e2e', 'fixture-broker.ts'),
        '--no-open',
        '--no-github',
        '--port',
        String(commandPort),
        '--page-port',
        String(pagePort),
      ],
      {
        cwd: ROOT,
        env: { ...process.env, FIXTURE_ROOT: fixtureRoot },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    child.stderr?.on('data', (chunk) => {
      stderrText += String(chunk);
    });

    await waitForHttp(pageUrl, 20_000, () => stderrText);

    const errors = watchPageErrors(page);
    await page.goto(pageUrl);

    // Accounts and slots, including the closed slot and its handoff note.
    const accounts = page.locator('#accounts .account');
    await expect(accounts).toHaveCount(2);
    await expect(accounts.nth(0).locator('.account-name')).toHaveText('Account A');
    await expect(accounts.nth(1).locator('.account-name')).toHaveText('Account B');
    await expect(page.locator('.slot-row')).toHaveCount(14);
    await expect(page.locator('.slot-row[data-slot="taskmaster-a1"]')).toBeVisible();
    await expect(page.locator('.slot-row[data-slot="agent-b5"]')).toBeVisible();
    await expect(accounts.nth(0).locator('.account-meta')).toContainText('2 of 5 chat slots open');
    await expect(accounts.nth(1).locator('.account-meta')).toContainText('1 of 5 chat slots open');

    const closedSlot = page.locator('.slot-row[data-slot="agent-a2"]');
    await expect(closedSlot).toHaveClass(/\bclosed\b/);
    await expect(closedSlot).toContainText('Keep the v4 fixture fresh for the next chat');
    await expect(page.locator('.slot-row[data-slot="agent-a1"]')).toContainText('FND-090');

    // Five flow columns in v4 order.
    const columns = page.locator('#columns .col');
    await expect(columns).toHaveCount(5);
    await expect(page.locator('#columns .col[data-status="blocked"] .col-title')).toHaveText('Blocked');
    await expect(page.locator('#columns .col[data-status="ready"] .col-title')).toHaveText('Ready');
    await expect(page.locator('#columns .col[data-status="claimed"] .col-title')).toHaveText('In work');
    await expect(page.locator('#columns .col[data-status="review"] .col-title')).toHaveText('In review');
    await expect(page.locator('#columns .col[data-status="accepted"] .col-title')).toHaveText('Completed');

    // Blocked, ready and claimed fixture cards.
    await expect(page.locator('#columns .col[data-status="blocked"] [data-card="FND-092"]')).toBeVisible();
    await expect(page.locator('#columns .col[data-status="ready"] [data-card="FND-093"]')).toBeVisible();
    await expect(page.locator('#columns .col[data-status="claimed"] [data-card="FND-090"]')).toBeVisible();

    // A thin blocked card stays out of Ready and shows needs refinement in Blocked.
    await expect(page.locator('#columns .col[data-status="ready"] [data-card="FND-098"]')).toHaveCount(0);
    const thinCard = page.locator('#columns .col[data-status="blocked"] [data-card="FND-098"]');
    await expect(thinCard).toBeVisible();
    await expect(thinCard).toContainText('Needs refinement');

    // Review cards are only in the In review queue, oldest submittedAt first.
    const reviewColumn = page.locator('#columns .col[data-status="review"]');
    await expect(reviewColumn.locator('[data-card]')).toHaveCount(2);
    await expect(reviewColumn.locator('[data-card]')).toHaveText([
      /FND-094/,
      /FND-095/,
    ]);
    expect(
      await reviewColumn.locator('[data-card]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-card'))),
    ).toEqual(['FND-094', 'FND-095']);
    for (const id of ['FND-094', 'FND-095']) {
      await expect(reviewColumn.locator(`[data-card="${id}"]`)).toBeVisible();
      await expect(page.locator(`#columns .col[data-status="ready"] [data-card="${id}"]`)).toHaveCount(0);
      await expect(page.locator(`#columns .col[data-status="blocked"] [data-card="${id}"]`)).toHaveCount(0);
      await expect(page.locator(`#columns .col[data-status="claimed"] [data-card="${id}"]`)).toHaveCount(0);
      await expect(page.locator(`#columns .col[data-status="accepted"] [data-card="${id}"]`)).toHaveCount(0);
    }
    await expect(reviewColumn.locator('[data-card="FND-095"]')).toContainText('Round 1');
    await expect(reviewColumn.locator('[data-card="FND-095"]')).toContainText('Review: TM A1');

    // Completed cards include merge metadata and the legacy completed marker.
    const completed = page.locator('#columns .col[data-status="accepted"]');
    await expect(completed.locator('[data-card="FND-091"]')).toBeVisible();
    await expect(completed.locator('[data-card="FND-097"]')).toBeVisible();
    await expect(completed.locator('[data-card="FND-096"]')).toBeVisible();
    await expect(completed.locator('[data-card="FND-091"]')).toContainText('Landed by TM A1');
    await expect(completed.locator('[data-card="FND-091"]')).toContainText('abc1234');
    await expect(completed.locator('[data-card="FND-097"]')).toContainText('def5678');
    await expect(completed.locator('[data-card="FND-096"]')).toContainText('Completed before v4');
    expect(
      await completed.locator('[data-card]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-card'))),
    ).toEqual(['FND-097', 'FND-091', 'FND-096']);

    // No retired all-hands banner and no open-PR polling footer.
    await expect(page.locator('body')).not.toContainText(/all[- ]hands/i);
    await expect(page.locator('body')).not.toContainText(/Open PRs checked/i);
    await expect(page.locator('.all-hands')).toHaveCount(0);

    // The current v4 page is single-language English. FND-052 forbids page or
    // wording changes (layout and EN/DE stay with UI-048), so this smoke checks
    // the real single-language chrome instead of a toggle that does not exist.
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('.brand-sub')).toHaveText('Live Board');
    await expect(page.locator('#tab-live')).toContainText('Live');

    // A real board command through the broker updates the page through SSE/refresh.
    const response = await fetch(`${commandUrl}/command`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ argv: ['open', '--agent', 'agent-a2', '--note', 'Fixture live update'] }),
    });
    expect(response.ok).toBe(true);
    const commandResult = (await response.json()) as { code?: number; stderr?: string };
    expect(commandResult.code, commandResult.stderr ?? '').toBe(0);
    await expect(accounts.nth(0).locator('.account-meta')).toContainText('3 of 5 chat slots open');
    await expect(page.locator('.slot-row[data-slot="agent-a2"]')).toContainText('Fixture live update');

    expect(errors).toEqual([]);
  } finally {
    if (child) await stopChild(child);
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
}
