import './hudShell.css';
import { formatKeyCode, type KeybindActionId, type KeybindManager } from './keybinds';

// UI-019 live HUD shell and panel navigation. Plain TypeScript and DOM APIs only.
//
// Toolbar and top-bar buttons with data-panel open the fleet, routes, vehicle buy, alerts,
// view and finance panels in one shared panel host (#hud-host). Only one panel is open at a
// time. Escape closes the open panel and returns focus to the button that opened it. Panel
// hotkeys toggle a panel, and controls stay reachable without a mouse.

// UI-037 keeps the original UI-019 five-panel list and adds the finance panel beside it in
// the same host. Finance uses the remappable openFinance keybind action in main.ts, so the
// shell's built-in hotkey loop stays on the original five panels.
export const HUD_PANEL_IDS = ['fleet', 'routes', 'buy', 'alerts', 'view'] as const;
export const HUD_EXTRA_PANEL_IDS = ['finance', 'rivals'] as const;
// ECO-014: the Contracts panel uses the same HUD host without changing the original panel lists.
export const HUD_ECONOMY_PANEL_IDS = ['contracts'] as const;
export const HUD_ALL_PANEL_IDS = [...HUD_PANEL_IDS, ...HUD_EXTRA_PANEL_IDS, ...HUD_ECONOMY_PANEL_IDS] as const;
export type HudPanelId = (typeof HUD_ALL_PANEL_IDS)[number];

export const HUD_PANEL_TITLES: Readonly<Record<HudPanelId, string>> = {
  fleet: 'Fleet manager',
  routes: 'Route manager',
  buy: 'Buy vehicles',
  alerts: 'Alerts',
  view: 'Overview',
  finance: 'Finance',
  rivals: 'Rivals',
  contracts: 'Contracts',
};

export const HUD_PANEL_HOTKEYS: Readonly<Record<HudPanelId, string>> = {
  fleet: 'KeyF',
  routes: 'KeyL',
  buy: 'KeyV',
  alerts: 'KeyN',
  view: 'KeyO',
  finance: 'KeyG',
  rivals: 'KeyR',
  contracts: 'KeyT',
};

export const HUD_PANEL_KEY_LABELS: Readonly<Record<HudPanelId, string>> = {
  fleet: 'F',
  routes: 'L',
  buy: 'V',
  alerts: 'N',
  view: 'O',
  finance: 'G',
  rivals: 'R',
  contracts: 'T',
};

export function isHudPanelId(value: unknown): value is HudPanelId {
  return typeof value === 'string' && (HUD_ALL_PANEL_IDS as readonly string[]).includes(value);
}

// UI-085 live keybind labels. Toolbar badges, panel titles, help text and button titles
// read from the shared KeybindManager so a rebind or reset shows up in the live DOM.
const TOOL_KEYBIND_ACTIONS: Readonly<Record<string, KeybindActionId>> = Object.freeze({
  view: 'toolView',
  road: 'toolRoad',
  bulldoze: 'toolBulldoze',
  depot: 'toolDepot',
  station: 'toolStation',
  buytruck: 'toolBuyTruck',
  orders: 'toolOrders',
  rail: 'toolRail',
  dock: 'toolDock',
  airport: 'toolAirport',
});

const TOOL_KEYBIND_SUFFIX: Readonly<Record<string, string>> = Object.freeze({
  view: '',
  road: ' — builds or removes a straight road line',
  bulldoze: ' — removes a road, depot or truck stop',
  depot: ' — {rotate} rotates before you place it',
  station: ' — {rotate} rotates before you place it',
  buytruck: ' — click a road tile or a matching depot (road depot, rail depot, boatyard or hangar)',
  orders: ' — click a truck stop to add it to the orders',
  rail: ' — build rail track, bridges, tunnels, stations and depots',
  dock: ' — build docks and boatyards on the shore',
  airport: ' — build airports and hangars on flat land',
});

