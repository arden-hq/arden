import { expect, test } from "bun:test";
import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { approvalDecisionLabels } from "../src/domain/approval/approvalDecision";
import type { ApprovalState } from "../src/stores/activity-types";

const secretCard = (labels: Partial<ApprovalPresentation>): ApprovalPresentation => ({
  title: "Sign in to github.com",
  fields: [
    { label: APPROVAL_FIELD_LABEL.site, value: "https://github.com" },
    { label: APPROVAL_FIELD_LABEL.secret, value: "password" }
  ],
  ...labels
});

const pending = (toolName: string, presentation?: ApprovalPresentation): ApprovalState => ({
  toolId: "tool-1",
  toolName,
  status: "pending",
  presentation,
  path: undefined,
  diff: undefined,
  preview: undefined,
  source: undefined,
  askedAt: undefined,
  runId: undefined,
  sessionId: undefined,
  action: undefined,
  rulePlaces: [],
  canAttachFolderToSpace: false,
  work: undefined
});

test("a password card shows the words the tool sent", () => {
  const labels = approvalDecisionLabels(
    pending("browser_ask_secret", secretCard({ approve_label: "Save", reject_label: "Not now" }))
  );
  expect(labels).toEqual({ approve: "Save", reject: "Not now" });
});

test("a password card with no words of its own keeps the default words", () => {
  expect(approvalDecisionLabels(pending("browser_ask_secret", secretCard({})))).toEqual({
    approve: "Allow once",
    reject: "Deny"
  });
});

test("another card ignores labels it was not built to show", () => {
  const labels = approvalDecisionLabels(
    pending("exec_command", { title: "Run a command", fields: [], approve_label: "Save" })
  );
  expect(labels).toEqual({ approve: "Allow once", reject: "Deny" });
});
