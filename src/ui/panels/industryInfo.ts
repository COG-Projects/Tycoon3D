import { getCargo } from '../../data/cargo/catalog';
import { getIndustry, getRecipe, type RecipeDef } from '../../data/industries/catalog';
import type { GameState, IndustryState } from '../../sim/types';

// UI-024 industry info panel. Plain TypeScript and DOM APIs only, no Three.js.
//
// Shows the type, inputs, outputs, stock and demand of a selected industry. The panel is
// read-only: the view builder and the panel never write to the game state. Runtime stock and
// consumer demand entries are read directly from the state and fall back to the legacy
// industry stock fields or zero values when the entries are missing or malformed.

export const INDUSTRY_KIND_LABELS: Readonly<Record<string, string>> = {
  producer: 'Producer',
  processor: 'Processor',
  consumer: 'Consumer',
};

export interface IndustryCargoRate {
  readonly cargoId: string;
  readonly cargoName: string;
  /** Whole cargo units per game day. */
  readonly perDay: number;
}

export interface IndustryStockLine {
  readonly cargoId: string;
  readonly cargoName: string;
  /** Units on hand. */
  readonly amount: number;
  /** Storage cap for this cargo, 0 when none. */
  readonly cap: number;
  readonly role: 'input' | 'output' | 'consumer';
}

export interface IndustryConsumerDemand {
  readonly stock: Readonly<Record<string, number>>;
  readonly delivered: Readonly<Record<string, number>>;
  readonly consumed: Readonly<Record<string, number>>;
  readonly totalStock: number;
  readonly totalDelivered: number;
  readonly totalConsumed: number;
}

export interface IndustryInfoDemand {
  /** Inputs needed per game day. */
  readonly inputs: readonly IndustryCargoRate[];
  /** Outputs made per game day. */
  readonly outputs: readonly IndustryCargoRate[];
  /** Consumer demand progress from the state, or null for producers and processors. */
  readonly consumer: IndustryConsumerDemand | null;
  readonly summary: string;
}

export interface IndustryInfoView {
  readonly industryId: number;
  readonly typeId: string;
  readonly typeName: string;
  readonly kind: string;
  readonly kindLabel: string;
  readonly description: string;
  readonly tile: { readonly x: number; readonly y: number };
  readonly tileCount: number;
  readonly inputs: readonly IndustryCargoRate[];
  readonly outputs: readonly IndustryCargoRate[];
  readonly stockLines: readonly IndustryStockLine[];
  readonly inputStock: number;
  readonly outputStock: number;
  readonly inputCap: number;
  readonly outputCap: number;
  readonly demand: IndustryInfoDemand;
  readonly inputSummary: string;
  readonly outputSummary: string;
  readonly stockSummary: string;
  readonly kindSummary: string;
}

export interface IndustryInfoInput {
  readonly state: GameState;
  readonly industryId: number | null | undefined;
}

// --- Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function readNonNegativeInt(value: unknown): number {
  return isNonNegativeInt(value) ? value : 0;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function cargoName(cargoId: string): string {
  try {
    const cargo = getCargo(cargoId);
    return cargo && typeof cargo.name === 'string' && cargo.name !== '' ? cargo.name : cargoId;
  } catch {
    return cargoId;
  }
}

function aggregateRates(
  pairs: ReadonlyArray<{ readonly cargoId: string; readonly amount: number; readonly batchesPerDay: number }>,
): IndustryCargoRate[] {
  const byCargo = new Map<string, number>();
  for (const pair of pairs) {
    const units = Math.round(pair.amount * pair.batchesPerDay * 1000) / 1000;
    byCargo.set(pair.cargoId, (byCargo.get(pair.cargoId) ?? 0) + units);
  }
  return [...byCargo.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([cargoId, perDay]) => ({ cargoId, cargoName: cargoName(cargoId), perDay }));
}

