import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildRegistries, generateRegistries, scanModuleFiles } from '../../scripts/gen-registries';

function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'tycoon3d-registries-'));
  const write = (rel: string, content: string): void => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
  };
  write('src/sim/z.module.ts', 'export default { id: "z" };\n');
  write('src/sim/a.module.ts', 'export default { id: "a" };\n');
  write('src/sim/helper.ts', 'export const helper = 1;\n');
  write('src/sim/save/v7.migration.ts', 'export default { from: 6, to: 7, migrate: (data: unknown) => data };\n');
  write('src/render/layer.module.ts', 'export default { id: "layer" };\n');
  write('src/ui/panel.module.ts', 'export default { id: "panel" };\n');
  write('src/audio/cue.module.ts', 'export default { id: "cue" };\n');
  write('src/data/pack.module.ts', 'export default { id: "pack", data: {} };\n');
  return root;
}

describe('gen-registries', () => {
  test('scans module and migration files in sorted order', () => {
    const root = fixture();
    try {
      expect(scanModuleFiles(root, 'sim')).toEqual(['src/sim/a.module.ts', 'src/sim/z.module.ts']);
      expect(scanModuleFiles(root, 'save')).toEqual(['src/sim/save/v7.migration.ts']);
      expect(scanModuleFiles(root, 'render')).toEqual(['src/render/layer.module.ts']);
      expect(scanModuleFiles(root, 'ui')).toEqual(['src/ui/panel.module.ts']);
      expect(scanModuleFiles(root, 'audio')).toEqual(['src/audio/cue.module.ts']);
      expect(scanModuleFiles(root, 'data')).toEqual(['src/data/pack.module.ts']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('builds deterministic registry files', () => {
    const root = fixture();
    try {
      const registries = buildRegistries(root);
      expect(registries.sim).toContain("import module0 from '../sim/a.module';");
      expect(registries.sim).toContain("import module1 from '../sim/z.module';");
      expect(registries.sim).toContain('export const simModules: SimModule[] = [module0, module1];');
      expect(registries.sim).not.toContain('three');
      expect(registries.save).toContain("import module0 from '../sim/save/v7.migration';");
      expect(registries.save).toContain('export const saveMigrations: SaveMigration[] = [module0];');
      expect(registries.render).toContain('export const renderLayers: RenderLayer[] = [module0];');
      expect(registries.ui).toContain('export const uiPanels: UiPanel[] = [module0];');
      expect(registries.audio).toContain('export const audioCues: AudioCue[] = [module0];');
      expect(registries.data).toContain('export const dataPacks: DataPack[] = [module0];');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects Three.js in a sim module', () => {
    const root = fixture();
    try {
      const file = path.join(root, 'src/sim/bad.module.ts');
      writeFileSync(file, "import * as THREE from 'three';\nexport default { id: 'bad', THREE };\n", 'utf8');
      expect(() => buildRegistries(root)).toThrow('must not import Three.js');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects a side-effect Three.js import in a sim module', () => {
    const root = fixture();
    try {
      writeFileSync(path.join(root, 'src/sim/side.module.ts'), "import 'three';\nexport default { id: 'side' };\n", 'utf8');
      expect(() => buildRegistries(root)).toThrow('must not import Three.js');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects a transitive Three.js import from a sim helper', () => {
    const root = fixture();
    try {
      writeFileSync(
        path.join(root, 'src/sim/helper.ts'),
        "import * as THREE from 'three';\nexport const helper = THREE;\n",
        'utf8',
      );
      writeFileSync(
        path.join(root, 'src/sim/transitive.module.ts'),
        "import { helper } from './helper';\nexport default { id: 'transitive', helper };\n",
        'utf8',
      );
      expect(() => buildRegistries(root)).toThrow('must not import Three.js');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('writes generated files once and is idempotent', () => {
    const root = fixture();
    try {
      const first = generateRegistries(root);
      expect(first).toEqual([
        'src/generated/sim.ts',
        'src/generated/render.ts',
        'src/generated/ui.ts',
        'src/generated/audio.ts',
        'src/generated/data.ts',
        'src/generated/save.ts',
      ]);
      expect(readFileSync(path.join(root, 'src/generated/sim.ts'), 'utf8')).toContain('simModules');
      expect(generateRegistries(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
