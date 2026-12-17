import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))];
  if (matches.length === 0) throw new Error(`Missing CSS rule for ${selector}`);
  // A selector can appear in a shared rule and in its own rule; join both bodies.
  return matches.map((match) => match[1]).join('\n');
}

describe('UI-015 sound panel styling', () => {
  test('mix preset select and ambience row share the sound-row layout and readable controls', () => {
    const css = stripComments(read('../../src/audio/audio.css'));

    // Panel keeps its 216px width but never overflows a narrow viewport.
    const panel = ruleBody(css, '#sound-panel');
    expect(panel).toMatch(/width:\s*216px;/);
    expect(panel).toMatch(/max-width:\s*calc\(100vw - 16px\);/);
    expect(panel).toMatch(/box-sizing:\s*border-box;/);
    expect(panel).toMatch(/background:\s*var\(--panel-bg/);
    expect(panel).toMatch(/border:\s*1px solid var\(--panel-border/);
    expect(panel).toMatch(/color:\s*var\(--text/);

    // Rows and headers match the existing Music and Effects rows.
    const row = ruleBody(css, '#sound-panel .sound-row');
    expect(row).toMatch(/display:\s*block;/);
    expect(row).toMatch(/min-width:\s*0;/);
    expect(row).toMatch(/margin-bottom:\s*10px;/);
    const head = ruleBody(css, '#sound-panel .sound-row-head');
    expect(head).toMatch(/display:\s*flex;/);
    expect(head).toMatch(/justify-content:\s*space-between;/);
    expect(head).toMatch(/align-items:\s*baseline;/);
    expect(head).toMatch(/gap:\s*8px;/);
    expect(head).toMatch(/margin-bottom:\s*4px;/);

    // Select and range inputs fill the row without overflowing it.
    const shared = ruleBody(
      css,
      "#sound-panel .sound-row select,\n#sound-panel .sound-row input[type='range']",
    );
    expect(shared).toMatch(/display:\s*block;/);
    expect(shared).toMatch(/width:\s*100%;/);
    expect(shared).toMatch(/max-width:\s*100%;/);
    expect(shared).toMatch(/min-width:\s*0;/);
    expect(shared).toMatch(/box-sizing:\s*border-box;/);
    expect(shared).toMatch(/margin:\s*0;/);

    // Mix preset select is readable and uses the panel variables.
    const select = ruleBody(css, '#sound-panel .sound-row select');
    expect(select).toMatch(/padding:\s*5px 8px;/);
    expect(select).toMatch(/border:\s*1px solid var\(--panel-border/);
    expect(select).toMatch(/border-radius:\s*6px;/);
    expect(select).toMatch(/background:\s*var\(--panel-bg/);
    expect(select).toMatch(/color:\s*var\(--text/);
    expect(select).toMatch(/font:\s*inherit;/);
    expect(select).toMatch(/font-size:\s*12px;/);
    expect(select).toMatch(/cursor:\s*pointer;/);
    expect(ruleBody(css, '#sound-panel .sound-row select:hover')).toMatch(
      /border-color:\s*var\(--accent/,
    );

    // Both the select and the ambience range row show a visible focus outline.
    const focus = ruleBody(
      css,
      "#sound-panel .sound-row select:focus-visible,\n#sound-panel .sound-row input[type='range']:focus-visible",
    );
    expect(focus).toMatch(/outline:\s*2px solid var\(--accent/);
    expect(focus).toMatch(/outline-offset:\s*2px;/);

    // Range slider (Music, Effects and the ambience row) is readable.
    const range = ruleBody(css, "#sound-panel .sound-row input[type='range']");
    expect(range).toMatch(/height:\s*20px;/);
    expect(range).toMatch(/accent-color:\s*var\(--accent/);
    expect(range).toMatch(/cursor:\s*pointer;/);
    expect(ruleBody(css, "#sound-panel .sound-row input[type='range']:focus-visible")).toMatch(
      /border-radius:\s*4px;/,
    );

    // Existing value and note styles still use the panel variables.
    expect(ruleBody(css, '#sound-panel .sound-value')).toMatch(/color:\s*var\(--muted/);
    expect(ruleBody(css, '#sound-panel .sound-note')).toMatch(/color:\s*var\(--muted/);

    // Braces stay balanced.
    expect((css.match(/\{/g) ?? []).length).toBe((css.match(/\}/g) ?? []).length);
  });

  test('installAudio builds the sound rows with the shared sound-row classes', () => {
    const src = stripComments(read('../../src/audio/installAudio.ts'));

    // Music and Effects rows (and the ambience row when added) come from makeRow.
    expect(src).toMatch(/row\.className\s*=\s*'sound-row';/);
    expect(src).toMatch(/head\.className\s*=\s*'sound-row-head';/);
    expect(src).toMatch(/input\.type\s*=\s*'range';/);
    expect(src).toMatch(/const musicRow = makeRow\('Music', 'sound-music'\);/);
    expect(src).toMatch(/const sfxRow = makeRow\('Effects', 'sound-sfx'\);/);

    // Mix preset row uses the same row and header classes as Music and Effects.
    expect(src).toMatch(/presetRow\.className\s*=\s*'sound-row';/);
    expect(src).toMatch(/presetHead\.className\s*=\s*'sound-row-head';/);
    expect(src).toMatch(/presetSelect\.id\s*=\s*'sound-preset';/);
    expect(src).toMatch(/presetRow\.append\(presetHead, presetSelect\);/);
    expect(src).toMatch(/panel\.append\(presetRow\);/);

    // The panel keeps its id and hidden toggle class for the stylesheet.
    expect(src).toMatch(/panel\.id\s*=\s*'sound-panel';/);
    expect(src).toMatch(/panel\.className\s*=\s*'hidden';/);
  });
});
