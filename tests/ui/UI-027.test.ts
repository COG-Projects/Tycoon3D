import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CursorInfoPanel, placeCursorInfo } from '../../src/ui/panels/cursorInfo';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

class FakeClassList {
  private tokens = new Set<string>();
  add(...names: string[]): void {
    for (const name of names) this.tokens.add(name);
  }
  remove(...names: string[]): void {
    for (const name of names) this.tokens.delete(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.tokens.has(name) : !!force;
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    return next;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  className = '';
  textContent = '';
  title = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  offsetWidth = 100;
  offsetHeight = 24;
  readonly classList = new FakeClassList();
  listeners: Array<{ type: string; fn: () => void }> = [];
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;
  ownerDocument: FakeDocument | null = null;

  addEventListener(type: string, fn: () => void): void {
    this.listeners.push({ type, fn });
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }

  click(): void {
    for (const listener of this.listeners) if (listener.type === 'click') listener.fn();
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return this.rect ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();

  add(id: string): FakeElement {
    const el = new FakeElement();
    el.ownerDocument = this;
    this.byId.set(id, el);
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }
}

let previousDocument: unknown;
let previousWindow: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  previousWindow = (globalThis as { window?: unknown }).window;
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
  (globalThis as { window?: unknown }).window = previousWindow;
});

function setupDoc(innerWidth = 1280, innerHeight = 720) {
  const doc = new FakeDocument();
  const cursor = doc.add('cursor-info');
  cursor.classList.add('hidden');
  const help = doc.add('help');
  const body = doc.add('help-body');
  const toggle = doc.add('btn-help-hide');
  const leftColumn = doc.add('left-column');
  leftColumn.rect = { left: 16, top: 84, right: 240, bottom: 520, width: 224, height: 436 };
  const toolbar = doc.add('toolbar');
  toolbar.rect = { left: 16, top: 84, right: 240, bottom: 340, width: 224, height: 256 };
  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = { innerWidth, innerHeight };
  return { doc, cursor, help, body, toggle, leftColumn, toolbar };
}

describe('UI-027 cursor info placement', () => {
  test('stays next to the pointer when clear of the left column', () => {
    const pos = placeCursorInfo(600, 300, 120, 24, 1280, 720, [
      { left: 16, top: 84, right: 240, bottom: 520 },
    ]);
    expect(pos).toEqual({ left: 614, top: 314 });
  });

  test('clamps to the viewport edges like before', () => {
    const pos = placeCursorInfo(450, 390, 100, 24, 500, 400, []);
    expect(pos).toEqual({ left: 392, top: 368 });
  });

  test('moves right of the toolbar when the pointer is over it at 1280x720', () => {
    const toolbar = { left: 16, top: 84, right: 240, bottom: 340 };
    const leftColumn = { left: 16, top: 84, right: 240, bottom: 520 };
    const pos = placeCursorInfo(120, 200, 140, 24, 1280, 720, [leftColumn, toolbar]);
    expect(pos.left).toBe(248);
    expect(pos.left).toBeGreaterThan(240);
    expect(pos.top).toBe(214);
    const overlaps =
      pos.left < leftColumn.right &&
      pos.left + 140 > leftColumn.left &&
      pos.top < leftColumn.bottom &&
      pos.top + 24 > leftColumn.top;
    expect(overlaps).toBe(false);
  });

  test('moves right of the left column for a pointer on lower tool panels', () => {
    const leftColumn = { left: 16, top: 84, right: 240, bottom: 520 };
    const pos = placeCursorInfo(200, 430, 140, 24, 1280, 720, [leftColumn]);
    expect(pos.left).toBe(248);
    expect(pos.left + 140 <= 1280).toBe(true);
  });

  test('handles missing rects and small viewports without throwing', () => {
    const pos = placeCursorInfo(10, 20, 100, 24, 1280, 800, [null, undefined, { left: 0, top: 0, right: 0, bottom: 0 }]);
    expect(pos).toEqual({ left: 24, top: 34 });
    const small = placeCursorInfo(200, 150, 140, 24, 300, 200, [{ left: 0, top: 0, right: 200, bottom: 200 }]);
    expect(Number.isFinite(small.left)).toBe(true);
    expect(Number.isFinite(small.top)).toBe(true);
  });
});

describe('UI-027 cursor info and help toggle', () => {
  test('cursor info moves clear of the toolbar and hides on leave', () => {
    const dom = setupDoc();
    const panel = new CursorInfoPanel();
    panel.showCursorInfo('Farm', 120, 200);
    expect(dom.cursor.textContent).toBe('Farm');
    expect(dom.cursor.classList.contains('hidden')).toBe(false);
    expect(dom.cursor.style.left).toBe('248px');
    expect(dom.cursor.style.top).toBe('214px');
    panel.hideCursorInfo();
    expect(dom.cursor.classList.contains('hidden')).toBe(true);
  });

  test('hide button collapses help and blocks cursor hints until shown again', () => {
    const dom = setupDoc();
    const panel = new CursorInfoPanel();
    expect(panel.isHintsHidden()).toBe(false);
    expect(dom.toggle.textContent).toBe('Hide');
    panel.showCursorInfo('Farm', 120, 200);
    expect(dom.cursor.classList.contains('hidden')).toBe(false);

    dom.toggle.click();
    expect(panel.isHintsHidden()).toBe(true);
    expect(dom.help.classList.contains('collapsed')).toBe(true);
    expect(dom.body.classList.contains('hidden')).toBe(true);
    expect(dom.toggle.textContent).toBe('Show');
    expect(dom.toggle.attrs['aria-expanded']).toBe('false');
    expect(dom.cursor.classList.contains('hidden')).toBe(true);

    panel.showCursorInfo('Farm', 120, 200);
    expect(dom.cursor.classList.contains('hidden')).toBe(true);

    dom.toggle.click();
    expect(panel.isHintsHidden()).toBe(false);
    expect(dom.help.classList.contains('collapsed')).toBe(false);
    expect(dom.body.classList.contains('hidden')).toBe(false);
    expect(dom.toggle.textContent).toBe('Hide');
    expect(dom.toggle.attrs['aria-expanded']).toBe('true');
    panel.showCursorInfo('Farm', 120, 200);
    expect(dom.cursor.classList.contains('hidden')).toBe(false);
  });

  test('works when optional help elements are missing', () => {
    const doc = new FakeDocument();
    const cursor = doc.add('cursor-info');
    cursor.classList.add('hidden');
    (globalThis as { document?: unknown }).document = doc;
    (globalThis as { window?: unknown }).window = { innerWidth: 1280, innerHeight: 720 };
    const panel = new CursorInfoPanel();
    expect(() => panel.toggleHints()).not.toThrow();
    panel.setHintsHidden(false);
    panel.showCursorInfo('Tile', 10, 10);
    expect(cursor.textContent).toBe('Tile');
  });
});

describe('UI-027 HTML and CSS compact layout', () => {
  const html = read('../../index.html');
  const css = read('../../src/style.css');

  test('help markup has a compact header, a hide button and a shorter body', () => {
    expect(html).toMatch(/<aside id="help" class="panel">/);
    expect(html).toMatch(/<div class="help-head">/);
    expect(html).toMatch(/id="btn-help-hide"/);
    expect(html).toMatch(/id="help-body"/);
    expect(html).toMatch(/aria-controls="help-body"/);
    expect(html).toMatch(/Hide/);
  });

  test('help and cursor info use compact styles and support hiding', () => {
    const helpRule = css.match(/#help \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(helpRule).toContain('width: 250px');
    expect(helpRule).toContain('padding: 7px 10px');
    expect(css).toMatch(/#help\.collapsed #help-body\s*\{\s*display: none;/);
    expect(css).toMatch(/\.help-toggle\s*\{/);
    expect(css).toMatch(/#help-body p\s*\{/);
    expect(css).toMatch(/#cursor-info\s*\{[\s\S]*?font-size: 11px;/);
    // Help stays visible on a 1280x720 window (compact layout), hidden only on very short windows.
    expect(css).not.toContain('@media (max-height: 880px)');
    expect(css).toMatch(/@media \(max-height: 560px\) \{\s*#help \{\s*display: none;/);
  });
});
