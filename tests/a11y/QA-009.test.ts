import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_GAME_SETTINGS,
  normalizeSettings,
} from '../../src/ui/panels/settings';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  isBindableCode,
} from '../../src/ui/panels/keybinds';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), 'utf8');
const html = read('index.html');
const css = read('src/style.css');
const polishCss = read('src/ui/panels/polish.css');
const readMainWithWiring = (): string =>
  [
    path.join(ROOT, 'src/main.ts'),
    path.join(ROOT, 'src/app/wiring/hudPanels.ts'),
    path.join(ROOT, 'src/app/wiring/inputTools.ts'),
    path.join(ROOT, 'src/app/wiring/buildTools.ts'),
    path.join(ROOT, 'src/app/wiring/settingsCamera.ts'),
    path.join(ROOT, 'src/app/wiring/saveMenu.ts'),
    path.join(ROOT, 'src/app/wiring/frameGlue.ts'),
  ]
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');
const mainSource = readMainWithWiring();
const toolbarSource = read('src/ui/panels/toolbar.ts');
const topBarSource = read('src/ui/panels/topBar.ts');
const settingsSource = read('src/ui/panels/settings.ts');
const keybindsSource = read('src/ui/panels/keybinds.ts');
const hudShellSource = read('src/ui/panels/hudShell.ts');
const menuSource = read('src/ui/panels/menu.ts');
const polishSource = read('src/ui/panels/polish.ts');
const cameraRigSource = read('src/render/cameraRig.ts');
const auditDoc = read('docs/qa/accessibility.md');

function stripTags(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function ids(htmlSource: string): string[] {
  return [...htmlSource.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1] ?? '');
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? (match[1] ?? null) : null;
}

function controlsWithoutLabels(htmlSource: string): string[] {
  const labelFor = new Set(
    [...htmlSource.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)].map((match) => match[1] ?? ''),
  );
  const wrapped = new Set<string>();
  for (const match of htmlSource.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g)) {
    for (const control of (match[1] ?? '').matchAll(/\bid="([^"]+)"/g)) {
      wrapped.add(control[1] ?? '');
    }
  }
  const unlabeled: string[] = [];
  for (const match of htmlSource.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
    const control = match[0] ?? '';
    const controlIds = attr(control, 'id');
    if (!controlIds) {
      unlabeled.push(control);
      continue;
    }
    const ariaLabel = attr(control, 'aria-label');
    if (!labelFor.has(controlIds) && !wrapped.has(controlIds) && !(ariaLabel && ariaLabel.trim())) {
      unlabeled.push(controlIds);
    }
  }
  return unlabeled;
}

function buttonsWithoutText(htmlSource: string): string[] {
  const nameless: string[] = [];
  for (const match of htmlSource.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const body = match[2] ?? '';
    const ariaLabel = attr(match[0] ?? '', 'aria-label');
    if (!stripTags(body) && !(ariaLabel && ariaLabel.trim())) {
      nameless.push((match[1] ?? '').trim());
    }
  }
  return nameless;
}

