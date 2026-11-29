export const LOAD_PHASE = {
  idle: "idle",
  loading: "loading",
  ready: "ready",
  empty: "empty",
  error: "error",
  failed: "failed"
} as const;
export type LoadView =
  | typeof LOAD_PHASE.error
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.empty
  | typeof LOAD_PHASE.ready;

export type RemotePhase =
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;

export interface RemoteEntry<V> {
  readonly value: V;
  readonly phase: RemotePhase;
  readonly error?: string;
}

export interface RemoteRead<V> {
  readonly entry: RemoteEntry<V> | null;
  readonly initialRead: boolean;
}

export function loadView({
  error,
  loading,
  empty = false
}: {
  error: boolean;
  loading: boolean;
  empty?: boolean;
}): LoadView {
  if (error) return LOAD_PHASE.error;
  if (loading) return LOAD_PHASE.loading;
  return empty ? LOAD_PHASE.empty : LOAD_PHASE.ready;
}