const PANEL_BAR_ACTIONS: Readonly<Partial<Record<HudPanelId, KeybindActionId>>> = Object.freeze({
  fleet: 'openFleet',
  routes: 'openRoutes',
  buy: 'openBuy',
  alerts: 'openAlerts',
  view: 'openView',
});

const TOP_BAR_PANEL_BUTTONS: Readonly<
  Record<string, { readonly base: string; readonly action: KeybindActionId }>
> = Object.freeze({
  'btn-panels': { base: 'Open the overview panel', action: 'openView' },
  'btn-finance': { base: 'Finance ledger and graphs', action: 'openFinance' },
  'btn-rivals': { base: 'Rivals leaderboard and market share', action: 'openRivals' },
  'btn-contracts': { base: 'Contracts: offers, progress and deadlines', action: 'openContracts' },
});

interface KeybindElement {
  textContent?: string | null;
  title?: string;
  dataset?: Record<string, string | undefined>;
  classList?: { contains?: (token: string) => boolean };
  children?: ArrayLike<KeybindElement>;
  setAttribute?: (name: string, value: string) => void;
  querySelector?: (selector: string) => KeybindElement | null;
  querySelectorAll?: (selector: string) => ArrayLike<KeybindElement>;
}

function keybindElementById(doc: Document | null, id: string): KeybindElement | null {
  if (!doc) return null;
  const get = (doc as unknown as { getElementById?: (id: string) => KeybindElement | null }).getElementById;
  return typeof get === 'function' ? get.call(doc, id) : null;
}

function keybindQueryAll(root: KeybindElement | null, selector: string): KeybindElement[] {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  return Array.from(root.querySelectorAll(selector));
}

function setKeybindTitle(el: KeybindElement, title: string): void {
  if (typeof el.setAttribute === 'function') el.setAttribute('title', title);
  else el.title = title;
}

function findKeyBadge(button: KeybindElement): KeybindElement | null {
  if (typeof button.querySelector === 'function') {
    const badge = button.querySelector('.key');
    if (badge) return badge;
  }
  for (const child of Array.from(button.children ?? [])) {
    if (child.classList?.contains?.('key')) return child;
  }
  return null;
}

// Build the help keybind sentence from the live bindings. Default bindings keep the
// familiar compact form ("1-7: tools.", "8: rail.", "9: dock.", "0: airport.").
export function buildHelpKeybindText(keybinds: KeybindManager): string {
  const key = (action: KeybindActionId): string => formatKeyCode(keybinds.codeFor(action));
  // WASD order when the pan keys are the defaults.
  const panLabels = [
    key('cameraPanUp'),
    key('cameraPanLeft'),
    key('cameraPanDown'),
    key('cameraPanRight'),
  ];
  const pan = panLabels.every((part) => part.length === 1) ? panLabels.join('') : panLabels.join(' / ');
  const toolLabels = [
    key('toolView'),
    key('toolRoad'),
    key('toolBulldoze'),
    key('toolDepot'),
    key('toolStation'),
    key('toolBuyTruck'),
    key('toolOrders'),
  ];
  const toolDigits = toolLabels.map((part) => (/^[0-9]$/.test(part) ? Number(part) : Number.NaN));
  const contiguousTools = toolDigits.every(
    (value, index) => Number.isInteger(value) && (index === 0 || value === (toolDigits[index - 1] ?? Number.NaN) + 1),
  );
  const tools = contiguousTools
    ? `${toolLabels[0]}-${toolLabels[toolLabels.length - 1]}: tools.`
    : `${key('toolView')}: view. ${key('toolRoad')}: road. ${key('toolBulldoze')}: bulldoze. ${key('toolDepot')}: build depot. ${key('toolStation')}: build truck stop. ${key('toolBuyTruck')}: buy truck. ${key('toolOrders')}: add order.`;
  return [
    `${pan} / arrows: pan (arrows move the tile cursor when it is on).`,
    `${key('cameraRotateLeft')} / ${key('cameraRotateRight')}: rotate.`,
    `${key('cameraTiltUp')} / ${key('cameraTiltDown')}: tilt.`,
    'Wheel: zoom.',
    `${key('toggleIsometric')}: isometric.`,
    `${key('pause')}: pause (places at the tile cursor when it is on).`,
    `${key('tileCursor')}: keyboard tile cursor.`,
    `${key('tileCursorApply')}: place at the tile cursor.`,
    tools,
    `${key('toolRail')}: rail.`,
    `${key('toolDock')}: dock.`,
    `${key('toolAirport')}: airport.`,
    `${key('roadBuild')}: road build.`,
    `${key('roadRemove')}: road remove.`,
    `${key('rotateBuilding')}: rotate building.`,
    `${key('openFleet')}: fleet.`,
    `${key('openRoutes')}: routes.`,
    `${key('openBuy')}: buy vehicles.`,
    `${key('openAlerts')}: alerts.`,
    `${key('openView')}: overview.`,
    `${key('openFinance')}: finance.`,
    `${key('openContracts')}: contracts.`,
    `${key('openRivals')}: rivals.`,
    `${key('cancel')}: cancel or close.`,
  ].join(' ');
}

