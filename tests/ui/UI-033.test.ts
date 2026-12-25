import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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
const styleCss = read('../../src/style.css');
const polishCss = read('../../src/ui/panels/polish.css');

interface CssRule {
  selector: string;
  body: string;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function parseFlat(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) {
    rules.push({ selector: normalize(match[1]), body: normalize(match[2]) });
  }
  return rules;
}

// Minimal rule reader for flat rules and one-level @media blocks. Comments are stripped
// first so a commented-out selector never counts as a live rule.
function parseCss(css: string): { rules: CssRule[]; media: Array<{ query: string; rules: CssRule[] }> } {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  const media: Array<{ query: string; rules: CssRule[] }> = [];
  let index = 0;
  while (index < clean.length) {
    const open = clean.indexOf('{', index);
    if (open === -1) break;
    const prelude = normalize(clean.slice(index, open));
    let depth = 1;
    let cursor = open + 1;
    while (cursor < clean.length && depth > 0) {
      const ch = clean[cursor];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      cursor++;
    }
    const inner = clean.slice(open + 1, cursor - 1);
    if (prelude.startsWith('@media')) {
      media.push({ query: prelude, rules: parseFlat(inner) });
    } else if (!prelude.startsWith('@')) {
      rules.push({ selector: prelude, body: normalize(inner) });
    }
    index = cursor;
  }
  return { rules, media };
}

const pick = (rules: CssRule[], selector: string): CssRule | undefined =>
  rules.find((rule) => rule.selector === normalize(selector));

