export interface SimEvent<T = unknown> {
  type: string;
  tick?: number;
  payload?: T;
}

export interface Action<T = unknown> {
  type: string;
  payload?: T;
}

export interface SimModuleContext {
  state: unknown;
  emit(event: SimEvent): void;
}

export interface SimModule {
  id: string;
  register?(ctx: SimModuleContext): void;
  tick?(ctx: SimModuleContext): void;
  handleAction?(action: Action, ctx: SimModuleContext): void;
}