// Update badges, button titles and the help keybind line from the live KeybindManager.
export function applyLiveKeybinds(keybinds: KeybindManager, doc?: Document): void {
  const target = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!keybinds || !target) return;
  const label = (action: KeybindActionId): string => formatKeyCode(keybinds.codeFor(action));
  const rotateLabel = label('rotateBuilding');

  const updateToolButton = (button: KeybindElement, tool: string): void => {
    const action = TOOL_KEYBIND_ACTIONS[tool];
    if (!action) return;
    const keyLabel = label(action);
    const badge = findKeyBadge(button);
    if (badge) badge.textContent = keyLabel;
    const suffix = (TOOL_KEYBIND_SUFFIX[tool] ?? '').replace('{rotate}', rotateLabel);
    setKeybindTitle(button, `Shortcut: ${keyLabel}${suffix}`);
  };

  for (const toolbarId of ['toolbar', 'transport-toolbar']) {
    for (const button of keybindQueryAll(keybindElementById(target, toolbarId), '[data-tool]')) {
      const tool = button.dataset?.tool;
      if (typeof tool === 'string') updateToolButton(button, tool);
    }
  }

  const roadBuild = keybindElementById(target, 'road-mode-build');
  if (roadBuild) setKeybindTitle(roadBuild, `Shortcut: ${label('roadBuild')}`);
  const roadRemove = keybindElementById(target, 'road-mode-remove');
  if (roadRemove) setKeybindTitle(roadRemove, `Shortcut: ${label('roadRemove')}`);
  const orderAdd = keybindElementById(target, 'btn-order-add');
  if (orderAdd) setKeybindTitle(orderAdd, `Shortcut: ${label('toolOrders')}`);

  for (const button of keybindQueryAll(keybindElementById(target, 'speed-controls'), '[data-speed="0"]')) {
    setKeybindTitle(button, `Pause (${label('pause')})`);
  }

  for (const button of keybindQueryAll(keybindElementById(target, 'panel-bar'), '[data-panel]')) {
    const panelId = button.dataset?.panel;
    if (!isHudPanelId(panelId)) continue;
    const action = PANEL_BAR_ACTIONS[panelId];
    if (!action) continue;
    const keyLabel = label(action);
    const badge = findKeyBadge(button);
    if (badge) badge.textContent = keyLabel;
    setKeybindTitle(button, `${HUD_PANEL_TITLES[panelId]} (${keyLabel})`);
  }

  for (const [id, info] of Object.entries(TOP_BAR_PANEL_BUTTONS)) {
    const button = keybindElementById(target, id);
    if (button) setKeybindTitle(button, `${info.base} (${label(info.action)})`);
  }

  const closeBtn = keybindElementById(target, 'hud-host-close');
  if (closeBtn) setKeybindTitle(closeBtn, `Close panel (${label('cancel')})`);

  const help = keybindElementById(target, 'help-keybinds');
  if (help) help.textContent = buildHelpKeybindText(keybinds);
}

