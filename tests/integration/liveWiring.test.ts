import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatMoney } from '../../src/ui/hud';
import { deliveryToastText, wireHudEvents } from '../../src/ui/appWiring';

// QA-049 live-wiring guards.
//
// These tests fail when live unlock sync, delivery feedback or the finance/HUD panels are
// removed from the real game paths. They read the live wiring files and also drive the HUD
// event feedback with a paid delivery event.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readSource(rel: string): string {
  return readFileSync(path.join(ROOT, rel), 'utf8');
}

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
      } else if (ch === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
      } else {
        if (ch === "'") state = 'single';
        else if (ch === '"') state = 'double';
        else if (ch === '`') state = 'template';
        out += ch;
        i += 1;
      }
    } else if (state === 'line') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
    } else if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
    } else {
      const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
      if (ch === '\\') {
        out += ch + (next ?? '');
        i += 2;
      } else if (ch === quote) {
        state = 'code';
        out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
    }
  }
  return out;
}

const WIRING_CONTROLLERS = [
  'src/app/wiring/hudPanels.ts',
  'src/app/wiring/inputTools.ts',
  'src/app/wiring/buildTools.ts',
  'src/app/wiring/settingsCamera.ts',
  'src/app/wiring/saveMenu.ts',
  'src/app/wiring/frameGlue.ts',
] as const;

// FND-061: this test pins the live HUD panel wiring. FND-058, FND-059 and FND-060 move that
// wiring out of src/main.ts into controllers under src/app/wiring/, so read main plus the
// controllers that exist on this tree.
function readMainWithWiring(): string {
  const files = ['src/main.ts', ...WIRING_CONTROLLERS.filter((rel) => existsSync(path.join(ROOT, rel)))];
  return files.map((rel) => stripComments(readSource(rel))).join('\n');
}

function blockAt(source: string, openAt: number, label: string): string {
  if (openAt < 0) throw new Error(`Missing block after live wiring marker: ${label}`);
  let depth = 0;
  let quote: string | null = null;
  for (let i = openAt; i < source.length; i++) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openAt, i + 1);
    }
  }
  throw new Error(`Unclosed block after live wiring marker: ${label}`);
}

function extractBlock(source: string, marker: string): string {
  const markerAt = source.indexOf(marker);
  if (markerAt < 0) throw new Error(`Missing live wiring marker: ${marker}`);
  const openAt = source.indexOf('{', markerAt + marker.length - 1);
  return blockAt(source, openAt, marker);
}

function extractFunction(source: string, name: string): string {
  const pattern = new RegExp(`(?:export\\s+)?function\\s+${name}\\s*\\(`);
  const match = pattern.exec(source);
  if (!match) throw new Error(`Missing live wiring function: ${name}`);
  const openParen = source.indexOf('(', match.index);
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParen; i < source.length; i++) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const openAt = source.indexOf('{', i + 1);
        return blockAt(source, openAt, `function ${name}`);
      }
    }
  }
  throw new Error(`Unclosed parameter list for live wiring function: ${name}`);
}

