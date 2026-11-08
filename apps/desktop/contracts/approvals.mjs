const SOURCE = ["src/**/*.{ts,tsx}"];
const OWNERS = [
  "src/components/domain/ApprovalDecisionRow.tsx",
  "src/domain/approval/approvalDecision.ts"
];

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: SOURCE,
    ignores: [...OWNERS, "src/**/*.test.{ts,tsx}"],
    forbid:
      "JSXText[value=/^\\s*(Approve|Reject|Allow once|Always allow|Deny)(\\s|$)/], Literal[value=/^(Approve|Reject|Allow once|Always allow|Deny)( once| with reason| and always allow| for this schedule)?$/], TemplateElement[value.raw=/^(Approve|Reject) /]",
    message:
      "Permission buttons belong to ApprovalDecisionRow; permission labels come from DECISION_WORD in @arden-hq/protocol/permissions. Keep scope in the shared row's scope line, not in a second button recipe."
  },
  {
    files: SOURCE,
    ignores: ["src/domain/approval/approvalDecision.ts", "src/**/*.test.{ts,tsx}"],
    forbid: "MemberExpression[property.name=/^(approve_label|reject_label)$/]",
    message:
      "Only approvalDecision.ts may use tool action labels for Email and Calendar cards. ApprovalDecisionRow owns the buttons; other permissions keep Allow once / Always allow / Deny."
  },
  {
    files: SOURCE,
    ignores: [...OWNERS, "src/**/*.test.{ts,tsx}"],
    forbid:
      "JSXAttribute[name.name='onClick'] Literal[value=/^(approve|reject|always_allow|allow_for_chat|allow_for_space)$/], JSXAttribute[name.name='onClick'] :matches(Identifier[name=/^(respondToApproval(At|ForSpace|ForSpaceAt|WithEdits)?|onApprove|onReject)$/], MemberExpression[property.name=/^(respondToApproval(At|ForSpace|ForSpaceAt|WithEdits)?|onApprove|onReject)$/])",
    message:
      "A permission click is rendered by ApprovalDecisionRow. Handle its onDecision callback instead of drawing a per-surface decision button."
  },
  {
    files: ["src/components/domain/inbox/InboxRow.tsx"],
    forbid: "CallExpression[callee.property.name='onResolveApproval']",
    message:
      "Inbox menus open the source chat. Tool permission decisions belong to its inline card."
  },
  {
    files: ["src/components/domain/TaskApproval.tsx"],
    forbid: "JSXOpeningElement[name.name='ApprovalDecisionRow']",
    message:
      "Tool approvals are answered inline in their source chat. This summary opens that chat."
  },
  ...[
    "src/features/chat/components/ApprovalBanner.tsx",
    "src/features/chat/components/SiteSecretCard.tsx",
    "src/features/chat/automation/AutomationApprovalCard.tsx",
    "src/features/browser/components/SitePermissionPrompt.tsx",
    "src/features/memory/components/WikiRenameSheets.tsx",
    "src/features/settings/components/PairIphoneDialog.tsx"
  ].map((file) => ({
    files: [file],
    require: "JSXOpeningElement[name.name='ApprovalDecisionRow']",
    message: "This permission surface uses the shared ApprovalDecisionRow."
  }))
];
