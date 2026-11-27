import { decoderFor, routeFor } from "../common/boundary.js"
import { PermissionIdSchema, PermissionRuleListResponseSchema } from "./schema.js"

export * from "./schema.js"
export * from "./modes.js"
export * from "./words.js"

export const permissionDecoders = {
  rules: decoderFor(PermissionRuleListResponseSchema, "Invalid permission rules response")
} as const

export const permissionRoutes = {
  rules: "/permissions/rules",
  compileWords: "/permissions/rules/compile",
  saveWords: "/permissions/rules/words",
  commandSandbox: "/permissions/command-sandbox",
  defaultMode: "/permissions/default-mode",
  session: (sessionId: string): string => `/permissions/sessions/${encodeURIComponent(sessionId)}`,
  spaceRules: routeFor(
    PermissionIdSchema,
    (id) => `/permissions/rules/spaces/${encodeURIComponent(id)}`,
    "Invalid Space rules route"
  ),
  automationRules: routeFor(
    PermissionIdSchema,
    (id) => `/permissions/rules/automations/${encodeURIComponent(id)}`,
    "Invalid Automation rules route"
  ),
  rule: routeFor(
    PermissionIdSchema,
    (id) => `/permissions/rules/${encodeURIComponent(id)}`,
    "Invalid permission rule route"
  )
} as const
