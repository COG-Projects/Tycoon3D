import { describe, expect, test } from 'bun:test';
import type { Action, SimEvent, SimModule } from '../../src/contracts/sim';
import type { SaveMigration } from '../../src/contracts/save';
import type { DataPack } from '../../src/contracts/data';
import type { RenderLayer } from '../../src/render/contracts';
import type { UiPanel } from '../../src/ui/contracts';
import type { AudioCue } from '../../src/audio/contracts';

describe('module contracts', () => {
  test('sim module, event and action shapes', () => {
    const event: SimEvent<{ amount: number }> = { type: 'deliveryPaid', tick: 10, payload: { amount: 5 } };
    const action: Action<{ vehicleId: string }> = { type: 'buyVehicle', payload: { vehicleId: 'v1' } };
    const module: SimModule = { id: 'test', tick: (ctx) => ctx.emit(event) };
    expect(module.id).toBe('test');
    expect(action.type).toBe('buyVehicle');
    expect(event.payload?.amount).toBe(5);
  });

  test('save, data and layer contracts', () => {
    const migration: SaveMigration = { from: 6, to: 7, migrate: (data) => data };
    const pack: DataPack = { id: 'base', version: 1, data: {} };
    const layer: RenderLayer = { id: 'terrain', order: 1 };
    const panel: UiPanel = { id: 'hud' };
    const cue: AudioCue = { id: 'uiClick' };
    expect(migration.to).toBe(7);
    expect(pack.id).toBe('base');
    expect(layer.id).toBe('terrain');
    expect(panel.id).toBe('hud');
    expect(cue.id).toBe('uiClick');
  });
});