function recipeRates(recipes: readonly RecipeDef[]): {
  inputs: IndustryCargoRate[];
  outputs: IndustryCargoRate[];
} {
  const inputPairs: Array<{ cargoId: string; amount: number; batchesPerDay: number }> = [];
  const outputPairs: Array<{ cargoId: string; amount: number; batchesPerDay: number }> = [];
  for (const recipe of recipes) {
    for (const io of recipe.inputs) {
      inputPairs.push({ cargoId: io.cargoId, amount: io.amount, batchesPerDay: recipe.batchesPerDay });
    }
    for (const io of [...recipe.outputs, ...recipe.byproducts]) {
      outputPairs.push({ cargoId: io.cargoId, amount: io.amount, batchesPerDay: recipe.batchesPerDay });
    }
  }
  return { inputs: aggregateRates(inputPairs), outputs: aggregateRates(outputPairs) };
}

function readStockMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(value)) return out;
  for (const key of Object.keys(value).sort()) {
    out[key] = readNonNegativeInt(value[key]);
  }
  return out;
}

function sumValues(values: Readonly<Record<string, number>>): number {
  return Object.values(values).reduce((sum, value) => sum + value, 0);
}

function readIndustries(state: GameState): readonly IndustryState[] {
  if (!isRecord(state) || !Array.isArray(state.industries)) {
    throw new TypeError('Industry info needs a game state with industries.');
  }
  return state.industries as readonly IndustryState[];
}

function findIndustry(state: GameState, industryId: number): IndustryState | null {
  return readIndustries(state).find((industry) => isRecord(industry) && industry.id === industryId) ?? null;
}

function readConsumerDemand(state: GameState, typeId: string): IndustryConsumerDemand | null {
  const map = (state as unknown as { consumerDemand?: unknown }).consumerDemand;
  if (!isRecord(map)) return null;
  const entry = map[typeId];
  if (!isRecord(entry)) return null;
  const stock = readStockMap(entry.stock);
  const delivered = readStockMap(entry.delivered);
  const consumed = readStockMap(entry.consumed);
  return {
    stock,
    delivered,
    consumed,
    totalStock: sumValues(stock),
    totalDelivered: sumValues(delivered),
    totalConsumed: sumValues(consumed),
  };
}

function readRuntimeStock(state: GameState, typeId: string): Record<string, number> | null {
  const map = (state as unknown as { recipes?: unknown }).recipes;
  if (!isRecord(map)) return null;
  const entry = map[typeId];
  if (!isRecord(entry) || !isRecord(entry.stock)) return null;
  return readStockMap(entry.stock);
}

function rateText(rates: readonly IndustryCargoRate[], emptyText: string): string {
  if (rates.length === 0) return emptyText;
  return rates.map((rate) => `${rate.cargoName} ${rate.perDay}/day`).join(', ');
}

// --- View builder ---

/**
 * Build the read-only industry info view. Returns null when the industry id is not in the
 * state. Throws TypeError for a malformed state or industry id.
 */
