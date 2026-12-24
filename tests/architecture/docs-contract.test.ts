import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..', '..');

const KB = 1024;
const BUDGETS: Record<string, number> = {
  'AGENTS.md': 12 * KB,
  'docs/agent-protocol.md': 18 * KB,
  'docs/GIT_WORKFLOW.md': 9 * KB,
  'docs/agents/roles/worker-v5.md': 12 * KB,
  'docs/agents/roles/reviewer-v5.md': 16 * KB,
  'docs/agents/prompts/account-worker.md': 9 * KB,
  'docs/agents/prompts/account-reviewer.md': 12 * KB,
  'docs/agents/prompts/first-message-v5.md': 6 * KB,
  'docs/agents/REJOIN.md': 5 * KB,
  'docs/agents/ownership.md': 4 * KB,
  'docs/agents/missions.md': 4 * KB,
};

const TOP_ACTIVE_DOCS = [
  'AGENTS.md',
  'README.md',
  'docs/agent-protocol.md',
  'docs/GIT_WORKFLOW.md',
  'docs/ARCHITECTURE.md',
  'docs/handoff.md',
];

const RULEBOOK_DOCS = [
  'AGENTS.md',
  'README.md',
  'docs/agent-protocol.md',
  'docs/GIT_WORKFLOW.md',
  'docs/ARCHITECTURE.md',
  'docs/handoff.md',
];

const ARCHIVED_ROLES = ['lead.md', 'worker.md', 'agent.md', 'taskmaster.md'];
const ARCHIVED_PROMPTS = [
  'chat-1.md',
  'chat-2.md',
  'chat-3.md',
  'chat-4.md',
  'chat-5.md',
  'chat-6.md',
  'chat-7.md',
  'chat-8.md',
  'swarm-lead.md',
  'swarm-worker.md',
  'account-agent.md',
  'account-taskmaster.md',
  'first-message.md',
];
const ARCHIVED_REQUESTS = [
  'worker-audio.md',
  'worker-fleet.md',
  'worker-graphics.md',
  'worker-industry.md',
  'worker-systems.md',
];

// Build retired terms at runtime so scans of active scripts and docs never match this test file.
const RETIRED_FLAG = new RegExp(['all', '[\\s-]?hands'].join(''), 'i');
const MANDATORY_REPORT = new RegExp(['work', '[\\s-]*report'].join(''), 'i');
const PERSONAL_HOME = ['C:', 'Users', ['Cr', 'imson'].join('')].join('\\');
const DUMMY_COPY = ['tycoon3d', 'HM'].join('');

const allMarkdown = existsSync(path.join(ROOT, 'docs/agents'))
  ? readdirSync(path.join(ROOT, 'docs/agents'), { recursive: true })
      .map(String)
      .filter((name) => name.endsWith('.md'))
      .map((name) => `docs/agents/${name.replaceAll('\\', '/')}`)
  : [];

const ROLE_PROMPT_FILES = [
  'docs/agents/roles/worker-v5.md',
  'docs/agents/roles/reviewer-v5.md',
  'docs/agents/prompts/account-worker.md',
  'docs/agents/prompts/account-reviewer.md',
  'docs/agents/prompts/first-message-v5.md',
];

const WORKER_PROMPT_FILES = [
  'docs/agents/roles/worker-v5.md',
  'docs/agents/prompts/account-worker.md',
  'docs/agents/prompts/first-message-v5.md',
];

const REVIEWER_PROMPT_FILES = [
  'docs/agents/roles/reviewer-v5.md',
  'docs/agents/prompts/account-reviewer.md',
  'docs/agents/prompts/first-message-v5.md',
];

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
}

function sectionOne(): string {
  const text = read('docs/ARCHITECTURE.md');
  const start = text.indexOf('## 1.');
  const end = text.indexOf('## 2.');
  return start >= 0 && end > start ? text.slice(start, end) : '';
}

