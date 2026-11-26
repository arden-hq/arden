import type { ContextRun } from "@arden-hq/protocol/context";

export const CONTEXT_COMPACTION_RESPONSE_STATUS = {
  noSession: "no_session",
  nothingToCompact: "nothing_to_compact",
  alreadyOptimal: "already_optimal",
  compacted: "compacted"
} as const;

export const CONTEXT_STAGE_OUTCOME = {
  failed: "failed",
  completed: "completed",
  skipped: "skipped"
} as const satisfies Record<string, ContextRun["stages"][number]["outcome"]>;

export const MODEL_PHASE_TIMING_PHASE = {
  provider: "provider",
  compaction: "compaction",
  admission: "admission",
  preparation: "preparation",
  accounting: "accounting",
  checkpoint: "checkpoint"
} as const satisfies Record<string, ContextRun["phases"][number]["phase"]>;
