import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// QA-049 sim purity boundary guard.
//
// Scans every TypeScript file under src/sim and fails when a simulation file imports
// Three.js or any render, UI, audio or app module, or uses browser DOM globals.
// The simulation stays plain TypeScript so it can run headless, in tests and in workers.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SIM_DIR = path.join(ROOT, 'src', 'sim');
const FORBIDDEN_AREAS = new Set(['render', 'ui', 'audio', 'app']);
const DOM_GLOBALS = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'DOMParser',
  'WebSocket',
  'EventSource',
  'XMLHttpRequest',
  'getComputedStyle',
  'matchMedia',
] as const;
// The only allowed browser storage access is the guarded optional unlock-store adapter.
const ALLOWED_STORAGE_FILES = new Set(['src/sim/save/vehicleUnlocks.ts']);

function walkTypeScriptFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkTypeScriptFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

// Remove comments while keeping string literals so import specifiers can be read.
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
    } else if (state === 'single' || state === 'double' || state === 'template') {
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

// Remove comments and string/template contents before scanning for DOM globals.
function stripCommentsAndStrings(source: string): string {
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
      } else if (ch === "'") {
        state = 'single';
        out += ' ';
        i += 1;
      } else if (ch === '"') {
        state = 'double';
        out += ' ';
        i += 1;
      } else if (ch === '`') {
        state = 'template';
        out += ' ';
        i += 1;
      } else {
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
        out += '  ';
        i += 2;
      } else if (ch === quote) {
        state = 'code';
        out += ' ';
        i += 1;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
    }
  }
  return out;
}

function importSpecifiers(source: string): string[] {
  const code = stripComments(source);
  const specs: string[] = [];
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

function findBoundaryViolations(relFile: string, source: string): string[] {
  const violations: string[] = [];
  const filePath = path.join(ROOT, relFile);

  for (const spec of importSpecifiers(source)) {
    if (spec === 'three' || spec.startsWith('three/')) {
      violations.push(`${relFile}: imports Three.js module '${spec}'.`);
      continue;
    }
    if (spec.startsWith('.') || spec.startsWith('/')) {
      const resolved = spec.startsWith('.')
        ? path.resolve(path.dirname(filePath), spec)
        : path.resolve(ROOT, `.${spec}`);
      const fromSrc = path.relative(path.join(ROOT, 'src'), resolved).replace(/\\/g, '/');
      const area = fromSrc.split('/')[0];
      if (FORBIDDEN_AREAS.has(area)) {
        violations.push(`${relFile}: imports '${spec}' from forbidden area src/${area}/.`);
      }
    }
  }

  const code = stripCommentsAndStrings(source);
  const lines = code.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    for (const token of DOM_GLOBALS) {
      if (!new RegExp(`\\b${token}\\b`).test(line)) continue;
      if (
        (token === 'localStorage' || token === 'sessionStorage') &&
        ALLOWED_STORAGE_FILES.has(relFile)
      ) {
        continue;
      }
      violations.push(`${relFile}:${index + 1}: uses DOM global '${token}'.`);
    }
    const htmlElement = /\bHTML[A-Za-z]*Element\b/.exec(line);
    if (htmlElement) {
      violations.push(`${relFile}:${index + 1}: uses DOM global '${htmlElement[0]}'.`);
    }
  }
  return violations;
}

describe('QA-049 sim purity boundary', () => {
  test('every src/sim file avoids Three.js, render, UI, audio, app and DOM globals', () => {
    const files = walkTypeScriptFiles(SIM_DIR).sort();
    expect(files.length).toBeGreaterThan(100);
    const violations = files.flatMap((file) => {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      return findBoundaryViolations(rel, readFileSync(file, 'utf8'));
    });
    expect(violations).toEqual([]);
  });

  test('the boundary scanner rejects forbidden imports and globals and accepts clean code', () => {
    expect(
      findBoundaryViolations('src/sim/fake.ts', "import * as THREE from 'three';\n"),
    ).toEqual([expect.stringContaining("Three.js module 'three'")]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', "import { Renderer } from '../render/renderer';\n"),
    ).toEqual([expect.stringContaining('forbidden area src/render/')]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', "import { installAudio } from '../audio/installAudio';\n"),
    ).toEqual([expect.stringContaining('forbidden area src/audio/')]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', "import { wireSim } from '../app/wiring/sim';\n"),
    ).toEqual([expect.stringContaining('forbidden area src/app/')]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', "export const width = window.innerWidth;\n"),
    ).toEqual([expect.stringContaining("DOM global 'window'")]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', "const canvas = document.createElement('canvas');\n"),
    ).toEqual([expect.stringContaining("DOM global 'document'")]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', 'const size = matchMedia("(min-width: 1px)");\n'),
    ).toEqual([expect.stringContaining("DOM global 'matchMedia'")]);
    expect(
      findBoundaryViolations('src/sim/fake.ts', 'export const saved = globalThis.localStorage;\n'),
    ).toEqual([expect.stringContaining("DOM global 'localStorage'")]);
    expect(
      findBoundaryViolations(
        'src/sim/save/vehicleUnlocks.ts',
        'export const saved = (globalThis as { localStorage?: unknown }).localStorage;\n',
      ),
    ).toEqual([]);
    expect(
      findBoundaryViolations(
        'src/sim/fake.ts',
        [
          "// window and document are comments, not code.",
          "import type { GameState } from '../types';",
          "import { SETTINGS } from '../../data/settings';",
          "export const label = 'document window';",
          'export const ok: GameState = SETTINGS as never;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });
});
