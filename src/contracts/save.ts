export interface SaveMigration {
  from: number;
  to: number;
  migrate(data: unknown): unknown;
}
