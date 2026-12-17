import type { Simulation } from '../../sim/simulation';
import { HudPanelGroup, readHudSnapshot, type RoadMode, type Tool } from './panels';
import { CursorInfoPanel } from '../panels/cursorInfo';
import { OrdersPanel, ProfitPanel, TruckPanel } from '../panels/ordersPanel';
import { ToastPanel } from '../panels/toast';
import { ToolbarPanel } from '../panels/toolbar';
import { TopBarPanel } from '../panels/topBar';

export interface HudCallbacks {
  onTool: (tool: Tool) => void;
  onSpeed: (speed: number) => void;
  onSave: () => void;
  onLoad: () => void;
  onRoadMode: (mode: RoadMode) => void;
  onOrderAdd: () => void;
  onOrderRemove: (index: number) => void;
  onOrderMove: (index: number, dir: -1 | 1) => void;
  onOrderLoad: (index: number) => void;
  onOrdersClear: () => void;
}

// The HTML user interface over the 3D view. Each panel lives in its own module
// and receives the same frozen HUD snapshot through the shared HudPanel contract.
export class Hud {
  private readonly topBar: TopBarPanel;
  private readonly toolbar: ToolbarPanel;
  private readonly cursorInfo: CursorInfoPanel;
  private readonly toastPanel: ToastPanel;
  private readonly panels: HudPanelGroup;

  constructor(callbacks: HudCallbacks) {
    this.topBar = new TopBarPanel(callbacks);
    this.toolbar = new ToolbarPanel(callbacks);
    const truck = new TruckPanel();
    const profit = new ProfitPanel();
    const orders = new OrdersPanel(callbacks);
    this.cursorInfo = new CursorInfoPanel();
    this.toastPanel = new ToastPanel();
    this.panels = new HudPanelGroup([
      this.topBar,
      this.toolbar,
      truck,
      profit,
      orders,
      this.cursorInfo,
      this.toastPanel,
    ]);
  }

  panelIds(): string[] {
    return this.panels.ids();
  }

  setTool(tool: Tool): void {
    this.toolbar.setTool(tool);
  }

  setSpeed(speed: number): void {
    this.topBar.setSpeed(speed);
  }

  setLoadAvailable(available: boolean): void {
    this.topBar.setLoadAvailable(available);
  }

  setRoadPanel(visible: boolean): void {
    this.toolbar.setRoadPanel(visible);
  }

  setRoadMode(mode: RoadMode): void {
    this.toolbar.setRoadMode(mode);
  }

  showCursorInfo(text: string, clientX: number, clientY: number): void {
    this.cursorInfo.showCursorInfo(text, clientX, clientY);
  }

  hideCursorInfo(): void {
    this.cursorInfo.hideCursorInfo();
  }

  toast(text: string, kind: 'info' | 'error' = 'info'): void {
    this.toastPanel.toast(text, kind);
  }

  update(sim: Simulation): void {
    this.panels.update(readHudSnapshot(sim));
  }
}
