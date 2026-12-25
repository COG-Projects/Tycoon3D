import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KEYBIND_UNBOUND_CODE,
  KeybindManager,
  formatTileCursorReadout,
  isBindableCode,
  moveTileCursorTile,
  tileCursorStep,
  tileTerrainForHeight,
} from '../../src/ui/panels/keybinds';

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
const main = readMainWithWiring();
const html = read('../../index.html');
const css = read('../../src/style.css');

describe('UI-030 keyboard tile cursor keybinds and pure helpers', () => {
  test('keybinds expose the keyboard tile cursor actions without using Tab', () => {
    const toggle = KEYBIND_ACTIONS.find((action) => action.id === 'tileCursor');
    const apply = KEYBIND_ACTIONS.find((action) => action.id === 'tileCursorApply');
    expect(toggle).toBeDefined();
    expect(apply).toBeDefined();
    expect(toggle?.group).toBe('Game');
    expect(apply?.group).toBe('Game');
    expect(toggle?.label).toBe('Keyboard tile cursor');
    expect(apply?.label).toBe('Apply at tile cursor');
    expect(toggle?.description.length).toBeGreaterThan(0);
    expect(apply?.description.length).toBeGreaterThan(0);
    expect(toggle?.defaultCode).toBe('KeyK');
    expect(apply?.defaultCode).toBe('Enter');
    expect(DEFAULT_KEYBINDS.tileCursor).toBe('KeyK');
    expect(DEFAULT_KEYBINDS.tileCursorApply).toBe('Enter');
    expect(isBindableCode('KeyK')).toBe(true);
    expect(isBindableCode('Enter')).toBe(true);
    expect(isBindableCode('Tab')).toBe(false);
    expect(KEYBIND_ACTIONS.length).toBeGreaterThanOrEqual(23);
    const defaults = KEYBIND_ACTIONS.map((action) => action.defaultCode);
    expect(new Set(defaults).size).toBe(defaults.length);

    // Existing Digit1-Digit7 tool shortcuts stay unchanged.
    expect(DEFAULT_KEYBINDS.toolView).toBe('Digit1');
    expect(DEFAULT_KEYBINDS.toolRoad).toBe('Digit2');
    expect(DEFAULT_KEYBINDS.toolBulldoze).toBe('Digit3');
    expect(DEFAULT_KEYBINDS.toolDepot).toBe('Digit4');
    expect(DEFAULT_KEYBINDS.toolStation).toBe('Digit5');
    expect(DEFAULT_KEYBINDS.toolBuyTruck).toBe('Digit6');
    expect(DEFAULT_KEYBINDS.toolOrders).toBe('Digit7');

    const manager = new KeybindManager();
    expect(manager.resolveCode('KeyK')).toBe('KeyK');
    expect(manager.resolveCode('Enter')).toBe('Enter');
    expect(manager.resolveCode('ArrowUp')).toBe('ArrowUp');
    expect(manager.resolveCode('ArrowDown')).toBe('ArrowDown');
    expect(manager.setBinding('tileCursor', 'Tab').ok).toBe(false);
    const moved = manager.setBinding('tileCursor', 'KeyY');
    expect(moved.ok).toBe(true);
    expect(manager.resolveCode('KeyY')).toBe('KeyK');
    expect(manager.resolveCode('KeyK')).toBe(KEYBIND_UNBOUND_CODE);
  });

  test('arrow keys move the cursor by one tile and keep it inside the map', () => {
    expect(tileCursorStep('ArrowUp')).toEqual({ dx: 0, dy: -1 });
    expect(tileCursorStep('ArrowDown')).toEqual({ dx: 0, dy: 1 });
    expect(tileCursorStep('ArrowLeft')).toEqual({ dx: -1, dy: 0 });
    expect(tileCursorStep('ArrowRight')).toEqual({ dx: 1, dy: 0 });
    expect(tileCursorStep('KeyW')).toBeNull();
    expect(tileCursorStep('Tab')).toBeNull();

    const start = { x: 5, y: 5 };
    expect(moveTileCursorTile(start, 'ArrowUp', 12)).toEqual({ x: 5, y: 4 });
    expect(moveTileCursorTile(start, 'ArrowDown', 12)).toEqual({ x: 5, y: 6 });
    expect(moveTileCursorTile(start, 'ArrowLeft', 12)).toEqual({ x: 4, y: 5 });
    expect(moveTileCursorTile(start, 'ArrowRight', 12)).toEqual({ x: 6, y: 5 });
    expect(start).toEqual({ x: 5, y: 5 });

    expect(moveTileCursorTile({ x: 0, y: 0 }, 'ArrowUp', 12)).toEqual({ x: 0, y: 0 });
    expect(moveTileCursorTile({ x: 0, y: 0 }, 'ArrowLeft', 12)).toEqual({ x: 0, y: 0 });
    expect(moveTileCursorTile({ x: 11, y: 11 }, 'ArrowDown', 12)).toEqual({ x: 11, y: 11 });
    expect(moveTileCursorTile({ x: 11, y: 11 }, 'ArrowRight', 12)).toEqual({ x: 11, y: 11 });
    expect(moveTileCursorTile(start, 'KeyW', 12)).toEqual(start);
    expect(moveTileCursorTile(start, 'ArrowUp', 0)).toEqual(start);
    expect(moveTileCursorTile(start, 'ArrowUp', Number.NaN)).toEqual(start);
  });

  test('terrain and readout name the tile, terrain, active tool and result', () => {
    expect(tileTerrainForHeight(0)).toBe('water');
    expect(tileTerrainForHeight(undefined)).toBe('water');
    expect(tileTerrainForHeight(Number.NaN)).toBe('water');
    expect(tileTerrainForHeight(1)).toBe('land');
    expect(tileTerrainForHeight(2)).toBe('hill');
    expect(tileTerrainForHeight(5)).toBe('hill');

    const full = formatTileCursorReadout({
      tile: { x: 4, y: 6 },
      terrain: 'hill',
      detail: 'Road',
      tool: 'Road (build)',
      result: 'Built 1 road tile for $60.',
    });
    expect(full).toBe('Tile 5, 7. Terrain: hill. Road. Tool: Road (build). Built 1 road tile for $60.');
    expect(full).toContain('Tile 5, 7.');
    expect(full).toContain('Terrain: hill.');
    expect(full).toContain('Tool: Road (build).');

    const minimal = formatTileCursorReadout({
      tile: { x: 0, y: 0 },
      terrain: 'water',
      tool: 'View',
    });
    expect(minimal).toBe('Tile 1, 1. Terrain: water. Tool: View.');

    const withResult = formatTileCursorReadout({
      tile: { x: 2, y: 3 },
      terrain: 'land',
      detail: 'Farm: makes grain (stock 4/20)',
      tool: 'Buy vehicle',
      result: 'Depot built',
    });
    expect(withResult).toBe(
      'Tile 3, 4. Terrain: land. Farm: makes grain (stock 4/20). Tool: Buy vehicle. Depot built.',
    );
  });

  test('a cursor move and apply flow yields tile, terrain, tool and result readouts in order', () => {
    let tile = { x: 2, y: 2 };
    const movedReadout = formatTileCursorReadout({
      tile,
      terrain: tileTerrainForHeight(1),
      tool: 'View',
    });
    expect(movedReadout).toBe('Tile 3, 3. Terrain: land. Tool: View.');

    tile = moveTileCursorTile(tile, 'ArrowRight', 16);
    tile = moveTileCursorTile(tile, 'ArrowDown', 16);
    expect(tile).toEqual({ x: 3, y: 3 });

    const roadResult = formatTileCursorReadout({
      tile,
      terrain: 'land',
      detail: 'Road',
      tool: 'Road (build)',
      result: 'Built 2 road tiles for $120.',
    });
    expect(roadResult).toBe('Tile 4, 4. Terrain: land. Road. Tool: Road (build). Built 2 road tiles for $120.');
    expect(roadResult).toContain('Built 2 road tiles for $120.');

    const edge = moveTileCursorTile({ x: 0, y: 0 }, 'ArrowUp', 16);
    expect(edge).toEqual({ x: 0, y: 0 });
    const edgeReadout = formatTileCursorReadout({
      tile: edge,
      terrain: 'water',
      tool: 'View',
      result: 'Edge of map.',
    });
    expect(edgeReadout).toBe('Tile 1, 1. Terrain: water. Tool: View. Edge of map.');
  });
});

