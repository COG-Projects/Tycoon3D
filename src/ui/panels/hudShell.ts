import './hudShell.css';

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
