import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadCards, makeCtx, run } from '../../packages/board/board';
import { runBoardBrokerCli } from '../../packages/board/board-server';
import { initState, writeState } from '../../packages/board/state';

const root = (process.env.FIXTURE_ROOT ?? '').trim();
if (!root) {
  console.error('FIXTURE_ROOT is required for the E2E board fixture broker.');
  process.exit(2);
}

function cardText(id: string, title: string, deps: string[] = []): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'stage: 4',
    'lane: foundation',
    'size: S',
    'planned: false',
    `deps: [${deps.join(', ')}]`,
    'write_paths:',
    `  - src/sim/fixture-${id.toLowerCase()}.ts`,
    'acceptance:',
    '  - fixture card renders on the live board',
    '---',
    '',
    `# ${id} — ${title}`,
    '',
  ].join('\n');
}

function seedFixture(): void {
  const backlog = path.join(root, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  writeFileSync(path.join(backlog, 'FND-090.md'), cardText('FND-090', 'Fixture claimed card'), 'utf8');
  writeFileSync(path.join(backlog, 'FND-091.md'), cardText('FND-091', 'Fixture accepted card'), 'utf8');
  writeFileSync(path.join(backlog, 'FND-092.md'), cardText('FND-092', 'Fixture blocked card', ['FND-090']), 'utf8');
  writeFileSync(path.join(backlog, 'FND-093.md'), cardText('FND-093', 'Fixture ready card'), 'utf8');

  const ctx = makeCtx(root);
  const cards = loadCards(ctx);
  writeState(ctx, initState(ctx, cards));

  const quiet = (argv: string[]): void => {
    const log = console.log;
    const error = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      const code = run(root, argv);
      if (code !== 0) throw new Error(`Fixture command failed (${code}): ${argv.join(' ')}`);
    } finally {
      console.log = log;
      console.error = error;
    }
  };

  quiet(['open', '--agent', 'taskmaster-a1']);
  quiet(['open', '--agent', 'agent-a1']);
  quiet(['open', '--agent', 'agent-b1']);
  quiet(['claim', 'FND-090', '--agent', 'agent-a1']);
  quiet(['now', '--agent', 'agent-a1', '--note', 'Building fixture card']);
  quiet(['claim', 'FND-091', '--agent', 'agent-b1']);
  quiet(['submit', 'FND-091', '--agent', 'agent-b1', '--note', 'fixture accepted', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/9']);
}

seedFixture();
const code = await runBoardBrokerCli(process.argv.slice(2), { root });
if (code !== 0) process.exit(code);
