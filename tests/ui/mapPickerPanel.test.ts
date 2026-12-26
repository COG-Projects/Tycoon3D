import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
  type DifficultyLevel,
} from '../../src/data/economy/difficulty';
import {
  FIVE_PLUS_SANDBOX_IDS,
  FIVE_PLUS_SANDBOX_SCENARIOS,
} from '../../src/data/scenarios/five';
import { startLiveScenario } from '../../src/sim/scenarios/live';
import {
  NEW_GAME_DIFFICULTY_CHOICES,
  NEW_GAME_PICKER_DEFAULTS,
  NEW_GAME_SCENARIO_CHOICES,
  NewGamePickerPanel,
  createNewGamePickerPanel,
  getNewGameDifficultyChoice,
  getNewGameScenarioChoice,
  isNewGameDifficulty,
  isNewGameScenarioId,
  sanitizeNewGamePickerOptions,
  validateNewGamePickerOptions,
  type NewGamePickerOptions,
} from '../../src/ui/panels/mapPicker';

// --- Minimal fake DOM (same shape as the other UI panel tests) ---

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  private write(tokens: string[]): void {
    this.el.className = [...new Set(tokens)].join(' ');
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names: string[]): void {
    this.write(this.tokens().filter((name) => !names.includes(name)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

interface FakeEvent {
  type: string;
  target: FakeElement;
  key?: string;
  code?: string;
  shiftKey?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class FakeElement {
  parent: FakeElement | null = null;
  id = '';
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  title = '';
  type = '';
  value = '';
  disabled = false;
  inputMode = '';
  autocomplete = '';
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly attributes = new Map<string, string>();
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  get parentElement(): FakeElement | null {
    return this.parent;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }

  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners = this.listeners.filter(
      (listener) => listener.type !== type || listener.fn !== fn,
    );
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }

  dispatch(type: string, init: { key?: string; code?: string; shiftKey?: boolean } = {}): FakeEvent {
    const event: FakeEvent = {
      type,
      target: this,
      key: init.key,
      code: init.code,
      shiftKey: init.shiftKey,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      if (event.propagationStopped) break;
      node = node.parent;
    }
    return event;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatch('click');
  }

  typeText(value: string): FakeEvent {
    this.value = value;
    return this.dispatch('input');
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function walk(node: FakeElement, out: FakeElement[] = []): FakeElement[] {
  out.push(node);
  for (const child of node.children) walk(child, out);
  return out;
}

function all(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  return walk(root).filter(predicate);
}

function one(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement {
  const found = all(root, predicate)[0];
  if (!found) throw new Error('Expected element not found.');
  return found;
}

function byAction(root: FakeElement, action: string): FakeElement {
  return one(root, (el) => el.dataset.action === action);
}

function byRole(root: FakeElement, role: string): FakeElement {
  return one(root, (el) => el.dataset.role === role);
}

function scenarioButton(root: FakeElement, scenarioId: string): FakeElement {
  return one(
    root,
    (el) => el.dataset.action === 'select-scenario' && el.dataset.scenarioId === scenarioId,
  );
}

function sizeButton(root: FakeElement, mapSize: number): FakeElement {
  return one(
    root,
    (el) => el.dataset.action === 'select-map-size' && el.dataset.mapSize === String(mapSize),
  );
}

function difficultyButton(root: FakeElement, level: string): FakeElement {
  return one(
    root,
    (el) => el.dataset.action === 'select-difficulty' && el.dataset.difficulty === level,
  );
}

function makeRoot(): { el: FakeElement; root: HTMLElement } {
  const el = new FakeDocument().createElement('div');
  return { el, root: el as unknown as HTMLElement };
}

function makePanel(
  callbacks: ConstructorParameters<typeof NewGamePickerPanel>[0] = {},
  seedValue = 777,
  initialOptions?: unknown,
): { el: FakeElement; root: HTMLElement; panel: NewGamePickerPanel } {
  const { el, root } = makeRoot();
  const panel = createNewGamePickerPanel(callbacks, {
    seedSource: () => seedValue,
    ...(initialOptions === undefined ? {} : { initialOptions }),
  });
  panel.mount(root);
  return { el, root, panel };
}

// --- Picker choice data ---

describe('UI-072 New Game picker choices', () => {
  test('scenario choices list sandbox and five scenarios with real goals and numbers', () => {
    expect(NEW_GAME_SCENARIO_CHOICES.map((choice) => choice.scenarioId)).toEqual([
      ...FIVE_PLUS_SANDBOX_IDS,
    ]);
    expect(NEW_GAME_SCENARIO_CHOICES.map((choice) => choice.name)).toEqual(
      FIVE_PLUS_SANDBOX_SCENARIOS.map((def) => def.name),
    );

    const coastal = getNewGameScenarioChoice('coastal-trade');
    expect(coastal.name).toBe('Coastal Trade');
    expect(coastal.startMoney).toBe(65_000);
    expect(coastal.mapSize).toBe(128);
    expect(coastal.seed).toBe(40_404);
    expect(coastal.rivalCount).toBe(1);
    expect(coastal.deadlineDays).toBe(50);
    expect(coastal.goals.map((goal) => goal.target)).toEqual([15, 2]);
    expect(coastal.summary).toContain('Start cash $65,000');
    expect(coastal.summary).toContain('Map 128 × 128');
    expect(coastal.summary).toContain('Seed 40404');
    expect(coastal.summary).toContain('1 rival');
    expect(coastal.summary).toContain('50-day deadline');
    expect(coastal.summary).toContain('Complete 15 deliveries (deliveries >= 15)');
    expect(coastal.summary).toContain('Open two routes (routes >= 2)');

    const mountain = getNewGameScenarioChoice('mountain-pass');
    expect(mountain.startMoney).toBe(55_000);
    expect(mountain.rivalCount).toBe(2);
    expect(mountain.rivalNames).toEqual(['Peak Freight', 'Alpine Rail']);
    expect(mountain.deadlineDays).toBe(70);
    expect(mountain.goals.map((goal) => goal.target)).toEqual([10, 2, 3]);

    const river = getNewGameScenarioChoice('river-basin');
    expect(river.startMoney).toBe(90_000);
    expect(river.mapSize).toBe(256);
    expect(river.seed).toBe(60_606);
    expect(river.summary).toContain('Start cash $90,000');
    expect(river.summary).toContain('Map 256 × 256');
    expect(river.summary).toContain('90-day deadline');
    expect(river.summary).toContain('Reach $120,000 cash (cash >= 120000)');
    expect(river.summary).toContain('Complete 18 deliveries (deliveries >= 18)');
    expect(river.summary).toContain('Open three routes (routes >= 3)');

    const sandbox = getNewGameScenarioChoice('sandbox');
    expect(sandbox.name).toBe('Sandbox');
    expect(sandbox.startMoney).toBe(250_000);
    expect(sandbox.mapSize).toBe(256);
    expect(sandbox.seed).toBe(90_909);
    expect(sandbox.rivalCount).toBe(0);
    expect(sandbox.deadlineDays).toBeNull();
    expect(sandbox.goals.map((goal) => goal.target)).toEqual([1_000_000]);
    expect(sandbox.summary).toContain('Start cash $250,000');
    expect(sandbox.summary).toContain('0 rivals');
    expect(sandbox.summary).toContain('No deadline');
    expect(sandbox.summary).toContain('Reach $1,000,000 cash (cash >= 1000000)');

    expect(() => getNewGameScenarioChoice('nope')).toThrow('Unknown scenario');
    expect(isNewGameScenarioId('river-basin')).toBe(true);
    expect(isNewGameScenarioId('nope')).toBe(false);
    expect(isNewGameScenarioId(7)).toBe(false);
  });

  test('difficulty choices list easy, normal and hard with real starting cash and loan limits', () => {
    expect(NEW_GAME_DIFFICULTY_CHOICES.map((choice) => choice.level)).toEqual([
      ...DIFFICULTY_LEVELS,
    ]);
    expect(NEW_GAME_DIFFICULTY_CHOICES.map((choice) => choice.name)).toEqual([
      DIFFICULTY_PROFILES.easy.name,
      DIFFICULTY_PROFILES.normal.name,
      DIFFICULTY_PROFILES.hard.name,
    ]);

    const easy = getNewGameDifficultyChoice('easy');
    expect(easy).toMatchObject({
      level: 'easy',
      startingMoney: 75_000,
      minLoan: 500,
      maxLoan: 20_000,
      maxDebt: 50_000,
      maxActiveLoans: 5,
      rivalStrength: 0.75,
      eventPressure: 0.75,
    });
    expect(easy.summary).toContain('Difficulty profile starting money $75,000');
    expect(easy.summary).not.toContain('Start cash');
    expect(easy.summary).toContain('Loans $500 to $20,000');
    expect(easy.summary).toContain('Max debt $50,000');
    expect(easy.summary).toContain('Up to 5 active loans');
    expect(easy.summary).toContain('Rivals ×0.75');
    expect(easy.summary).toContain('Events ×0.75');

    const normal = getNewGameDifficultyChoice('normal');
    expect(normal).toMatchObject({
      level: 'normal',
      startingMoney: 50_000,
      minLoan: 500,
      maxLoan: 10_000,
      maxDebt: 20_000,
      maxActiveLoans: 3,
      rivalStrength: 1,
      eventPressure: 1,
    });
    expect(normal.summary).toContain('Difficulty profile starting money $50,000');
    expect(normal.summary).not.toContain('Start cash');
    expect(normal.summary).toContain('Loans $500 to $10,000');
    expect(normal.summary).toContain('Max debt $20,000');
    expect(normal.summary).toContain('Up to 3 active loans');
    expect(normal.summary).toContain('Rivals ×1');
    expect(normal.summary).toContain('Events ×1');

    const hard = getNewGameDifficultyChoice('hard');
    expect(hard).toMatchObject({
      level: 'hard',
      startingMoney: 25_000,
      minLoan: 500,
      maxLoan: 5_000,
      maxDebt: 8_000,
      maxActiveLoans: 2,
      rivalStrength: 1.25,
      eventPressure: 1.25,
    });
    expect(hard.summary).toContain('Difficulty profile starting money $25,000');
    expect(hard.summary).not.toContain('Start cash');
    expect(hard.summary).toContain('Loans $500 to $5,000');
    expect(hard.summary).toContain('Max debt $8,000');
    expect(hard.summary).toContain('Up to 2 active loans');
    expect(hard.summary).toContain('Rivals ×1.25');
    expect(hard.summary).toContain('Events ×1.25');

    expect(() => getNewGameDifficultyChoice('insane')).toThrow('Unknown difficulty');
    expect(isNewGameDifficulty('hard')).toBe(true);
    expect(isNewGameDifficulty('insane')).toBe(false);
    expect(isNewGameDifficulty(1)).toBe(false);
  });

  test('defaults, strict validation and lenient sanitising cover every option field', () => {
    expect(NEW_GAME_PICKER_DEFAULTS).toEqual({
      scenarioId: 'sandbox',
      difficulty: 'normal',
      mapSize: 256,
      seed: 90_909,
    });

    const complete = validateNewGamePickerOptions({
      scenarioId: 'coastal-trade',
      difficulty: 'hard',
      mapSize: 128,
      seed: 42,
    });
    expect(complete).toEqual({
      ok: true,
      options: { scenarioId: 'coastal-trade', difficulty: 'hard', mapSize: 128, seed: 42 },
    });
    expect(Object.isFrozen(complete.ok ? complete.options : null)).toBe(true);
    expect(
      validateNewGamePickerOptions({
        scenarioId: 'sandbox',
        difficulty: 'easy',
        mapSize: 256,
        seed: 0,
      }).ok,
    ).toBe(true);

    const bad = validateNewGamePickerOptions({
      scenarioId: 'nope',
      difficulty: 'insane',
      mapSize: 512,
      seed: 1.5,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toHaveLength(4);
      expect(bad.errors[0]).toContain('Scenario must be one of');
      expect(bad.errors[1]).toContain('Map size must be one of: 128, 256');
      expect(bad.errors[2]).toContain('Seed must be a whole number from 0 to 4294967295');
      expect(bad.errors[3]).toContain('Difficulty must be one of: easy, normal, hard');
    }

    expect(validateNewGamePickerOptions('bad')).toEqual({
      ok: false,
      errors: ['New game options must be an object.'],
    });
    expect(validateNewGamePickerOptions(null).ok).toBe(false);
    expect(validateNewGamePickerOptions([]).ok).toBe(false);

    for (const seed of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '7', 'abc', null, undefined]) {
      const checked = validateNewGamePickerOptions({
        scenarioId: 'sandbox',
        difficulty: 'normal',
        mapSize: 128,
        seed,
      });
      expect(checked.ok).toBe(false);
    }

    expect(sanitizeNewGamePickerOptions(undefined)).toEqual(NEW_GAME_PICKER_DEFAULTS);
    expect(sanitizeNewGamePickerOptions('bad')).toEqual(NEW_GAME_PICKER_DEFAULTS);
    expect(sanitizeNewGamePickerOptions({ scenarioId: 'river-basin' })).toEqual({
      scenarioId: 'river-basin',
      difficulty: 'normal',
      mapSize: 256,
      seed: 60_606,
    });
    expect(
      sanitizeNewGamePickerOptions({
        scenarioId: 'mountain-pass',
        difficulty: 'hard',
        mapSize: 256,
        seed: '777',
      }),
    ).toEqual({ scenarioId: 'mountain-pass', difficulty: 'hard', mapSize: 256, seed: 777 });
    expect(
      sanitizeNewGamePickerOptions({
        scenarioId: 'nope',
        difficulty: 'insane',
        mapSize: 99,
        seed: -5,
      }),
    ).toEqual(NEW_GAME_PICKER_DEFAULTS);
  });
});

// --- Picker panel behavior ---

describe('UI-072 New Game picker panel', () => {
  test('mounts scenario, map size, seed and difficulty controls with real numbers', () => {
    const { el, panel } = makePanel();

    const container = one(el, (node) => node.className === 'new-game-picker');
    expect(container.getAttribute('role')).toBe('dialog');
    expect(container.getAttribute('aria-label')).toBe('New game setup');
    expect(one(el, (node) => node.className === 'new-game-picker-title').textContent).toBe(
      'New game',
    );
    expect(one(el, (node) => node.className === 'new-game-picker-subtitle').textContent).toContain(
      'scenario, map size, seed and difficulty',
    );

    const scenarioButtons = all(el, (node) => node.dataset.action === 'select-scenario');
    expect(scenarioButtons).toHaveLength(NEW_GAME_SCENARIO_CHOICES.length);
    expect(scenarioButtons.map((node) => node.dataset.scenarioId)).toEqual([
      ...FIVE_PLUS_SANDBOX_IDS,
    ]);
    expect(scenarioButtons.map((node) => node.textContent)).toEqual(
      NEW_GAME_SCENARIO_CHOICES.map((choice) => choice.name),
    );
    for (const button of scenarioButtons) {
      const selected = button.dataset.scenarioId === 'sandbox';
      expect(button.classList.contains('selected')).toBe(selected);
      expect(button.getAttribute('aria-pressed')).toBe(String(selected));
      expect(button.type).toBe('button');
    }

    const sizeButtons = all(el, (node) => node.dataset.action === 'select-map-size');
    expect(sizeButtons.map((node) => node.dataset.mapSize)).toEqual(['128', '256']);
    expect(sizeButtons.map((node) => node.textContent)).toEqual(['128 × 128', '256 × 256']);
    expect(sizeButtons[0]!.classList.contains('selected')).toBe(false);
    expect(sizeButtons[1]!.classList.contains('selected')).toBe(true);
    expect(sizeButtons[1]!.getAttribute('aria-pressed')).toBe('true');

    const seedInput = byRole(el, 'seed-input');
    expect(seedInput.value).toBe('90909');
    expect(seedInput.getAttribute('aria-label')).toBe('Map seed');
    expect(seedInput.getAttribute('aria-invalid')).toBe('false');
    expect(one(el, (node) => node.className === 'new-game-picker-seed-hint').textContent).toContain(
      '0 to 4294967295',
    );

    const difficultyButtons = all(el, (node) => node.dataset.action === 'select-difficulty');
    expect(difficultyButtons.map((node) => node.dataset.difficulty)).toEqual([
      'easy',
      'normal',
      'hard',
    ]);
    expect(difficultyButtons.map((node) => node.textContent)).toEqual(['Easy', 'Normal', 'Hard']);
    expect(difficultyButtons[1]!.classList.contains('selected')).toBe(true);
    expect(difficultyButtons[1]!.getAttribute('aria-pressed')).toBe('true');

    const scenarioSummary = byRole(el, 'scenario-summary').textContent;
    expect(scenarioSummary).toContain('Sandbox');
    expect(scenarioSummary).toContain('Start cash $250,000');
    expect(scenarioSummary).toContain('Map 256 × 256');
    expect(scenarioSummary).toContain('Seed 90909');
    expect(scenarioSummary).toContain('0 rivals');
    expect(scenarioSummary).toContain('No deadline');
    expect(scenarioSummary).toContain('Reach $1,000,000 cash (cash >= 1000000)');

    const difficultySummary = byRole(el, 'difficulty-summary').textContent;
    expect(difficultySummary).toContain('Normal');
    expect(difficultySummary).toContain('Difficulty profile starting money $50,000');
    expect(difficultySummary).not.toContain('Start cash');
    expect(difficultySummary).toContain('Loans $500 to $10,000');
    expect(difficultySummary).toContain('Max debt $20,000');
    expect(difficultySummary).toContain('Up to 3 active loans');
    expect(difficultySummary).toContain('Rivals ×1');
    expect(difficultySummary).toContain('Events ×1');

    const optionsSummary = byRole(el, 'options-summary').textContent;
    expect(optionsSummary).toContain('Sandbox');
    expect(optionsSummary).toContain('Start cash $250,000');
    expect(optionsSummary).toContain('256 × 256');
    expect(optionsSummary).toContain('Seed 90909');
    expect(optionsSummary).toContain('Normal difficulty');

    expect(byAction(el, 'start-game').disabled).toBe(false);
    expect(byAction(el, 'randomize-seed').textContent).toBe('Random seed');
    expect(byAction(el, 'cancel').textContent).toBe('Back');
    expect(panel.getOptions()).toEqual(NEW_GAME_PICKER_DEFAULTS);
    expect(panel.getSeedText()).toBe('90909');
    expect(panel.getSeedError()).toBeNull();
  });

  test('mouse clicks choose scenario, map size, difficulty and seed, then start or cancel', () => {
    const starts: NewGamePickerOptions[] = [];
    const changes: NewGamePickerOptions[] = [];
    let cancels = 0;
    const { el, panel } = makePanel(
      {
        onStart: (options) => starts.push(options),
        onChange: (options) => changes.push(options),
        onCancel: () => {
          cancels += 1;
        },
      },
      777,
    );

    const riverButton = scenarioButton(el, 'river-basin');
    riverButton.click();
    expect(panel.getOptions()).toEqual({
      scenarioId: 'river-basin',
      difficulty: 'normal',
      mapSize: 256,
      seed: 60_606,
    });
    expect(changes).toHaveLength(1);
    expect(riverButton.classList.contains('selected')).toBe(true);
    expect(riverButton.getAttribute('aria-pressed')).toBe('true');
    expect(scenarioButton(el, 'sandbox').classList.contains('selected')).toBe(false);
    expect(byRole(el, 'seed-input').value).toBe('60606');
    expect(byRole(el, 'options-summary').textContent).toContain('River Basin');
    expect(byRole(el, 'options-summary').textContent).toContain('Start cash $90,000');

    const riverSummary = byRole(el, 'scenario-summary').textContent;
    expect(riverSummary).toContain('River Basin');
    expect(riverSummary).toContain('Start cash $90,000');
    expect(riverSummary).toContain('Map 256 × 256');
    expect(riverSummary).toContain('Seed 60606');
    expect(riverSummary).toContain('1 rival');
    expect(riverSummary).toContain('90-day deadline');
    expect(riverSummary).toContain('Reach $120,000 cash (cash >= 120000)');
    expect(riverSummary).toContain('Complete 18 deliveries (deliveries >= 18)');
    expect(riverSummary).toContain('Open three routes (routes >= 3)');

    // Clicking the selected scenario again does nothing.
    riverButton.click();
    expect(changes).toHaveLength(1);

    // Map size stays free after a scenario preset.
    const size128Button = sizeButton(el, 128);
    size128Button.click();
    expect(panel.getOptions()).toEqual({
      scenarioId: 'river-basin',
      difficulty: 'normal',
      mapSize: 128,
      seed: 60_606,
    });
    expect(changes).toHaveLength(2);
    expect(size128Button.classList.contains('selected')).toBe(true);
    expect(sizeButton(el, 256).classList.contains('selected')).toBe(false);
    expect(byRole(el, 'options-summary').textContent).toContain('128 × 128');

    // Difficulty shows its real numbers.
    const hardButton = difficultyButton(el, 'hard');
    hardButton.click();
    expect(panel.getOptions().difficulty).toBe('hard');
    expect(changes).toHaveLength(3);
    expect(hardButton.classList.contains('selected')).toBe(true);
    expect(difficultyButton(el, 'normal').classList.contains('selected')).toBe(false);
    const hardSummary = byRole(el, 'difficulty-summary').textContent;
    expect(hardSummary).toContain('Difficulty profile starting money $25,000');
    expect(hardSummary).not.toContain('Start cash');
    expect(hardSummary).toContain('Loans $500 to $5,000');
    expect(hardSummary).toContain('Max debt $8,000');
    expect(hardSummary).toContain('Up to 2 active loans');
    expect(hardSummary).toContain('Rivals ×1.25');
    expect(hardSummary).toContain('Events ×1.25');
    expect(byRole(el, 'options-summary').textContent).toContain('Hard difficulty');

    // Random seed uses the injected source.
    byAction(el, 'randomize-seed').click();
    expect(panel.getOptions().seed).toBe(777);
    expect(panel.getSeedText()).toBe('777');
    expect(byRole(el, 'seed-input').value).toBe('777');
    expect(changes).toHaveLength(4);
    expect(byRole(el, 'options-summary').textContent).toContain('Seed 777');

    // A click inside the panel without an action does nothing.
    byRole(el, 'scenario-summary').click();
    byRole(el, 'difficulty-summary').click();
    expect(changes).toHaveLength(4);

    byAction(el, 'cancel').click();
    expect(cancels).toBe(1);
    expect(starts).toHaveLength(0);

    byAction(el, 'start-game').click();
    expect(starts).toHaveLength(1);
    expect(starts[0]).toEqual({
      scenarioId: 'river-basin',
      difficulty: 'hard',
      mapSize: 128,
      seed: 777,
    });
    expect(cancels).toBe(1);
  });

  test('seed field rejects invalid text, keeps the old choices and disables Start until valid', () => {
    const starts: NewGamePickerOptions[] = [];
    const changes: NewGamePickerOptions[] = [];
    const { el, panel } = makePanel({
      onStart: (options) => starts.push(options),
      onChange: (options) => changes.push(options),
    });

    const input = byRole(el, 'seed-input');
    const startButton = byAction(el, 'start-game');

    expect(panel.setSeedText('abc')).toBe(false);
    expect(panel.getOptions().seed).toBe(90_909);
    expect(panel.getSeedError()).toBe('Seed must be a whole number from 0 to 4294967295.');
    expect(byRole(el, 'seed-error').textContent).toBe(panel.getSeedError());
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(startButton.disabled).toBe(true);
    expect(startButton.getAttribute('aria-disabled')).toBe('true');
    byAction(el, 'start-game').click();
    expect(starts).toHaveLength(0);
    expect(changes).toHaveLength(0);

    expect(panel.setSeedText('  ')).toBe(false);
    expect(panel.getSeedError()).toBe('Seed is required.');

    input.typeText('42');
    expect(panel.getOptions().seed).toBe(42);
    expect(panel.getSeedError()).toBeNull();
    expect(byRole(el, 'seed-error').textContent).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(startButton.disabled).toBe(false);
    expect(startButton.getAttribute('aria-disabled')).toBe('false');
    expect(changes).toHaveLength(1);
    expect(changes[0]!.seed).toBe(42);

    expect(panel.setSeedText('4294967296')).toBe(false);
    expect(panel.getOptions().seed).toBe(42);
    expect(startButton.disabled).toBe(true);
    input.typeText('');
    expect(panel.getSeedError()).toBe('Seed is required.');

    expect(panel.setSeedText('0')).toBe(true);
    expect(panel.getOptions().seed).toBe(0);
    expect(input.value).toBe('0');
    expect(startButton.disabled).toBe(false);

    expect(panel.setSeed('   ')).toBe(false);
    expect(panel.getSeedError()).toBe('Seed is required.');
    expect(panel.setSeed(-1)).toBe(false);
    expect(panel.setSeed(4_294_967_295)).toBe(true);
    expect(panel.getOptions().seed).toBe(4_294_967_295);
    expect(panel.setSeedText('123')).toBe(true);
    expect(input.value).toBe('123');
    expect(panel.getOptions().seed).toBe(123);
    expect(starts).toHaveLength(0);
  });

  test('selection methods reject invalid input, apply scenario presets and report changes once', () => {
    const changes: NewGamePickerOptions[] = [];
    const { el, panel } = makePanel({ onChange: (options) => changes.push(options) });

    expect(panel.selectScenario('nope')).toBe(false);
    expect(panel.selectScenario(7)).toBe(false);
    expect(panel.selectDifficulty('insane')).toBe(false);
    expect(panel.selectDifficulty(null)).toBe(false);
    expect(panel.selectMapSize(512)).toBe(false);
    expect(panel.selectMapSize('abc')).toBe(false);
    expect(panel.selectMapSize(1.5)).toBe(false);
    expect(panel.selectMapSize(null)).toBe(false);
    expect(panel.getOptions()).toEqual(NEW_GAME_PICKER_DEFAULTS);
    expect(panel.getRenderCount()).toBe(1);
    expect(changes).toHaveLength(0);

    expect(panel.selectScenario('mountain-pass')).toBe(true);
    expect(panel.getOptions()).toEqual({
      scenarioId: 'mountain-pass',
      difficulty: 'normal',
      mapSize: 128,
      seed: 50_505,
    });
    expect(byRole(el, 'scenario-summary').textContent).toContain('Start cash $55,000');
    expect(byRole(el, 'scenario-summary').textContent).toContain('2 rivals');
    expect(byRole(el, 'scenario-summary').textContent).toContain('70-day deadline');
    expect(byRole(el, 'scenario-summary').textContent).toContain(
      'Run three vehicles (vehicles >= 3)',
    );

    expect(panel.selectScenario('mountain-pass')).toBe(true);
    expect(changes).toHaveLength(1);

    expect(panel.selectMapSize('256')).toBe(true);
    expect(panel.getOptions().mapSize).toBe(256);
    expect(panel.selectMapSize(' 256 ')).toBe(true);
    expect(changes).toHaveLength(2);

    expect(panel.selectDifficulty('easy')).toBe(true);
    expect(panel.getOptions()).toEqual({
      scenarioId: 'mountain-pass',
      difficulty: 'easy',
      mapSize: 256,
      seed: 50_505,
    });
    expect(panel.selectDifficulty('easy')).toBe(true);
    expect(changes).toHaveLength(3);

    // Sandbox preset has no rivals and no deadline.
    expect(panel.selectScenario('sandbox')).toBe(true);
    expect(panel.getOptions()).toEqual({
      scenarioId: 'sandbox',
      difficulty: 'easy',
      mapSize: 256,
      seed: 90_909,
    });
    expect(byRole(el, 'scenario-summary').textContent).toContain('No deadline');
    expect(byRole(el, 'options-summary').textContent).toContain('Easy difficulty');
    expect(changes).toHaveLength(4);

    // Seed stepping clamps at the range edges.
    expect(panel.setSeed(0)).toBe(true);
    expect(panel.stepSeed(-1)).toBe(true);
    expect(panel.getOptions().seed).toBe(0);
    expect(panel.setSeed(4_294_967_295)).toBe(true);
    expect(panel.stepSeed(1)).toBe(true);
    expect(panel.getOptions().seed).toBe(4_294_967_295);
    expect(panel.randomizeSeed()).toBe(777);
    expect(panel.getOptions().seed).toBe(777);
  });

  test('keyboard handles seed stepping, random seed, map size, start and cancel', () => {
    const starts: NewGamePickerOptions[] = [];
    let cancels = 0;
    const { el, panel } = makePanel(
      {
        onStart: (options) => starts.push(options),
        onCancel: () => {
          cancels += 1;
        },
      },
      777,
    );

    const input = byRole(el, 'seed-input');
    input.dispatch('keydown', { key: 'ArrowUp' });
    expect(panel.getOptions().seed).toBe(90_910);
    input.dispatch('keydown', { key: 'ArrowDown', shiftKey: true });
    expect(panel.getOptions().seed).toBe(90_900);
    input.dispatch('keydown', { key: 'ArrowUp', shiftKey: true });
    expect(panel.getOptions().seed).toBe(90_910);
    expect(input.value).toBe('90910');

    el.dispatch('keydown', { key: 'r' });
    expect(panel.getOptions().seed).toBe(777);
    expect(input.value).toBe('777');

    el.dispatch('keydown', { key: 'ArrowRight' });
    expect(panel.getOptions().mapSize).toBe(128);
    el.dispatch('keydown', { key: 'ArrowLeft' });
    expect(panel.getOptions().mapSize).toBe(256);

    input.dispatch('keydown', { key: 'Enter' });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toEqual({
      scenarioId: 'sandbox',
      difficulty: 'normal',
      mapSize: 256,
      seed: 777,
    });

    // Enter on a focused button activates the button natively; the panel does not start twice.
    expect(
      panel.handleKeyDown({
        key: 'Enter',
        target: { tagName: 'button' },
        preventDefault() {},
        stopPropagation() {},
      }),
    ).toBe(false);
    expect(starts).toHaveLength(1);

    el.dispatch('keydown', { key: 'Escape' });
    expect(cancels).toBe(1);
    expect(panel.handleKeyDown({ key: 'x' })).toBe(false);
    expect(panel.handleKeyDown(null as never)).toBe(false);
  });

  test('panel sanitises initial options, reopens, unmounts cleanly and remounts', () => {
    const { el, root } = makeRoot();
    const panel = createNewGamePickerPanel(
      {},
      {
        initialOptions: {
          scenarioId: 'coastal-trade',
          difficulty: 'hard',
          mapSize: 999,
          seed: 555,
        },
        seedSource: () => 2024,
      },
    );
    expect(panel.getOptions()).toEqual({
      scenarioId: 'coastal-trade',
      difficulty: 'hard',
      mapSize: 128,
      seed: 555,
    });

    panel.mount(root);
    expect(panel.getRenderCount()).toBe(1);
    expect(byRole(el, 'seed-input').value).toBe('555');
    expect(scenarioButton(el, 'coastal-trade').classList.contains('selected')).toBe(true);
    expect(difficultyButton(el, 'hard').classList.contains('selected')).toBe(true);

    panel.selectDifficulty('easy');
    expect(panel.getRenderCount()).toBe(2);

    panel.open({ scenarioId: 'river-basin' });
    expect(panel.getOptions()).toEqual({
      scenarioId: 'river-basin',
      difficulty: 'normal',
      mapSize: 256,
      seed: 60_606,
    });
    expect(byRole(el, 'seed-input').value).toBe('60606');
    expect(panel.getSeedError()).toBeNull();

    panel.setSeedText('bad');
    expect(panel.getSeedError()).not.toBeNull();
    panel.open();
    expect(panel.getSeedError()).toBeNull();
    expect(panel.getOptions().scenarioId).toBe('river-basin');
    expect(byRole(el, 'seed-input').value).toBe('60606');
    expect(byAction(el, 'start-game').disabled).toBe(false);

    panel.open('bad');
    expect(panel.getOptions()).toEqual(NEW_GAME_PICKER_DEFAULTS);
    expect(byRole(el, 'seed-input').value).toBe('90909');

    panel.unmount();
    expect(el.children).toHaveLength(0);
    expect(el.listeners).toHaveLength(0);
    expect(panel.getOptions()).toEqual(NEW_GAME_PICKER_DEFAULTS);

    // Opening while unmounted updates state without touching the DOM.
    panel.open({ scenarioId: 'mountain-pass', difficulty: undefined });
    expect(panel.getOptions()).toEqual({
      scenarioId: 'mountain-pass',
      difficulty: 'normal',
      mapSize: 128,
      seed: 50_505,
    });

    panel.mount(root);
    expect(byRole(el, 'seed-input').value).toBe('50505');
    expect(scenarioButton(el, 'mountain-pass').classList.contains('selected')).toBe(true);

    // Mounting on the same root refreshes without rebuilding the controls.
    const renders = panel.getRenderCount();
    panel.mount(root);
    expect(panel.getRenderCount()).toBe(renders + 1);
    expect(byRole(el, 'scenario-summary').textContent).toContain('Start cash $55,000');

    // Escaped random seed is normalised and the panel throws on a bad root.
    panel.randomizeSeed();
    expect(panel.getOptions().seed).toBe(2024);
    expect(() => new NewGamePickerPanel().mount(null as never)).toThrow('root element');
  });

  test('options summary shows each scenario real start cash and the difficulty summary labels profile money', () => {
    const dollars = (amount: number): string => `$${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
    const { el, panel } = makePanel();

    // Every scenario choice shows the start cash that startLiveScenario really pays.
    for (const choice of NEW_GAME_SCENARIO_CHOICES) {
      const started = startLiveScenario({
        scenarioId: choice.scenarioId,
        difficulty: 'normal',
        mapSize: choice.mapSize,
        seed: choice.seed,
      });
      expect(started.startMoney).toBe(choice.startMoney);
      expect(panel.selectScenario(choice.scenarioId)).toBe(true);
      const expectedCash = `Start cash ${dollars(started.startMoney)}`;
      const summary = byRole(el, 'options-summary').textContent;
      expect(summary).toContain(`${choice.name} · ${expectedCash}`);
      expect(summary).toContain(`${choice.mapSize} × ${choice.mapSize}`);
      expect(summary).toContain(`Seed ${choice.seed}`);
      expect(summary).toContain('Normal difficulty');
      // The scenario summary and the options summary agree on the start cash.
      expect(byRole(el, 'scenario-summary').textContent).toContain(expectedCash);
    }

    panel.selectScenario('sandbox');
    expect(byRole(el, 'options-summary').textContent).toContain('Sandbox · Start cash $250,000');
    panel.selectScenario('coastal-trade');
    expect(byRole(el, 'options-summary').textContent).toContain('Coastal Trade · Start cash $65,000');

    // The difficulty summary labels its own profile starting money, not the scenario cash.
    for (const level of DIFFICULTY_LEVELS) {
      const profile = DIFFICULTY_PROFILES[level];
      expect(panel.selectDifficulty(level)).toBe(true);
      const summary = byRole(el, 'difficulty-summary').textContent;
      expect(summary).toContain(
        `${profile.name}: Difficulty profile starting money ${dollars(profile.startingMoney)}`,
      );
      expect(summary).not.toContain('Start cash');
      expect(summary).toContain(
        `Loans ${dollars(profile.loanLimits.minLoan)} to ${dollars(profile.loanLimits.maxLoan)}`,
      );
      expect(summary).toContain(`Max debt ${dollars(profile.loanLimits.maxDebt)}`);
      expect(summary).toContain(`Rivals ×${profile.rivalStrength}`);
      expect(summary).toContain(`Events ×${profile.eventPressure}`);
    }
    // Changing the difficulty keeps the chosen scenario's real start cash in the options summary.
    expect(byRole(el, 'options-summary').textContent).toContain('Start cash $65,000');
    expect(byRole(el, 'options-summary').textContent).toContain('Hard difficulty');
  });

  test('chosen options feed the live scenario start with matching numbers', () => {
    const { el, panel } = makePanel({}, 777);
    panel.selectScenario('coastal-trade');
    panel.selectMapSize(256);
    panel.selectDifficulty('hard');
    panel.setSeed(12345);
    const options = panel.getOptions();
    expect(options).toEqual({
      scenarioId: 'coastal-trade',
      difficulty: 'hard',
      mapSize: 256,
      seed: 12345,
    });
    expect(byAction(el, 'start-game').disabled).toBe(false);

    const setup = startLiveScenario(options);
    expect(setup.scenarioId).toBe('coastal-trade');
    expect(setup.mapSize).toBe(256);
    expect(setup.seed).toBe(12345);
    expect(setup.state.mapSize).toBe(256);
    expect(setup.difficultyProfile.level).toBe('hard');
    expect(setup.difficultyProfile.startingMoney).toBe(
      getNewGameDifficultyChoice('hard').startingMoney,
    );
    expect(setup.startMoney).toBe(getNewGameScenarioChoice('coastal-trade').startMoney);
    expect(setup.goals.map((goal) => goal.target)).toEqual(
      getNewGameScenarioChoice('coastal-trade').goals.map((goal) => goal.target),
    );

    // The same picker choice gives the same live start numbers.
    const again = startLiveScenario(panel.getOptions());
    expect(again.seed).toBe(setup.seed);
    expect(again.mapSize).toBe(setup.mapSize);
    expect(again.goals.map((goal) => goal.target)).toEqual(
      setup.goals.map((goal) => goal.target),
    );

    // Every scenario preset offered by the picker is accepted by the live start.
    for (const choice of NEW_GAME_SCENARIO_CHOICES) {
      const started = startLiveScenario({
        scenarioId: choice.scenarioId,
        difficulty: 'easy',
        mapSize: choice.mapSize,
        seed: choice.seed,
      });
      expect(started.scenarioId).toBe(choice.scenarioId);
      expect(started.mapSize).toBe(choice.mapSize);
      expect(started.seed).toBe(choice.seed);
      expect(started.state.mapSize).toBe(choice.mapSize);
      expect(started.difficultyProfile.level).toBe('easy');
      expect(started.difficultyProfile.startingMoney).toBe(
        getNewGameDifficultyChoice('easy').startingMoney,
      );
      expect(started.goals.map((goal) => goal.target)).toEqual(
        choice.goals.map((goal) => goal.target),
      );
    }
  });
});
