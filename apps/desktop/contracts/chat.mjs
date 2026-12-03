/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/stores/chat-stream.ts"],
    forbid:
      "SwitchCase[test.value='RUN_STARTED'] CallExpression[callee.property.name='appendLocalMessage']",
    message:
      "RUN_STARTED rows belong to Session uiProjection at turn_id. Never append a second local opener."
  },
  {
    files: ["src/features/chat/components/MessageActions.tsx"],
    require:
      "FunctionDeclaration[id.name='MessageFrame'] JSXOpeningElement[name.name='MessageBox']",
    message:
      "MessageFrame composes the shared MessageBox. That parent owns message and reply measures."
  },
  {
    files: ["src/components/layout/ReplyLine.tsx", "src/components/layout/RepliesPanel.tsx"],
    require:
      "JSXOpeningElement[name.name='button']:has(JSXAttribute[name.name='type'][value.value='button'])",
    message:
      "ReplyLine, ReplyCount and the replies panel items are closed buttons. They never submit the composer."
  },
  {
    files: [
      "src/components/layout/ReplyLine.tsx",
      "src/components/layout/RepliesPanel.tsx",
      "src/components/layout/MessageBox.tsx"
    ],
    forbid: "JSXSpreadAttribute, TSPropertySignature[key.name=/^(className|style)$/]",
    message:
      "ReplyLine, RepliesPanel and MessageBox have closed role props, without a per-site style or attribute spread."
  },
  {
    files: ["src/features/chat/components/MessageReplies.tsx"],
    require: "JSXOpeningElement[name.name='ReplyLine']",
    message:
      "MessageReplies keeps source actions in the shared ReplyLine. Geometry belongs to ReplyLine and MessageBox."
  },
  {
    files: ["src/features/chat/components/MessageReplies.tsx"],
    forbid: "JSXOpeningElement[name.name='button'], JSXAttribute[name.name=/^(className|style)$/]",
    message:
      "MessageReplies has no layout override or local reply markup. Use ReplyLine, ReplyCount and RepliesPanel."
  },
  {
    files: ["src/features/chat/components/MessageActions.tsx"],
    require:
      "JSXOpeningElement[name.name='HoverActions']:has(JSXAttribute[name.name='placement'][value.value='side'])",
    message:
      "Message actions use HoverActions' side tray: a full-height track outside the bubble's outer edge with a bottom-sticky row, so a tall message keeps its actions just above the composer. It is the only placement: --bubble-measure leaves --bubble-side-reserve free beside every bubble, so there is no fallback."
  },
  {
    files: ["src/features/chat/components/MessageActions.tsx"],
    forbid:
      "Identifier[name='fitTray'], JSXAttribute[name.name='data-fit'], Literal[value='beside']",
    message: "Message actions never measure fit in JS. The bubble width reserves their room."
  },
  {
    files: ["src/components/ui/ExpandSheet.tsx"],
    require: "Literal[value=/(^| )hover-actions-side( |$)/]",
    message: "HoverActions side placement takes its geometry from ui/hover-actions.css."
  },
  {
    files: ["src/components/ui/ExpandSheet.tsx"],
    require: "Literal[value='hover-actions-track']",
    message:
      "HoverActions side placement wraps its row in the full-height hover-actions-track so the row can stick along a tall message."
  },
  {
    files: ["src/features/chat/components/MessageActions.tsx"],
    require:
      "FunctionDeclaration[id.name='MessageActionButtons'] JSXOpeningElement[name.name='MessageTimestamp']",
    message: "The single message-actions portal includes its original per-message timestamp."
  },
  {
    files: ["src/features/chat/components/MessageActions.tsx"],
    require:
      "FunctionDeclaration[id.name='MessageActionButtons'] MemberExpression[property.name='turnId']",
    message:
      "Message action time includes the inherited turnId timestamp when the message has no direct turn stamp."
  },
  {
    files: ["src/features/chat/components/AnsweredFold.tsx"],
    require: "JSXOpeningElement[name.name='MessageTimestamp']",
    message:
      "Answered questions retain their resolved or timer timestamp on the same message action tray."
  },
  {
    files: ["src/features/chat/components/Messages.tsx", "src/components/ui/Marker.tsx"],
    forbid:
      "Identifier[name=/^(TimeBreak|timeBreaks|timeAbove|segmentTimes)$/], Literal[value='time']",
    message:
      "Message time belongs to the action tray. Do not reconnect transcript time-break rows or Marker's retired time variant."
  },

  {
    files: [
      "src/features/chat/components/LiveTraceRow.tsx",
      "src/features/chat/components/AgentChatPeek.tsx",
      "src/features/chat/components/DelegatedWorkRow.tsx",
      "src/components/domain/preview/AgentLinkPeek.tsx",
      "src/features/work/components/TaskActivityView.tsx",
      "src/features/work/components/TaskPeek.tsx"
    ],
    require: "CallExpression[callee.name='useSessionLiveStatus']",
    forbid:
      "CallExpression[callee.name=/^(primaryRunActivity|useRunProgress|codeModeLiveLabel|callTitle|callLine|verbNow|kindPhrase)$/]",
    message:
      "Live status text comes from useSessionLiveStatus: purpose, current work and smoothing have one owner; keep terminal badges separate."
  },
  {
    files: ["src/domain/run/liveStatus.ts"],
    forbid:
      "CallExpression[callee.name='callTitle'], MemberExpression[property.name=/^(codeModeTrace|currentTitle)$/]",
    message:
      "The helper alone writes live task wording. Keep model-authored tool titles and code phases in activity history; use runtime fallback states here."
  },
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: ["src/hooks/useSessionLiveStatus.ts", "src/domain/run/liveStatus.ts"],
    forbid:
      "CallExpression[callee.name=/^(primaryRunActivity|useRunProgress|conversationActivityText)$/]",
    message:
      "Use useSessionLiveStatus(sessionId, runId): live status precedence and purpose joins belong to its shared domain owner."
  },

  {
    files: [
      "src/features/chat/components/AnsweredFold.tsx",
      "src/features/chat/components/ProposalFold.tsx",
      "src/features/chat/components/CapabilityCard.tsx"
    ],
    require: "JSXOpeningElement[name.name='SettledCardSection']",
    message:
      "Each settled content unit uses SettledCardSection; padding and dividers belong to the shared section, not caller markup."
  },
  {
    files: ["src/components/ui/SettledCard.tsx"],
    forbid:
      "ImportSpecifier[imported.name='useState'], JSXAttribute[name.name='hidden'], JSXOpeningElement[name.name='button']",
    message:
      "SettledCard is visible history, not a disclosure: render its shared padded body without fold state or a toggle header."
  },
  {
    files: ["src/features/chat/components/*.tsx"],
    forbid:
      "JSXOpeningElement[name.name='SettledCard'] > JSXAttribute[name.name=/^(summary|settledAt|style|className)$/]",
    message:
      "SettledCard owns history layout. Callers supply content and actions; no fold summaries, age policy, or local layout overrides."
  },
  {
    files: ["src/features/chat/components/Messages.tsx", "src/lib/navigation/chatLanding.ts"],
    forbid: "CallExpression[callee.property.name='scrollIntoView']",
    message:
      "Transcript destinations land through the scroll engine (engine.land); a second scrollIntoView fights the window and the landing."
  },
  {
    files: ["src/features/chat/components/Composer*.tsx"],
    ignores: ["src/features/chat/components/ComposerRailItem.tsx"],
    forbid:
      "ImportDeclaration[source.value=/composerMotion$/] > ImportSpecifier[imported.name=/^SECTION_/], ImportDeclaration[source.value=/motion\\/tokens$/] > ImportSpecifier[imported.name=/^(RISE_IN|REDUCED_SETTLED)$/]",
    message:
      "A line above the composer's input is a ComposerRailItem (or takes composerSectionMotion); it does not carry its own motion props."
  },
  {
    files: ["src/features/chat/components/QueueCard.tsx"],
    forbid: "ImportDeclaration[source.value=/^@\\/api\\//]",
    message: "QueueCard reaches the queue through @/actions, never the API directly."
  },
  {
    files: ["src/features/chat/components/Chat.tsx"],
    forbid: [
      "JSXOpeningElement[name.name='section']",
      "Identifier[name=/^(hideHeader|ArrowLeft02)$/]",
      "JSXIdentifier[name='ArrowLeft02']",
      "JSXAttribute[name.name='className'] Literal[value=/(^| )chat-empty( |$)/]",
      "ImportDeclaration[source.value='motion/react']"
    ].join(", "),
    message:
      "Chat renders through ChatTerminalLayout's one chassis: no own section, headless mode, crumb arrow, motion or starters."
  },
  {
    files: ["src/features/chat/components/Chat.tsx"],
    require:
      "JSXElement[openingElement.name.name='ChatQuestions']:has(JSXOpeningElement > JSXAttribute[name.name='key']) JSXOpeningElement[name.name='Messages']",
    message:
      "Chat keys its transcript by session: <ChatQuestions key={sessionId}> around <Messages />."
  },
  {
    files: ["src/features/chat/components/Chat.tsx"],
    forbid:
      "JSXElement[openingElement.name.name=/^(TriageChip|WorkflowReconcilers|ConnectionBanner|ApprovalBanner|Composer)$/] ~ JSXElement[openingElement.name.name='PendingAskJump']",
    message:
      "PendingAskJump sits above the triage chip, approvals and composer in the bottom stack."
  },
  {
    files: ["src/features/chat/components/Composer.tsx"],
    forbid:
      "Identifier[name='WorkingStrip'], JSXIdentifier[name='WorkingStrip'], Literal[value=/\\b(comet|breath|orbit)\\b/], Identifier[name=/^(comet|breath|orbit)$/]",
    message:
      "The composer marks the run only (data-thinking-state); the readout lives in the transcript."
  },
  {
    files: ["src/features/chat/components/Messages.tsx"],
    require:
      "JSXOpeningElement:has(JSXAttribute[name.name='ref'] > JSXExpressionContainer > Identifier[name='attachContent']):has(JSXAttribute[name.name='className'] Literal[value=/(^| )board-chat__lane( |$)/])",
    message: "attachContent observes the reading lane (.board-chat__lane)."
  },
  {
    files: ["src/features/chat/components/Messages.tsx"],
    require:
      "JSXExpressionContainer:has(JSXOpeningElement[name.name='ChatHeadAsks']) ~ JSXExpressionContainer:has(JSXOpeningElement:has(JSXAttribute[name.name='className'] Literal[value=/(^| )chat-empty( |$)/]))",
    message: "The empty state follows the asks in the lane."
  },
  {
    files: ["src/features/chat/components/Messages.tsx"],
    require: "Literal[value=/(^| )board-chat__jump( .*)? z-\\[var\\(--z-sticky\\)\\]/]",
    message: "The jump-to-latest pill sits on --z-sticky."
  },
  {
    files: ["src/features/chat/components/Messages.tsx"],
    forbid: "Literal[value=/surface-floating/], TemplateElement[value.raw=/surface-floating/]",
    message: "The transcript's controls wear their own material, never surface-floating."
  },
  {
    files: ["src/features/chat/components/TurnPhase.tsx"],
    forbid: "JSXIdentifier[name='ThinkingRow'], Identifier[name='ThinkingRow']",
    message: "One live-phase line, trail or no trail: the live row says it; no second thinking row."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/session-sync/materializer.ts", "src/stores/transcript-actions.ts"],
    forbid: "CallExpression[callee.property.name='applyTranscriptEvents']",
    message:
      "Accepted chat events apply through applyAcceptedEvents in the materializer: transcript first, then effects, in one order."
  }
];
