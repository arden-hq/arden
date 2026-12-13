import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { quoted } from "@arden-hq/std/count";
import { readAmount } from "@arden-hq/std/vault-card";
import { gmailDraftsUrl, gmailThreadUrl } from "@/stores/gmail-receipt";
import { escapeInline } from "@/lib/markdown/inlineMarkup";
import { appDestinationHref } from "@/lib/navigation/appDestination";
import { activityOutcomeState, OUTCOME_LABEL } from "@/domain/activity/outcomeState";
import { toolDisplay } from "@/domain/tool-display";
import type { ActivityItem } from "@/stores";
import { TOOL_DISPLAY_CARD } from "@arden-hq/protocol/tools";
import type { ConnectionArrival } from "@arden-hq/protocol/chat";

export const DONE_TOOL = {
  mail: "mail",
  calendar: "calendar",
  payment: "payment",
  site: "site",
  automation: "automation",
  other: "other"
} as const;
export type DoneTool = (typeof DONE_TOOL)[keyof typeof DONE_TOOL];

export interface DoneAction {
  readonly lead: string;
  readonly at: string | null;
  readonly tool: DoneTool;
  readonly running: boolean;
}

const said = (
  lead: string,
  at: string | null = null,
  tool: DoneTool = DONE_TOOL.other,
  running = false
): DoneAction => ({ lead, at, tool, running });

const link = (text: string, href: string | null): string =>
  href === null ? escapeInline(text) : `[${escapeInline(text)}](${href})`;

export function connectionDoneAction(
  connection: Pick<ConnectionArrival, "outcome" | "server" | "at">
): DoneAction {
  const server = escapeInline(quoted(connection.server));
  return said(
    connection.outcome === "connected" ? `Connected ${server}` : `Not connected ${server}`,
    connection.at
  );
}

export function chatDoorDoneAction(
  verb: "Continued in" | "Sent to",
  name: string,
  sessionRef: string | null
): DoneAction {
  const place =
    sessionRef === null ? null : appDestinationHref({ kind: "session", session_ref: sessionRef });
  return said(`${verb} ${link(name, place)}`);
}

export function reviewedDoneAction(
  item: ActivityItem,
  choice: "allow" | "draft" | "deny"
): DoneAction | null {
  const decided = doneActionOf({
    ...item,
    approval: {
      by: "user",
      decision: choice === "deny" ? "rejected" : "approved",
      feedback: null,
      edits: []
    }
  });
  if (decided === null || choice !== "draft" || decided.tool !== DONE_TOOL.mail) return decided;
  const to = argument(item, "recipient");
  return said(
    `${to === null ? "Email" : `Email to ${escapeInline(to)}`}, saving as a draft`,
    null,
    DONE_TOOL.mail,
    true
  );
}

