import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clientConfigPath, forwardCliToBroker } from '../../packages/board/client';

const temps: string[] = [];
let savedUrl: string | undefined;
let savedInternal: string | undefined;
let savedToken: string | undefined;

beforeEach(() => {
  savedUrl = process.env.TYCOON_BOARD_URL;
  savedInternal = process.env.TYCOON_BOARD_INTERNAL;
  savedToken = process.env.TYCOON_BOARD_TOKEN;
  delete process.env.TYCOON_BOARD_URL;
  delete process.env.TYCOON_BOARD_INTERNAL;
  delete process.env.TYCOON_BOARD_TOKEN;
});

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (savedUrl === undefined) delete process.env.TYCOON_BOARD_URL;
  else process.env.TYCOON_BOARD_URL = savedUrl;
  if (savedInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
  else process.env.TYCOON_BOARD_INTERNAL = savedInternal;
  if (savedToken === undefined) delete process.env.TYCOON_BOARD_TOKEN;
  else process.env.TYCOON_BOARD_TOKEN = savedToken;
});

function tempCheckout(kind: 'main' | 'worktree', withClient = false): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-client-'));
  temps.push(dir);
  if (kind === 'worktree') writeFileSync(path.join(dir, '.git'), 'gitdir: /somewhere/.git/worktrees/slot\n', 'utf8');
  else mkdirSync(path.join(dir, '.git'));
  if (withClient) {
    mkdirSync(path.dirname(clientConfigPath(dir)), { recursive: true });
    writeFileSync(clientConfigPath(dir), JSON.stringify({ url: 'http://127.0.0.1:59999' }), 'utf8');
  }
  return dir;
}

describe('board CLI client broker guard', () => {
  test('a worktree without client.json stops with a clear workspace link error', async () => {
    const dir = tempCheckout('worktree');
    await expect(forwardCliToBroker(dir, ['now', '--agent', 'agent-a1', '--clear'], { agent: 'agent-a1' })).rejects.toThrow(
      /workspace link/,
    );
  });

  test('a worktree without client.json still runs local commands such as help', async () => {
    const dir = tempCheckout('worktree');
    expect(await forwardCliToBroker(dir, ['help'])).toBeNull();
  });

  test('the main checkout without client.json stays in local mode', async () => {
    const dir = tempCheckout('main');
    expect(await forwardCliToBroker(dir, ['status'])).toBeNull();
  });

  test('a checkout without a .git entry stays in local mode', async () => {
    const dir = tempCheckout('main');
    rmSync(path.join(dir, '.git'), { recursive: true, force: true });
    expect(await forwardCliToBroker(dir, ['status'])).toBeNull();
  });

  test('a worktree with client.json still forwards to the broker', async () => {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (request) => {
        const body = (await request.json()) as { argv?: string[] };
        return Response.json({ code: 0, stdout: `forwarded:${(body.argv ?? []).join(' ')}\n`, stderr: '' });
      },
    });
    try {
      const dir = tempCheckout('worktree');
      mkdirSync(path.dirname(clientConfigPath(dir)), { recursive: true });
      writeFileSync(clientConfigPath(dir), JSON.stringify({ url: `http://127.0.0.1:${server.port}` }), 'utf8');
      const result = await forwardCliToBroker(dir, ['status'], { agent: 'agent-a1' });
      expect(result).toEqual({ code: 0, stdout: 'forwarded:status\n', stderr: '' });
    } finally {
      server.stop(true);
    }
  });
});
