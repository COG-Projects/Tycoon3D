// Plain-language agent activity helpers shared by the board and live page.

export interface AgentActivity {
  at: string;
  kind: 'claimed' | 'parked' | 'submitted' | 'note' | 'live';
  doing: string;
  cardId?: string | null;
  cardTitle?: string | null;
}

/** Trim text to one line and shorten it at a word boundary. */
export function simplifyText(text: string, maxLength = 72): string {
  const line = String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (line.length <= maxLength) return line;
  const cut = line.slice(0, Math.max(1, maxLength - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const body = (lastSpace >= Math.floor(maxLength * 0.55) ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.-]+$/, '');
  return `${body}…`;
}

/** Short plain description for a card: drop the detail after a colon when the lead part is useful. */
export function simplifyCardTitle(title: string, maxLength = 72): string {
  let text = String(title ?? '')
    .replace(/[`"'“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const colon = text.indexOf(':');
  if (colon >= 16) {
    const lead = text.slice(0, colon).trim();
    if (lead.length >= 16) text = lead;
  }
  return simplifyText(text, maxLength);
}

/** Safe lookup of an agent's stored activity. */
export function activityFor(
  state: { activity?: Record<string, AgentActivity> },
  agentId: string,
): AgentActivity | null {
  const activity = state?.activity;
  if (!activity || typeof activity !== 'object' || Array.isArray(activity)) return null;
  const found = activity[agentId];
  if (!found || typeof found !== 'object') return null;
  return found;
}