export function buildIndustryInfoView(state: GameState, industryId: number): IndustryInfoView | null {
  if (!Number.isInteger(industryId) || industryId < 1) {
    throw new TypeError('Industry info needs a positive integer industry id.');
  }
  const industry = findIndustry(state, industryId);
  if (!industry) return null;

  let def: ReturnType<typeof getIndustry> | null = null;
  try {
    def = getIndustry(industry.typeId);
  } catch {
    def = null;
  }
  let recipes: RecipeDef[] = [];
  if (def) {
    try {
      recipes = def.recipeIds.map((id) => getRecipe(id));
    } catch {
      recipes = [];
    }
  }
  const rates = recipeRates(recipes);
  const kind = def ? def.kind : 'unknown';
  const kindLabel = INDUSTRY_KIND_LABELS[kind] ?? 'Industry';
  const inputCap = def ? readNonNegativeInt(def.storage.inputCap) : 0;
  const outputCap = def ? readNonNegativeInt(def.storage.outputCap) : 0;

  const isConsumer = kind === 'consumer';
  const consumer = isConsumer ? readConsumerDemand(state, industry.typeId) : null;
  const runtimeStock = isConsumer ? null : readRuntimeStock(state, industry.typeId);

  const cargoIds: string[] = [];
  const addCargo = (cargoId: string): void => {
    if (!cargoIds.includes(cargoId)) cargoIds.push(cargoId);
  };
  for (const rate of rates.inputs) addCargo(rate.cargoId);
  for (const rate of rates.outputs) addCargo(rate.cargoId);
  if (runtimeStock) for (const cargoId of Object.keys(runtimeStock)) addCargo(cargoId);
  if (consumer) {
    for (const source of [consumer.stock, consumer.delivered, consumer.consumed]) {
      for (const cargoId of Object.keys(source)) addCargo(cargoId);
    }
  }

  const inputIds = new Set(rates.inputs.map((rate) => rate.cargoId));
  const outputIds = new Set(rates.outputs.map((rate) => rate.cargoId));
  const stockLines: IndustryStockLine[] = cargoIds.map((cargoId) => {
    const role: IndustryStockLine['role'] = outputIds.has(cargoId)
      ? 'output'
      : inputIds.has(cargoId)
        ? 'input'
        : 'consumer';
    let amount: number;
    let cap: number;
    if (isConsumer) {
      amount = consumer ? consumer.stock[cargoId] ?? 0 : 0;
      cap = 0;
    } else if (runtimeStock) {
      amount = runtimeStock[cargoId] ?? 0;
      cap = role === 'output' ? outputCap : role === 'input' ? inputCap : 0;
    } else if (role === 'output') {
      amount = readNonNegativeInt(industry.stock);
      cap = outputCap;
    } else if (role === 'input') {
      amount = readNonNegativeInt(industry.inputStock);
      cap = inputCap;
    } else {
      amount = 0;
      cap = 0;
    }
    return { cargoId, cargoName: cargoName(cargoId), amount, cap, role };
  });

  const outputStock = runtimeStock
    ? sumValues(runtimeStock)
    : isConsumer
      ? consumer ? consumer.totalStock : 0
      : readNonNegativeInt(industry.stock);
  const inputStock = runtimeStock
    ? sumValues(runtimeStock)
    : readNonNegativeInt(industry.inputStock);

  const stockSummary =
    stockLines.length === 0
      ? 'No stock'
      : stockLines
          .map((line) =>
            line.cap > 0
              ? `${line.cargoName} ${line.amount}/${line.cap}`
              : `${line.cargoName} ${line.amount}`,
          )
          .join(' · ');

  let demandSummary: string;
  if (isConsumer) {
    demandSummary = consumer
      ? `Buys ${rateText(rates.inputs, 'nothing')} · ` +
        `${plural(consumer.totalDelivered, 'unit', 'units')} delivered · ` +
        `${plural(consumer.totalConsumed, 'unit', 'units')} sold`
      : `Buys ${rateText(rates.inputs, 'nothing')}`;
  } else if (rates.inputs.length > 0) {
    demandSummary = `Needs ${rateText(rates.inputs, 'nothing')} · makes ${rateText(rates.outputs, 'nothing')}`;
  } else {
    demandSummary = `Makes ${rateText(rates.outputs, 'nothing')} · needs no input`;
  }

  const tile = isRecord(industry.tile)
    ? { x: readNonNegativeInt(industry.tile.x), y: readNonNegativeInt(industry.tile.y) }
    : { x: 0, y: 0 };
  const tileCount = Array.isArray(industry.tiles) ? industry.tiles.length : 0;

  return {
    industryId: industry.id,
    typeId: industry.typeId,
    typeName: def ? def.name : industry.typeId,
    kind,
    kindLabel,
    description: def ? def.description : '',
    tile,
    tileCount,
    inputs: rates.inputs,
    outputs: rates.outputs,
    stockLines,
    inputStock,
    outputStock,
    inputCap,
    outputCap,
    demand: {
      inputs: rates.inputs,
      outputs: rates.outputs,
      consumer,
      summary: demandSummary,
    },
    inputSummary: rateText(rates.inputs, 'No inputs'),
    outputSummary: rateText(rates.outputs, 'No outputs'),
    stockSummary,
    kindSummary:
      tileCount > 0
        ? `${kindLabel} · ${plural(tileCount, 'tile', 'tiles')}`
        : kindLabel,
  };
}

