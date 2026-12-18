// Shared swarm roster for Tycoon 3D.
// Eight chats run as leads. Each chat starts up to 4 subagents (32 in total):
// Chat 1: Taskmaster 1 (taskmaster-1..4), Chat 2: Taskmaster 2 (taskmaster-5..8),
// Chat 3: Worker Swarm 1 (worker-1..4), Chat 4: Worker Swarm 2 (worker-5..8),
// Chat 5: Worker Swarm 3 (worker-9..12), Chat 6: Worker Swarm 4 (worker-13..16),
// Chat 7: Worker Swarm 5 (worker-17..20), Chat 8: Worker Swarm 6 (worker-21..24).
// Lanes are topic labels only. Any worker or taskmaster may claim any ready card.

export type AgentRole = 'worker' | 'taskmaster';

export interface RosterAgent {
  id: string;
  label: string;
  role: AgentRole;
  chat: number;
  color: string;
}

export const ROSTER_AGENTS: RosterAgent[] = [
  { id: 'taskmaster-1', label: 'Taskmaster 1', role: 'taskmaster', chat: 1, color: '#f59e0b' },
  { id: 'taskmaster-2', label: 'Taskmaster 2', role: 'taskmaster', chat: 1, color: '#ef4444' },
  { id: 'taskmaster-3', label: 'Taskmaster 3', role: 'taskmaster', chat: 1, color: '#ec4899' },
  { id: 'taskmaster-4', label: 'Taskmaster 4', role: 'taskmaster', chat: 1, color: '#f97316' },
  { id: 'taskmaster-5', label: 'Taskmaster 5', role: 'taskmaster', chat: 2, color: '#d946ef' },
  { id: 'taskmaster-6', label: 'Taskmaster 6', role: 'taskmaster', chat: 2, color: '#b91c1c' },
  { id: 'taskmaster-7', label: 'Taskmaster 7', role: 'taskmaster', chat: 2, color: '#fb7185' },
  { id: 'taskmaster-8', label: 'Taskmaster 8', role: 'taskmaster', chat: 2, color: '#c026d3' },
  { id: 'worker-1', label: 'Worker 1', role: 'worker', chat: 3, color: '#fbbf24' },
  { id: 'worker-2', label: 'Worker 2', role: 'worker', chat: 3, color: '#facc15' },
  { id: 'worker-3', label: 'Worker 3', role: 'worker', chat: 3, color: '#a3e635' },
  { id: 'worker-4', label: 'Worker 4', role: 'worker', chat: 3, color: '#84cc16' },
  { id: 'worker-5', label: 'Worker 5', role: 'worker', chat: 4, color: '#34d399' },
  { id: 'worker-6', label: 'Worker 6', role: 'worker', chat: 4, color: '#10b981' },
  { id: 'worker-7', label: 'Worker 7', role: 'worker', chat: 4, color: '#2dd4bf' },
  { id: 'worker-8', label: 'Worker 8', role: 'worker', chat: 4, color: '#14b8a6' },
  { id: 'worker-9', label: 'Worker 9', role: 'worker', chat: 5, color: '#38bdf8' },
  { id: 'worker-10', label: 'Worker 10', role: 'worker', chat: 5, color: '#0ea5e9' },
  { id: 'worker-11', label: 'Worker 11', role: 'worker', chat: 5, color: '#60a5fa' },
  { id: 'worker-12', label: 'Worker 12', role: 'worker', chat: 5, color: '#3b82f6' },
  { id: 'worker-13', label: 'Worker 13', role: 'worker', chat: 6, color: '#818cf8' },
  { id: 'worker-14', label: 'Worker 14', role: 'worker', chat: 6, color: '#6366f1' },
  { id: 'worker-15', label: 'Worker 15', role: 'worker', chat: 6, color: '#a78bfa' },
  { id: 'worker-16', label: 'Worker 16', role: 'worker', chat: 6, color: '#8b5cf6' },
  { id: 'worker-17', label: 'Worker 17', role: 'worker', chat: 7, color: '#c084fc' },
  { id: 'worker-18', label: 'Worker 18', role: 'worker', chat: 7, color: '#e879f9' },
  { id: 'worker-19', label: 'Worker 19', role: 'worker', chat: 7, color: '#f472b6' },
  { id: 'worker-20', label: 'Worker 20', role: 'worker', chat: 7, color: '#fb923c' },
  { id: 'worker-21', label: 'Worker 21', role: 'worker', chat: 8, color: '#f87171' },
  { id: 'worker-22', label: 'Worker 22', role: 'worker', chat: 8, color: '#fdba74' },
  { id: 'worker-23', label: 'Worker 23', role: 'worker', chat: 8, color: '#fde047' },
  { id: 'worker-24', label: 'Worker 24', role: 'worker', chat: 8, color: '#5eead4' },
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

const BY_ID = new Map<string, RosterAgent>(ROSTER_AGENTS.map((agent) => [agent.id, agent]));
const LEGACY = new Set(LEGACY_AGENT_IDS);

/** True for a current roster name (worker-1..24, taskmaster-1..8). */
export function isRosterAgent(id: string): boolean {
  return BY_ID.has(id);
}

/** True for a current roster name or an old legacy name. */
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

export function agentChat(id: string): number | null {
  return BY_ID.get(id)?.chat ?? null;
}

export const WORKER_IDS: string[] = ROSTER_AGENTS.filter((agent) => agent.role === 'worker').map((agent) => agent.id);
export const TASKMASTER_IDS: string[] = ROSTER_AGENTS.filter((agent) => agent.role === 'taskmaster').map((agent) => agent.id);
export const AGENT_IDS: string[] = ROSTER_AGENTS.map((agent) => agent.id);
