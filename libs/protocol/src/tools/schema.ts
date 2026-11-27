import { Schema } from "effect"
import type { Mapped } from "../common/json.js"
import { withExtras } from "../common/schema.js"
import { ToolDisplayWireSchema, toToolDisplay, type ToolDisplay } from "./display.js"

export const TOOL_ACTION = {
  read: "read",
  draft: "draft",
  write: "write",
  execute: "execute"
} as const
export type ToolAction = (typeof TOOL_ACTION)[keyof typeof TOOL_ACTION]
export type ToolScope = "internal" | "external"
export const TOOL_APPROVAL_OVERRIDE = { approve: "approve", ask: "ask", deny: "deny" } as const
export type ToolApprovalOverride =
  (typeof TOOL_APPROVAL_OVERRIDE)[keyof typeof TOOL_APPROVAL_OVERRIDE]
export type ToolDefaultApproval = Exclude<ToolApprovalOverride, typeof TOOL_APPROVAL_OVERRIDE.deny>

const nonEmptyText = Schema.String.check(Schema.isMinLength(1))
const toolName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.makeFilter((name) =>
    name === name.trim() ? undefined : "must not have surrounding whitespace"
  )
)

const ToolActionSchema = Schema.Literals(Object.values(TOOL_ACTION))
const ToolScopeSchema = Schema.Literals(["internal", "external"] as const)
const ToolDefaultApprovalSchema = Schema.Literals([
  TOOL_APPROVAL_OVERRIDE.approve,
  TOOL_APPROVAL_OVERRIDE.ask
])
const ToolPermissionListSchema = Schema.Array(nonEmptyText).check(
  Schema.makeFilter((permissions) =>
    new Set(permissions).size === permissions.length ? undefined : "contains duplicate permissions"
  )
)

const ToolPolicySchema = withExtras({
  action: ToolActionSchema,
  scope: ToolScopeSchema,
  requires_approval: Schema.Boolean,
  permissions: ToolPermissionListSchema
})

const ToolCatalogEntrySchema = withExtras({
  name: toolName,
  display_name: nonEmptyText,
  description: Schema.String,
  kind: nonEmptyText,
  source: nonEmptyText,
  policy: ToolPolicySchema,
  default_approval: ToolDefaultApprovalSchema,
  display: ToolDisplayWireSchema
}).check(
  Schema.makeFilter((tool) =>
    tool.default_approval === (tool.policy.requires_approval ? "ask" : "approve")
      ? undefined
      : { path: ["policy", "requires_approval"], issue: "must agree with the default approval" }
  )
)

export const ToolCatalogResponseSchema = withExtras({
  tools: Schema.Array(ToolCatalogEntrySchema),
  unlisted: Schema.Record(Schema.String, ToolDisplayWireSchema)
}).check(
  Schema.makeFilter((response) => {
    const names = new Set(response.tools.map((tool) => tool.name))
    return names.size === response.tools.length
      ? undefined
      : { path: ["tools"], issue: "contains duplicate tool names" }
  })
)

const mapToolPolicy = (policy: typeof ToolPolicySchema.Type) => {
  const { action, scope, requires_approval, permissions, ...extras } = policy
  return { ...extras, action, scope, requiresApproval: requires_approval, permissions }
}

const mapToolCatalogEntry = (tool: typeof ToolCatalogEntrySchema.Type) => {
  const {
    name,
    display_name,
    description,
    kind,
    source,
    policy,
    default_approval,
    display,
    displayName: _publicDisplayName,
    effectivePolicy: _publicEffectivePolicy,
    defaultApproval: _publicDefaultApproval,
    ...extras
  } = tool
  return {
    ...extras,
    name,
    displayName: display_name,
    description,
    kind,
    source,
    effectivePolicy: mapToolPolicy(policy),
    defaultApproval: default_approval,
    display: toToolDisplay(display)
  }
}

const mapToolCatalogResponse = (response: typeof ToolCatalogResponseSchema.Type) => {
  const { tools, unlisted, ...extras } = response
  return {
    ...extras,
    tools: tools.map(mapToolCatalogEntry),
    unlisted: Object.fromEntries(
      Object.entries(unlisted).map(([name, wire]) => [name, toToolDisplay(wire)])
    ) as Readonly<Record<string, ToolDisplay>>
  }
}

export type ToolPolicy = Mapped<typeof mapToolPolicy>
export type ToolCatalogEntry = Mapped<typeof mapToolCatalogEntry>
export type ToolCatalogResponse = Mapped<typeof mapToolCatalogResponse>

export const toToolCatalogResponse = (
  response: typeof ToolCatalogResponseSchema.Type
): ToolCatalogResponse => mapToolCatalogResponse(response)