// --- DOM helpers ---

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class IndustryInfoPanel {
  readonly id = 'industryInfo';

  private root: HTMLElement | null = null;
  private industryId: number | null = null;
  private view: IndustryInfoView | null = null;
  private message: { readonly kind: 'info' | 'error'; readonly text: string } | null = null;

  mount(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Industry info panel needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) this.root.replaceChildren();
    this.root = root;
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
  }

  update(input: IndustryInfoInput): void {
    if (!isRecord(input)) {
      throw new TypeError('Industry info update needs a state and an industry id.');
    }
    this.industryId = input.industryId ?? null;
    this.message = null;
    this.view = null;
    if (this.industryId !== null) {
      try {
        this.view = buildIndustryInfoView(input.state, this.industryId);
        if (!this.view) {
          this.message = { kind: 'info', text: `Industry ${this.industryId} was not found.` };
        }
      } catch (error) {
        this.message = {
          kind: 'error',
          text: error instanceof Error ? error.message : 'Cannot read industry info.',
        };
      }
    }
    this.render();
  }

  getView(): IndustryInfoView | null {
    return this.view;
  }

  getMessage(): { readonly kind: 'info' | 'error'; readonly text: string } | null {
    return this.message ? { ...this.message } : null;
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    const panel = el('div', 'industry-info');
    panel.dataset.industryId = this.industryId !== null ? String(this.industryId) : '';
    panel.dataset.hasIndustry = this.view ? 'true' : 'false';

    const title = el('h3', 'industry-info-title');
    title.textContent = this.view ? this.view.typeName : 'Industry info';
    panel.append(title);

    if (this.message) {
      const message = el('p', `industry-info-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    if (this.view) {
      panel.dataset.kind = this.view.kind;
      panel.dataset.typeId = this.view.typeId;

      const kind = el('div', 'industry-info-kind');
      const kindLabel = el('span', 'industry-info-kind-label');
      kindLabel.textContent = this.view.kindSummary;
      kind.append(kindLabel);
      if (this.view.description !== '') {
        const description = el('span', 'industry-info-description');
        description.textContent = this.view.description;
        kind.append(description);
      }
      panel.append(kind);

      const rows = el('dl', 'industry-info-rows');
      const addRow = (labelText: string, valueText: string, key: string): void => {
        const row = el('div', `industry-info-row industry-info-row-${key}`);
        row.dataset.field = key;
        const label = el('dt', 'industry-info-row-label');
        label.textContent = labelText;
        const value = el('dd', 'industry-info-row-value');
        value.textContent = valueText;
        row.append(label, value);
        rows.append(row);
      };
      addRow('Inputs', this.view.inputSummary, 'inputs');
      addRow('Outputs', this.view.outputSummary, 'outputs');
      addRow('Stock', this.view.stockSummary, 'stock');
      addRow('Demand', this.view.demand.summary, 'demand');
      addRow('Location', `${this.view.tile.x}, ${this.view.tile.y}`, 'location');
      panel.append(rows);

      const stock = el('ul', 'industry-info-stock-list');
      for (const line of this.view.stockLines) {
        const item = el('li', `industry-info-stock-line role-${line.role}`);
        item.dataset.cargoId = line.cargoId;
        item.dataset.role = line.role;
        item.textContent =
          line.cap > 0
            ? `${line.cargoName}: ${line.amount} / ${line.cap}`
            : `${line.cargoName}: ${line.amount}`;
        stock.append(item);
      }
      panel.append(stock);

      if (this.view.demand.consumer) {
        const consumer = el('div', 'industry-info-consumer');
        const delivered = el('p', 'industry-info-consumer-delivered');
        delivered.textContent = `Delivered ${plural(this.view.demand.consumer.totalDelivered, 'unit', 'units')}`;
        const consumed = el('p', 'industry-info-consumer-consumed');
        consumed.textContent = `Sold ${plural(this.view.demand.consumer.totalConsumed, 'unit', 'units')}`;
        consumer.append(delivered, consumed);
        panel.append(consumer);
      }
    } else if (!this.message) {
      const empty = el('p', 'industry-info-empty');
      empty.textContent = 'Select an industry to see its details.';
      panel.append(empty);
    }

    root.append(panel);
  }
}

export function createIndustryInfoPanel(): IndustryInfoPanel {
  return new IndustryInfoPanel();
}
