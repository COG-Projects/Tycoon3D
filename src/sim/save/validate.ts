// Compatibility redirect: save validation now lives in src/save.ts and uses the current
// v14 validator. Older v5 to v13 saves are still migrated before validation there.
export { validateGameState, validateV14GameState } from '../../save';
