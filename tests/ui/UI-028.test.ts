import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('UI-028 main menu refresh', () => {
  const html = read('../../index.html');
  const css = stripComments(read('../../src/style.css'));
  const menu = stripComments(read('../../src/ui/panels/menu.ts'));

  const ruleBody = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matches = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))];
    if (matches.length === 0) throw new Error(`Missing CSS rule for ${selector}`);
    return matches.map((match) => match[1]).join('\n');
  };

  test('main menu markup has a clear header, readable actions and a status line', () => {
    expect(html).toContain('id="menu-main"');
    expect(html).toContain('class="menu-header"');
    expect(html).toContain('class="menu-eyebrow"');
    expect(html).toContain('id="menu-status"');
    expect(html).toContain('role="status"');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Main menu actions"');
    expect(html).toContain('class="menu-footer"');
    expect(html).toContain('Tab moves between actions');
  });

  test('each main action has a label and a hint, and keeps native buttons', () => {
    for (const id of ['menu-resume', 'menu-new-game', 'menu-load-game', 'menu-save-game', 'menu-settings']) {
      expect(html).toMatch(new RegExp(`<button type="button" id="${id}"`));
    }
    const labels = html.match(/class="menu-button-label"/g) ?? [];
    const hints = html.match(/class="menu-button-hint"/g) ?? [];
    expect(labels.length).toBe(5);
    expect(hints.length).toBe(5);
    for (const label of ['Resume', 'New game', 'Load game', 'Save game', 'Settings']) {
      expect(html).toContain(`>${label}</span>`);
    }
  });

  test('styles make the menu readable and keep the card width', () => {
    expect(ruleBody('.menu-card')).toContain('min(460px, calc(100vw - 32px))');
    const button = ruleBody('.menu-button');
    expect(button).toContain('display: flex');
    expect(button).toContain('flex-direction: column');
    expect(button).toContain('min-height: 48px');
    expect(button).toContain('cursor: pointer');
    expect(ruleBody('.menu-button-label')).toContain('font-size: 14.5px');
    expect(ruleBody('.menu-button-hint')).toContain('font-size: 11.5px');
    expect(ruleBody('.menu-eyebrow')).toContain('font-size: 11px');
    expect(ruleBody('.menu-subtitle')).toContain('font-size: 14px');
    expect(ruleBody('.menu-status')).toContain('font-size: 12px');
    expect(ruleBody('.menu-footer')).toContain('font-size: 11.5px');
    expect(css).toContain('.menu-button:focus-visible');
  });

  test('menu controller keeps a non-empty status line and stays keyboard friendly', () => {
    expect(menu).toContain("this.doc.getElementById('menu-status')");
    expect(menu).toContain('private updateMainStatus(): void');
    expect(menu).toContain('No saved games yet. Choose New game to start your company.');
    expect(menu).toContain('Saved games are ready.');
    expect(menu).toContain('Game in progress.');
    expect(menu).toMatch(/setInGame\(active: boolean\): void \{[\s\S]*?this\.updateMainStatus\(\);/);
    // Keyboard handling: Escape and Tab focus trap stay in place.
    expect(menu).toContain("if (event.code === 'Escape')");
    expect(menu).toContain("if (event.code === 'Tab') this.trapFocus(event);");
    expect(menu).toContain('private trapFocus(event: MenuKeyEventLike): void');
    expect(menu).not.toMatch(/onclick=|innerHTML/);
  });
});
