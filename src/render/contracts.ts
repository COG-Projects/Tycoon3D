export interface RenderLayer {
  id: string;
  order?: number;
  init?(context: unknown): void;
  update?(context: unknown, dt: number): void;
  dispose?(): void;
}
