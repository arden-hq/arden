import { presentationText } from "@/domain/approval/approvalFields";
import "@/components/layout/card-layout.css";
import type { ApprovalActionOption, ApprovalStandingDecision } from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { useState, type ReactNode } from "react";
import type { ApprovalState } from "@/stores/activity-types";
import { useApproveChordHint } from "@/hooks/useApproveChordHint";
import type { ApprovalDecision } from "@/actions/approvals";
import { Button } from "@/components/ui/Button";
import { ChevronDown } from "@/components/icons";
import { ApprovalWhy } from "@/components/domain/ApprovalWhy";
import { CardContent, CardFoot } from "@/components/ui/CardParts";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";

type AlwaysAllowPlace = ApprovalActionOption<ApprovalStandingDecision>;

export type ApprovalDecisionRowProps = {
  disabled?: boolean | undefined;
  canApprove?: boolean | undefined;
  allowDisabled?: boolean | undefined;
  focusDecision?: ApprovalDecisionRowPropsFocusDecision | undefined;
  onDecision: (decision: ApprovalDecision, reason?: string) => void;
  onAlternative?:
    | ((
        decision: Extract<ApprovalState["actions"]["alternative"], { kind: "offered" }>["decision"]
      ) => void)
    | undefined;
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

type ApprovalDecisionRowPropsFocusDecision = "approve" | "reject" | "always_allow";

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
  onAlternative,
  shortcut,
  context,
  children
}: ApprovalDecisionRowProps) {
  const chordShown = useApproveChordHint(shortcut !== undefined);
  const always = approval
    ? approval.actions.standing
    : nativePlaces(browserPermission, devicePermission);
  const labels = approval
    ? { approve: approval.actions.primary.label, reject: approval.actions.reject.label }
    : { approve: DECISION_WORD.allowOnce, reject: DECISION_WORD.deny };
  const noteText = approval?.presentation && presentationText(approval.presentation.note);
  const approve = canApprove && !devicePermission && (
    <Button
      size="sm"
      variant="primary"
      disabled={disabled || allowDisabled}
      autoFocus={focusDecision === "approve"}
      shortcut={chordShown ? shortcut : undefined}
      onClick={() => onDecision("approve")}
    >
      {labels.approve}
    </Button>
  );
  const grant = always.length > 0 && (
    <AlwaysAllow
      places={always}
      primary={devicePermission !== undefined}
      disabled={disabled || !canApprove || allowDisabled}
      autoFocus={focusDecision === "always_allow"}
      covers={
        approval?.presentation ? presentationText(approval.presentation.grant_rule) : undefined
      }
      onDecision={onDecision}
    />
  );
  const alternative = approval?.actions.alternative;
  const reject = (
    <Button
      size="sm"
      variant="quiet"
      disabled={disabled}
      autoFocus={focusDecision === "reject"}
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
                {onAlternative && alternative?.kind === "offered" && canApprove && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={disabled || allowDisabled}
                    onClick={() => onAlternative(alternative.decision)}
                  >
                    {alternative.label}
                  </Button>
                )}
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
            {noteText && <p className="my-0 text-ink-soft type-meta">{noteText}</p>}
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
        <span className="block max-w-64 truncate">{label}</span>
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
