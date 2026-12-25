import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyPolishToDocument,
  classifyViewport,
  ONBOARDING_STEPS,
  ONBOARDING_STORAGE_KEY,
  OnboardingGuide,
  PolishController,
  POLISH_BREAKPOINTS,
  readOnboardingDismissed,
  writeOnboardingDismissed,
} from '../../src/ui/panels/polish';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.className = [...new Set(tokens)].join(' ');
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names: string[]): void {
    this.write(this.tokens().filter((name) => !names.includes(name)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

interface FakeEvent {
  type: string;
  target: FakeElement | null;
  currentTarget: FakeElement | null;
}

class FakeElement {
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  disabled = false;
  type = '';
  title = '';
  tabIndex = 0;
  focusCount = 0;
  readonly classList = new FakeClassList(this);

  constructor(
    readonly tagName: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  click(): void {
    this.focus();
    this.dispatch('click');
  }

  private dispatch(type: string): void {
    const event: FakeEvent = { type, target: this, currentTarget: this };
    for (const listener of [...this.listeners]) {
      if (listener.type === type) listener.fn(event);
    }
  }

  focus(): void {
    this.focusCount += 1;
    this.ownerDocument.activeElement = this;
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();
  readonly body = new FakeElement('BODY', this);
  readonly documentElement: FakeElement;
  activeElement: FakeElement | null = null;

  constructor() {
    this.documentElement = new FakeElement('HTML', this);
  }

  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = this.createElement(tag);
    el.id = id;
    el.className = className;
    this.byId.set(id, el);
    this.body.append(el);
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase(), this);
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((part) => part.trim());
    const found: FakeElement[] = [];
    const seen = new Set<FakeElement>();
    const matches = (el: FakeElement, part: string): boolean => {
      if (part.startsWith('#')) return el.id === part.slice(1);
      if (part.startsWith('.')) return el.classList.contains(part.slice(1));
      return el.tagName === part.toUpperCase();
    };
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (parts.some((part) => matches(child, part)) && !seen.has(child)) {
          seen.add(child);
          found.push(child);
        }
        walk(child);
      }
    };
    walk(this.body);
    return found;
  }
}

class FakeWindow {
  innerWidth = 1280;
  innerHeight = 720;
  readonly listeners: Array<{ type: string; fn: (event: unknown) => void; capture: boolean }> = [];

  addEventListener(type: string, fn: (event: unknown) => void, options?: boolean | { capture?: boolean }): void {
    this.listeners.push({ type, fn, capture: typeof options === 'boolean' ? options : !!options?.capture });
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    const index = this.listeners.findIndex((entry) => entry.type === type && entry.fn === fn);
    if (index !== -1) this.listeners.splice(index, 1);
  }

  dispatchKeydown(key: string, options: { shiftKey?: boolean } = {}): { prevented: boolean; stopped: boolean } {
    const event = {
      key,
      code: key,
      shiftKey: !!options.shiftKey,
      prevented: false,
      stopped: false,
      preventDefault() {
        this.prevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'keydown') listener.fn(event);
    }
    return { prevented: event.prevented, stopped: event.stopped };
  }

  dispatchResize(): void {
    for (const listener of [...this.listeners]) {
      if (listener.type === 'resize') listener.fn({});
    }
  }
}

interface MockStorage {
  store: Map<string, string>;
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
}

function mockStorage(): MockStorage {
  const store = new Map<string, string>();
  return {
    store,
    storage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  };
}

function makeOnboardingDom(): { doc: FakeDocument; el: (id: string) => FakeElement; win: FakeWindow } {
  const doc = new FakeDocument();
  doc.add('menu-onboarding-open', 'button', 'menu-button');
  doc.add('onboarding-overlay', 'div', 'onboarding-overlay hidden');
  doc.add('onboarding-progress', 'span', 'onboarding-progress');
  doc.add('onboarding-title', 'h2');
  doc.add('onboarding-text', 'p', 'onboarding-text');
  doc.add('onboarding-points', 'ul', 'onboarding-points');
  doc.add('onboarding-tip', 'p', 'onboarding-tip');
  doc.add('onboarding-skip', 'button', 'menu-button');
  doc.add('onboarding-back', 'button', 'menu-button');
  doc.add('onboarding-next', 'button', 'menu-button primary');
  const win = new FakeWindow();
  return {
    doc,
    win,
    el: (id) => {
      const el = doc.getElementById(id);
      if (!el) throw new Error(`Missing fake element #${id}`);
      return el;
    },
  };
}

describe('UI-014 viewport layout classes', () => {
  test('classifies 1280x720, 1920x1080 and in-between sizes', () => {
    expect(classifyViewport(1280, 720)).toBe('compact');
    expect(classifyViewport(1366, 768)).toBe('compact');
    expect(classifyViewport(1367, 769)).toBe('regular');
    expect(classifyViewport(1600, 900)).toBe('regular');
    expect(classifyViewport(1920, 1080)).toBe('large');
    expect(classifyViewport(1800, 1000)).toBe('large');
    expect(classifyViewport(1799, 1080)).toBe('regular');
    expect(classifyViewport(1920, 999)).toBe('regular');
    // A short wide window is compact; a tall narrow window too.
    expect(classifyViewport(2560, 720)).toBe('compact');
    expect(classifyViewport(1024, 1400)).toBe('compact');
    // Invalid sizes fall back to the regular layout.
    expect(classifyViewport(0, 0)).toBe('regular');
    expect(classifyViewport(Number.NaN, 720)).toBe('regular');
    expect(classifyViewport(undefined, undefined)).toBe('regular');
    expect(POLISH_BREAKPOINTS.compactMaxWidth).toBe(1366);
    expect(POLISH_BREAKPOINTS.compactMaxHeight).toBe(768);
    expect(POLISH_BREAKPOINTS.largeMinWidth).toBe(1800);
    expect(POLISH_BREAKPOINTS.largeMinHeight).toBe(1000);
  });

  test('PolishController sets layout classes on <html> and follows resizes', () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    win.innerWidth = 1280;
    win.innerHeight = 720;
    const controller = new PolishController({ doc: doc as unknown as Document, win: win as unknown as Window });
    const root = doc.documentElement;
    expect(controller.viewportClass).toBe('compact');
    expect(root.classList.contains('ui-compact')).toBe(true);
    expect(root.classList.contains('ui-regular')).toBe(false);
    expect(root.classList.contains('ui-large')).toBe(false);
    expect(root.classList.contains('ui-polished')).toBe(true);
    expect(root.dataset.uiLayout).toBe('compact');

    win.innerWidth = 1920;
    win.innerHeight = 1080;
    win.dispatchResize();
    expect(controller.viewportClass).toBe('large');
    expect(root.classList.contains('ui-compact')).toBe(false);
    expect(root.classList.contains('ui-large')).toBe(true);
    expect(root.dataset.uiLayout).toBe('large');

    win.innerWidth = 1600;
    win.innerHeight = 900;
    win.dispatchResize();
    expect(controller.viewportClass).toBe('regular');
    expect(root.classList.contains('ui-regular')).toBe(true);
    expect(root.classList.contains('ui-large')).toBe(false);

    expect(controller.applyViewport(1280, 720)).toBe('compact');
    expect(controller.applyViewport(1920, 1080)).toBe('large');

    controller.dispose();
    expect(win.listeners.length).toBe(0);
    win.innerWidth = 1280;
    win.innerHeight = 720;
    win.dispatchResize();
    // Disposed controller no longer reacts to resizes.
    expect(controller.viewportClass).toBe('large');
    expect(root.classList.contains('ui-large')).toBe(true);
  });

  test('applyPolishToDocument marks empty states, lists and tips once', () => {
    const doc = new FakeDocument();
    const truckEmpty = doc.add('truck-empty', 'div');
    const ordersEmpty = doc.add('orders-empty', 'p');
    const hudEmpty = doc.add('x1', 'p', 'hud-shell-empty');
    const marketEmpty = doc.add('x2', 'p', 'market-empty');
    const ordersList = doc.add('orders-list', 'div');
    const chainsList = doc.add('chains-list', 'div');
    const hudList = doc.add('x3', 'ul', 'hud-shell-list');
    const slotList = doc.add('x4', 'div', 'slot-list');
    const tip = doc.add('road-hint', 'p');
    const onboardingTip = doc.add('x5', 'p', 'onboarding-tip');

    const first = applyPolishToDocument(doc as unknown as Document);
    expect(first).toEqual({ empties: 4, lists: 4, tips: 2 });
    expect(doc.documentElement.classList.contains('ui-polished')).toBe(true);
    expect(truckEmpty.classList.contains('ui-empty')).toBe(true);
    expect(ordersEmpty.classList.contains('ui-empty')).toBe(true);
    expect(hudEmpty.classList.contains('ui-empty')).toBe(true);
    expect(marketEmpty.classList.contains('ui-empty')).toBe(true);
    expect(ordersList.classList.contains('ui-list')).toBe(true);
    expect(chainsList.classList.contains('ui-list')).toBe(true);
    expect(hudList.classList.contains('ui-list')).toBe(true);
    expect(slotList.classList.contains('ui-list')).toBe(true);
    expect(tip.classList.contains('ui-tip')).toBe(true);
    expect(onboardingTip.classList.contains('ui-tip')).toBe(true);

    // Calling it again changes nothing and keeps classes single.
    const second = applyPolishToDocument(doc as unknown as Document);
    expect(second).toEqual(first);
    expect(truckEmpty.className.split(/\s+/).filter((c) => c === 'ui-empty').length).toBe(1);
    expect(applyPolishToDocument(undefined as unknown as Document)).toEqual({ empties: 0, lists: 0, tips: 0 });
  });
});

