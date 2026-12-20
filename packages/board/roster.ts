// Shared account roster for Tycoon 3D.
//
// The project runs on 2 accounts (A and B). Each account has 7 named slots:
// 2 taskmaster slots and 5 agent slots. Freebuff allows at most 5 active
// chats per account, so any 5 of the 7 slots may be open at one time.
// One chat = one main agent. Only read-only auditing subagents are allowed;
// there are no separate lead names.
//
// Account A: taskmaster-a1, taskmaster-a2, agent-a1..agent-a5
// Account B: taskmaster-b1, taskmaster-b2, agent-b1..agent-b5
//
// Add a new account later by adding one entry to ACCOUNTS. Names, slots,
// limits and the live board all come from this config.
//
// Old 8-chat names (taskmaster-1..8, worker-1..24, lead-1..8 and the older
// topic names) are history only. They stay valid for reading old board state,
// notes and accepted cards, but they cannot claim cards or write new live lines.
// Lanes are topic labels only. Any roster agent may claim any ready card.

export type AgentRole = 'agent' | 'taskmaster';

export type SlotKind = 'taskmaster' | 'agent';

export interface AccountConfig {
  /** Short account key used in board names, for example "a". */
  id: string;
  label: string;
  color: string;
  /** Number of taskmaster slots. Default 2. */
  taskmasterSlots: number;
  /** Number of agent slots. Default 5. */
  agentSlots: number;
  /** Maximum active chats for this account. Default 5 (Freebuff limit). */
  maxActiveChats: number;
}

export const DEFAULT_TASKMASTER_SLOTS = 2;
export const DEFAULT_AGENT_SLOTS = 5;
export const DEFAULT_MAX_ACTIVE_CHATS = 5;

export const ACCOUNTS: AccountConfig[] = [
  {
    id: 'a',
    label: 'Account A',
    color: '#5b9dff',
    taskmasterSlots: DEFAULT_TASKMASTER_SLOTS,
    agentSlots: DEFAULT_AGENT_SLOTS,
    maxActiveChats: DEFAULT_MAX_ACTIVE_CHATS,
  },
  {
    id: 'b',
    label: 'Account B',
    color: '#f6b73c',
    taskmasterSlots: DEFAULT_TASKMASTER_SLOTS,
    agentSlots: DEFAULT_AGENT_SLOTS,
    maxActiveChats: DEFAULT_MAX_ACTIVE_CHATS,
  },
];

export interface RosterAgent {
  id: string;
  label: string;
  shortLabel: string;
  role: AgentRole;
  account: string;
  accountLabel: string;
  slot: string;
  slotNumber: number;
  color: string;
}

export interface AccountGroup {
  account: string;
  label: string;
  color: string;
  maxActiveChats: number;
  agents: RosterAgent[];
  taskmasters: RosterAgent[];
}

const SLOT_LIMIT_PATTERN = /^[a-z][a-z0-9]{0,7}$/;

export function validateAccountConfig(account: AccountConfig): void {
  if (!SLOT_LIMIT_PATTERN.test(account.id)) {
    throw new Error(`Invalid account id "${account.id}". Use 1-8 lowercase letters or digits.`);
  }
  if (!account.label.trim()) throw new Error(`Account ${account.id} needs a label.`);
  if (!Number.isInteger(account.taskmasterSlots) || account.taskmasterSlots < 1) {
    throw new Error(`Account ${account.id} needs at least one taskmaster slot.`);
  }
  if (!Number.isInteger(account.agentSlots) || account.agentSlots < 1) {
    throw new Error(`Account ${account.id} needs at least one agent slot.`);
  }
  if (!Number.isInteger(account.maxActiveChats) || account.maxActiveChats < 1) {
    throw new Error(`Account ${account.id} needs a positive maxActiveChats value.`);
  }
  if (account.maxActiveChats > account.taskmasterSlots + account.agentSlots) {
    throw new Error(`Account ${account.id}: maxActiveChats cannot exceed its slot count.`);
  }
}

export function buildAccountRoster(accounts: AccountConfig[] = ACCOUNTS): {
  agents: RosterAgent[];
  groups: AccountGroup[];
} {
  const agents: RosterAgent[] = [];
  const groups: AccountGroup[] = [];
  const seenAccounts = new Set<string>();
  const seenIds = new Set<string>();
  for (const account of accounts) {
    validateAccountConfig(account);
    if (seenAccounts.has(account.id)) throw new Error(`Duplicate account id: ${account.id}`);
    seenAccounts.add(account.id);
    const groupAgents: RosterAgent[] = [];
    const taskmasters: RosterAgent[] = [];
    for (let index = 1; index <= account.taskmasterSlots; index++) {
      const id = `taskmaster-${account.id}${index}`;
      const agent: RosterAgent = {
        id,
        label: `${account.label} · Taskmaster ${index}`,
        shortLabel: `TM ${account.id.toUpperCase()}${index}`,
        role: 'taskmaster',
        account: account.id,
        accountLabel: account.label,
        slot: `tm${index}`,
        slotNumber: index,
        color: account.color,
      };
      if (seenIds.has(id)) throw new Error(`Duplicate roster name: ${id}`);
      seenIds.add(id);
      groupAgents.push(agent);
      taskmasters.push(agent);
    }
    for (let index = 1; index <= account.agentSlots; index++) {
      const id = `agent-${account.id}${index}`;
      const agent: RosterAgent = {
        id,
        label: `${account.label} · Agent ${index}`,
        shortLabel: `Agent ${account.id.toUpperCase()}${index}`,
        role: 'agent',
        account: account.id,
        accountLabel: account.label,
        slot: `agent${index}`,
        slotNumber: index,
        color: account.color,
      };
      if (seenIds.has(id)) throw new Error(`Duplicate roster name: ${id}`);
      seenIds.add(id);
      groupAgents.push(agent);
    }
    agents.push(...groupAgents);
    groups.push({
      account: account.id,
      label: account.label,
      color: account.color,
      maxActiveChats: account.maxActiveChats,
      agents: groupAgents,
      taskmasters,
    });
  }
  return { agents, groups };
}

