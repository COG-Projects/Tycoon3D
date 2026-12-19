import { COSTS } from '../../data/costs';
import { getCargoType } from '../../data/cargoTypes';
import { INDUSTRY_CHAINS, getIndustryType } from '../../data/industries';
import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import type { HudPanel, HudSnapshot, RoadMode, Tool } from '../core/panels';
import { byId, formatMoney } from '../core/widgets';

export interface ToolbarCallbacks {
  onTool: (tool: Tool) => void;
  onRoadMode: (mode: RoadMode) => void;
}

// UI-031: keep the selected-state ARIA attribute in sync with the visual active class.
// The guard lets lightweight test DOM doubles work without setAttribute.
export function setButtonPressed(button: HTMLButtonElement, pressed: boolean): void {
  if (typeof button.setAttribute === 'function') {
    button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  }
}

export class ToolbarPanel implements HudPanel {
  readonly id = 'toolbar';

  private readonly cb: ToolbarCallbacks;
  private readonly toolButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#toolbar button'),
  );
  private readonly roadPanel = byId<HTMLElement>('road-panel');
  private readonly roadBuildBtn = byId<HTMLButtonElement>('road-mode-build');
  private readonly roadRemoveBtn = byId<HTMLButtonElement>('road-mode-remove');
  private readonly roadHint = byId<HTMLElement>('road-hint');

  constructor(callbacks: ToolbarCallbacks) {
    this.cb = callbacks;

    const chainList = byId<HTMLElement>('chains-list');
    for (const chain of INDUSTRY_CHAINS) {
      const row = document.createElement('div');
      row.className = 'chain-row';
      const head = document.createElement('div');
      head.className = 'chain-head';
      head.textContent = chain.name;
      const path = document.createElement('div');
      path.className = 'chain-path';
      const cargos = document.createElement('div');
      cargos.className = 'chain-cargo';
      chain.steps.forEach((stepId, i) => {
        const type = getIndustryType(stepId);
        const step = document.createElement('span');
        step.className = 'chain-step';
        step.textContent = type.name;
        path.append(step);
        if (i < chain.steps.length - 1) {
          const arrow = document.createElement('span');
          arrow.className = 'chain-arrow';
          arrow.textContent = '→';
          path.append(arrow);
        }
        if (i < chain.steps.length - 1 && type.outputCargoId) {
          const cargo = getCargoType(type.outputCargoId);
          const item = document.createElement('span');
          item.className = 'cargo-item';
          item.title = cargo.description;
          const dot = document.createElement('span');
          dot.className = 'cargo-dot';
          dot.style.background = `#${cargo.color.toString(16).padStart(6, '0')}`;
          item.append(dot, document.createTextNode(cargo.name));
          cargos.append(item);
        }
      });
      row.append(head, path, cargos);
      chainList.append(row);
    }

    byId<HTMLSpanElement>('road-cost').textContent = formatMoney(COSTS.roadPerTile);
    byId<HTMLSpanElement>('depot-cost').textContent = formatMoney(COSTS.depotBuild);
    byId<HTMLSpanElement>('station-cost').textContent = formatMoney(COSTS.stationBuild);
    byId<HTMLSpanElement>('truck-cost').textContent = formatMoney(
      getTruckType(SETTINGS.defaultTruckTypeId).purchaseCost,
    );

    for (const btn of this.toolButtons) {
      btn.addEventListener('click', () => {
        btn.blur();
        this.cb.onTool(btn.dataset.tool as Tool);
      });
    }
    this.roadBuildBtn.addEventListener('click', () => {
      this.roadBuildBtn.blur();
      this.cb.onRoadMode('build');
    });
    this.roadRemoveBtn.addEventListener('click', () => {
      this.roadRemoveBtn.blur();
      this.cb.onRoadMode('remove');
    });
  }

  setTool(tool: Tool): void {
    for (const btn of this.toolButtons) {
      const active = btn.dataset.tool === tool;
      btn.classList.toggle('active', active);
      setButtonPressed(btn, active);
    }
  }

  setRoadPanel(visible: boolean): void {
    this.roadPanel.classList.toggle('hidden', !visible);
  }

  setRoadMode(mode: RoadMode): void {
    const buildActive = mode === 'build';
    const removeActive = mode === 'remove';
    this.roadBuildBtn.classList.toggle('active', buildActive);
    this.roadRemoveBtn.classList.toggle('active', removeActive);
    setButtonPressed(this.roadBuildBtn, buildActive);
    setButtonPressed(this.roadRemoveBtn, removeActive);
    this.roadHint.textContent =
      mode === 'build'
        ? 'Click a start tile, then click an end tile. The line is straight and locked to one axis. You can also drag from start to end. Esc cancels the start tile.'
        : 'Click or drag along existing road to remove it. The road disappears at once, even under a truck. Esc cancels the start tile.';
  }

  update(snapshot: HudSnapshot): void {
    const hasTruck = !!snapshot.truck;
    for (const btn of this.toolButtons) {
      const btnTool = btn.dataset.tool as Tool;
      if (btnTool === 'buytruck') btn.disabled = hasTruck;
      else if (btnTool === 'orders') btn.disabled = !hasTruck;
    }
  }
}
