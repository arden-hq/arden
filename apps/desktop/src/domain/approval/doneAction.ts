import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { quoted } from "@arden-hq/std/count";
import { readAmount } from "@arden-hq/std/vault-card";
import { gmailDraftsUrl, gmailThreadUrl } from "@/stores/gmail-receipt";
import { escapeInline } from "@/lib/markdown/inlineMarkup";
import { appDestinationHref } from "@/lib/navigation/appDestination";
import { activityOutcomeState } from "@/domain/activity/outcomeState";
import { toolDisplay } from "@/domain/tool-display";
import type { ActivityItem } from "@/stores";

export interface DoneAction {
  readonly lead: string;
  readonly at?: string | undefined;
}

const link = (text: string, href: string | null): string =>
  href === null ? escapeInline(text) : `[${escapeInline(text)}](${href})`;

export function connectionDoneAction(connection: {
  readonly outcome: "connected" | "declined";
  readonly server: string;
  readonly at: string;
}): DoneAction {
  const server = escapeInline(quoted(connection.server));
  return {
    lead: connection.outcome === "connected" ? `Connected ${server}` : `Not connected ${server}`,
    at: connection.at
  };
}

export function chatDoorDoneAction(
  verb: "Continued in" | "Sent to",
  name: string,
  sessionRef: string | null
): DoneAction {
  const place =
    sessionRef === null ? null : appDestinationHref({ kind: "session", session_ref: sessionRef });
  return { lead: `${verb} ${link(name, place)}` };
}

export function doneActionOf(item: ActivityItem): DoneAction | null {
  const approval = item.approval;
  if (approval?.by !== "user") return null;
  const display = toolDisplay(item.kind);
  const changes = approval.edits !== undefined && approval.edits.length > 0;
  const withChanges = changes ? " with your changes" : "";
  if (display.mail !== undefined) {
    const to = argument(item, "recipient") ?? item.mailSent?.receipt.recipient ?? null;
    const plain = to === null ? "Email" : `Email to ${escapeInline(to)}`;
    if (approval.decision === "rejected") return { lead: `${plain}, denied` };
    if (item.mailDraft !== undefined) {
      const name = link(to ?? "Email", gmailDraftsUrl(item.mailDraft));
      return { lead: `${to === null ? name : `Email to ${name}`}, saved as a draft` };
    }
    if (item.mailSent !== undefined) {
      const { recipient, confirmed_at: at } = item.mailSent.receipt;
      return {
        lead: `Email to ${link(recipient, gmailThreadUrl(item.mailSent))}, sent${withChanges}`,
        at
      };
    }
    switch (activityOutcomeState(item).label) {
      case "Running":
        return { lead: `${plain}, sending` };
      case "Completed":
        return { lead: `${plain}, allowed` };
      case "Uncertain":
        return { lead: `${plain}, not confirmed as sent` };
      case "Failed":
      case "Cancelled":
      case "Interrupted":
      case DECISION_WORD.denied:
        return { lead: `${plain}, not sent` };
      case "Blocked":
      case "Awaiting approval":
        return null;
    }
  }
  if (display.card === "vault_card_pay") return paymentDone(item, approval.decision === "rejected");
  if (display.card === "vault_card_frame") {
    const frame = hostOf(argument(item, "frame"));
    if (frame === null) return null;
    return {
      lead: escapeInline(
        approval.decision === "rejected"
          ? `${frame}, denied`
          : `${DECISION_WORD.allowed} ${frame} once`
      )
    };
  }
  if (display.card === "automation") {
    const created = item.automationCreated;
    if (created === undefined) {
      if (approval.decision !== "rejected") return null;
      const name = argument(item, "name");
      const note =
        approval.feedback === undefined ? "" : `: ${escapeInline(quoted(approval.feedback))}`;
      return { lead: `${escapeInline(name ?? "Automation")}, denied${note}` };
    }
    const place = appDestinationHref({
      kind: "automation",
      automation_ref: created.automationRef
    });
    return { lead: `Created ${link(created.name, place)}${withChanges}` };
  }
  return null;
}

/**
 * A payment's line once the owner answered its card. It says what the owner did, not that the
 * shop charged the card: Arden cannot see that.
 */
function paymentDone(item: ActivityItem, denied: boolean): DoneAction | null {
  if (!denied) {
    const paid = item.cardPayment;
    return paid === undefined
      ? null
      : { lead: escapeInline(`Approved ${paid.amount} at ${paid.shop} with ${paid.card}`) };
  }
  const amount = readAmount(argument(item, "amount") ?? "", argument(item, "currency") ?? "");
  const shop = hostOf(argument(item, "shop"));
  if (amount.kind !== "ok" || shop === null) return null;
  return { lead: escapeInline(`Pay ${amount.text} at ${shop}, denied`) };
}

const hostOf = (origin: string | null): string | null =>
  origin !== null && URL.canParse(origin) ? new URL(origin).host : null;

function argument(item: ActivityItem, field: string): string | null {
  try {
    const args: unknown = JSON.parse(item.args ?? "");
    if (typeof args !== "object" || args === null) return null;
    const value: unknown = Reflect.get(args, field);
    return typeof value === "string" && value !== "" ? value : null;
  } catch {
    return null;
  }
}
