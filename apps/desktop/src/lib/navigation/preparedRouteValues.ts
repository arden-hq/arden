import { LOAD_PHASE } from "@/lib/data/loadView";
export type PreparedRouteState =
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.failed
  | typeof LOAD_PHASE.ready;
