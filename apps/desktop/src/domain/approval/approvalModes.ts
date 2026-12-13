import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { Shield, ShieldCheck, ShieldOff } from "@/components/icons";

type ApprovalModeEntry = {
  readonly key: ChatApprovalMode;
  readonly label: string;
  readonly detail: string;
  readonly Icon: typeof Shield;
};

const APPROVAL_MODE_BY_KEY: Record<ChatApprovalMode, ApprovalModeEntry> = {
  read_only: {
    key: "read_only",
    label: "Read only",
    detail: "Drafts stay in chat. No file or app changes.",
    Icon: ShieldCheck
  },
  ask: {
    key: "ask",
    label: "Ask every time",
    detail: "Asks before changes unless a rule allows them.",
    Icon: ShieldCheck
  },
  safe: {
    key: "safe",
    label: "Auto",
    detail: "Reviews changes and asks when unsure.",
    Icon: Shield
  },
  allow: {
    key: "allow",
    label: "Never ask",
    detail: "Skips routine prompts. Rules and required checks still apply.",
    Icon: ShieldOff
  }
};

export const APPROVAL_MODES: ReadonlyArray<ApprovalModeEntry> = [
  APPROVAL_MODE_BY_KEY.read_only,
  APPROVAL_MODE_BY_KEY.ask,
  APPROVAL_MODE_BY_KEY.safe,
  APPROVAL_MODE_BY_KEY.allow
];

export function approvalModeOf(key: ChatApprovalMode): ApprovalModeEntry {
  return APPROVAL_MODE_BY_KEY[key];
}
