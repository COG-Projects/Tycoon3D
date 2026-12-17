import { describe, expect, test } from 'bun:test';
import {
  audioCues,
  dataPacks,
  registries,
  renderLayers,
  saveMigrations,
  simModules,
  uiPanels,
} from '../../src/app/registries';

describe('app registries', () => {
  test('exports generated lists', () => {
    expect(Array.isArray(simModules)).toBe(true);
    expect(Array.isArray(renderLayers)).toBe(true);
    expect(Array.isArray(uiPanels)).toBe(true);
    expect(Array.isArray(audioCues)).toBe(true);
    expect(Array.isArray(dataPacks)).toBe(true);
    expect(Array.isArray(saveMigrations)).toBe(true);
    expect(registries.sim).toBe(simModules);
    expect(registries.render).toBe(renderLayers);
    expect(registries.ui).toBe(uiPanels);
    expect(registries.audio).toBe(audioCues);
    expect(registries.data).toBe(dataPacks);
    expect(registries.save).toBe(saveMigrations);
  });
});
