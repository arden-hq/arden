import { expect, test } from "bun:test";
import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { approvalDecisionLabels } from "../src/domain/approval/approvalDecision";
import type { ApprovalState } from "../src/stores/activity-types";
import { plainField, presentationOf, textOf } from "./approvalPresentationFixture";

const secretCard = (labels: Partial<ApprovalPresentation>): ApprovalPresentation =>
  presentationOf({
    title: "Sign in to github.com",
    fields: [
      plainField(APPROVAL_FIELD_LABEL.site, "https://github.com"),
      plainField(APPROVAL_FIELD_LABEL.secret, "password")
    ],
    ...labels
  });

const pending = (toolName: string, presentation: ApprovalPresentation | null = null): ApprovalState => ({
  toolId: "tool-1",
  toolName,
  status: "pending",
  presentation,
  path: null,
  diff: null,
  preview: null,
  source: null,
  askedAt: null,
  runId: null,
  sessionId: null,
  action: "",
  rulePlaces: [],
  canAttachFolderToSpace: false,
  work: null
});

test("a password card shows the words the tool sent", () => {
  const labels = approvalDecisionLabels(
    pending(
      "browser_ask_secret",
      secretCard({ approve_label: textOf("Save"), reject_label: textOf("Not now") })
    )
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
    pending("exec_command", presentationOf({ title: "Run a command", approve_label: textOf("Save") }))
  );
  expect(labels).toEqual({ approve: "Allow once", reject: "Deny" });
});