describe('UI-030 markup, styles and live wiring', () => {
  test('index.html and style.css provide the offscreen polite readout and focus highlight', () => {
    expect(html).toContain(
      'id="tile-cursor-readout" class="sr-only" role="status" aria-live="polite" aria-atomic="true"',
    );
    expect(html).toContain('K: keyboard tile cursor.');
    expect(html).toContain('Enter: place at the tile cursor.');
    expect(html).toContain('8: rail. 9: dock. 0: airport.');
    expect(html).toContain('id="scene"');
    const canvasTag = html.match(/<canvas\b[^>]*>/)?.[0] ?? '';
    expect(canvasTag).toContain('aria-label="Game world"');
    expect(canvasTag).not.toContain('tabindex');
    expect(css).toContain('.sr-only {');
    expect(css).toContain('clip: rect(0, 0, 0, 0);');
    expect(css).toContain('#scene.keyboard-cursor-active {');
    expect(css).toContain('outline: 3px solid var(--focus-ring, #fde047);');
    expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);
    // The cursor mode does not add a Tab handler or Tab trap in main.
    expect(main).not.toContain("case 'Tab':");
    expect(main).not.toMatch(/\bcode === 'Tab'/);
  });

  test('main.ts wires toggle, arrow movement, apply, cancel and the aria-live readout', () => {
    expect(main).toContain(
      "import {\n  formatTileCursorReadout,\n  moveTileCursorTile,\n  tileCursorStep,\n  tileTerrainForHeight,\n  type KeybindManager,\n} from '../../ui/panels/keybinds';",
    );
    expect(main).toContain('let tileCursorActive = false;');
    expect(main).toContain('let tileCursorTile: TileCoord | null = null;');
    expect(main).toContain("const tileCursorReadoutEl = document.getElementById('tile-cursor-readout');");
    expect(main).toContain('function activeCursorToolLabel(): string');
    expect(main).toContain('function announceTileCursor(result?: string): void');
    expect(main).toContain('function resetTileCursor(): void');
    expect(main).toContain('function setTileCursorActive(active: boolean): void');
    expect(main).toContain('function toggleTileCursor(): void');
    expect(main).toContain('function moveKeyboardTileCursor(code: string): void');
    expect(main).toContain('function applyTileCursorAction(): void');

    // K toggles cursor mode; arrows move the tile; Enter and Space apply; Escape cancels.
    expect(main).toContain("case 'KeyK':\n      toggleTileCursor();");
    expect(main).toContain('if (tileCursorActive && tileCursorStep(code)) {');
    expect(main).toContain('moveKeyboardTileCursor(code);');
    expect(main).toContain('moveTileCursorTile(tileCursorTile, code, sim.size)');
    expect(main).toContain("case 'Enter':\n    case 'NumpadEnter':");
    expect(main).toContain('if (tileCursorActive) applyTileCursorAction();\n      else togglePause();');
    expect(main).toContain("deps.announceCursor('Road line cancelled.')");
    expect(main).toContain("deps.announceCursor('Rail line cancelled.')");
    expect(main).toContain('} else if (deps.cursorActive()) {\n    deps.setCursorActive(false);');

    // The readout includes tile, terrain, detail, tool and result.
    expect(main).toContain('formatTileCursorReadout({');
    expect(main).toContain('terrain: tileTerrainAt(tileCursorTile)');
    expect(main).toContain('detail: sim.describeTile(x, y)');
    expect(main).toContain('tool: activeCursorToolLabel()');
    expect(main).toContain('tileTerrainForHeight(sim.state.heights[tile.y * size + tile.x])');
    expect(main).toContain('tileCursorReadoutEl.textContent = text;');

    // Visible focus highlight and pointer/tab behavior.
    expect(main).toContain("canvas.classList.toggle('keyboard-cursor-active', active)");
    expect(main).toContain("if (tileCursorActive && kind === 'neutral') kind = 'good';");
    expect(main).toContain('renderer.setHover(hoverTile, kind, sim);');
    expect(main).toContain('if (tileCursorActive) setTileCursorActive(false);');
    expect(main).toContain('if (tileCursorActive) return;');
    expect(main).not.toMatch(/\bcode === 'Tab'/);

    // Existing Digit1-Digit7 shortcuts and hud.setTool wiring stay in place.
    for (const code of ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7']) {
      expect(main).toContain(`case '${code}':`);
    }
    expect(main).toContain('hud.setTool(tool);');
    expect(main).toContain('function setTool(next: Tool): void');
    expect(main).toContain('if (deps.cursorActive()) deps.announceCursor();');

    // Every tool has an apply branch at the cursor.
    for (const branch of [
      "if (tool === 'road') {",
      "tool === 'depot' || tool === 'station' || tool === 'bulldoze'",
      "tool === 'rail'",
      "tool === 'dock'",
      "tool === 'airport'",
      "tool === 'buytruck'",
      "tool === 'orders'",
    ]) {
      expect(main).toContain(branch);
    }

    // Load, new game, menu quit and pointer handlers reset or leave cursor mode.
    expect((main.match(/resetTileCursor\(\);/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  test('cursor mode leaves focused form fields and controls their native keys (UI-035)', () => {
    expect(main).toContain("const EDITABLE_TARGET_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);");
    expect(main).toContain('function isEditableEventTarget(target: EventTarget | null): boolean {');
    expect(main).toContain('return target.isContentEditable || EDITABLE_TARGET_TAGS.has(target.tagName);');
    expect(main).toContain(
      "const NATIVE_CONTROL_KEYS = new Set(['Enter', 'NumpadEnter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);",
    );
    expect(main).toContain(
      "const INTERACTIVE_CONTROL_SELECTOR =\n  'button, a[href], summary, [role=\"button\"], [role=\"tab\"], [role=\"menuitem\"], [role=\"combobox\"]';",
    );
    expect(main).toContain('function isInteractiveControlEventTarget(target: EventTarget | null): boolean {');
    expect(main).toContain('return target.closest(INTERACTIVE_CONTROL_SELECTOR) !== null;');

    // The guard returns before global shortcuts and cursor movement, and it runs first.
    expect(main).toContain('if (isEditableEventTarget(event.target)) return;');
    expect(main).toContain(
      'if (isInteractiveControlEventTarget(event.target) && NATIVE_CONTROL_KEYS.has(event.code)) return;',
    );
    const keydown = main.slice(main.indexOf('function onKeydown(event: KeyboardEvent): void {'));
    const editableGuard = keydown.indexOf('if (isEditableEventTarget(event.target)) return;');
    const interactiveGuard = keydown.indexOf('if (isInteractiveControlEventTarget(event.target) && NATIVE_CONTROL_KEYS.has(event.code)) return;');
    const resolvedCode = keydown.indexOf('const code = keybinds.resolveCode(event.code);');
    const cursorArrows = keydown.indexOf('if (tileCursorActive && tileCursorStep(code)) {');
    const spaceCase = keydown.indexOf("case 'Space':");
    expect(editableGuard).toBeGreaterThan(-1);
    expect(interactiveGuard).toBeGreaterThan(editableGuard);
    expect(resolvedCode).toBeGreaterThan(interactiveGuard);
    expect(cursorArrows).toBeGreaterThan(resolvedCode);
    expect(spaceCase).toBeGreaterThan(cursorArrows);
    // The earlier save/menu Escape handling stays before the guard.
    expect(keydown.indexOf("if (saveUi?.isOpen && event.code === 'Escape')")).toBeLessThan(editableGuard);
    expect(keydown.indexOf('if (menu.isOpen) {')).toBeLessThan(editableGuard);
  });
});
