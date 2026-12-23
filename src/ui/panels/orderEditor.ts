// UI-003 order editor with full load rules. Plain TypeScript and DOM APIs only, no Three.js.
//
// Implementation is split into cohesive modules under ./orderEditor/. This file keeps every
// public export of the original single-file module as a re-export.

export type {
  OrderAddRequest,
  OrderConditionalRequest,
  OrderEditorActions,
  OrderEditorCargoOption,
  OrderEditorConditionalBranchView,
  OrderEditorConditionalOption,
  OrderEditorConditionalRuleView,
  OrderEditorConditionalView,
  OrderEditorInput,
  OrderEditorMessage,
  OrderEditorOrderView,
  OrderEditorOutcome,
  OrderEditorRulePatch,
  OrderEditorStopOption,
  OrderEditorView,
  OrderEditorViewInput,
  OrderMoveRequest,
  OrderRemoveRequest,
  OrderUpdateRequest,
} from './orderEditor/types';
export {
  buildOrderEditorView,
  defaultOrderEditorCargoOptions,
  nextOrderId,
} from './orderEditor/view';
export { OrderEditorPanel, createOrderEditorPanel } from './orderEditor/panel';
