export interface AudioCue {
  id: string;
  play?(context: unknown): void;
  stop?(): void;
}
