import { createCompanyLivery } from '../../data/vehicles/liveries';
import { SAVE_VERSION } from '../simulation';
import type { CompanyState } from '../types';

// Shared save schema constants and small guards for the migration files.
// v14 adds saved fleet views (fleetViews) to the save; v15 removes the legacy truck field.

export const CURRENT_SAVE_VERSION = SAVE_VERSION;
export const FIRST_SAVE_VERSION = 5;
export const SAVE_KEY_PREFIX = 'tycoon3d.save.v';
export const COMPANY_NAME = 'Tycoon Transport';

export type SaveRecord = Record<string, unknown>;

export function isRecord(v: unknown): v is SaveRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function createDefaultCompany(cash: number): CompanyState {
  return {
    id: 1,
    name: COMPANY_NAME,
    cash: Number.isFinite(cash) ? cash : 0,
    debt: 0,
    stats: {},
    livery: createCompanyLivery('company_red'),
  };
}