const BUILT = buildAccountRoster(ACCOUNTS);

export const ROSTER_AGENTS: RosterAgent[] = BUILT.agents;
export const ACCOUNT_GROUPS: AccountGroup[] = BUILT.groups;

/** Old 8-chat names and pre-swarm names. History only: never valid for new claims. */
const OLD_ROSTER_NAMES: string[] = [];
for (let i = 1; i <= 8; i++) OLD_ROSTER_NAMES.push(`taskmaster-${i}`);
for (let i = 1; i <= 24; i++) OLD_ROSTER_NAMES.push(`worker-${i}`);
for (let i = 1; i <= 8; i++) OLD_ROSTER_NAMES.push(`lead-${i}`);

export const LEGACY_AGENT_IDS: string[] = [
  'advisor',
  'worker-systems',
  'worker-audio',
  'worker-industry',
  'worker-graphics',
  'worker-fleet',
  ...OLD_ROSTER_NAMES,
];

function legacyLabel(id: string): string {
  const taskmaster = /^taskmaster-(\d+)$/.exec(id);
  if (taskmaster) return `Taskmaster ${taskmaster[1]} (legacy)`;
  const worker = /^worker-(\d+)$/.exec(id);
  if (worker) return `Worker ${worker[1]} (legacy)`;
  const lead = /^lead-(\d+)$/.exec(id);
  if (lead) return `Lead ${lead[1]} (legacy)`;
  return id;
}

export const LEGACY_AGENT_LABELS: Record<string, string> = {
  advisor: 'Advisor (legacy Taskmaster)',
  'worker-systems': 'Systems (legacy)',
  'worker-audio': 'Sound (legacy)',
  'worker-industry': 'Industry (legacy)',
  'worker-graphics': 'Graphics (legacy)',
  'worker-fleet': 'Vehicles (legacy)',
  ...Object.fromEntries(OLD_ROSTER_NAMES.map((id) => [id, legacyLabel(id)])),
};

const BY_ID = new Map<string, RosterAgent>(ROSTER_AGENTS.map((agent) => [agent.id, agent]));
const LEGACY = new Set(LEGACY_AGENT_IDS);
const GROUP_BY_ACCOUNT = new Map<string, AccountGroup>(ACCOUNT_GROUPS.map((group) => [group.account, group]));

export function accountGroup(accountId: string): AccountGroup | undefined {
  return GROUP_BY_ACCOUNT.get(accountId);
}

/** True for a current account slot name (for example agent-a1 or taskmaster-b2). */
export function isRosterAgent(id: string): boolean {
  return BY_ID.has(id);
}

/** Old lead names are history only. There are no active chat lead rows in the account model. */
export function isLeadAgent(id: string): boolean {
  return /^lead-\d+$/.test(id);
}

/** True for a current roster name or any old history-only name. */
export function isKnownAgent(id: string): boolean {
  return BY_ID.has(id) || LEGACY.has(id);
}

export function isLegacyAgent(id: string): boolean {
  return LEGACY.has(id) && !BY_ID.has(id);
}

export function rosterAgent(id: string): RosterAgent | undefined {
  return BY_ID.get(id);
}

export function agentLabel(id: string): string {
  return BY_ID.get(id)?.label ?? LEGACY_AGENT_LABELS[id] ?? id;
}

export function agentColor(id: string): string {
  return BY_ID.get(id)?.color ?? '#94a3b8';
}

export function agentRole(id: string): AgentRole | null {
  return BY_ID.get(id)?.role ?? null;
}

export function agentAccount(id: string): string | null {
  return BY_ID.get(id)?.account ?? null;
}

export function accountColor(accountId: string): string {
  return GROUP_BY_ACCOUNT.get(accountId)?.color ?? '#94a3b8';
}

export function rosterIdsForAccount(accountId: string): string[] {
  return GROUP_BY_ACCOUNT.get(accountId)?.agents.map((agent) => agent.id) ?? [];
}

export const TASKMASTER_IDS: string[] = ROSTER_AGENTS.filter((agent) => agent.role === 'taskmaster').map(
  (agent) => agent.id,
);
export const AGENT_IDS: string[] = ROSTER_AGENTS.filter((agent) => agent.role === 'agent').map((agent) => agent.id);
