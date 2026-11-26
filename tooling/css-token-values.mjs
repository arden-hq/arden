export const SELECTOR = Object.freeze({
  approvalEditWhenTrigger: ".approval-edit__when-trigger",
  whereFocusVisible: ":where(:focus-visible)",
  chartLegendSeries: ".chart-legend__series",
  tooltip: ".tooltip",
  taskPeekSteps: ".task-peek__steps",
  factValueArdenButton: ".fact-value > .arden-button",
  factFieldArdenField: ".fact-field > .arden-field",
  approvalMailFactList: ".approval-mail > .fact-list",
  layoutFactSpanArdenButton: ".layout-fact-span > .arden-button",
  factListDataLayoutDocument: ".fact-list[data-layout=\"document\"]",
  boardMessage: ".board-message",
  settledCard: ".settled-card",
  answeredQuestion: ".answered-question"
})

export const CSS_PROPERTY = Object.freeze({
  overflow: "overflow",
  font: "font",
  boxShadow: "box-shadow"
})

export const CSS_SRC_FILE = Object.freeze({
  rowList: "components/layout/row-list.css",
  layout: "components/layout/layout.css",
  foundation: "design/foundation.css",
  app: "design/app.css"
})

export const DECLARATION = Object.freeze({
  varPlaceholder: "var(--placeholder)",
  varPanelLeadSize: "var(--panel-lead-size)",
  varMenuRowGap: "var(--menu-row-gap)",
  varComposerPickerRowGap: "var(--composer-picker-row-gap)",
  varComposerPickerRowLead: "var(--composer-picker-row-lead)",
  paddingBlockSpaceStep: "padding-block: var(--space-1) var(--space-0-5);",
  menuRowInsetZero: "--menu-row-inset: 0px;",
  oneMillisecond: "1ms",
  scrollbarWidth: "scrollbar-width",
  none: "none",
  inlineSize: "inline-size",
  fitContent: "fit-content",
  maxInlineSize: "max-inline-size",
  varBubbleMeasure: "var(--bubble-measure)",
  v100: "100%"
})

export const CSS_FILE = Object.freeze({
  base: "apps/desktop/src/design/base.css",
  chat: "apps/desktop/src/features/chat/chat.css",
  transcript: "apps/desktop/src/components/layout/transcript.css",
  rowHairlines: "apps/desktop/src/components/layout/row-hairlines.css",
  foundation: "apps/desktop/src/design/foundation.css",
  multiChoice: "apps/desktop/src/components/layout/multi-choice.css",
  layout: "apps/desktop/src/components/layout/layout.css",
  swatches: "apps/desktop/src/components/ui/swatches.css",
  controlMetrics: "apps/desktop/src/components/layout/control-metrics.css",
  cardLayout: "apps/desktop/src/components/layout/card-layout.css",
  fieldControls: "apps/desktop/src/components/layout/field-controls.css",
  composerPicker: "apps/desktop/src/components/layout/composer-picker.css",
  rowList: "apps/desktop/src/components/layout/row-list.css",
  railNotifications: "apps/desktop/src/components/layout/rail-notifications.css"
})
