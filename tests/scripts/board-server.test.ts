import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseBrokerArgs,
  readStateSnapshot,
  startBoardBroker,
  validateCommandRequest,
  type BoardBroker,
} from '../../packages/board/board-server';
import { clientConfigPath, forwardCliToBroker, readClientConfig } from '../../packages/board/client';

const temps: string[] = [];
const brokers: BoardBroker[] = [];

afterEach(() => {
  for (const broker of brokers.splice(0)) {
    try { broker.stop(); } catch { /* ignore */ }
  }
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function cardText(id: string, writePath: string, deps: string[] = []): string {
  return [
    '---', `id: ${id}`, `title: Test card ${id}`, 'stage: 1', 'lane: foundation', 'size: S', 'planned: false',
    deps.length > 0 ? `deps: [${deps.join(', ')}]` : 'deps: []',
    'write_paths:', `  - ${writePath}`, 'acceptance:', '  - test only', '---', '',
  ].join('\n');
}

function miniBoard(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-broker-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  writeFileSync(path.join(backlog, 'FND-090.md'), cardText('FND-090', 'src/sim/a.ts'), 'utf8');
  writeFileSync(path.join(backlog, 'FND-091.md'), cardText('FND-091', 'src/sim/b.ts'), 'utf8');
  writeFileSync(path.join(backlog, 'FND-092.md'), cardText('FND-092', 'src/sim/c.ts', ['FND-090']), 'utf8');
  return dir;
}

function start(root: string): BoardBroker {
  const broker = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', githubSync: false, writeClientFile: true });
  brokers.push(broker);
  return broker;
}

function readState(root: string): any {
  return JSON.parse(readFileSync(path.join(root, '.agents', 'board', 'state.json'), 'utf8'));
}

function copyClientInto(root: string, target: string): void {
  mkdirSync(path.join(target, '.agents', 'board'), { recursive: true });
  writeFileSync(clientConfigPath(target), readFileSync(clientConfigPath(root), 'utf8'), 'utf8');
}

describe('broker request validation and CLI args', () => {
  test('validates command requests and rejects unsafe input', () => {
    expect(validateCommandRequest({ argv: ['status', '--json'], agent: 'agent-a1' })).toMatchObject({ argv: ['status', '--json'], agent: 'agent-a1' });
    expect(() => validateCommandRequest(null)).toThrow(/JSON object/);
    expect(() => validateCommandRequest({ argv: [] })).toThrow(/non-empty/);
    expect(() => validateCommandRequest({ argv: ['server'] })).toThrow(/not allowed/);
    expect(() => validateCommandRequest({ argv: ['claim', 'FND-090\nrm'] })).toThrow(/single-line/);
    expect(() => validateCommandRequest({ argv: [1] })).toThrow(/string/);
    expect(() => validateCommandRequest({ argv: ['status', 'x'.repeat(5000)] })).toThrow(/too long/);
    expect(() => validateCommandRequest({ argv: Array.from({ length: 60 }, () => 'x') })).toThrow(/Too many/);
  });

  test('parses broker CLI arguments', () => {
    expect(parseBrokerArgs([])).toEqual({ help: false, open: true, githubSync: true });
    expect(parseBrokerArgs(['--port', '6000', '--page-port', '6001', '--no-open', '--no-github'])).toEqual({ help: false, port: 6000, pagePort: 6001, open: false, githubSync: false });
    expect(parseBrokerArgs(['--help']).help).toBe(true);
    expect(() => parseBrokerArgs(['--port', 'abc'])).toThrow(/Invalid --port/);
    expect(() => parseBrokerArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  test('readStateSnapshot tolerates missing and corrupt state', () => {
    const dir = miniBoard();
    expect(readStateSnapshot(dir).tasks).toEqual({});
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), '{broken', 'utf8');
    expect(readStateSnapshot(dir).tasks).toEqual({});
  });
});

describe('board broker end to end (real child CLI, loopback HTTP)', () => {
  test('writes client.json, forwards commands from another checkout, enforces limits and sends SSE updates', async () => {
    const root = miniBoard();
    const broker = start(root);
    expect(broker.commandPort).toBeGreaterThan(0);
    expect(broker.pagePort).toBeGreaterThan(0);
    expect(existsSync(broker.clientFile)).toBe(true);
    const config = readClientConfig(root);
    expect(config?.url).toBe(broker.commandUrl);
    expect(config?.pageUrl).toBe(broker.pageUrl);
    expect(config?.root).toBe(root);

    // Live page and health respond.
    const html = await (await fetch(broker.pageUrl)).text();
    expect(html).toContain('Tycoon 3D · Live Board');
    const health = (await (await fetch(`${broker.commandUrl}/health`)).json()) as { ok: boolean; root: string; pageUrl: string };
    expect(health.ok).toBe(true);
    expect(health.root).toBe(root);
    expect(health.pageUrl).toBe(broker.pageUrl);

    // Open SSE stream before the command so the update is pushed instantly.
    const sse = await fetch(`${broker.pageUrl}api/events`);
    expect(sse.headers.get('content-type')).toContain('text/event-stream');
    const reader = sse.body!.getReader();
    const decoder = new TextDecoder();
    const hello = decoder.decode((await reader.read()).value);
    expect(hello).toContain('event: hello');

    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      // Command from the canonical checkout.
      const open = await forwardCliToBroker(root, ['open', '--agent', 'agent-a1', '--note', 'Starting work']);
      expect(open?.code).toBe(0);
      expect(open?.stdout).toContain('Opened agent-a1 on Account A (1/5 active chats)');

      const updateChunk = await Promise.race([
        reader.read().then((chunk) => decoder.decode(chunk.value)),
        new Promise<string>((resolve) => setTimeout(() => resolve('TIMEOUT'), 3000)),
      ]);
      expect(updateChunk).toContain('event: update');

      // A second chat checkout with the same client.json still writes the canonical board state.
      const checkoutB = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-broker-chat-b-'));
      temps.push(checkoutB);
      copyClientInto(root, checkoutB);
      const claim = await forwardCliToBroker(checkoutB, ['claim', 'FND-090', '--agent', 'agent-a1']);
      expect(claim?.code).toBe(0);
      expect(claim?.stdout).toContain('Claimed FND-090');
      // The canonical root has the state; the other checkout does not get a divergent state file.
      expect(readState(root).tasks['FND-090'].claim.agent).toBe('agent-a1');
      expect(existsSync(path.join(checkoutB, '.agents', 'board', 'state.json'))).toBe(false);

      // Invalid commands come back as clean errors and do not change state.
      const bad = await forwardCliToBroker(root, ['claim', 'FND-091', '--agent', 'worker-1']);
      expect(bad?.code).toBe(1);
      expect(bad?.stderr).toContain('legacy history-only');
      expect(readState(root).tasks['FND-091'].status).toBe('ready');

      // Submit with PR URL reaches the canonical state through the broker.
      const submit = await forwardCliToBroker(root, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'focused tests pass', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/11']);
      expect(submit?.code).toBe(0);
      const state = readState(root);
      expect(state.tasks['FND-090'].status).toBe('accepted');
      expect(state.tasks['FND-090'].prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/11');
      expect(state.tasks['FND-092'].status).toBe('ready');

      // Direct HTTP command API: serialized and validated.
      const direct = await fetch(`${broker.commandUrl}/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ argv: ['status', '--json'] }),
      });
      const body = (await direct.json()) as { code: number; stdout: string };
      expect(body.code).toBe(0);
      expect(JSON.parse(body.stdout).total).toBe(3);
      const refused = await fetch(`${broker.commandUrl}/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ argv: ['server'] }),
      });
      expect(refused.status).toBe(400);
      const wrongType = await fetch(`${broker.commandUrl}/command`, { method: 'POST', body: 'x' });
      expect(wrongType.status).toBe(415);
      await reader.cancel();
    } finally {
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  }, 30_000);

  test('serializes concurrent commands without losing claims or exceeding the 5-chat limit', async () => {
    const root = miniBoard();
    // Add more independent cards so 6 agents can race.
    const backlog = path.join(root, 'docs', 'backlog');
    for (let i = 0; i < 6; i++) {
      writeFileSync(path.join(backlog, `FND-1${10 + i}.md`), cardText(`FND-1${10 + i}`, `src/race/r${i}.ts`), 'utf8');
    }
    const broker = start(root);
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      const agents = ['agent-a1', 'agent-a2', 'agent-a3', 'agent-a4', 'agent-a5', 'taskmaster-a1'];
      const results = await Promise.all(agents.map((agent) => forwardCliToBroker(root, ['open', '--agent', agent])));
      expect(results.filter((result) => result?.code === 0).length).toBe(5);
      expect(results.filter((result) => result?.code === 1).length).toBe(1);
      const state = readState(root);
      expect(Object.keys(state.activeSlots).length).toBe(5);

      // Five agents race for five different cards; the 6th open slot fails above.
      const claimResults = await Promise.all(
        agents.slice(0, 5).map((agent, index) => forwardCliToBroker(root, ['claim', `FND-1${10 + index}`, '--agent', agent])),
      );
      expect(claimResults.every((result) => result?.code === 0)).toBe(true);
    } finally {
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  }, 30_000);

  test('stop removes client.json and no-broker commands fall back to local state', async () => {
    const root = miniBoard();
    const broker = start(root);
    expect(existsSync(broker.clientFile)).toBe(true);
    broker.stop();
    brokers.pop();
    expect(existsSync(broker.clientFile)).toBe(false);
    expect(readClientConfig(root)).toBeNull();
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      const result = await forwardCliToBroker(root, ['open', '--agent', 'agent-a1']);
      expect(result).toBeNull();
    } finally {
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  }, 15_000);

  test('a stale client.json gives a clear error instead of writing local state', async () => {
    const root = miniBoard();
    mkdirSync(path.join(root, '.agents', 'board'), { recursive: true });
    writeFileSync(clientConfigPath(root), JSON.stringify({ url: 'http://127.0.0.1:9' }), 'utf8');
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      await expect(forwardCliToBroker(root, ['open', '--agent', 'agent-a1'], { timeoutMs: 500 })).rejects.toThrow(/not reachable/);
    } finally {
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  });

  test('TYCOON_BOARD_URL env overrides client.json and internal mode bypasses forwarding', async () => {
    const root = miniBoard();
    mkdirSync(path.join(root, '.agents', 'board'), { recursive: true });
    writeFileSync(clientConfigPath(root), JSON.stringify({ url: 'http://127.0.0.1:9' }), 'utf8');
    process.env.TYCOON_BOARD_URL = 'http://127.0.0.1:8';
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      expect(readClientConfig(root)?.url).toBe('http://127.0.0.1:8');
      process.env.TYCOON_BOARD_INTERNAL = '1';
      expect(await forwardCliToBroker(root, ['open', '--agent', 'agent-a1'])).toBeNull();
      delete process.env.TYCOON_BOARD_INTERNAL;
      await expect(forwardCliToBroker(root, ['open', '--agent', 'agent-a1'], { timeoutMs: 400 })).rejects.toThrow(/not reachable/);
    } finally {
      delete process.env.TYCOON_BOARD_URL;
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  });
});