export type HudPanelRenderer = (body: HTMLElement, panelId: HudPanelId) => void | (() => void);

export interface HudShellCallbacks {
  onOpen?: (panelId: HudPanelId) => void;
  onClose?: (panelId: HudPanelId) => void;
}

export interface HudShellOptions extends HudShellCallbacks {
  doc?: Document;
  /** Optional guard: when true (menu or settings open), hotkeys and Escape are ignored. */
  isBlocked?: () => boolean;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const editable = el.getAttribute('contenteditable');
    if (editable === '' || editable === 'true') return true;
  }
  return false;
}

export class HudShell {
  readonly id = 'hudShell';

  private readonly doc: Document;
  private readonly callbacks: HudShellCallbacks;
  private readonly isBlocked: () => boolean;
  private readonly host: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly closeBtn: HTMLButtonElement | null;
  private readonly buttons: HTMLButtonElement[];
  private readonly renderers = new Map<HudPanelId, HudPanelRenderer>();
  private readonly cleanups = new Map<HudPanelId, () => void>();
  private readonly win: (Window & typeof globalThis) | null;
  private active: HudPanelId | null = null;
  private lastTrigger: HTMLElement | null = null;

  constructor(options: HudShellOptions = {}) {
    const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('HUD shell needs a document.');
    this.doc = doc;
    this.callbacks = { onOpen: options.onOpen, onClose: options.onClose };
    this.isBlocked = options.isBlocked ?? (() => false);

    const host = doc.getElementById('hud-host');
    if (!host) throw new Error('HUD shell needs a #hud-host element.');
    this.host = host;
    const titleEl = doc.getElementById('hud-host-title');
    if (!titleEl) throw new Error('HUD shell needs a #hud-host-title element.');
    this.titleEl = titleEl;
    const bodyEl = doc.getElementById('hud-host-body');
    if (!bodyEl) throw new Error('HUD shell needs a #hud-host-body element.');
    this.bodyEl = bodyEl;
    this.closeBtn = doc.getElementById('hud-host-close') as HTMLButtonElement | null;

    const queried =
      typeof doc.querySelectorAll === 'function'
        ? Array.from(doc.querySelectorAll<HTMLButtonElement>('[data-panel]'))
        : Array.from(doc.getElementsByTagName('button')).filter((button) => button.dataset?.panel !== undefined);
    this.buttons = queried.filter((button) => isHudPanelId(button.dataset.panel));
    for (const button of this.buttons) {
      if (typeof button.setAttribute === 'function') button.setAttribute('aria-controls', 'hud-host');
      button.addEventListener('click', () => {
        const panelId = button.dataset.panel;
        if (!isHudPanelId(panelId)) return;
        this.lastTrigger = button;
        this.toggle(panelId);
      });
    }
    if (this.closeBtn) {
      this.closeBtn.addEventListener('click', () => {
        this.close();
      });
    }

    this.win =
      (doc.defaultView as (Window & typeof globalThis) | null) ??
      ((globalThis as { window?: Window & typeof globalThis }).window ?? null);
    if (this.win && typeof this.win.addEventListener === 'function') {
      this.win.addEventListener('keydown', this.onKeyDown, true);
    }

    this.host.classList?.add('hidden');
    this.syncButtons();
  }

  registerPanel(panelId: HudPanelId, renderer: HudPanelRenderer): this {
    if (!isHudPanelId(panelId)) throw new TypeError(`Unknown HUD panel: ${String(panelId)}.`);
    if (typeof renderer !== 'function') throw new TypeError('A HUD panel renderer must be a function.');
    this.renderers.set(panelId, renderer);
    if (this.active === panelId) this.renderActive();
    return this;
  }

  getActivePanel(): HudPanelId | null {
    return this.active;
  }

  isOpen(): boolean {
    return this.active !== null;
  }