export function doneActionOf(item: ActivityItem): DoneAction | null {
  const approval = item.approval;
  if (approval?.by !== "user") return null;
  const display = toolDisplay(item.kind);
  const changes = approval.edits.length > 0;
  const withChanges = changes ? " with your changes" : "";
  if (display.mail !== undefined) {
    const saving = display.mail === "draft";
    const mail = (lead: string, at: string | null = null, running = false) =>
      said(lead, at, DONE_TOOL.mail, running);
    const to = argument(item, "recipient") ?? item.mailSent?.receipt.recipient ?? null;
    const plain = to === null ? "Email" : `Email to ${escapeInline(to)}`;
    if (approval.decision === "rejected") return mail(`${plain}, denied`);
    if (item.mailDraft !== null) {
      const name = link(to ?? "Email", gmailDraftsUrl(item.mailDraft));
      return mail(`${to === null ? name : `Email to ${name}`}, saved as a draft`);
    }
    if (item.mailSent !== null) {
      const { recipient, confirmed_at: at } = item.mailSent.receipt;
      return mail(
        `Email to ${link(recipient, gmailThreadUrl(item.mailSent))}, sent${withChanges}`,
        at
      );
    }
    switch (activityOutcomeState(item).label) {
      case OUTCOME_LABEL.running:
        return mail(saving ? `${plain}, saving as a draft` : `${plain}, sending`, null, true);
      case OUTCOME_LABEL.completed:
        return mail(`${plain}, allowed`);
      case OUTCOME_LABEL.uncertain:
        return mail(saving ? `${plain}, save unconfirmed` : `${plain}, not confirmed as sent`);
      case OUTCOME_LABEL.failed:
      case OUTCOME_LABEL.cancelled:
      case OUTCOME_LABEL.interrupted:
      case OUTCOME_LABEL.denied:
        return mail(saving ? `${plain}, draft not saved` : `${plain}, not sent`);
      case OUTCOME_LABEL.blocked:
      case OUTCOME_LABEL.awaitingApproval:
        return null;
    }
  }
  if (display.card === TOOL_DISPLAY_CARD.calendar)
    return calendarDone(item, approval.decision === "rejected", withChanges);
  if (display.card === TOOL_DISPLAY_CARD.vaultCardPay)
    return paymentDone(item, approval.decision === "rejected");
  if (display.card === TOOL_DISPLAY_CARD.vaultCardFrame) {
    const frame = hostOf(argument(item, "frame"));
    if (frame === null) return null;
    return said(
      escapeInline(
        approval.decision === "rejected"
          ? `${frame}, denied`
          : `${DECISION_WORD.allowed} ${frame} once`
      ),
      null,
      DONE_TOOL.site
    );
  }
  if (display.card === TOOL_DISPLAY_CARD.automation) {
    const created = item.automationCreated;
    if (created === null) {
      if (approval.decision !== "rejected") return null;
      const name = argument(item, "name");
      const note = approval.feedback === null ? "" : `: ${escapeInline(quoted(approval.feedback))}`;
      return said(
        `${escapeInline(name ?? "Automation")}, denied${note}`,
        null,
        DONE_TOOL.automation
      );
    }
    const place = appDestinationHref({
      kind: "automation",
      automation_ref: created.automationRef
    });
    return said(`Created ${link(created.name, place)}${withChanges}`, null, DONE_TOOL.automation);
  }
  return null;
}

function calendarDone(item: ActivityItem, denied: boolean, withChanges: string): DoneAction | null {
  const event = (word: string, running = false) =>
    said(
      `${escapeInline(argument(item, "title") ?? "Calendar event")}, ${word}`,
      null,
      DONE_TOOL.calendar,
      running
    );
  if (denied) return event("denied");
  switch (activityOutcomeState(item).label) {
    case OUTCOME_LABEL.running:
      return event("saving", true);
    case OUTCOME_LABEL.completed:
      return event(`saved${withChanges}`);
    case OUTCOME_LABEL.uncertain:
      return event("not confirmed as saved");
    case OUTCOME_LABEL.failed:
    case OUTCOME_LABEL.cancelled:
    case OUTCOME_LABEL.interrupted:
    case OUTCOME_LABEL.denied:
      return event("not saved");
    case OUTCOME_LABEL.blocked:
    case OUTCOME_LABEL.awaitingApproval:
      return null;
  }
}

function paymentDone(item: ActivityItem, denied: boolean): DoneAction | null {
  if (!denied) {
    const paid = item.cardPayment;
    return paid === null
      ? null
      : said(
          escapeInline(`Approved ${paid.amount} at ${paid.shop} with ${paid.card}`),
          null,
          DONE_TOOL.payment
        );
  }
  const amount = readAmount(argument(item, "amount") ?? "", argument(item, "currency") ?? "");
  const shop = hostOf(argument(item, "shop"));
  if (amount.kind !== "ok" || shop === null) return null;
  return said(escapeInline(`Pay ${amount.text} at ${shop}, denied`), null, DONE_TOOL.payment);
}

const hostOf = (origin: string | null): string | null =>
  origin !== null && URL.canParse(origin) ? new URL(origin).host : null;

function argument(item: ActivityItem, field: string): string | null {
  const value = parseCallArgs(item.args ?? undefined)?.[field];
  return typeof value === "string" && value !== "" ? value : null;
}
