// Shared swarm roster for Tycoon 3D.
// Eight chats run as leads. Each chat starts up to 4 subagents (32 in total):
// Chat 1: Taskmaster 1 (taskmaster-1..4), Chat 2: Taskmaster 2 (taskmaster-5..8),
// Chat 3: Worker Swarm 1 (worker-1..4), Chat 4: Worker Swarm 2 (worker-5..8),
// Chat 5: Worker Swarm 3 (worker-9..12), Chat 6: Worker Swarm 4 (worker-13..16),
// Chat 7: Worker Swarm 5 (worker-17..20), Chat 8: Worker Swarm 6 (worker-21..24).
// Each chat also has a lead name (lead-1..lead-8) for live lines and activity
// only. Lead names cannot claim cards.
// Lanes are topic labels only. Any worker or taskmaster may claim any ready card.
// Each chat has one color. All agents in the chat share it, so a color means a chat.

export type AgentRole = 'worker' | 'taskmaster';

export interface RosterAgent {
  id: string;
  label: string;
  role: AgentRole;
  chat: number;
  color: string;
}

export const ROSTER_AGENTS: RosterAgent[] = [
  { id: 'taskmaster-1', label: 'Taskmaster 1', role: 'taskmaster', chat: 1, color: '#f6b73c' },
  { id: 'taskmaster-2', label: 'Taskmaster 2', role: 'taskmaster', chat: 1, color: '#f6b73c' },
  { id: 'taskmaster-3', label: 'Taskmaster 3', role: 'taskmaster', chat: 1, color: '#f6b73c' },
  { id: 'taskmaster-4', label: 'Taskmaster 4', role: 'taskmaster', chat: 1, color: '#f6b73c' },
  { id: 'taskmaster-5', label: 'Taskmaster 5', role: 'taskmaster', chat: 2, color: '#f472b6' },
  { id: 'taskmaster-6', label: 'Taskmaster 6', role: 'taskmaster', chat: 2, color: '#f472b6' },
  { id: 'taskmaster-7', label: 'Taskmaster 7', role: 'taskmaster', chat: 2, color: '#f472b6' },
  { id: 'taskmaster-8', label: 'Taskmaster 8', role: 'taskmaster', chat: 2, color: '#f472b6' },
  { id: 'worker-1', label: 'Worker 1', role: 'worker', chat: 3, color: '#5b9dff' },
  { id: 'worker-2', label: 'Worker 2', role: 'worker', chat: 3, color: '#5b9dff' },
  { id: 'worker-3', label: 'Worker 3', role: 'worker', chat: 3, color: '#5b9dff' },
  { id: 'worker-4', label: 'Worker 4', role: 'worker', chat: 3, color: '#5b9dff' },
  { id: 'worker-5', label: 'Worker 5', role: 'worker', chat: 4, color: '#34d399' },
  { id: 'worker-6', label: 'Worker 6', role: 'worker', chat: 4, color: '#34d399' },
  { id: 'worker-7', label: 'Worker 7', role: 'worker', chat: 4, color: '#34d399' },
  { id: 'worker-8', label: 'Worker 8', role: 'worker', chat: 4, color: '#34d399' },
  { id: 'worker-9', label: 'Worker 9', role: 'worker', chat: 5, color: '#c084fc' },
  { id: 'worker-10', label: 'Worker 10', role: 'worker', chat: 5, color: '#c084fc' },
  { id: 'worker-11', label: 'Worker 11', role: 'worker', chat: 5, color: '#c084fc' },
  { id: 'worker-12', label: 'Worker 12', role: 'worker', chat: 5, color: '#c084fc' },
  { id: 'worker-13', label: 'Worker 13', role: 'worker', chat: 6, color: '#ff8a4c' },
  { id: 'worker-14', label: 'Worker 14', role: 'worker', chat: 6, color: '#ff8a4c' },
  { id: 'worker-15', label: 'Worker 15', role: 'worker', chat: 6, color: '#ff8a4c' },
  { id: 'worker-16', label: 'Worker 16', role: 'worker', chat: 6, color: '#ff8a4c' },
  { id: 'worker-17', label: 'Worker 17', role: 'worker', chat: 7, color: '#38cfe8' },
  { id: 'worker-18', label: 'Worker 18', role: 'worker', chat: 7, color: '#38cfe8' },
  { id: 'worker-19', label: 'Worker 19', role: 'worker', chat: 7, color: '#38cfe8' },
  { id: 'worker-20', label: 'Worker 20', role: 'worker', chat: 7, color: '#38cfe8' },
  { id: 'worker-21', label: 'Worker 21', role: 'worker', chat: 8, color: '#ef4444' },
  { id: 'worker-22', label: 'Worker 22', role: 'worker', chat: 8, color: '#ef4444' },
  { id: 'worker-23', label: 'Worker 23', role: 'worker', chat: 8, color: '#ef4444' },
  { id: 'worker-24', label: 'Worker 24', role: 'worker', chat: 8, color: '#ef4444' },
];

