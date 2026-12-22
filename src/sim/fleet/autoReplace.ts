// Auto-replace and maintain-count for every transport kind. Plain TypeScript, no Three.js.
// Rules follow the FLT-015 fleet design section 10.3 and the section 12 amendment for FLT-009:
//
// - An auto-replace rule watches vehicles of one transport (trucks, trains, planes or boats) or
//   one named vehicle. It triggers by:
//   * age: the oldest unit has at least minAgeTicks,
//   * condition: the weakest unit has condition at most maxCondition,
//   * reliability: the weakest unit's effective reliability is at most maxReliability,
//   * era: the lead type's era is at most maxEra (the target must be a newer era).
// - The rule names a chosen target:
//   * vehicle: a truck, plane or boat type; the old vehicle is sold and a new one is bought,
//   * consist: a whole train (new locomotive and wagon recipe) bought new and the old train sold,
//   * loco: the train keeps its wagons and replaces only its locomotive,
//   * wagons: the train keeps its locomotive and replaces its whole wagon set,
//   * wagon: the train replaces one wagon by index, or every wagon of one source type.
// - Whole vehicle replacement (vehicle and consist scopes) uses the FLT-002 buy and ECO-004
//   resale-with-sale actions at a depot of the matching kind. The new vehicle keeps the old
//   name, route, group and order index, so its route assignment is preserved. The buy must be
//   covered by current cash; the old vehicle resale is credited by the sale.
// - Train unit replacement (loco, wagons and wagon scopes) swaps units inside the same vehicle,
//   so route, group, order index and tile stay untouched. Cost is the full new unit price;
//   resale is the ECO-004 value of each replaced old unit (trade-in counts toward the cost).
//   New units start at condition 1, zero mileage and zero age.
// - Every automated buy is a vehicle_purchase ledger entry and every sale or trade-in is a
//   vehicle_sale ledger entry (ECO-001), with cash and ledger kept in balance.
// - Refused replacements change nothing: wrong or unknown depot, no free depot bay for a new
//   vehicle, short cash, unknown vehicle, in-transit or busy vehicle, vehicle in service or
//   sold, carried cargo, bad trigger/target/note/state, and the legacy single-truck mirror.
// - Maintain-count keeps up to N vehicles of a template on a route. When vehicles are missing,
//   it buys one at the rule depot while cash allows and a free bay exists, with a route group
//   joined by the normal buy action and a vehicle_purchase ledger entry.
//
// State shape: the rule book lives in the optional extra root field `autoReplace` as
// { rules: AutoReplaceRule[], maintain: MaintainCountRule[] }. Rule IDs come from
// GameState.nextId. Save v8/v9 validation preserves extra root fields, so the book round-trips

export { AUTO_REPLACE_RULES, AUTO_REPLACE_SCOPES } from './autoReplace/types';
export type {
  AutoReplaceOptions,
  AutoReplaceTrigger,
  AutoReplaceScope,
  AutoReplaceTarget,
  AutoReplaceRuleInput,
  AutoReplaceRule,
  MaintainCountRuleInput,
  MaintainCountRule,
  AutoReplaceBook,
  AutoReplaceRuleResult,
  MaintainCountRuleResult,
  TriggerEvaluation,
  AutoReplaceChange,
  AutoReplaceQuote,
  ReplaceVehicleRequest,
  AutoReplaceActionResult,
  AutoReplaceOutcome,
  AutoReplaceRunResult,
  MaintainCountOutcome,
  MaintainCountRunResult,
} from './autoReplace/types';
export {
  parseAutoReplaceTrigger,
  evaluateAutoReplaceTrigger,
  isReplaceDue,
  getAutoReplaceRules,
  getMaintainCountRules,
  addAutoReplaceRule,
  removeAutoReplaceRule,
  addMaintainCountRule,
  removeMaintainCountRule,
} from './autoReplace/rules';
export { checkReplaceVehicle, replaceVehicle, runAutoReplace, runMaintainCount, validateAutoReplace } from './autoReplace/runtime';