function parseHex(value: string): [number, number, number] {
  const hex = value.replace('#', '').trim();
  const full = hex.length === 3 ? hex.split('').map((part) => part + part).join('') : hex;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const first = relativeLuminance(parseHex(foreground));
  const second = relativeLuminance(parseHex(background));
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function composite(foreground: string, alpha: number, background: string): string {
  const fg = parseHex(foreground);
  const bg = parseHex(background);
  const channels = fg.map((channel, index) => Math.round(channel * alpha + bg[index] * (1 - alpha)));
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

describe('QA-009 accessibility audit: labels, roles and focus order', () => {
  test('every button has a visible accessible name and every control has a label', () => {
    const buttonCount = [...html.matchAll(/<button\b/g)].length;
    expect(buttonCount).toBeGreaterThanOrEqual(40);
    expect(buttonsWithoutText(html)).toEqual([]);
    expect(controlsWithoutLabels(html)).toEqual([]);
    // Title tooltips may add hints, but visible text names remain the primary name.
    const fileInput = html.match(/<input[^>]*id="save-import-file"[^>]*>/)?.[0] ?? '';
    expect(fileInput).toContain('aria-label="Choose a save file to import"');
    expect(html).toContain('aria-label="Game world"');
    expect(html).toContain('aria-describedby="controls-summary"');
    expect(html).toContain('<div id="label-layer" aria-hidden="true"></div>');
    expect(html).toContain('<nav id="panel-bar" class="panel" aria-label="Game panels">');
    expect(html).toContain('id="menu-status" class="menu-status" role="status"');
    expect(html).toContain('id="toast" role="status"');
    expect(html).toContain('id="save-message" class="menu-message save-message" role="status"');
  });

  test('dialogs have accessible names, modal semantics and status messages are live regions', () => {
    const dialogs = [...html.matchAll(/<div\b[^>]*\brole="dialog"[^>]*>/g)].map((match) => match[0]);
    const dialogIds = dialogs.map((tag) => attr(tag, 'id'));
    expect(dialogIds.sort()).toEqual(['main-menu', 'onboarding-overlay', 'save-panel', 'settings-overlay']);
    const allIds = new Set(ids(html));
    for (const tag of dialogs) {
      expect(attr(tag, 'aria-modal')).not.toBeNull();
      const labelledBy = attr(tag, 'aria-labelledby');
      expect(labelledBy).toBeTruthy();
      expect(allIds.has(labelledBy ?? '')).toBe(true);
      expect(attr(tag, 'aria-hidden') !== null || (attr(tag, 'class') ?? '').includes('hidden')).toBe(true);
    }
    const onboarding = dialogs.find((tag) => attr(tag, 'id') === 'onboarding-overlay') ?? '';
    expect(attr(onboarding, 'aria-modal')).toBe('true');
    const mainMenu = dialogs.find((tag) => attr(tag, 'id') === 'main-menu') ?? '';
    expect(attr(mainMenu, 'aria-modal')).toBe('true');
    const settings = dialogs.find((tag) => attr(tag, 'id') === 'settings-overlay') ?? '';
    expect(attr(settings, 'aria-modal')).toBe('true');
    expect(html).toContain('id="hud-host" class="panel hidden" role="region" aria-label="Panel host" tabindex="-1"');
    expect(html).toContain('aria-controls="help-body" aria-expanded="true"');
    expect(hudShellSource).toContain("setAttribute('aria-controls', 'hud-host')");
  });

  test('focus order follows the DOM, has no positive tabindex and dialogs trap and restore focus', () => {
    const allIds = ids(html);
    const duplicates = allIds.filter((id, index) => allIds.indexOf(id) !== index);
    expect([...new Set(duplicates)]).toEqual([]);
    expect(html).not.toMatch(/\btabindex="[1-9]/);

    const order = [
      'top-bar',
      'left-column',
      'right-column',
      'tutorial-root',
      'help',
      'hud-host',
      'save-panel',
      'onboarding-overlay',
      'main-menu',
      'settings-overlay',
    ];
    const positions = order.map((id) => html.indexOf(`id="${id}"`));
    for (const position of positions) expect(position).toBeGreaterThan(-1);
    for (let index = 1; index < positions.length; index++) {
      expect(positions[index]).toBeGreaterThan(positions[index - 1] ?? Infinity);
    }
    // Main HUD uses native buttons and the focusable panel host; native controls give the
    // visible top-bar -> left tools/panels -> right info -> help -> panel -> dialogs order.
    const toolbarButtons = [...(html.match(/<nav id="toolbar"[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/<button\b/g)];
    expect(toolbarButtons.length).toBe(7);
    expect([...(html.match(/<nav id="panel-bar"[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/<button\b/g)]).toHaveLength(5);

    // Focus traps, Escape closing and focus return exist for each overlay.
    expect(settingsSource).toContain("if (event.code === 'Tab')");
    expect(settingsSource).toContain('focusableElements');
    expect(settingsSource).toContain('lastFocused');
    expect(menuSource).toContain('if (event.code === \'Tab\') this.trapFocus(event);');
    expect(menuSource).toContain('lastFocused');
    expect(menuSource).toContain("event.code === 'Escape'");
    expect(hudShellSource).toContain('focusPanel');
    expect(hudShellSource).toContain("event.code === 'Escape'");
    expect(hudShellSource).toContain('lastTrigger');
    expect(polishSource).toContain("if (key === 'Tab' || code === 'Tab')");
    expect(polishSource).toContain('focusableButtons');
    expect(polishSource).toContain("key === 'Escape'");
  });
});

describe('QA-009 accessibility audit: keyboard-only play', () => {
  test('default keybinds cover tools, roads, game and camera with unique bindable keys', () => {
    expect(KEYBIND_ACTIONS.length).toBeGreaterThanOrEqual(20);
    const defaults: string[] = [];
    for (const action of KEYBIND_ACTIONS) {
      expect(action.label.trim().length).toBeGreaterThan(0);
      expect(action.description.trim().length).toBeGreaterThan(0);
      expect(DEFAULT_KEYBINDS[action.id]).toBe(action.defaultCode);
      expect(isBindableCode(action.defaultCode)).toBe(true);
      defaults.push(action.defaultCode);
    }
    expect(new Set(defaults).size).toBe(defaults.length);
    expect(isBindableCode('Tab')).toBe(false);
    expect(keybindsSource).toContain('Tab is reserved for keyboard navigation.');
    expect(isBindableCode('NotAKey')).toBe(false);
    // UI-030: the keyboard tile cursor and its apply action are remappable and never use Tab.
    expect(DEFAULT_KEYBINDS.tileCursor).toBe('KeyK');
    expect(DEFAULT_KEYBINDS.tileCursorApply).toBe('Enter');
    expect(isBindableCode(DEFAULT_KEYBINDS.tileCursor)).toBe(true);
    expect(isBindableCode(DEFAULT_KEYBINDS.tileCursorApply)).toBe(true);
  });

  test('main input handles tool, road, pause, cancel and selection shortcuts and blocks game keys in dialogs', () => {
    for (const code of ['Space', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'KeyB', 'KeyM', 'KeyR', 'Escape']) {
      expect(mainSource).toContain(`case '${code}':`);
    }
    for (const code of ['KeyU', 'KeyC', 'KeyH', 'KeyI']) {
      expect(mainSource).toContain(`case '${code}':`);
    }
    // Game keys resolve through the remappable keybinds and are ignored while overlays are open.
    expect(mainSource).toContain('keybinds.resolveCode(event.code)');
    expect(mainSource).toContain('if (settingsController?.isOpen) return;');
    expect(mainSource).toContain("if (saveUi?.isOpen && event.code === 'Escape')");
    expect(mainSource).toContain('if (menu.isOpen)');
    // Camera keys are all handled by the camera rig.
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyZ', 'KeyX']) {
      expect(cameraRigSource).toContain(`keys.has('${code}')`);
    }
    // The canvas has an accessible name and description; UI-030 adds the keyboard tile cursor and polite readout.
    expect(html).toContain(
      '<canvas id="scene" aria-label="Game world" aria-describedby="controls-summary"></canvas>',
    );
    expect(mainSource).toContain("canvas.addEventListener('pointerdown'");
    expect(html).toContain(
      'id="tile-cursor-readout" class="sr-only" role="status" aria-live="polite" aria-atomic="true"',
    );
    expect(keybindsSource).toContain("tileCursor: 'KeyK'");
    expect(keybindsSource).toContain("tileCursorApply: 'Enter'");
    expect(mainSource).toContain("case 'KeyK':");
    expect(mainSource).toContain('tileCursorStep(code)');
    expect(mainSource).toContain('moveKeyboardTileCursor(code)');
    expect(mainSource).toContain('applyTileCursorAction()');
    expect(mainSource).toContain('formatTileCursorReadout(');
    expect(css).toContain('.sr-only');
    expect(css).toContain('#scene.keyboard-cursor-active');
    expect(auditDoc).toContain('keyboard tile cursor');
  });

  test('audit records the keyboard-only play finding with severity and fix, fixed by UI-030', () => {
    expect(auditDoc).toMatch(/### P2-A11Y-03[^\n]*keyboard/i);
    expect(auditDoc).toContain('pointer');
    expect(auditDoc).toContain('Fix:');
    expect(auditDoc).toContain('fixed by UI-030');
    expect(auditDoc).toContain('Arrow keys move the cursor by one tile');
    expect(auditDoc).toContain('aria-live="polite"');
    expect(auditDoc).toContain('tileCursor');
  });
});

describe('QA-009 accessibility audit: contrast', () => {
  test('default and high-contrast tokens meet WCAG AA for primary text, muted text, buttons and focus rings', () => {
    for (const token of [
      '--text: #eaf1f7',
      '--muted: #9fb0c0',
      '--accent: #3b82f6',
      '--active-bg: #1d4ed8',
      '--danger: #fca5a5',
      '--focus-ring: #fde047',
      'background: #243140',
      'background: #1f7a5a',
      'background: #1f6fb4',
      '--muted: #e2e8f0',
      '--accent: #60a5fa',
      'background: #1d4ed8',
    ]) {
      expect(css).toContain(token);
    }
    const panel = composite('#0f1720', 0.84, '#bfe3f2');
    const checks: readonly [string, string, string, number][] = [
      ['body text on panel', '#eaf1f7', panel, 7],
      ['muted text on panel', '#9fb0c0', panel, 4.5],
      ['text on HUD button', '#eaf1f7', '#243140', 7],
      ['muted text on HUD button', '#9fb0c0', '#243140', 4.5],
      ['text on panel primary button', '#eaf1f7', '#1f7a5a', 4.5],
      ['text on menu primary button', '#eaf1f7', '#1f6fb4', 4.5],
      ['hint on menu primary button', '#e0efff', '#1f6fb4', 4.5],
      ['focus ring on panel', '#fde047', '#0b1118', 7],
      ['focus ring on HUD button', '#fde047', '#243140', 7],
      ['active button text on active background', '#eaf1f7', '#1d4ed8', 4.5],
      ['danger token on panel', '#fca5a5', panel, 4.5],
    ];
    for (const [name, foreground, background, minimum] of checks) {
      const ratio = contrastRatio(foreground, background);
      expect(ratio, `${name}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(minimum);
    }
    // High contrast theme.
    expect(contrastRatio('#ffffff', '#0b1118')).toBeGreaterThanOrEqual(15);
    expect(contrastRatio('#e2e8f0', '#0b1118')).toBeGreaterThanOrEqual(12);
    expect(contrastRatio('#ffffff', '#111c28')).toBeGreaterThanOrEqual(12);
    expect(contrastRatio('#fde047', '#0b1118')).toBeGreaterThanOrEqual(7);
    expect(contrastRatio('#60a5fa', '#0b1118')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#ffffff', '#1d4ed8')).toBeGreaterThanOrEqual(4.5);
  });

  test('default active button and danger token reach AA and match the fixed token values', () => {
    const panel = composite('#0f1720', 0.84, '#bfe3f2');
    const activeBg = css.match(/--active-bg:\s*(#[0-9a-fA-F]{6})/)?.[1] ?? '';
    const danger = css.match(/--danger:\s*(#[0-9a-fA-F]{6})/)?.[1] ?? '';
    expect(activeBg).toBe('#1d4ed8');
    expect(danger).toBe('#fca5a5');
    expect(contrastRatio('#eaf1f7', activeBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(danger, panel)).toBeGreaterThanOrEqual(4.5);
    expect(css).toMatch(
      /#top-bar button\.active,\s*\.panel button\.active\s*\{[^}]*background:\s*var\(--active-bg\);/, 
    );
    expect(css).not.toContain('background: var(--accent);');
    expect(css).not.toContain('--danger: #f87171');
    expect(auditDoc).toContain('5.88:1');
    expect(auditDoc).toContain('6.33:1');
    expect(auditDoc).toMatch(/### P2-A11Y-01[^\n]*fixed by UI-031/i);
    expect(auditDoc).toMatch(/### P3-A11Y-01[^\n]*fixed by UI-031/i);
    expect(auditDoc).toContain('#1d4ed8');
    expect(auditDoc).toContain('#fca5a5');
  });

  test('selected-state ARIA is wired for tools, speed, panels and road modes, and the canvas points to a controls summary', () => {
    // Markup defaults match the startup state before script runs.
    for (const token of [
      'data-tool="view" aria-pressed="true"',
      'data-tool="road" aria-pressed="false"',
      'data-tool="rail" aria-pressed="false"',
      'data-speed="1" aria-pressed="true"',
      'data-speed="0" aria-pressed="false"',
      'data-panel="fleet" aria-pressed="false"',
      'data-panel="view" aria-pressed="false"',
      'id="road-mode-build" aria-pressed="true"',
      'id="road-mode-remove" aria-pressed="false"',
    ]) {
      expect(html).toContain(token);
    }
    // Panel modules sync aria-pressed with the active class.
    expect(toolbarSource).toContain('aria-pressed');
    expect(toolbarSource).toContain("button.setAttribute('aria-pressed', pressed ? 'true' : 'false')");
    expect(toolbarSource).toMatch(/setTool\(tool: Tool\): void \{[\s\S]*?setButtonPressed\(btn, active\);/);
    expect(toolbarSource).toMatch(
      /setRoadMode\(mode: RoadMode\): void \{[\s\S]*?setButtonPressed\(this\.roadBuildBtn, buildActive\);[\s\S]*?setButtonPressed\(this\.roadRemoveBtn, removeActive\);/, 
    );
    expect(topBarSource).toContain('setButtonPressed(btn, active);');
    expect(hudShellSource).toContain("button.setAttribute('aria-pressed', isActive ? 'true' : 'false')");
    expect(mainSource).toContain('setButtonPressed(btn, active);');
    // Short controls summary for the canvas.
    const canvasTag = html.match(/<canvas\b[^>]*>/)?.[0] ?? '';
    expect(attr(canvasTag, 'aria-label')).toBe('Game world');
    expect(attr(canvasTag, 'aria-describedby')).toBe('controls-summary');
    const summary = html.match(/<p id="controls-summary"[^>]*>([\s\S]*?)<\/p>/)?.[0] ?? '';
    expect(summary).toContain('class="sr-only"');
    for (const hint of ['Game controls:', 'Space pauses', 'keyboard tile cursor', 'Escape cancels']) {
      expect(summary).toContain(hint);
    }
    expect(auditDoc).toMatch(/### P2-A11Y-02[^\n]*fixed by UI-031/i);
    expect(auditDoc).toContain('aria-pressed');
    expect(auditDoc).toMatch(/### P3-A11Y-02[^\n]*fixed by UI-031/i);
    expect(auditDoc).toContain('aria-describedby');
  });
});

describe('QA-009 accessibility audit: reduced motion and audit document', () => {
  test('reduced motion respects the system preference, the setting and persistence', () => {
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain(':root.reduce-motion *');
    expect(css).toContain('animation-duration: 0.001ms !important');
    expect(css).toContain('transition-duration: 0.001ms !important');
    expect(css).toContain('scroll-behavior: auto !important');
    expect(polishCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(polishCss).toContain('transition: none;');
    expect(settingsSource).toContain("matchMedia('(prefers-reduced-motion: reduce)')");
    expect(settingsSource).toContain("classList.toggle('reduce-motion'");
    expect(settingsSource).toContain("dataset.reduceMotion");
    expect(settingsSource).toContain("dataset.contrast");

    expect(DEFAULT_GAME_SETTINGS.graphics).toEqual({ quality: 'high', reducedMotion: false, highContrast: false });
    const normalized = normalizeSettings({
      graphics: { quality: 'low', reducedMotion: true, highContrast: true },
    });
    expect(normalized.graphics).toEqual({ quality: 'low', reducedMotion: true, highContrast: true });
    expect(normalizeSettings({ graphics: { reducedMotion: 'yes', highContrast: 1 } }).graphics).toEqual(
      DEFAULT_GAME_SETTINGS.graphics,
    );
  });

  test('audit document lists every check, issues with severity and fixes, and no P0/P1 issues', () => {
    for (const heading of [
      '## Verdict',
      '## Checks',
      '## Keyboard-only play',
      '## Focus order',
      '## Contrast',
      '## Labels and roles',
      '## Reduced motion',
      '## Issues',
    ]) {
      expect(auditDoc).toContain(heading);
    }
    expect(auditDoc).toContain('No P0 or P1 accessibility issues remain.');
    expect(auditDoc).not.toMatch(/^### P[01][-\s]/m);
    const issues = [...auditDoc.matchAll(/^### (P[0-3]-A11Y-\d+)[^\n]*/gm)];
    expect(issues.length).toBeGreaterThanOrEqual(5);
    expect(issues.map((match) => match[1])).toEqual([
      'P2-A11Y-01',
      'P2-A11Y-02',
      'P2-A11Y-03',
      'P3-A11Y-01',
      'P3-A11Y-02',
    ]);
    const fixes = [...auditDoc.matchAll(/^- Fix:/gm)];
    expect(fixes.length).toBe(issues.length);
    expect(auditDoc).toContain('WCAG');
    expect(auditDoc).toContain('QA-009');
  });

  test('audit doc and test exist at the card write paths', () => {
    expect(Bun.file(path.join(ROOT, 'docs', 'qa', 'accessibility.md')).size).toBeGreaterThan(1000);
    expect(Bun.file(path.join(ROOT, 'tests', 'a11y', 'QA-009.test.ts')).size).toBeGreaterThan(1000);
  });
});
