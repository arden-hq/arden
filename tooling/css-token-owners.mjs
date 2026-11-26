import { SELECTOR } from "./css-token-values.mjs"
export const ROW_HAIRLINES_OWNER = "apps/desktop/src/components/layout/row-hairlines.css"
export const isRowHairline = (name, rule) =>
  name === ROW_HAIRLINES_OWNER && rule.selector.startsWith(":where(") &&
  rule.selector.includes(".row-list--hairlines") && rule.selector.endsWith(")::before")
export const MENU_TRACK_OWNER = "apps/desktop/src/components/layout/menu-item.css"

export const FACT_SPAN_OWNER = "apps/desktop/src/components/layout/fact-span.css"
export const FACT_LIST_OWNER = "apps/desktop/src/components/layout/fact-list.css"
export const APPROVAL_FACTS_OWNER = "apps/desktop/src/components/layout/approval-facts.css"
export const isFactValueControl = (name, rule) =>
  name === FACT_LIST_OWNER && rule.selector.trim() === SELECTOR.factValueArdenButton
export const isFactFieldControl = (name, rule) =>
  name === FACT_LIST_OWNER && rule.selector.trim() === SELECTOR.factFieldArdenField
export const isMailFactsPlacement = (name, rule) =>
  name === APPROVAL_FACTS_OWNER && rule.selector.trim() === SELECTOR.approvalMailFactList
export const isFactAction = (name, rule) =>
  name === FACT_SPAN_OWNER && rule.selector.trim() === SELECTOR.layoutFactSpanArdenButton

export const ROW_SCALE_OWNER = "apps/desktop/src/components/layout/row-list.css"
