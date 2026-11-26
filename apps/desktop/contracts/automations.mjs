/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/automations/components/AutomationRunPeek.tsx"],
    require:
      "JSXOpeningElement[name.name='PeekSurface']:has(JSXAttribute[name.name='className'][value.value='automation-result-peek']):has(JSXAttribute[name.name='flow'][value.value='grid'])",
    message: "The run result uses PeekSurface material and preserves its distinct grid flow."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    require:
      "JSXOpeningElement[name.name='TabPanels']:has(JSXAttribute[name.name='axis'] > JSXExpressionContainer > Identifier[name='detailAxis'])",
    message: "The automation detail swaps in a TabPanels on detailAxis."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    require:
      "JSXElement[openingElement.name.name='SidebarPlacePortal'] JSXOpeningElement[name.name='AutomationRail']",
    message:
      "Automations draws its list in the sidebar (inside <SidebarPlacePortal>), not in a rail of its own."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    require: "CallExpression[callee.name='setDetailAxis'][arguments.0.value='x']",
    message: 'Opening a draft moves the detail on the x axis (setDetailAxis("x")).'
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    require:
      "JSXAttribute[name.name='onOpenTrigger'] CallExpression[callee.name='setRunPeek'] > Literal[value=null]",
    message: "Opening the trigger peek closes the run result (onOpenTrigger → setRunPeek(null))."
  },
  {
    files: ["src/features/automations/components/AutomationRunPeek.tsx"],
    require:
      "JSXOpeningElement[name.name='PeekSurface']:has(JSXAttribute[name.name='closeOnOutsidePointerDown']):has(JSXAttribute[name.name='outsidePointerDownIgnoreSelector'][value.value='.surface-popover, [data-run-peek-owner]'])",
    message:
      "The run result closes on an outside press, ignoring popovers and its owning row ([data-run-peek-owner])."
  },
  {
    files: ["src/features/automations/components/AutomationRunPeek.tsx"],
    require:
      "JSXOpeningElement[name.name='SurfaceHead']:has(JSXAttribute[name.name='titleText'] MemberExpression[property.name='runTitle'])",
    message:
      "The run result's header is one line: the run title in its SurfaceHead, the full title in titleText."
  },
  {
    files: [
      "src/features/automations/components/AutomationsModal.tsx",
      "src/features/automations/components/AutomationRunPeek.tsx"
    ],
    forbid: "JSXText[value=/Run result/]",
    message: 'No "Run result" kicker over the title: the header is one line.'
  },
  {
    files: ["src/features/automations/components/AutomationRunPeek.tsx"],
    require:
      "JSXElement[openingElement.name.name='WikiLinks'] > JSXElement[openingElement.name.name='Markdown']",
    message:
      "A run's output renders its Markdown inside WikiLinks, so cited Wiki paths stay in Arden."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    require: "CallExpression[callee.name='goBack']",
    message: "Closing Automations goes back through history (goBack())."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    forbid:
      "Identifier[name=/^(ShellBackButton|goToNewSessionHome|UpcomingAutomationButton|EmbeddedAutomationsUnavailable|Takeover)$/], JSXIdentifier[name=/^(ShellBackButton|UpcomingAutomationButton|EmbeddedAutomationsUnavailable|Takeover)$/], Property[key.name='kind'][value.value='home'], Property[key.name='shortcut'][value.value=false], JSXAttribute[name.name='focusOnOpen']",
    message:
      "Automations is a route: no own back button, no Home eviction, no Takeover, no opt-out of ⌘B, no upcoming-run button or unavailable stub, no focus steal."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    forbid:
      "Identifier[name=/^(successorTo|orderedIds)$/], MemberExpression[computed=true][object.property.name='user'][object.object.callee.name='groupAutomations']",
    message:
      "Nothing selected is the Automations Home: no open-time fallback onto the first row, and a delete never lands on a successor row."
  },
  {
    files: ["src/features/automations/lib/templates.ts"],
    forbid:
      "Identifier[name=/^(TEMPLATE_SIGNALS|suggestTemplatesForContext|RegExp)$/], Literal[regex]",
    message:
      "Automation templates do no heuristic context matching: no signal table, no suggester, no pattern."
  },
  {
    files: ["src/features/automations/components/AutomationModelPicker.tsx"],
    require:
      "JSXOpeningElement[name.name='ModelPicker']:has(JSXAttribute[name.name='appearance'][value.value='setup']):has(JSXAttribute[name.name='side'][value.value='bottom'])",
    message:
      'The automation model row is the shared ModelPicker with appearance="setup" and side="bottom", so its menu never covers the rows above it.'
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    forbid: "JSXOpeningElement[name.name='textarea']",
    message:
      "No in-place instructions textarea: the detail reads them as Markdown and edits them in AutomationInstructions' sheet."
  },
  {
    files: ["src/features/automations/components/AutomationTriggerRows.tsx"],
    require: "JSXOpeningElement[name.name='ContextMenu']",
    message: "The Add trigger menu is the shared ContextMenu (entries, drilling into views)."
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    forbid: "JSXOpeningElement[name.name='ModelMenuPicker']",
    message:
      "Automations pick their model with the one shared ModelPicker, not the menu-only picker."
  },
  {
    files: [
      "src/features/automations/components/AutomationDetail.tsx",
      "src/features/automations/components/AutomationRail.tsx",
      "src/features/automations/components/AutomationsModal.tsx",
      "src/features/sessions/components/SpacesPlace.tsx",
      "src/hooks/useEntries.ts"
    ],
    forbid: "CallExpression[callee.property.name='startsWith'][arguments.0.value='space:']",
    message: "Space ownership is the server's `owner`/`owner_id`, never read off an id's prefix."
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    forbid: "JSXIdentifier[name='ScheduleChip']",
    message:
      "The triggers are edited in place under Run setup's When row; the schedule chip is retired."
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    require: "CallExpression[callee.name='runtimeTriggersOnly']",
    message: "The detail gates its Trigger row and its save on runtimeTriggersOnly(form.schedule)."
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    require: "JSXOpeningElement[name.name='BlurSwap']",
    message:
      "The detail's changing words roll with BlurSwap and its run button's glyph with DynamicIconSwap."
  },
  {
    files: ["src/features/automations/components/AutomationDetailActions.tsx"],
    require: "JSXOpeningElement[name.name='DynamicIconSwap']",
    message:
      "The detail's changing words roll with BlurSwap and its run button's glyph with DynamicIconSwap."
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    require:
      "JSXOpeningElement[name.name='TabPanels']:has(JSXAttribute[name.name='value'] > JSXExpressionContainer > Identifier[name='ledgerKey']):has(JSXAttribute[name.name='axis'][value.value='y']):has(JSXAttribute[name.name='direction'] UnaryExpression[operator='-'][argument.value=1])",
    message:
      "The activity ledger swaps as one TabPanels keyed by ledgerKey, on the y axis, direction -1 (the route fade)."
  },

  {
    files: [
      "src/features/automations/lib/schedule.ts",
      "src/domain/automation/triggerSchedule.ts",
      "src/features/automations/components/NewAutomationMenu.tsx",
      "src/components/domain/ScheduleEditor.tsx",
      "src/features/automations/components/AutomationTriggerRows.tsx"
    ],
    forbid: [
      "SwitchCase[test.value='message']",
      "JSXOpeningElement[name.name='Tab'] > JSXAttribute[name.name='value'][value.value='message']",
      "Identifier[name='messageAvailable']",
      "Literal[value='message_received']",
      "Literal[value=/On a Slack message/]",
      "JSXText[value=/On a Slack message/]"
    ].join(", "),
    message:
      "Automations offer current runtime triggers only; Slack message polling is not available."
  },
  {
    files: ["src/features/automations/components/NewAutomationMenu.tsx"],
    require: "SwitchCase[test.property.name='event']",
    message: "A template's cadence names every runtime trigger, event included."
  },
  {
    files: ["src/features/automations/lib/schedule.ts", "src/domain/automation/triggerSchedule.ts"],
    forbid: "Identifier[name='tool_scope'], Literal[value='tool_scope']",
    message:
      "A schedule never restates a tool scope: authority is the execution chat's Action mode."
  },
  {
    files: ["src/components/domain/ScheduleEditor.tsx"],
    require: "CallExpression[callee.name='fireMinutes']",
    message: "The day strip draws fireMinutes() from domain/automation/cadence.ts."
  },
  {
    files: ["src/components/domain/ScheduleEditor.tsx"],
    require: "CallExpression[callee.name='fireSentence']",
    message: "The sentence under the day strip is fireSentence() from domain/automation/cadence.ts."
  },
  {
    files: ["src/components/domain/ScheduleEditor.tsx"],
    forbid: "Identifier[name=/^(createPortal|ScheduleChip)$/], JSXIdentifier[name='ScheduleChip']",
    message:
      "The editor draws in place inside its trigger row: no portal, no retired schedule chip."
  },
  {
    files: ["src/components/domain/ScheduleEditor.tsx"],
    forbid: "Literal[value=/rounded-\\[6px\\]/], TemplateElement[value.raw=/rounded-\\[6px\\]/]",
    message: "The schedule instrument takes the house radii, never a hand-set 6px corner."
  }
];
