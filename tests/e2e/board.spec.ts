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
test('live board renders accounts, slots, flow columns and updates after a broker command', async ({ page }) => {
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

    // Accounts and slots.
    const accounts = page.locator('#accounts .account');
    await expect(accounts).toHaveCount(2);
    await expect(accounts.nth(0).locator('.account-name')).toHaveText('Account A');
    await expect(accounts.nth(1).locator('.account-name')).toHaveText('Account B');
    await expect(page.locator('.slot-row')).toHaveCount(14);
    await expect(page.locator('.slot-row[data-slot="taskmaster-a1"]')).toBeVisible();
    await expect(page.locator('.slot-row[data-slot="agent-b5"]')).toBeVisible();
    await expect(accounts.nth(0).locator('.account-meta')).toContainText('2 of 5 chat slots open');
    await expect(accounts.nth(1).locator('.account-meta')).toContainText('1 of 5 chat slots open');

    // Current flow columns and fixture cards in each state.
    const columns = page.locator('#columns .col');
    await expect(columns).toHaveCount(4);
    await expect(page.locator('#columns .col[data-status="blocked"] .col-title')).toHaveText('Blocked');
    await expect(page.locator('#columns .col[data-status="ready"] .col-title')).toHaveText('Ready');
    await expect(page.locator('#columns .col[data-status="claimed"] .col-title')).toHaveText('In work');
    await expect(page.locator('#columns .col[data-status="review"] .col-title')).toHaveText('Review & merge');
    await expect(page.locator('#columns .col[data-status="blocked"] [data-card="FND-092"]')).toBeVisible();
    await expect(page.locator('#columns .col[data-status="ready"] [data-card="FND-093"]')).toBeVisible();
    await expect(page.locator('#columns .col[data-status="claimed"] [data-card="FND-090"]')).toBeVisible();
    await expect(page.locator('#columns .col[data-status="review"]')).toContainText('FND-091');

    // The current board page is single-language (EN) by design; keep the language
    // attribute and English chrome covered here until UI-048/FND-052 change the page.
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
