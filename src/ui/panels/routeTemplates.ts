import {
  ORDER_LOAD_LABELS,
  ROUTE_TRANSPORT_ICONS,
  ROUTE_TRANSPORT_LABELS,
} from '../../sim/routes/manager';
import type { RouteTemplate, TemplateConsistRecipe } from '../../sim/routes/templates';

// FLT-006 route templates panel. Shows saved route templates with their stops, load rules,
// vehicle class hints and consist recipe. The panel only reads the template list and calls
// callbacks; it never changes simulation state. Plain TypeScript and DOM APIs only, no Three.js.

export interface RouteTemplatesCallbacks {
  onSelectTemplate?: (templateId: number) => void;
  onCreateTemplate?: () => void;
  onApplyToRoute?: (templateId: number) => void;
  onApplyToGroup?: (templateId: number) => void;
  onEditTemplate?: (templateId: number) => void;
  onDeleteTemplate?: (templateId: number) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export function formatTemplateConsist(recipe: TemplateConsistRecipe | null): string {
  if (!recipe) return 'Any vehicle';
  const wagons = recipe.wagonTypeIds.length > 0 ? ` + ${recipe.wagonTypeIds.join(', ')}` : '';
  return `${recipe.typeId}${wagons}`;
}

export function formatTemplateHints(hints: readonly string[]): string {
  return hints.length > 0 ? hints.join(', ') : 'No class hint';
}

export function formatTemplateStops(template: RouteTemplate): string {
  if (template.orders.length === 0) return 'No stops';
  return template.orders
    .map((order, index) => {
      const load = ORDER_LOAD_LABELS[order.load] ?? order.load;
      const wait = order.load === 'wait' ? ` ${order.waitTicks}t` : '';
      const cargo = order.cargoId ? ` (${order.cargoId})` : '';
      return `${index + 1}. Stop ${order.stopId} · ${load}${wait}${cargo}`;
    })
    .join(' · ');
}

export class RouteTemplatesPanel {
  readonly id = 'routeTemplates';

  private readonly callbacks: RouteTemplatesCallbacks;
  private root: HTMLElement | null = null;
  private templates: RouteTemplate[] | null = null;
  private lastSignature = '';
  private selectedTemplateId: number | null = null;
  private renderCount = 0;

  constructor(callbacks: RouteTemplatesCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Route templates panel needs a root element.');
    }
    if (this.root === root) {
      this.render(true);
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    root.addEventListener('click', this.onClick);
    this.lastSignature = '';
    this.render(true);
  }

  unmount(): void {
    if (this.root) this.detach();
    this.root = null;
  }

  private detach(): void {
    if (!this.root) return;
    this.root.removeEventListener('click', this.onClick);
    this.root.replaceChildren();
  }

  update(templates: readonly RouteTemplate[]): void {
    if (!Array.isArray(templates)) {
      throw new TypeError('Route templates panel needs a list of templates.');
    }
    this.templates = templates.slice();
    this.render(false);
  }

  getView(): readonly RouteTemplate[] | null {
    return this.templates;
  }

