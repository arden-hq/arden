import { presentationText } from "@/domain/approval/approvalFields";
import "@/components/layout/card-layout.css";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { useState, type ReactNode } from "react";
import type { ApprovalState } from "@/stores/activity-types";
import { useApproveChordHint } from "@/hooks/useApproveChordHint";
import {
  commandRuleWords,
  type AlwaysAllowPlace,
  type ApprovalDecision,
  type ApprovalDecisionChoices
} from "@/domain/approval/approvalDecision";
import { Button } from "@/components/ui/Button";
import { ChevronDown } from "@/components/icons";
import { ApprovalWhy } from "@/components/domain/ApprovalWhy";
import { CardContent, CardFoot } from "@/components/ui/CardParts";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import "@/components/ui/approval-decision.css";

export type ApprovalDecisionRowProps = {
  disabled?: boolean | undefined;
  canApprove?: boolean | undefined;
  allowDisabled?: boolean | undefined;
  focusDecision?: ApprovalDecisionRowPropsFocusDecision | undefined;
  onDecision: (decision: ApprovalDecision, reason?: string) => void;
  shortcut?: string | readonly string[] | undefined;
  context?: ReactNode;
  children?: ReactNode;
} & (
  | {
      approval: ApprovalState;
      browserPermission?: never;
      devicePermission?: never;
    }
  | {
      approval?: never;
      devicePermission?: never;
      browserPermission: {
        readonly requestRef: string;
        readonly origin: string;
        readonly permissions: readonly string[];
      };
    }
  | {
      approval?: never;
      browserPermission?: never;
      devicePermission: { readonly name: string };
    }
);

const APPROVAL_DECISION_ROW_PROPS_FOCUS_DECISION = {
  approve: "approve",
  reject: "reject",
  alwaysAllow: "always_allow"
} as const;
type ApprovalDecisionRowPropsFocusDecision =
  (typeof APPROVAL_DECISION_ROW_PROPS_FOCUS_DECISION)[keyof typeof APPROVAL_DECISION_ROW_PROPS_FOCUS_DECISION];

export function ApprovalDecisionRow(props: ApprovalDecisionRowProps): React.JSX.Element {
  return <DecisionRow key={decisionIdentity(props)} {...props} />;
}

function DecisionRow({
  approval,
  browserPermission,
  devicePermission,
  disabled = false,
  canApprove = true,
  allowDisabled = false,
  focusDecision,
  onDecision,
  shortcut,
  context,
  children
}: ApprovalDecisionRowProps) {
  const chordShown = useApproveChordHint(shortcut !== undefined);
  const choices: ApprovalDecisionChoices = approval
    ? { kind: approval.actions.kind, always: approval.actions.standing }
    : { kind: "permission", always: nativePlaces(browserPermission, devicePermission) };
  const labels = approval
    ? { approve: approval.actions.primary.label, reject: approval.actions.reject.label }
    : { approve: DECISION_WORD.allowOnce, reject: DECISION_WORD.deny };
  const noteText = approval?.presentation && presentationText(approval.presentation.note);
  const approve = canApprove && !devicePermission && (
    <Button
      size="sm"
      variant="primary"
      disabled={disabled || allowDisabled}
      autoFocus={focusDecision === APPROVAL_DECISION_ROW_PROPS_FOCUS_DECISION.approve}
      shortcut={chordShown ? shortcut : undefined}
      onClick={() => onDecision("approve")}
    >
      {labels.approve}
    </Button>
  );
  const grant = choices.always.length > 0 && (
    <AlwaysAllow
      places={choices.always}
      primary={devicePermission !== undefined}
      disabled={disabled || !canApprove || allowDisabled}
      autoFocus={focusDecision === APPROVAL_DECISION_ROW_PROPS_FOCUS_DECISION.alwaysAllow}
      covers={approval === undefined ? undefined : commandRuleWords(approval)}
      onDecision={onDecision}
    />
  );
  const reject = (
    <Button
      size="sm"
      variant="quiet"
      disabled={disabled}
      autoFocus={focusDecision === APPROVAL_DECISION_ROW_PROPS_FOCUS_DECISION.reject}
      onClick={() => onDecision("reject")}
    >
      {labels.reject}
    </Button>
  );
  return (
    <div className="approval-decision" role="group" aria-label="Approval actions">
      <CardContent
        kind="approval"
        actions={
          <CardFoot
            end={
              <>
                {children}
                {reject}
                {grant}
                {approve}
              </>
            }
          >
            <ApprovalWhy
              why={
                (approval?.presentation && presentationText(approval.presentation.why)) ?? undefined
              }
            />
          </CardFoot>
        }
      >
        {(context || noteText) && (
          <>
            {context}
            {noteText && <p className="approval-decision__note">{noteText}</p>}
          </>
        )}
      </CardContent>
    </div>
  );
}

function AlwaysAllow({
  places,
  primary,
  disabled,
  autoFocus,
  covers,
  onDecision
}: {
  places: readonly AlwaysAllowPlace[];
  primary: boolean;
  disabled: boolean;
  autoFocus: boolean;
  covers: string | undefined;
  onDecision: (decision: ApprovalDecision) => void;
}) {
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const sole = places.length === 1 ? places[0] : undefined;
  const label =
    sole === undefined || covers === undefined
      ? DECISION_WORD.alwaysAllow
      : `${DECISION_WORD.alwaysAllow} ${covers}`;
  return (
    <>
      <Button
        size="sm"
        variant={primary ? "primary" : "quiet"}
        disabled={disabled}
        autoFocus={autoFocus}
        title={label === DECISION_WORD.alwaysAllow ? undefined : label}
        aria-haspopup={sole ? undefined : "menu"}
        aria-expanded={sole ? undefined : menu !== null}
        active={menu !== null}
        trailingIcon={sole ? undefined : ChevronDown}
        onClick={(event) => {
          if (sole) return onDecision(sole.decision);
          setMenu(menu ? null : menuUnder(event, "start"));
        }}
      >
        <span className="approval-decision__always">{label}</span>
      </Button>
      {!sole && (
        <ContextMenu
          state={menu}
          onClose={() => setMenu(null)}
          ariaLabel="Where to always allow"
          entries={places.map((place) => ({
            id: place.decision,
            label: place.label,
            run: () => onDecision(place.decision)
          }))}
        />
      )}
    </>
  );
}

function nativePlaces(
  browserPermission:
    | { readonly origin: string; readonly permissions: readonly string[] }
    | undefined,
  devicePermission: { readonly name: string } | undefined
): readonly AlwaysAllowPlace[] {
  const label = browserPermission
    ? `${browserPermission.permissions.join(", ")} for ${browserPermission.origin}`
    : devicePermission?.name;
  return label === undefined ? [] : [{ label, decision: "always_allow" }];
}

function decisionIdentity(props: ApprovalDecisionRowProps): string {
  if (props.approval) return JSON.stringify([props.approval.runId, props.approval.toolId]);
  if (props.browserPermission) return props.browserPermission.requestRef;
  return props.devicePermission.name;
}
