import { expect, test, type Page } from '@playwright/test';
import { IS_PLAYWRIGHT_RUN } from './playwright-run';
import type { TestHooks, TestLoopPlan, TestSnapshot } from '../../src/app/testHooks';

// QA-058 browser E2E: play the live gameplay loop through the app action seam,
// watch the HUD earn money, save to a manual slot, reload the page, load the
// slot and confirm the state resumes and keeps ticking.

const BENIGN_CONSOLE_ERRORS: readonly RegExp[] = [];

function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (BENIGN_CONSOLE_ERRORS.some((pattern) => pattern.test(text))) return;
    errors.push(`console error: ${text}`);
  });
  return errors;
}

function hooks(page: Page): Promise<TestHooks | null> {
  return page.evaluate(() => {
    const value = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
    return value ?? null;
  });
}

async function getSnapshot(page: Page): Promise<TestSnapshot> {
  return page.evaluate(() => {
    const value = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
    if (!value) throw new Error('E2E test hooks are not installed.');
    return value.snapshot();
  });
}

async function runHook<K extends keyof TestHooks>(
  page: Page,
  name: K,
  ...args: TestHooks[K] extends (...rest: infer A) => unknown ? A : never
): Promise<ReturnType<TestHooks[K]>> {
  return page.evaluate(
    ({ method, params }) => {
      const value = (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E;
      if (!value) throw new Error('E2E test hooks are not installed.');
      const fn = value[method] as (...rest: unknown[]) => unknown;
      return fn.apply(value, params) as ReturnType<TestHooks[K]>;
    },
    { method: name, params: args as unknown[] },
  );
}

if (IS_PLAYWRIGHT_RUN) {
  test('plays the live gameplay loop, earns revenue, saves to a slot, reloads and resumes', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors = watchPageErrors(page);
    await page.goto('/?e2e=1');

    // Hooks exist only in explicit dev + webdriver test mode.
    await expect.poll(async () => (await hooks(page)) !== null).toBe(true);

    // Start a new game from the real main menu.
    await expect(page.locator('#menu-new-game')).toBeVisible();
    await page.locator('#menu-new-game').click();
    const skipGuide = page.locator('#onboarding-skip');
    if (await skipGuide.isVisible().catch(() => false)) await skipGuide.click();
    await expect(page.locator('#main-menu')).toBeHidden();
    await expect(page.locator('#money')).toContainText('$');

    // Pause while building so the setup stays deterministic.
    await page.locator('#speed-controls [data-speed="0"]').click();
    await expect(page.locator('#speed-controls [data-speed="0"]')).toHaveAttribute('aria-pressed', 'true');
    expect((await getSnapshot(page)).speed).toBe(0);

    // Plan the shortest producer-to-buyer route on the fresh map.
    const plan: TestLoopPlan = await runHook(page, 'planLoop');
    expect(plan.road.length).toBeGreaterThan(0);

    // Build two truck stops, a road segment, a depot; buy a truck; set orders.
    expect(await runHook(page, 'buildStation', plan.producer.stationTile.x, plan.producer.stationTile.y, plan.producer.orientation)).toEqual({ ok: true });
    expect(await runHook(page, 'buildStation', plan.buyer.stationTile.x, plan.buyer.stationTile.y, plan.buyer.orientation)).toEqual({ ok: true });
    for (const tile of plan.road) {
      expect(await runHook(page, 'buildRoadTile', tile.x, tile.y)).toEqual({ ok: true });
    }
    expect(await runHook(page, 'buildDepot', plan.depotTile.x, plan.depotTile.y, plan.depotOrientation)).toEqual({ ok: true });
    expect(await runHook(page, 'buyTruck', plan.depotTile.x, plan.depotTile.y)).toEqual({ ok: true });
    expect(await runHook(page, 'addOrder', plan.producer.stationTile.x, plan.producer.stationTile.y)).toEqual({ ok: true });
    expect(await runHook(page, 'addOrder', plan.buyer.stationTile.x, plan.buyer.stationTile.y)).toEqual({ ok: true });

    const built = await getSnapshot(page);
    const moneyHudBefore = (await page.locator('#money').textContent()) ?? '';
    expect(built.roads).toBe(plan.road.length);
    expect(built.stations).toHaveLength(2);
    expect(built.depots).toHaveLength(1);
    expect(built.truck).not.toBeNull();
    expect(built.truck!.orderCount).toBe(2);
    expect(built.routes).toBeGreaterThanOrEqual(1);
    expect(built.vehicles).toBeGreaterThanOrEqual(1);

    // Change the simulation speed through the real top bar control.
    const moneyBeforeRun = built.money;
    await page.locator('#speed-controls [data-speed="4"]').click();
    await expect(page.locator('#speed-controls [data-speed="4"]')).toHaveAttribute('aria-pressed', 'true');
    expect((await getSnapshot(page)).speed).toBe(4);

    // Wait for the truck to carry cargo and get paid: revenue and cash rise.
    // 45 s covers a slow CI runner at 4x speed (the old 30 s limit flaked).
    await expect.poll(async () => (await getSnapshot(page)).deliveryIncome, { timeout: 45_000 }).toBeGreaterThan(0);
    const earned = await getSnapshot(page);
    expect(earned.money).toBeGreaterThan(moneyBeforeRun);
    expect(earned.ledgerEntries).toBeGreaterThan(0);
    expect(earned.truck!.incomeTotal).toBeGreaterThan(0);
    await expect(page.locator('#money')).not.toHaveText(moneyHudBefore);

    // Pause and save to manual slot 1 through the real slot save path.
    await page.locator('#speed-controls [data-speed="0"]').click();
    expect(await runHook(page, 'saveSlot', 1)).toEqual({ ok: true });
    const slotStored = await page.evaluate(() => localStorage.getItem('tycoon3d.save.slot.1') !== null);
    expect(slotStored).toBe(true);
    const saved = await getSnapshot(page);
    const savedTicks = saved.totalTicks;

    // Reload the page: the app boots fresh at the main menu.
    await page.reload();
    await expect.poll(async () => (await hooks(page)) !== null).toBe(true);
    await expect(page.locator('#main-menu')).toBeVisible();
    const fresh = await getSnapshot(page);
    expect(fresh.roads).toBe(0);
    expect(fresh.truck).toBeNull();

    // Load slot 1 through the same validated load path the UI uses.
    expect(await runHook(page, 'loadSlot', 1)).toEqual({ ok: true });
    await expect(page.locator('#main-menu')).toBeHidden();
    await expect(page.locator('#top-bar')).toBeVisible();

    const resumed = await getSnapshot(page);
    expect(resumed.roads).toBe(saved.roads);
    expect(resumed.stations).toEqual(saved.stations);
    expect(resumed.depots).toEqual(saved.depots);
    expect(resumed.routes).toBe(saved.routes);
    expect(resumed.vehicles).toBe(saved.vehicles);
    expect(resumed.truck).not.toBeNull();
    expect(resumed.truck!.orderCount).toBe(saved.truck!.orderCount);
    // Loading restarts the simulation, so the truck can move one or two tiles
    // before this snapshot is read. Require it to stay near the saved tile
    // (the old exact tile equality flaked when the truck moved one tile).
    const tileDrift = Math.max(
      Math.abs(resumed.truck!.tile.x - saved.truck!.tile.x),
      Math.abs(resumed.truck!.tile.y - saved.truck!.tile.y),
    );
    expect(tileDrift).toBeLessThanOrEqual(2);
    expect(resumed.truck!.trips).toBeGreaterThanOrEqual(saved.truck!.trips);
    expect(resumed.truck!.incomeTotal).toBeGreaterThanOrEqual(saved.truck!.incomeTotal);
    expect(resumed.ledgerEntries).toBeGreaterThanOrEqual(saved.ledgerEntries);
    expect(resumed.deliveryIncome).toBeGreaterThanOrEqual(saved.deliveryIncome);
    expect(resumed.deliveryIncome).toBeGreaterThan(0);
    expect(Math.abs(resumed.money - saved.money)).toBeLessThanOrEqual(500);
    expect(resumed.totalTicks).toBeGreaterThanOrEqual(savedTicks);

    // Loading starts the simulation again: the game clock advances.
    await expect
      .poll(async () => (await getSnapshot(page)).totalTicks, { timeout: 10_000 })
      .toBeGreaterThan(resumed.totalTicks);
    expect(errors).toEqual([]);
  });
}
