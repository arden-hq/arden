export const SKILL_GROUPS = [
  "apps",
  "computer",
  "engineering",
  "work",
  "arden-platform",
  "memory",
  "visuals",
  "custom"
] as const

export type SkillGroup = (typeof SKILL_GROUPS)[number]

export const SKILL_GROUP_SUMMARY: Record<SkillGroup, string> = {
  apps: "Gmail, Calendar, Drive, Google setup and Apple apps",
  computer: "The integrated browser and native Mac apps",
  engineering: "Code, repositories and developer tools",
  work: "Spaces, Tasks, child Agents and Workflows",
  "arden-platform": "Arden's own runs, usage, Automations and Skills",
  memory: "Memory consolidation and Wiki upkeep",
  visuals: "Charts, diagrams and interactive parts in replies",
  custom: "Local Skills without a category"
}

const GROUP_NAMES: ReadonlySet<string> = new Set(SKILL_GROUPS)

export const isSkillGroup = (value: unknown): value is SkillGroup =>
  typeof value === "string" && GROUP_NAMES.has(value)

export const skillGroupOf = (category: unknown): SkillGroup =>
  isSkillGroup(category) ? category : "custom"
