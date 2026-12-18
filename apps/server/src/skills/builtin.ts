import { SKILL_PLACE, SKILL_VERSION, type Skill } from "@arden-hq/protocol/skills"
import {
  parseSkillMetadata,
  type SkillCatalogPromptOptions,
  type SkillLoadedContent
} from "./skill-schemas.js"
import { catalogSignatures } from "@arden-hq/answer-ui"
import { compilePromptTemplate, renderPromptTemplate } from "@arden-hq/prompt-template"
import { PLATFORM } from "@arden-hq/std/process"
import { Effect } from "effect"

import { readAuthoredFile } from "../prompts/catalog.js"
import { APPLE_APPS_SERVER_NAME } from "../mcp/apple-apps.js"
import { mcpSource } from "../mcp/naming.js"
import { type SkillError, skillError, type SkillOperation } from "./errors.js"
import { SKILL_GROUPS, type SkillGroup } from "./groups.js"
import type { IndexedSkill } from "./skill-index.js"

export interface BuiltInSkill {
  readonly name: BuiltInSkillName
  readonly description: string
  readonly version: string
  readonly toolGroup: string
  readonly group: SkillGroup
  readonly userInvocable: boolean
  readonly content: string
}

const BUILT_IN_SKILL_NAMES = [
  "gmail",
  "calendar",
  "drive",
  "browser",
  "computer-use",
  "github",
  "apple-apps",
  "google-setup",
  "space-work",
  "arden-internals",
  "automation-design",
  "work-coordination",
  "fan-out",
  "memory-dream",
  "visualize",
  "inline-components",
  "skill-creator"
] as const

type BuiltInSkillName = (typeof BUILT_IN_SKILL_NAMES)[number]

const BUILT_IN_GROUP: Record<BuiltInSkillName, SkillGroup> = {
  gmail: "apps",
  calendar: "apps",
  drive: "apps",
  "google-setup": "apps",
  "apple-apps": "apps",
  browser: "computer",
  "computer-use": "computer",
  github: "engineering",
  "space-work": "work",
  "work-coordination": "work",
  "fan-out": "work",
  "arden-internals": "arden-platform",
  "automation-design": "arden-platform",
  "skill-creator": "arden-platform",
  "memory-dream": "memory",
  visualize: "visuals",
  "inline-components": "visuals"
}

const SHARED_NAME = SKILL_GROUPS.find((group) => new Set<string>(BUILT_IN_SKILL_NAMES).has(group))
if (SHARED_NAME !== undefined) {
  throw new Error(`Skill group '${SHARED_NAME}' has the name of a built-in Skill; rename one.`)
}

const SKILL_SLOT_VALUES: Partial<Record<BuiltInSkillName, Readonly<Record<string, string>>>> = {
  "inline-components": { component_catalog: catalogSignatures() }
}

const fillSlots = (name: BuiltInSkillName, source: string): string => {
  const values = SKILL_SLOT_VALUES[name]
  if (values === undefined) return source
  const template = compilePromptTemplate({ source })
  const declared = Object.keys(values)
  if (
    template.slots.length !== declared.length ||
    !template.slots.every((slot) => declared.includes(slot))
  ) {
    throw new Error(
      `Built-in Skill '${name}' slots [${template.slots.join(", ")}] do not match its values [${declared.join(", ")}].`
    )
  }
  return renderPromptTemplate({ template, values })
}

const readBuiltInSkill = (name: BuiltInSkillName): BuiltInSkill => {
  const content = fillSlots(name, readAuthoredFile(`skills/${name}/SKILL.md`))
  const metadata = Effect.runSync(
    parseSkillMetadata(content, name, "content").pipe(
      Effect.mapError((error) => new Error(`Built-in Skill '${name}' is invalid: ${error.message}`))
    )
  )
  if (metadata.version === undefined) {
    throw new Error(`Built-in Skill '${name}' must declare a version.`)
  }
  if (metadata.tool_group === undefined) {
    throw new Error(`Built-in Skill '${name}' must name its tool group.`)
  }
  return Object.freeze({
    name,
    description: metadata.description,
    version: metadata.version,
    toolGroup: metadata.tool_group,
    group: BUILT_IN_GROUP[name],
    userInvocable: metadata.user_invocable === true,
    content
  })
}