describe('UI-033 CSS class fallbacks for :has() on Firefox 114-120', () => {
  test('main.ts mirrors tutorial and Road tool panel visibility as root classes', () => {
    expect(main).toContain('function syncRootStateClasses(): void {');
    expect(main).toContain('const root = document.documentElement;');
    expect(main).toContain("const roadPanel = document.getElementById('road-panel');");
    expect(main).toContain("const tutorialEl = document.querySelector('.tutorial-panel');");
    expect(main).toContain(
      "root.classList.toggle('road-tool-open', !!roadPanel && !roadPanel.classList.contains('hidden'));",
    );
    expect(main).toContain(
      "root.classList.toggle('tutorial-visible', !!tutorialEl && !tutorialEl.classList.contains('hidden'));",
    );

    // Every place that opens or closes the Road tool panel also syncs the root class.
    const roadSites = [...main.matchAll(/hud\.setRoadPanel\([^)]*\);/g)];
    expect(roadSites.length).toBeGreaterThanOrEqual(5);
    for (const site of roadSites) {
      const end = (site.index ?? 0) + site[0].length;
      const next = main.slice(end).trimStart();
      expect(next.startsWith('syncRootStateClasses();')).toBe(true);
    }

    // Tutorial resets, startup, the frame update and the Skip button sync the root class too.
    expect(main).toContain('onSkip: () => syncRootStateClasses(),');
    const updateSites = [...main.matchAll(/tutorialPanel\??\.reset\(\);\n\s*tutorialPanel\??\.update\(sim\.state\);/g)];
    expect(updateSites.length).toBe(2);
    for (const site of updateSites) {
      const end = (site.index ?? 0) + site[0].length;
      const nextLine = main.slice(end).split('\n')[1]?.trim() ?? '';
      expect(nextLine).toBe('syncRootStateClasses();');
    }
    const plainUpdates = [...main.matchAll(/tutorialPanel\.update\(sim\.state\);/g)];
    expect(plainUpdates.length).toBe(2);
    for (const site of plainUpdates) {
      const end = (site.index ?? 0) + site[0].length;
      const nextLine = main.slice(end).split('\n')[1]?.trim() ?? '';
      expect(nextLine).toBe('syncRootStateClasses();');
    }
  });

  test('the root class helper follows the hidden state of the tutorial and road panels', () => {
    const start = main.indexOf('function syncRootStateClasses(): void {');
    expect(start).toBeGreaterThanOrEqual(0);
    const open = main.indexOf('{', start);
    let depth = 0;
    let end = open;
    for (; end < main.length; end++) {
      if (main[end] === '{') depth++;
      else if (main[end] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    const body = main.slice(open + 1, end);
    const run = (roadHidden: boolean | null, tutorialHidden: boolean | null): string[] => {
      const classes = new Set<string>();
      const root = {
        classList: {
          toggle(name: string, force?: boolean): boolean {
            const on = force === undefined ? !classes.has(name) : !!force;
            if (on) classes.add(name);
            else classes.delete(name);
            return on;
          },
          contains: (name: string): boolean => classes.has(name),
        },
      };
      const panel = (hidden: boolean | null) =>
        hidden === null ? null : { classList: { contains: (name: string) => name === 'hidden' && hidden } };
      const fakeDocument = {
        documentElement: root,
        getElementById: (id: string) => (id === 'road-panel' ? panel(roadHidden) : null),
        querySelector: (selector: string) => (selector === '.tutorial-panel' ? panel(tutorialHidden) : null),
      };
      new Function('document', `function syncRootStateClasses() {${body}}\nsyncRootStateClasses();`)(fakeDocument);
      return [...classes].sort();
    };

    expect(run(null, null)).toEqual([]);
    expect(run(true, true)).toEqual([]);
    expect(run(false, null)).toEqual(['road-tool-open']);
    expect(run(null, false)).toEqual(['tutorial-visible']);
    expect(run(false, false)).toEqual(['road-tool-open', 'tutorial-visible']);
    expect(run(true, false)).toEqual(['tutorial-visible']);
    expect(run(false, true)).toEqual(['road-tool-open']);
  });

  test('polish.css keeps the tutorial :has() rules and adds tutorial-visible fallbacks', () => {
    const polish = parseCss(polishCss);
    // The :has() rules stay in place.
    expect(pick(polish.rules, '#ui:has(.tutorial-panel:not(.hidden)) #help')?.body).toBe('display: none;');
    expect(pick(polish.rules, ':root.ui-compact #ui:has(.tutorial-panel:not(.hidden)) #left-column')?.body).toBe(
      'max-height: calc(100vh - 340px);',
    );
    expect(pick(polish.rules, '#ui:has(.tutorial-panel:not(.hidden)) #chains-panel')?.body).toBe('display: none;');

    // Class fallbacks mirror the same three rules for Firefox 114-120.
    expect(pick(polish.rules, ':root.tutorial-visible #ui #help')?.body).toBe('display: none;');
    expect(pick(polish.rules, ':root.ui-compact.tutorial-visible #ui #left-column')?.body).toBe(
      'max-height: calc(100vh - 340px);',
    );
    expect(pick(polish.rules, ':root.tutorial-visible #ui #chains-panel')?.body).toBe('display: none;');

    // Fallbacks must be separate rules: a selector list that contains :has() is dropped as
    // a whole on Firefox 114-120, so a fallback never shares a rule with :has().
    for (const rule of polish.rules) {
      if (rule.selector.includes('tutorial-visible')) expect(rule.selector).not.toContain(':has(');
      if (rule.selector.includes(':has(')) expect(rule.selector).not.toContain('tutorial-visible');
    }
    expect(polish.rules.filter((rule) => rule.selector.includes('tutorial-visible')).length).toBe(3);
  });

  test('style.css keeps the road-tool :has() rules and adds road-tool-open fallbacks in the same media queries', () => {
    const style = parseCss(styleCss);

    const media1000 = style.media.find((block) => block.query === '@media (max-height: 1000px)');
    expect(media1000).toBeDefined();
    expect(pick(media1000!.rules, '#left-column:has(#road-panel:not(.hidden)) ~ #help')?.body).toBe('display: none;');
    expect(pick(media1000!.rules, ':root.road-tool-open #left-column ~ #help')?.body).toBe('display: none;');

    const media690 = style.media.find((block) => block.query === '@media (max-height: 690px)');
    expect(media690).toBeDefined();
    expect(pick(media690!.rules, '#left-column:has(#road-panel:not(.hidden)) #chains-panel')?.body).toBe('display: none;');
    expect(pick(media690!.rules, ':root.road-tool-open #left-column #chains-panel')?.body).toBe('display: none;');

    // The original :has() text stays and the fallbacks are separate rules, not a selector list.
    expect(styleCss).toContain('#left-column:has(#road-panel:not(.hidden)) ~ #help');
    expect(styleCss).toContain('#left-column:has(#road-panel:not(.hidden)) #chains-panel');
    for (const block of style.media) {
      for (const rule of block.rules) {
        if (rule.selector.includes('road-tool-open')) expect(rule.selector).not.toContain(':has(');
        if (rule.selector.includes(':has(')) expect(rule.selector).not.toContain('road-tool-open');
      }
    }
    const fallbacks = style.media.flatMap((block) => block.rules).filter((rule) => rule.selector.includes('road-tool-open'));
    expect(fallbacks.length).toBe(2);
  });
});
