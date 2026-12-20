import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addAccountWorkspaces, joinCluster, main, parseJoinCode, readJoinCode, removeWorkspace } from '../../scripts/workspace';
import { startBoardBroker, type BoardBroker } from '../../packages/board/board-server';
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

function miniBoard(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-ws-board-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  const card = [
    '---', 'id: FND-090', 'title: Test card FND-090', 'stage: 1', 'lane: foundation', 'size: S', 'planned: false',
    'deps: []', 'write_paths:', '  - src/sim/a.ts', 'acceptance:', '  - test only', '---', '',
  ].join('\n');
  writeFileSync(path.join(backlog, 'FND-090.md'), card, 'utf8');
  const ctx = makeCtx(dir);
  mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
  writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), JSON.stringify(initState(ctx, loadCards(ctx)), null, 2), 'utf8');
  return dir;
}

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
}

function gitRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-ws-repo-'));
  temps.push(dir);
  git(dir, ['init', '-b', 'main']);
  writeFileSync(path.join(dir, '.gitignore'), '.agents/board/client.json\n.worktrees/\n', 'utf8');
  writeFileSync(path.join(dir, 'README.md'), '# temp repo\n', 'utf8');
  git(dir, ['add', '.gitignore', 'README.md']);
  git(dir, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init']);
  return dir;
}

describe('workspace join code parsing', () => {
  test('accepts url#token, quotes and trailing slash, and rejects broken codes', () => {
    expect(parseJoinCode('http://192.168.1.50:5181#abcdef0123456789')).toEqual({
      url: 'http://192.168.1.50:5181',
      token: 'abcdef0123456789',
    });
    expect(parseJoinCode(' "http://192.168.1.50:5181/#abcdef0123456789" ')).toEqual({
      url: 'http://192.168.1.50:5181',
      token: 'abcdef0123456789',
    });
    expect(() => parseJoinCode('http://192.168.1.50:5181')).toThrow(/Join code must look like/);
    expect(() => parseJoinCode('ftp://host#abcdef0123456789')).toThrow(/Invalid broker URL/);
    expect(() => parseJoinCode('http://192.168.1.50:5181#short')).toThrow(/token is missing or too short/);
  });
});

describe('workspace add-account', () => {
  test('creates 7 slot worktrees for one account, copies client.json, and is idempotent', () => {
    const dir = gitRepo();
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    writeFileSync(clientConfigPath(dir), JSON.stringify({ url: 'http://127.0.0.1:5181' }), 'utf8');
    const first = addAccountWorkspaces('a', { root: dir });
    expect(first.account).toBe('a');
    expect(first.results.map((item) => item.agent)).toEqual([
      'taskmaster-a1', 'taskmaster-a2', 'agent-a1', 'agent-a2', 'agent-a3', 'agent-a4', 'agent-a5',
    ]);
    expect(first.results.every((item) => item.created && item.clientCopied)).toBe(true);
    expect(readFileSync(path.join(dir, '.worktrees', 'agent-a1', '.agents', 'board', 'client.json'), 'utf8')).toContain('127.0.0.1:5181');
    const second = addAccountWorkspaces('a', { root: dir });
    expect(second.results.every((item) => !item.created)).toBe(true);
    expect(() => addAccountWorkspaces('z', { root: dir })).toThrow(/Unknown account/);
    for (const item of first.results) expect(removeWorkspace(item.agent, { root: dir }).removed).toBe(true);
  }, 30_000);
});

describe('workspace code command', () => {
  test('reads join.json, prints a copy-ready code, and returns clean exit codes', async () => {
    const dir = gitRepo();
    expect(() => readJoinCode(dir)).toThrow(/No LAN join file/);
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    const joinFile = path.join(dir, '.agents', 'board', 'join.json');
    writeFileSync(joinFile, JSON.stringify({ url: 'http://192.168.1.50:5181', pageUrl: 'http://192.168.1.50:5180/', token: 'abcdef0123456789', code: 'http://192.168.1.50:5181#abcdef0123456789' }), 'utf8');
    expect(readJoinCode(dir)).toEqual({ code: 'http://192.168.1.50:5181#abcdef0123456789', url: 'http://192.168.1.50:5181', pageUrl: 'http://192.168.1.50:5180/' });
    writeFileSync(joinFile, JSON.stringify({ url: 'http://192.168.1.50:5181', token: 'abcdef0123456789' }), 'utf8');
    expect(readJoinCode(dir).code).toBe('http://192.168.1.50:5181#abcdef0123456789');
    const originalLog = console.log;
    console.log = () => {};
    try {
      expect(await main(['code', '--target', dir], { quiet: true })).toBe(0);
      expect(await main(['add-account', 'b'], { root: dir, quiet: true })).toBe(0);
      expect(await main(['bogus'], { quiet: true })).toBe(1);
      expect(await main(['join', 'http://192.168.1.50:5181'], { quiet: true })).toBe(1);
    } finally {
      console.log = originalLog;
    }
    const added = addAccountWorkspaces('b', { root: dir });
    expect(added.results.length).toBe(7);
    for (const item of added.results) removeWorkspace(item.agent, { root: dir });
  }, 30_000);
});

describe('workspace join (second PC)', () => {
  test('verifies the token, writes client.json with the token and creates account worktrees', async () => {
    const boardRoot = miniBoard();
    const token = 'join-test-token-0123456789';
    const broker = startBoardBroker({ root: boardRoot, port: 0, pagePort: 0, lan: '127.0.0.1', lanToken: token, githubSync: false, writeClientFile: false });
    brokers.push(broker);
    const lan = broker.lan!;
    const pc2 = gitRepo();

    await expect(joinCluster(`${lan.commandUrl}#wrong-token-000000000`, { target: pc2 })).rejects.toThrow(/refused the join token/);
    expect(existsSync(clientConfigPath(pc2))).toBe(false);
    await expect(joinCluster(`${lan.commandUrl}#${token}`, { target: pc2, account: 'z' })).rejects.toThrow(/Unknown account/);
    expect(existsSync(clientConfigPath(pc2))).toBe(false);

    const joined = await joinCluster(`${lan.commandUrl}#${token}`, { target: pc2, account: 'b' });
    expect(joined.url).toBe(lan.commandUrl);
    expect(joined.pageUrl).toBe(lan.pageUrl);
    expect(joined.account).toBe('b');
    expect(joined.worktrees.length).toBe(7);
    expect(joined.worktrees.map((item) => item.agent)).toContain('agent-b5');
    const config = readClientConfig(pc2);
    expect(config?.url).toBe(lan.commandUrl);
    expect(config?.token).toBe(token);
    expect(config?.pageUrl).toBe(lan.pageUrl);
    expect(readClientConfig(path.join(pc2, '.worktrees', 'agent-b1'))?.token).toBe(token);
    expect(JSON.parse(readFileSync(clientConfigPath(pc2), 'utf8')).token).toBe(token);
    expect(existsSync(path.join(pc2, '.agents', 'board', 'state.json'))).toBe(false);

    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    try {
      const status = await forwardCliToBroker(path.join(pc2, '.worktrees', 'agent-b1'), ['status', '--json']);
      expect(status?.code).toBe(0);
      expect(JSON.parse(status!.stdout).total).toBe(1);
    } finally {
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
    for (const item of joined.worktrees) expect(removeWorkspace(item.agent, { root: pc2 }).removed).toBe(true);
  }, 30_000);
});
