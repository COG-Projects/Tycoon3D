import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { getCargoType } from '../../src/data/cargoTypes';
import { TRUCK_TYPES, getTruckType } from '../../src/data/truckTypes';
import {
  DEFAULT_LIVERY_ID,
  LIVERIES,
  createCompanyLivery,
  createCustomLivery,
  getTruckLiveryColors,
} from '../../src/data/vehicles/liveries';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { Renderer } from '../../src/render/renderer';
import {
  createTruckMesh,
  getLiveryKey,
  getTruckMeshColors,
  readCompanyLivery,
} from '../../src/render/truck';
import { validateGameState } from '../../src/sim/save/validate';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 12345;

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
}

function installWindowStub(): () => void {
  const previous = (globalThis as { window?: unknown }).window;
  const stub: WindowStub = {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    addEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = stub;
  return () => {
    (globalThis as { window?: unknown }).window = previous;
  };
}

function makeFakeWebgl(): { renders: number; setPixelRatio: () => void; setSize: () => void; render: () => void } {
  const fake = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders++;
    },
  };
  return fake;
}

function meshColors(group: THREE.Group): { cab: number; box: number } {
  const cab = group.getObjectByName('cab');
  const cargo = group.getObjectByName('cargo');
  if (!(cab instanceof THREE.Mesh) || !(cargo instanceof THREE.Mesh)) {
    throw new Error('Truck mesh is missing its cab or cargo box.');
  }
  return {
    cab: (cab.material as THREE.MeshLambertMaterial).color.getHex(),
    box: (cargo.material as THREE.MeshLambertMaterial).color.getHex(),
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeLand(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free land tile found.');
}

describe('VEH-013 live Stage 1 vehicles, stats and liveries', () => {
  test('live roster exposes all 12 Stage 1 trucks with small_truck first and unchanged fields', () => {
    expect(STAGE1_VEHICLE_TYPES.length).toBe(12);
    expect(TRUCK_TYPES.length).toBe(STAGE1_VEHICLE_TYPES.length);
    expect(TRUCK_TYPES.map((t) => t.id)).toEqual(STAGE1_VEHICLE_TYPES.map((t) => t.id));
    expect(TRUCK_TYPES[0].id).toBe('small_truck');
    expect(new Set(TRUCK_TYPES.map((t) => t.id)).size).toBe(12);

    const liveKeys = [
      'boxColor',
      'cabColor',
      'capacity',
      'description',
      'id',
      'name',
      'purchaseCost',
      'runningCostPerDay',
      'speedTilesPerSec',
    ];
    for (let i = 0; i < STAGE1_VEHICLE_TYPES.length; i++) {
      const registry = STAGE1_VEHICLE_TYPES[i];
      const live = TRUCK_TYPES[i];
      expect(Object.keys(live).sort()).toEqual(liveKeys);
      expect(live.id).toBe(registry.id);
      expect(live.name).toBe(registry.name);
      expect(live.description).toBe(registry.description);
      expect(live.purchaseCost).toBe(registry.purchaseCost);
      expect(live.runningCostPerDay).toBe(registry.runningCostPerDay);
      expect(live.speedTilesPerSec).toBe(registry.speedTilesPerSec);
      expect(live.capacity).toBe(registry.capacity);
      expect(live.cabColor).toBe(registry.cabColor);
      expect(live.boxColor).toBe(registry.boxColor);
      expect(getTruckType(live.id)).toBe(live);
      expect(JSON.parse(JSON.stringify(live))).toEqual(live);
    }

    // The starter keeps its exact fields so existing saves and getTruckType calls keep working.
    expect(TRUCK_TYPES[0]).toEqual({
      id: 'small_truck',
      name: 'Small Truck',
      description: 'A cheap, sturdy truck for short routes.',
      purchaseCost: 3_000,
      runningCostPerDay: 2,
      speedTilesPerSec: 2.2,
      capacity: 10,
      cabColor: 0xd6493a,
      boxColor: 0xf1ede2,
    });
    expect(() => getTruckType('spaceship')).toThrow('Unknown truck type: spaceship');

    // The live game can buy a non-starter Stage 1 truck and the v8 save validator accepts every type.
    const sim = Simulation.newGame(SEED);
    const tile = findFreeLand(sim);
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    const cashBefore = sim.state.money;
    expect(sim.buyTruck(tile.x, tile.y, 'box_truck').ok).toBe(true);
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck was not bought.');
    expect(truck.typeId).toBe('box_truck');
    expect(sim.state.money).toBe(cashBefore - getTruckType('box_truck').purchaseCost);
    for (const type of TRUCK_TYPES) {
      truck.typeId = type.id;
      const saved = validateGameState(JSON.parse(JSON.stringify(sim.state)));
      expect(saved).not.toBeNull();
      expect(saved?.truck?.typeId).toBe(type.id);
    }
  });

  test('truck mesh uses accepted livery colors instead of raw type colors', () => {
    const defaultLivery = createCompanyLivery();
    expect(defaultLivery.liveryId).toBe(DEFAULT_LIVERY_ID);
    expect(DEFAULT_LIVERY_ID).toBe('company_red');

    const box = getTruckType('box_truck');
    const defaultMesh = createTruckMesh(box);
    expect(defaultMesh.name).toBe('truck');
    expect(defaultMesh.getObjectByName('cab')?.name).toBe('cab');
    expect(defaultMesh.getObjectByName('cargo')?.name).toBe('cargo');
    // No saved livery uses company_red, not the box_truck type colors.
    expect(meshColors(defaultMesh)).toEqual({
      cab: defaultLivery.primaryColor,
      box: defaultLivery.secondaryColor,
    });
    expect(meshColors(defaultMesh)).toEqual({ cab: 0xd6493a, box: 0xf1ede2 });
    expect(meshColors(defaultMesh).cab).not.toBe(box.cabColor);
    expect(meshColors(defaultMesh).box).not.toBe(box.boxColor);

    const liveLiveries = [
      createCompanyLivery('ocean_blue'),
      createCompanyLivery('cb_orange_blue'),
      createCustomLivery(0x112233, 0x445566, 'split'),
    ];
    for (const live of TRUCK_TYPES) {
      const registry = STAGE1_VEHICLE_TYPES.find((t) => t.id === live.id);
      if (!registry) throw new Error(`Missing registry type for ${live.id}`);
      for (const livery of liveLiveries) {
        // The mesh uses the same accepted colors as the registry livery helper.
        expect(getTruckMeshColors(live, livery)).toEqual(getTruckLiveryColors(livery, registry));
        const mesh = createTruckMesh(live, livery);
        expect(meshColors(mesh)).toEqual({
          cab: livery.primaryColor,
          box: livery.secondaryColor,
        });
      }
    }

    // Every accepted palette colors the live truck.
    for (const palette of LIVERIES) {
      const livery = createCompanyLivery(palette.id);
      expect(meshColors(createTruckMesh(box, livery))).toEqual({
        cab: palette.primaryColor,
        box: palette.secondaryColor,
      });
    }

    // A type that is not in the Stage 1 registry still uses the company livery colors.
    const synthetic = { ...box, id: 'synthetic_truck_test' };
    const syntheticLivery = createCustomLivery(0x0a0b0c, 0x0d0e0f, 'solid');
    expect(getTruckMeshColors(synthetic, syntheticLivery)).toEqual({
      cabColor: 0x0a0b0c,
      boxColor: 0x0d0e0f,
      pattern: 'solid',
    });
    expect(meshColors(createTruckMesh(synthetic, syntheticLivery))).toEqual({
      cab: 0x0a0b0c,
      box: 0x0d0e0f,
    });
  });

  test('saved company livery is read from the v8 GameState and falls back to company_red', () => {
    const sim = Simulation.newGame(SEED);
    expect(readCompanyLivery(sim.state).liveryId).toBe(DEFAULT_LIVERY_ID);

    const company = sim.state.company as unknown as { livery?: unknown };
    const blue = createCompanyLivery('ocean_blue');
    company.livery = blue;
    expect(readCompanyLivery(sim.state)).toEqual(blue);
    expect(getLiveryKey(blue)).not.toBe(getLiveryKey(createCompanyLivery()));
    expect(getLiveryKey(createCompanyLivery('ocean_blue'))).toBe(getLiveryKey(blue));

    const custom = createCustomLivery(0x102030, 0xf0e0d0, 'band');
    company.livery = custom;
    expect(readCompanyLivery(sim.state)).toEqual(custom);
    expect(getLiveryKey(custom)).not.toBe(getLiveryKey(blue));
    expect(getLiveryKey({ ...custom, pattern: 'solid' })).not.toBe(getLiveryKey(custom));

    // Invalid or missing saved livery data uses the default livery.
    company.livery = { ...blue, primaryColor: 0xffffff };
    expect(readCompanyLivery(sim.state)).toEqual(createCompanyLivery());
    company.livery = 'ocean_blue';
    expect(readCompanyLivery(sim.state)).toEqual(createCompanyLivery());
    company.livery = undefined;
    expect(readCompanyLivery(sim.state)).toEqual(createCompanyLivery());
  });

  test('renderer rebuilds the truck mesh when the truck type or saved company livery changes', () => {
    const restoreWindow = installWindowStub();
    try {
      const sim = Simulation.newGame(SEED);
      const tile = findFreeLand(sim);
      expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
      expect(sim.buyTruck(tile.x, tile.y, 'box_truck').ok).toBe(true);
      const truck = sim.state.truck;
      if (!truck) throw new Error('Truck was not bought.');
      const company = sim.state.company as unknown as { livery?: unknown };

      const fakeWebgl = makeFakeWebgl();
      const renderer = new Renderer(
        {} as HTMLCanvasElement,
        fakeWebgl as unknown as THREE.WebGLRenderer,
      );
      renderer.rebuildWorld(sim);
      renderer.sync(sim, 10);
      const first = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(first).toBeDefined();
      if (!first) return;
      expect(first.parent).not.toBeNull();
      // Default company_red livery, not box_truck type colors (0xc76b2e / 0xf3ead8).
      expect(meshColors(first)).toEqual({ cab: 0xd6493a, box: 0xf1ede2 });

      // A saved company livery change rebuilds the truck mesh with the new colors.
      let disposed = false;
      const firstCab = first.getObjectByName('cab') as THREE.Mesh;
      firstCab.geometry.addEventListener('dispose', () => {
        disposed = true;
      });
      const blue = createCompanyLivery('ocean_blue');
      company.livery = blue;
      renderer.sync(sim, 11);
      const second = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(second).toBeDefined();
      if (!second) return;
      expect(second).not.toBe(first);
      expect(disposed).toBe(true);
      expect(first.parent).toBeNull();
      expect(meshColors(second)).toEqual({ cab: 0x2f6fb0, box: 0xf2f5f8 });

      // A custom livery also recolors the live truck.
      company.livery = createCustomLivery(0x112233, 0x445566, 'band');
      renderer.sync(sim, 12);
      const third = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(third).toBeDefined();
      if (!third) return;
      expect(third).not.toBe(second);
      expect(meshColors(third)).toEqual({ cab: 0x112233, box: 0x445566 });

      // Invalid saved livery data falls back to company_red.
      company.livery = {
        liveryId: 'ocean_blue',
        primaryColor: 0xffffff,
        secondaryColor: 0x000000,
        pattern: 'solid',
        colorBlindSafe: false,
      };
      renderer.sync(sim, 13);
      const fourth = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(fourth).toBeDefined();
      if (!fourth) return;
      expect(fourth).not.toBe(third);
      expect(meshColors(fourth)).toEqual({ cab: 0xd6493a, box: 0xf1ede2 });

      // Cargo repaint uses the cargo type color; an empty box falls back to the livery box color.
      truck.cargo = { typeId: 'grain', amount: 4 };
      renderer.sync(sim, 14);
      const cargo = fourth.getObjectByName('cargo') as THREE.Mesh;
      expect((cargo.material as THREE.MeshLambertMaterial).color.getHex()).toBe(getCargoType('grain').color);
      expect((cargo.material as THREE.MeshLambertMaterial).color.getHex()).not.toBe(0xf1ede2);
      truck.cargo = null;
      renderer.sync(sim, 15);
      expect(meshColors(fourth).box).toBe(0xf1ede2);
      expect(meshColors(fourth).box).not.toBe(getTruckType('box_truck').boxColor);

      // A truck type change rebuilds the mesh and keeps livery colors, not the new type colors.
      truck.typeId = 'city_van';
      renderer.sync(sim, 16);
      const fifth = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(fifth).toBeDefined();
      if (!fifth) return;
      expect(fifth).not.toBe(fourth);
      expect(meshColors(fifth)).toEqual({ cab: 0xd6493a, box: 0xf1ede2 });
      expect(meshColors(fifth).cab).not.toBe(getTruckType('city_van').cabColor);
      expect(meshColors(fifth).box).not.toBe(getTruckType('city_van').boxColor);

      // The saved v8 GameState keeps the company livery through validation and JSON round-trip.
      company.livery = blue;
      const saved = validateGameState(JSON.parse(JSON.stringify(sim.state)));
      expect(saved).not.toBeNull();
      if (!saved) return;
      expect(readCompanyLivery(saved)).toEqual(blue);
      expect(saved.truck?.typeId).toBe('city_van');
      // The mesh still shows the last synced livery until the next sync.
      expect(meshColors(fifth)).toEqual({ cab: 0xd6493a, box: 0xf1ede2 });

      // The next sync picks up the saved blue livery and rebuilds once more.
      renderer.sync(sim, 17);
      const sixth = renderer.scene.getObjectByName('truck') as THREE.Group | undefined;
      expect(sixth).toBeDefined();
      if (!sixth) return;
      expect(sixth).not.toBe(fifth);
      expect(meshColors(sixth)).toEqual({ cab: 0x2f6fb0, box: 0xf2f5f8 });

      // A matching livery key leaves the mesh in place (no needless rebuild).
      renderer.sync(sim, 18);
      expect(renderer.scene.getObjectByName('truck')).toBe(sixth);
      renderer.render();
      expect(fakeWebgl.renders).toBe(1);
    } finally {
      restoreWindow();
    }
  });
});
