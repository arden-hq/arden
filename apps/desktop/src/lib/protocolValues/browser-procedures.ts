import type {
  BrowserProcedureList,
  BrowserProcedureSummary
} from "@arden-hq/protocol/browser-procedures";

export const BROWSER_PROCEDURE_STATUS = {
  suspended: "suspended",
  disabled: "disabled",
  accepted: "accepted",
  candidate: "candidate"
} as const satisfies Record<string, BrowserProcedureSummary["status"]>;

export const BROWSER_PROCEDURE_JOB_STATUS = {
  failed: "failed",
  pending: "pending",
  running: "running"
} as const satisfies Record<string, BrowserProcedureList["jobs"][number]["status"]>;
