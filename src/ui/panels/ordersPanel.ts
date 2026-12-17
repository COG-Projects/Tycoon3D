import { getCargoType } from '../../data/cargoTypes';
import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import type { HudPanel, HudSnapshot } from '../core/panels';
import { byId, formatMoney, smallButton } from '../core/widgets';
import type { UiTruckView } from '../seams';

export interface OrdersCallbacks {
  onOrderAdd: () => void;
  onOrderRemove: (index: number) => void;
  onOrderMove: (index: number, dir: -1 | 1) => void;
  onOrderLoad: (index: number) => void;
  onOrdersClear: () => void;
}

export class TruckPanel implements HudPanel {
  readonly id = 'truck';

  private readonly truckEmpty = byId<HTMLElement>('truck-empty');
  private readonly truckInfo = byId<HTMLElement>('truck-info');
  private readonly truckName = byId<HTMLElement>('truck-name');
  private readonly truckStatus = byId<HTMLElement>('truck-status');
  private readonly truckCargo = byId<HTMLElement>('truck-cargo');
  private readonly truckAlert = byId<HTMLElement>('truck-alert');

  update(snapshot: HudSnapshot): void {
    const t = snapshot.truck;
    if (!t) {
      this.truckEmpty.classList.remove('hidden');
      this.truckInfo.classList.add('hidden');
      return;
    }
    this.truckEmpty.classList.add('hidden');
    this.truckInfo.classList.remove('hidden');

    const type = getTruckType(t.typeId);
    const cargoAmount = t.cargo ? t.cargo.amount : 0;
    const cargoName = t.cargo ? ` ${getCargoType(t.cargo.typeId).name}` : '';
    let status = 'Idle';
    if (t.status === 'waitingForRoute') status = 'Waiting for route';
    else if (t.status === 'dwelling') {
      status =
        snapshot.truckDwellReason === 'fullLoad'
          ? `Waiting for full load (${cargoAmount}/${type.capacity})`
          : 'At stop';
    } else if (t.status === 'driving') {
      status = t.currentOrder >= 0 ? `Driving to order ${t.currentOrder + 1}` : 'Driving';
    } else if (t.status === 'idle') {
      status = t.orders.length > 0 ? 'Idle' : 'No orders';
    }
    this.truckName.textContent = `${t.name} (${type.name})`;
    this.truckStatus.textContent = status;
    this.truckCargo.textContent = `${cargoAmount} / ${type.capacity}${cargoName}`;
    this.truckAlert.textContent = t.alert ?? '';
    this.truckAlert.classList.toggle('hidden', !t.alert);
  }
}

export class ProfitPanel implements HudPanel {
  readonly id = 'profit';

  private readonly profitPanel = byId<HTMLElement>('profit-panel');
  private readonly profitIncome = byId<HTMLElement>('profit-income');
  private readonly profitRunning = byId<HTMLElement>('profit-running');
  private readonly profitInvested = byId<HTMLElement>('profit-invested');
  private readonly profitPayback = byId<HTMLElement>('profit-payback');

  update(snapshot: HudSnapshot): void {
    const profit = snapshot.profit;
    const visible = !!snapshot.truck && !!profit;
    this.profitPanel.classList.toggle('hidden', !visible);
    if (!profit) return;

    this.profitIncome.textContent =
      profit.incomePerTrip === null
        ? '—'
        : `${formatMoney(profit.incomePerTrip)} avg (${profit.trips} trip${profit.trips === 1 ? '' : 's'})`;
    this.profitRunning.textContent = `${formatMoney(profit.runningCostPerMinute)}/min`;
    this.profitInvested.textContent = formatMoney(profit.investedTotal);
    this.profitPayback.textContent = profit.paidBack
      ? 'Paid back'
      : profit.paybackMinutes === null
        ? '—'
        : `${profit.paybackMinutes.toFixed(1)} min`;
  }
}

export class OrdersPanel implements HudPanel {
  readonly id = 'orders';

