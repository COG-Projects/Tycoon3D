import {
  createCompanyLivery,
  validateCompanyLivery,
  type CompanyLivery,
} from '../../data/vehicles/liveries';
import { SAVE_VERSION } from '../simulation';
import { isRecord, type SaveRecord } from './schema';

// v9 -> v10: persist the typed company livery on company.livery.
// Older saves without livery, or with invalid livery data, get the default company_red livery.
// Recipe runtime state and consumer demand state from v9 are kept unchanged.

export function normalizeCompanyLivery(raw: unknown): CompanyLivery {
  return validateCompanyLivery(raw) ?? createCompanyLivery();
}

export function migrateV9ToV10(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v9 save must be an object.');
  const company = isRecord(data.company) ? data.company : {};
  return {
    ...data,
    version: SAVE_VERSION,
    company: {
      ...company,
      livery: normalizeCompanyLivery(company.livery),
    },
  };
}