describe('UI-014 onboarding guide', () => {
  test('has five ordered steps with concrete content', () => {
    expect(ONBOARDING_STEPS.length).toBe(5);
    expect(ONBOARDING_STEPS.map((step) => step.id)).toEqual(['welcome', 'roads', 'stops', 'vehicles', 'orders']);
    expect(new Set(ONBOARDING_STEPS.map((step) => step.id)).size).toBe(5);
    for (const step of ONBOARDING_STEPS) {
      expect(step.title.length).toBeGreaterThan(4);
      expect(step.text.length).toBeGreaterThan(20);
      expect(step.points.length).toBeGreaterThanOrEqual(2);
      for (const point of step.points) expect(point.length).toBeGreaterThan(10);
      expect(step.tip.length).toBeGreaterThan(10);
    }
    expect(ONBOARDING_STEPS[0]!.points.join(' ')).toContain('Space');
    expect(ONBOARDING_STEPS[1]!.points.join(' ')).toContain('Press 2');
    expect(ONBOARDING_STEPS[2]!.points.join(' ')).toContain('Press R');
    expect(ONBOARDING_STEPS[3]!.points.join(' ')).toContain('Press 6');
    expect(ONBOARDING_STEPS[4]!.points.join(' ')).toContain('Press 7');
  });

  test('stores and reads the dismissal flag safely', () => {
    const { storage, store } = mockStorage();
    expect(readOnboardingDismissed(storage)).toBe(false);
    expect(writeOnboardingDismissed(true, storage, 1234)).toBe(true);
    expect(JSON.parse(store.get(ONBOARDING_STORAGE_KEY)!)).toEqual({ dismissed: true, at: 1234 });
    expect(readOnboardingDismissed(storage)).toBe(true);
    expect(writeOnboardingDismissed(false, storage, 2000)).toBe(true);
    expect(readOnboardingDismissed(storage)).toBe(false);

    store.set(ONBOARDING_STORAGE_KEY, '{bad');
    expect(readOnboardingDismissed(storage)).toBe(false);
    store.set(ONBOARDING_STORAGE_KEY, '{"dismissed":"yes"}');
    expect(readOnboardingDismissed(storage)).toBe(false);
    store.set(ONBOARDING_STORAGE_KEY, '[]');
    expect(readOnboardingDismissed(storage)).toBe(false);

    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readOnboardingDismissed(throwing)).toBe(false);
    expect(writeOnboardingDismissed(true, throwing)).toBe(false);
  });

  test('review from the main menu steps through pages and returns focus', () => {
    const { doc, el, win } = makeOnboardingDom();
    const store = mockStorage();
    const started: number[] = [];
    const notices: Array<{ text: string; kind?: string }> = [];
    const guide = new OnboardingGuide({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: store.storage,
      onStartGame: () => started.push(1),
      notify: (text, kind) => notices.push({ text, kind }),
      now: () => 5555,
    });
    const overlay = el('onboarding-overlay');
    const menuButton = el('menu-onboarding-open');
    const next = el('onboarding-next');
    const back = el('onboarding-back');
    const skip = el('onboarding-skip');

    expect(guide.isOpen).toBe(false);
    expect(overlay.classList.contains('hidden')).toBe(true);
    expect(guide.isDismissed).toBe(false);

    // Opening from the main menu button starts a review, not a new game.
    menuButton.click();
    expect(guide.isOpen).toBe(true);
    expect(guide.modeName).toBe('review');
    expect(overlay.dataset.mode).toBe('review');
    expect(overlay.dataset.step).toBe('welcome');
    expect(el('onboarding-progress').textContent).toBe('Step 1 of 5');
    expect(el('onboarding-title').textContent).toBe(ONBOARDING_STEPS[0]!.title);
    expect(el('onboarding-text').textContent).toBe(ONBOARDING_STEPS[0]!.text);
    expect(el('onboarding-points').children.length).toBe(ONBOARDING_STEPS[0]!.points.length);
    expect(el('onboarding-points').children[0]!.textContent).toBe(ONBOARDING_STEPS[0]!.points[0]);
    expect(el('onboarding-tip').textContent).toBe(ONBOARDING_STEPS[0]!.tip);
    expect(back.disabled).toBe(true);
    expect(next.textContent).toBe('Next');
    expect(skip.classList.contains('hidden')).toBe(true);

    next.click();
    expect(guide.stepIndex).toBe(1);
    expect(el('onboarding-progress').textContent).toBe('Step 2 of 5');
    expect(el('onboarding-title').textContent).toBe(ONBOARDING_STEPS[1]!.title);
    expect(back.disabled).toBe(false);

    back.click();
    expect(guide.stepIndex).toBe(0);
    back.click();
    expect(guide.stepIndex).toBe(0);

    for (let i = 0; i < ONBOARDING_STEPS.length - 1; i++) next.click();
    expect(guide.stepIndex).toBe(ONBOARDING_STEPS.length - 1);
    expect(next.textContent).toBe('Close');
    expect(el('onboarding-progress').textContent).toBe('Step 5 of 5');

    next.click();
    expect(guide.isOpen).toBe(false);
    expect(overlay.classList.contains('hidden')).toBe(true);
    expect(started).toEqual([]);
    expect(guide.isDismissed).toBe(true);
    expect(readOnboardingDismissed(store.storage)).toBe(true);
    const record = JSON.parse(store.store.get(ONBOARDING_STORAGE_KEY)!);
    expect(record.dismissed).toBe(true);
    expect(record.at).toBe(5555);
    expect(notices[notices.length - 1]).toEqual({ text: 'Guide closed.', kind: 'info' });
    // Focus returns to the main menu button that opened the guide.
    expect(doc.activeElement).toBe(menuButton);

    // A returning player starts straight away without seeing the guide again.
    menuButton.click();
    expect(guide.isOpen).toBe(true);
    guide.skip();
    expect(guide.isOpen).toBe(false);

    // Keyboard handling is inactive while closed.
    expect(guide.handleKeydown({ key: 'ArrowRight' })).toBe(false);
    guide.dispose();
    expect(win.listeners.length).toBe(0);
  });

  test('first New game shows the guide, then starts once on finish or skip', () => {
    const { doc, el, win } = makeOnboardingDom();
    const store = mockStorage();
    const started: number[] = [];
    const notices: Array<{ text: string; kind?: string }> = [];
    const guide = new OnboardingGuide({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: store.storage,
      onStartGame: () => started.push(1),
      notify: (text, kind) => notices.push({ text, kind }),
      now: () => 9000,
    });
    const overlay = el('onboarding-overlay');
    const next = el('onboarding-next');
    const skip = el('onboarding-skip');

    // New game from the menu: the guide opens first, the game does not start yet.
    guide.beginNewGame(() => started.push(1));
    expect(guide.isOpen).toBe(true);
    expect(guide.modeName).toBe('new-game');
    expect(overlay.dataset.mode).toBe('new-game');
    expect(started).toEqual([]);
    expect(skip.classList.contains('hidden')).toBe(false);
    expect(skip.textContent).toBe('Skip guide');
    expect(next.focusCount).toBeGreaterThan(0);

    // Walk to the last page: the button offers to start play.
    for (let i = 0; i < ONBOARDING_STEPS.length - 1; i++) next.click();
    expect(next.textContent).toBe('Start playing');
    next.click();
    expect(guide.isOpen).toBe(false);
    expect(started).toEqual([1]);
    expect(readOnboardingDismissed(store.storage)).toBe(true);
    expect(notices[notices.length - 1]).toEqual({ text: 'Guide complete. New game started.', kind: 'info' });

    // Next New game with the guide already seen starts at once, no overlay.
    guide.beginNewGame(() => started.push(2));
    expect(guide.isOpen).toBe(false);
    expect(started).toEqual([1, 2]);

    // Fresh DOM and storage: skipping still starts the pending game and stores the dismissal.
    const second = mockStorage();
    const secondDom = makeOnboardingDom();
    const skipStarted: number[] = [];
    const guide2 = new OnboardingGuide({
      doc: secondDom.doc as unknown as Document,
      win: secondDom.win as unknown as Window,
      storage: second.storage,
      onStartGame: () => skipStarted.push(1),
      notify: (text, kind) => notices.push({ text, kind }),
      now: () => 4242,
    });
    guide2.beginNewGame(() => skipStarted.push(1));
    expect(guide2.isOpen).toBe(true);
    secondDom.el('onboarding-skip').click();
    expect(skipStarted).toEqual([1]);
    expect(guide2.isOpen).toBe(false);
    expect(readOnboardingDismissed(second.storage)).toBe(true);
    expect(JSON.parse(second.store.get(ONBOARDING_STORAGE_KEY)!).at).toBe(4242);
    expect(notices[notices.length - 1]).toEqual({ text: 'Guide skipped. New game started.', kind: 'info' });
  });

  test('keyboard and window handlers move steps, trap Tab and close on Escape', () => {
    const { doc, el, win } = makeOnboardingDom();
    const store = mockStorage();
    const guide = new OnboardingGuide({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: store.storage,
      now: () => 1,
    });
    const next = el('onboarding-next');
    const back = el('onboarding-back');
    guide.openFromMenu();
    expect(guide.isOpen).toBe(true);

    const right = win.dispatchKeydown('ArrowRight');
    expect(right).toEqual({ prevented: true, stopped: true });
    expect(guide.stepIndex).toBe(1);

    const left = win.dispatchKeydown('ArrowLeft');
    expect(left.prevented).toBe(true);
    expect(guide.stepIndex).toBe(0);

    // On step 2 both Back and Next are visible; Tab cycles between them and stays inside.
    win.dispatchKeydown('ArrowRight');
    expect(guide.stepIndex).toBe(1);
    next.focus();
    const tab = win.dispatchKeydown('Tab');
    expect(tab.prevented).toBe(true);
    expect(tab.stopped).toBe(true);
    expect(doc.activeElement).toBe(back);
    const shiftTab = win.dispatchKeydown('Tab', { shiftKey: true });
    expect(shiftTab.prevented).toBe(true);
    expect(doc.activeElement).toBe(next);
    win.dispatchKeydown('ArrowLeft');

    const escape = win.dispatchKeydown('Escape');
    expect(escape).toEqual({ prevented: true, stopped: true });
    expect(guide.isOpen).toBe(false);
    expect(readOnboardingDismissed(store.storage)).toBe(true);

    // Unknown keys are left alone.
    expect(guide.handleKeydown({ key: 'a' })).toBe(false);
    guide.dispose();
    // After dispose the window listener is gone, so Escape does nothing.
    expect(win.dispatchKeydown('Escape').prevented).toBe(false);
  });

  test('works when browser storage is missing or blocked', () => {
    const { doc, win } = makeOnboardingDom();
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const started: number[] = [];
    const guide = new OnboardingGuide({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: blocked,
    });
    expect(guide.isDismissed).toBe(false);
    guide.beginNewGame(() => started.push(1));
    expect(guide.isOpen).toBe(true);
    guide.skip();
    expect(started).toEqual([1]);
    expect(guide.isDismissed).toBe(true);
  });
});