const MAC_ONLY: ReadonlySet<BuiltInSkillName> = new Set(["apple-apps"])

const BUILT_IN_SKILLS: ReadonlyArray<BuiltInSkill> = Object.freeze(
  BUILT_IN_SKILL_NAMES.filter(
    (name) => process.platform === PLATFORM.darwin || !MAC_ONLY.has(name)
  ).map(readBuiltInSkill)
)

const byName = new Map<string, BuiltInSkill>(BUILT_IN_SKILLS.map((skill) => [skill.name, skill]))

export const advertisedBuiltIns = ({
  hasTool,
  sources,
  memoryEnabled,
  userFacing,
  omit
}: SkillCatalogPromptOptions): ReadonlyArray<BuiltInSkill> => {
  const visible: Record<BuiltInSkillName, boolean> = {
    gmail: sources.has("gmail"),
    calendar: sources.has("calendar"),
    drive: sources.has("google_drive"),
    browser: sources.has("_browser"),
    "computer-use": sources.has("_computer") || (userFacing && hasTool("exec_command")),
    github: hasTool("exec_command"),
    "apple-apps": sources.has(mcpSource(APPLE_APPS_SERVER_NAME)),
    "google-setup": hasTool("google_client_import"),
    "space-work": hasTool("space_board_read") || hasTool("task_get"),
    "arden-internals": [
      "run_inspect",
      "automation_diagnose",
      "usage_report",
      "usage_limits",
      "model_catalog"
    ].some(hasTool),
    "automation-design": hasTool("automation_create") || hasTool("automation_update"),
    "work-coordination": hasTool("task_start") || hasTool("automation_create"),
    "fan-out": hasTool("spawn_agent") && hasTool("code_mode"),
    "memory-dream": memoryEnabled && sources.has("_wiki"),
    visualize: userFacing,
    "inline-components": userFacing,
    "skill-creator": hasTool("skill_create") || hasTool("skill_update")
  }
  return BUILT_IN_SKILLS.filter(({ name }) => visible[name] && !omit?.has(name))
}

export const builtInSkillByName = (name: string): BuiltInSkill | undefined => byName.get(name)

export const isBuiltInSkillName = (name: string): boolean => byName.has(name)

export const reservedName = (operation: SkillOperation, name: string): SkillError =>
  skillError(operation, "invalid", `Skill name ${name} is reserved for a built-in Skill`)

export const builtInUnchangeable = (operation: SkillOperation, name: string): SkillError =>
  skillError(operation, "invalid", `Skill ${name} is built in and cannot be changed`)

const builtInSkill = (skill: BuiltInSkill): Skill => ({
  name: skill.name,
  description: skill.description,
  version: { kind: SKILL_VERSION.versioned, version: skill.version },
  enabled: true,
  place: { kind: SKILL_PLACE.builtin, invocable: skill.userInvocable }
})

export const builtInLoaded = (skill: BuiltInSkill): SkillLoadedContent => ({
  name: skill.name,
  description: skill.description,
  version: { kind: SKILL_VERSION.versioned, version: skill.version },
  content: skill.content,
  directory: null,
  builtin: true,
  enabled: true
})

export const BUILT_IN_LIST: ReadonlyArray<Skill> = BUILT_IN_SKILLS.map(builtInSkill)

export const indexedBuiltIn = (skill: BuiltInSkill): IndexedSkill => ({
  name: skill.name,
  description: skill.description,
  group: skill.group,
  builtin: true
})

export const BUILT_IN_INDEX: ReadonlyArray<IndexedSkill> = BUILT_IN_SKILLS.map(indexedBuiltIn)
