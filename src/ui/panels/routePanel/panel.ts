import { formatMoney } from '../../core/widgets';
import type { RouteFinanceView, RouteStopView } from '../../../sim/routes/manager';
import { el } from './dom';
import { RoutePanelBase } from './panelState';
import {
  GROUP_COLOR_OPTIONS,
  type RoutePanelActions,
  type RoutePanelGroupView,
  type RoutePanelView,
} from './types';
import { buildRoutePanelView, plural, signedMoney } from './view';

// Concrete DOM rendering for the UI-005 route and group manager panel.

export class RoutePanel extends RoutePanelBase {
  // --- Rendering ---

  protected render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    if (!this.source) {
      this.view = null;
      return;
    }
    const view = buildRoutePanelView({
      source: this.source,
      selectedRouteId: this.selectedRouteId,
      selectedGroupId: this.selectedGroupId,
    });
    this.view = view;

    const panel = el('div', 'route-panel');
    panel.dataset.groups = String(view.groups.length);
    panel.dataset.routes = String(view.routes.length);
    panel.dataset.groupId = view.selectedGroupId === null ? '' : String(view.selectedGroupId);
    panel.dataset.routeId = view.selectedRouteId === null ? '' : String(view.selectedRouteId);

    const head = el('div', 'route-panel-head');
    const title = el('h3', 'route-panel-title');
    title.textContent = 'Route and group manager';
    const totals = el('span', 'route-panel-totals');
    const vehicleCount = view.routes.reduce((sum, route) => sum + route.vehicleCount, 0);
    totals.textContent =
      `${plural(view.routes.length, 'route', 'routes')} · ` +
      `${plural(view.groups.length, 'group', 'groups')} · ` +
      `${plural(vehicleCount, 'vehicle', 'vehicles')} · ` +
      `Income ${formatMoney(view.totals.income)} · Cost ${formatMoney(view.totals.cost)} · ` +
      `Profit ${signedMoney(view.totals.profit)}`;
    head.append(title, totals);
    panel.append(head);