// Old names stay valid only for board history, accepted cards, existing claims
// and old notes. New claims use the roster names above.
export const LEGACY_AGENT_IDS = [
  'advisor',
  'worker-systems',
  'worker-audio',
  'worker-industry',
  'worker-graphics',
  'worker-fleet',
];

export const LEGACY_AGENT_LABELS: Record<string, string> = {
  advisor: 'Advisor (legacy Taskmaster)',
  'worker-systems': 'Systems (legacy)',
  'worker-audio': 'Sound (legacy)',
  'worker-industry': 'Industry (legacy)',
  'worker-graphics': 'Graphics (legacy)',
  'worker-fleet': 'Vehicles (legacy)',
};

export interface ChatGroup {
  chat: number;
  label: string;
  role: AgentRole;
  agents: RosterAgent[];
}

const CHAT_LABELS: Record<number, string> = {
  1: 'Taskmaster 1',
  2: 'Taskmaster 2',
  3: 'Worker Swarm 1',
  4: 'Worker Swarm 2',
  5: 'Worker Swarm 3',
  6: 'Worker Swarm 4',
  7: 'Worker Swarm 5',
  8: 'Worker Swarm 6',
};

export const CHAT_GROUPS: ChatGroup[] = [1, 2, 3, 4, 5, 6, 7, 8].map((chat) => ({
  chat,
  label: CHAT_LABELS[chat],
  role: chat <= 2 ? 'taskmaster' : 'worker',
  agents: ROSTER_AGENTS.filter((agent) => agent.chat === chat),
}));

/** A chat lead is the main chat agent of one of the 8 chats. It has its own
 * board name for live lines and activity, but it cannot claim cards. */
export interface LeadAgent {
  id: string;
  label: string;
  chat: number;
  color: string;
}

export const LEAD_AGENTS: LeadAgent[] = CHAT_GROUPS.map((group) => ({
  id: `lead-${group.chat}`,
  label: `${group.label} (lead)`,
  chat: group.chat,
  color: group.agents[0]?.color ?? '#94a3b8',
}));
export const LEAD_IDS: string[] = LEAD_AGENTS.map((lead) => lead.id);

const BY_ID = new Map<string, RosterAgent>(ROSTER_AGENTS.map((agent) => [agent.id, agent]));
const LEAD_BY_ID = new Map<string, LeadAgent>(LEAD_AGENTS.map((lead) => [lead.id, lead]));
const LEGACY = new Set(LEGACY_AGENT_IDS);

/** True for a current roster name (worker-1..24, taskmaster-1..8). */
export function isRosterAgent(id: string): boolean {
  return BY_ID.has(id);
}

/** True for a chat lead board name (lead-1..lead-8). */
export function isLeadAgent(id: string): boolean {
  return LEAD_BY_ID.has(id);
}

/** True for a current roster name, a chat lead name or an old legacy name. */
export function isKnownAgent(id: string): boolean {
  return BY_ID.has(id) || LEAD_BY_ID.has(id) || LEGACY.has(id);
}

export function isLegacyAgent(id: string): boolean {
  return LEGACY.has(id) && !BY_ID.has(id);
}

export function rosterAgent(id: string): RosterAgent | undefined {
  return BY_ID.get(id);
}

export function leadAgent(id: string): LeadAgent | undefined {
  return LEAD_BY_ID.get(id);
}

export function agentLabel(id: string): string {
  return BY_ID.get(id)?.label ?? LEAD_BY_ID.get(id)?.label ?? LEGACY_AGENT_LABELS[id] ?? id;
}

export function agentColor(id: string): string {
  return BY_ID.get(id)?.color ?? LEAD_BY_ID.get(id)?.color ?? '#94a3b8';
}

export function agentRole(id: string): AgentRole | null {
  return BY_ID.get(id)?.role ?? null;
}

export function agentChat(id: string): number | null {
  return BY_ID.get(id)?.chat ?? LEAD_BY_ID.get(id)?.chat ?? null;
}

export const WORKER_IDS: string[] = ROSTER_AGENTS.filter((agent) => agent.role === 'worker').map((agent) => agent.id);
export const TASKMASTER_IDS: string[] = ROSTER_AGENTS.filter((agent) => agent.role === 'taskmaster').map((agent) => agent.id);
export const AGENT_IDS: string[] = ROSTER_AGENTS.map((agent) => agent.id);
