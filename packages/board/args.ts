// CLI argument parsing, agent checks and PR URL extraction.

import { agentRole, isKnownAgent, isLeadAgent, isRosterAgent } from './roster';
import { PR_URL_PATTERN } from './types';
import type { Ctx, Flags, ParsedArgs } from './types';

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          // Boolean flags do not swallow the next positional argument.
          if (['json', 'integration', 'all', 'help'].includes(key)) flags[key] = true;
          else flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

export function requireAgent(ctx: Ctx, flags: Flags): string {
  const fromFlag = typeof flags.agent === 'string' ? flags.agent.trim() : '';
  const fromCtx = (ctx.agent ?? '').trim();
  const fromEnv = (process.env.BOARD_AGENT ?? '').trim();
  const agent = fromFlag || fromCtx || fromEnv;
  if (!agent) throw new Error('Missing --agent <name> (or set BOARD_AGENT).');
  return agent;
}

/** Like requireAgent, but rejects names that are not a roster or history name. */
export function requireKnownAgent(ctx: Ctx, flags: Flags): string {
  const agent = requireAgent(ctx, flags);
  if (!isKnownAgent(agent)) {
    throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
  }
  return agent;
}

/** New work must use a current account slot name, never an old history name. */
export function requireRosterAgent(ctx: Ctx, flags: Flags): string {
  const agent = requireAgent(ctx, flags);
  if (!isKnownAgent(agent)) {
    throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
  }
  if (isLeadAgent(agent)) {
    throw new Error(`${agent} is an old lead name. One chat = one main agent now; use your account slot name such as agent-a1.`);
  }
  if (!isRosterAgent(agent)) {
    throw new Error(`${agent} is a legacy history-only name. Use a current account slot name such as agent-a1 or taskmaster-a1.`);
  }
  return agent;
}

/** Accept, reopen and add are taskmaster-only actions on current slot names. */
export function requireTaskmaster(ctx: Ctx, flags: Flags): string {
  const agent = requireRosterAgent(ctx, flags);
  if (agentRole(agent) !== 'taskmaster') {
    throw new Error(`${agent} is not a taskmaster. Only current taskmaster slots (taskmaster-a1/a2, taskmaster-b1/b2) can do this.`);
  }
  return agent;
}

/** The right clear command for a current roster agent. */
export function clearHint(agent: string): string {
  return `bun run board now --agent ${agent} --clear`;
}

/** Extract the first GitHub pull request URL from a note. */
export function extractPrUrl(text: string): string | null {
  const match = PR_URL_PATTERN.exec(text ?? '');
  return match ? match[0] : null;
}

/** Open chat slots that are still fresh. Returns agent -> opened/last refreshed ISO time. */
