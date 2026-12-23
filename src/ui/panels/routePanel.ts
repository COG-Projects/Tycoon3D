// UI-005 route and group manager panel. Implementation lives in cohesive modules under
// ./routePanel/. This file keeps every public export of the original module as a re-export.

export { GROUP_COLOR_OPTIONS } from './routePanel/types';
export type {
  RouteGroupEdit,
  RoutePanelActions,
  RoutePanelGroupRouteView,
  RoutePanelGroupVehicleView,
  RoutePanelGroupView,
  RoutePanelInput,
  RoutePanelMessage,
  RoutePanelOutcome,
  RoutePanelSharedOrderView,
  RoutePanelView,
} from './routePanel/types';
export { buildRoutePanelView } from './routePanel/view';
export { RoutePanel, createRoutePanel } from './routePanel/panel';
