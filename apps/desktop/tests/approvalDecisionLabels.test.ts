import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  type ApprovalActionsDescriptor
} from "@arden-hq/protocol/chat";
import { ApprovalDecisionRow } from "../src/components/domain/ApprovalDecisionRow";
import {
  approvalDecisionChoices,
  approvalDecisionLabels
} from "../src/domain/approval/approvalDecision";
import { approvalFromEvent, approvalFromRun, approvalFromSnapshot } from "../src/domain/approval/approvalSnapshot";
import { approvalHeadline } from "../src/domain/approval/approvalVerbs";
import type { ApprovalState } from "../src/stores/activity-types";
import { presentationOf } from "./approvalPresentationFixture";

const descriptor = (
  overrides: Partial<ApprovalActionsDescriptor> = {}
): ApprovalActionsDescriptor => ({
  kind: APPROVAL_ACTION_KIND.permission,
  headline: "Allow “Exec command”?",
  primary: { label: "Allow once", decision: APPROVAL_ACTION_DECISION.approve },
  reject: { label: "Deny", decision: APPROVAL_ACTION_DECISION.reject },
  standing: [],
  alternative: { kind: APPROVAL_ALTERNATIVE.none },
  editable: false,
  ...overrides
});

const pending = (
  overrides: Partial<ApprovalState> = {},
  actions: ApprovalActionsDescriptor = descriptor()
): ApprovalState => ({
  toolId: "tool-1",
  toolName: "exec_command",
  status: "pending",
  presentation: null,
  path: null,
  diff: null,
  preview: null,
  source: "run",
  askedAt: null,
  runId: "run-1",
  sessionId: "session-1",
  action: "execute",
  rulePlaces: [],
  canAttachFolderToSpace: false,
  work: null,
  actions,
  ...overrides
});

test("approvalDecisionLabels, approvalDecisionChoices, and approvalHeadline read directly from approval.actions regardless of toolName or deferred source", () => {
  const deferredEditableMail = pending(
    {
      toolName: "email_send",
      source: "deferred",
      presentation: presentationOf({ title: "Send this email?" })
    },
    descriptor({
      headline: "Send this email?",
      primary: { label: "Send", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "Discard", decision: APPROVAL_ACTION_DECISION.reject },
      standing: [],
      alternative: {
        kind: APPROVAL_ALTERNATIVE.offered,
        label: "Save draft",
        decision: APPROVAL_ACTION_DECISION.saveDraft
      },
      editable: true
    })
  );

  expect(approvalHeadline(deferredEditableMail)).toBe("Send this email?");
  expect(approvalDecisionLabels(deferredEditableMail)).toEqual({
    approve: "Send",
    reject: "Discard"
  });
  expect(approvalDecisionChoices(deferredEditableMail)).toEqual({
    kind: APPROVAL_ACTION_KIND.permission,
    always: []
  });

  const outcome = pending(
    { toolName: "file_write", action: "write" },
    descriptor({
      kind: APPROVAL_ACTION_KIND.outcome,
      headline: "Did this tool complete?",
      primary: { label: "It completed", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "It did not complete", decision: APPROVAL_ACTION_DECISION.reject },
      standing: []
    })
  );

  expect(approvalHeadline(outcome)).toBe("Did this tool complete?");
  expect(approvalDecisionLabels(outcome)).toEqual({
    approve: "It completed",
    reject: "It did not complete"
  });
  expect(approvalDecisionChoices(outcome)).toEqual({
    kind: APPROVAL_ACTION_KIND.outcome,
    always: []
  });

  const commandWithStanding = pending(
    { toolName: "unknown_tool", source: "deferred" },
    descriptor({
      headline: "Run git status",
      standing: [
        { label: "git status in Arden", decision: APPROVAL_ACTION_DECISION.alwaysAllow },
        { label: "git status everywhere", decision: APPROVAL_ACTION_DECISION.alwaysAllowEverywhere }
      ]
    })
  );

  expect(approvalDecisionChoices(commandWithStanding)).toEqual({
    kind: APPROVAL_ACTION_KIND.permission,
    always: [
      { label: "git status in Arden", decision: APPROVAL_ACTION_DECISION.alwaysAllow },
      { label: "git status everywhere", decision: APPROVAL_ACTION_DECISION.alwaysAllowEverywhere }
    ]
  });

  expect(approvalDecisionLabels(undefined)).toEqual({
    approve: "Allow once",
    reject: "Deny"
  });
});