describe('workflow v5 docs contract', () => {
  test('active docs stay within their byte budgets', () => {
    for (const [rel, budget] of Object.entries(BUDGETS)) {
      const file = path.join(ROOT, rel);
      expect(existsSync(file), `${rel} must exist`).toBe(true);
      const size = statSync(file).size;
      expect(size, `${rel} is ${size} bytes, budget is ${budget}`).toBeLessThanOrEqual(budget);
    }
  });

  test('AGENTS.md has the required v5 sections and command table', () => {
    const text = read('AGENTS.md');
    for (const heading of ['Invariants', 'Roster', 'v5 lifecycle', 'Worker loop', 'Reviewer loop', 'Commands', 'Ownership']) {
      expect(text, `AGENTS.md must have the ${heading} section`).toContain(heading);
    }
    for (const term of ['in_review', 'packages/board/policy.ts']) {
      expect(text, `AGENTS.md must mention ${term}`).toContain(term);
    }
  });

  test('protocol has v5 commands and the rulebooks link policy instead of copying path lists', () => {
    const protocol = read('docs/agent-protocol.md');
    for (const term of [
      'worker claim',
      'worker submit',
      'reviewer approve',
      'reviewer request-changes',
      'in_review',
      'redefinition_required',
      'merge proof',
      'packages/board/policy.ts',
    ]) {
      expect(protocol, `protocol must mention ${term}`).toContain(term);
    }
    for (const rel of ['AGENTS.md', 'docs/agent-protocol.md', 'docs/GIT_WORKFLOW.md', 'docs/agents/ownership.md', 'docs/agents/missions.md', 'README.md']) {
      expect(read(rel), `${rel} must link packages/board/policy.ts`).toContain('packages/board/policy.ts');
    }
    expect(read('AGENTS.md')).not.toContain('src/data/cargoTypes.ts');
    expect(protocol).not.toContain('src/audio/director.ts');
  });

  test('active rulebook docs never mention retired modes or mandatory report files', () => {
    const docs = [...RULEBOOK_DOCS, ...allMarkdown];
    for (const rel of docs) {
      const text = read(rel);
      expect(RETIRED_FLAG.test(text), `${rel} must not mention the retired all-hands mode`).toBe(false);
      expect(MANDATORY_REPORT.test(text), `${rel} must not require work-report files`).toBe(false);
      expect(text, `${rel} must not point at docs/agents/work`).not.toContain('docs/agents/work');
      expect(text, `${rel} must not point at docs/agent-requests`).not.toContain('docs/agent-requests');
    }
  });

  test('role and prompt files give only v5 commands and carry the pre-claim checklist', () => {
    const v4Commands = /card:land|card:submit|card:start|card:changes|board review|board:doctor|board handoff|bun run board/;
    for (const rel of ROLE_PROMPT_FILES) {
      const text = read(rel);
      expect(v4Commands.test(text), `${rel} must not give v4 commands`).toBe(false);
    }
    for (const rel of WORKER_PROMPT_FILES) {
      const text = read(rel);
      for (const term of ['worker wait', 'worker claim', 'worker submit']) {
        expect(text, `${rel} must mention ${term}`).toContain(term);
      }
    }
    for (const rel of REVIEWER_PROMPT_FILES) {
      const text = read(rel);
      for (const term of ['reviewer wait', 'reviewer claim', 'reviewer approve', 'reviewer request-changes']) {
        expect(text, `${rel} must mention ${term}`).toContain(term);
      }
    }
    for (const rel of ['docs/agents/roles/reviewer-v5.md', 'docs/agents/prompts/account-reviewer.md']) {
      const text = read(rel);
      expect(text, `${rel} must carry the pre-claim checklist`).toContain('Pre-claim checklist');
      expect(text, `${rel} must mention redefinition_required`).toContain('redefinition_required');
    }
    expect(read('docs/agents/roles/reviewer-v5.md')).toContain('reviewer pool');
  });

  test('relative links in active top-level and agent docs resolve', () => {
    const docs = [...TOP_ACTIVE_DOCS, ...allMarkdown];
    const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g;
    for (const rel of docs) {
      const text = read(rel);
      let match: RegExpExecArray | null;
      while ((match = linkPattern.exec(text)) !== null) {
        let target = match[1].trim();
        if (!target || target.startsWith('#') || /^(https?:|mailto:)/i.test(target)) continue;
        target = target.split('#')[0].split('?')[0];
        if (!target || target.includes('<') || target.includes('>')) continue;
        const resolved = path.resolve(path.dirname(path.join(ROOT, rel)), target);
        expect(existsSync(resolved), `${rel} has a dead relative link: ${target}`).toBe(true);
      }
    }
  });

  test('active tracked docs and scripts contain no personal machine path or dummy copy name', () => {
    const files = trackedFiles().filter((rel) => {
      if (rel.startsWith('scripts/')) return true;
      if (rel === 'AGENTS.md' || rel === 'README.md') return true;
      if (!rel.startsWith('docs/')) return false;
      if (rel.startsWith('docs/backlog/') || rel.startsWith('docs/archive/')) return false;
      return rel.endsWith('.md');
    });
    for (const rel of files) {
      const file = path.join(ROOT, rel);
      if (!existsSync(file)) continue;
      const text = readFileSync(file, 'utf8');
      expect(text.includes(PERSONAL_HOME), `${rel} must not contain a personal Windows home path`).toBe(false);
      expect(text.includes(DUMMY_COPY), `${rel} must not mention the dummy copy`).toBe(false);
    }
  });

  test('retired files exist only under docs/archive and the gate report points there', () => {
    for (const name of ARCHIVED_ROLES) {
      expect(existsSync(path.join(ROOT, 'docs/agents/roles', name))).toBe(false);
      expect(existsSync(path.join(ROOT, 'docs/archive/agents/roles', name))).toBe(true);
    }
    for (const name of ARCHIVED_PROMPTS) {
      expect(existsSync(path.join(ROOT, 'docs/agents/prompts', name))).toBe(false);
      expect(existsSync(path.join(ROOT, 'docs/archive/agents/prompts', name))).toBe(true);
    }
    for (const name of ARCHIVED_REQUESTS) {
      expect(existsSync(path.join(ROOT, 'docs/agent-requests', name))).toBe(false);
      expect(existsSync(path.join(ROOT, 'docs/archive/agent-requests', name))).toBe(true);
    }
    expect(existsSync(path.join(ROOT, 'docs/agents/work'))).toBe(false);
    expect(existsSync(path.join(ROOT, 'docs/agent-requests'))).toBe(false);
    expect(existsSync(path.join(ROOT, 'docs/archive/agents/work/README.md'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'docs/archive/agents/work/taskmaster-a2.md'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'docs/archive/agents/work/taskmaster-b2.md'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'docs/archive/README.md'))).toBe(true);

    const gate = read('docs/gates/final.md');
    expect(gate).toContain('docs/archive/');
    expect(gate.split('\n').filter((line) => line.includes('docs/archive/')).length).toBe(1);
    expect(read('docs/handoff.md')).not.toContain('docs/agents/work');
  });

  test('ARCHITECTURE section 1 is a short baseline that points at code and the live board', () => {
    const first = sectionOne();
    expect(first.length).toBeGreaterThan(200);
    expect(first.length).toBeLessThan(2500);
    for (const term of ['../src/sim', '../src/save.ts', '../package.json', 'http://127.0.0.1:5180/', 'roadmap']) {
      expect(first.toLowerCase(), `section 1 must mention ${term}`).toContain(term.toLowerCase());
    }
    expect(first).not.toMatch(/As of 2026|210 cards|SAVE_VERSION\s*=\s*\d+|save v\d+/i);
    expect(first).not.toMatch(RETIRED_FLAG);
  });
});