  getSelectedTemplateId(): number | null {
    return this.selectedTemplateId;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  selectTemplate(templateId: number | null): boolean {
    if (templateId !== null) {
      if (!Number.isInteger(templateId) || !this.templates) return false;
      if (!this.templates.some((template) => template.id === templateId)) return false;
    }
    if (this.selectedTemplateId === templateId) return true;
    this.selectedTemplateId = templateId;
    this.applySelection();
    if (templateId !== null) this.callbacks.onSelectTemplate?.(templateId);
    return true;
  }

  private applySelection(): void {
    const root = this.root;
    if (!root) return;
    for (const card of root.querySelectorAll<HTMLElement>('.template-card')) {
      card.classList.toggle('selected', Number(card.dataset.templateId) === this.selectedTemplateId);
    }
  }

  private readonly onClick = (event: Event): void => {
    let node = event.target as HTMLElement | null;
    const root = this.root;
    while (node && node !== root) {
      if (node.dataset && typeof node.dataset.action === 'string') break;
      node = node.parentElement;
    }
    if (!node || node === root) return;
    const action = node.dataset.action;
    if (action === 'create-template') {
      this.callbacks.onCreateTemplate?.();
      return;
    }
    const templateId = Number(node.dataset.templateId);
    if (!Number.isInteger(templateId)) return;
    switch (action) {
      case 'select-template':
        if (this.selectedTemplateId === templateId) {
          this.callbacks.onSelectTemplate?.(templateId);
          return;
        }
        this.selectTemplate(templateId);
        return;
      case 'apply-route':
        this.callbacks.onApplyToRoute?.(templateId);
        return;
      case 'apply-group':
        this.callbacks.onApplyToGroup?.(templateId);
        return;
      case 'edit-template':
        this.callbacks.onEditTemplate?.(templateId);
        return;
      case 'delete-template':
        this.callbacks.onDeleteTemplate?.(templateId);
        return;
      default:
        return;
    }
  };

  private render(force: boolean): void {
    const root = this.root;
    if (!root) return;
    const templates = this.templates;
    if (!templates) {
      if (force || this.lastSignature !== '') {
        root.replaceChildren();
        this.lastSignature = '';
      }
      return;
    }
    let signature: string;
    try {
      signature = JSON.stringify(templates);
    } catch {
      signature = `${templates.length}:${templates.map((template) => template.id).join(',')}`;
    }
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.renderCount++;

    const panel = el('div', 'route-templates');
    const header = el('div', 'route-templates-header');
    const summary = el('p', 'route-templates-summary');
    summary.textContent = `${templates.length} ${templates.length === 1 ? 'template' : 'templates'}`;
    header.append(summary);
    const saveButton = el('button', 'template-save-button');
    saveButton.type = 'button';
    saveButton.dataset.action = 'create-template';
    saveButton.textContent = 'Save current route as template';
    header.append(saveButton);
    panel.append(header);

    if (templates.length === 0) {
      const empty = el('p', 'route-templates-empty');
      empty.textContent = 'No saved route templates.';
      panel.append(empty);
    } else {
      const list = el('div', 'route-templates-list');
      for (const template of templates) list.append(this.renderCard(template));
      panel.append(list);
    }
    root.replaceChildren(panel);
    this.applySelection();
  }

  private renderCard(template: RouteTemplate): HTMLElement {
    const card = el('div', 'template-card');
    card.dataset.templateId = String(template.id);

    const titleRow = el('div', 'template-title-row');
    const title = el('button', 'template-title');
    title.type = 'button';
    title.dataset.action = 'select-template';
    title.dataset.templateId = String(template.id);
    title.textContent = `${ROUTE_TRANSPORT_ICONS[template.transport] ?? ''} ${template.name}`.trim();
    titleRow.append(title);
    const transport = el('span', 'template-transport');
    transport.textContent = ROUTE_TRANSPORT_LABELS[template.transport] ?? template.transport;
    titleRow.append(transport);
    card.append(titleRow);

    const stops = el('p', 'template-stops');
    stops.textContent = formatTemplateStops(template);
    card.append(stops);

    const meta = el('p', 'template-meta');
    meta.textContent =
      `Classes: ${formatTemplateHints(template.vehicleClassHints)} · ` +
      `Consist: ${formatTemplateConsist(template.consistRecipe)}`;
    card.append(meta);

    const actions = el('div', 'template-actions');
    const buttons: Array<[string, string, string]> = [
      ['apply-route', 'Apply to route', 'template-apply-route'],
      ['apply-group', 'Apply to group', 'template-apply-group'],
      ['edit-template', 'Edit', 'template-edit'],
      ['delete-template', 'Delete', 'template-delete'],
    ];
    for (const [action, label, className] of buttons) {
      const button = el('button', `template-action ${className}`);
      button.type = 'button';
      button.dataset.action = action;
      button.dataset.templateId = String(template.id);
      button.textContent = label;
      actions.append(button);
    }
    card.append(actions);
    return card;
  }
}

export function createRouteTemplatesPanel(
  callbacks: RouteTemplatesCallbacks = {},
): RouteTemplatesPanel {
  return new RouteTemplatesPanel(callbacks);
}

// UI-061: shared live wiring for route template actions. The Routes panel and the order panel use
// the same saved-template source; this factory keeps selection checks, error toasts and refresh
// outside main.ts so the behavior is testable without the browser entry point.
export interface RouteTemplateActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface RouteTemplateActionSource {
  getTemplates(): readonly RouteTemplate[];
  saveRouteAsTemplate(routeId: number): RouteTemplateActionResult;
  applyTemplateToRoute(templateId: number, routeId: number): RouteTemplateActionResult;
  applyTemplateToGroup(templateId: number, groupId: number): RouteTemplateActionResult;
  editTemplate(templateId: number, patch: { name: string }): RouteTemplateActionResult;
  deleteTemplate(templateId: number): RouteTemplateActionResult;
}

export interface RouteTemplateActionHost {
  // Saved template source, usually the live order wiring controller, or null before it is ready.
  readonly source: () => RouteTemplateActionSource | null;
  readonly selectedRouteId: () => number | null;
  readonly selectedGroupId: () => number | null;
  // Ask the player for a new template name, or return null to cancel the edit.
  readonly askTemplateName?: (currentName: string) => string | null;
  readonly notify: (text: string, kind: 'info' | 'error') => void;
  // Called after every action runs so live finance and template views refresh.
  readonly refresh?: () => void;
}

export function createRouteTemplatesWiring(host: RouteTemplateActionHost): RouteTemplatesCallbacks {
  const run = (action: () => RouteTemplateActionResult | null, fallback: string): void => {
    const outcome = action();
    if (outcome === null) host.notify('Route templates are not ready.', 'error');
    else if (!outcome.ok) host.notify(outcome.error ?? fallback, 'error');
    if (host.refresh) host.refresh();
  };
  return {
    onCreateTemplate: () => {
      const routeId = host.selectedRouteId();
      if (routeId === null) {
        host.notify('Select a route to save as a template.', 'info');
        return;
      }
      run(() => host.source()?.saveRouteAsTemplate(routeId) ?? null, 'Save template failed.');
    },
    onApplyToRoute: (templateId) => {
      const routeId = host.selectedRouteId();
      if (routeId === null) {
        host.notify('Select a route to apply the template to.', 'info');
        return;
      }
      run(
        () => host.source()?.applyTemplateToRoute(templateId, routeId) ?? null,
        'Apply template failed.',
      );
    },
    onApplyToGroup: (templateId) => {
      const groupId = host.selectedGroupId();
      if (groupId === null) {
        host.notify('Select a group to apply the template to.', 'info');
        return;
      }
      run(
        () => host.source()?.applyTemplateToGroup(templateId, groupId) ?? null,
        'Apply template failed.',
      );
    },
    onEditTemplate: (templateId) => {
      const source = host.source();
      const current = source?.getTemplates().find((template) => template.id === templateId) ?? null;
      if (!source || !current) {
        host.notify('Unknown route template.', 'error');
        return;
      }
      const ask = host.askTemplateName;
      const typed = ask ? ask(current.name) : null;
      if (typed === null || typed === undefined) return;
      run(() => host.source()?.editTemplate(templateId, { name: typed }) ?? null, 'Edit template failed.');
    },
    onDeleteTemplate: (templateId) => {
      run(() => host.source()?.deleteTemplate(templateId) ?? null, 'Delete template failed.');
    },
  };
}