test("ApprovalDecisionRow renders primary, reject, and standing buttons directly from approval.actions", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  try {
    const html = renderToStaticMarkup(
      createElement(ApprovalDecisionRow, {
        approval: pending(
          { toolName: "browser_ask_secret" },
          descriptor({
            headline: "Sign in to github.com",
            primary: { label: "Save password", decision: APPROVAL_ACTION_DECISION.approve },
            reject: { label: "Not now", decision: APPROVAL_ACTION_DECISION.reject },
            standing: []
          })
        ),
        onDecision: () => undefined
      })
    );
    expect(html).toContain("Save password");
    expect(html).toContain("Not now");
    expect(html).not.toContain("Always allow");

    const withStandingHtml = renderToStaticMarkup(
      createElement(ApprovalDecisionRow, {
        approval: pending(
          { toolName: "file_write" },
          descriptor({
            headline: "Create notes.md?",
            primary: { label: "Allow once", decision: APPROVAL_ACTION_DECISION.approve },
            reject: { label: "Deny", decision: APPROVAL_ACTION_DECISION.reject },
            standing: [
              { label: "In this Space", decision: APPROVAL_ACTION_DECISION.allowForSpace }
            ]
          })
        ),
        onDecision: () => undefined
      })
    );
    expect(withStandingHtml).toContain("Allow once");
    expect(withStandingHtml).toContain("Deny");
    expect(withStandingHtml).toContain("Always allow");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("approval snapshots thread actions identically from event, runtime snapshot, and run approval", () => {
  const actions = descriptor({
    headline: "Create this event?",
    primary: { label: "Create and invite", decision: APPROVAL_ACTION_DECISION.approve },
    reject: { label: "Cancel", decision: APPROVAL_ACTION_DECISION.reject },
    editable: true
  });

  const fromEvent = approvalFromEvent({
    type: "approval_needed",
    tool_id: "t-1",
    asked: { kind: "recorded", at: "2026-11-26T10:00:00.000Z" },
    name: "calendar_create_event",
    preview: { kind: "no_preview" },
    diff: { kind: "no_diff" },
    run_id: "r-1",
    session_id: "s-1",
    action: "write",
    rule_places: [],
    can_attach_folder_to_space: false,
    grant_folder: { kind: "none" },
    card: { kind: "plain" },
    decision_route: { source_kind: "deferred", source_session_id: "s-1", basis: "source_v1" },
    asker: { kind: "chat" },
    actions
  });

  const fromSnapshot = approvalFromSnapshot({
    tool_id: "t-1",
    source: "deferred",
    tool_name: "calendar_create_event",
    preview: { kind: "no_preview" },
    diff: { kind: "no_diff" },
    status: "pending",
    requested_at: "2026-11-26T10:00:00.000Z",
    run_id: "r-1",
    session_id: "s-1",
    action: "write",
    rule_places: [],
    can_attach_folder_to_space: false,
    grant_folder: { kind: "none" },
    card: { kind: "plain" },
    asker: { kind: "chat" },
    actions
  });

  const fromRun = approvalFromRun({
    at: "2026-11-26T10:00:00.000Z",
    run_id: "r-1",
    session_id: "s-1",
    destination_session_id: "s-1",
    asker: { kind: "chat" },
    tool_call_id: "t-1",
    decision_delivery: "deferred",
    kind: "tool_approval",
    connection: { kind: "none" },
    tool_name: "calendar_create_event",
    action: "write",
    preview: { kind: "no_preview" },
    description: { kind: "none" },
    detail: { kind: "none" },
    subject: { kind: "none" },
    card: { kind: "plain" },
    diff: { kind: "no_diff" },
    rule_places: [],
    can_attach_folder_to_space: false,
    grant_folder: { kind: "none" },
    actions
  });

  expect(fromEvent.actions).toEqual(actions);
  expect(fromSnapshot.actions).toEqual(actions);
  expect(fromRun.actions).toEqual(actions);
});
