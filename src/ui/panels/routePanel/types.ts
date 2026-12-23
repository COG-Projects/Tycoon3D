import type { TransportKind } from '../../../sim/fleet/types';
import type { RouteFinanceView, RouteManagerSource } from '../../../sim/routes/manager';

// UI-005 route panel constants, view models and callback contracts.

export const GROUP_COLOR_OPTIONS = [
  { value: null, label: 'No color' },
  { value: 0xd94f4f, label: 'Red' },
  { value: 0xe07b39, label: 'Orange' },
  { value: 0xd8c14a, label: 'Yellow' },
  { value: 0x4f9d5d, label: 'Green' },
  { value: 0x4f7fd9, label: 'Blue' },
  { value: 0x8a5fd9, label: 'Purple' },
] as const satisfies readonly { readonly value: number | null; readonly label: string }[];

// --- View models ---

export interface RoutePanelGroupRouteView {
  readonly routeId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly transportIcon: string;
  readonly orderCount: number;
  readonly sharesOrders: boolean;
}

export interface RoutePanelGroupVehicleView {
  readonly vehicleId: number;
  readonly name: string;
  readonly transport: TransportKind;
  readonly transportLabel: string;
  readonly transportIcon: string;
}

export interface RoutePanelSharedOrderView {
  readonly index: number;
  readonly orderId: number;
  readonly stopId: number;
  readonly stopName: string;
  readonly kindLabel: string;
  readonly loadLabel: string;
  readonly statusLabel: string;
  readonly summary: string;
}

export interface RoutePanelGroupView {
  readonly groupId: number;
  readonly name: string;
  readonly color: number | null;
  readonly colorLabel: string;
  readonly routes: readonly RoutePanelGroupRouteView[];
  readonly vehicles: readonly RoutePanelGroupVehicleView[];
  readonly transportKinds: readonly TransportKind[];
  readonly transportIcons: string;
  readonly sharesOrders: boolean;
  readonly sharedOrders: readonly RoutePanelSharedOrderView[];
  readonly sharedOrderCount: number;
  // Stops across the group's member routes when the group does not share orders.
  readonly ownOrderCount: number;
  readonly income: number;
  readonly cost: number;
  readonly profit: number;
  readonly profitPerDay: number;
  readonly profitText: string;
  // Routes and vehicles that are not in this group yet (adding one moves it out of any group).
  readonly addableRoutes: readonly RoutePanelGroupRouteView[];
  readonly addableVehicles: readonly RoutePanelGroupVehicleView[];
  // Choices to start shared orders from: group member routes first, then the other routes.
  readonly shareSources: readonly RoutePanelGroupRouteView[];
}

export interface RoutePanelView {
  readonly routes: readonly RouteFinanceView[];
  readonly groups: readonly RoutePanelGroupView[];
  readonly totals: {
    readonly income: number;
    readonly cost: number;
    readonly profit: number;
  };
  readonly selectedRouteId: number | null;
  readonly selectedRoute: RouteFinanceView | null;
  readonly selectedGroupId: number | null;
  readonly selectedGroup: RoutePanelGroupView | null;
}

export interface RoutePanelInput {
  readonly source: RouteManagerSource;
  readonly selectedRouteId?: number | null;
  readonly selectedGroupId?: number | null;
}

// --- Actions (callbacks) ---

// An action returns nothing when it succeeds, or a refusal to show in the panel. A successful
// group creation may return the new groupId so the panel selects the new group.
export type RoutePanelOutcome =
  | { ok: boolean; error?: string; groupId?: number }
  | void;

export interface RouteGroupEdit {
  readonly name?: string;
  readonly color?: number | null;
}

export interface RoutePanelActions {
  onSelectRoute?: (routeId: number) => void;
  onSelectGroup?: (groupId: number) => void;
  // Create a group (FLT-005 createGroup).
  onCreateGroup?: (input: { name: string }) => RoutePanelOutcome;
  // Edit a group (FLT-005 renameGroup and setGroupColor).
  onEditGroup?: (groupId: number, edit: RouteGroupEdit) => RoutePanelOutcome;
  // Remove a group (FLT-005 removeGroup).
  onRemoveGroup?: (groupId: number) => RoutePanelOutcome;
  // Assign routes and vehicles to groups (FLT-005 add/remove membership).
  onAddRouteToGroup?: (groupId: number, routeId: number) => RoutePanelOutcome;
  onRemoveRouteFromGroup?: (groupId: number, routeId: number) => RoutePanelOutcome;
  onAddVehicleToGroup?: (groupId: number, vehicleId: number) => RoutePanelOutcome;
  onRemoveVehicleFromGroup?: (groupId: number, vehicleId: number) => RoutePanelOutcome;
  // Share the orders of a route with every group member, or stop sharing.
  onShareOrders?: (groupId: number, routeId: number) => RoutePanelOutcome;
  onStopSharing?: (groupId: number) => RoutePanelOutcome;
}

export interface RoutePanelMessage {
  readonly kind: 'error' | 'info';
  readonly text: string;
  readonly errors: readonly string[];
}
