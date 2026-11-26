import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_FILE_CHANGE_MODE,
  APPROVAL_VAULT_KEY_MODE,
  MAIL_EDIT_BODY_KEY,
  MAIL_EDIT_FIELD,
  PRESENTATION_BODY,
  PREVIOUS_VALUE,
  type ApprovalActionsDescriptor
} from "@arden-hq/protocol/chat";
import { ApprovalDecisionRow } from "../src/components/domain/ApprovalDecisionRow";
import { ApprovalPresentationDetails } from "../src/components/ui/ApprovalPresentationDetails";
import { presentationSays } from "../src/domain/approval/approvalFields";
import { ApprovalBanner } from "../src/features/chat/components/ApprovalBanner";
import { approvalFromEvent, approvalFromRun, approvalFromSnapshot } from "../src/domain/approval/approvalSnapshot";
import type { ApprovalState } from "../src/stores/activity-types";
import { plainField, presentationOf, textOf } from "./approvalPresentationFixture";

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
  allows_shortcut: true,
  detail: { kind: APPROVAL_CARD_DETAIL.none },
  ...overrides
});

const pending = (
  overrides: Partial<ApprovalState> = {},
  actions: ApprovalActionsDescriptor = descriptor()
): ApprovalState => ({
  toolId: "tool-1",
  toolName: "unknown_tool",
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

test("presentationSays returns false for an empty tagged presentation and true when any content is present", () => {
  expect(presentationSays(presentationOf({ title: "Only a title" }))).toBe(false);
  expect(
    presentationSays(presentationOf({ title: "With subject", subject: textOf("Summary") }))
  ).toBe(true);
  expect(
    presentationSays(
      presentationOf({ title: "With field", fields: [plainField("Path", "notes.md")] })
    )
  ).toBe(true);
  expect(
    presentationSays(
      presentationOf({
        title: "With body",
        body: {
          kind: PRESENTATION_BODY.body,
          label: "Command",
          text: "ls",
          before: { kind: PREVIOUS_VALUE.none }
        }
      })
    )
  ).toBe(true);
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
            standing: [],
            allows_shortcut: false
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

test("ApprovalBanner and ApprovalPresentationDetails render all card variants and enforce allows_shortcut solely from approval.actions", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  Reflect.set(window, "ardenDesktop", { vault: { canPayWithCard: async () => true } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    const renderDocked = async (approval: ApprovalState): Promise<string> => {
      await act(async () => {
        root.render(createElement(ApprovalBanner, { docked: { approval, shortcut: true } }));
      });
      return host.innerHTML;
    };

    const commandHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Run git status" }) },
        descriptor({
          headline: "Run git status",
          detail: {
            kind: APPROVAL_CARD_DETAIL.command,
            cwd: "/tmp",
            access: "host",
            command: "git status",
            running: null,
            warnings: ["Touches working tree"]
          }
        })
      )
    );
    expect(commandHtml).toContain("git status");
    expect(commandHtml).toContain("Touches working tree");
    expect(commandHtml).toContain('aria-label="Command"');
    expect(commandHtml).toContain("aria-keyshortcuts=");

    const outcomeBlockedHtml = await renderDocked(
      pending(
        {},
        descriptor({
          kind: APPROVAL_ACTION_KIND.outcome,
          headline: "Did this tool complete?",
          primary: { label: "It completed", decision: APPROVAL_ACTION_DECISION.approve },
          reject: { label: "It did not complete", decision: APPROVAL_ACTION_DECISION.reject },
          allows_shortcut: false
        })
      )
    );
    expect(outcomeBlockedHtml).toContain("Did this tool complete?");
    expect(outcomeBlockedHtml).not.toContain("aria-keyshortcuts=");

    const fileCreateHtml = await renderDocked(
      pending(
        {},
        descriptor({
          headline: "Create notes.md?",
          detail: {
            kind: APPROVAL_CARD_DETAIL.fileChange,
            mode: APPROVAL_FILE_CHANGE_MODE.created,
            name: "notes.md",
            directory: "src/",
            meta: "new file, 2 lines",
            content: "hello\nworld"
          }
        })
      )
    );
    expect(fileCreateHtml).toContain("Create notes.md?");
    expect(fileCreateHtml).toContain("new file, 2 lines");
    expect(fileCreateHtml).toContain("hello");

    const fileEditHtml = await renderDocked(
      pending(
        { diff: "@@ -1,1 +1,1 @@\n-old\n+new" },
        descriptor({
          headline: "Edit notes.md?",
          detail: {
            kind: APPROVAL_CARD_DETAIL.fileChange,
            mode: APPROVAL_FILE_CHANGE_MODE.changed,
            name: "notes.md",
            directory: "src/",
            meta: "1 line changes"
          }
        })
      )
    );
    expect(fileEditHtml).toContain("Edit notes.md?");
    expect(fileEditHtml).toContain("1 line changes");

    const siteSecretHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Sign in to github.com" }) },
        descriptor({
          headline: "Sign in to github.com",
          primary: { label: "Save password", decision: APPROVAL_ACTION_DECISION.approve },
          reject: { label: "Not now", decision: APPROVAL_ACTION_DECISION.reject },
          allows_shortcut: false,
          detail: {
            kind: APPROVAL_CARD_DETAIL.siteSecret,
            origin: "https://github.com",
            host: "github.com",
            name: "password",
            purpose: "Log in to PRs"
          }
        })
      )
    );
    expect(siteSecretHtml).toContain("Log in to PRs");
    expect(siteSecretHtml).toContain('aria-label="Password for github.com"');
    expect(siteSecretHtml).not.toContain("aria-keyshortcuts=");

    const vaultKeyAskHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Add a todoist key" }) },
        descriptor({
          headline: "Add a todoist key",
          primary: { label: "Save key", decision: APPROVAL_ACTION_DECISION.approve },
          reject: { label: "Not now", decision: APPROVAL_ACTION_DECISION.reject },
          allows_shortcut: false,
          detail: {
            kind: APPROVAL_CARD_DETAIL.vaultKey,
            mode: APPROVAL_VAULT_KEY_MODE.ask,
            name: "todoist",
            addresses: ["api.todoist.com"],
            reason: "Manage tasks"
          }
        })
      )
    );
    expect(vaultKeyAskHtml).toContain("Manage tasks");
    expect(vaultKeyAskHtml).toContain('aria-label="todoist key"');
    expect(vaultKeyAskHtml).not.toContain("aria-keyshortcuts=");

    const vaultKeyUseHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Use your todoist key?" }) },
        descriptor({
          headline: "Use your todoist key?",
          allows_shortcut: true,
          detail: {
            kind: APPROVAL_CARD_DETAIL.vaultKey,
            mode: APPROVAL_VAULT_KEY_MODE.use,
            name: "todoist",
            addresses: ["api.todoist.com"],
            reason: null
          }
        })
      )
    );
    expect(vaultKeyUseHtml).toContain("Arden sends it only to api.todoist.com.");

    const cardPayHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Pay $84.20 at booking.com?" }) },
        descriptor({
          headline: "Pay $84.20 at booking.com?",
          primary: { label: "Pay with Touch ID", decision: APPROVAL_ACTION_DECISION.approve },
          allows_shortcut: false,
          detail: {
            kind: APPROVAL_CARD_DETAIL.vaultCardPay,
            card: "Visa 4242",
            card_id: "card-1",
            shop: "https://booking.com",
            shop_host: "booking.com",
            tab_ref: "tab-1",
            amount: "84.20",
            currency: "USD",
            reason: "Book hotel"
          }
        })
      )
    );
    expect(cardPayHtml).toContain("Visa 4242");
    expect(cardPayHtml).toContain("Book hotel");
    expect(cardPayHtml).not.toContain("aria-keyshortcuts=");

    const cardFrameHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Give your card to js.stripe.com?" }) },
        descriptor({
          headline: "Give your card to js.stripe.com?",
          allows_shortcut: false,
          detail: {
            kind: APPROVAL_CARD_DETAIL.vaultCardFrame,
            card: "Visa 4242",
            card_id: "card-1",
            shop: "https://booking.com",
            shop_host: "booking.com",
            tab_ref: "tab-1",
            frame: "https://js.stripe.com",
            frame_host: "js.stripe.com"
          }
        })
      )
    );
    expect(cardFrameHtml).toContain("The card fields on booking.com come from js.stripe.com.");

    const mailHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Send this email?" }) },
        descriptor({
          headline: "Send this email?",
          primary: { label: "Send", decision: APPROVAL_ACTION_DECISION.approve },
          reject: { label: "Discard", decision: APPROVAL_ACTION_DECISION.reject },
          editable: true,
          detail: {
            kind: APPROVAL_CARD_DETAIL.mail,
            from: "me@example.com",
            to: ["tom@example.com"],
            cc: ["copy@example.com"],
            subject: "Weekly sync",
            body: "See you tomorrow",
            edit: {
              account: "me@example.com",
              fields: [MAIL_EDIT_FIELD.subject, MAIL_EDIT_FIELD.body],
              body_key: MAIL_EDIT_BODY_KEY.body,
              subject: "Weekly sync",
              body: "See you tomorrow",
              omit_attachments: []
            }
          }
        })
      )
    );
    expect(mailHtml).toContain("Email draft");
    expect(mailHtml).toContain("tom@example.com");
    expect(mailHtml).toContain("Weekly sync");

    const calendarHtml = await renderDocked(
      pending(
        { presentation: presentationOf({ title: "Create this event?" }) },
        descriptor({
          headline: "Create this event?",
          primary: { label: "Create", decision: APPROVAL_ACTION_DECISION.approve },
          reject: { label: "Cancel", decision: APPROVAL_ACTION_DECISION.reject },
          detail: {
            kind: APPROVAL_CARD_DETAIL.calendar,
            account: "work@example.com",
            heading: "Design Review",
            fields: [plainField("When", "Tomorrow 10:00")]
          }
        })
      )
    );
    expect(calendarHtml).toContain("Design Review");
    expect(calendarHtml).toContain("Tomorrow 10:00");
    expect(calendarHtml).toContain("work@example.com");

    const emptyDetailsHtml = renderToStaticMarkup(
      createElement(ApprovalPresentationDetails, {
        detail: { kind: APPROVAL_CARD_DETAIL.none },
        presentation: presentationOf({ title: "Empty presentation" })
      })
    );
    expect(emptyDetailsHtml).toBe("");
  } finally {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    await GlobalRegistrator.unregister();
  }
});

test("approval snapshots thread actions identically from event, runtime snapshot, and run approval", () => {
  const actions = descriptor({
    headline: "Create this event?",
    primary: { label: "Create and invite", decision: APPROVAL_ACTION_DECISION.approve },
    reject: { label: "Cancel", decision: APPROVAL_ACTION_DECISION.reject },
    editable: true,
    allows_shortcut: true,
    detail: {
      kind: APPROVAL_CARD_DETAIL.calendar,
      account: "work@example.com",
      heading: "Sync",
      fields: []
    }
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