  open(panelId: HudPanelId | string): boolean {
    if (!isHudPanelId(panelId)) return false;
    if (this.active === panelId) {
      this.renderActive();
      return true;
    }
    if (this.active) this.close();
    this.active = panelId;
    this.host.classList?.remove('hidden');
    this.syncButtons();
    this.renderActive();
    this.focusPanel();
    this.callbacks.onOpen?.(panelId);
    return true;
  }

  close(): void {
    if (!this.active) return;
    const closing = this.active;
    const cleanup = this.cleanups.get(closing);
    if (cleanup) {
      try {
        cleanup();
      } catch {
        // A panel cleanup must not stop the host from closing.
      }
    }
    this.cleanups.delete(closing);
    this.active = null;
    this.host.classList?.add('hidden');
    this.bodyEl.replaceChildren();
    this.syncButtons();
    const target = this.lastTrigger;
    this.lastTrigger = null;
    if (target && typeof target.focus === 'function') target.focus();
    this.callbacks.onClose?.(closing);
  }

  toggle(panelId: HudPanelId | string): boolean {
    if (!isHudPanelId(panelId)) return false;
    if (this.active === panelId) {
      this.close();
      return false;
    }
    return this.open(panelId);
  }

  destroy(): void {
    if (this.win && typeof this.win.removeEventListener === 'function') {
      this.win.removeEventListener('keydown', this.onKeyDown, true);
    }
    this.close();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.isBlocked()) return;
    if (isTypingTarget(event.target)) return;
    if (event.code === 'Escape' || event.key === 'Escape') {
      if (!this.active) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      this.close();
      return;
    }
    for (const panelId of HUD_PANEL_IDS) {
      if (HUD_PANEL_HOTKEYS[panelId] !== event.code) continue;
      event.preventDefault?.();
      event.stopPropagation?.();
      this.toggle(panelId);
      return;
    }
  };

  private renderActive(): void {
    const panelId = this.active;
    if (!panelId) return;
    const oldCleanup = this.cleanups.get(panelId);
    if (oldCleanup) {
      try {
        oldCleanup();
      } catch {
        // Ignore a failing cleanup; the panel still renders fresh content.
      }
      this.cleanups.delete(panelId);
    }
    this.titleEl.textContent = HUD_PANEL_TITLES[panelId];
    this.host.dataset.panel = panelId;
    this.bodyEl.replaceChildren();
    const renderer = this.renderers.get(panelId);
    if (renderer) {
      const cleanup = renderer(this.bodyEl, panelId);
      if (typeof cleanup === 'function') this.cleanups.set(panelId, cleanup);
    } else {
      const empty = this.doc.createElement('p');
      empty.className = 'hud-shell-empty';
      empty.textContent = `${HUD_PANEL_TITLES[panelId]} panel is not ready yet.`;
      this.bodyEl.append(empty);
    }
    this.syncButtons();
  }

  private syncButtons(): void {
    for (const button of this.buttons) {
      const panelId = button.dataset.panel;
      const isActive = isHudPanelId(panelId) && panelId === this.active;
      button.classList?.toggle('active', isActive);
      if (typeof button.setAttribute === 'function') {
        button.setAttribute('aria-expanded', isActive ? 'true' : 'false');
        button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      }
    }
  }

  private focusPanel(): void {
    const first = this.firstFocusable();
    const target = first ?? this.closeBtn;
    if (target && typeof target.focus === 'function') target.focus();
  }

  private firstFocusable(): HTMLElement | null {
    if (typeof this.bodyEl.querySelectorAll !== 'function') return null;
    const nodes = Array.from(
      this.bodyEl.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]'),
    );
    for (const node of nodes) {
      if ((node as HTMLButtonElement).disabled) continue;
      if (node.classList?.contains('hidden')) continue;
      return node;
    }
    return null;
  }
}

export function createHudShell(options: HudShellOptions = {}): HudShell {
  return new HudShell(options);
}