describe('QA-049 live-wiring guards', () => {
  test('legacy and fleet deliveries sync unlocks on the live tick path', () => {
    const systems = stripComments(readSource('src/sim/core/systems.ts'));
    expect(systems).toContain("import { syncLiveDeliveryMilestones } from '../fleet/liveTick';");
    const payDelivery = extractFunction(systems, 'payDelivery');
    expect(payDelivery).toContain("recordLedgerEntry(ctx.state, { category: 'delivery'");
    expect(payDelivery).toContain('syncLiveDeliveryMilestones(ctx);');

    const liveTick = stripComments(readSource('src/sim/fleet/liveTick.ts'));
    expect(liveTick).toContain(
      "import { MilestoneUnlockHooks, applyLiveDeliveryMilestones } from './milestoneHooks';",
    );
    const syncLive = extractFunction(liveTick, 'syncLiveDeliveryMilestones');
    expect(syncLive).toContain('applyLiveDeliveryMilestones(ctx.state, runtime.milestones);');
    const serveLiveStop = extractFunction(liveTick, 'serveLiveStopCore');
    expect(serveLiveStop).toContain('bookDelivery(state, vehicle, payable, stop);');
    expect(serveLiveStop).toContain(
      'if (payable > 0) applyLiveDeliveryMilestones(state, runtime.milestones);',
    );

    const hooks = stripComments(readSource('src/sim/fleet/milestoneHooks.ts'));
    const applyLive = extractFunction(hooks, 'applyLiveDeliveryMilestones');
    expect(applyLive).toContain('hooks.apply(game)');
    const applyMilestones = extractFunction(hooks, 'applyMilestoneUnlocks');
    expect(applyMilestones).toContain('game.unlocks = cloneUnlockState(result.unlockState);');
    const hookApply = extractBlock(hooks, 'apply(game: GameState): MilestoneApplyResult {');
    expect(hookApply).toContain('applyMilestoneUnlocks(game, this.options())');
  });

  test('live delivery feedback stays wired from simulation events to HUD toast and audio', () => {
    const mainSource = stripComments(readSource('src/main.ts'));
    const wiring = readMainWithWiring();
    const wiringSteps = [
      'const sim = Simulation.newGame();',
      'wireAudio(sim);',
      'const wiring = wireSim(sim);',
      'const actions = wiring.actions;',
    ];
    const positions = wiringSteps.map((step) => mainSource.indexOf(step));
    for (let i = 0; i < wiringSteps.length; i++) {
      expect(positions[i], wiringSteps[i]).toBeGreaterThanOrEqual(0);
      if (i > 0) expect(positions[i]!).toBeGreaterThan(positions[i - 1]!);
    }
    const hudEventsAt = wiring.indexOf(
      'wireHudEvents({ hud: eventHud, sim, events: wiring.ui.events });',
    );
    expect(hudEventsAt).toBeGreaterThan(positions[positions.length - 1]!);
    expect(mainSource).toMatch(/import\s*\{[^}]*wireAudio[^}]*\}\s*from\s*'\.\/app\/wiring\/audio';/);
    expect(mainSource).toMatch(/import\s*\{[^}]*wireLiveCamera[^}]*\}\s*from\s*'\.\/app\/wiring\/audio';/);
    expect(mainSource).toContain('wireLiveCamera(renderer.rig, () => liveView);');
    expect(wiring).toMatch(/import \{ wireHudEvents \} from '(?:\.\/|\.\.\/\.\.\/)ui\/appWiring';/);
    expect(wiring).toContain(
      "update: errorBoundary.guard('hud.events.update', (target: Simulation) => hud.update(target))",
    );
    expect(wiring).toContain("toast: errorBoundary.guard('hud.events.toast'");
    expect(wiring).toContain('hud.toast(text, kind)');

    const appWiring = stripComments(readSource('src/ui/appWiring.ts'));
    const toastText = extractFunction(appWiring, 'deliveryToastText');
    expect(toastText).toContain("event.type !== 'deliveryPaid'");
    expect(toastText).toContain('event.payload');
    expect(toastText).toContain('formatMoney(payment)');
    const wireHud = extractFunction(appWiring, 'wireHudEvents');
    expect(wireHud).toContain('events.subscribe');
    expect(wireHud).toContain('hud.update(sim)');
    expect(wireHud).toContain('const text = deliveryToastText(event)');
    expect(wireHud).toContain("hud.toast(text, 'info')");
    expect(wireHud).toContain('showDeliveryToasts');

    const audioWiring = stripComments(readSource('src/app/wiring/audio.ts'));
    expect(audioWiring).toContain('connectSimEvents(sim)');
    expect(audioWiring).toContain('install.installAudio(sim)');
    const audioHooks = stripComments(readSource('src/audio/eventHooks.ts'));
    expect(audioHooks).toContain("delivery: ['deliveryPaid', 'deliveryCompleted']");
  });

  test('a paid delivery shows one HUD toast through wireHudEvents', () => {
    type Listener = (event: unknown) => void;
    let listener: Listener | null = null;
    const events = {
      subscribe(next: Listener) {
        listener = next;
        return () => {
          listener = null;
        };
      },
    };
    const updates: unknown[] = [];
    const toasts: Array<{ text: string; kind: string | undefined }> = [];
    const hud = {
      update(sim: unknown) {
        updates.push(sim);
      },
      toast(text: string, kind?: 'info' | 'error') {
        toasts.push({ text, kind });
      },
    };
    const sim = { id: 'live-sim' };
    const wiring = wireHudEvents({
      hud,
      sim: sim as never,
      events: events as never,
    });
    const event = {
      type: 'deliveryPaid',
      tick: 5,
      payload: { amount: 3, payment: 72 },
    } as never;
    expect(deliveryToastText(event)).toBe(`Delivered 3 units for ${formatMoney(72)}.`);
    listener?.(event);
    expect(updates).toEqual([sim]);
    expect(toasts).toEqual([
      { text: `Delivered 3 units for ${formatMoney(72)}.`, kind: 'info' },
    ]);
    wiring.dispose();
    listener?.(event);
    expect(updates).toHaveLength(1);
    expect(toasts).toHaveLength(1);
  });

  test('finance and HUD panels stay mounted and live in main.ts and the wiring controllers', () => {
    const main = readMainWithWiring();
    expect(main).toMatch(
      /import \{ HUD_PANEL_IDS, HudShell, type HudPanelId \} from '(?:\.\/|\.\.\/\.\.\/)ui\/panels\/hudShell';/,
    );
    expect(main).toMatch(
      /import \{ createFinancePanel, type FinancePanel \} from '(?:\.\/|\.\.\/\.\.\/)ui\/panels\/financePanel';/,
    );
    expect(main).toContain('hudShell = new HudShell({');
    expect(main).toContain('registerShellPanels(hudShell);');
    const registerShellPanels = extractFunction(main, 'registerShellPanels');
    expect(registerShellPanels).toContain('for (const panelId of HUD_PANEL_IDS)');
    expect(registerShellPanels).toContain('shell.registerPanel(panelId, (body) => {');
    expect(registerShellPanels).toContain('renderShellPanel(body, panelId);');

    const financeRegistration = extractBlock(main, "hudShell.registerPanel('finance', (body) => {");
    expect(financeRegistration).toContain('const panel = financePanel ?? createFinancePanel();');
    expect(financeRegistration).toContain('financePanel = panel;');
    expect(financeRegistration).toContain('panel.mount(body);');
    expect(financeRegistration).toContain('panel.update({ state: sim.state });');
    expect(financeRegistration).toContain('panel.unmount();');
    expect(main).toContain("hudShell?.toggle('finance');");
    expect(main).toContain("errorBoundary.run('frame.finance', () => {");
    expect(main).toContain("if (hudShell?.getActivePanel() !== 'finance') return;");
    expect(main).toContain('financePanel?.update({ state: sim.state });');

    for (const panel of ['buy', 'view', 'fleet', 'routes', 'alerts', 'rivals']) {
      expect(main, `registered ${panel} panel`).toContain(
        `hudShell.registerPanel('${panel}', (body) => {`,
      );
    }
    const fleetRegistration = extractBlock(main, "hudShell.registerPanel('fleet', (body) => {");
    expect(fleetRegistration).toContain('fleetWiring?.mountFleet(body);');
    const routesRegistration = extractBlock(main, "hudShell.registerPanel('routes', (body) => {");
    expect(routesRegistration).toContain('fleetWiring?.mountRoutes(body);');
    const alertsRegistration = extractBlock(main, "hudShell.registerPanel('alerts', (body) => {");
    expect(alertsRegistration).toContain('fleetWiring?.mountAlerts(body);');
    const rivalsRegistration = extractBlock(main, "hudShell.registerPanel('rivals', (body) => {");
    expect(rivalsRegistration).toContain('new RivalsPanel()');
    expect(rivalsRegistration).toContain('panel.mount(body);');
    expect(rivalsRegistration).toContain('panel.unmount();');
    expect(main).toContain('fleetWiring = new FleetWiringController({');
    expect(main).toContain('orderWiring = new OrderWiringController({');
    expect(main).toContain('orderWiring.attach(orderEditorRootEl);');
    expect(main).toContain("errorBoundary.run('frame.rivals', () => {");
    expect(main).toContain('rivalsPanel.update(buildRivalsUpdateFor(sim.state));');
  });
});
