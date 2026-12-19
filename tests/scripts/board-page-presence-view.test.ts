import { describe, expect, test } from 'bun:test';
import { BOARD_PAGE_HTML } from '../../packages/board/board-page-view';

describe('live board page: agent activity view', () => {
  test('renders plain doing text and the current card for each agent', () => {
    const html = BOARD_PAGE_HTML;
    expect(html).toContain('plainDoing');
    expect(html).toContain('currentCard');
    expect(html).toContain('lastSeenAt');
    expect(html).toContain('lastActionText');
    expect(html).toContain("agent.plainDoing || agent.doing");
    expect(html).toContain('cardLabelLine(currentCard)');
    expect(html).toContain('cardLinkEl(card, true)');
    expect(html).toContain('No card · direct task');
    expect(html).toContain('Last seen ');
    expect(html).toContain('No activity yet');
    expect(html).toContain('sheet-current-card');
  });

  test('keeps both languages and the existing color markers', () => {
    const html = BOARD_PAGE_HTML;
    // EN and DE labels for the new rows.
    expect(html).toContain("cardLabel: 'Card:'");
    expect(html).toContain("cardLabel: 'Karte:'");
    expect(html).toContain("noCard: 'No card · direct task'");
    expect(html).toContain("noCard: 'Keine Karte · direkte Aufgabe'");
    expect(html).toContain("lastAction: 'Last action'");
    expect(html).toContain("lastAction: 'Letzte Aktion'");
    expect(html).toContain("noActivity: 'No activity yet'");
    expect(html).toContain("noActivity: 'Noch keine Aktivität'");
    // Existing markers stay intact.
    expect(html).toContain('LANE_COLORS');
    expect(html).toContain('function progressBar(done, total, label, color)');
    expect(html).toContain('activityTitle: \'Recent activity\'');
    expect(html).toContain('function activityFeedEl()');
  });

  test('idle agents render last seen text from data and the view has no lease of its own', () => {
    const html = BOARD_PAGE_HTML;
    expect(html).not.toContain('LIVE_LEASE_MS');
    expect(html).toContain("agent.status === 'working'");
    expect(html).toContain("agent.status === 'idle'");
    expect(html).toContain('agent.lastSeenAt');
    expect(html).toContain('lastSeenDid');
    expect(html).toContain('lastSeen');
  });

  test('shows a lead row per chat and counts leads in the swarm header', () => {
    const html = BOARD_PAGE_HTML;
    expect(html).toContain('function leadRowEl(lead)');
    expect(html).toContain('lead-row');
    expect(html).toContain('data-lead');
    expect(html).toContain('lead-badge');
    expect(html).toContain("leadBadge: 'Lead'");
    expect(html).toContain("leadBadge: 'Leitung'");
    expect(html).toContain('if (lead) list.appendChild(leadRowEl(lead))');
    expect(html).toContain('pip lead');
    expect(html).toContain('function agentTotal()');
    expect(html).toContain('if (group.lead) total += 1;');
    expect(html).toContain("t('swarmNote')(workingCount(), agentTotal())");
    expect(html).toContain("if (group.lead && group.lead.status === 'working') n++;");
    expect(html).toContain('group.agents.length + (lead ? 1 : 0)');
  });

  test('lead rows are clickable and open a lead detail panel with last action and notes', () => {
    const html = BOARD_PAGE_HTML;
    const leadFn = html.slice(html.indexOf('function leadRowEl(lead)'), html.indexOf('function chatCardEl(group)'));
    expect(leadFn).toContain("setAttribute('data-lead', lead.id || '')");
    expect(leadFn).toContain("setAttribute('role', 'button')");
    expect(leadFn).toContain("setAttribute('tabindex', '0')");
    expect(leadFn).toContain("addEventListener('click'");
    expect(leadFn).toContain('openAgent(lead.id)');
    expect(leadFn).toContain("ev.key === 'Enter' || ev.key === ' '");
    expect(html).not.toContain('.lead-row { cursor: default; }');
    expect(html).toContain('.lead-row { cursor: pointer; }');
    expect(html).toContain('function leadInfo(id)');
    expect(html).toContain('function renderLeadSheet(leadId)');
    expect(html).toContain('if (leadInfo(agentId)) { renderLeadSheet(agentId); return; }');
    const sheetFn = html.slice(html.indexOf('function renderLeadSheet(leadId)'), html.indexOf('function renderAgentSheet(agentId)'));
    expect(sheetFn).toContain("t('leadBadge')");
    expect(sheetFn).toContain("t('doingNow')");
    expect(sheetFn).toContain("t('idle')");
    expect(sheetFn).toContain('sheetCurrentCardLine(lead.currentCard, lead.status === \'working\')');
    expect(sheetFn).toContain('addSheetLastAction(lead.lastSeenAt, lead.lastActionKind, lead.lastActionText)');
    expect(sheetFn).toContain('addSheetNotes(Array.isArray(lead.recentNotes) ? lead.recentNotes : [])');
    expect(html).toContain('function addSheetSection(heading, buildBody)');
    expect(html).toContain('function sheetCurrentCardLine(card, showWhenNone)');
    expect(html).toContain('function addSheetLastAction(at, kind, text)');
    expect(html).toContain('function addSheetNotes(recentNotes)');
    expect(html).not.toContain('function addSection(heading, buildBody)');
    const helpersFn = html.slice(html.indexOf('function addSheetSection(heading, buildBody)'), html.indexOf('function renderSheet()'));
    expect(helpersFn).toContain("t('currentCard')");
    expect(helpersFn).toContain("t('noCard')");
    expect(helpersFn).toContain("addEventListener('click', function () { openSheet(card.id); })");
    expect(helpersFn).toContain("t('lastAction')");
    expect(helpersFn).toContain("t('lastNotes')");
    expect(helpersFn).toContain("t('noNotes')");
    expect(helpersFn).toContain("el('span', 'sheet-note-text', note.note)");
    expect(helpersFn).not.toContain('shortNote(note.note)');
    expect(html).toContain('white-space: pre-wrap');
  });

  test('inline script still parses and stays text-only', () => {
    const html = BOARD_PAGE_HTML;
    expect(html).not.toContain('innerHTML');
    expect(html).not.toContain('insertAdjacentHTML');
    expect(html).not.toContain('document.write');
    const script = html.match(/<script>([\s\S]*)<\/script>/);
    expect(script).not.toBeNull();
    expect(() => new Function(script![1])).not.toThrow();
  });
});
