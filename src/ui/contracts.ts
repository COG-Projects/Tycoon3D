export interface UiPanel {
  id: string;
  mount?(root: HTMLElement): void;
  update?(state: unknown): void;
  unmount?(): void;
}
