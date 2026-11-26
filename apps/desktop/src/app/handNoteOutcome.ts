import { ROLE } from "@arden-hq/std/message-vocabulary";
import type { HistoryMessage } from "@arden-hq/protocol/chat";
import { firstSentence } from "@/domain/chat/firstSentence";

export interface CaptureForward {
  readonly sessionId: string;
  readonly name: string;
  readonly clientId: string;
}

export const CAPTURE_OUTCOME_KIND = {
  pending: "pending",
  waiting: "waiting",
  stalled: "stalled",
  answered: "answered"
} as const;

export type CaptureOutcome =
  | { readonly kind: typeof CAPTURE_OUTCOME_KIND.pending }
  | { readonly kind: typeof CAPTURE_OUTCOME_KIND.waiting }
  | { readonly kind: typeof CAPTURE_OUTCOME_KIND.stalled }
  | {
      readonly kind: typeof CAPTURE_OUTCOME_KIND.answered;
      readonly line: string;
      readonly forwarded: CaptureForward | undefined;
    };

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

function forwardOf(message: HistoryMessage): CaptureForward | undefined {
  if (message.role !== ROLE.tool) return undefined;
  const forwarded = field(message.data, "forwarded");
  const sessionId = field(forwarded, "session_id");
  const name = field(forwarded, "name");
  const clientId = field(forwarded, "client_id");
  if (
    typeof sessionId !== "string" ||
    typeof clientId !== "string" ||
    sessionId === "" ||
    clientId === ""
  )
    return undefined;
  return {
    sessionId,
    name: typeof name === "string" && name.trim() ? name : "another chat",
    clientId
  };
}

export function captureOutcome(
  messages: ReadonlyArray<HistoryMessage>,
  runtime: { readonly runOpen: boolean; readonly approvals: number }
): CaptureOutcome {
  if (runtime.approvals > 0) return { kind: CAPTURE_OUTCOME_KIND.waiting };
  if (runtime.runOpen) return { kind: CAPTURE_OUTCOME_KIND.pending };
  const reply = messages.findLast(
    (message) => message.role === ROLE.assistant && message.content.trim() !== ""
  );
  if (reply === undefined) return { kind: CAPTURE_OUTCOME_KIND.stalled };
  const forwarded = messages.map(forwardOf).findLast((value) => value !== undefined);
  return { kind: CAPTURE_OUTCOME_KIND.answered, line: firstSentence(reply.content), forwarded };
}