    if (this.message) {
      const message = el('p', `route-panel-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    panel.append(this.renderCreate());
    panel.append(this.renderGroups(view));
    panel.append(this.renderRoutes(view.routes));
    root.append(panel);
  }

  protected renderCreate(): HTMLElement {
    const section = el('section', 'route-panel-create');
    const text = el('label', 'route-panel-create-text');
    text.textContent = 'New group';
    text.htmlFor = 'route-panel-new-group-name';
    const input = el('input', 'route-panel-create-input');
    input.id = 'route-panel-new-group-name';
    input.type = 'text';
    input.dataset.role = 'new-group-name';
    input.value = this.newGroupName;
    input.placeholder = 'Group name';
    input.title = 'Name for a new route group';
    const button = el('button', 'route-panel-create-button');
    button.type = 'button';
    button.dataset.action = 'create-group';
    button.textContent = 'Create group';
    button.title = 'Create a route group with this name';
    section.append(text, input, button);
    return section;
  }

  protected renderGroups(view: RoutePanelView): HTMLElement {
    const section = el('section', 'route-panel-groups');
    const title = el('h4', 'route-panel-section-title');
    title.textContent = `Groups (${view.groups.length})`;
    section.append(title);
    if (view.groups.length === 0) {
      const empty = el('p', 'route-panel-empty');
      empty.textContent = 'No groups yet. Type a name and create one.';
      section.append(empty);
      return section;
    }
    const list = el('ul', 'route-panel-group-list');
    for (const group of view.groups) {
      list.append(this.renderGroup(group, view.selectedGroupId === group.groupId));
    }
    section.append(list);
    return section;
  }

  protected renderGroup(group: RoutePanelGroupView, selected: boolean): HTMLElement {
    const item = el('li', `route-panel-group${selected ? ' selected' : ''}`);
    item.dataset.groupId = String(group.groupId);
    item.dataset.routes = String(group.routes.length);
    item.dataset.vehicles = String(group.vehicles.length);
    item.dataset.shared = String(group.sharesOrders);

    const head = el('div', 'route-panel-group-head');
    const name = el('strong', 'route-panel-group-name');
    name.textContent = group.name;
    const kinds = el('span', 'route-panel-group-kinds');
    kinds.textContent = group.transportIcons !== '' ? group.transportIcons : 'No members';
    const profit = el('span', `route-panel-group-profit${group.profit < 0 ? ' negative' : group.profit > 0 ? ' positive' : ''}`);
    profit.dataset.profit = String(group.profit);
    profit.textContent = signedMoney(group.profit);
    const select = el('button', 'route-panel-group-select');
    select.type = 'button';
    select.dataset.action = 'select-group';
    select.dataset.groupId = String(group.groupId);
    select.textContent = selected ? 'Selected' : 'Edit';
    select.title = 'Select this group';
    head.append(name, kinds, profit, select);
    item.append(head);

    const members = el('p', 'route-panel-group-members');
    const routeNames = group.routes.map((route) => route.name);
    const vehicleNames = group.vehicles.map((vehicle) => vehicle.name);
    members.textContent =
      `Routes: ${routeNames.length > 0 ? routeNames.join(', ') : 'None'} · ` +
      `Vehicles: ${vehicleNames.length > 0 ? vehicleNames.join(', ') : 'None'}`;
    item.append(members);

    const orders = el('p', 'route-panel-group-orders');
    orders.dataset.shared = String(group.sharesOrders);
    orders.textContent = group.sharesOrders
      ? `Shared orders: ${plural(group.sharedOrderCount, 'stop', 'stops')}`
      : `Own orders: ${plural(group.ownOrderCount, 'stop', 'stops')} across member routes`;
    item.append(orders);

    if (group.sharedOrders.length > 0) {
      const list = el('ol', 'route-panel-shared-orders');
      for (const order of group.sharedOrders) {
        const row = el('li', 'route-panel-shared-order');
        row.dataset.orderId = String(order.orderId);
        row.dataset.stopId = String(order.stopId);
        const status = order.statusLabel !== 'Active' ? ` [${order.statusLabel}]` : '';
        row.textContent = `${order.summary}${status}`;
        list.append(row);
      }
      item.append(list);
    }

    const pl = el('p', 'route-panel-group-pl');
    pl.textContent = group.profitText;
    item.append(pl);

    if (selected) item.append(this.renderGroupEditor(group));
    return item;
  }

  protected renderGroupEditor(group: RoutePanelGroupView): HTMLElement {
    const editor = el('div', 'route-panel-group-editor');
    editor.dataset.groupId = String(group.groupId);

    // Rename: edit the name field and confirm with Enter or blur (change event).
    const nameField = el('label', 'route-panel-group-name-field');
    const nameText = el('span', 'route-panel-group-field-label');
    nameText.textContent = 'Name';
    const nameInput = el('input', 'route-panel-group-name-input');
    nameInput.type = 'text';
    nameInput.dataset.role = 'group-name';
    nameInput.dataset.groupId = String(group.groupId);
    nameInput.value = group.name;
    nameInput.title = 'Group name';
    nameField.append(nameText, nameInput);
    editor.append(nameField);

    // Color picker from the palette plus a custom saved color.
    const colorField = el('label', 'route-panel-group-color-field');
    const colorText = el('span', 'route-panel-group-field-label');
    colorText.textContent = 'Color';
    const colorSelect = el('select', 'route-panel-group-color-select');
    colorSelect.dataset.role = 'group-color';
    colorSelect.dataset.groupId = String(group.groupId);
    colorSelect.title = 'Group map color';
    for (const option of GROUP_COLOR_OPTIONS) {
      const node = el('option', '');
      node.value = option.value === null ? '' : String(option.value);
      node.textContent = option.label;
      colorSelect.append(node);
    }
    if (
      group.color !== null &&
      !GROUP_COLOR_OPTIONS.some((option) => option.value === group.color)
    ) {
      const extra = el('option', '');
      extra.value = String(group.color);
      extra.textContent = group.colorLabel;
      colorSelect.append(extra);
    }
    colorSelect.value = group.color === null ? '' : String(group.color);
    colorField.append(colorText, colorSelect);
    editor.append(colorField);

    // Members with remove buttons.
    const memberRoutes = el('ul', 'route-panel-group-member-routes');
    if (group.routes.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No routes in this group.';
      memberRoutes.append(none);
    }
    for (const route of group.routes) {
      const row = el('li', 'route-panel-group-member');
      row.dataset.routeId = String(route.routeId);
      const text = el('span', 'route-panel-group-member-text');
      text.textContent =
        `${route.transportIcon} ${route.name} (${route.transportLabel}, ` +
        `${plural(route.orderCount, 'stop', 'stops')})`;
      const remove = el('button', 'route-panel-group-remove-route');
      remove.type = 'button';
      remove.dataset.action = 'remove-route';
      remove.dataset.groupId = String(group.groupId);
      remove.dataset.routeId = String(route.routeId);
      remove.textContent = 'Remove route';
      remove.title = `Remove ${route.name} from ${group.name}`;
      row.append(text, remove);
      memberRoutes.append(row);
    }
    editor.append(memberRoutes);

    const memberVehicles = el('ul', 'route-panel-group-member-vehicles');
    if (group.vehicles.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No vehicles in this group.';
      memberVehicles.append(none);
    }
    for (const vehicle of group.vehicles) {
      const row = el('li', 'route-panel-group-member');
      row.dataset.vehicleId = String(vehicle.vehicleId);
      const text = el('span', 'route-panel-group-member-text');
      text.textContent = `${vehicle.transportIcon} ${vehicle.name} (${vehicle.transportLabel})`;
      const remove = el('button', 'route-panel-group-remove-vehicle');
      remove.type = 'button';
      remove.dataset.action = 'remove-vehicle';
      remove.dataset.groupId = String(group.groupId);
      remove.dataset.vehicleId = String(vehicle.vehicleId);
      remove.textContent = 'Remove vehicle';
      remove.title = `Remove ${vehicle.name} from ${group.name}`;
      row.append(text, remove);
      memberVehicles.append(row);
    }
    editor.append(memberVehicles);

    // Assign a route or vehicle to the group.
    const addRoute = el('select', 'route-panel-group-add-route');
    addRoute.dataset.role = 'add-route';
    addRoute.dataset.groupId = String(group.groupId);
    addRoute.title = 'Assign a route to this group';
    addRoute.disabled = group.addableRoutes.length === 0;
    const addRouteFirst = el('option', '');
    addRouteFirst.value = '';
    addRouteFirst.textContent = group.addableRoutes.length === 0 ? 'All routes in group' : 'Add route…';
    addRoute.append(addRouteFirst);
    for (const route of group.addableRoutes) {
      const option = el('option', '');
      option.value = String(route.routeId);
      option.textContent = `${route.transportIcon} ${route.name}`;
      addRoute.append(option);
    }
    editor.append(addRoute);

    const addVehicle = el('select', 'route-panel-group-add-vehicle');
    addVehicle.dataset.role = 'add-vehicle';
    addVehicle.dataset.groupId = String(group.groupId);
    addVehicle.title = 'Assign a vehicle to this group';
    addVehicle.disabled = group.addableVehicles.length === 0;
    const addVehicleFirst = el('option', '');
    addVehicleFirst.value = '';
    addVehicleFirst.textContent =
      group.addableVehicles.length === 0 ? 'All vehicles in group' : 'Add vehicle…';
    addVehicle.append(addVehicleFirst);
    for (const vehicle of group.addableVehicles) {
      const option = el('option', '');
      option.value = String(vehicle.vehicleId);
      option.textContent = `${vehicle.transportIcon} ${vehicle.name}`;
      addVehicle.append(option);
    }
    editor.append(addVehicle);

    // Shared orders: start from a route and stop sharing.
    if (!group.sharesOrders) {
      const shareField = el('label', 'route-panel-group-share-field');
      const shareText = el('span', 'route-panel-group-field-label');
      shareText.textContent = 'Share orders';
      const shareSelect = el('select', 'route-panel-group-share-select');
      shareSelect.dataset.role = 'share-route';
      shareSelect.dataset.groupId = String(group.groupId);
      shareSelect.title = 'Copy the orders of this route to every group member';
      const placeholder = el('option', '');
      placeholder.value = '';
      placeholder.textContent = 'Copy orders from…';
      shareSelect.append(placeholder);
      const chosen = this.shareChoices.get(group.groupId);
      if (chosen !== undefined && group.shareSources.some((route) => route.routeId === chosen)) {
        shareSelect.value = String(chosen);
      }
      for (const route of group.shareSources) {
        const option = el('option', '');
        option.value = String(route.routeId);
        option.textContent = `${route.transportIcon} ${route.name} (${plural(route.orderCount, 'stop', 'stops')})`;
        shareSelect.append(option);
      }
      shareSelect.disabled = group.shareSources.length === 0;
      shareField.append(shareText, shareSelect);
      editor.append(shareField);
      const shareButton = el('button', 'route-panel-group-share');
      shareButton.type = 'button';
      shareButton.dataset.action = 'share-orders';
      shareButton.dataset.groupId = String(group.groupId);
      shareButton.textContent = 'Share orders';
      shareButton.title = 'Every member route uses the shared order list';
      shareButton.disabled = group.shareSources.length === 0;
      editor.append(shareButton);
    } else {
      const stop = el('button', 'route-panel-group-stop-sharing');
      stop.type = 'button';
      stop.dataset.action = 'stop-sharing';
      stop.dataset.groupId = String(group.groupId);
      stop.textContent = 'Stop sharing orders';
      stop.title = 'Copy the shared orders back into each member route';
      editor.append(stop);
    }

    const remove = el('button', 'route-panel-group-remove');
    remove.type = 'button';
    remove.dataset.action = 'remove-group';
    remove.dataset.groupId = String(group.groupId);
    remove.textContent = 'Remove group';
    remove.title = 'Remove this group; its routes and vehicles stay in the fleet';
    editor.append(remove);

    return editor;
  }

  protected renderRoutes(routes: readonly RouteFinanceView[]): HTMLElement {
    const section = el('section', 'route-panel-routes');
    const title = el('h4', 'route-panel-section-title');
    title.textContent = `Routes (${routes.length})`;
    section.append(title);
    if (routes.length === 0) {
      const empty = el('p', 'route-panel-empty');
      empty.textContent = 'No routes yet.';
      section.append(empty);
      return section;
    }
    for (const route of routes) section.append(this.renderRoute(route));
    return section;
  }

  protected renderRoute(route: RouteFinanceView): HTMLElement {
    const card = el(
      'article',
      `route-panel-route${route.vehicleCount === 0 ? ' empty' : ''}${this.selectedRouteId === route.routeId ? ' selected' : ''}`,
    );
    card.dataset.routeId = String(route.routeId);
    card.dataset.transport = route.transport;
    card.dataset.shared = String(route.sharesOrders);

    const head = el('div', 'route-panel-route-head');
    const name = el('h4', 'route-panel-route-name');
    name.textContent = `${route.transportIcon} ${route.name}`.trim();
    const meta = el('span', 'route-panel-route-meta');
    const metaParts = [route.transportLabel];
    if (route.groupName !== '') metaParts.push(`Group: ${route.groupName}`);
    if (route.sharesOrders) metaParts.push(`Shared orders (${route.orderCount})`);
    meta.textContent = metaParts.join(' · ');
    const profit = el(
      'span',
      `route-panel-route-profit${route.profit < 0 ? ' negative' : route.profit > 0 ? ' positive' : ''}`,
    );
    profit.dataset.profit = String(route.profit);
    profit.textContent = signedMoney(route.profit);
    const select = el('button', 'route-panel-route-select');
    select.type = 'button';
    select.dataset.action = 'select-route';
    select.dataset.routeId = String(route.routeId);
    select.textContent = 'Select';
    select.title = 'Select this route';
    head.append(name, meta, profit, select);
    card.append(head);

    const stops = el('ol', 'route-panel-stops');
    if (route.stops.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No stops on this route.';
      stops.append(none);
    }
    for (const stop of route.stops) stops.append(this.renderStop(stop));
    card.append(stops);

    const vehicles = el('ul', 'route-panel-vehicles');
    if (route.vehicles.length === 0) {
      const none = el('li', 'route-panel-empty');
      none.textContent = 'No vehicles assigned.';
      vehicles.append(none);
    }
    for (const vehicle of route.vehicles) {
      const item = el('li', 'route-panel-vehicle');
      item.dataset.vehicleId = String(vehicle.vehicleId);
      item.dataset.transport = vehicle.transport;
      const cargo = vehicle.cargoAmount > 0 ? ` · cargo ${vehicle.cargoAmount}/${vehicle.capacity}` : '';
      item.textContent =
        `${vehicle.name} (${vehicle.transportLabel}, ${vehicle.status}) · ` +
        `${plural(vehicle.unitCount, 'unit', 'units')}${cargo}`;
      vehicles.append(item);
    }
    card.append(vehicles);

    const pl = el('dl', 'route-panel-pl');
    const addStat = (key: string, label: string, value: string): void => {
      const item = el('div', 'route-panel-stat');
      item.dataset.stat = key;
      const dt = el('dt', 'route-panel-stat-label');
      dt.textContent = label;
      const dd = el('dd', 'route-panel-stat-value');
      dd.textContent = value;
      item.append(dt, dd);
      pl.append(item);
    };
    addStat('income', 'Income', formatMoney(route.income));
    addStat('cost', 'Cost', formatMoney(route.cost));
    addStat('profit', 'Profit', signedMoney(route.profit));
    addStat('profitPerDay', 'Profit/day', `${signedMoney(route.profitPerDay)}/day`);
    card.append(pl);
    return card;
  }

  protected renderStop(stop: RouteStopView): HTMLElement {
    const item = el('li', 'route-panel-stop');
    item.dataset.stopId = String(stop.stopId);
    item.dataset.load = stop.load;
    const status = stop.status !== 'active' ? ` [${stop.statusLabel}]` : '';
    const hub = stop.hubName !== null ? ` · Hub: ${stop.hubName}` : '';
    item.textContent = `${stop.name} (${stop.kindLabel}) · ${stop.loadLabel}${status}${hub}`;
    return item;
  }
}

export function createRoutePanel(actions: RoutePanelActions = {}): RoutePanel {
  return new RoutePanel(actions);
}