describe('UI-014 polish markup, styles and wiring', () => {
  test('index.html has the onboarding guide and tutorial host', () => {
    const html = read('../../index.html');
    for (const id of [
      'menu-onboarding-open',
      'tutorial-root',
      'onboarding-overlay',
      'onboarding-progress',
      'onboarding-title',
      'onboarding-text',
      'onboarding-points',
      'onboarding-tip',
      'onboarding-skip',
      'onboarding-back',
      'onboarding-next',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('role="dialog" aria-modal="true" aria-labelledby="onboarding-title"');
    // The guide button sits inside the main menu actions.
    const menuStart = html.indexOf('id="menu-main"');
    const menuEnd = html.indexOf('id="menu-slots"');
    const buttonAt = html.indexOf('id="menu-onboarding-open"');
    expect(buttonAt).toBeGreaterThan(menuStart);
    expect(buttonAt).toBeLessThan(menuEnd);
  });

  test('polish.css covers compact, large, shared states and the onboarding card', () => {
    const css = read('../../src/ui/panels/polish.css');
    for (const marker of [
      ':root.ui-compact #top-bar',
      ':root.ui-compact #left-column',
      ':root.ui-compact #right-column',
      ':root.ui-compact #hud-host',
      ':root.ui-compact .tutorial-panel',
      ':root.ui-large #left-column',
      ':root.ui-large #right-column',
      ':root.ui-large #hud-host',
      ':root.ui-large .tutorial-panel',
      '.onboarding-overlay',
      '.onboarding-card',
      '.onboarding-points',
      '.onboarding-actions',
      '.ui-empty',
      '.ui-list',
      '.ui-tip',
      '.menu-slot-empty',
      '.hud-shell-empty',
      '#truck-empty',
      '#orders-empty',
      '.tutorial-hint',
      '.onboarding-tip',
      '#ui:has(.tutorial-panel:not(.hidden)) #help',
      '@media (max-height: 640px)',
      '@media (max-width: 760px)',
    ]) {
      expect(css).toContain(marker);
    }
    // Compact windows keep the HUD panel host clear of the side columns and top bar.
    expect(css).toContain('max-height: calc(100vh - 92px)');
    expect(css).toContain('max-height: calc(100vh - 80px)');
    expect(css).toContain('width: min(500px, calc(100vw - 540px))');
    expect(css).toContain('width: min(600px, calc(100vw - 640px))');
  });

  test('main.ts wires layout, onboarding and the tutorial panel', () => {
    const main = readMainWithWiring();
    expect(main).toContain("import './ui/panels/polish.css';");
    expect(main).toContain("import './ui/panels/tutorial.css';");
    expect(main.indexOf("import './ui/panels/polish.css';")).toBeGreaterThan(main.indexOf("import './style.css';"));
    expect(main).toMatch(/import \{ OnboardingGuide, PolishController, applyPolishToDocument \} from '\.\.\/\.\.\/ui\/panels\/polish';/);
    expect(main).toContain('export let tutorialPanel: TutorialPanel | null = null;');
    expect(main).toContain('wireSaveMenu({');
    expect(main).toMatch(/import \{ createTutorialPanel, type TutorialPanel \} from '\.\.\/\.\.\/ui\/panels\/tutorial';/);
    expect(main).toContain('new PolishController();');
    expect(main).toContain('new OnboardingGuide({');
    expect(main).toContain('onboarding.beginNewGame(startNewGame)');
    expect(main).toContain('createTutorialPanel({');
    expect(main).toContain('tutorialPanel.mount(tutorialRootEl)');
    expect(main).toContain('tutorialPanel.update(sim.state)');
    expect(main).toContain('applyPolishToDocument(document)');
    expect(main).toContain('onboarding?.isOpen === true');

    const moduleSrc = read('../../src/ui/panels/polish.ts');
    expect(moduleSrc).not.toContain("from 'three'");
    expect(moduleSrc).toContain('ONBOARDING_STEPS');
    expect(moduleSrc).toContain('classifyViewport');
    expect(moduleSrc).toContain('ui-compact');
    expect(moduleSrc).toContain('ui-large');
  });
});
