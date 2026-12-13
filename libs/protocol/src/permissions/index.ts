import { decoderFor, routeFor } from "../common/boundary.js"
import {
  ScopedPermissionRulesSchema,
  CommandSandboxResponseSchema,
  DefaultApprovalModeSchema,
  PermissionIdSchema,
  PermissionRuleListResponseSchema,
  PermissionWordsCompiledSchema,
  SessionPermissionSchema
} from "./schema.js"

export * from "./schema.js"
export * from "./modes.js"
export * from "./words.js"

export const permissionDecoders = {
  scopedRules: decoderFor(ScopedPermissionRulesSchema, "Invalid inherited permissions"),
  rules: decoderFor(PermissionRuleListResponseSchema, "Invalid permission rules response"),
  session: decoderFor(SessionPermissionSchema, "Invalid session permission"),
  defaultMode: decoderFor(DefaultApprovalModeSchema, "Invalid default approval mode"),
  compiledWords: decoderFor(PermissionWordsCompiledSchema, "Invalid compiled words rule"),
  commandSandbox: decoderFor(CommandSandboxResponseSchema, "Invalid command sandbox status")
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
