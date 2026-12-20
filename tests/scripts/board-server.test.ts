import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isAuthorizedRequest,
  isIPv4,
  loadOrCreateLanToken,
  parseBrokerArgs,
  readStateSnapshot,
  resolveLanHost,
  startBoardBroker,
  validateCommandRequest,
  type BoardBroker,
} from '../../packages/board/board-server';
import { clientConfigPath, forwardCliToBroker, readClientConfig } from '../../packages/board/client';
import { loadCards, makeCtx } from '../../packages/board/board';
import { initState } from '../../packages/board/state';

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
    '## Context / Why', '',
    `Workers need a reliable broker fixture card for ${id} so command forwarding, limits and state updates can run without the real project backlog files.`, '',
    '## Test command', '',
    '`bun test tests/scripts/board-server.test.ts`', '',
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
  const ctx = makeCtx(dir);
  mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
  writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), JSON.stringify(initState(ctx, loadCards(ctx)), null, 2), 'utf8');
  return dir;
}

function start(root: string): BoardBroker {
  const broker = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', githubSync: false, writeClientFile: true, snapshot: false });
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
    for (const command of ['propose', 'suggest', 'dismiss', 'approve', 'decline']) {
      expect(validateCommandRequest({ argv: [command, '--agent', 'agent-a1'] }).argv[0]).toBe(command);
    }
  });

  test('parses broker CLI arguments', () => {
    expect(parseBrokerArgs([])).toEqual({ help: false, open: true, githubSync: true, lan: undefined });
    expect(parseBrokerArgs(['--port', '6000', '--page-port', '6001', '--no-open', '--no-github'])).toEqual({ help: false, port: 6000, pagePort: 6001, open: false, githubSync: false, lan: undefined });
    expect(parseBrokerArgs(['--lan'])).toMatchObject({ lan: true });
    expect(parseBrokerArgs(['--lan', '--no-open'])).toMatchObject({ lan: true, open: false });
    expect(parseBrokerArgs(['--lan', '192.168.1.50'])).toMatchObject({ lan: '192.168.1.50' });
    expect(parseBrokerArgs(['--lan=10.0.0.7'])).toMatchObject({ lan: '10.0.0.7' });
    expect(parseBrokerArgs(['--help']).help).toBe(true);
    expect(() => parseBrokerArgs(['--port', 'abc'])).toThrow(/Invalid --port/);
    expect(() => parseBrokerArgs(['--lan', 'not-an-ip'])).toThrow(/Invalid --lan/);
    expect(() => parseBrokerArgs(['--lan=999.1.1.1'])).toThrow(/Invalid --lan/);
    expect(() => parseBrokerArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  test('LAN helpers validate addresses, persist the token and check bearer auth', () => {
    expect(isIPv4('192.168.178.101')).toBe(true);
    expect(isIPv4('999.0.0.1')).toBe(false);
    expect(isIPv4('example.com')).toBe(false);
    expect(resolveLanHost('127.0.0.1')).toBe('127.0.0.1');
    expect(() => resolveLanHost('not-an-ip')).toThrow(/Invalid --lan/);
    const dir = miniBoard();
    const first = loadOrCreateLanToken(dir);
    expect(first.length).toBeGreaterThanOrEqual(16);
    expect(loadOrCreateLanToken(dir)).toBe(first);
    expect(readFileSync(path.join(dir, '.agents', 'board', 'lan-token'), 'utf8').trim()).toBe(first);
    expect(isAuthorizedRequest(new Request('http://x/', { headers: { authorization: `Bearer ${first}` } }), first)).toBe(true);
    expect(isAuthorizedRequest(new Request('http://x/', { headers: { authorization: 'Bearer nope' } }), first)).toBe(false);
    expect(isAuthorizedRequest(new Request('http://x/'), first)).toBe(false);
  });

  test('readStateSnapshot tolerates missing and corrupt state', () => {
    const dir = miniBoard();
    rmSync(path.join(dir, '.agents', 'board', 'state.json'), { force: true });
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
      const submit = await forwardCliToBroker(root, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'focused tests pass', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/11', '--head-sha', 'abc1234']);
      expect(submit?.code).toBe(0);
      const state = readState(root);
      expect(state.tasks['FND-090'].status).toBe('in_review');
      expect(state.tasks['FND-090'].prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/11');
      expect(state.tasks['FND-092'].status).toBe('blocked');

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

  test('proposal commands work through the broker CLI and update the canonical state', async () => {
    const root = miniBoard();
    const broker = start(root);
    expect(broker.commandPort).toBeGreaterThan(0);
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      const propose = await forwardCliToBroker(root, ['propose', '--agent', 'agent-a1', '--title', 'Broker proposal card', '--lane', 'foundation', '--why', 'The broker test needs a broker helper card because the current proposal path must work through the forwarded broker CLI without gaps', '--test', 'bun test tests/scripts/board-server.test.ts', '--write', 'src/sim/brokerProp.ts']);
      expect(propose?.code).toBe(0);
      expect(propose?.stdout).toContain('Proposed FND-093');
      expect(existsSync(path.join(root, 'docs', 'backlog', 'FND-093.md'))).toBe(true);
      expect(readState(root).tasks['FND-093'].proposal.by).toBe('agent-a1');
      expect(readState(root).tasks['FND-093'].status).toBe('blocked');
      const suggest = await forwardCliToBroker(root, ['suggest', 'FND-090', '--agent', 'agent-b2', '--note', 'Check the edge case']);
      expect(suggest?.code).toBe(0);
      expect(readState(root).tasks['FND-090'].suggestions.length).toBe(1);
      const approve = await forwardCliToBroker(root, ['approve', 'FND-093', '--agent', 'taskmaster-b1']);
      expect(approve?.code).toBe(0);
      expect(readState(root).tasks['FND-093'].proposal).toBeUndefined();
      expect(readState(root).tasks['FND-093'].status).toBe('ready');
      const decline = await forwardCliToBroker(root, ['decline', 'FND-093', '--agent', 'taskmaster-b1', '--note', 'No longer needed']);
      expect(decline?.code).toBe(1);
      expect(decline?.stderr).toContain('not a pending proposal');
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
    process.env.TYCOON_BOARD_TOKEN = 'env-token-0123456789';
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      expect(readClientConfig(root)).toEqual({ url: 'http://127.0.0.1:8', token: 'env-token-0123456789' });
      process.env.TYCOON_BOARD_INTERNAL = '1';
      expect(await forwardCliToBroker(root, ['open', '--agent', 'agent-a1'])).toBeNull();
      delete process.env.TYCOON_BOARD_INTERNAL;
      await expect(forwardCliToBroker(root, ['open', '--agent', 'agent-a1'], { timeoutMs: 400 })).rejects.toThrow(/not reachable/);
    } finally {
      delete process.env.TYCOON_BOARD_URL;
      delete process.env.TYCOON_BOARD_TOKEN;
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  });

  test('LAN mode protects commands with the join token, broadcasts SSE and writes join.json', async () => {
    const root = miniBoard();
    const token = 'lan-test-token-0123456789';
    const broker = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', lan: '127.0.0.1', lanToken: token, githubSync: false, writeClientFile: false });
    brokers.push(broker);
    const lan = broker.lan!;
    expect(lan).toBeDefined();
    expect(lan.token).toBe(token);
    expect(lan.code).toBe(`${lan.commandUrl}#${token}`);
    expect(existsSync(lan.joinFile)).toBe(true);
    const join = JSON.parse(readFileSync(lan.joinFile, 'utf8'));
    expect(join).toMatchObject({ url: lan.commandUrl, pageUrl: lan.pageUrl, token, code: `${lan.commandUrl}#${token}` });

    // LAN health and commands require the bearer token.
    expect((await fetch(`${lan.commandUrl}/health`)).status).toBe(401);
    expect((await fetch(`${lan.commandUrl}/health`, { headers: { authorization: 'Bearer wrong-token-000000000' } })).status).toBe(401);
    const health = await fetch(`${lan.commandUrl}/health`, { headers: { authorization: `Bearer ${token}` } });
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as { ok: boolean; commandUrl: string; pageUrl: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.commandUrl).toBe(lan.commandUrl);
    expect(healthBody.pageUrl).toBe(lan.pageUrl);

    // LAN page is read-only, sends SSE updates, and commands from the LAN update the canonical state.
    const html = await (await fetch(lan.pageUrl)).text();
    expect(html).toContain('Tycoon 3D · Live Board');
    const sse = await fetch(`${lan.pageUrl}api/events`);
    const reader = sse.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain('event: hello');
    const refused = await fetch(`${lan.commandUrl}/command`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ argv: ['open', '--agent', 'agent-b1'] }),
    });
    expect(refused.status).toBe(401);
    const accepted = await fetch(`${lan.commandUrl}/command`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ argv: ['open', '--agent', 'agent-b1', '--note', 'From PC 2'] }),
    });
    expect(accepted.status).toBe(200);
    const body = (await accepted.json()) as { code: number; stdout: string };
    expect(body.code).toBe(0);
    expect(body.stdout).toContain('Opened agent-b1 on Account B');
    expect(readState(root).activeSlots['agent-b1']).toBeTruthy();
    const updateChunk = await Promise.race([
      reader.read().then((chunk) => decoder.decode(chunk.value)),
      new Promise<string>((resolve) => setTimeout(() => resolve('TIMEOUT'), 3000)),
    ]);
    expect(updateChunk).toContain('event: update');
    await reader.cancel();

    // A second checkout links with client.json (URL + token) and forwards through the LAN API.
    const checkout = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-pc2-checkout-'));
    temps.push(checkout);
    mkdirSync(path.join(checkout, '.agents', 'board'), { recursive: true });
    writeFileSync(clientConfigPath(checkout), JSON.stringify({ url: lan.commandUrl, token, pageUrl: lan.pageUrl }), 'utf8');
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      expect(readClientConfig(checkout)?.token).toBe(token);
      const status = await forwardCliToBroker(checkout, ['status', '--json']);
      expect(status?.code).toBe(0);
      expect(JSON.parse(status!.stdout).total).toBe(3);
      writeFileSync(clientConfigPath(checkout), JSON.stringify({ url: lan.commandUrl }), 'utf8');
      const denied = await forwardCliToBroker(checkout, ['status', '--json']);
      expect(denied?.code).toBe(1);
      expect(denied?.stderr).toContain('join code');
    } finally {
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
    broker.stop();
    brokers.pop();
    expect(existsSync(lan.joinFile)).toBe(false);
  }, 30_000);

  test('keeps the LAN token across broker restarts and writes a fresh join file', () => {
    const root = miniBoard();
    const first = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', lan: '127.0.0.1', githubSync: false, writeClientFile: false });
    brokers.push(first);
    const token = first.lan!.token;
    expect(token.length).toBeGreaterThanOrEqual(16);
    const joinFile = first.lan!.joinFile;
    first.stop();
    brokers.pop();
    expect(existsSync(joinFile)).toBe(false);
    const second = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', lan: '127.0.0.1', githubSync: false, writeClientFile: false });
    brokers.push(second);
    expect(second.lan!.token).toBe(token);
    expect(second.lan!.code.endsWith(`#${token}`)).toBe(true);
    expect(existsSync(joinFile)).toBe(true);
  });

  test('a LAN bind failure stops the loopback servers and leaves no half-written files', () => {
    const root = miniBoard();
    const probe = (port = 0) => Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('ok') });
    const commandProbe = probe();
    const commandPort = commandProbe.port ?? 0;
    commandProbe.stop(true);
    const pageProbe = probe();
    const pagePort = pageProbe.port ?? 0;
    pageProbe.stop(true);
    // With lan set to the loopback host, the LAN page bind collides with the loopback page port.
    expect(() => startBoardBroker({ root, port: commandPort, pagePort, hostname: '127.0.0.1', lan: '127.0.0.1', githubSync: false, writeClientFile: true })).toThrow();
    const cmdCheck = probe(commandPort);
    const pageCheck = probe(pagePort);
    cmdCheck.stop(true);
    pageCheck.stop(true);
    expect(existsSync(clientConfigPath(root))).toBe(false);
    expect(existsSync(path.join(root, '.agents', 'board', 'join.json'))).toBe(false);
  });
});
