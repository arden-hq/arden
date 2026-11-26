import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { parseCallArgs } from "@arden-hq/protocol/views";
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
  readonly at: string | null;
}

const said = (lead: string, at: string | null = null): DoneAction => ({ lead, at });

const link = (text: string, href: string | null): string =>
  href === null ? escapeInline(text) : `[${escapeInline(text)}](${href})`;

export function connectionDoneAction(connection: {
  readonly outcome: "connected" | "declined";
  readonly server: string;
  readonly at: string;
}): DoneAction {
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

export function doneActionOf(item: ActivityItem): DoneAction | null {
  const approval = item.approval;
  if (approval?.by !== "user") return null;
  const display = toolDisplay(item.kind);
  const changes = approval.edits.length > 0;
  const withChanges = changes ? " with your changes" : "";
  if (display.mail !== undefined) {
    const to = argument(item, "recipient") ?? item.mailSent?.receipt.recipient ?? null;
    const plain = to === null ? "Email" : `Email to ${escapeInline(to)}`;
    if (approval.decision === "rejected") return said(`${plain}, denied`);
    if (item.mailDraft !== null) {
      const name = link(to ?? "Email", gmailDraftsUrl(item.mailDraft));
      return said(`${to === null ? name : `Email to ${name}`}, saved as a draft`);
    }
    if (item.mailSent !== null) {
      const { recipient, confirmed_at: at } = item.mailSent.receipt;
      return said(
        `Email to ${link(recipient, gmailThreadUrl(item.mailSent))}, sent${withChanges}`,
        at
      );
    }
    switch (activityOutcomeState(item).label) {
      case "Running":
        return said(`${plain}, sending`);
      case "Completed":
        return said(`${plain}, allowed`);
      case "Uncertain":
        return said(`${plain}, not confirmed as sent`);
      case "Failed":
      case "Cancelled":
      case "Interrupted":
      case DECISION_WORD.denied:
        return said(`${plain}, not sent`);
      case "Blocked":
      case "Awaiting approval":
        return null;
    }
  }
  if (display.card === "vault_card_pay") return paymentDone(item, approval.decision === "rejected");
  if (display.card === "vault_card_frame") {
    const frame = hostOf(argument(item, "frame"));
    if (frame === null) return null;
    return said(
      escapeInline(
        approval.decision === "rejected"
          ? `${frame}, denied`
          : `${DECISION_WORD.allowed} ${frame} once`
      )
    );
  }
  if (display.card === "automation") {
    const created = item.automationCreated;
    if (created === null) {
      if (approval.decision !== "rejected") return null;
      const name = argument(item, "name");
      const note = approval.feedback === null ? "" : `: ${escapeInline(quoted(approval.feedback))}`;
      return said(`${escapeInline(name ?? "Automation")}, denied${note}`);
    }
    const place = appDestinationHref({
      kind: "automation",
      automation_ref: created.automationRef
    });
    return said(`Created ${link(created.name, place)}${withChanges}`);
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
    return paid === null
      ? null
      : said(escapeInline(`Approved ${paid.amount} at ${paid.shop} with ${paid.card}`));
  }
  const amount = readAmount(argument(item, "amount") ?? "", argument(item, "currency") ?? "");
  const shop = hostOf(argument(item, "shop"));
  if (amount.kind !== "ok" || shop === null) return null;
  return said(escapeInline(`Pay ${amount.text} at ${shop}, denied`));
}

const hostOf = (origin: string | null): string | null =>
  origin !== null && URL.canParse(origin) ? new URL(origin).host : null;

function argument(item: ActivityItem, field: string): string | null {
  const value = parseCallArgs(item.args ?? undefined)?.[field];
  return typeof value === "string" && value !== "" ? value : null;
}