  private readonly cb: OrdersCallbacks;
  private readonly ordersPanel = byId<HTMLElement>('orders-panel');
  private readonly ordersEmpty = byId<HTMLElement>('orders-empty');
  private readonly ordersList = byId<HTMLElement>('orders-list');
  private readonly orderAddBtn = byId<HTMLButtonElement>('btn-order-add');
  private readonly ordersClearBtn = byId<HTMLButtonElement>('btn-orders-clear');
  private ordersSignature = '';

  constructor(callbacks: OrdersCallbacks) {
    this.cb = callbacks;

    this.orderAddBtn.addEventListener('click', () => {
      this.orderAddBtn.blur();
      this.cb.onOrderAdd();
    });
    this.ordersClearBtn.addEventListener('click', () => {
      this.ordersClearBtn.blur();
      this.cb.onOrdersClear();
    });
    this.ordersList.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>('button[data-action]');
      if (!btn) return;
      const row = btn.closest<HTMLElement>('.order-row');
      if (!row) return;
      const index = Number(row.dataset.index);
      const action = btn.dataset.action;
      btn.blur();
      if (action === 'load') this.cb.onOrderLoad(index);
      else if (action === 'up') this.cb.onOrderMove(index, -1);
      else if (action === 'down') this.cb.onOrderMove(index, 1);
      else if (action === 'remove') this.cb.onOrderRemove(index);
    });
  }

  update(snapshot: HudSnapshot): void {
    const t = snapshot.truck;
    this.ordersPanel.classList.toggle('hidden', !t);
    if (!t) {
      this.ordersSignature = '';
      return;
    }
    this.rebuildOrders(snapshot, t);
  }

  private rebuildOrders(snapshot: HudSnapshot, t: UiTruckView): void {
    const sig =
      `${snapshot.structureVersion}|${snapshot.graphVersion}|${t.currentOrder}|` +
      t.orders
        .map(
          (o) =>
            `${o.id}:${o.stopId}:${o.load}:${o.status}:${Math.ceil(o.ghostTicks / SETTINGS.ticksPerSecond)}:${o.tile.x},${o.tile.y}`,
        )
        .join(';');
    if (sig === this.ordersSignature) return;
    this.ordersSignature = sig;

    this.ordersEmpty.classList.toggle('hidden', t.orders.length > 0);
    this.ordersList.replaceChildren();
    for (let i = 0; i < t.orders.length; i++) {
      const o = t.orders[i];
      const row = document.createElement('div');
      row.className = 'order-row';
      row.dataset.index = String(i);
      if (i === t.currentOrder) row.classList.add('current');
      if (o.status === 'ghost') row.classList.add('ghost');
      if (o.status === 'invalid') row.classList.add('invalid');

      const head = document.createElement('div');
      head.className = 'order-head';
      const num = document.createElement('span');
      num.className = 'order-num';
      num.textContent = `${i + 1}.`;
      const name = document.createElement('span');
      name.className = 'order-name';
      name.textContent = o.label;
      head.append(num, name);

      const detail = document.createElement('div');
      detail.className = 'order-detail';
      detail.textContent = o.detail;
      if (!o.detail) detail.classList.add('hidden');

      const actions = document.createElement('div');
      actions.className = 'order-actions';
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.dataset.action = 'load';
      loadBtn.className = 'order-load';
      loadBtn.textContent = o.load === 'full' ? 'Full load' : 'Load if available';
      loadBtn.title = 'Load condition. Click to switch between "Load if available" and "Full load".';
      if (o.load === 'full') loadBtn.classList.add('full');
      actions.append(
        loadBtn,
        smallButton('↑', 'up', 'Move this stop up', i === 0),
        smallButton('↓', 'down', 'Move this stop down', i === t.orders.length - 1),
        smallButton('✕', 'remove', 'Remove this stop', false),
      );

      row.append(head, detail, actions);
      this.ordersList.append(row);
    }
  }
}
